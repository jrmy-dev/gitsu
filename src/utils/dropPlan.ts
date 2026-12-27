// What dropping a dragged commit or branch onto another commit or branch offers. Pure: the
// caller supplies the repository state (current branch, clean tree, ancestry of the two tips).

import { replayCountLabel } from './rebaseOnto';

export interface DragRef {
  kind: 'ref';
  /** `feature` for a local branch, `origin/feature` for a remote one. */
  name: string;
  local: boolean;
  /** Checked out in this working tree. */
  current: boolean;
  sha: string;
  /** Remote name of a remote branch (`origin`). */
  remote?: string | null;
  upstream?: string | null;
}

export interface DragCommit {
  kind: 'commit';
  sha: string;
  subject: string;
  /** The commit HEAD points to (drop targets only). */
  isHead?: boolean;
}

export type DragSubject = DragRef | DragCommit;

export interface DropState {
  /** Checked-out branch, null on a detached HEAD. */
  current: string | null;
  /** No staged, unstaged or conflicted changes. */
  clean: boolean;
  /** A hosting account is connected for this repository. */
  prAvailable: boolean;
  /** Commits reachable from the source tip but not from the target tip. */
  sourceOnly: number;
  /** Commits reachable from the target tip but not from the source tip. */
  targetOnly: number;
}

export type ResetMode = 'soft' | 'mixed' | 'hard';

export type DropAction =
  | { kind: 'cherry-pick'; sha: string; checkout: string | null }
  | { kind: 'reset'; branch: string; to: string; toLabel: string; mode: ResetMode }
  | { kind: 'push'; branch: string; remote: string; remoteBranch: string; force: boolean; setUpstream: boolean }
  | { kind: 'fast-forward'; branch: string; to: string }
  | { kind: 'merge'; from: string; into: string }
  | { kind: 'rebase'; branch: string; onto: string }
  | { kind: 'interactive-rebase'; branch: string; onto: string }
  | { kind: 'compare'; base: string; target: string }
  | { kind: 'pull-request'; head: string; base: string };

export interface DropItem {
  label: string;
  hint?: string;
  danger?: boolean;
  /** Why the item cannot run; it is shown disabled with this tooltip. */
  disabled?: string;
  action: DropAction;
}

/** Groups of items, separated in the menu; empty when the drop means nothing. */
export interface DropPlan {
  title: string;
  sub?: string;
  groups: DropItem[][];
}

export const shortSha = (sha: string) => sha.slice(0, 7);

function clip(text: string, max = 48): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** `origin/feature` → `feature` (the remote name is known for remote refs). */
export function branchPart(ref: DragRef): string {
  if (ref.local) return ref.name;
  const prefix = ref.remote ? `${ref.remote}/` : '';
  return prefix && ref.name.startsWith(prefix) ? ref.name.slice(prefix.length) : ref.name.split('/').slice(1).join('/') || ref.name;
}

function remoteOf(ref: DragRef): string {
  return ref.remote || ref.name.split('/')[0];
}

function resetItems(branch: string, to: string, toLabel: string): DropItem[] {
  return (['soft', 'mixed', 'hard'] as const).map(mode => ({
    label: `Reset ${branch} to ${toLabel} (${mode})…`,
    danger: mode === 'hard',
    action: { kind: 'reset', branch, to, toLabel, mode },
  }));
}

/**
 * Whether `source` may be dropped on `target` at all (highlighting while dragging). The menu
 * may still turn out empty once the ancestry of the two tips is known.
 */
export function canDropOn(source: DragSubject, target: DragSubject): boolean {
  if (source.kind === 'commit') {
    if (target.kind === 'commit') return !!target.isHead && target.sha !== source.sha;
    return target.local;
  }
  if (target.kind === 'commit') return source.local && source.current && target.sha !== source.sha;
  return target.name !== source.name;
}

/** Why the pointer is over a target that cannot take the dragged item; mirrors the cases `canDropOn` refuses. */
export function dropBlockedReason(source: DragSubject, target: DragSubject): string {
  if (source.kind === 'commit') {
    if (target.kind === 'commit') return target.sha === source.sha ? 'Cannot drop a commit on itself' : 'Drop a commit on the HEAD row or a local branch';
    return 'Commits can only go on a local branch';
  }
  if (target.kind === 'commit') {
    if (target.sha === source.sha) return 'The branch is already at this commit';
    return source.local ? 'Only the checked-out branch can be rebased onto a commit' : 'Only a local branch can be rebased onto a commit';
  }
  return 'Cannot drop a branch on itself';
}

