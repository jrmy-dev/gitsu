import type { JSX } from 'solid-js';
import { createSignal, For, onMount, onCleanup, Show } from 'solid-js';
import { open } from '@tauri-apps/plugin-dialog';
import { Icon } from '../icons';
import { openRepo, loadRecentRepos } from '../stores/repoStore';
import { showToast } from './Toast';

type Tab = 'recent' | 'browse';

export function RepoManager(props: { onClose: () => void }): JSX.Element {
  const [tab, setTab] = createSignal<Tab>('recent');
  const [manualPath, setManualPath] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const recent = loadRecentRepos();

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') props.onClose();
  };

  onMount(() => document.addEventListener('keydown', handleKeyDown));
  onCleanup(() => document.removeEventListener('keydown', handleKeyDown));

  const handleOpen = async (path: string) => {
    if (!path.trim()) return;
    setError(null);
    setLoading(true);
    try {
      await openRepo(path.trim());
      showToast(`Opened ${path.split(/[\\/]/).pop() ?? path}`, 'success');
      props.onClose();
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleBrowse = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (selected && typeof selected === 'string') {
      setManualPath(selected);
      setError(null);
    }
  };

  // ---- styles helpers ----
  const tabStyle = (t: Tab): JSX.CSSProperties => ({
    display: 'flex',
    "align-items": 'center',
    gap: '5px',
    padding: '5px 12px',
    "border-radius": '5px',
    border: 'none',
    "font-size": '12px',
    "font-weight": tab() === t ? 600 : 400,
    cursor: 'pointer',
    background: tab() === t ? 'var(--accent-soft)' : 'transparent',
    color: tab() === t ? 'var(--fg)' : 'var(--fg-3)',
    transition: 'background 0.1s, color 0.1s',
  });

  return (
    /* Backdrop */
    <div
      style={{
        position: 'fixed',
        inset: 0,
        "z-index": 200,
        background: 'oklch(0 0 0 / 0.55)',
        display: 'flex',
        "align-items": 'center',
        "justify-content": 'center',
      }}
      onClick={props.onClose}
    >
      {/* Modal panel */}
      <div
        style={{
          width: '480px',
          "max-width": '95vw',
          background: 'var(--bg-2)',
          border: '1px solid var(--border-strong)',
          "border-radius": '10px',
          "box-shadow": 'var(--shadow-pop)',
          display: 'flex',
          "flex-direction": 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            "align-items": 'center',
            "justify-content": 'space-between',
            padding: '12px 16px',
            "border-bottom": '1px solid var(--border-strong)',
            "flex-shrink": 0,
          }}
        >
          <span style={{ "font-size": '13px', "font-weight": 600, "letter-spacing": '-0.01em', color: 'var(--fg)' }}>
            Open Repository
          </span>
          <button
            class="icon-btn-sm"
            title="Close"
            onClick={props.onClose}
          >
            {Icon.cross(11)}
          </button>
        </div>

        {/* Tab switcher */}
        <div
          style={{
            display: 'flex',
            gap: '2px',
            padding: '8px 12px',
            "border-bottom": '1px solid var(--border-strong)',
            "flex-shrink": 0,
          }}
        >
          <button style={tabStyle('recent')} onClick={() => setTab('recent')}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="8" cy="8" r="6"/><path d="M8 5v3l2 2"/>
            </svg>
            Recent
          </button>
          <button style={tabStyle('browse')} onClick={() => setTab('browse')}>
            {Icon.plus(11)}
            Browse
          </button>
        </div>

        {/* Body */}
        <div style={{ "min-height": '200px', "max-height": '360px', "overflow-y": 'auto', padding: '8px 12px' }}>

          {/* Recent tab */}
          <Show when={tab() === 'recent'}>
            <Show
              when={recent.length > 0}
              fallback={
                <div style={{ color: 'var(--fg-4)', "font-size": '12px', padding: '32px 0', "text-align": 'center' }}>
                  No recent repositories
                </div>
              }
            >
              <For each={recent}>
                {(r) => (
                  <div
                    onClick={() => handleOpen(r.path)}
                    style={{
                      display: 'flex',
                      "flex-direction": 'column',
                      gap: '2px',
                      padding: '7px 10px',
                      "border-radius": '6px',
                      cursor: 'pointer',
                      transition: 'background 0.1s',
                    }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = 'var(--bg-2)'; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
                  >
                    <span style={{ "font-size": '12.5px', "font-weight": 500, color: 'var(--fg)' }}>{r.name}</span>
                    <span style={{ "font-size": '11px', color: 'var(--fg-4)', "font-family": 'var(--font-mono)', overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap' }}>
                      {r.path}
                    </span>
                  </div>
                )}
              </For>
            </Show>
          </Show>

          {/* Browse tab */}
          <Show when={tab() === 'browse'}>
            <div style={{ display: 'flex', "flex-direction": 'column', gap: '10px', "padding-top": '8px' }}>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  class="input"
                  style={{ flex: 1, padding: '5px 10px', "font-size": '12px', "font-family": 'var(--font-mono)' }}
                  placeholder="/path/to/repo"
                  value={manualPath()}
                  onInput={(e) => { setManualPath(e.currentTarget.value); setError(null); }}
                  onKeyDown={(e) => e.key === 'Enter' && handleOpen(manualPath())}
                />
                <button
                  class="btn sm"
                  onClick={handleBrowse}
                  title="Browse for folder"
                  style={{ "flex-shrink": 0 }}
                >
                  {Icon.chev(11, 'down')}
                  Folder…
                </button>
              </div>

              <Show when={error()}>
                <div style={{
                  padding: '7px 10px',
                  "border-radius": '5px',
                  background: 'oklch(0.22 0.04 20)',
                  "border-left": '3px solid var(--rem)',
                  "font-size": '11.5px',
                  color: 'var(--rem)',
                  "line-height": '1.4',
                }}>
                  {error()}
                </div>
              </Show>
            </div>
          </Show>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            "align-items": 'center',
            "justify-content": 'flex-end',
            gap: '6px',
            padding: '10px 14px',
            "border-top": '1px solid var(--border-strong)',
            "flex-shrink": 0,
          }}
        >
          <button class="btn sm" onClick={props.onClose}>Cancel</button>
          <Show when={tab() === 'browse'}>
            <button
              class="btn sm primary"
              disabled={loading() || !manualPath().trim()}
              onClick={() => handleOpen(manualPath())}
            >
              {loading() ? 'Opening…' : 'Open'}
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
