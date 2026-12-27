import { describe, it, expect, vi } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { abortCommand, canSkipStep, continueHint, continuesWithSequencer, progressLabel, RepoStateBanner, toOpState } from '../components/RepoStateBanner';
import { setActiveRepoId } from '../stores/repoStore';
import { InteractiveRebaseModal, rebaseSummary } from '../components/InteractiveRebaseModal';
import type { RebasePreview } from '../types';

describe('interactive rebase preview summary', () => {
  const commit = (sha: string, action: string) => ({ sha, action, message: sha, author: 'a' });
  const preview = (actions: string[], removed: string[], squashed: Record<string, string[]>, result: number) => ({
    plan: { onto: 'main', commits: actions.map((a, i) => commit(`c${i}`, a)) },
    estimated_result_commits: result,
    removed_commits: removed,
    squashed_into: squashed,
  }) as unknown as RebasePreview;

  it('states only the non-zero counts from the plan', () => {
    expect(rebaseSummary(preview(['pick', 'reword', 'squash', 'drop'], ['c3'], { c1: ['c2'] }, 2)))
      .toBe('Rewrites 4 commits into 2: 1 dropped, 1 squashed, 1 reworded');
    expect(rebaseSummary(preview(['pick'], [], {}, 1))).toBe('Rewrites 1 commit into 1.');
  });
});

describe('paused rebase / git am banner', () => {
  it('maps git am to its own state, continued like a rebase', () => {
    expect(toOpState('am')).toBe('am');
    expect(continuesWithSequencer('am')).toBe(true);
    expect(continuesWithSequencer('cherry-pick')).toBe(false);
    expect(abortCommand('am')).toBe('cmd_abort_rebase');
    expect(abortCommand('merge')).toBe('cmd_abort_merge');
    expect(canSkipStep('am')).toBe(true);
  });

  it('explains why the rebase stopped', () => {
    expect(progressLabel('rebase', 2, { kind: 'conflicts', commit: 'abc1234 fix', step: 2, total: 5 }))
      .toBe('2 conflicted files · abc1234 fix · step 2/5');
    expect(progressLabel('rebase', 0, { kind: 'edit', commit: 'abc1234 fix', step: 3, total: 5 }))
      .toBe('stopped to edit · abc1234 fix · step 3/5');
    expect(progressLabel('rebase', 0, null)).toBe('ready to continue');
    expect(progressLabel('merge', 0, null)).toBe('ready to commit');
    expect(progressLabel('am', 0, { kind: 'stopped', commit: 'Add x', step: 1, total: 2 }, true))
      .toBe('patch could not be applied · Add x · step 1/2');
    expect(progressLabel('am', 0, { kind: 'stopped', commit: 'Add x', step: 1, total: 2 }, false))
      .toBe('ready to continue · Add x · step 1/2');
    expect(progressLabel('rebase', 0, null, true)).toBe('ready to continue');
  });

  it('moves the instruction to the Continue tooltip', () => {
    expect(continueHint('rebase', { kind: 'edit', commit: 'abc1234 fix', step: 3, total: 5 })).toBe('Amend or split the commit, then continue');
    expect(continueHint('am', { kind: 'stopped', commit: 'Add x', step: 1, total: 2 }, true)).toBe('The patch did not apply: skip it or abort');
    expect(continueHint('rebase', null)).toBeUndefined();
  });
});

describe('operation banner text', () => {
  const flush = () => new Promise(r => setTimeout(r, 0));
  const show = async (op: string, conflicts: number, theirs: string) => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_get_operation_state') return op;
      if (cmd === 'cmd_get_conflicts') return Array.from({ length: conflicts }, (_, i) => ({ path: `f${i}.ts` }));
      if (cmd === 'cmd_get_conflict_details') return { theirs_label: theirs };
      return null;
    });
    setActiveRepoId('r1');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => RepoStateBanner(), host);
    for (let i = 0; i < 5; i++) await flush();
    return { host, done: () => { dispose(); host.remove(); setActiveRepoId(null); } };
  };

  it('puts the count first, then the reverted commit, its SHA in mono', async () => {
    const { host, done } = await show('revert', 1, 'Revert of 3b542c8 feat(pricing): annual plans');
    expect(host.querySelector('.repo-state-meta')?.textContent).toBe('1 conflicted file · 3b542c8 feat(pricing): annual plans');
    expect(host.querySelector('.repo-state-meta .prose-sha')?.textContent).toBe('3b542c8');
    done();
  });

  it('names the commit it concludes on a secondary button once nothing conflicts', async () => {
    const { host, done } = await show('merge', 0, '');
    const btn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Commit merge');
    expect(btn?.className).toBe('btn-secondary');
    done();
  });

  it('keeps one glyph slot: the operation icon when paused, the warning triangle on conflicts', async () => {
    const paused = await show('merge', 0, '');
    expect(paused.host.querySelectorAll('.repo-state-icon svg')).toHaveLength(1);
    paused.done();
    const conflicted = await show('merge', 2, '');
    expect(conflicted.host.querySelector('.repo-state-banner.is-conflicted .repo-state-icon svg')).not.toBeNull();
    conflicted.done();
  });
});

describe('interactive rebase plan announcements', () => {
  const flush = () => new Promise(r => setTimeout(r, 0));
  it('says what a select or a move changed in one live region', async () => {
    const commit = (sha: string, order: number) => ({ sha, message: sha, author: 'a', action: 'pick', order });
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_get_status') return { staged: [], unstaged: [] };
      if (cmd === 'cmd_list_branches') return [{ name: 'main', is_local: true, is_head: false }];
      if (cmd === 'cmd_prepare_rebase') return { onto_sha: 'o', onto_branch: 'main', commits: [commit('aaaaaaa1', 0), commit('bbbbbbb2', 1)], current_idx: null };
      return null;
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => InteractiveRebaseModal({ repoId: 'r1', onClose: () => {} }), host);
    for (let i = 0; i < 3; i++) await flush();
    [...document.querySelectorAll<HTMLButtonElement>('.btn-primary')].find(b => b.textContent === 'Next')!.click();
    for (let i = 0; i < 3; i++) await flush();
    const status = () => document.querySelector('.rebase-body > .sr-only[role="status"]')?.textContent;

    const select = document.querySelectorAll<HTMLSelectElement>('.rebase-action-select')[1];
    select.value = 'drop';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(status()).toBe('bbbbbbb set to Drop');

    document.querySelector<HTMLButtonElement>('button[aria-label="Move bbbbbbb up"]')!.click();
    await flush();
    expect(status()).toBe('bbbbbbb moved to position 1 of 2');
    dispose();
    host.remove();
  });
});