export function planDrop(source: DragSubject, target: DragSubject, state: DropState): DropPlan {
  const empty = (title: string): DropPlan => ({ title, groups: [] });

  if (source.kind === 'commit') {
    const subject = `${shortSha(source.sha)} “${clip(source.subject)}”`;
    let onto: string;
    let checkout: string | null = null;
    if (target.kind === 'commit') {
      if (!target.isHead || target.sha === source.sha) return empty(subject);
      onto = state.current ?? 'HEAD';
    } else {
      if (!target.local) return empty(subject);
      onto = target.name;
      if (!target.current) checkout = target.name;
    }
    const already = state.sourceOnly === 0 ? `${onto} already contains this commit` : undefined;
    const item: DropItem = checkout
      ? { label: `Check out ${checkout} and cherry-pick ${shortSha(source.sha)}`, action: { kind: 'cherry-pick', sha: source.sha, checkout },
          disabled: already ?? (state.clean ? undefined : 'Commit or stash your changes first') }
      : { label: `Cherry-pick ${shortSha(source.sha)}`, hint: `onto ${onto}`, action: { kind: 'cherry-pick', sha: source.sha, checkout: null }, disabled: already };
    return { title: subject, sub: `onto ${onto}`, groups: [[item]] };
  }

  if (target.kind === 'commit') {
    if (!canDropOn(source, target)) return empty(source.name);
    const short = shortSha(target.sha);
    const rebase: DropItem = {
      label: `Rebase ${source.name} onto ${short}…`,
      hint: state.sourceOnly > 0 ? `${replayCountLabel(state.sourceOnly)} replayed` : undefined,
      action: { kind: 'rebase', branch: source.name, onto: target.sha },
      disabled: state.sourceOnly === 0
        ? `${source.name} has no commits of its own to replay`
        : state.targetOnly === 0 ? `${source.name} already contains this commit` : undefined,
    };
    return { title: source.name, sub: `onto ${short}`, groups: [[rebase], resetItems(source.name, target.sha, short)] };
  }

  const a = source;
  const b = target;
  const title = `${a.name} → ${b.name}`;
  if (a.name === b.name || a.sha === b.sha) return empty(title);
  const aOnly = state.sourceOnly;
  const bOnly = state.targetOnly;
  const diverged = aOnly > 0 && bOnly > 0;

  const primary: DropItem[] = [];
  if (a.local && !b.local && aOnly > 0) {
    const remote = remoteOf(b);
    const remoteBranch = branchPart(b);
    const setUpstream = !a.upstream && remoteBranch === a.name;
    primary.push(diverged
      ? { label: `Force push ${a.name} to ${b.name} (with lease)…`, danger: true, hint: `${replayCountLabel(bOnly)} replaced`,
          action: { kind: 'push', branch: a.name, remote, remoteBranch, force: true, setUpstream } }
      : { label: `Push ${a.name} to ${b.name}`, action: { kind: 'push', branch: a.name, remote, remoteBranch, force: false, setUpstream } });
  }
  if (b.local && bOnly === 0 && aOnly > 0) primary.push({ label: `Fast-forward ${b.name} to ${a.name}`, action: { kind: 'fast-forward', branch: b.name, to: a.name } });
  if (a.local && aOnly === 0 && bOnly > 0) primary.push({ label: `Fast-forward ${a.name} to ${b.name}`, action: { kind: 'fast-forward', branch: a.name, to: b.name } });
  if (diverged && b.current) {
    primary.push({ label: `Merge ${a.name} into ${b.name}…`, action: { kind: 'merge', from: a.name, into: b.name } });
    primary.push({ label: `Rebase ${b.name} onto ${a.name}…`, action: { kind: 'rebase', branch: b.name, onto: a.name } });
  }
  if (diverged && a.current) {
    primary.push({ label: `Merge ${b.name} into ${a.name}…`, action: { kind: 'merge', from: b.name, into: a.name } });
    primary.push({ label: `Rebase ${a.name} onto ${b.name}…`, action: { kind: 'rebase', branch: a.name, onto: b.name } });
  }

  const rewrite: DropItem[] = [];
  const cur = a.current ? a : b.current ? b : null;
  const other = cur === a ? b : a;
  if (cur && cur.local) {
    const curOnly = cur === a ? aOnly : bOnly;
    if (curOnly > 0) rewrite.push({ label: `Interactive rebase ${cur.name} onto ${other.name}…`, action: { kind: 'interactive-rebase', branch: cur.name, onto: other.name } });
    rewrite.push(...resetItems(cur.name, other.name, other.name));
  }

  const more: DropItem[] = [{ label: `Compare ${a.name} and ${b.name}`, action: { kind: 'compare', base: b.name, target: a.name } }];
  const head = branchPart(a);
  const base = branchPart(b);
  if (state.prAvailable && head !== base) {
    more.push({ label: `Start a pull request from ${head} to ${base}…`, action: { kind: 'pull-request', head, base } });
  }

  return { title: a.name, sub: `onto ${b.name}`, groups: [primary, rewrite, more].filter(g => g.length > 0) };
}
