import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId } from '../stores/repoStore';
import { appSettings, openModal } from '../stores/appStore';
import { showToast } from './Toast';
import { errorMessage } from '../utils/errorHandler';
import { settled } from '../utils/resource';
import { LoadError } from './LoadError';
import {
  KEY_LIST_LABELS, keyIdentityError, keyOnAccount, validExpiry,
  type AccountKeys, type AddedKey, type GeneratedSshKey, type KeyList, type SigningKeys,
} from '../utils/signing';

type PassphraseMode = 'typed' | 'pinentry' | 'none';

/** Passphrase + confirmation fields; the value lives only in this form until submitted. */
function PassphraseFields(props: { value: string; confirm: string; onValue: (v: string) => void; onConfirm: (v: string) => void; idPrefix: string }) {
  return (
    <div class="lc-grid2">
      <div>
        <label class="form-label" for={`${props.idPrefix}-pass`}>Passphrase</label>
        <input id={`${props.idPrefix}-pass`} class="form-input" type="password" autocomplete="new-password" value={props.value} onInput={e => props.onValue(e.currentTarget.value)} />
      </div>
      <div>
        <label class="form-label" for={`${props.idPrefix}-pass2`}>Confirm</label>
        <input id={`${props.idPrefix}-pass2`} class="form-input" type="password" autocomplete="new-password" value={props.confirm} onInput={e => props.onConfirm(e.currentTarget.value)} />
      </div>
    </div>
  );
}

