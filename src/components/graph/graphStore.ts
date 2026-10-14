import { createSignal } from 'solid-js';
import { isWorktreeWipSha, WIP_SHA, type WorktreeWip } from './graphModel';

/** Search state published by the graph for the filter bar ("3 / 12", "3 / 12+" while scanning). */
export interface MatchInfo { count: number; position: number; partial?: boolean; searching?: boolean }

/** Author filter of the graph (author keys: e-mail, else name, lowercased); cleared per repository. */
export const [authorFilter, setAuthorFilter] = createSignal<string[]>([]);

export const [matchInfo, setMatchInfo] = createSignal<MatchInfo | null>(null);

let jumpHandler: ((dir: 1 | -1) => void) | null = null;

/** Graph registers how to jump to the next/previous search match. */
export function registerMatchJump(fn: ((dir: 1 | -1) => void) | null) {
  jumpHandler = fn;
}

export function jumpToMatch(dir: 1 | -1) {
  jumpHandler?.(dir);
}

/** SHAs of the stash rows currently shown in the graph (not real history commits). */
export const [stashShas, setStashShas] = createSignal<Set<string>>(new Set());

/**
 * `sha` when it designates a real commit row; null for the WIP row and stash entries, which
 * commit-only operations (rebase onto, cherry-pick...) must not default to.
 */
export function asCommitSha(sha: string | null | undefined): string | null {
  if (!sha || sha === WIP_SHA || isWorktreeWipSha(sha) || stashShas().has(sha)) return null;
  return sha;
}

/** The other worktree whose WIP row is selected (its summary replaces the diff panel). */
export const [selectedWorktreeWip, setSelectedWorktreeWip] = createSignal<WorktreeWip | null>(null);

/** `parent`: first parent, or a choice of parents for a merge (loading them when needed). */
export type GraphMove = 'next' | 'prev' | 'firstParent' | 'firstChild' | 'parent' | 'head' | 'pinned';

let navHandler: ((move: GraphMove) => void) | null = null;

/** Graph registers how to move its selection; key-bound graph actions call `graphNavigate`. */
export function registerGraphNav(fn: ((move: GraphMove) => void) | null) {
  navHandler = fn;
}

export function graphNavigate(move: GraphMove) {
  navHandler?.(move);
}

let focusHandler: ((sha: string) => boolean) | null = null;

/** Graph registers how to select and scroll to a commit by SHA (false when not loaded). */
export function registerCommitFocus(fn: ((sha: string) => boolean) | null) {
  focusHandler = fn;
}

/** Selects `sha` in the graph and scrolls to it; false when the graph has no such row. */
export function focusCommitInGraph(sha: string): boolean {
  return focusHandler?.(sha) ?? false;
}

let revealHandler: ((rev: string) => Promise<boolean>) | null = null;

/** Graph registers how to select a commit anywhere in the history (loading rows down to it). */
export function registerCommitReveal(fn: ((rev: string) => Promise<boolean>) | null) {
  revealHandler = fn;
}

/** Selects `rev` (SHA or ref) in the graph, loading the history down to it; false when not shown. */
export function revealCommitInGraph(rev: string): Promise<boolean> {
  return revealHandler ? revealHandler(rev) : Promise.resolve(false);
}
