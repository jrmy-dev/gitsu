import { describe, expect, it } from 'vitest';
import { installBlockedReason, integrationName, integrationStatus, type AgentIntegration } from '../utils/agentIntegrations';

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

  it('names known agents and falls back to the id', () => {
    expect(integrationName('copilot')).toBe('GitHub Copilot CLI');
    expect(integrationName('aider')).toBe('aider');
  });
});
