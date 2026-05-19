import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from './Toast';

interface PRSummaryGeneratorProps {
  repoId: string;
  baseSha?: string;
  headSha?: string;
  onGenerated?: (summary: string) => void;
}

export function PRSummaryGenerator(props: PRSummaryGeneratorProps): JSX.Element {
  const [summary, setSummary] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const generateSummary = async () => {
    if (!props.baseSha || !props.headSha) {
      setError('Missing commit SHAs for PR summary');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await invoke<string>('cmd_generate_pr_summary', {
        repoId: props.repoId,
        baseSha: props.baseSha,
        headSha: props.headSha,
      });
      setSummary(result);
      props.onGenerated?.(result);
      showToast('PR summary generated', 'success');
    } catch (e) {
      const msg = String(e);
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const copySummary = () => {
    const text = summary();
    if (!text) return;
    navigator.clipboard.writeText(text)
      .then(() => showToast('Copied to clipboard', 'success'))
      .catch(() => showToast('Failed to copy', 'error'));
  };

  return (
    <div style={{ padding: '12px', 'border-bottom': '1px solid var(--border-strong)' }}>
      <div style={{ display: 'flex', gap: '8px', 'margin-bottom': '12px' }}>
        <button
          class="btn sm primary"
          onClick={generateSummary}
          disabled={loading() || !props.baseSha || !props.headSha}
        >
          {loading() ? 'Generating…' : 'Generate Summary'}
        </button>
        <Show when={summary()}>
          <button class="btn sm" onClick={copySummary}>
            Copy
          </button>
        </Show>
      </div>

      <Show when={error()}>
        <div style={{ padding: '8px', background: 'var(--rem-soft)', color: 'var(--rem)', 'border-radius': '4px', 'font-size': '12px', 'margin-bottom': '8px' }}>
          {error()}
        </div>
      </Show>

      <Show when={summary()}>
        <div style={{ 'font-size': '12px', 'line-height': 1.5, 'max-height': '400px', 'overflow-y': 'auto', padding: '8px', background: 'var(--bg)', 'border-radius': '4px', 'border': '1px solid var(--border-strong)' }}>
          <div style={{ 'white-space': 'pre-wrap', 'word-break': 'break-word' }}>
            {summary()}
          </div>
        </div>
      </Show>
    </div>
  );
}
