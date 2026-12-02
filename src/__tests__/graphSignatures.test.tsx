import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { Graph } from '../components/Graph';
import { commitShasIn, SIGNATURE_SETTLE_MS } from '../components/graph/signatureMarks';
import type { GraphRow } from '../components/graph/graphModel';
import {
  clearSignatures, MAX_PER_CALL, requestSignatures, shasToRequest, signatureGeneration, signatureOf,
} from '../stores/signatures';
import { setActiveRepoId, setOpenRepos, type ManagedRepo } from '../stores/repoStore';
import type { CommitInfo } from '../types';
import type { SignatureInfo } from '../utils/signing';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const flush = () => new Promise(r => setTimeout(r, 0));
const sha = (n: number) => `${n}`.padStart(40, 'a');
const status = (s: string, st: SignatureInfo['status'] = 'verified'): SignatureInfo => ({
  sha: s, status: st, format: st === 'not_signed' ? null : 'ssh', signer: st === 'not_signed' ? null : 'ann@x.com',
  key_id: null, fingerprint: null, detail: null,
});
const signatureCalls = () => mockInvoke.mock.calls.filter(c => c[0] === 'cmd_get_signature_statuses') as unknown as [string, { repoId: string; shas: string[] }][];

const answerAll = (cmd: string, args?: { shas: string[] }) =>
  Promise.resolve(cmd === 'cmd_get_signature_statuses' && args ? args.shas.map(s => status(s)) : null);

function row(s: string, kind: GraphRow['kind'] = 'commit'): GraphRow {
  return { sha: s, parents: [], kind, commit: {} as CommitInfo };
}

describe('visible commits', () => {
  it('lists the commit rows of the range only', () => {
    const rows = [row('WIP', 'wip'), row(sha(1)), row(sha(2), 'stash'), row(sha(3)), row('WT:/x', 'worktree'), row(sha(5))];
    expect(commitShasIn(rows, 0, 3)).toEqual([sha(1), sha(3)]);
    expect(commitShasIn(rows, -4, 99)).toEqual([sha(1), sha(3), sha(5)]);
    expect(commitShasIn(rows, 0, -1)).toEqual([]);
  });
});

describe('shasToRequest', () => {
  it('keeps full ids once, skips the known ones and caps the batch', () => {
    const known = new Set([sha(2)]);
    expect(shasToRequest([sha(1), sha(1).toUpperCase(), sha(2), 'abc1234', sha(3)], s => known.has(s))).toEqual([sha(1), sha(3)]);
    expect(shasToRequest(['b'.repeat(64)], () => false)).toEqual(['b'.repeat(64)]);
    const many = Array.from({ length: MAX_PER_CALL + 50 }, (_, i) => i.toString(16).padStart(40, '0'));
    expect(shasToRequest(many, () => false)).toHaveLength(MAX_PER_CALL);
  });
});

describe('requestSignatures', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(answerAll);
  });

  it('asks once per batch and never again for known or pending ids', async () => {
    const pending = requestSignatures('batch', [sha(1), sha(2)]);
    void requestSignatures('batch', [sha(2), sha(3)]);   // sha(2) is in flight
    await pending;
    await flush();
    expect(signatureCalls().map(c => c[1].shas)).toEqual([[sha(1), sha(2)], [sha(3)]]);
    expect(signatureOf('batch', sha(1))?.status).toBe('verified');

    await requestSignatures('batch', [sha(1), sha(2), sha(3)]);
    expect(signatureCalls()).toHaveLength(2);
    // Another repository may trust other keys: its statuses are separate.
    await requestSignatures('fork', [sha(1)]);
    expect(signatureCalls()[2][1]).toEqual({ repoId: 'fork', shas: [sha(1)] });
  });

  it('drops an answer that arrives after the statuses were forgotten', async () => {
    let answer!: (v: SignatureInfo[]) => void;
    mockInvoke.mockImplementation((cmd: string) => (cmd === 'cmd_get_signature_statuses'
      ? new Promise(r => { answer = r; })
      : Promise.resolve(null)));
    const generation = signatureGeneration();
    const pending = requestSignatures('stale', [sha(7)]);
    await clearSignatures();
    expect(signatureGeneration()).toBe(generation + 1);
    answer([status(sha(7), 'bad')]);
    await pending;
    expect(signatureOf('stale', sha(7))).toBeUndefined();

    // The id is no longer pending: it is asked again.
    mockInvoke.mockImplementation(answerAll);
    await requestSignatures('stale', [sha(7)]);
    expect(signatureOf('stale', sha(7))?.status).toBe('verified');
  });
});

