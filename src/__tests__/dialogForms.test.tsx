import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { ConfirmProvider, confirm, promptText } from '../components/ConfirmDialog';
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

  it('constructive confirms have no danger icon and focus the primary action', async () => {
    void confirm({ title: 'Merge?', message: 'Merge it.', confirmLabel: 'Merge' });
    await flush();
    expect(document.querySelector('.confirm-dialog.is-danger')).toBeNull();
    expect(document.querySelector('.confirm-icon')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.confirm-ok'));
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
    expect(validateRefName('feat..bad name')).toBe('Name cannot contain ".."');
    expect(validateRefName('a b')).toBe('Name cannot contain spaces');
  });
});
