import { createSignal, createEffect, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

interface BlameLine {
  line_number: number;
  sha: string;
  author: string;
  date: number;
  message: string;
}

interface BlameGutterProps {
  repoId: string;
  filePath: string;
  sha?: string;
  lineCount: number;
}

export function BlameGutter(props: BlameGutterProps) {
  const [blame, setBlame] = createSignal<Map<number, BlameLine> | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [hoveredLine, setHoveredLine] = createSignal<number | null>(null);

  createEffect(async () => {
    setLoading(true);
    try {
      const result = await invoke<Record<string, BlameLine>>('cmd_get_blame', {
        repoId: props.repoId,
        filePath: props.filePath,
        sha: props.sha,
      });

      const blameMap = new Map<number, BlameLine>();
      for (const [key, value] of Object.entries(result)) {
        const lineNum = parseInt(key);
        blameMap.set(lineNum, value);
      }
      setBlame(blameMap);
    } catch (e) {
      console.error('Failed to load blame:', e);
      setBlame(null);
    } finally {
      setLoading(false);
    }
  });

  const formatDate = (timestamp: number): string => {
    const date = new Date(timestamp * 1000);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const getAuthorInitials = (author: string): string => {
    return author
      .split(' ')
      .map(part => part[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <div style={{
      display: 'flex',
      'flex-direction': 'column',
      'font-size': '11px',
      'font-family': 'var(--font-mono)',
      background: 'var(--bg-2)',
      'border-right': '1px solid var(--border-strong)',
      'user-select': 'none',
      'min-width': '140px',
    }}>
      <Show when={!loading()} fallback={
        <div style={{ padding: '8px', color: 'var(--fg-4)', 'text-align': 'center' }}>
          Loading blame…
        </div>
      }>
        <For each={Array.from({ length: props.lineCount }, (_, i) => i + 1)}>
          {(lineNum) => {
            const blameLine = () => blame()?.get(lineNum);

            return (
              <div
                style={{
                  display: 'flex',
                  gap: '4px',
                  padding: '2px 6px',
                  height: '20px',
                  'align-items': 'center',
                  'border-bottom': '1px solid var(--border-strong)',
                  background: hoveredLine() === lineNum ? 'var(--bg-2)' : 'transparent',
                  color: hoveredLine() === lineNum ? 'var(--accent)' : 'var(--fg-4)',
                  'white-space': 'nowrap',
                  overflow: 'hidden',
                  'text-overflow': 'ellipsis',
                  cursor: 'default',
                }}
                onMouseEnter={() => setHoveredLine(lineNum)}
                onMouseLeave={() => setHoveredLine(null)}
                title={blameLine()
                  ? `${blameLine()!.author} - ${new Date(blameLine()!.date * 1000).toLocaleString()}\n${blameLine()!.message}`
                  : 'No blame info'
                }
              >
                <Show when={blameLine()}>
                  {(line) => (
                    <>
                      <span style={{ 'min-width': '18px' }}>
                        {getAuthorInitials(line().author)}
                      </span>
                      <span style={{ color: hoveredLine() === lineNum ? 'var(--accent)' : 'var(--fg-3)' }}>
                        {formatDate(line().date)}
                      </span>
                    </>
                  )}
                </Show>
              </div>
            );
          }}
        </For>
      </Show>
    </div>
  );
}
