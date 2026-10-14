import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { CommitContextMenu, type CommitMenuTarget } from '../components/CommitContextMenu';
import { ConfirmProvider, confirm } from '../components/ConfirmDialog';
import { activeModal, closeModal } from '../stores/appStore';
import { exclusive, isRepoBusy } from '../gitActions';
import { findShortcut } from '../shortcuts';
import '../actions/appActions';

const TARGET: CommitMenuTarget = { sha: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0', message_short: 'feat: x', author: 'Ann', date: 0 };

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  closeModal();
  document.body.innerHTML = '';
});

const flush = () => new Promise(r => setTimeout(r, 0));

function menuItem(label: string): HTMLButtonElement {
  const el = [...document.querySelectorAll<HTMLButtonElement>('.gmenu-item')].find(b => b.textContent?.includes(label));
  if (!el) throw new Error(`menu item "${label}" not found`);
  return el;
}

describe('commit context menu actions after close', () => {
  // Graph used a non-keyed <Show> whose accessor throws "Stale read" once the menu closed.
  it.each([
    ['non-keyed', false],
    ['keyed', true],
  ])('runs "View details" with a %s parent <Show>', async (_name, keyed) => {
    const [menu, setMenu] = createSignal<CommitMenuTarget | null>(TARGET);
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
    window.addEventListener('error', onError);
    dispose = render(() => (
      keyed
        ? <Show when={menu()} keyed>{(m) => <CommitContextMenu commit={m} repoId="r1" x={0} y={0} onClose={() => setMenu(null)} />}</Show>
        : <Show when={menu()}>{(m) => <CommitContextMenu commit={m()} repoId="r1" x={0} y={0} onClose={() => setMenu(null)} />}</Show>
    ), host);

    menuItem('View details').click();
    await flush();
    window.removeEventListener('error', onError);

    expect(errors).toEqual([]);
    expect(menu()).toBeNull();
    expect(activeModal()).toEqual({ name: 'commit-details', props: TARGET.sha });
  });

  it('copies the SHA of the commit the menu was opened on', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const [menu, setMenu] = createSignal<CommitMenuTarget | null>(TARGET);
    dispose = render(() => (
      <Show when={menu()}>{(m) => <CommitContextMenu commit={m()} repoId="r1" x={0} y={0} onClose={() => setMenu(null)} />}</Show>
    ), host);
    menuItem('Copy SHA').click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(TARGET.sha);
  });
});

describe('confirm dialog keyboard handling', () => {
  function enterOn(el: HTMLElement): void {
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    // jsdom has no native button activation: emulate the browser's default action.
    if (!ev.defaultPrevented && el instanceof HTMLButtonElement) el.click();
  }

  it('Enter on a focused Cancel button cancels', async () => {
    dispose = render(() => <ConfirmProvider><div /></ConfirmProvider>, host);
    const result = confirm({ title: 'Hard reset', message: 'Discard everything?', confirmLabel: 'Reset', dangerConfirm: true });
    await flush();
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('.confirm-actions button')].find(b => b.textContent === 'Cancel')!;
    cancel.focus();
    enterOn(cancel);
    await expect(result).resolves.toBe(false);
  });

  it('focuses Cancel for destructive confirmations', async () => {
    dispose = render(() => <ConfirmProvider><div /></ConfirmProvider>, host);
    const result = confirm({ title: 'Drop stash', message: 'Sure?', confirmLabel: 'Drop', dangerConfirm: true });
    await flush();
    expect(document.activeElement?.textContent).toBe('Cancel');
    enterOn(document.activeElement as HTMLElement);
    await expect(result).resolves.toBe(false);
  });

  it('Enter on the focused confirm button confirms', async () => {
    dispose = render(() => <ConfirmProvider><div /></ConfirmProvider>, host);
    const result = confirm({ title: 'Revert', message: 'Revert it?', confirmLabel: 'Revert' });
    await flush();
    const ok = [...document.querySelectorAll<HTMLButtonElement>('.confirm-actions button')].find(b => b.textContent === 'Revert')!;
    expect(document.activeElement).toBe(ok);
    enterOn(ok);
    await expect(result).resolves.toBe(true);
  });
});

describe('repository lock', () => {
  it('refuses a second mutation while one runs on the same repo', async () => {
    let release!: () => void;
    const first = exclusive('repo-a', 'pull', () => new Promise<void>(r => { release = r; }));
    expect(isRepoBusy('repo-a')).toBe(true);
    const ran = vi.fn(() => Promise.resolve());
    await expect(exclusive('repo-a', 'reset', ran, { quiet: true })).resolves.toBe(false);
    expect(ran).not.toHaveBeenCalled();
    // Other repositories are independent.
    await expect(exclusive('repo-b', 'fetch', () => Promise.resolve(), { quiet: true })).resolves.toBe(true);
    release();
    await expect(first).resolves.toBe(true);
    expect(isRepoBusy('repo-a')).toBe(false);
  });

  it('releases the lock when the operation throws', async () => {
    await expect(exclusive('repo-c', 'x', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(isRepoBusy('repo-c')).toBe(false);
  });
});

describe('shortcuts over an open modal', () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
    key: k, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
  }) as KeyboardEvent;

  it('ignores everything but the terminal toggle', () => {
    expect(findShortcut(key('b', { ctrlKey: true }), false, true, true)).toBeNull();
    expect(findShortcut(key('z', { ctrlKey: true }), false, true, true)).toBeNull();
    expect(findShortcut(key('o', { ctrlKey: true }), false, true, true)).toBeNull();
    expect(findShortcut({ ...key('`', { ctrlKey: true }), code: 'Backquote' } as KeyboardEvent, false, true, true)?.id).toBe('terminal');
    expect(findShortcut(key('b', { ctrlKey: true }), false, true, false)?.id).toBe('newBranch');
  });
});
