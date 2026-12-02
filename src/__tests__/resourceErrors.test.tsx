import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import { createResource, ErrorBoundary } from 'solid-js';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { settled } from '../utils/resource';
import { LoadError } from '../components/LoadError';
import { TagMessage } from '../components/modals/TagMessage';
import { PushDialog } from '../components/modals/PushDialog';

let dispose: (() => void) | undefined;
const flush = () => new Promise(r => setTimeout(r, 0));

afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  invoke.mockReset();
});

function mount(ui: () => unknown) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const onBoundary = vi.fn();
  dispose = render(() => (
    <ErrorBoundary fallback={(e) => { onBoundary(e); return <p>boundary</p>; }}>{ui() as never}</ErrorBoundary>
  ), host);
  return { host, onBoundary };
}

describe('settled', () => {
  it('returns undefined for a failed resource instead of throwing', async () => {
    let value: unknown = 'unset';
    const { onBoundary } = mount(() => {
      const [r] = createResource(() => Promise.reject('boom'));
      return <span>{String(settled(r) ?? 'none')}{(value = settled(r), '')}</span>;
    });
    await flush();
    expect(value).toBeUndefined();
    expect(onBoundary).not.toHaveBeenCalled();
  });
});

describe('LoadError', () => {
  it('shows the message and retries on click', () => {
    const retry = vi.fn();
    const { host } = mount(() => <LoadError error="disk gone" fallback="Could not read" onRetry={retry} />);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('disk gone');
    host.querySelector<HTMLButtonElement>('button')!.click();
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe('dialogs whose data fails to load', () => {
  it('TagMessage shows an inline error with Retry and keeps the window alive', async () => {
    invoke.mockRejectedValue('tag lookup failed');
    const { host, onBoundary } = mount(() => <TagMessage repoId="r" name="v1" />);
    await flush();
    expect(onBoundary).not.toHaveBeenCalled();
    expect(host.textContent).toContain('tag lookup failed');
    expect(host.textContent).toContain('Retry');
  });

  it('PushDialog shows an inline error with Retry and keeps the window alive', async () => {
    invoke.mockRejectedValue('branches unavailable');
    const { host, onBoundary } = mount(() => <PushDialog repoId="r" branch={null} />);
    await flush();
    expect(onBoundary).not.toHaveBeenCalled();
    expect(host.textContent).toContain('branches unavailable');
    expect(host.textContent).toContain('Retry');
  });
});
