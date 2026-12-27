import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { ConfirmProvider, confirm, promptText } from '../components/ConfirmDialog';
import { ForkDialog } from '../components/modals/ForkDialog';
import { modalWidth } from '../components/modals/ModalFrame';
import { validateRefName } from '../utils/refNames';

let dispose: (() => void) | undefined;
const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(() => <ConfirmProvider><div /></ConfirmProvider>, host);
});
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
});

describe('confirm dialog severity', () => {
  it('destructive confirms get the danger treatment and focus the safe action', async () => {
    void confirm({ title: 'Drop?', message: 'Gone.', confirmLabel: 'Drop', dangerConfirm: true });
    await flush();
    expect(document.querySelector('.confirm-dialog.is-danger .confirm-icon')).not.toBeNull();
    expect(document.querySelector('.confirm-ok.confirm-danger')).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.confirm-cancel'));
  });

  it('sets commit ids in mono inside the message, not plain numbers', async () => {
    void confirm({ title: 'Undo?', message: 'This moves main back to 24113b9 after 1234567 tries.', confirmLabel: 'Undo' });
    await flush();
    expect([...document.querySelectorAll('.confirm-message .prose-sha')].map(e => e.textContent)).toEqual(['24113b9']);
    expect(document.querySelector('.confirm-message')?.textContent).toBe('This moves main back to 24113b9 after 1234567 tries.');
  });

  it('constructive confirms have no danger icon and focus the primary action', async () => {
    void confirm({ title: 'Merge?', message: 'Merge it.', confirmLabel: 'Merge' });
    await flush();
    expect(document.querySelector('.confirm-dialog.is-danger')).toBeNull();
    expect(document.querySelector('.confirm-icon')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.confirm-ok'));
  });
});

describe('confirm warning and note', () => {
  it('set commit ids in mono, like the message', async () => {
    void confirm({ title: 'Drop?', message: 'Gone.', warning: 'Drops 24113b9 for good.', note: 'Undo restores 24113b9.', confirmLabel: 'Drop' });
    await flush();
    expect(document.querySelector('.confirm-warning .prose-sha')?.textContent).toBe('24113b9');
    expect(document.querySelector('.confirm-note .prose-sha')?.textContent).toBe('24113b9');
  });
});

describe('fork dialog focus', () => {
  it('opens on Create fork once the account has loaded, not on Cancel', async () => {
    vi.mocked(invoke).mockImplementation(((cmd: string) => Promise.resolve(cmd === 'cmd_get_provider_user' ? { login: 'alex' } : null)) as typeof invoke);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const stop = render(() => <ForkDialog repoId="r" remoteUrl="https://github.com/aurora-dev/aurora.git" existing={['origin']} />, host);
    try {
      for (let i = 0; i < 4; i++) await flush();
      expect(document.activeElement?.textContent).toBe('Create fork');
      expect(document.querySelector('.modal-hint strong')).toBeNull();
    } finally {
      stop();
      vi.mocked(invoke).mockImplementation((() => Promise.resolve(null)) as typeof invoke);
    }
  });

  it('on Bitbucket opens on the workspace select with several workspaces, on Create fork with one', async () => {
    for (const [list, expected] of [[[{ slug: 'alex', name: 'Alex' }, { slug: 'team', name: 'Team' }], 'SELECT'], [[{ slug: 'alex', name: 'Alex' }], 'Create fork']] as const) {
      vi.mocked(invoke).mockImplementation(((cmd: string) => Promise.resolve(
        cmd === 'cmd_get_provider_user' ? { login: 'alex' } : cmd === 'cmd_list_bitbucket_workspaces' ? list : null)) as typeof invoke);
      const host = document.createElement('div');
      document.body.appendChild(host);
      const stop = render(() => <ForkDialog repoId="r" remoteUrl="https://bitbucket.org/aurora-dev/aurora.git" existing={['origin']} />, host);
      try {
        for (let i = 0; i < 6; i++) await flush();
        const active = document.activeElement as HTMLElement | null;
        expect(expected === 'SELECT' ? active?.tagName : active?.textContent).toBe(expected);
      } finally {
        stop();
        host.remove();
        vi.mocked(invoke).mockImplementation((() => Promise.resolve(null)) as typeof invoke);
      }
    }
  });
});

describe('text prompt validation', () => {
  it('disables the primary while empty, saying why, and flags invalid input as you type', async () => {
    void promptText({ title: 'Track', confirmLabel: 'Track', validate: v => (v.trim() ? (v.includes(' ') ? 'No spaces' : null) : 'Enter a pattern') });
    await flush();
    const ok = document.querySelector<HTMLButtonElement>('.confirm-actions .btn-primary')!;
    expect(ok.disabled).toBe(true);
    expect(document.querySelector('.modal-why')?.textContent).toBe('Enter a pattern');
    const input = document.querySelector<HTMLInputElement>('.prompt-input')!;
    input.value = 'a b';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(ok.disabled).toBe(true);
    expect(input.classList.contains('invalid')).toBe(true);
    expect(document.querySelector('.prompt-error')?.textContent).toBe('No spaces');
    input.value = '*.psd';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(ok.disabled).toBe(false);
  });
});

describe('text prompt initial state', () => {
  it('does not flag a prefilled value as an error before the user types', async () => {
    void promptText({ title: 'Rename', initial: 'a.txt', confirmLabel: 'Rename', validate: v => (v === 'a.txt' ? 'Enter a different path' : null) });
    await flush();
    const input = document.querySelector<HTMLInputElement>('.prompt-input')!;
    expect(input.classList.contains('invalid')).toBe(false);
    expect(document.querySelector('.prompt-error')).toBeNull();
    expect(document.querySelector('.modal-why')?.textContent).toBe('Enter a different path');
    expect(document.querySelector<HTMLButtonElement>('.confirm-actions .btn-primary')!.disabled).toBe(true);
  });

  it('accepts an empty optional value and shows its hint instead of a generic reason', async () => {
    const result = promptText({ title: 'Lock', confirmLabel: 'Lock', optional: true, hint: 'Optional: why it is locked.' });
    await flush();
    const ok = document.querySelector<HTMLButtonElement>('.confirm-actions .btn-primary')!;
    expect(ok.disabled).toBe(false);
    expect(document.querySelector('.modal-why')).toBeNull();
    expect(document.querySelector('.modal-hint')?.textContent).toBe('Optional: why it is locked.');
    ok.click();
    expect(await result).toBe('');
  });
});

describe('text prompt font', () => {
  it('keeps refs and paths in mono and sets prose values in the UI font', async () => {
    void promptText({ title: 'Rename', confirmLabel: 'Rename' });
    await flush();
    expect(document.querySelector('.prompt-input.mono')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('.confirm-actions .btn-secondary')!.click();
    await flush();
    void promptText({ title: 'Lock', confirmLabel: 'Lock', mono: false });
    await flush();
    const input = document.querySelector('.prompt-input')!;
    expect(input.classList.contains('prompt-input-prose')).toBe(true);
    expect(input.classList.contains('mono')).toBe(false);
  });
});

describe('modal widths', () => {
  it('snaps legacy pixel widths to sm / md / lg', () => {
    expect(modalWidth(460)).toBe('460px');
    expect(modalWidth(520)).toBe('560px');
    expect(modalWidth(640)).toBe('720px');
    expect(modalWidth(940)).toBe('940px');
    expect(modalWidth('lg')).toBe('720px');
  });
});

describe('ref name messages', () => {
  it('names the structural problem before the spaces', () => {
    expect(validateRefName('feat..bad name')).toBe('Name cannot contain “..”');
    expect(validateRefName('a b')).toBe('Name cannot contain spaces');
  });
});
