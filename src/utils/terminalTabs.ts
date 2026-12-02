/** Pure ordering and selection rules of the terminal session tabs. */

/** `order` with `id` moved next to `targetId` (before it, or after it when `after`). */
export function reorderIds(order: readonly string[], id: string, targetId: string, after: boolean): string[] {
  if (id === targetId || !order.includes(id) || !order.includes(targetId)) return [...order];
  const rest = order.filter(x => x !== id);
  const at = rest.indexOf(targetId) + (after ? 1 : 0);
  rest.splice(at, 0, id);
  return rest;
}

/** `order` with `id` moved one place left (-1) or right (1); unchanged at either end. */
export function moveId(order: readonly string[], id: string, delta: -1 | 1): string[] {
  const i = order.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return [...order];
  const next = [...order];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** The tab `delta` places from `activeId`, wrapping around; null when there is no other tab. */
export function cycleId(order: readonly string[], activeId: string | null, delta: -1 | 1): string | null {
  if (order.length < 2) return null;
  const i = activeId ? order.indexOf(activeId) : -1;
  if (i < 0) return order[0];
  return order[(i + delta + order.length) % order.length];
}

/** Tab `n` (1-based); 9 means the last one, like browser tabs. */
export function nthId(order: readonly string[], n: number): string | null {
  if (order.length === 0 || n < 1) return null;
  return n === 9 ? order[order.length - 1] : (order[n - 1] ?? null);
}

export interface CloseAllPlan<T> {
  /** Exactly the sessions that will be closed. */
  sessions: T[];
  running: T[];
  /** Closing stops at least one live process: ask first. */
  confirm: boolean;
}

/** What closing every listed session needs; sessions that already exited close without asking. */
export function closeAllPlan<T extends { exitCode: number | null }>(sessions: readonly T[]): CloseAllPlan<T> {
  const running = sessions.filter(s => s.exitCode == null);
  return { sessions: [...sessions], running, confirm: running.length >= 1 };
}

/** The sentence of the confirmation: names the running sessions, agents included. */
export function closeAllMessage(running: readonly { title: string; agent: string | null }[]): string {
  const shown = running.slice(0, 8).map(s => `${s.title}${s.agent ? ` (${s.agent} agent)` : ''}`);
  const more = running.length > shown.length ? `, and ${running.length - shown.length} more` : '';
  const noun = running.length === 1 ? 'session is' : 'sessions are';
  return `${running.length} terminal ${noun} still running: ${shown.join(', ')}${more}. Closing stops their processes; unsaved work in them is lost.`;
}
