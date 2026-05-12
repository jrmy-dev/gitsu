import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import { Icon } from '../icons';
import type { RepoInfo } from '../types';

interface ActionToolbarProps {
  repoInfo: RepoInfo | null;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
  onOpenRepo: () => void;
  onConflict: () => void;
  onShowPR: () => void;
  onInteractiveRebase?: () => void;
  onBisect?: () => void;
  onWorktrees?: () => void;
  onSubmodules?: () => void;
  onTerminal?: () => void;
  terminalActive?: boolean;
}

export function ActionToolbar(props: ActionToolbarProps): JSX.Element {
  return (
    <div class="actionbar">
      {/* Left zone — branch selector */}
      <div class="left-zone">
        <div class="branch-selector">
          <span class="swatch"/>
          {Icon.branch(11)}
          <span class="name">
            {props.repoInfo?.branch ?? 'No repo'}
          </span>
          {Icon.chev(10)}
        </div>
      </div>

      {/* Center zone — action buttons */}
      <div class="center-zone">
        {/* Undo / Redo */}
        <button class="action-btn" title="Undo" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 8h7a3 3 0 010 6H7M3 8l3-3M3 8l3 3"/>
          </svg>
        </button>
        <button class="action-btn" title="Redo" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M13 8H6a3 3 0 000 6h3M13 8l-3-3M13 8l-3 3"/>
          </svg>
        </button>

        <div class="ab-divider"/>

        {/* Fetch / Pull / Push */}
        <button class="action-btn" title="Fetch" onClick={props.onFetch}>
          {Icon.fetch(15)}
        </button>
        <Show when={props.repoInfo} fallback={
          <button class="action-btn" title="Pull" disabled>{Icon.pull(15)}</button>
        }>
          <button class="action-btn primary" title="Pull" onClick={props.onPull}>
            {Icon.pull(15)}
          </button>
        </Show>
        <button class="action-btn" title="Push" onClick={props.onPush}>
          {Icon.push(15)}
        </button>

        <div class="ab-divider"/>

        {/* Branch / Merge / Rebase / Cherry-pick */}
        <button class="action-btn" title="New branch" disabled>{Icon.branch(15)}</button>
        <button class="action-btn" title="Merge" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="13" r="1.5"/>
            <path d="M4 4.5v7M4 8c0-2 2-3 4-3h2.5c2 0 3 1 3 3v3.5"/>
          </svg>
        </button>
        <button
          class="action-btn"
          title="Interactive Rebase"
          disabled={!props.repoInfo}
          onClick={props.onInteractiveRebase}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="8" r="1.5"/>
            <path d="M4 4.5v7M5.5 8H10.5"/>
          </svg>
        </button>
        <button
          class="action-btn"
          title="Bisect"
          disabled={!props.repoInfo}
          onClick={props.onBisect}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 8h12M8 2v12M5.5 5.5l3 3 3-3"/>
          </svg>
        </button>
        <button class="action-btn" title="Cherry-pick" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M8 3v3M8 6c-2 0-4 1.5-4 4s1.8 3 4 3 4-1 4-3-2-4-4-4zM10 4c-1 1-2 1-2 2"/>
          </svg>
        </button>

        <div class="ab-divider"/>

        {/* Stash / Pop / Tag */}
        <button class="action-btn" title="Stash" disabled>{Icon.stash(15)}</button>
        <button class="action-btn" title="Pop stash" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="9" width="12" height="3" rx="1"/>
            <rect x="2" y="12" width="12" height="2" rx="1" opacity=".5"/>
            <path d="M8 7V2M5.5 4.5L8 2l2.5 2.5"/>
          </svg>
        </button>
        <button class="action-btn" title="Tag" disabled>{Icon.tag(15)}</button>

        <div class="ab-divider"/>

        {/* Conflict / PR */}
        <button class="action-btn" title="Conflicts" disabled onClick={props.onConflict}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M8 2l6 11H2L8 2zM8 7v3M8 11.5v.5"/>
          </svg>
        </button>
        <button class="action-btn" title="Pull Requests" disabled onClick={props.onShowPR}>
          {Icon.pr(15)}
        </button>

        <div class="ab-divider"/>

        {/* Worktrees / Submodules / Terminal */}
        <button
          class="action-btn"
          title="Worktrees"
          disabled={!props.repoInfo}
          onClick={props.onWorktrees}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="2" width="5" height="5" rx="1"/>
            <rect x="9" y="2" width="5" height="5" rx="1"/>
            <rect x="2" y="9" width="5" height="5" rx="1"/>
            <path d="M9 11.5h5M11.5 9v5"/>
          </svg>
        </button>
        <button
          class="action-btn"
          title="Submodules"
          disabled={!props.repoInfo}
          onClick={props.onSubmodules}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="4" width="12" height="9" rx="1.5"/>
            <path d="M5 4V3a1 1 0 011-1h4a1 1 0 011 1v1"/>
            <path d="M5 9h6M5 11.5h4"/>
          </svg>
        </button>
        <button
          class={`action-btn${props.terminalActive ? ' active' : ''}`}
          title="Terminal (Ctrl+`)"
          onClick={props.onTerminal}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/>
            <path d="M4 6l2.5 2.5L4 11"/>
            <path d="M9 11h3"/>
          </svg>
        </button>
      </div>

      {/* Right zone — search */}
      <div class="right-zone">
        <div class="global-search">
          {Icon.search(11)}
          <input placeholder="Search commits, files, branches…"/>
          <span class="kbd">⌘K</span>
        </div>
      </div>
    </div>
  );
}
