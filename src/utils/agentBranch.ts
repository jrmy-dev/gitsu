/** Readable default branch for a new agent session, e.g. `agent/20261015-1430`. */
export function defaultAgentBranch(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `agent/${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}
