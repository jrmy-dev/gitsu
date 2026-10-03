import { createSignal } from 'solid-js';
import { WIP_SHA } from './graphModel';

/** Search state published by the graph for the filter bar ("3 / 12"). */
export interface MatchInfo { count: number; position: number }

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
  if (!sha || sha === WIP_SHA || stashShas().has(sha)) return null;
  return sha;
}
