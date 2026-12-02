import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import { ErrorBoundary } from 'solid-js';

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(null as unknown));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { AgentsPanel } from '../components/AgentsPanel';

let dispose: (() => void) | undefined;
let thrown: unknown = null;
const flush = () => new Promise(r => setTimeout(r, 0));

function mount(cards: () => Promise<unknown>) {
  invoke.mockReset();
  invoke.mockImplementation((cmd: unknown) => (cmd === 'cmd_agent_worktree_cards' ? cards() : Promise.resolve(null)));
  thrown = null;
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(() => (
    <ErrorBoundary fallback={(err) => { thrown = err; return <p>Something went wrong</p>; }}>
      <AgentsPanel repoId="r1" />
    </ErrorBoundary>
  ), host);
}
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
});

describe('agents panel', () => {
  it('shows an inline error with Retry when the worktree listing fails, and retries', async () => {
    mount(() => Promise.reject(new Error('the repository is locked by another process')));
    await flush();
    await flush();
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not list the worktrees');
    expect(alert?.textContent).toContain('locked by another process');
    expect(document.querySelector('.agent-card')).toBeNull();
    expect(thrown).toBeNull();

    const before = invoke.mock.calls.filter(c => c[0] === 'cmd_agent_worktree_cards').length;
    const retry = [...document.querySelectorAll('button')].find(b => b.textContent === 'Retry')!;
    expect(retry).toBeTruthy();
    retry.click();
    await flush();
    expect(invoke.mock.calls.filter(c => c[0] === 'cmd_agent_worktree_cards').length).toBe(before + 1);
  });

  it('lists the worktrees when the call succeeds', async () => {
    mount(() => Promise.resolve([{ path: '/r', branch: 'main', is_main: true, is_detached: false, is_locked: false, is_prunable: false, changed: 0, ahead: 0, behind: 0, last_commit: null }]));
    await flush();
    await flush();
    expect(document.querySelector('.agent-card')?.textContent).toContain('Main worktree');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});
