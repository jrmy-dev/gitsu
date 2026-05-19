import { createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { setPrPanelOpen } from '../stores/appStore';
import type { PR } from '../types';

interface PRPanelProps { repoId: string | null }

const STATE_COLORS: Record<string, string> = {
  Open:   'var(--feat)',
  Merged: '#7a5cd9',
  Closed: 'var(--removed)',
  Draft:  'var(--fg-4)',
};

export function PRPanel(props: PRPanelProps) {
  const [prs] = createResource(() => props.repoId, async (_id) => {
    // PRPanel in G4 is a simplified slide-over; full PR list needs provider/owner/name
    // For now return empty — wired up when auth is configured
    return [] as PR[];
  });

  return (
    <>
      <div class="pr-backdrop" onClick={() => setPrPanelOpen(false)} />
      <div class="pr-slideover">
        <div class="pr-header">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="3" cy="3" r="1.5" stroke="var(--accent-2)" stroke-width="1.2"/>
            <circle cx="3" cy="11" r="1.5" stroke="var(--accent-2)" stroke-width="1.2"/>
            <circle cx="11" cy="3" r="1.5" stroke="var(--accent-2)" stroke-width="1.2"/>
            <path d="M3 4.5V9.5M8.5 5.5C9.5 3.5 11 4.5 11 4.5" stroke="var(--accent-2)" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
          <span class="pr-header-title">Pull Requests</span>
          <button class="modal-close-btn" onClick={() => setPrPanelOpen(false)}>×</button>
        </div>
        <div class="pr-body">
          <For each={prs() ?? []}>
            {(pr) => (
              <div class="pr-row">
                <span class="pr-state-dot" style={`background:${STATE_COLORS[pr.state] ?? 'var(--fg-3)'}`} />
                <div class="pr-row-body">
                  <div class="pr-row-meta">
                    <code class="pr-num">#{pr.number}</code>
                    <span class="pr-title">{pr.title}</span>
                  </div>
                  <div class="pr-row-branches">
                    <code>{pr.head_branch}</code>
                    <span>→</span>
                    <code>{pr.base_branch}</code>
                  </div>
                </div>
              </div>
            )}
          </For>
          <Show when={!prs()?.length}>
            <p class="staging-empty-hint">No open pull requests.</p>
          </Show>
        </div>
      </div>
    </>
  );
}
