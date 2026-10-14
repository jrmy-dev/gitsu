import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { guardWindowClose, setRepoLeaveGuard, type CloseRequestSource } from '../stores/repoStore';

function fakeWindow() {
  let handler: ((e: { preventDefault(): void }) => void | Promise<void>) | null = null;
  const win: CloseRequestSource = {
    onCloseRequested: (h) => { handler = h; return Promise.resolve(() => { handler = null; }); },
  };
  const close = async () => {
    const preventDefault = vi.fn();
    await handler?.({ preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  return { win, close };
}

describe('window close guard', () => {
  it('keeps the window open while unsaved editor changes are not confirmed', async () => {
    const { win, close } = fakeWindow();
    await guardWindowClose(win);

    setRepoLeaveGuard(null);
    expect(await close()).toBe(false);

    setRepoLeaveGuard(() => Promise.resolve(false));
    expect(await close()).toBe(true);

    setRepoLeaveGuard(() => Promise.resolve(true));
    expect(await close()).toBe(false);

    setRepoLeaveGuard(() => false);
    expect(await close()).toBe(true);
    setRepoLeaveGuard(null);
  });
});
