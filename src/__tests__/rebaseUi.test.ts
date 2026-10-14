import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { abortCommand, canSkipStep, continuesWithSequencer, progressLabel, toOpState } from '../components/RepoStateBanner';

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
      .toBe('2 conflicted files at abc1234 fix (2/5)');
    expect(progressLabel('rebase', 0, { kind: 'edit', commit: 'abc1234 fix', step: 3, total: 5 }))
      .toBe('stopped to edit at abc1234 fix (3/5) — amend or split it, then continue');
    expect(progressLabel('rebase', 0, null)).toBe('stopped — ready to continue');
    expect(progressLabel('merge', 0, null)).toBe('ready to commit');
    expect(progressLabel('am', 0, { kind: 'stopped', commit: 'Add x', step: 1, total: 2 }, true))
      .toBe('the patch at Add x (1/2) could not be applied — skip it or abort');
    expect(progressLabel('am', 0, { kind: 'stopped', commit: 'Add x', step: 1, total: 2 }, false))
      .toBe('stopped at Add x (1/2) — ready to continue');
    expect(progressLabel('rebase', 0, null, true)).toBe('stopped — ready to continue');
  });
});
