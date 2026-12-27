import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const invoke = vi.fn((_cmd: string, args: { shas: string[] }) => Promise.resolve(args.shas.map(sha => ({
  sha, status: sha === SHA_A ? 'verified' : 'not_signed', format: sha === SHA_A ? 'ssh' : null,
  signer: sha === SHA_A ? 'jane@example.com' : null, key_id: null, fingerprint: sha === SHA_A ? 'SHA256:abc' : null, detail: null,
}))));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...(args as [string, { shas: string[] }])) }));

import { SignatureBadge } from '../components/SignatureBadge';

const flush = () => new Promise(r => setTimeout(r, 0));
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; });

describe('SignatureBadge', () => {
  it('batches requests, shows the status and the details on click', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    dispose = render(() => (
      <>
        <SignatureBadge repoId="r1" sha={SHA_A} />
        <SignatureBadge repoId="r1" sha={SHA_B} />
        <SignatureBadge repoId="r1" sha={SHA_B} showUnsigned />
        <SignatureBadge repoId="r1" sha={SHA_B} showUnsigned plainUnsigned />
      </>
    ), host);
    await flush();
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][1].shas.sort()).toEqual([SHA_A, SHA_B]);
    const badges = [...host.querySelectorAll<HTMLButtonElement>('.sig-badge')];
    expect(badges.map(b => b.textContent)).toEqual(['Verified', 'Not signed']);
    expect(badges[0].querySelector('.sig-icon svg')).not.toBeNull();
    expect(badges[1].querySelector('.sig-icon')).toBeNull();
    expect(badges[0].title).toContain('Signer: jane@example.com');
    expect(host.querySelector('.sig-plain')?.textContent).toBe('Not signed');
    badges[0].click();
    expect(host.querySelector('.sig-panel')?.textContent).toContain('SHA256:abc');
    const fpr = host.querySelector<HTMLElement>('.sig-panel .sig-fpr');
    expect(fpr?.textContent).toBe('SHA256:abc');
    expect(fpr?.title).toBe('SHA256:abc');
  });

  it('never reuses a status verified in another repository', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const before = invoke.mock.calls.length;
    dispose = render(() => <SignatureBadge repoId="fork" sha={SHA_A} />, host);
    await flush();
    await flush();
    expect(invoke.mock.calls.length).toBe(before + 1);
    expect((invoke.mock.calls[before][1] as unknown as { repoId: string }).repoId).toBe('fork');
  });
});
