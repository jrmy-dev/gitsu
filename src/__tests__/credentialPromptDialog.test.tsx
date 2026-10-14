import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { CredentialPromptHost } from '../components/CredentialPrompt';
import { receiveRequest, closeRequest, pendingRequests } from '../stores/credentialPrompts';

let dispose: (() => void) | undefined;
const flush = () => new Promise(r => setTimeout(r, 0));
const key = (k: string, target: Element) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

beforeEach(() => {
  invoke.mockClear();
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(() => <CredentialPromptHost />, host);
});
afterEach(() => {
  for (const r of pendingRequests()) closeRequest(r.id);
  dispose?.();
  document.body.innerHTML = '';
});

describe('credential prompt dialog', () => {
  it('submits username and masked password with Enter', async () => {
    receiveRequest({ id: 'c1', notice: false, kind: 'credentials', host: 'git.example', url: 'https://git.example/r.git', username: 'me', rejected: true, can_remember: true });
    await flush();
    expect(document.querySelector('.cred-dialog')?.textContent).toContain('rejected');
    const secret = document.querySelector<HTMLInputElement>('input[type=password]')!;
    expect(document.activeElement).toBe(secret);
    secret.value = 'tok';
    secret.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('.cred-toggle')!.click();
    expect(secret.type).toBe('text');
    key('Enter', secret);
    await flush();
    expect(invoke).toHaveBeenCalledWith('cmd_answer_credential_request', { id: 'c1', answer: { username: 'me', secret: 'tok', remember: false } });
    expect(document.querySelector('.cred-dialog')).toBeNull();
  });

  it('cancels with Escape and starts trust prompts on Cancel', async () => {
    receiveRequest({ id: 'h1', notice: false, kind: 'unknown_host_key', host: 'git.example', port: 22, key_type: 'ssh-ed25519', fingerprint: 'SHA256:abc', other_key_types: [] });
    await flush();
    expect(document.activeElement?.textContent).toBe('Cancel');
    expect(document.querySelector('.cred-mono')?.textContent).toBe('SHA256:abc');
    key('Escape', document.activeElement!);
    await flush();
    expect(invoke).toHaveBeenCalledWith('cmd_answer_credential_request', { id: 'h1', answer: null });
  });

  it('offers no override for a changed host key', async () => {
    receiveRequest({
      id: 'x1', notice: true, kind: 'changed_host_key', host: 'git.example', port: 22, key_type: 'ssh-ed25519',
      fingerprint: 'SHA256:new', known_fingerprint: 'SHA256:old', known_hosts_path: '~/.ssh/known_hosts', fix_command: 'ssh-keygen -R git.example',
    });
    await flush();
    const buttons = [...document.querySelectorAll('.confirm-actions button')].map(b => b.textContent);
    expect(buttons).toEqual(['Close']);
    expect(document.querySelector('.cred-dialog')?.textContent).toContain('ssh-keygen -R git.example');
    (document.querySelector('.cred-cancel') as HTMLButtonElement).click();
    await flush();
    expect(invoke).not.toHaveBeenCalled();
    expect(document.querySelector('.cred-dialog')).toBeNull();
  });
});
