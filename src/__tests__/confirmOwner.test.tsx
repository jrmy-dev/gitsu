import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { ConfirmProvider, confirm, isDialogOpen } from '../components/ConfirmDialog';
import { activeModal, closeModal, openModal, setModalGuard } from '../stores/appStore';

let dispose: (() => void) | undefined;
const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(() => <ConfirmProvider><div /></ConfirmProvider>, host);
});
afterEach(() => {
  setModalGuard(null);
  closeModal();
  dispose?.();
  document.body.innerHTML = '';
});

describe('a confirm belongs to the modal that asked it', () => {
  it('a confirm started from a palette action survives the palette closing', async () => {
    // The palette closes before it runs the action, so the confirm has no owner.
    void openModal('palette');
    closeModal();
    let answer: boolean | undefined;
    void confirm({ title: 'Delete branch?', message: 'Gone.' }).then(v => { answer = v; });
    await flush();
    void openModal('stash');
    closeModal();
    await flush();
    expect(isDialogOpen()).toBe(true);
    expect(answer).toBeUndefined();
    document.querySelector<HTMLButtonElement>('.confirm-ok')!.click();
    await flush();
    expect(answer).toBe(true);
  });

  it('is cancelled when another modal replaces its owner', async () => {
    void openModal('settings', 'ai');
    const answer = confirm({ title: 'Discard changes?', message: 'Unsaved.' });
    await flush();
    expect(isDialogOpen()).toBe(true);
    void openModal('tag-message');
    await expect(answer).resolves.toBe(false);
    expect(isDialogOpen()).toBe(false);
    expect(activeModal()?.name).toBe('tag-message');
  });

  it('is cancelled when its owner closes', async () => {
    void openModal('settings');
    const answer = confirm({ title: 'Remove profile?', message: 'Gone.' });
    await flush();
    closeModal();
    await expect(answer).resolves.toBe(false);
  });

  it('stays open when its owner only switches tabs', async () => {
    void openModal('settings', 'general');
    let answer: boolean | undefined;
    void confirm({ title: 'Remove profile?', message: 'Gone.' }).then(v => { answer = v; });
    await flush();
    void openModal('settings', 'ai');
    await flush();
    expect(isDialogOpen()).toBe(true);
    expect(answer).toBeUndefined();
  });

  it('a guard answering false keeps the open modal', async () => {
    void openModal('settings', 'ai');
    setModalGuard(() => () => Promise.resolve(false));
    await openModal('tag-message');
    expect(activeModal()?.name).toBe('settings');
    setModalGuard(() => () => Promise.resolve(true));
    await openModal('tag-message');
    expect(activeModal()?.name).toBe('tag-message');
  });

  it('the guard is not asked for a tab switch inside the same modal', async () => {
    void openModal('settings', 'general');
    const guard = vi.fn(() => Promise.resolve(false));
    setModalGuard(() => guard);
    await openModal('settings', 'ai');
    expect(guard).not.toHaveBeenCalled();
    expect(activeModal()).toEqual({ name: 'settings', props: 'ai' });
  });
});
