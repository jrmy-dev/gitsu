// Deleting several branches: what can go, what cannot and why, what needs a force delete.

export interface BranchDeleteInfo {
  name: string;
  exists: boolean;
  is_head: boolean;
  worktree: string | null;
  unmerged: boolean;
  merged_into_head: boolean;
  /** `[remote, branch]` of the upstream when it exists on the remote. */
  remote_branch: [string, string] | null;
  /** The upstream's last fetched tip is reachable from HEAD (true without an upstream). */
  remote_merged_into_head: boolean;
}

export interface DeletionPlan {
  /** Branches to delete (unmerged ones only after a force confirmation). */
  deletable: BranchDeleteInfo[];
  /** Commits would be lost: not reachable from HEAD nor (when the remote branch is kept) its upstream. */
  unmerged: string[];
  refused: { name: string; reason: string }[];
  /** `remote/branch` deleted too when deleting local and remote. */
  remote: string[];
}

// Reasons follow "name: " in the summary: a second colon or a dash would split the line, so the advice goes in parentheses.
export function planBranchDeletion(infos: BranchDeleteInfo[], withRemote: boolean): DeletionPlan {
  const plan: DeletionPlan = { deletable: [], unmerged: [], refused: [], remote: [] };
  for (const i of infos) {
    if (!i.exists) plan.refused.push({ name: i.name, reason: 'no longer exists' });
    else if (i.is_head) plan.refused.push({ name: i.name, reason: 'checked out (switch to another branch first)' });
    else if (i.worktree) plan.refused.push({ name: i.name, reason: `checked out in the worktree at ${i.worktree} (remove that worktree or switch it to another branch)` });
    else {
      plan.deletable.push(i);
      const remoteToo = withRemote && !!i.remote_branch;
      // Deleting the remote branch too: only commits reachable from HEAD survive, on both
      // the local branch and the remote one (someone else may have pushed to it).
      if (remoteToo ? !i.merged_into_head || !i.remote_merged_into_head : i.unmerged) plan.unmerged.push(i.name);
      if (remoteToo) plan.remote.push(`${i.remote_branch![0]}/${i.remote_branch![1]}`);
    }
  }
  return plan;
}

/** The confirmation's detail block: one line per branch, then what is skipped. */
export function deletionSummary(plan: DeletionPlan): string {
  const lines = plan.deletable.map(i => {
    const remote = plan.remote.find(r => i.remote_branch && r === `${i.remote_branch[0]}/${i.remote_branch[1]}`);
    // The remote branch on its own line under its branch: a "+" suffix read as an option, not a second deletion.
    return `${i.name}${plan.unmerged.includes(i.name) ? '  (not fully merged)' : ''}${remote ? `\n  ${remote}` : ''}`;
  });
  if (plan.refused.length) lines.push('', 'Not deleted:', ...plan.refused.map(r => `${r.name}: ${r.reason}`));
  return lines.join('\n');
}
