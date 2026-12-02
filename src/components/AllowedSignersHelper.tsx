import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { clearSignatures } from '../stores/signatures';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import type { SigningKeys, SshPublicKey } from '../utils/signing';

interface SignersInfo { configured: string | null; default_path: string; email: string | null; entries: number }
interface AddedSigner { path: string; added: boolean; configured: boolean }

/** Lists one of your SSH public keys in the allowed signers file, creating and configuring it when needed. */
export function AllowedSignersHelper(props: { keys: SigningKeys | undefined; onChanged: () => void }): JSX.Element {
  const [info, { refetch }] = createResource(() => invoke<SignersInfo>('cmd_allowed_signers_info'));
  const keys = createMemo<SshPublicKey[]>(() => {
    const k = props.keys;
    if (!k) return [];
    return [...k.ssh_files, ...k.ssh_agent.filter(a => !k.ssh_files.some(f => f.fingerprint === a.fingerprint))];
  });
  const [email, setEmail] = createSignal<string | null>(null);
  const [fingerprint, setFingerprint] = createSignal<string | null>(null);
  const emailValue = () => email() ?? info()?.email ?? '';
  const key = () => keys().find(k => k.fingerprint === fingerprint()) ?? keys()[0];
  const [busy, setBusy] = createSignal(false);

  const blocker = (): string | null => {
    if (!emailValue().trim()) return 'Enter the e-mail the commits are made with';
    if (/\s/.test(emailValue().trim())) return 'The e-mail cannot contain spaces';
    if (!key()) return 'No SSH public key found: create one above';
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
        <Show when={info()} fallback="Reading the allowed signers setting…">
          {(i) => (
            <Show when={i().configured} fallback={<>No allowed signers file is configured: adding a key creates <code>{i().default_path}</code> and sets <code>gpg.ssh.allowedSignersFile</code> in your global Git config.</>}>
              <code>{i().configured}</code> lists {i().entries} key{i().entries === 1 ? '' : 's'}.
            </Show>
          )}
        </Show>
      </p>
      <div class="lc-grid2">
        <div>
          <label class="form-label" for="signers-email">E-mail</label>
          <input id="signers-email" class="form-input" value={emailValue()} onInput={e => setEmail(e.currentTarget.value)} />
        </div>
        <div>
          <label class="form-label" for="signers-key">SSH public key</label>
          <select id="signers-key" class="form-input" disabled={!keys().length} value={key()?.fingerprint ?? ''} onChange={e => setFingerprint(e.currentTarget.value)}>
            <For each={keys()} fallback={<option value="">No key found</option>}>
              {(k) => <option value={k.fingerprint}>{k.comment || k.path || k.key_type} · {k.fingerprint}</option>}
            </For>
          </select>
        </div>
      </div>
      <div class="lc-row" style="margin-top:6px">
        <button class="btn-secondary" disabled={busy() || !!blocker()} onClick={() => void add()}>{busy() ? 'Adding…' : 'Add to allowed signers'}</button>
        <Show when={blocker()}><span class="lc-dim">{blocker()}</span></Show>
      </div>
    </div>
  );
}
