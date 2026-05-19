import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from './Toast';

interface BisectStatus {
  current_sha: string;
  remaining_count: number;
  tested_count: number;
  is_complete: boolean;
  result_sha?: string;
}

interface BisectUIProps {
  repoId: string;
  onComplete?: () => void;
}

export function BisectUI(props: BisectUIProps): JSX.Element {
  const [status, setStatus] = createSignal<BisectStatus | null>(null);
  const [badSha, setBadSha] = createSignal('');
  const [goodSha, setGoodSha] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const startBisect = async () => {
    if (!badSha().trim() || !goodSha().trim()) {
      setError('Please enter both bad and good commit SHAs');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await invoke<BisectStatus>('cmd_start_bisect', {
        repoId: props.repoId,
        badSha: badSha(),
        goodSha: goodSha(),
      });
      setStatus(result);
      showToast('Bisect started', 'success');
    } catch (e) {
      const msg = String(e);
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const markGood = async () => {
    setLoading(true);
    try {
      const result = await invoke<BisectStatus>('cmd_bisect_good', {
        repoId: props.repoId,
      });
      setStatus(result);
      if (result.is_complete) {
        showToast(`Found bad commit: ${result.result_sha}`, 'success');
        props.onComplete?.();
      } else {
        showToast(`Testing next commit (${result.remaining_count} remaining)`, 'info');
      }
    } catch (e) {
      showToast(String(e), 'error');
    } finally {
      setLoading(false);
    }
  };

  const markBad = async () => {
    setLoading(true);
    try {
      const result = await invoke<BisectStatus>('cmd_bisect_bad', {
        repoId: props.repoId,
      });
      setStatus(result);
      if (result.is_complete) {
        showToast(`Found bad commit: ${result.result_sha}`, 'success');
        props.onComplete?.();
      } else {
        showToast(`Testing next commit (${result.remaining_count} remaining)`, 'info');
      }
    } catch (e) {
      showToast(String(e), 'error');
    } finally {
      setLoading(false);
    }
  };

  const abort = async () => {
    try {
      await invoke('cmd_abort_bisect', { repoId: props.repoId });
      setStatus(null);
      setBadSha('');
      setGoodSha('');
      showToast('Bisect aborted', 'info');
    } catch (e) {
      showToast(String(e), 'error');
    }
  };

  return (
    <div style={{
      padding: '16px',
      background: 'var(--bg-2)',
      'border-radius': '8px',
      'border': '1px solid var(--border-strong)',
    }}>
      <h3 style={{ margin: '0 0 12px 0', 'font-size': '14px', color: 'var(--fg)' }}>
        Binary Search for Bad Commit
      </h3>

      <Show when={error()}>
        <div style={{
          padding: '8px',
          background: 'var(--rem-soft)',
          color: 'var(--rem)',
          'border-radius': '4px',
          'font-size': '12px',
          'margin-bottom': '12px',
        }}>
          {error()}
        </div>
      </Show>

      <Show when={!status()} fallback={
        <div>
          <div style={{
            padding: '12px',
            background: 'var(--bg)',
            'border-radius': '4px',
            'margin-bottom': '12px',
          }}>
            <div style={{ 'font-size': '12px', color: 'var(--fg-3)', 'margin-bottom': '8px' }}>
              Current Commit:
            </div>
            <code style={{
              'font-size': '13px',
              color: 'var(--accent)',
              'font-family': 'var(--font-mono)',
              'word-break': 'break-all',
            }}>
              {status()!.current_sha.slice(0, 12)}
            </code>
            <div style={{ 'font-size': '11px', color: 'var(--fg-4)', 'margin-top': '8px' }}>
              Remaining commits: {status()!.remaining_count}
            </div>
          </div>

          <Show when={status()!.is_complete && status()!.result_sha}>
            <div style={{
              padding: '12px',
              background: 'var(--add-soft)',
              'border-radius': '4px',
              'margin-bottom': '12px',
              'border-left': '3px solid var(--add)',
            }}>
              <div style={{ 'font-size': '12px', color: 'var(--add)', 'font-weight': 600 }}>
                ✓ Bisect Complete
              </div>
              <code style={{
                'font-size': '13px',
                color: 'var(--add)',
                'font-family': 'var(--font-mono)',
                'margin-top': '8px',
                display: 'block',
                'word-break': 'break-all',
              }}>
                {status()!.result_sha}
              </code>
            </div>
          </Show>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              class="btn sm primary"
              onClick={markGood}
              disabled={loading() || status()!.is_complete}
            >
              {loading() ? 'Testing…' : '✓ Good'}
            </button>
            <button
              class="btn sm"
              onClick={markBad}
              disabled={loading() || status()!.is_complete}
              style={{ background: 'var(--rem-soft)', color: 'var(--rem)' }}
            >
              {loading() ? 'Testing…' : '✗ Bad'}
            </button>
            <button
              class="btn sm"
              onClick={abort}
              disabled={loading()}
              style={{ 'margin-left': 'auto' }}
            >
              Abort
            </button>
          </div>
        </div>
      }>
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
          <input
            type="text"
            placeholder="Bad commit SHA (current broken state)"
            value={badSha()}
            onInput={(e) => setBadSha(e.currentTarget.value)}
            style={{
              'font-size': '12px',
              padding: '8px',
              background: 'var(--bg)',
              border: '1px solid var(--border-strong)',
              'border-radius': '4px',
              color: 'var(--fg-2)',
              'font-family': 'var(--font-mono)',
            }}
          />
          <input
            type="text"
            placeholder="Good commit SHA (last known working state)"
            value={goodSha()}
            onInput={(e) => setGoodSha(e.currentTarget.value)}
            style={{
              'font-size': '12px',
              padding: '8px',
              background: 'var(--bg)',
              border: '1px solid var(--border-strong)',
              'border-radius': '4px',
              color: 'var(--fg-2)',
              'font-family': 'var(--font-mono)',
            }}
          />
          <button
            class="btn primary"
            onClick={startBisect}
            disabled={loading() || !badSha().trim() || !goodSha().trim()}
          >
            {loading() ? 'Starting…' : 'Start Bisect'}
          </button>
        </div>
      </Show>
    </div>
  );
}
