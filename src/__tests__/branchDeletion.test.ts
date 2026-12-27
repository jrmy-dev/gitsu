import { describe, expect, it, vi } from 'vitest';
import { deletionSummary, planBranchDeletion, type BranchDeleteInfo } from '../utils/branchDeletion';

const { invokeMock, confirmMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), confirmMock: vi.fn(async () => false) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('../components/ConfirmDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/ConfirmDialog')>()),
  confirm: confirmMock,
}));
import { deleteBranches } from '../utils/refActions';

const info = (name: string, o: Partial<BranchDeleteInfo> = {}): BranchDeleteInfo =>
  ({ name, exists: true, is_head: false, worktree: null, unmerged: false, merged_into_head: true, remote_branch: null, remote_merged_into_head: true, ...o });

describe('planBranchDeletion', () => {
  const infos = [
    info('main', { is_head: true }),
    info('wt', { worktree: '/repos/wt' }),
    info('gone', { exists: false }),
    info('done', { remote_branch: ['origin', 'done'] }),
    info('wip', { unmerged: true, merged_into_head: false, remote_branch: ['fork', 'wip-remote'] }),
    info('pushed', { merged_into_head: false, remote_branch: ['origin', 'pushed'] }),
    info('ahead', { remote_branch: ['origin', 'ahead'], remote_merged_into_head: false }),
  ];

  it('refuses the current branch and branches of other worktrees', () => {
    const plan = planBranchDeletion(infos, false);
    expect(plan.deletable.map(i => i.name)).toEqual(['done', 'wip', 'pushed', 'ahead']);
    expect(plan.unmerged).toEqual(['wip']);
    expect(plan.refused.map(r => r.name)).toEqual(['main', 'wt', 'gone']);
    expect(plan.refused[1].reason).toContain('/repos/wt');
    expect(plan.remote).toEqual([]);
  });

  it('adds the upstream branches when deleting local and remote', () => {
    const plan = planBranchDeletion(infos, true);
    expect(plan.remote).toEqual(['origin/done', 'fork/wip-remote', 'origin/pushed', 'origin/ahead']);
    // Pushed but not in HEAD, or the remote branch has commits HEAD lacks: deleting it
    // everywhere loses commits.
    expect(plan.unmerged).toEqual(['wip', 'pushed', 'ahead']);
    const text = deletionSummary(plan);
    // The remote branch sits on its own line under its branch.
    expect(text).toContain('done\n  origin/done');
    expect(text).toContain('wip  (not fully merged)\n  fork/wip-remote');
    expect(text).not.toContain('+');
    expect(text).toContain('Not deleted:');
  });
});

describe('deleteBranches confirm', () => {
  const ask = async (infos: BranchDeleteInfo[], withRemote: boolean) => {
    invokeMock.mockReset().mockResolvedValue(infos);
    confirmMock.mockClear();
    await deleteBranches('r1', infos.map(i => i.name), withRemote);
    return (confirmMock.mock.calls[0] as unknown as [Record<string, unknown>])[0];
  };

  it('names one branch and its remote branch, and is red only for the remote deletion', async () => {
    const c = await ask([info('feature', { remote_branch: ['origin', 'feature'] })], true);
    expect(c.title).toBe('Delete branch “feature” and its remote branch?');
    expect(String(c.message).split('\n')[0]).toBe('The local branch and “origin/feature” are deleted.');
    expect(c.confirmLabel).toBe('Delete both');
    expect(c.dangerConfirm).toBe(true);
  });

  it('keeps a local-only deletion out of red, worded for one or several branches', async () => {
    const one = await ask([info('feature')], false);
    expect(one.title).toBe('Delete branch “feature”?');
    expect(one.confirmLabel).toBe('Delete branch');
    expect(one.dangerConfirm).toBe(false);
    const two = await ask([info('a'), info('b')], false);
    expect(two.title).toBe('Delete 2 branches?');
    expect(two.confirmLabel).toBe('Delete 2 branches');
    // Merged branches only: the confirm says no commit is lost, Undo on its own line.
    expect(two.message).toBe('Nothing is lost: their commits are already merged elsewhere.\nUndo can bring the last deleted branch back.');
    const mixed = await ask([info('a'), info('b', { unmerged: true, merged_into_head: false })], false);
    expect(String(mixed.message).split('\n')[0]).toBe('The local branches are deleted; branches on remotes are kept.');
  });
});
