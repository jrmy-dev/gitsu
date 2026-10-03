import { createSignal } from 'solid-js';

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
