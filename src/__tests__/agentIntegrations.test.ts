import { describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(null as unknown));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { AgentSettings } from '../components/AgentSettings';
import { fileName, installBlockedReason, integrationName, integrationStatus, liveStatusLabel, type AgentIntegration } from '../utils/agentIntegrations';

const base: AgentIntegration = {
  agent: 'codex', supported: true, installed: false, path: '/h/.codex/hooks.json', backup_path: null, error: null, note: '',
};

describe('agent integrations', () => {
  it('describes each state', () => {
    expect(integrationStatus(base)).toBe('Live status not installed');
    expect(integrationStatus({ ...base, installed: true })).toBe('Live status installed');
    expect(integrationStatus({ ...base, supported: false })).toBe('Running or stopped only');
  });

  it('explains a disabled install button', () => {
    expect(installBlockedReason(base, false)).toBeNull();
    expect(installBlockedReason(base, true)).toMatch(/in progress/);
    expect(installBlockedReason({ ...base, error: 'hooks.json is not valid JSON' }, false)).toMatch(/not valid JSON/);
  });

  it('words the Claude Code hooks like the other agents', () => {
    expect(liveStatusLabel(true)).toBe('Live status installed');
    expect(liveStatusLabel(false)).toBe('Live status not installed');
  });

  it('captions a path by its file name, on both separators', () => {
    expect(fileName('C:\\Users\\me\\.claude\\settings.json')).toBe('settings.json');
    expect(fileName('/home/me/.claude/settings.json.gitsu-backup')).toBe('settings.json.gitsu-backup');
  });

  it('names known agents and falls back to the id', () => {
    expect(integrationName('copilot')).toBe('GitHub Copilot CLI');
    expect(integrationName('aider')).toBe('aider');
  });
});

describe('agent integration errors in Settings', () => {
  it('drops the OS error code and does not announce a line that is there when the tab opens', async () => {
    const denied = 'Cannot read C:/Users/me/.config/opencode/plugins/gitsu-agent-status.js: Access is denied. (os error 5)';
    invoke.mockImplementation((cmd: unknown) => Promise.resolve(
      cmd === 'cmd_claude_hooks_state' ? { installed: false, settings_path: 'C:/Users/me/.claude/settings.json', backup_path: null, error: denied }
      : cmd === 'cmd_agent_integrations' ? [{ ...base, agent: 'opencode', error: denied }]
      : cmd === 'cmd_detect_agents' ? [] : null));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => AgentSettings(), host);
    await new Promise(r => setTimeout(r, 0));
    const warnings = [...host.querySelectorAll('.settings-hint.warn')];
    expect(warnings).toHaveLength(2);
    expect(host.textContent).toContain('Access is denied.');
    expect(host.textContent).not.toContain('os error');
    expect(warnings.every(w => !w.hasAttribute('role'))).toBe(true);
    dispose();
    host.remove();
  });
});
