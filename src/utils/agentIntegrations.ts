export interface AgentIntegration {
  agent: string;
  supported: boolean;
  installed: boolean;
  path: string | null;
  backup_path: string | null;
  error: string | null;
  note: string;
}

export const INTEGRATION_NAMES: Record<string, string> = {
  codex: 'Codex',
  copilot: 'GitHub Copilot CLI',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  cursor: 'Cursor Agent',
};

export function integrationName(agent: string): string {
  return INTEGRATION_NAMES[agent] ?? agent;
}

/** One wording for every agent, Claude Code included (it said "Hooks not installed" where the others said this). */
export function liveStatusLabel(installed: boolean): string {
  return installed ? 'Live status installed' : 'Live status not installed';
}

/** One-line state shown next to an agent in Settings › Agents. */
export function integrationStatus(i: AgentIntegration): string {
  if (!i.supported) return 'Running or stopped only';
  return liveStatusLabel(i.installed);
}

/** Last segment of a path, for a caption whose full path goes in the tooltip. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Why the install button is unavailable, or null when it can be used. */
export function installBlockedReason(i: AgentIntegration, busy: boolean): string | null {
  if (busy) return 'Another change is in progress';
  if (i.error) return i.error;
  return null;
}
