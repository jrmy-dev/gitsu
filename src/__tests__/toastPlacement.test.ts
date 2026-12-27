import { describe, it, expect } from 'vitest';
import { render } from 'solid-js/web';
import { toastStackOffset, toastStackOverModal } from '../utils/toastPlacement';
import { showToast, ToastContainer } from '../components/Toast';

const viewport = { width: 1400, height: 900 };
// Composer at the bottom of a 360 px right panel, above the status bar.
const rightComposer = { left: 1040, top: 640, right: 1400, bottom: 876 };

describe('toast stack placement', () => {
  it('moves a bottom-right stack beside the composer', () => {
    expect(toastStackOffset('bottom-right', rightComposer, viewport, 300)).toEqual({ right: 1400 - 1040 + 12 });
  });

  it('stacks above the composer when there is no room beside it', () => {
    const wide = { left: 200, top: 640, right: 1400, bottom: 876 };
    expect(toastStackOffset('bottom-right', wide, viewport, 300)).toEqual({ bottom: 900 - 640 + 12 });
  });

  it('keeps the CSS position when nothing is in the way', () => {
    expect(toastStackOffset('bottom-right', null, viewport, 300)).toBeNull();
    expect(toastStackOffset('bottom-left', rightComposer, viewport, 300)).toBeNull();
    expect(toastStackOffset('top-right', rightComposer, viewport, 300)).toBeNull();
    // Composer scrolled out or far from the bottom edge.
    expect(toastStackOffset('bottom-right', { left: 1040, top: 100, right: 1400, bottom: 300 }, viewport, 300)).toBeNull();
  });

  it('moves a bottom-left stack beside a composer on the left', () => {
    const leftComposer = { left: 0, top: 640, right: 360, bottom: 876 };
    expect(toastStackOffset('bottom-left', leftComposer, viewport, 300)).toEqual({ left: 372 });
  });

  it('keeps the stack above the update banner', () => {
    expect(toastStackOffset('bottom-right', null, viewport, 300, 36)).toEqual({ bottom: 40 + 36 });
    const raisedComposer = { ...rightComposer, bottom: 876 - 36 };
    expect(toastStackOffset('bottom-right', raisedComposer, viewport, 300, 36)).toEqual({ right: 1400 - 1040 + 12, bottom: 76 });
    expect(toastStackOffset('top-right', null, viewport, 300, 36)).toBeNull();
  });

  it('sits just above the footer of the open dialog, in its usual corner', () => {
    const small = { width: 1024, height: 640 };
    const footer = { left: 312, top: 560, right: 712, bottom: 600 };
    expect(toastStackOverModal('bottom-right', footer, small)).toEqual({ bottom: 92 });
    expect(toastStackOverModal('bottom-left', footer, small)).toEqual({ bottom: 92 });
    // Top corners and an unmeasured footer keep the CSS position (its 92 px fallback).
    expect(toastStackOverModal('top-right', footer, small)).toBeNull();
    expect(toastStackOverModal('bottom-right', null, small)).toBeNull();
  });
});

describe('toast announcements', () => {
  it('reads each toast once, from the live region of its kind, and repeats an identical error', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => ToastContainer(), host);
    const status = host.querySelector('[role="status"]')!;
    const alert = host.querySelector('[role="alert"]')!;
    // The visible stack would read the whole toast, buttons included, on top of the region.
    expect(host.querySelector('.toasts')!.hasAttribute('aria-live')).toBe(false);

    showToast('Fetched origin', 'success');
    expect(status.textContent).toBe('Fetched origin');
    expect(alert.textContent).toBe('');

    showToast('Push rejected', 'error');
    expect(alert.textContent).toBe('Push rejected');
    expect(status.textContent).toBe('Fetched origin');

    showToast('Push rejected', 'error');
    expect(alert.textContent).toBe('');
    await Promise.resolve();
    expect(alert.textContent).toBe('Push rejected');

    dispose();
    host.remove();
  });

  it('reads an error with its meta and names its follow-up action; a status stays title-only', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => ToastContainer(), host);
    const status = host.querySelector('[role="status"]')!;
    const alert = host.querySelector('[role="alert"]')!;

    showToast('Push rejected', 'error', 'The remote has commits you do not have', undefined, undefined, { action: { label: 'Pull', run: () => {} } });
    expect(alert.textContent).toBe('Push rejected. The remote has commits you do not have. Pull is available in the notifications.');

    showToast('Fetch failed.', 'error', 'Network is unreachable');
    expect(alert.textContent).toBe('Fetch failed. Network is unreachable.');

    showToast('Pushed main', 'success', 'origin');
    expect(status.textContent).toBe('Pushed main');

    dispose();
    host.remove();
  });

  it('clears a dismissed toast from its live region even while other toasts remain', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => ToastContainer(), host);
    const alert = host.querySelector('[role="alert"]')!;

    showToast('Push rejected', 'error');
    showToast('Clone failed', 'error');
    expect(alert.textContent).toBe('Clone failed');
    const closes = host.querySelectorAll<HTMLButtonElement>('.toast-close');
    closes[closes.length - 1]!.click();
    await new Promise(r => setTimeout(r, 200));
    expect(host.querySelectorAll('.toast.error').length).toBeGreaterThan(0);
    expect(alert.textContent).toBe('');

    dispose();
    host.remove();
  });
});
