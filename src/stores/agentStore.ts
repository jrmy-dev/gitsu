// Agents panel state, live agent statuses (from the backend's `agent-status` events) and
// starting agent sessions in new worktrees.
import { createRoot, createEffect, createResource, createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { appSettings, setTerminalOpen } from './appStore';
import { createSession, setActiveSession, terminalSessions, setTerminalPanelMode, terminalPanelMode, focusSession } from './terminalStore';
import { reduceStatuses, splitArgs, type AgentState, type StatusMap, type StatusEvent } from '../utils/agentStatus';
import { openRepos } from './repoStore';
import { inheritWorktreeView } from '../utils/worktreeView';

export const [agentsPanelOpen, setAgentsPanelOpen] = createSignal(false);

const [statuses, setStatuses] = createSignal<StatusMap>({});
export const agentStatuses = statuses;

function dispatch(ev: StatusEvent): void {
  setStatuses(m => reduceStatuses(m, ev));
}

/** Mirrors Rust `AgentCli`. */
export interface AgentCli { id: string; name: string; program: string; path: string | null }

export const CUSTOM_AGENT = 'custom';

// One list for Settings › Agents and the new session form, so a rescan from either updates both.
// 0 = never requested: nothing is scanned until a view needs the list.
const [scanRequest, setScanRequest] = createSignal(0);
const [detected] = createRoot(() => createResource(scanRequest, () =>
  invoke<AgentCli[]>('cmd_detect_agents').catch(() => [] as AgentCli[])));

/** Coding agent CLIs found by the last scan (undefined before the first one ends). */
export const detectedAgents = (): AgentCli[] | undefined => detected();
export const agentsScanning = (): boolean => detected.loading;

/** Scans PATH again for agents: views call it when they open, so agents installed meanwhile show up. */
export function rescanAgents(): void {
  setScanRequest(n => n + 1);
}

let listening = false;

/** Subscribes to live statuses (once) and loads the current ones. */
export async function startAgentStatusFeed(): Promise<void> {
  if (listening) return;
  listening = true;
  try {
    await listen<AgentState>('agent-status', (e) => dispatch({ type: 'update', state: e.payload }));
    dispatch({ type: 'snapshot', states: await invoke<AgentState[]>('cmd_agent_statuses') });
  } catch {
    // Not running inside Tauri: no live status.
  }
}

if (typeof window !== 'undefined') {
  // Statuses of closed sessions are dropped.
  createRoot(() => createEffect(() => {
    const open = new Set(terminalSessions().map(s => s.id));
    for (const id of Object.keys(statuses())) if (!open.has(id)) dispatch({ type: 'forget', terminal: id });
  }));
}

export interface NewAgentSession {
  repoId: string;
  base: string;
  branch: string;
  /** Folder of the new worktree; empty = next to the repository. */
  path: string;
  agent: AgentCli | null;
  /** Custom command when `agent` is null. */
  customCommand: string;
  customArgs: string;
  setup: string[];
}

/** Creates the worktree, then starts the agent (after the setup commands) in a new session. */
export async function startAgentSession(req: NewAgentSession): Promise<{ path: string; sessionId: string | null }> {
  const program = req.agent ? (req.agent.path ?? req.agent.program) : req.customCommand.trim();
  if (!program) throw new Error('Choose an agent or enter a command');
  const args = req.agent ? [] : splitArgs(req.customArgs);
  const path = await invoke<string>('cmd_create_agent_worktree', {
    repoId: req.repoId, branch: req.branch.trim(), base: req.base, path: req.path.trim() || null,
  });
  inheritWorktreeView(openRepos().find(r => r.id === req.repoId)?.path, path);
  const name = req.agent?.name ?? program.split(/[\\/]/).pop() ?? 'Agent';
  setTerminalOpen(true);
  if (terminalPanelMode() === 'minimized') setTerminalPanelMode('normal');
  const sessionId = await createSession(req.repoId, {
    cwd: path,
    title: `${name} · ${req.branch.trim()}`,
    agent: req.agent?.id ?? CUSTOM_AGENT,
    startup: { setup: req.setup, program, args },
  });
  return { path, sessionId };
}

/** Shows a session in the terminal panel. */
export function revealSession(repoId: string, sessionId: string): void {
  setTerminalOpen(true);
  if (terminalPanelMode() === 'minimized') setTerminalPanelMode('normal');
  setActiveSession(repoId, sessionId);
  queueMicrotask(() => focusSession(sessionId));
}

/** The agent preselected in the new session dialog. */
export function preferredAgent(found: AgentCli[]): string {
  const wanted = appSettings().agent_default;
  if (wanted === CUSTOM_AGENT) return CUSTOM_AGENT;
  const hit = found.find(a => a.id === wanted && a.path) ?? found.find(a => a.path);
  return hit?.id ?? (appSettings().agent_custom_command.trim() ? CUSTOM_AGENT : found[0]?.id ?? CUSTOM_AGENT);
}
