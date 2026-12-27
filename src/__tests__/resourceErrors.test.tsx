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
  it('shows the message as a sentence and retries on click', () => {
    const retry = vi.fn();
    const { host } = mount(() => <LoadError error="disk gone" fallback="Could not read" onRetry={retry} />);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Disk gone');
    host.querySelector<HTMLButtonElement>('button')!.click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps the case of a leading path, identifier or command name', () => {
    const { host } = mount(() => (
      <>
        <LoadError error="src/a.ts: denied" fallback="x" />
        <LoadError error="index.lock exists" fallback="x" />
        <LoadError error="ssh-add failed" fallback="x" />
      </>
    ));
    const texts = [...host.querySelectorAll('.load-error-text')].map(e => e.textContent);
    expect(texts).toEqual(['src/a.ts: denied.', 'index.lock exists.', 'ssh-add failed.']);
  });

  it('closes the line with a period only when the message lacks end punctuation', () => {
    const { host } = mount(() => (
      <>
        <LoadError error="disk gone" fallback="x" />
        <LoadError error="Access denied." fallback="x" />
        <LoadError error="Is the server up?" fallback="x" />
        <LoadError error="Exit code (128)" fallback="x" />
      </>
    ));
    const texts = [...host.querySelectorAll('.load-error-text')].map(e => e.textContent);
    expect(texts).toEqual(['Disk gone.', 'Access denied.', 'Is the server up?', 'Exit code (128)']);
  });

  it('puts Retry under the message when the error is titled', () => {
    const { host } = mount(() => <LoadError title="Could not read the file" error="denied" fallback="x" onRetry={() => {}} />);
    expect(host.querySelector('.load-error-body .load-error-btn')?.textContent).toBe('Retry');
  });
});

describe('dialogs whose data fails to load', () => {
  it('TagMessage shows an inline error with Retry and keeps the window alive', async () => {
    invoke.mockRejectedValue('tag lookup failed');
    const { host, onBoundary } = mount(() => <TagMessage repoId="r" name="v1" />);
    await flush();
    expect(onBoundary).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Tag lookup failed');
    expect(host.textContent).toContain('Retry');
  });

  it('PushDialog shows an inline error with Retry and keeps the window alive', async () => {
    invoke.mockRejectedValue('branches unavailable');
    const { host, onBoundary } = mount(() => <PushDialog repoId="r" branch={null} />);
    await flush();
    expect(onBoundary).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Branches unavailable');
    expect(host.textContent).toContain('Retry');
  });
});