/** Generate an ed25519 GPG signing key with gpg. */
export function GpgKeyGenerator(props: { onCreated: (fingerprint: string) => void }): JSX.Element {
  const [name, setName] = createSignal(appSettings().author_name);
  const [email, setEmail] = createSignal(appSettings().author_email);
  const [expiry, setExpiry] = createSignal('2y');
  const [mode, setMode] = createSignal<PassphraseMode>('pinentry');
  const [pass, setPass] = createSignal('');
  const [pass2, setPass2] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const problem = () =>
    keyIdentityError(name(), email())
    ?? (validExpiry(expiry()) ? null : "Expiry: 'never', a duration such as 2y, 6m or 90d, or YYYY-MM-DD")
    ?? (mode() === 'typed' && !pass() ? 'Enter a passphrase' : null)
    ?? (mode() === 'typed' && pass() !== pass2() ? 'The passphrases differ' : null);

  async function generate() {
    if (problem() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const fingerprint = await invoke<string>('cmd_generate_gpg_key', {
        repoId: activeRepoId() ?? null, name: name().trim(), email: email().trim(), expiry: expiry().trim(),
        passphraseMode: mode(), passphrase: mode() === 'typed' ? pass() : null,
      });
      setPass(''); setPass2('');
      showToast('GPG key created', 'success', fingerprint);
      props.onCreated(fingerprint);
    } catch (e) {
      setError(errorMessage(e, 'Could not create the key'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="sg-form">
      <div class="lc-grid2">
        <div><label class="form-label" for="gk-name">Name</label><input id="gk-name" class="form-input" value={name()} onInput={e => setName(e.currentTarget.value)} /></div>
        <div><label class="form-label" for="gk-email">Email</label><input id="gk-email" class="form-input" value={email()} onInput={e => setEmail(e.currentTarget.value)} /></div>
      </div>
      <div class="lc-grid2">
        <div><label class="form-label" for="gk-expiry">Expires</label><input id="gk-expiry" class="form-input mono" value={expiry()} placeholder="2y" onInput={e => setExpiry(e.currentTarget.value)} /></div>
        <div>
          <label class="form-label" for="gk-mode">Passphrase</label>
          <select id="gk-mode" class="form-input" value={mode()} onChange={e => setMode(e.currentTarget.value as PassphraseMode)}>
            <option value="pinentry">Asked by GnuPG (pinentry)</option>
            <option value="typed">Typed here</option>
            <option value="none">No passphrase</option>
          </select>
        </div>
      </div>
      <Show when={mode() === 'typed'}>
        <PassphraseFields idPrefix="gk" value={pass()} confirm={pass2()} onValue={setPass} onConfirm={setPass2} />
      </Show>
      <p class="settings-hint">
        Runs <code>gpg --quick-gen-key "{name().trim() || 'Name'} &lt;{email().trim() || 'email'}&gt;" ed25519 sign {expiry().trim() || '2y'}</code>.
        A passphrase typed here only goes to gpg (loopback pinentry) and is never stored.
      </p>
      <Show when={error() ?? (name() || email() ? problem() : null)}><span class="form-error" role="alert">{error() ?? problem()}</span></Show>
      {/* With both fields empty no error shows yet: the reason the button is disabled is written beside it. */}
      <div class="lc-row">
        <button class="btn-primary" disabled={!!problem() || busy()} aria-describedby={!busy() && !(name() || email()) ? 'gk-why' : undefined} onClick={() => void generate()}>{busy() ? 'Creating…' : 'Create GPG key'}</button>
        <Show when={!busy() && !(name() || email())}><span class="modal-why" id="gk-why">Enter a name and email</span></Show>
      </div>
    </div>
  );
}

/** Generate an ed25519 SSH key with ssh-keygen (never overwriting a file). */
export function SshKeyGenerator(props: { onCreated: (key: GeneratedSshKey) => void }): JSX.Element {
  const [suggested] = createResource(() => invoke<string>('cmd_suggest_ssh_key_path').catch(() => ''));
  const [path, setPath] = createSignal<string | null>(null);
  const [comment, setComment] = createSignal(appSettings().author_email);
  const [pass, setPass] = createSignal('');
  const [pass2, setPass2] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const shownPath = () => path() ?? suggested() ?? '';
  const problem = () => (!shownPath().trim() ? 'Enter where to save the key' : pass() !== pass2() ? 'The passphrases differ' : null);
  const why = () => (busy() || pass2() ? null : !shownPath().trim() ? 'Enter where to save the key' : pass() ? 'Enter the passphrase twice' : null);

  async function generate() {
    if (problem() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const key = await invoke<GeneratedSshKey>('cmd_generate_ssh_key', {
        path: shownPath().trim(), comment: comment().trim(), passphrase: pass() || null,
      });
      setPass(''); setPass2('');
      showToast('SSH key created', 'success', key.public_path);
      props.onCreated(key);
    } catch (e) {
      setError(errorMessage(e, 'Could not create the key'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="sg-form">
      <label class="form-label" for="sk-path">Private key file</label>
      <input id="sk-path" class="form-input mono" value={shownPath()} onInput={e => setPath(e.currentTarget.value)} />
      <label class="form-label" for="sk-comment">Comment</label>
      <input id="sk-comment" class="form-input" value={comment()} placeholder="you@example.com" onInput={e => setComment(e.currentTarget.value)} />
      <PassphraseFields idPrefix="sk" value={pass()} confirm={pass2()} onValue={setPass} onConfirm={setPass2} />
      <p class="settings-hint">
        Creates an ed25519 key in OpenSSH format, as <code>ssh-keygen -t ed25519</code> does, with the public key next to it (<code>.pub</code>).
        Existing files are never overwritten. Leave the passphrase empty for none; it is never stored.
      </p>
      <Show when={error() ?? (pass2() ? problem() : null)}><span class="form-error" role="alert">{error() ?? problem()}</span></Show>
      {/* Until the confirmation is typed no error shows: the reason the button is disabled is written beside it. */}
      <div class="lc-row">
        <button class="btn-primary" disabled={!!problem() || busy()} aria-describedby={why() ? 'sk-why' : undefined} onClick={() => void generate()}>{busy() ? 'Creating…' : 'Create SSH key'}</button>
        <Show when={why()}>{(w) => <span class="modal-why" id="sk-why">{w()}</span>}</Show>
      </div>
    </div>
  );
}

interface UploadChoice { kind: 'ssh' | 'gpg'; id: string; label: string; key: () => Promise<string>; fingerprint?: string }

/** Adds a public key to the connected GitHub or GitLab account. */
export function AccountKeyUpload(props: { keys: SigningKeys | undefined; exportGpg: (fingerprint: string) => Promise<string> }): JSX.Element {
  const [connected] = createResource(async () => {
    const all: { id: 'github' | 'gitlab'; label: string }[] = [{ id: 'github', label: 'GitHub' }, { id: 'gitlab', label: 'GitLab' }];
    const flags = await Promise.all(all.map(p => invoke<boolean>('cmd_is_provider_authenticated', { provider: p.id }).catch(() => false)));
    return all.filter((_, i) => flags[i]);
  });
  const [provider, setProvider] = createSignal<'github' | 'gitlab' | null>(null);
  const current = () => provider() ?? connected()?.[0]?.id ?? null;
  const [accountKeys, { refetch }] = createResource(current, (p) => invoke<AccountKeys>('cmd_list_account_keys', { provider: p }));

  const choices = createMemo<UploadChoice[]>(() => {
    const k = props.keys;
    if (!k) return [];
    const ssh = [...k.ssh_files, ...k.ssh_agent.filter(a => !k.ssh_files.some(f => f.fingerprint === a.fingerprint))].map(s => ({
      kind: 'ssh' as const, id: `ssh:${s.fingerprint}`, label: `SSH ${s.key_type} ${s.comment || s.path || ''} (${s.fingerprint})`, key: async () => s.public_key,
    }));
    const gpg = k.gpg.filter(g => g.can_sign && !g.expired && !g.revoked).map(g => ({
      kind: 'gpg' as const, id: `gpg:${g.fingerprint}`, label: `GPG ${g.uids[0] ?? g.key_id} (${g.key_id})`, key: () => props.exportGpg(g.fingerprint), fingerprint: g.fingerprint,
    }));
    return [...ssh, ...gpg];
  });
  const [choiceId, setChoiceId] = createSignal<string | null>(null);
  const choice = () => choices().find(c => c.id === choiceId()) ?? choices()[0];
  const [title, setTitle] = createSignal('');
  const [auth, setAuth] = createSignal(true);
  const [signing, setSigning] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const alreadyOn = (): KeyList[] => {
    const c = choice();
    const keys = settled(accountKeys)?.keys ?? [];
    if (!c) return [];
    if (c.kind === 'gpg') return keyOnAccount(keys, 'gpg', c.fingerprint ?? '') ? ['gpg'] : [];
    const line = props.keys?.ssh_files.concat(props.keys.ssh_agent).find(s => `ssh:${s.fingerprint}` === c.id)?.public_key ?? '';
    return (['ssh_auth', 'ssh_signing'] as KeyList[]).filter(l => keyOnAccount(keys, l, line));
  };

  async function upload() {
    const c = choice();
    const p = current();
    if (!c || !p || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const key = await c.key();
      const result = await invoke<AddedKey>('cmd_add_account_key', {
        provider: p, kind: c.kind, title: title().trim() || 'Gitsu', key,
        auth: c.kind === 'ssh' ? auth() : null, signing: c.kind === 'ssh' ? signing() : null, fingerprint: c.fingerprint ?? null,
      });
      const name = p === 'github' ? 'GitHub' : 'GitLab';
      if (result.added.length) showToast(`Key added to ${name}`, 'success', result.added.map(l => KEY_LIST_LABELS[l]).join(', '));
      else showToast(`The key is already on ${name}`, 'info', result.already_present.map(l => KEY_LIST_LABELS[l]).join(', '));
      void refetch();
    } catch (e) {
      setError(errorMessage(e, 'Could not add the key'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Show when={connected()?.length} fallback={<p class="settings-hint">Connect a GitHub or GitLab account in the <button class="link-btn" type="button" onClick={() => openModal('settings', 'accounts')}>Accounts</button> tab to add your keys to it.</p>}>
      <div class="sg-form">
        <div class="lc-grid2">
          <div>
            <label class="form-label" for="ak-provider">Account</label>
            <select id="ak-provider" class="form-input" value={current() ?? ''} onChange={e => setProvider(e.currentTarget.value as 'github' | 'gitlab')}>
              <For each={connected()}>{(p) => <option value={p.id}>{p.label}</option>}</For>
            </select>
          </div>
          <div>
            <label class="form-label" for="ak-title">Title</label>
            <input id="ak-title" class="form-input" value={title()} placeholder="Gitsu" onInput={e => setTitle(e.currentTarget.value)} />
          </div>
        </div>
        <label class="form-label" for="ak-key">Key</label>
        <Show when={choices().length} fallback={<p class="settings-hint">No public key found: create one above.</p>}>
          <select id="ak-key" class="form-input" value={choice()?.id ?? ''} onChange={e => setChoiceId(e.currentTarget.value)}>
            <For each={choices()}>{(c) => <option value={c.id}>{c.label}</option>}</For>
          </select>
        </Show>
        <Show when={choice()?.kind === 'ssh'}>
          <div class="lc-row">
            <label class="form-checkbox"><input type="checkbox" checked={auth()} onChange={e => setAuth(e.currentTarget.checked)} /> Authentication (push / pull)</label>
            <label class="form-checkbox"><input type="checkbox" checked={signing()} onChange={e => setSigning(e.currentTarget.checked)} /> Signing (verified commits)</label>
          </div>
        </Show>
        <Show when={alreadyOn().length}>
          <p class="settings-hint">Already on this account for: {alreadyOn().map(l => KEY_LIST_LABELS[l]).join(', ')}.</p>
        </Show>
        <For each={settled(accountKeys)?.errors ?? []}>{(e) => <p class="settings-hint error">{e}</p>}</For>
        <Show when={accountKeys.error}><LoadError error={accountKeys.error} fallback="Could not list the account keys" onRetry={() => void refetch()} /></Show>
        <Show when={error()}><span class="form-error" role="alert">{error()}</span></Show>
        <div class="lc-row">
          <button class="btn-primary" disabled={!choice() || busy() || (choice()?.kind === 'ssh' && !auth() && !signing())} onClick={() => void upload()}
            aria-describedby={choice()?.kind === 'ssh' && !auth() && !signing() ? 'ak-why' : undefined}>
            {busy() ? 'Adding…' : `Add to ${current() === 'gitlab' ? 'GitLab' : 'GitHub'}`}
          </button>
          <Show when={!busy() && choice()?.kind === 'ssh' && !auth() && !signing()}><span class="modal-why" id="ak-why">Tick Authentication or Signing</span></Show>
          {/* No count until the list is read: "0 keys" while loading is not a real value. */}
          <Show when={settled(accountKeys)}>{(a) => <span class="lc-dim">{`${a().keys.length} key${a().keys.length === 1 ? '' : 's'} on the account`}</span>}</Show>
        </div>
      </div>
    </Show>
  );
}
