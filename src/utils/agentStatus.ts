// Agent session status: live Claude Code hook statuses by terminal, and the status a worktree
// card shows (from its agent session and that status).
import { tokenize } from './gitComplete';

/** Mirrors Rust `AgentStatus`. */
export type AgentStatus =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'tool'; tool: string }
  | { kind: 'waiting'; message: string }
  | { kind: 'permission'; message: string }
  | { kind: 'stopped' };

/** Mirrors Rust `AgentState`. */
export interface AgentState {
  terminal: string;
  session_id: string;
  cwd: string;
  status: AgentStatus;
  at: number;
}

export type StatusMap = Record<string, AgentState>;

export type StatusEvent =
  | { type: 'snapshot'; states: AgentState[] }
  | { type: 'update'; state: AgentState }
  | { type: 'forget'; terminal: string };

/** Latest status per terminal; an older event never replaces a newer one. */
export function reduceStatuses(map: StatusMap, ev: StatusEvent): StatusMap {
  switch (ev.type) {
    case 'snapshot': {
      const next: StatusMap = { ...map };
      for (const s of ev.states) if (!next[s.terminal] || next[s.terminal].at <= s.at) next[s.terminal] = s;
      return next;
    }
    case 'update': {
      const prev = map[ev.state.terminal];
      if (prev && prev.at > ev.state.at) return map;
      return { ...map, [ev.state.terminal]: ev.state };
    }
    case 'forget': {
      if (!(ev.terminal in map)) return map;
      const next = { ...map };
      delete next[ev.terminal];
      return next;
    }
  }
}

export type CardStatus =
  | { kind: 'none' }
  /** Agent started; no live status (hooks not installed, or not Claude Code). */
  | { kind: 'started' }
  | AgentStatus
  | { kind: 'error'; message: string };

/** What a worktree card shows for its agent session (null: none) and its live status. */
export function cardStatus(session: { exitCode: number | null } | null, live: AgentStatus | null): CardStatus {
  if (!session) return { kind: 'none' };
  if (session.exitCode != null) {
    // -1: killed from Gitsu (or never started, which the terminal explains).
    if (session.exitCode === 0 || session.exitCode === -1) return { kind: 'stopped' };
    return { kind: 'error', message: `Exited with code ${session.exitCode}` };
  }
  return live ?? { kind: 'started' };
}

export function cardStatusLabel(s: CardStatus): string {
  switch (s.kind) {
    case 'none': return 'No agent running';
    case 'started': return 'Agent running';
    case 'idle': return 'Idle — waiting for a prompt';
    case 'running': return 'Working';
    case 'tool': return s.tool ? `Using ${s.tool}` : 'Using a tool';
    case 'waiting': return 'Waiting for input';
    case 'permission': return 'Needs permission';
    case 'stopped': return 'Stopped';
    case 'error': return s.message;
  }
}

export type StatusTone = 'muted' | 'busy' | 'attention' | 'ok' | 'error';

export function cardStatusTone(s: CardStatus): StatusTone {
  switch (s.kind) {
    case 'running': case 'tool': case 'started': return 'busy';
    case 'waiting': case 'permission': return 'attention';
    case 'idle': return 'ok';
    case 'error': return 'error';
    default: return 'muted';
  }
}

/** Custom agent arguments typed as one line (quotes group words). */
export function splitArgs(line: string): string[] {
  const t = tokenize(line.trim() + ' ');
  return t.words;
}
