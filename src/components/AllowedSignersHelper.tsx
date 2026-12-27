import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { clearSignatures } from '../stores/signatures';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import type { SigningKeys, SshPublicKey } from '../utils/signing';
import { PathCode } from './primitives';

interface SignersInfo { configured: string | null; default_path: string; email: string | null; entries: number }
interface AddedSigner { path: string; added: boolean; configured: boolean }

/**
 * Lists one of your SSH public keys in the allowed signers file, creating and configuring it when needed.
 * `keysState`: whether the key list is still loading, failed, or ready, so an empty list is not read as "no key".
 */
export function AllowedSignersHelper(props: { keys: SigningKeys | undefined; keysState: 'loading' | 'error' | 'ready'; onChanged: () => void }): JSX.Element {
  const [info, { refetch }] = createResource(() => invoke<SignersInfo>('cmd_allowed_signers_info'));
  // Reading an errored resource throws; and "not configured" would state a fact that could not be read.
  const unreadable = () => !!info.error;
  const infoValue = () => (info.error ? undefined : info());
  const keys = createMemo<SshPublicKey[]>(() => {
    const k = props.keys;
    if (!k) return [];
    return [...k.ssh_files, ...k.ssh_agent.filter(a => !k.ssh_files.some(f => f.fingerprint === a.fingerprint))];
  });
  const [email, setEmail] = createSignal<string | null>(null);
  const [fingerprint, setFingerprint] = createSignal<string | null>(null);
  const emailValue = () => email() ?? infoValue()?.email ?? '';
  const key = () => keys().find(k => k.fingerprint === fingerprint()) ?? keys()[0];
  const [busy, setBusy] = createSignal(false);

  const blocker = (): string | null => {
    if (unreadable()) return 'The Git config could not be read';
    if (!emailValue().trim()) return 'Enter the email the commits are made with';
    if (/\s/.test(emailValue().trim())) return 'The email cannot contain spaces';
    if (!key()) {
      if (props.keysState === 'loading') return 'Looking for keys…';
      return props.keysState === 'error' ? 'The keys could not be listed: see Available keys below' : 'No SSH public key found: create one below';
    }
    return null;
  };

  async function add() {
    const k = key();
    if (!k || blocker() || busy()) return;
    setBusy(true);
    try {
      const r = await invoke<AddedSigner>('cmd_add_allowed_signer', { email: emailValue().trim(), publicKey: k.public_key });
      showToast(r.added ? 'Key added to the allowed signers' : 'This key was already listed', 'success', r.configured ? `${r.path} is now used as gpg.ssh.allowedSignersFile` : r.path);
      await clearSignatures();
      await refetch();
      props.onChanged();
    } catch (e) {
      toastError(e, 'Could not update the allowed signers file');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="sg-section">
      <h3>Allowed signers</h3>
      <p class="settings-hint">
        <Show when={!unreadable()} fallback={<span class="lc-dim">Unknown until the Git config can be read.</span>}>
        <Show when={infoValue()} fallback="Reading the allowed signers setting…">
          {(i) => (
            <Show when={i().configured} fallback={<>No allowed signers file is configured: adding a key creates <PathCode path={i().default_path} /> and sets <code>gpg.ssh.allowedSignersFile</code> in your global Git config.</>}>
              <PathCode path={i().configured!} /> lists {i().entries} key{i().entries === 1 ? '' : 's'}.
            </Show>
          )}
        </Show>
        </Show>
      </p>
      {/* Stacked at the long-field width: side by side, a noreply address and the key were both cut mid-word. */}
      <div class="sg-form">
        <label class="form-label" for="signers-email">Email</label>
        <input id="signers-email" class="form-input w-lg" value={emailValue()} onInput={e => setEmail(e.currentTarget.value)} />
        <label class="form-label" for="signers-key">SSH public key</label>
        <select id="signers-key" class="form-input w-lg" disabled={!keys().length} value={key()?.fingerprint ?? ''} onChange={e => setFingerprint(e.currentTarget.value)}>
          <For each={keys()} fallback={<option value="">{props.keysState === 'loading' ? 'Looking for keys…' : props.keysState === 'error' ? 'Keys could not be listed' : 'No key found'}</option>}>
            {(k) => <option value={k.fingerprint}>{k.comment || k.path || k.key_type} · {k.fingerprint}</option>}
          </For>
        </select>
      </div>
      <div class="lc-row sg-actions">
        <button class="btn-secondary" disabled={busy() || !!blocker()} onClick={() => void add()}>{busy() ? 'Adding…' : 'Add to allowed signers'}</button>
        <Show when={blocker()}><span class="lc-dim">{blocker()}</span></Show>
      </div>
    </div>
  );
}