describe('graph signature marks', () => {
  const repo: ManagedRepo = {
    id: 'sig', path: '/repos/sig', name: 'sig', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
    ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0,
  };
  const all: CommitInfo[] = Array.from({ length: 30 }, (_, i) => ({
    sha: sha(i), parents: i < 29 ? [sha(i + 1)] : [], author: 'Ann Lee', author_email: 'ann@x.com', date: 1_700_000_000 - i * 60,
    message: `feat: change ${i}`, message_short: `feat: change ${i}`,
    refs: i === 0 ? [{ name: 'main', kind: 'branch' as const, is_head: true }] : [],
  }));
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const sizes = ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const;
  const saved = sizes.map(k => Object.getOwnPropertyDescriptor(HTMLElement.prototype, k));

  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = function () {
      return { x: 0, y: 0, top: 0, left: 0, bottom: 600, right: 900, width: 900, height: 600, toJSON() {} } as DOMRect;
    };
    for (const k of sizes) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => (k.endsWith('Height') ? 600 : 900) });
    host = document.createElement('div');
    document.body.appendChild(host);
    setOpenRepos([repo]);
    setActiveRepoId('sig');
    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string, args: { skip: number; limit: number | null; shas: string[] }) => {
      if (cmd === 'cmd_graph_commits') return Promise.resolve({ commits: all.slice(args.skip, args.limit === null ? 30 : args.skip + args.limit), total: 30, walk_id: 'w' });
      if (cmd === 'cmd_list_stashes') return Promise.resolve([]);
      if (cmd === 'cmd_get_signature_statuses') return Promise.resolve(args.shas.map(s => status(s, s === sha(0) ? 'verified' : s === sha(1) ? 'bad' : 'not_signed')));
      return Promise.resolve(null);
    });
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
    host.remove();
    HTMLElement.prototype.getBoundingClientRect = rect;
    sizes.forEach((k, i) => { const d = saved[i]; if (d) Object.defineProperty(HTMLElement.prototype, k, d); });
  });

  // Rendering the graph takes several seconds on a busy machine: allow more than the 5 s default.
  it('asks for the visible commits in one call once settled and marks the signed ones', { timeout: 30_000 }, async () => {
    // Fake timers: the settle delay elapses only when the test says so, whatever the machine load.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    dispose = render(() => <Graph repoId="sig" />, host);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(signatureCalls()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SIGNATURE_SETTLE_MS + 50);

    const calls = signatureCalls();
    expect(calls).toHaveLength(1);
    const rendered = [...host.querySelectorAll('.gr-row')].length;
    expect(calls[0][1].repoId).toBe('sig');
    expect(calls[0][1].shas).toEqual(all.slice(0, rendered).map(c => c.sha));

    const rows = [...host.querySelectorAll<HTMLElement>('.gr-row')];
    expect(rows[0].querySelector('.sig-mark')?.getAttribute('aria-label')).toBe('Signature: Verified');
    expect(rows[0].querySelector('.sig-mark')?.getAttribute('title')).toContain('Signer: ann@x.com');
    expect(rows[1].querySelector('.sig-mark.sig-bad')).not.toBeNull();
    expect(rows[2].querySelector('.sig-mark')).toBeNull();   // not signed: nothing

    // Forgetting the statuses (signing settings changed) asks for the visible commits again.
    await clearSignatures();
    await vi.advanceTimersByTimeAsync(SIGNATURE_SETTLE_MS + 50);
    expect(signatureCalls()).toHaveLength(2);
    expect(host.querySelector('.gr-row .sig-mark')).not.toBeNull();
  });
});
