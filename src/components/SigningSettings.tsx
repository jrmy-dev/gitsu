import { createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { appSettings, updateAppSettings } from '../stores/appStore';
import { clearSignatures } from '../stores/signatures';
import { ConfigRow, ConfigScopeSwitch, useConfigScope, useConfigValues } from './GitConfigEditor';
import { AllowedSignersHelper } from './AllowedSignersHelper';
import { LoadError } from './LoadError';
import { PathCode } from './primitives';
import { AccountKeyUpload, GpgKeyGenerator, SshKeyGenerator } from './SigningKeyTools';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { Icon } from '../icons';
import { errorMessage, stripOsErrorCode, toastError } from '../utils/errorHandler';
import { settled } from '../utils/resource';
import { SIGNING_FIELDS } from '../utils/gitConfig';
import { formatLabel, sshSigningKeyValue, type GpgKey, type SignFormat, type SigningKeys, type SigningTest, type SshPublicKey } from '../utils/signing';
import '../styles/lifecycle.css';
import '../styles/signing.css';

/** Settings › Signing: signing config (repository or global), keys, test, generation, accounts. */
export function SigningSettings(): JSX.Element {
  const [scope, setScope] = useConfigScope();
  const [values, { refetch }] = useConfigValues('signing');
  const [keys, { refetch: refetchKeys }] = createResource(
    () => ({ id: activeRepoId() }),
    ({ id }) => invoke<SigningKeys>('cmd_list_signing_keys', { repoId: id ?? null }),
  );
  const effective = (key: string) => settled(values)?.find(v => v.key === key)?.effective ?? null;
  const format = (): SignFormat => (effective('gpg.format') as SignFormat | null) ?? 'openpgp';

  // Only asked while SSH signing is selected: it spawns `git --version` and `ssh -V`.
  const [sshSupport] = createResource(
    () => format() === 'ssh',
    (isSsh) => (isSsh ? invoke<string | null>('cmd_ssh_signing_check').catch(() => null) : null),
  );

  const [repoPrograms, { refetch: refetchRepoPrograms }] = createResource(
    () => activeRepoId(),
    (id) => invoke<{ programs: [string, string][]; trusted: boolean }>('cmd_get_repo_signing_programs', { repoId: id }).catch(() => null),
  );
  async function trustRepoPrograms(trusted: boolean) {
    try {
      await invoke('cmd_set_repo_signing_programs_trusted', { repoId: activeRepoId(), trusted });
      await clearSignatures();
    } catch (e) {
      toastError(e, 'Could not save');
    }
    void refetchRepoPrograms();
  }

  const [testing, setTesting] = createSignal(false);
  const [test, setTest] = createSignal<SigningTest | null>(null);
  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await invoke<SigningTest>('cmd_test_signing', { repoId: activeRepoId() ?? null }));
    } catch (e) {
      setTest({ ok: false, format: format(), program: '', key: '', message: errorMessage(e, 'Signing test failed') });
    } finally {
      setTesting(false);
    }
  }

  async function useKey(fmt: SignFormat, value: string) {
    try {
      const base = { repoId: activeRepoId() ?? null, scope: scope() };
      await invoke('cmd_set_git_config', { ...base, key: 'gpg.format', value: fmt });
      await invoke('cmd_set_git_config', { ...base, key: 'user.signingkey', value });
      void refetch();
      showToast(`Signing with ${formatLabel(fmt)} key`, 'success', scope() === 'local' ? getActiveRepo()?.name : 'Global config');
    } catch (e) {
      toastError(e, 'Could not set the signing key');
    }
  }

  const exportGpg = (fingerprint: string) => invoke<string>('cmd_export_public_key', { repoId: activeRepoId() ?? null, kind: 'gpg', id: fingerprint });
  async function copy(text: Promise<string> | string, what: string) {
    try {
      await navigator.clipboard.writeText(await text);
      showToast(`${what} copied`, 'success');
    } catch (e) {
      toastError(e, 'Could not copy the public key');
    }
  }

  const isCurrent = (candidates: (string | null | undefined)[]) => {
    const current = (effective('user.signingkey') ?? '').toUpperCase();
    return !!current && candidates.some(c => !!c && (c.toUpperCase() === current || (c.length >= 16 && c.toUpperCase().endsWith(current.replace(/^0X/, '')))));
  };

  // A hex fingerprint shows its last 16 digits (the long key id), an SSH one its tail; the full value is in the tooltip.
  const shortFingerprint = (fp: string) => (fp.length <= 16 ? fp : /^[0-9A-F]+$/i.test(fp) ? fp.slice(-16) : `…${fp.slice(-16)}`);

  // The key in use says so in words, and its Use button would change nothing.
  const CurrentMark = () => <span class="sg-key-current">{Icon.check(12)} Current</span>;

  function GpgRow(p: { key: GpgKey; fmt: SignFormat }) {
    const current = () => format() === p.fmt && isCurrent([p.key.fingerprint, p.key.key_id]);
    return (
      <div class="sg-key" classList={{ current: current() }}>
        <div class="sg-key-main">
          <span class="sg-key-name">{p.key.uids[0] ?? p.key.key_id}{p.key.expired ? ' (expired)' : p.key.revoked ? ' (revoked)' : !p.key.can_sign ? ' (cannot sign)' : ''}</span>
          <span class="sg-key-meta">{formatLabel(p.fmt)} · {p.key.algorithm} · <code title={p.key.fingerprint}>{shortFingerprint(p.key.fingerprint)}</code></span>
        </div>
        <Show when={current()}><CurrentMark /></Show>
        <button class="btn-secondary rm-btn" disabled={current() || !p.key.can_sign || p.key.expired || p.key.revoked} onClick={() => void useKey(p.fmt, p.key.fingerprint)}>Use</button>
        <Show when={p.fmt === 'openpgp'}>
          <button class="btn-secondary rm-btn" onClick={() => void copy(exportGpg(p.key.fingerprint), 'Public key')}>Copy public key</button>
        </Show>
      </div>
    );
  }

  function SshRow(p: { key: SshPublicKey; agent: boolean }) {
    const value = () => sshSigningKeyValue(p.key);
    const current = () => format() === 'ssh' && isCurrent([value(), p.key.path, `key::${p.key.public_key}`]);
    return (
      <div class="sg-key" classList={{ current: current() }}>
        <div class="sg-key-main">
          <span class="sg-key-name">{p.key.comment || p.key.path || p.key.key_type}{p.agent ? ' (agent)' : p.key.has_private_key ? '' : ' (public key only)'}</span>
          {/* The path on its own line: beside the fingerprint the meta wrapped to three lines at 1024px. */}
          <span class="sg-key-meta">SSH · {p.key.key_type} · <code title={p.key.fingerprint}>{shortFingerprint(p.key.fingerprint)}</code></span>
          <Show when={p.key.path}>{(path) => <span class="sg-key-meta"><PathCode path={path()} /></span>}</Show>
        </div>
        <Show when={current()}><CurrentMark /></Show>
        <button class="btn-secondary rm-btn" disabled={current()} onClick={() => void useKey('ssh', value())}>Use</button>
        <button class="btn-secondary rm-btn" onClick={() => void copy(p.key.public_key, 'Public key')}>Copy public key</button>
      </div>
    );
  }

  async function useKeyPrompt(fmt: SignFormat, value: string) {
    const ok = await confirm({
      title: 'Sign with the new key?',
      message: `Set gpg.format = ${fmt} and user.signingkey = ${value} in ${scope() === 'local' ? 'this repository' : 'your global Git config'}.`,
      confirmLabel: 'Use this key',
    });
    if (ok) await useKey(fmt, value);
  }

  // A segment always has one value: GPG is preselected so the section never shows an empty control.
  const [genKind, setGenKind] = createSignal<'gpg' | 'ssh'>('gpg');
  // The OS error code is for a bug report, not for the sentence: it waits under Details.
  const configError = () => errorMessage(values.error, 'Could not read the Git config');
  const configErrorShort = () => stripOsErrorCode(configError());
  const keysState = (): 'loading' | 'error' | 'ready' => (keys.error ? 'error' : settled(keys) ? 'ready' : 'loading');

  return (
    <div class="settings-section modal-form">
      <h3 class="settings-section-title">Signing in Gitsu</h3>
      <label class="form-checkbox">
        <input type="checkbox" checked={appSettings().gpg_sign_commits} onChange={e => updateAppSettings({ gpg_sign_commits: e.currentTarget.checked })} />
        Sign commits made in Gitsu
      </label>
      <label class="form-checkbox">
        <input type="checkbox" checked={appSettings().gpg_sign_tags} onChange={e => updateAppSettings({ gpg_sign_tags: e.currentTarget.checked })} />
        Sign annotated tags made in Gitsu
      </label>
      <p class="settings-hint">Gitsu also signs when the Git config below sets <code>commit.gpgSign</code> or <code>tag.gpgSign</code>. Lightweight tags cannot be signed.</p>

      <div class="sg-section">
        <h3>Git config</h3>
        <ConfigScopeSwitch scope={scope()} onChange={setScope} />
        <Show when={!settled(values) && !values.error}><p class="settings-hint">Reading Git config…</p></Show>
        <Show when={!values.error} fallback={<>
          <LoadError error={configErrorShort()} fallback="Could not read the Git config" onRetry={() => void refetch()} />
          <Show when={configErrorShort() !== configError()}>
            <details class="lc-details"><summary>Details</summary><pre class="raw-detail">{configError()}</pre></details>
          </Show>
        </>}>
          <For each={SIGNING_FIELDS}>{(f) => <>
            <ConfigRow field={f} scope={scope()} values={settled(values)} onSaved={() => { void refetch(); void refetchRepoPrograms(); void clearSignatures(); }} />
            {/* Under the Signature format row it follows from: after the last row it read as a hint of tag.gpgSign. */}
            <Show when={f.key === 'gpg.format' && format() === 'ssh' && sshSupport()}>
              {(warning) => <p class="settings-hint warn" role="status">{Icon.warning(12)}<span>{warning()}</span></p>}
            </Show>
          </>}</For>
        </Show>
      </div>

      <Show when={repoPrograms()?.programs.length ? repoPrograms() : null}>
        {(p) => (
          <div class="sg-section">
            <h3>Programs set by this repository</h3>
            <p class="settings-hint">
              {getActiveRepo()?.name}'s own Git config sets {p().programs.map(([k, v]) => `${k} = ${v}`).join(', ')}.
              Gitsu verifies signatures automatically whenever a commit is shown, so it uses your global programs instead unless you trust these.
              Only trust them if you know who wrote this repository's configuration.
            </p>
            <label class="form-checkbox">
              <input type="checkbox" checked={p().trusted} onChange={e => void trustRepoPrograms(e.currentTarget.checked)} />
              Use this repository's programs to verify signatures
            </label>
          </div>
        )}
      </Show>

      {/* Both depend on the config that failed to load: one line says so instead of two sections of dead controls. */}
      <Show when={!values.error} fallback={<p class="settings-hint">Allowed signers and test signing appear once the Git config can be read.</p>}>
      <AllowedSignersHelper keys={settled(keys)} keysState={keysState()} onChanged={() => { void refetch(); }} />

      <div class="sg-section">
        <h3>Test signing</h3>
        <div class="lc-row">
          <button class="btn-secondary" disabled={testing()} onClick={() => void runTest()}>{testing() ? 'Signing…' : 'Sign a test message'}</button>
          {/* SSH has no default key: Git refuses to sign without user.signingkey. Format and key are only stated once
              the config has been read: the openpgp fallback of format() is not a fact about this config. */}
          <span class="lc-dim">{!settled(values) ? 'Reading Git config…'
            : <>{formatLabel(format())} · {effective('user.signingkey') ?? (format() === 'ssh' ? 'no key set: choose one below' : 'default key (your name and email)')}</>}</span>
        </div>
        <Show when={test()}>{(t) => <p class="sg-result" classList={{ ok: t().ok, fail: !t().ok }} role="status"><span class="sg-result-icon" aria-hidden="true">{t().ok ? Icon.check(12) : Icon.cross(12)}</span>{t().message}</p>}</Show>
      </div>
      </Show>

      <div class="sg-section">
        <div class="lc-row">
          <h3 class="settings-section-title lc-grow">Available keys</h3>
          {/* The load error row carries its own Retry: one recovery action, not two. */}
          <Show when={!keys.error}>
            <button class="btn-secondary" disabled={keys.loading} onClick={() => { void refetchKeys(); void clearSignatures(); }}>Refresh</button>
          </Show>
        </div>
        <Show when={settled(keys)} fallback={keys.error ? <LoadError error={keys.error} fallback="Could not list the signing keys" onRetry={() => void refetchKeys()} /> : <p class="settings-hint">Looking for keys…</p>}>
          {(k) => (
            <div class="sg-keys">
              <For each={k().gpg}>{(g) => <GpgRow key={g} fmt="openpgp" />}</For>
              <For each={k().x509}>{(g) => <GpgRow key={g} fmt="x509" />}</For>
              <For each={k().ssh_files}>{(s) => <SshRow key={s} agent={false} />}</For>
              <For each={k().ssh_agent.filter(a => !k().ssh_files.some(f => f.fingerprint === a.fingerprint))}>{(s) => <SshRow key={s} agent />}</For>
              <Show when={!k().gpg.length && !k().x509.length && !k().ssh_files.length && !k().ssh_agent.length}>
                <div class="sg-key"><span class="lc-dim">No signing key found. Create one below.</span></div>
              </Show>
            </div>
          )}
        </Show>
        <Show when={settled(keys)}>
          {(k) => (
            <>
            <Show when={k().gpg_error}>
              {(raw) => (
                <details class="lc-details">
                  {/* Usually GnuPG is just not installed: a notice in ink with the warning icon, not a red error sentence. */}
                  <summary class="settings-hint sg-gpg-notice"><span class="sg-warn-icon" aria-hidden="true">{Icon.warning(12)}</span>GnuPG could not list the keys.</summary>
                  <pre class="raw-detail">{raw()}</pre>
                </details>
              )}
            </Show>
            <p class="settings-hint">
              SSH keys are read from <code>~/.ssh</code>. For SSH signatures to show as verified, list the keys you trust in the allowed signers file.
              <Show when={k().ssh_agent_error}>
                {' '}No SSH agent was reachable, so agent keys are not listed (start the OpenSSH Authentication Agent or ssh-agent, then{' '}
                <button class="link-btn" type="button" onClick={() => void refetchKeys()}>check again</button>).
              </Show>
            </p>
            </>
          )}
        </Show>
      </div>

      <div class="sg-section">
        <h3 class="settings-section-title">Create a key</h3>
        {/* The type is the form's first field, labelled like the others; in the heading row it read as a view switch. */}
        <div class="gc-scope">
          <span class="form-label" id="sg-key-type-label">Key type</span>
          <div class="filter-scope" role="group" aria-labelledby="sg-key-type-label">
            <button class="scope-btn" classList={{ active: genKind() === 'gpg' }} aria-pressed={genKind() === 'gpg'} onClick={() => setGenKind('gpg')}>GPG key</button>
            <button class="scope-btn" classList={{ active: genKind() === 'ssh' }} aria-pressed={genKind() === 'ssh'} onClick={() => setGenKind('ssh')}>SSH key</button>
          </div>
        </div>
        <Show when={genKind() === 'gpg'}>
          <GpgKeyGenerator onCreated={(fpr) => { void refetchKeys(); void useKeyPrompt('openpgp', fpr); }} />
        </Show>
        <Show when={genKind() === 'ssh'}>
          <SshKeyGenerator onCreated={(key) => { void refetchKeys(); void useKeyPrompt('ssh', key.public_path); }} />
        </Show>
      </div>

      <div class="sg-section">
        <h3>Add a key to your account</h3>
        <AccountKeyUpload keys={settled(keys)} exportGpg={exportGpg} />
      </div>
    </div>
  );
}
