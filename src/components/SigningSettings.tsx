import { createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { appSettings, updateAppSettings } from '../stores/appStore';
import { clearSignatures } from '../stores/signatures';
import { ConfigRow, ConfigScopeSwitch, useConfigScope, useConfigValues } from './GitConfigEditor';
import { AllowedSignersHelper } from './AllowedSignersHelper';
import { LoadError } from './LoadError';
import { AccountKeyUpload, GpgKeyGenerator, SshKeyGenerator } from './SigningKeyTools';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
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

  function GpgRow(p: { key: GpgKey; fmt: SignFormat }) {
    return (
      <div class="sg-key" classList={{ current: format() === p.fmt && isCurrent([p.key.fingerprint, p.key.key_id]) }}>
        <div class="sg-key-main">
          <span class="sg-key-name">{p.key.uids[0] ?? p.key.key_id}{p.key.expired ? ' (expired)' : p.key.revoked ? ' (revoked)' : !p.key.can_sign ? ' (cannot sign)' : ''}</span>
          <span class="sg-key-meta">{formatLabel(p.fmt)} · {p.key.algorithm} · {p.key.fingerprint}</span>
        </div>
        <button class="btn-secondary rm-btn" disabled={!p.key.can_sign || p.key.expired || p.key.revoked} onClick={() => void useKey(p.fmt, p.key.fingerprint)}>Use</button>
        <Show when={p.fmt === 'openpgp'}>
          <button class="btn-secondary rm-btn" onClick={() => void copy(exportGpg(p.key.fingerprint), 'Public key')}>Copy public key</button>
        </Show>
      </div>
    );
  }

  function SshRow(p: { key: SshPublicKey; agent: boolean }) {
    const value = () => sshSigningKeyValue(p.key);
    return (
      <div class="sg-key" classList={{ current: format() === 'ssh' && isCurrent([value(), p.key.path, `key::${p.key.public_key}`]) }}>
        <div class="sg-key-main">
          <span class="sg-key-name">{p.key.comment || p.key.path || p.key.key_type}{p.agent ? ' (agent)' : p.key.has_private_key ? '' : ' (public key only)'}</span>
          <span class="sg-key-meta">SSH · {p.key.key_type} · {p.key.fingerprint}{p.key.path ? ` · ${p.key.path}` : ''}</span>
        </div>
        <button class="btn-secondary rm-btn" onClick={() => void useKey('ssh', value())}>Use</button>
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

  const [showGpgGen, setShowGpgGen] = createSignal(false);
  const [showSshGen, setShowSshGen] = createSignal(false);

  return (
    <div class="settings-section modal-form" style="padding-top:8px">
      <label class="form-checkbox">
        <input type="checkbox" checked={appSettings().gpg_sign_commits} onChange={e => updateAppSettings({ gpg_sign_commits: e.currentTarget.checked })} />
        Sign commits made in Gitsu
      </label>
      <label class="form-checkbox" style="margin-top:6px">
        <input type="checkbox" checked={appSettings().gpg_sign_tags} onChange={e => updateAppSettings({ gpg_sign_tags: e.currentTarget.checked })} />
        Sign annotated tags made in Gitsu
      </label>
      <p class="settings-hint">Gitsu also signs when the Git config below asks for it (commit.gpgsign, tag.gpgSign). Lightweight tags cannot be signed.</p>

      <div class="sg-section">
        <ConfigScopeSwitch scope={scope()} onChange={setScope} />
        <Show when={!values.error} fallback={<LoadError error={values.error} fallback="Could not read the Git config" onRetry={() => void refetch()} />}>
          <For each={SIGNING_FIELDS}>{(f) => <ConfigRow field={f} scope={scope()} values={settled(values)} onSaved={() => { void refetch(); void refetchRepoPrograms(); void clearSignatures(); }} />}</For>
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

      <AllowedSignersHelper keys={settled(keys)} onChanged={() => { void refetch(); }} />
      <Show when={format() === 'ssh' && sshSupport()}>
        {(warning) => <p class="settings-hint error" role="alert">SSH signing may not work on this computer: {warning()}</p>}
      </Show>

      <div class="sg-section">
        <h3>Test signing</h3>
        <div class="lc-row">
          <button class="btn-secondary" disabled={testing()} onClick={() => void runTest()}>{testing() ? 'Signing…' : 'Sign a test message'}</button>
          <span class="lc-dim">{formatLabel(format())} · {effective('user.signingkey') ?? 'default key (your name and e-mail)'}</span>
        </div>
        <Show when={test()}>{(t) => <p class="sg-result" classList={{ ok: t().ok, fail: !t().ok }} role="status">{t().ok ? '✓ ' : '✕ '}{t().message}</p>}</Show>
      </div>

      <div class="sg-section">
        <div class="lc-row">
          <h3 class="lc-grow">Available keys</h3>
          <button class="btn-secondary rm-btn" disabled={keys.loading} onClick={() => { void refetchKeys(); void clearSignatures(); }}>Refresh</button>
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
                  <summary class="settings-hint error">GnuPG could not list the keys.</summary>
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
        <div class="lc-row">
          <h3 class="lc-grow">Create a key</h3>
          <div class="filter-scope" role="group" aria-label="Key type">
            <button class="scope-btn" classList={{ active: showGpgGen() }} aria-pressed={showGpgGen()} onClick={() => { setShowGpgGen(v => !v); setShowSshGen(false); }}>GPG key</button>
            <button class="scope-btn" classList={{ active: showSshGen() }} aria-pressed={showSshGen()} onClick={() => { setShowSshGen(v => !v); setShowGpgGen(false); }}>SSH key</button>
          </div>
        </div>
        <Show when={showGpgGen()}>
          <GpgKeyGenerator onCreated={(fpr) => { setShowGpgGen(false); void refetchKeys(); void useKeyPrompt('openpgp', fpr); }} />
        </Show>
        <Show when={showSshGen()}>
          <SshKeyGenerator onCreated={(key) => { setShowSshGen(false); void refetchKeys(); void useKeyPrompt('ssh', key.public_path); }} />
        </Show>
      </div>

      <div class="sg-section">
        <h3>Add a key to your account</h3>
        <AccountKeyUpload keys={settled(keys)} exportGpg={exportGpg} />
      </div>
    </div>
  );
}
