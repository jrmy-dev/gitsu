// Stacked pull requests: an open PR whose base branch is another open PR's head branch sits on
// top of it. The stack is derived from the open list, nothing is stored.
import type { PR } from '../types';

export interface StackEntry {
  pr: PR;
  /** 1-based position from the bottom (closest to the default branch). */
  position: number;
}

export interface Stack {
  entries: StackEntry[];
  /** Position of the pull request the stack was built for. */
  current: number;
  /** Other open pull requests share a branch of the stack (the stack forks): shown as a hint. */
  forked: boolean;
}

const isOpen = (p: PR) => p.state === 'Open' || p.state === 'Draft';

/** Open pull requests of this repository (a fork's branch names mean nothing here). */
function candidates(prs: PR[]): PR[] {
  return prs.filter(p => isOpen(p) && !p.from_fork);
}

/**
 * Branches that are never the middle of a stack: a release pull request `develop -> main` does not
 * make every feature pull request targeting `develop` stacked on it.
 */
const LONG_LIVED = /^(main|master|develop|development|dev|trunk|stable|release\/.+)$/i;

/** The open pull request whose head is `pr`'s base branch. */
export function parentOf(prs: PR[], pr: PR): PR | null {
  if (LONG_LIVED.test(pr.base_branch)) return null;
  return candidates(prs).find(p => p.number !== pr.number && p.head_branch === pr.base_branch && p.head_branch !== pr.head_branch && p.base_branch !== pr.base_branch) ?? null;
}

/** Open pull requests based on `pr`'s head branch, lowest number first. */
export function childrenOf(prs: PR[], pr: PR): PR[] {
  if (LONG_LIVED.test(pr.head_branch)) return [];
  return candidates(prs)
    .filter(p => p.number !== pr.number && p.base_branch === pr.head_branch && p.head_branch !== pr.head_branch)
    .sort((a, b) => a.number - b.number);
}

/** The stack `number` belongs to (bottom first), or null when it is not stacked with another pull request. */
export function buildStack(prs: PR[], number: number): Stack | null {
  const start = candidates(prs).find(p => p.number === number);
  if (!start) return null;
  const chain: PR[] = [start];
  const seen = new Set([start.number]);
  let forked = false;
  for (let up = parentOf(prs, start); up && !seen.has(up.number); up = parentOf(prs, up)) {
    chain.unshift(up);
    seen.add(up.number);
  }
  const current = chain.length;
  let top = start;
  for (;;) {
    const next = childrenOf(prs, top);
    if (next.length > 1) forked = true;
    const child = next.find(c => !seen.has(c.number));
    if (!child) break;
    chain.push(child);
    seen.add(child.number);
    top = child;
  }
  if (chain.length < 2) return null;
  return { entries: chain.map((pr, i) => ({ pr, position: i + 1 })), current, forked };
}

export function stackPositionLabel(stack: Stack): string {
  return `${stack.current} of ${stack.entries.length}`;
}

/** Open pull requests stacked on `pr` once it is merged: their base must move. */
export function dependentsOf(prs: PR[], pr: PR): PR[] {
  return childrenOf(prs, pr);
}

/** What to tell the user about the pull requests stacked on `merged`: before the merge, or after it. */
export function stackMergeNotice(merged: PR, dependents: PR[], targetBranch: string, after = false): string | null {
  if (!dependents.length) return null;
  const list = dependents.map(d => `#${d.number}`).join(', ');
  const one = dependents.length === 1;
  const change = `change ${one ? 'its' : 'their'} base to ${targetBranch}`;
  return after
    ? `${list} ${one ? 'was' : 'were'} stacked on ${merged.head_branch}. If ${one ? 'its' : 'their'} base was not updated automatically, ${change}.`
    : `${list} ${one ? 'is' : 'are'} stacked on ${merged.head_branch} and will need to ${change} after this merge.`;
}

/**
 * Nearest open pull request branch that `head` is built on, among `ancestors` (branch names the
 * backend found to be ancestors of `head`, nearest first), as a default base for a new pull request.
 */
export function stackParentFor(prs: PR[], head: string, ancestors: string[]): PR | null {
  // A long-lived branch is the base of stacks, never stacked itself: a `main` pull request is not built on a feature.
  if (LONG_LIVED.test(head)) return null;
  const open = candidates(prs);
  for (const name of ancestors) {
    if (LONG_LIVED.test(name)) continue;
    const hit = open.find(p => p.head_branch === name && name !== head);
    if (hit) return hit;
  }
  return null;
}

/** Branch names of open pull requests that `head` could be stacked on. */
export function stackCandidates(prs: PR[], head: string): string[] {
  if (LONG_LIVED.test(head)) return [];
  return [...new Set(candidates(prs).map(p => p.head_branch).filter(b => b && b !== head))];
}

export function stackedOnHint(parent: PR, targetBranch: string): string {
  return `Stacked on #${parent.number} (${parent.head_branch}): merge #${parent.number} first, then change the base to ${targetBranch}.`;
}
