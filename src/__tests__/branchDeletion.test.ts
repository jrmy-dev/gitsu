import { describe, expect, it } from 'vitest';
import { deletionSummary, planBranchDeletion, type BranchDeleteInfo } from '../utils/branchDeletion';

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
    expect(text).toContain('done  + origin/done');
    expect(text).toContain('wip  (not fully merged)  + fork/wip-remote');
    expect(text).toContain('Not deleted:');
  });
});
