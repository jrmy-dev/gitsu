import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(null as unknown));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { NewAgentSessionForm } from '../components/AgentsPanel';
import { AgentSettings } from '../components/AgentSettings';

const flush = () => new Promise(r => setTimeout(r, 0));
const agent = (found: boolean) => [{ id: 'opencode', name: 'OpenCode', program: 'opencode', path: found ? '/bin/opencode' : null }];
const optionTexts = (selector: string) => [...document.querySelectorAll(`${selector} option`)].map(o => o.textContent);
const rescanButtons = () => [...document.querySelectorAll('button')].filter(b => /Rescan|Scanning/.test(b.textContent ?? ''));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
});

describe('agent rescan', () => {
  it('rescans from the new session form and updates Settings › Agents too, disabled while scanning', async () => {
    let scans: ((list: unknown) => void)[] = [];
    invoke.mockImplementation((cmd: unknown) =>
      cmd === 'cmd_detect_agents' ? new Promise(resolve => { scans.push(resolve); }) : Promise.resolve(null));
    const host = document.createElement('div');
    document.body.appendChild(host);
    dispose = render(() => (
      <>
        <NewAgentSessionForm repoId="r1" onDone={() => {}} />
        <AgentSettings />
      </>
    ), host);

    scans.at(-1)!(agent(false));
    scans = [];
    await flush();
    expect(optionTexts('#agent-pick')).toContain('OpenCode (not found on PATH)');
    expect(optionTexts('#settings-agent')).toContain('OpenCode (not found)');

    const [formRescan] = rescanButtons();
    expect(rescanButtons()).toHaveLength(2);
    formRescan.click();
    await flush();
    expect(scans).toHaveLength(1);
    expect(rescanButtons().every(b => b.disabled && b.textContent === 'Scanning…')).toBe(true);

    scans[0](agent(true));
    await flush();
    expect(optionTexts('#agent-pick')).toContain('OpenCode');
    expect(optionTexts('#settings-agent')).toContain('OpenCode');
    expect(rescanButtons().every(b => !b.disabled && b.textContent === 'Rescan')).toBe(true);
  });
});
