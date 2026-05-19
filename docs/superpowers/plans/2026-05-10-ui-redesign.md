# Gitsu UI Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current ad-hoc Tailwind UI with the hi-fi design system defined in `design_gitsu/`, producing a polished desktop Git client shell.

**Architecture:** CSS vars system (warm dark palette, density modes, Geist font) replaces Tailwind utilities. App shell is a 4-row CSS grid (titlebar/actionbar/workspace/statusbar). Canvas-based graph is kept but wrapped in the new visual structure. AI/PR/conflict features are rendered as mocked/disabled UI — no backend changes.

**Tech Stack:** Tauri 2, SolidJS 1.9, TypeScript strict, CSS custom properties, Geist font (npm `geist` package), existing 35 Rust IPC commands unchanged.

**Reference:** Every design decision is in `design_gitsu/`. Read the relevant `.jsx` and `styles.css` before implementing each task. The mock wins on ambiguity.

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `src/styles/tokens.css` | Create | All CSS vars, density, animations, scrollbar |
| `src/style.css` | Modify | Replace `@tailwind` with tokens import |
| `src/icons.tsx` | Create | SolidJS SVG icon components + GitsuMark |
| `src/App.tsx` | Rewrite | 4-row grid shell, state, modal routing |
| `src/App.css` | Delete content | Keep file, empty it |
| `src/components/Titlebar.tsx` | Create | Repo tabs + right cluster |
| `src/components/ActionToolbar.tsx` | Create | Branch selector + icon buttons + search |
| `src/components/StatusBar.tsx` | Create | Bottom status strip |
| `src/components/GraphToolbar.tsx` | Create | Filter + layout toggle + commit count |
| `src/components/Sidebar.tsx` | Rewrite | Brand, sections (Local/Remotes/Tags/Stashes/PRs), actions |
| `src/components/Graph.tsx` | Modify | Update LANE_COLORS to CSS vars, wrap in graph-wrap |
| `src/components/Diff.tsx` | Rewrite | File tabs, diff parser, keep CodeMirror content |
| `src/components/Staging.tsx` | Rewrite | File rows, commit composer, mocked AI bar |
| `src/components/Toast.tsx` | Rewrite | Blurred toast with icon badge |
| `src/components/BranchOps.tsx` | Delete | Functionality folded into ActionToolbar |
| `src/components/CommitDetails.tsx` | Delete | Replaced by modal below |
| `src/components/modals/RepoPicker.tsx` | Create | Recent/Browse/Clone/Init tabs |
| `src/components/modals/CommitDetails.tsx` | Create | Full commit modal (author, CI, files) |
| `src/components/modals/AISettings.tsx` | Create | Provider/key/model modal (mocked) |

---

## Task 1: CSS Foundation + Geist Font

**Files:**
- Create: `src/styles/tokens.css`
- Modify: `src/style.css`
- Modify: `package.json` (add `geist`)

- [ ] **Step 1: Install Geist font package**

```powershell
pnpm add geist
```

- [ ] **Step 2: Check what the geist package exports**

```powershell
ls node_modules/geist/dist/
```

Look for a `fonts.css` or similar entry point. The package exports CSS at `node_modules/geist/dist/fonts.css` (Geist Sans) and `node_modules/geist/dist/mono/fonts.css` (Geist Mono). If those paths don't exist, check `node_modules/geist/` for any `.css` file.

- [ ] **Step 3: Create `src/styles/tokens.css`**

Paste the ENTIRE content of `design_gitsu/styles.css` (it is the design contract) plus add `@font-face` at the top and a `@keyframes spin` for the spinner icon:

```css
/* Import Geist — resolved by Vite via node_modules */
@import "geist/dist/fonts.css";

/* If that import fails, add this fallback @font-face block:
@font-face {
  font-family: "Geist";
  src: url("../../node_modules/geist/dist/fonts/geist-sans/Geist-Regular.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
}
@font-face {
  font-family: "Geist Mono";
  src: url("../../node_modules/geist/dist/fonts/geist-mono/GeistMono-Regular.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
}
*/

/* Then paste the full content of design_gitsu/styles.css below */
```

After the font block, paste the full `design_gitsu/styles.css` content verbatim. Do NOT modify its class names or values.

Also add at the end:
```css
@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
```

- [ ] **Step 4: Update `src/style.css`**

Replace the current content (which is `@tailwind base; @tailwind components; @tailwind utilities;`) with:

```css
@import './styles/tokens.css';
```

- [ ] **Step 5: Verify no build errors**

```powershell
npx tsc --noEmit
```

Expected: 0 errors (the TypeScript check doesn't care about CSS).

Start the dev server briefly to confirm Geist font is loading:
```powershell
pnpm dev
```
Open http://localhost:1420. The page will look broken (Tailwind gone) but check that the Geist font loads in DevTools → Network.

- [ ] **Step 6: Commit**

```powershell
rtk git add src/styles/tokens.css src/style.css package.json pnpm-lock.yaml
rtk git commit -m "feat: add CSS design system + Geist font"
```

---

## Task 2: Icons + GitsuMark

**Files:**
- Create: `src/icons.tsx`

The mockup uses `Icon.xxx(size)` helper. We need SolidJS equivalents. Read `design_gitsu/icons.jsx` — it defines every icon. Convert each to a SolidJS function component.

- [ ] **Step 1: Create `src/icons.tsx`**

```tsx
import type { JSX } from 'solid-js';

// Shared SVG props for stroke-based icons
const S = (s: number) => ({
  width: s, height: s, viewBox: "0 0 16 16", fill: "none",
  stroke: "currentColor", "stroke-width": "1.5",
  "stroke-linecap": "round" as const, "stroke-linejoin": "round" as const,
});

export const Icon = {
  branch: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="6" r="1.5"/>
      <path d="M4 4.5v7M4 9.5C4 7 6 6 8 6h2.5"/>
    </svg>
  ),
  tag: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M2 2h6l6 6-6 6-6-6V2z"/><circle cx="5" cy="5" r="1"/>
    </svg>
  ),
  stash: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <rect x="2" y="3" width="12" height="3" rx="1"/>
      <rect x="2" y="7" width="12" height="3" rx="1" opacity=".7"/>
      <rect x="2" y="11" width="12" height="3" rx="1" opacity=".4"/>
    </svg>
  ),
  remote: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>
    </svg>
  ),
  chev: (s = 12, dir: 'down' | 'right' | 'up' | 'left' = 'down'): JSX.Element => {
    const r = { down: 0, right: -90, up: 180, left: 90 }[dir];
    return (
      <svg {...S(s)} style={{ transform: `rotate(${r}deg)` }}>
        <path d="M4 6l4 4 4-4"/>
      </svg>
    );
  },
  search: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="7" cy="7" r="4.5"/><path d="M11 11l3 3"/>
    </svg>
  ),
  plus: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6">
      <path d="M8 3v10M3 8h10"/>
    </svg>
  ),
  settings: (s = 14): JSX.Element => (
    <svg {...S(s)} stroke-width="1.4">
      <circle cx="8" cy="8" r="2"/>
      <path d="M8 1v2M8 13v2M14.5 8h-2M3.5 8h-2M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4M12.6 12.6l-1.4-1.4M4.8 4.8L3.4 3.4"/>
    </svg>
  ),
  folder: (s = 14): JSX.Element => (
    <svg {...S(s)} stroke-width="1.4" stroke-linejoin="round">
      <path d="M2 4a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1V4z"/>
    </svg>
  ),
  pull: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M8 3v8M5 8l3 3 3-3M3 14h10"/>
    </svg>
  ),
  push: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M8 13V5M5 8l3-3 3 3M3 2h10"/>
    </svg>
  ),
  fetch: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M3 8a5 5 0 019-3M13 8a5 5 0 01-9 3"/>
      <path d="M12 2v3h-3M4 14v-3h3"/>
    </svg>
  ),
  pr: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="13" r="1.5"/>
      <path d="M4 4.5v7M12 7v4.5M9 4l3-1-1 3"/>
    </svg>
  ),
  spark: (s = 12): JSX.Element => (
    <svg width={s} height={s} viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 1l1.6 4.4L14 7l-4.4 1.6L8 13l-1.6-4.4L2 7l4.4-1.6L8 1zM13 11l.7 1.8L15.5 13l-1.8.7L13 15.5l-.7-1.8L10.5 13l1.8-.7L13 11z"/>
    </svg>
  ),
  check: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="2">
      <path d="M3 8.5l3.5 3.5L13 5"/>
    </svg>
  ),
  cross: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6">
      <path d="M4 4l8 8M12 4l-8 8"/>
    </svg>
  ),
  spinner: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6" style={{ animation: "spin 0.9s linear infinite" }}>
      <path d="M8 1.5a6.5 6.5 0 016.5 6.5"/>
    </svg>
  ),
  more: (s = 14): JSX.Element => (
    <svg width={s} height={s} viewBox="0 0 16 16" fill="currentColor">
      <circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/>
    </svg>
  ),
  collapse: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M2 6l3-3 3 3M14 10l-3 3-3-3"/>
    </svg>
  ),
};

export function GitsuMark(props: { size?: number; accent?: string }): JSX.Element {
  const size = props.size ?? 22;
  const accent = props.accent ?? "var(--accent)";
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
      <path
        d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z"
        fill={accent}
      />
      <circle cx="16" cy="11" r="2.4" fill="oklch(0.18 0.04 30)"/>
      <circle cx="16.7" cy="10.3" r="0.7" fill="oklch(0.96 0.005 60)"/>
      <path d="M9.5 20v6.5c0 .8.4 1.5 1.2 1.5s1.3-.7 1.3-1.5V20" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
      <path d="M14 20v8c0 .8.4 1.5 1 1.5s1-.7 1-1.5v-8" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
      <path d="M18 20v8c0 .8.5 1.5 1 1.5s1-.7 1-1.5v-8" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
      <path d="M22.5 20v6.5c0 .8.5 1.5 1.3 1.5s1.2-.7 1.2-1.5V20" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
    </svg>
  );
}

// Avatar — colored circle with initials
export function Avatar(props: { name: string; col?: number; size?: number }): JSX.Element {
  const col = props.col ?? 0;
  const size = props.size ?? 16;
  const initials = props.name
    .split(/\s+/).filter(Boolean).slice(0, 2)
    .map(p => p[0].toUpperCase()).join('');
  return (
    <span
      class="avatar"
      style={{
        width: `${size}px`, height: `${size}px`,
        "font-size": `${Math.round(size * 0.5)}px`,
        background: `var(--br-${col % 6})`,
      }}
    >{initials}</span>
  );
}
```

- [ ] **Step 2: Verify TypeScript compiles**

```powershell
npx tsc --noEmit
```

Expected: 0 errors.

- [ ] **Step 3: Commit**

```powershell
rtk git add src/icons.tsx
rtk git commit -m "feat: SolidJS icon components + GitsuMark + Avatar"
```

---

## Task 3: App Shell — Titlebar + StatusBar + App.tsx

**Files:**
- Create: `src/components/Titlebar.tsx`
- Create: `src/components/StatusBar.tsx`
- Rewrite: `src/App.tsx`

Read `design_gitsu/app.jsx` for `Titlebar`, `StatusBar`, `EmptyState`, `LoadingState` and the `App` function structure before writing.

The outer app grid is:
```css
.app { display: grid; grid-template-rows: 36px 48px 1fr 24px; height: 100vh; }
```

App.tsx manages these signals:
- `repoPath` — currently open repo path
- `repoInfo` — loaded RepoInfo
- `selectedSha` — selected commit
- `refreshKey` — bump to reload graph
- `view` — `'main' | 'details' | 'ai' | 'repo'` (modal routing)
- `diffMode` — `'inline' | 'split'`

- [ ] **Step 1: Create `src/components/Titlebar.tsx`**

```tsx
import { createSignal, For } from 'solid-js';
import { GitsuMark, Icon } from '../icons';

interface Tab {
  name: string;
  branch: string;
}

// Static mock tabs for now — multi-repo in a future task
const TABS: Tab[] = [
  { name: 'gitsu/core', branch: 'feat/diff-virtualized' },
];

export function Titlebar(): JSX.Element {
  const [active, setActive] = createSignal(0);
  return (
    <div class="titlebar">
      <div class="app-icon"><GitsuMark size={18}/></div>
      <div class="tabs">
        <For each={TABS}>{(t, i) => (
          <div
            class={`tab${active() === i() ? ' active' : ''}`}
            onClick={() => setActive(i())}
          >
            {active() === i() && <span class="ico-dot"/>}
            <span class="name">{t.name}</span>
            <span class="x">{Icon.cross(10)}</span>
          </div>
        )}</For>
        <button class="tab-add" title="New tab">{Icon.plus(13)}</button>
      </div>
      <div class="right-cluster">
        <button class="icon-btn" title="Notifications">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 12V8a5 5 0 0110 0v4l1 1.5H2L3 12zM6 14a2 2 0 004 0"/>
          </svg>
          <span class="badge"/>
        </button>
        <button class="icon-btn" title="Settings">{Icon.settings(14)}</button>
      </div>
    </div>
  );
}
```

Note: the `import type { JSX } from 'solid-js';` needs to be added at the top.

- [ ] **Step 2: Create `src/components/StatusBar.tsx`**

The status bar is static for now — it will read from repoInfo in a future integration pass.

```tsx
import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import type { RepoInfo } from '../types';

export function StatusBar(props: { repoInfo: RepoInfo | null }): JSX.Element {
  return (
    <div class="statusbar">
      <div class="left">
        <Show when={props.repoInfo} fallback={
          <span class="item"><span style={{ color: "var(--fg-3)" }}>No repository open</span></span>
        }>
          {(info) => (
            <>
              <span class="item accent">
                <span class="dot"/>
                <span>{info().branch}</span>
              </span>
              <span class="item">
                <span style={{ color: "var(--fg-3)" }}>idle</span>
              </span>
            </>
          )}
        </Show>
      </div>
      <div class="right">
        <span class="item">
          <span style={{ color: "var(--fg-3)" }}>Tauri 2 · Solid 1.9</span>
        </span>
        <span class="item">
          <span class="dot"/>
          <span>idle</span>
        </span>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Rewrite `src/App.tsx`**

Full replacement. The existing App.tsx uses `CommitDetails` (removed) and `BranchOps` (removed). Wire the new components:

```tsx
import { createSignal, Show } from 'solid-js';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { Titlebar } from './components/Titlebar';
import { ActionToolbar } from './components/ActionToolbar';
import { StatusBar } from './components/StatusBar';
import { Sidebar } from './components/Sidebar';
import { Graph } from './components/Graph';
import { GraphToolbar } from './components/GraphToolbar';
import { Diff } from './components/Diff';
import { Staging } from './components/Staging';
import { ToastContainer, showToast } from './components/Toast';
import type { RepoInfo } from './types';

// Modal imports (created in Task 9)
// import { RepoPicker } from './components/modals/RepoPicker';
// import { CommitDetails } from './components/modals/CommitDetails';
// import { AISettings } from './components/modals/AISettings';

export type ViewId = 'main' | 'details' | 'ai' | 'repo' | 'empty' | 'loading';
export type DiffMode = 'inline' | 'split';

export default function App() {
  const [repoPath, setRepoPath] = createSignal<string | null>(null);
  const [repoInfo, setRepoInfo] = createSignal<RepoInfo | null>(null);
  const [selectedSha, setSelectedSha] = createSignal<string | null>(null);
  const [refreshKey, setRefreshKey] = createSignal(0);
  const [view, setView] = createSignal<ViewId>('empty');
  const [diffMode, setDiffMode] = createSignal<DiffMode>('inline');
  const [filter, setFilter] = createSignal('');

  const bump = () => setRefreshKey(k => k + 1);

  const reloadInfo = async (path: string) => {
    const info = await invoke<RepoInfo>('cmd_open_repo', { path });
    setRepoInfo(info);
  };

  const openRepo = async (path?: string) => {
    try {
      const selected = path ?? await open({ directory: true, multiple: false, title: 'Open Git Repository' });
      if (!selected || typeof selected !== 'string') return;
      setView('loading');
      const info = await invoke<RepoInfo>('cmd_open_repo', { path: selected });
      setRepoPath(selected);
      setRepoInfo(info);
      setSelectedSha(null);
      setView('main');
    } catch (e) {
      showToast(String(e), 'error');
      setView('empty');
    }
  };

  const handleFetch = async () => {
    const path = repoPath(); if (!path) return;
    try {
      await invoke('cmd_fetch', { repo_path: path, remote: null });
      showToast('Fetch complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  const handlePull = async () => {
    const path = repoPath(); if (!path) return;
    try {
      await invoke('cmd_pull', { repo_path: path, remote: null, rebase: false });
      showToast('Pull complete', 'success');
      bump(); await reloadInfo(path);
    } catch (e) { showToast(String(e), 'error'); }
  };

  const handlePush = async () => {
    const path = repoPath(); if (!path) return;
    try {
      await invoke('cmd_push', { repo_path: path, remote: null, branch: null, force: false });
      showToast('Push complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  return (
    <div class="app">
      <Titlebar/>

      <ActionToolbar
        repoInfo={repoInfo()}
        onFetch={handleFetch}
        onPull={handlePull}
        onPush={handlePush}
        onOpenRepo={() => setView('repo')}
        onConflict={() => {/* future */}}
        onShowPR={() => {/* future */}}
      />

      {/* Main workspace */}
      <Show when={view() === 'empty'}>
        <EmptyState onOpenRepo={() => setView('repo')}/>
      </Show>
      <Show when={view() === 'loading'}>
        <LoadingState/>
      </Show>
      <Show when={view() === 'main'}>
        <div class="workspace">
          <Sidebar
            repoPath={repoPath()}
            repoInfo={repoInfo()}
            onOpenRepo={() => setView('repo')}
            onOpenSettings={() => setView('ai')}
          />
          <div class="center">
            <div class="graph-wrap">
              <GraphToolbar
                filter={filter()}
                onFilter={setFilter}
                commitCount={0}
              />
              <Graph
                repoPath={repoPath()}
                onCommitSelect={sha => setSelectedSha(sha)}
                refreshKey={refreshKey()}
              />
            </div>
            <div class="splitter"/>
            <Diff
              repoPath={repoPath() ?? ''}
              selectedCommit={selectedSha()}
              mode={diffMode()}
              onMode={setDiffMode}
            />
          </div>
          <Staging
            repoPath={repoPath() ?? ''}
            onCommit={bump}
          />
        </div>
      </Show>

      <StatusBar repoInfo={repoInfo()}/>

      {/* Modals — uncomment after Task 9 */}
      {/* <Show when={view() === 'repo'}><RepoPicker onClose={() => setView('main')} onOpen={openRepo}/></Show> */}
      {/* <Show when={view() === 'ai'}><AISettings onClose={() => setView('main')}/></Show> */}
      {/* <Show when={view() === 'details'}><CommitDetails sha={selectedSha()} repoPath={repoPath()!} onClose={() => setView('main')}/></Show> */}

      <ToastContainer/>
    </div>
  );
}

// Inline empty + loading states (small, no separate file)
function EmptyState(props: { onOpenRepo: () => void }) {
  return (
    <div class="workspace" style={{ "grid-template-columns": "1fr" }}>
      <div class="empty-state">
        <div class="glyph">
          <svg width="24" height="24" viewBox="0 0 32 32" fill="none">
            <path d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z" fill="var(--accent)"/>
            <circle cx="16" cy="11" r="2.4" fill="oklch(0.18 0.04 30)"/>
          </svg>
        </div>
        <h3>No repository open</h3>
        <p>Drop a folder onto this window, paste a clone URL, or pick from your recents.</p>
        <div style={{ display: "flex", gap: "8px", "margin-top": "6px" }}>
          <button class="btn primary" onClick={props.onOpenRepo}>Open repository</button>
        </div>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div class="workspace">
      <aside class="sidebar">
        <div style={{ padding: "12px", display: "flex", "flex-direction": "column", gap: "8px" }}>
          {[1,2,3,4,5].map(() => <div class="sk" style={{ height: "14px", width: "70%" }}/>)}
        </div>
      </aside>
      <div class="center" style={{ position: "relative" }}>
        <div class="loading-bar"/>
        <div style={{ padding: "18px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
          Walking commits · building DAG…
        </div>
      </div>
      <aside class="right"/>
    </div>
  );
}
```

- [ ] **Step 4: TypeScript check**

```powershell
npx tsc --noEmit
```

Expected: errors about missing `ActionToolbar`, `GraphToolbar`, modals (they don't exist yet). That's fine — comment out imports that don't exist yet. The goal is no errors in _existing_ files.

If `ActionToolbar` doesn't exist yet (Task 4), create a stub:
```tsx
// src/components/ActionToolbar.tsx — stub until Task 4
export function ActionToolbar(props: any) { return <div class="actionbar"/>; }
```

Similarly stub `GraphToolbar.tsx`:
```tsx
// src/components/GraphToolbar.tsx — stub until Task 6
export function GraphToolbar(props: any) { return <div class="graph-toolbar"/>; }
```

After stubbing, `npx tsc --noEmit` should report 0 errors.

- [ ] **Step 5: Commit**

```powershell
rtk git add src/components/Titlebar.tsx src/components/StatusBar.tsx src/App.tsx src/App.css
rtk git commit -m "feat: App shell — 4-row grid, Titlebar, StatusBar, empty/loading states"
```

---

## Task 4: ActionToolbar

**Files:**
- Create: `src/components/ActionToolbar.tsx`

Read `design_gitsu/app.jsx` → `ActionToolbar` function before writing. It has three zones:
- **left-zone**: branch selector (from `repoInfo.branch`, ahead/behind counts)
- **center-zone**: icon buttons (undo/redo / fetch/pull/push / branch/merge/rebase/cherry-pick / stash/pop-stash/tag / conflict/PR)
- **right-zone**: global search input

- [ ] **Step 1: Create `src/components/ActionToolbar.tsx`**

```tsx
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
          {/* ahead/behind will be implemented when tracking info is available */}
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
        <button class="action-btn" title="Rebase" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="8" r="1.5"/>
            <path d="M4 4.5v7M5.5 8H10.5"/>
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
```

- [ ] **Step 2: Update the stub** — if you created a stub in Task 3, delete it and replace with this file.

- [ ] **Step 3: TypeScript check**

```powershell
npx tsc --noEmit
```

Expected: 0 errors.

- [ ] **Step 4: Commit**

```powershell
rtk git add src/components/ActionToolbar.tsx
rtk git commit -m "feat: ActionToolbar — branch selector, action buttons, search"
```

---

## Task 5: Sidebar Redesign

**Files:**
- Rewrite: `src/components/Sidebar.tsx`

Read `design_gitsu/sidebar.jsx` carefully before writing. Key structure:
- Brand block (logo + "gitsu." + version)
- Search input
- Scrollable sections: Local branches, Remotes, Tags, Stashes, PRs — each collapsible
- Bottom actions: Open Repo button + Settings icon button

Data comes from `cmd_list_branches`, `cmd_list_tags`, `cmd_list_stashes` IPC calls (already in backend).

- [ ] **Step 1: Rewrite `src/components/Sidebar.tsx`**

```tsx
import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, GitsuMark, Avatar } from '../icons';
import type { BranchInfo, TagInfo, StashInfo, RepoInfo } from '../types';

const BRANCH_VARS = ['--br-0','--br-1','--br-2','--br-3','--br-4','--br-5'];

function colorFor(col: number): string {
  return `var(${BRANCH_VARS[col % 6]})`;
}

interface SectionProps {
  label: string;
  count?: number;
  collapsed: boolean;
  onToggle: () => void;
  children: JSX.Element;
}

function Section(props: SectionProps): JSX.Element {
  return (
    <div class={`sb-section${props.collapsed ? ' collapsed' : ''}`}>
      <div class="head" onClick={props.onToggle}>
        <span class="chev">{Icon.chev(10, 'down')}</span>
        <span>{props.label}</span>
        <Show when={props.count != null}>
          <span class="count">{props.count}</span>
        </Show>
      </div>
      <div class="body">{props.children}</div>
    </div>
  );
}

interface SidebarProps {
  repoPath: string | null;
  repoInfo: RepoInfo | null;
  onOpenRepo: () => void;
  onOpenSettings: () => void;
}

export function Sidebar(props: SidebarProps): JSX.Element {
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [localBranches, setLocalBranches] = createSignal<BranchInfo[]>([]);
  const [remoteBranches, setRemoteBranches] = createSignal<BranchInfo[]>([]);
  const [tags, setTags] = createSignal<TagInfo[]>([]);
  const [stashes, setStashes] = createSignal<StashInfo[]>([]);

  const toggle = (k: string) => setCollapsed(c => ({ ...c, [k]: !c[k] }));

  createEffect(() => {
    const path = props.repoPath;
    if (!path) return;
    invoke<BranchInfo[]>('cmd_list_branches', { repo_path: path })
      .then(branches => {
        setLocalBranches(branches.filter(b => !b.is_remote));
        setRemoteBranches(branches.filter(b => b.is_remote));
      })
      .catch(() => {});
    invoke<TagInfo[]>('cmd_list_tags', { repo_path: path })
      .then(setTags)
      .catch(() => {});
    invoke<StashInfo[]>('cmd_list_stashes', { repo_path: path })
      .then(setStashes)
      .catch(() => {});
  });

  const currentBranch = () => props.repoInfo?.branch ?? null;

  return (
    <aside class="sidebar">
      <div class="brand">
        <GitsuMark size={22}/>
        <div class="name">gitsu<span class="dot">.</span></div>
        <div class="ver">0.5.0</div>
      </div>

      <div class="sb-search">
        {Icon.search(11)}
        <input placeholder="Find anything…"/>
        <span class="kbd">⌘K</span>
      </div>

      <div class="sb-scroll">
        <Section
          label="Local"
          count={localBranches().length}
          collapsed={!!collapsed().local}
          onToggle={() => toggle('local')}
        >
          <For each={localBranches()}>{(b) => {
            const isHead = b.name === currentBranch();
            const colIdx = Math.abs(b.name.split('').reduce((h, c) => (h << 5) - h + c.charCodeAt(0), 0)) % 6;
            return (
              <div class={`sb-item${isHead ? ' head-branch' : ''}`}>
                <span class="ico" style={{ color: colorFor(colIdx) }}>
                  <svg width="8" height="8" viewBox="0 0 8 8">
                    <circle cx="4" cy="4" r="3.2" fill="currentColor"/>
                  </svg>
                </span>
                <span class="name">{b.name}</span>
                {isHead && <span class="head-tag">HEAD</span>}
              </div>
            );
          }}</For>
        </Section>

        <Section
          label="Remotes"
          count={remoteBranches().length}
          collapsed={!!collapsed().remote}
          onToggle={() => toggle('remote')}
        >
          <For each={remoteBranches()}>{(b) => (
            <div class="sb-item">
              <span class="ico">{Icon.remote(10)}</span>
              <span class="name">{b.name}</span>
            </div>
          )}</For>
        </Section>

        <Section
          label="Tags"
          count={tags().length}
          collapsed={!!collapsed().tags}
          onToggle={() => toggle('tags')}
        >
          <For each={tags()}>{(t) => (
            <div class="sb-item">
              <span class="ico">{Icon.tag(10)}</span>
              <span class="name">{t.name}</span>
            </div>
          )}</For>
        </Section>

        <Section
          label="Stashes"
          count={stashes().length}
          collapsed={!!collapsed().stash}
          onToggle={() => toggle('stash')}
        >
          <For each={stashes()}>{(s) => (
            <div class="sb-item">
              <span class="ico">{Icon.stash(10)}</span>
              <span class="name">{s.message}</span>
            </div>
          )}</For>
        </Section>
      </div>

      <div class="sb-actions">
        <button class="btn" onClick={props.onOpenRepo}>
          {Icon.folder(13)}
          <span>Open Repo</span>
        </button>
        <button class="btn icon" title="Settings" onClick={props.onOpenSettings}>
          {Icon.settings(14)}
        </button>
      </div>
    </aside>
  );
}
```

**Note on BranchInfo/TagInfo/StashInfo types:** Check `src/types.ts`. The existing `BranchInfo` has fields `name`, `is_remote`, `is_head`. `TagInfo` has `name`. `StashInfo` has `index`, `message`. Adjust property accesses if the actual field names differ.

- [ ] **Step 2: TypeScript check**

```powershell
npx tsc --noEmit
```

If there are type errors about `BranchInfo.is_remote` or similar, read `src/types.ts` and adjust. The types were defined in Pilier 1 — they exist.

- [ ] **Step 3: Commit**

```powershell
rtk git add src/components/Sidebar.tsx
rtk git commit -m "feat: Sidebar redesign — sections, collapsible, brand, live data"
```

---

## Task 6: Graph Wrapper + GraphToolbar

**Files:**
- Create: `src/components/GraphToolbar.tsx`
- Modify: `src/components/Graph.tsx`

The canvas is kept. What changes in Graph.tsx:
1. Canvas colors updated from hardcoded hex to CSS vars (read at paint time via `getComputedStyle`)
2. The component returns a `graph-table` div (not `flex-1`) — the `graph-wrap` wrapping is done in App.tsx
3. Commit count exposed to parent via `onLoad` callback

Read `design_gitsu/graph.jsx` → `GraphToolbar` and `CommitGraph` for the target structure.

- [ ] **Step 1: Create `src/components/GraphToolbar.tsx`**

```tsx
import type { JSX } from 'solid-js';
import { Icon } from '../icons';

interface GraphToolbarProps {
  filter: string;
  onFilter: (v: string) => void;
  commitCount: number;
}

export function GraphToolbar(props: GraphToolbarProps): JSX.Element {
  return (
    <div class="graph-toolbar">
      <div class="filter">
        {Icon.search(11)}
        <input
          placeholder="Filter commits, branches, authors…"
          value={props.filter}
          onInput={e => props.onFilter(e.currentTarget.value)}
        />
      </div>
      <div class="seg" role="tablist">
        <button class="on">All</button>
        <button>Local</button>
        <button>Current</button>
      </div>
      <div class="spacer"/>
      <div class="info">
        <span>{props.commitCount > 0 ? `${props.commitCount} commits` : ''}</span>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Update canvas LANE_COLORS in `src/components/Graph.tsx`**

Find the `LANE_COLORS` constant near the top of the file and replace the hardcoded hex array with a function that reads CSS vars at render time:

```tsx
// Replace:
const LANE_COLORS = [
  '#4ade80', '#60a5fa', '#f87171', '#c084fc', '#fb923c', '#34d399', '#f472b6', '#facc15',
];

// With:
function getLaneColors(): string[] {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  return ['--br-0','--br-1','--br-2','--br-3','--br-4','--br-5'].map(v =>
    cs.getPropertyValue(v).trim() || '#888'
  );
}
```

Then update every reference inside the `render` function that uses `LANE_COLORS[...]` to instead call `getLaneColors()[...]`. But avoid calling it per-frame — call once per render cycle:

At the top of the `render()` function, add:
```tsx
const LANE_COLORS = getLaneColors();
```

Also update the background fill to use the design token:
```tsx
// Change:
ctx.fillStyle = '#0f172a';
// To:
ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg-0').trim() || '#0f172a';
```

- [ ] **Step 3: Update Graph.tsx wrapper div to use graph-table class**

Find the return JSX in Graph.tsx (around line 260):

```tsx
// Change:
<div ref={containerRef} class="flex-1 bg-slate-900 relative overflow-hidden select-none" onClick={handleClick}>
  <canvas ref={canvasRef} class="w-full h-full" />
  <div class="absolute top-2 right-3 text-slate-500 text-xs pointer-events-none">
    {commits().length} commits{selectedSha() && ` · ${selectedSha()!.slice(0, 7)}`}
  </div>
</div>

// To:
<div ref={containerRef} class="graph-table" onClick={handleClick}>
  <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }}/>
</div>
```

- [ ] **Step 4: Add `onLoad` prop to GraphProps to expose commit count**

```tsx
interface GraphProps {
  repoPath: string | null;
  onCommitSelect: (sha: string) => void;
  refreshKey?: number;
  onLoad?: (count: number) => void;  // add this
}
```

Call it after loading:
```tsx
// In loadGraph(), after setLayout(layout):
props.onLoad?.(commits.length);
```

Update App.tsx to wire it:
```tsx
// In App.tsx, add signal:
const [commitCount, setCommitCount] = createSignal(0);

// In Graph component:
<Graph
  repoPath={repoPath()}
  onCommitSelect={sha => setSelectedSha(sha)}
  refreshKey={refreshKey()}
  onLoad={setCommitCount}
/>

// In GraphToolbar:
<GraphToolbar
  filter={filter()}
  onFilter={setFilter}
  commitCount={commitCount()}
/>
```

- [ ] **Step 5: TypeScript check**

```powershell
npx tsc --noEmit
```

Expected: 0 errors.

- [ ] **Step 6: Commit**

```powershell
rtk git add src/components/Graph.tsx src/components/GraphToolbar.tsx src/App.tsx
rtk git commit -m "feat: Graph — CSS var colors, graph-table class, GraphToolbar"
```

---

## Task 7: Diff Viewer Redesign

**Files:**
- Rewrite: `src/components/Diff.tsx`

Read `design_gitsu/diff.jsx` carefully before writing. The current CodeMirror viewer is replaced with a structured HTML diff renderer. Key new features:
- **File tabs** at the top (stat badge, filename, +N -N)
- **Inline/split mode** toolbar button
- **Hunk headers** (`@@ ... @@`) rendered as styled `.diff-hunk-head` rows
- The raw diff is parsed into per-file sections, then per-hunk

**Diff string format** from our backend `cmd_get_diff`:
```
diff --git a/src/foo.ts b/src/foo.ts
index abc..def 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -10,5 +10,7 @@ function foo() {
 ctx line
-removed line
+added line
```

- [ ] **Step 1: Write the diff parser utility (top of Diff.tsx)**

```tsx
interface DiffLine {
  aNum: number | null;
  bNum: number | null;
  type: '+' | '-' | ' ';
  code: string;
}

interface DiffHunk {
  header: string;
  ctx: string;
  lines: DiffLine[];
}

interface DiffFile {
  path: string;
  name: string;
  stat: 'A' | 'M' | 'D' | 'R';
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

function parseDiff(raw: string): DiffFile[] {
  if (!raw.trim()) return [];
  const fileChunks = raw.split(/(?=^diff --git )/m).filter(s => s.startsWith('diff --git'));
  return fileChunks.map(chunk => {
    const lines = chunk.split('\n');
    // File path from "diff --git a/... b/..."
    const pathMatch = lines[0].match(/diff --git a\/.+ b\/(.+)/);
    const fullPath = pathMatch?.[1] ?? 'unknown';
    const parts = fullPath.split('/');
    const name = parts.pop() ?? fullPath;
    const path = parts.length ? parts.join('/') + '/' : '';

    let stat: 'A' | 'M' | 'D' | 'R' = 'M';
    if (chunk.includes('\nnew file mode')) stat = 'A';
    else if (chunk.includes('\ndeleted file mode')) stat = 'D';
    else if (chunk.includes('\nrename to ')) stat = 'R';

    // Split into hunk blocks at @@ lines
    const hunkChunks = chunk.split(/(?=^@@)/m).filter(s => s.startsWith('@@'));
    let additions = 0, deletions = 0;
    const hunks: DiffHunk[] = hunkChunks.map(hc => {
      const hlines = hc.split('\n');
      const hdrLine = hlines[0];
      const hunkMatch = hdrLine.match(/^(@@ .+? @@)(.*)/);
      const header = hunkMatch?.[1] ?? hdrLine;
      const ctx = hunkMatch?.[2]?.trim() ?? '';
      let aLine = 1, bLine = 1;
      const hdrRange = header.match(/-(\d+).*\+(\d+)/);
      if (hdrRange) { aLine = parseInt(hdrRange[1]); bLine = parseInt(hdrRange[2]); }

      const diffLines: DiffLine[] = [];
      for (const l of hlines.slice(1)) {
        if (!l.length) continue;
        const sym = l[0];
        const code = l.slice(1);
        if (sym === '+') {
          diffLines.push({ aNum: null, bNum: bLine++, type: '+', code });
          additions++;
        } else if (sym === '-') {
          diffLines.push({ aNum: aLine++, bNum: null, type: '-', code });
          deletions++;
        } else {
          diffLines.push({ aNum: aLine++, bNum: bLine++, type: ' ', code });
        }
      }
      return { header, ctx, lines: diffLines };
    });

    return { path, name, stat, additions, deletions, hunks };
  });
}
```

- [ ] **Step 2: Write the DiffLine renderer**

```tsx
function DiffLineRow(props: { line: DiffLine; mode: 'inline' | 'split'; side?: 'left' | 'right' }): JSX.Element {
  const t = props.line.type;
  const cls = t === '+' ? 'add' : t === '-' ? 'rem' : 'ctx';
  const sym = t === '+' ? '+' : t === '-' ? '−' : '';
  if (props.mode === 'inline') {
    return (
      <div class={`row ${cls}`}>
        <div class="ln">{props.line.aNum ?? ''}</div>
        <div class="ln">{props.line.bNum ?? ''}</div>
        <div class="sym">{sym}</div>
        <div class="code">{props.line.code}</div>
      </div>
    );
  }
  // split mode — render only the relevant side
  if (props.side === 'left' && t === '+') return <></>;
  if (props.side === 'right' && t === '-') return <></>;
  return (
    <div class={`row ${cls}`}>
      <div class="ln">{props.side === 'left' ? (props.line.aNum ?? '') : (props.line.bNum ?? '')}</div>
      <div class="sym">{sym}</div>
      <div class="code">{props.line.code}</div>
    </div>
  );
}
```

- [ ] **Step 3: Write the full Diff component**

```tsx
import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show, For, Index } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon } from '../icons';
import type { DiffMode } from '../App';

interface DiffProps {
  repoPath: string;
  selectedCommit: string | null;
  mode: DiffMode;
  onMode: (m: DiffMode) => void;
}

export function Diff(props: DiffProps): JSX.Element {
  const [files, setFiles] = createSignal<DiffFile[]>([]);
  const [activeIdx, setActiveIdx] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(async () => {
    const commit = props.selectedCommit;
    const repoPath = props.repoPath;
    if (!commit || !repoPath) { setFiles([]); return; }
    setLoading(true); setError(null);
    try {
      let raw = '';
      try {
        raw = await invoke<string>('cmd_get_diff', { repo_path: repoPath, from_sha: `${commit}^`, to_sha: commit });
      } catch {
        raw = await invoke<string>('cmd_get_diff', { repo_path: repoPath, from_sha: '', to_sha: commit });
      }
      const parsed = parseDiff(raw);
      setFiles(parsed);
      setActiveIdx(0);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  });

  const active = () => files()[activeIdx()];

  const statStyle = (stat: string) => ({
    background: stat === 'A' ? 'oklch(0.32 0.06 150 / 0.5)' : stat === 'D' ? 'oklch(0.32 0.06 25 / 0.5)' : 'oklch(0.32 0.06 80 / 0.5)',
    color: stat === 'A' ? 'var(--add)' : stat === 'D' ? 'var(--rem)' : 'var(--mod)',
    width: '13px', height: '13px', 'border-radius': '3px',
    display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center',
    'font-size': '9px', 'font-weight': '700', 'margin-right': '6px',
  });

  return (
    <div class="diff-wrap">
      {/* File tabs */}
      <div class="diff-tabs">
        <For each={files().slice(0, 5)}>{(f, i) => (
          <div
            class={`diff-tab${activeIdx() === i() ? ' active' : ''}`}
            onClick={() => setActiveIdx(i())}
          >
            <span style={statStyle(f.stat)}>{f.stat}</span>
            <span>{f.name}</span>
            <span class="stat-add">+{f.additions}</span>
            <span class="stat-rem">−{f.deletions}</span>
          </div>
        )}</For>
        <div class="diff-toolbar">
          <div class="seg" style={{ display: "inline-flex", background: "var(--bg-2)", border: "1px solid var(--line)", "border-radius": "6px", padding: "2px" }}>
            <button
              onClick={() => props.onMode('inline')}
              style={{ background: props.mode === 'inline' ? 'var(--bg-3)' : 'transparent', color: props.mode === 'inline' ? 'var(--fg-0)' : 'var(--fg-1)', border: 0, padding: '3px 9px', 'font-size': '11.5px', 'border-radius': '4px' }}
            >Inline</button>
            <button
              onClick={() => props.onMode('split')}
              style={{ background: props.mode === 'split' ? 'var(--bg-3)' : 'transparent', color: props.mode === 'split' ? 'var(--fg-0)' : 'var(--fg-1)', border: 0, padding: '3px 9px', 'font-size': '11.5px', 'border-radius': '4px' }}
            >Split</button>
          </div>
          <button class="icon-btn-sm" title="More">{Icon.more(13)}</button>
        </div>
      </div>

      {/* Diff body */}
      <div class="diff-body">
        <Show when={!props.selectedCommit}>
          <div style={{ padding: "24px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "12px", "text-align": "center" }}>
            Select a commit to view diff
          </div>
        </Show>
        <Show when={loading()}>
          <div style={{ padding: "12px 14px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
            Loading…
          </div>
        </Show>
        <Show when={error()}>
          <div style={{ padding: "12px 14px", color: "var(--rem)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
            {error()}
          </div>
        </Show>
        <Show when={active()}>
          {(f) => (
            <For each={f().hunks}>{(hunk) => (
              <>
                <div class="diff-hunk-head">
                  <span style={{ color: "var(--accent)" }}>{hunk.header}</span>
                  <span class="ctx">{hunk.ctx}</span>
                </div>
                <Show when={props.mode === 'inline'}>
                  <div class="diff-inline">
                    <For each={hunk.lines}>{(ln) => (
                      <DiffLineRow line={ln} mode="inline"/>
                    )}</For>
                  </div>
                </Show>
                <Show when={props.mode === 'split'}>
                  <div class="diff-split">
                    <div class="pane">
                      <div class="diff-inline" style={{ "grid-template-columns": "44px 22px 1fr" }}>
                        <For each={hunk.lines}>{(ln) => <DiffLineRow line={ln} mode="split" side="left"/>}</For>
                      </div>
                    </div>
                    <div class="pane">
                      <div class="diff-inline" style={{ "grid-template-columns": "44px 22px 1fr" }}>
                        <For each={hunk.lines}>{(ln) => <DiffLineRow line={ln} mode="split" side="right"/>}</For>
                      </div>
                    </div>
                  </div>
                </Show>
              </>
            )}</For>
          )}
        </Show>
      </div>
    </div>
  );
}
```

Note: `DiffLine`, `DiffHunk`, `DiffFile` interfaces and `parseDiff`, `DiffLineRow` from Steps 1-2 must be in the same file, above the `Diff` component.

- [ ] **Step 4: Remove old CodeMirror imports**

The new Diff.tsx does not use CodeMirror. Remove all `@codemirror/*` imports from the file.

- [ ] **Step 5: TypeScript check**

```powershell
npx tsc --noEmit
```

Expected: 0 errors.

- [ ] **Step 6: Commit**

```powershell
rtk git add src/components/Diff.tsx
rtk git commit -m "feat: Diff redesign — file tabs, hunk renderer, inline/split"
```

---

## Task 8: Staging Panel Redesign

**Files:**
- Rewrite: `src/components/Staging.tsx`

Read `design_gitsu/staging.jsx` carefully before writing. Key layout:
- `.right` flex column
- **Staged** section: header with count + "Unstage all" button; file list (max-height 180px, scrollable)
- **Changes** section: header with count + "Stage all" + "Discard…" buttons; file list (flex-1, scrollable)
- **Commit box**: author row, textarea, meta bar (template · char count · staged count), AI bar (mocked Suggest button + model select), commit button

The AI suggest button is mocked — it does nothing.

- [ ] **Step 1: Rewrite `src/components/Staging.tsx`**

```tsx
import type { JSX } from 'solid-js';
import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, Avatar } from '../icons';
import { showToast } from './Toast';
import type { StatusInfo, FileChange, FileStatusKind } from '../types';

function statLabel(s: FileStatusKind): string {
  if (s === 'Added') return 'A';
  if (s === 'Deleted') return 'D';
  if (typeof s === 'object' && 'Renamed' in s) return 'R';
  return 'M';
}

function FileRow(props: {
  f: FileChange;
  staged: boolean;
  onToggle: () => void;
  selected: boolean;
  onSelect: () => void;
}): JSX.Element {
  const stat = () => statLabel(props.f.status);
  const parts = props.f.path.split('/');
  const fname = parts.pop() ?? props.f.path;
  const dir = parts.length ? parts.join('/') + '/' : '';
  return (
    <div class={`file-row${props.selected ? ' selected' : ''}`} onClick={props.onSelect}>
      <div
        class={`check${props.staged ? ' on' : ''}`}
        onClick={(e) => { e.stopPropagation(); props.onToggle(); }}
      >
        {props.staged && Icon.check(9)}
      </div>
      <div class={`stat ${stat()}`}>{stat()}</div>
      <div class="name">
        <span class="dir">{dir}</span>
        <span>{fname}</span>
      </div>
      <div class="lines">
        {props.f.additions > 0 && <span class="add">+{props.f.additions}</span>}
        {props.f.deletions > 0 && <span class="rem">−{props.f.deletions}</span>}
      </div>
    </div>
  );
}

export function Staging(props: { repoPath: string; onCommit?: () => void }): JSX.Element {
  const [status, setStatus] = createSignal<StatusInfo | null>(null);
  const [sel, setSel] = createSignal<string | null>(null);
  const [msg, setMsg] = createSignal('');
  const [amend, setAmend] = createSignal(false);
  const [committing, setCommitting] = createSignal(false);

  const refresh = async () => {
    if (!props.repoPath) return;
    try {
      const s = await invoke<StatusInfo>('cmd_get_status', { repo_path: props.repoPath });
      setStatus(s);
    } catch (e: any) { showToast(String(e), 'error'); }
  };

  createEffect(() => { if (props.repoPath) refresh(); });

  const stageFile = async (path: string) => {
    try { await invoke('cmd_stage_file', { repo_path: props.repoPath, path }); await refresh(); }
    catch (e: any) { showToast(String(e), 'error'); }
  };

  const unstageFile = async (path: string) => {
    try { await invoke('cmd_unstage_file', { repo_path: props.repoPath, path }); await refresh(); }
    catch (e: any) { showToast(String(e), 'error'); }
  };

  const stageAll = async () => {
    const st = status();
    if (!st) return;
    for (const f of st.unstaged) await stageFile(f.path);
  };

  const unstageAll = async () => {
    const st = status();
    if (!st) return;
    for (const f of st.staged) await unstageFile(f.path);
  };

  const commit = async () => {
    if (!msg().trim()) return;
    setCommitting(true);
    try {
      await invoke('cmd_create_commit', { repo_path: props.repoPath, message: msg(), amend: amend(), sign: false });
      showToast('Commit created', 'success');
      setMsg('');
      await refresh();
      props.onCommit?.();
    } catch (e: any) { showToast(String(e), 'error'); }
    finally { setCommitting(false); }
  };

  const staged = () => status()?.staged ?? [];
  const unstaged = () => status()?.unstaged ?? [];
  const branch = () => '…'; // will be wired from repoInfo later

  return (
    <div class="right">
      {/* Staged */}
      <div class="stage-head">
        <span>Staged</span>
        <span class="count">{staged().length}</span>
        <div class="actions">
          <button onClick={unstageAll} disabled={staged().length === 0}>Unstage all</button>
        </div>
      </div>
      <div class="file-list" style={{ "max-height": "180px", "overflow-y": "auto" }}>
        <Show when={staged().length === 0}>
          <div style={{ padding: "12px 14px", "font-size": "11.5px", color: "var(--fg-3)", "font-style": "italic" }}>
            Nothing staged. Pick from changes below.
          </div>
        </Show>
        <For each={staged()}>{(f) => (
          <FileRow
            f={f} staged
            onToggle={() => unstageFile(f.path)}
            selected={sel() === f.path}
            onSelect={() => setSel(f.path)}
          />
        )}</For>
      </div>

      {/* Unstaged / Changes */}
      <div class="stage-head" style={{ "border-top": "1px solid var(--line)", "margin-top": "4px" }}>
        <span>Changes</span>
        <span class="count">{unstaged().length}</span>
        <div class="actions">
          <button onClick={stageAll} disabled={unstaged().length === 0}>Stage all</button>
          <button>Discard…</button>
        </div>
      </div>
      <div class="file-list" style={{ flex: "1", "overflow-y": "auto", "min-height": "0" }}>
        <For each={unstaged()}>{(f) => (
          <FileRow
            f={f} staged={false}
            onToggle={() => stageFile(f.path)}
            selected={sel() === f.path}
            onSelect={() => setSel(f.path)}
          />
        )}</For>
        <Show when={unstaged().length === 0 && staged().length === 0}>
          <div style={{ padding: "24px", "text-align": "center", color: "var(--fg-2)", "font-size": "12px" }}>
            All clean. Working tree matches HEAD.
          </div>
        </Show>
      </div>

      {/* Commit composer */}
      <div class="commit-box">
        <div class="author-row">
          <Avatar name="You" col={1} size={18}/>
          <span>You</span>
        </div>

        <textarea
          placeholder="feat(scope): a short, imperative summary…"
          value={msg()}
          onInput={e => setMsg(e.currentTarget.value)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit(); }}
          rows={3}
        />

        <div class="meta">
          <span class="pill">conventional</span>
          <span>·</span>
          <span>{msg().split('\n')[0].length}/72 subject</span>
          <span style={{ "margin-left": "auto" }}>{staged().length} staged</span>
        </div>

        <div class="ai-bar">
          <button class="btn sm" style={{ flex: "1", "justify-content": "center", gap: "6px" }} disabled>
            {Icon.spark(11)}
            <span>Suggest with AI</span>
          </button>
          <select>
            <option value="sonnet">Claude Sonnet</option>
            <option value="haiku">Claude Haiku</option>
            <option value="gpt4">GPT-4o</option>
          </select>
        </div>

        <div class="commit-actions">
          <div class="split">
            <button
              class="btn primary"
              onClick={commit}
              disabled={!msg().trim() || staged().length === 0 || committing()}
            >
              {committing() ? Icon.spinner(11) : null}
              <span>Commit</span>
            </button>
            <button class="btn primary chev">{Icon.chev(10)}</button>
          </div>
          <button class="btn" style={{ "padding-inline": "12px" }}>{Icon.push(13)}</button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: TypeScript check**

```powershell
npx tsc --noEmit
```

Expected: 0 errors. If `FileChange.path` doesn't exist (it might be `FileChange.path` concatenated from dir+name), check `src/types.ts` and adjust.

- [ ] **Step 3: Commit**

```powershell
rtk git add src/components/Staging.tsx
rtk git commit -m "feat: Staging redesign — file rows, commit composer, mocked AI bar"
```

---

## Task 9: Modals + Toast Redesign

**Files:**
- Rewrite: `src/components/Toast.tsx`
- Create: `src/components/modals/RepoPicker.tsx`
- Create: `src/components/modals/CommitDetails.tsx`
- Create: `src/components/modals/AISettings.tsx`
- Modify: `src/App.tsx` (uncomment modal imports + Show blocks)

Read `design_gitsu/modals.jsx` and the toast section in `design_gitsu/app.jsx` before writing.

- [ ] **Step 1: Rewrite `src/components/Toast.tsx`**

```tsx
import type { JSX } from 'solid-js';
import { createSignal, For } from 'solid-js';
import { Icon } from '../icons';

export type ToastKind = 'success' | 'error' | 'info' | 'warn';

interface ToastItem { id: string; kind: ToastKind; title: string; meta?: string; }

const [toasts, setToasts] = createSignal<ToastItem[]>([]);

export function showToast(title: string, kind: ToastKind = 'info', meta?: string) {
  const id = Math.random().toString(36).slice(2);
  setToasts(ts => [...ts, { id, kind, title, meta }]);
  setTimeout(() => setToasts(ts => ts.filter(t => t.id !== id)), 4500);
}

export function ToastContainer(): JSX.Element {
  return (
    <div class="toasts">
      <For each={toasts()}>{(t) => (
        <div class={`toast ${t.kind}`}>
          <span class="ico">
            {t.kind === 'success' ? Icon.check(11) : t.kind === 'warn' ? '!' : 'i'}
          </span>
          <div style={{ display: "flex", "flex-direction": "column", "line-height": "1.35" }}>
            <span>{t.title}</span>
            {t.meta && <span class="meta">{t.meta}</span>}
          </div>
        </div>
      )}</For>
    </div>
  );
}
```

- [ ] **Step 2: Create `src/components/modals/RepoPicker.tsx`**

Read `design_gitsu/modals.jsx` → `RepoPicker` function. Implement tabs: Recent (shows `recentRepos` from localStorage), Browse (opens Tauri file picker), Clone (form, no-op submit), Init (form, no-op submit).

```tsx
import type { JSX } from 'solid-js';
import { createSignal, Show, For } from 'solid-js';
import { open } from '@tauri-apps/plugin-dialog';
import { Icon } from '../../icons';

interface RecentRepo { name: string; path: string; branch: string; when: string; }

const RECENT_KEY = 'gitsu:recent-repos';

function loadRecent(): RecentRepo[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { return []; }
}

export function saveRecent(path: string, branch: string) {
  const name = path.split('/').pop() ?? path;
  const existing = loadRecent().filter(r => r.path !== path);
  const entry: RecentRepo = { name, path, branch, when: 'just now' };
  localStorage.setItem(RECENT_KEY, JSON.stringify([entry, ...existing].slice(0, 10)));
}

export function RepoPicker(props: { onClose: () => void; onOpen: (path: string) => void }): JSX.Element {
  const [tab, setTab] = createSignal<'recent' | 'browse' | 'clone' | 'init'>('recent');
  const [active, setActive] = createSignal<number | null>(null);
  const recent = loadRecent();

  const browse = async () => {
    const selected = await open({ directory: true, multiple: false, title: 'Open Git Repository' });
    if (selected && typeof selected === 'string') {
      props.onOpen(selected);
      props.onClose();
    }
  };

  const openRecent = (r: RecentRepo) => {
    props.onOpen(r.path);
    props.onClose();
  };

  const TABS = [
    ['recent', 'Recent'], ['browse', 'Browse…'], ['clone', 'Clone URL'], ['init', 'Init new'],
  ] as const;

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: "660px", "max-height": "84vh" }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>Open repository</h2>
            <div class="sub">recent · browse · clone</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>
        <div class="body" style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: 0 }}>
          <div style={{ padding: "0 18px", display: "flex", gap: "4px", "border-bottom": "1px solid var(--line)" }}>
            <For each={TABS}>{([id, lbl]) => (
              <button
                onClick={() => setTab(id)}
                style={{
                  background: "transparent", border: 0,
                  padding: "8px 12px", "font-family": "var(--font-ui)", "font-size": "12.5px",
                  color: tab() === id ? "var(--fg-0)" : "var(--fg-2)",
                  "border-bottom": "2px solid " + (tab() === id ? "var(--accent)" : "transparent"),
                  position: "relative", top: "1px",
                }}
              >{lbl}</button>
            )}</For>
          </div>

          <div style={{ padding: "0 14px 14px" }}>
            <Show when={tab() === 'recent'}>
              <Show when={recent.length === 0}>
                <div style={{ padding: "24px", "text-align": "center", color: "var(--fg-3)", "font-size": "12px" }}>
                  No recent repositories.
                </div>
              </Show>
              <div class="repo-list">
                <For each={recent}>{(r, i) => (
                  <div
                    class={`repo-row${active() === i() ? ' active' : ''}`}
                    onClick={() => { setActive(i()); }}
                    onDblClick={() => openRecent(r)}
                  >
                    <div class="icon">{Icon.folder(14)}</div>
                    <div>
                      <div class="name">{r.name}</div>
                      <div class="path">{r.path}</div>
                    </div>
                    <div class="branch">↪ {r.branch}</div>
                    <div class="when">{r.when}</div>
                  </div>
                )}</For>
              </div>
            </Show>
            <Show when={tab() === 'browse'}>
              <div class="empty-state" style={{ padding: "40px" }}>
                <div class="glyph">{Icon.folder(24)}</div>
                <h3>Choose a folder</h3>
                <p>Browse to a directory containing a .git/ folder.</p>
                <button class="btn primary" style={{ "margin-top": "8px" }} onClick={browse}>Open finder…</button>
              </div>
            </Show>
            <Show when={tab() === 'clone'}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: "12px 4px" }}>
                <div class="field">
                  <label>Remote URL</label>
                  <input class="input mono" placeholder="https://github.com/owner/repo.git or git@…"/>
                </div>
                <div class="field">
                  <label>Local path</label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input class="input mono" value="~/code/" style={{ flex: "1" }}/>
                    <button class="btn">Browse…</button>
                  </div>
                </div>
              </div>
            </Show>
            <Show when={tab() === 'init'}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: "12px 4px" }}>
                <div class="field">
                  <label>Folder</label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input class="input mono" placeholder="~/code/my-project" style={{ flex: "1" }}/>
                    <button class="btn">Browse…</button>
                  </div>
                </div>
                <div class="field">
                  <label>Initial branch</label>
                  <input class="input mono" value="main"/>
                </div>
              </div>
            </Show>
          </div>
        </div>
        <div class="foot">
          <button class="btn ghost" onClick={props.onClose}>Cancel</button>
          <div class="spacer"/>
          <button
            class="btn primary"
            disabled={tab() === 'recent' && active() === null}
            onClick={() => {
              if (tab() === 'recent' && active() !== null) openRecent(recent[active()!]);
              else if (tab() === 'browse') browse();
            }}
          >Open</button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Create `src/components/modals/AISettings.tsx`**

Mocked — no real AI calls. Read `design_gitsu/modals.jsx` → `AISettings` for structure.

```tsx
import type { JSX } from 'solid-js';
import { createSignal, For, Show } from 'solid-js';
import { Icon } from '../../icons';

const PROVIDERS = [
  { id: 'anthropic', nm: 'Anthropic',   desc: 'Claude Sonnet · Haiku' },
  { id: 'openai',    nm: 'OpenAI',      desc: 'GPT-4o · GPT-4 Turbo' },
  { id: 'openrouter',nm: 'OpenRouter',  desc: '300+ models · BYO key' },
  { id: 'ollama',    nm: 'Ollama',      desc: 'local · llama3 · mistral' },
] as const;

const MODELS: Record<string, string[]> = {
  anthropic: ['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-4-7'],
  openai:    ['gpt-4o', 'gpt-4o-mini'],
  openrouter:['anthropic/claude-sonnet', 'openai/gpt-4o'],
  ollama:    ['llama3:8b', 'mistral:7b'],
};

const TEMPLATES = [
  { id: 'conventional', nm: 'Conventional', ex: 'feat(diff): virtualize hunks' },
  { id: 'gitmoji',      nm: 'Gitmoji',      ex: 'Virtualize diff hunks' },
  { id: 'freeform',     nm: 'Freeform',     ex: 'Make diffs blazing fast' },
];

export function AISettings(props: { onClose: () => void }): JSX.Element {
  const [provider, setProvider] = createSignal<string>('anthropic');
  const [template, setTemplate] = createSignal<string>('conventional');

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: "720px", "max-height": "86vh" }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>Settings · AI</h2>
            <div class="sub">commit-message generation</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>
        <div class="body" style={{ display: "flex", "flex-direction": "column", gap: "18px" }}>
          <div class="field">
            <label>Provider</label>
            <div class="provider-grid">
              <For each={PROVIDERS}>{(p) => (
                <div
                  class={`provider-card${provider() === p.id ? ' active' : ''}`}
                  onClick={() => setProvider(p.id)}
                >
                  <div class="nm">{p.nm}</div>
                  <div class="desc">{p.desc}</div>
                </div>
              )}</For>
            </div>
          </div>
          <Show when={provider() !== 'ollama'}>
            <div class="field">
              <label>API key</label>
              <div style={{ display: "flex", gap: "6px" }}>
                <input class="input mono" type="password" placeholder="sk-…" style={{ flex: "1" }}/>
                <button class="btn">Reveal</button>
              </div>
              <div class="hint">Stored in OS keychain — never logged.</div>
            </div>
          </Show>
          <div class="field">
            <label>Model</label>
            <select class="select">
              <For each={MODELS[provider()] ?? []}>{m => <option>{m}</option>}</For>
            </select>
          </div>
          <div class="field">
            <label>Commit message template</label>
            <div class="template-grid">
              <For each={TEMPLATES}>{(t) => (
                <div
                  class={`template-card${template() === t.id ? ' active' : ''}`}
                  onClick={() => setTemplate(t.id)}
                >
                  <div class="nm">{t.nm}</div>
                  <div class="ex">{t.ex}</div>
                </div>
              )}</For>
            </div>
          </div>
        </div>
        <div class="foot">
          <div class="spacer"/>
          <button class="btn ghost" onClick={props.onClose}>Cancel</button>
          <button class="btn primary" onClick={props.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Create `src/components/modals/CommitDetails.tsx`**

Read `design_gitsu/modals.jsx` → `CommitDetails`. Loads commit details via `cmd_get_commit_details`.

```tsx
import type { JSX } from 'solid-js';
import { createResource, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, Avatar } from '../../icons';
import type { CommitDetailsInfo } from '../../types';

export function CommitDetails(props: {
  sha: string | null;
  repoPath: string;
  onClose: () => void;
}): JSX.Element {
  const [details] = createResource(
    () => props.sha && props.repoPath ? { sha: props.sha, repoPath: props.repoPath } : null,
    async (p) => invoke<CommitDetailsInfo>('cmd_get_commit_details', { repo_path: p.repoPath, sha: p.sha })
  );

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: "760px", "max-height": "84vh" }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>{details()?.subject ?? 'Loading…'}</h2>
            <div class="sub" style={{ "font-family": "var(--font-mono)", "font-size": "11px" }}>{props.sha}</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>
        <div class="body">
          <Show when={details()} fallback={
            <div style={{ padding: "24px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
              {details.loading ? 'Loading…' : 'No details.'}
            </div>
          }>
            {(d) => (
              <div class="commit-detail">
                <div class="top">
                  <Avatar name={d().author_name} col={1} size={38}/>
                  <div>
                    <div class="who">{d().author_name}
                      <span style={{ color: "var(--fg-3)", "font-weight": "400" }}> · </span>
                      <span style={{ color: "var(--fg-2)", "font-family": "var(--font-mono)", "font-size": "11.5px" }}>{d().author_email}</span>
                    </div>
                    <div class="when">{d().author_date}</div>
                    <Show when={d().body}>
                      <div class="body-md">{d().body}</div>
                    </Show>
                  </div>
                </div>

                <div class="meta-grid">
                  <div class="k">commit</div>
                  <div class="v" style={{ "font-family": "var(--font-mono)", "font-size": "11px" }}>{d().sha}</div>
                  <div class="k">parents</div>
                  <div class="v">{d().parent_shas.join(', ')}</div>
                </div>

                <Show when={d().changed_files.length > 0}>
                  <div>
                    <div style={{ "font-size": "10px", "font-weight": "600", "letter-spacing": ".08em", "text-transform": "uppercase", color: "var(--fg-3)", "margin-bottom": "8px" }}>
                      {d().changed_files.length} files changed
                    </div>
                    <div class="files-changed">
                      <For each={d().changed_files}>{(f) => (
                        <div class="row">
                          <div class="stat M" style={{ width: "14px", height: "14px", "font-size": "9.5px", "font-weight": "700", "border-radius": "3px", display: "inline-flex", "align-items": "center", "justify-content": "center", background: "oklch(0.32 0.06 80 / 0.5)", color: "var(--mod)" }}>M</div>
                          <div>{f.path}</div>
                          <div style={{ display: "inline-flex", gap: "4px", "font-size": "11px" }}>
                            {f.additions > 0 && <span style={{ color: "var(--add)" }}>+{f.additions}</span>}
                            {f.deletions > 0 && <span style={{ color: "var(--rem)" }}>−{f.deletions}</span>}
                          </div>
                          <div/>
                        </div>
                      )}</For>
                    </div>
                  </div>
                </Show>
              </div>
            )}
          </Show>
        </div>
        <div class="foot">
          <button class="btn ghost">Copy SHA</button>
          <div class="spacer"/>
          <button class="btn primary" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 5: Uncomment modal imports in `src/App.tsx`**

Remove the comment markers around modal imports and Show blocks:
```tsx
import { RepoPicker } from './components/modals/RepoPicker';
import { CommitDetails } from './components/modals/CommitDetails';
import { AISettings } from './components/modals/AISettings';
```

And in the JSX:
```tsx
<Show when={view() === 'repo'}>
  <RepoPicker onClose={() => setView('main')} onOpen={openRepo}/>
</Show>
<Show when={view() === 'ai'}>
  <AISettings onClose={() => setView('main')}/>
</Show>
<Show when={view() === 'details' && selectedSha() !== null}>
  <CommitDetails sha={selectedSha()} repoPath={repoPath()!} onClose={() => setView('main')}/>
</Show>
```

- [ ] **Step 6: Delete old components no longer used**

```powershell
Remove-Item src/components/BranchOps.tsx
Remove-Item src/components/CommitDetails.tsx
```

- [ ] **Step 7: TypeScript check**

```powershell
npx tsc --noEmit
```

Fix any type errors. Common issues:
- `CommitDetailsInfo` field names: check `src/types.ts` for `subject`, `author_name`, `author_email`, `author_date`, `body`, `parent_shas`, `changed_files`. Adjust if names differ.
- `FileChange.path` vs separate dir+name: the Pilier 1 type has `path` as the full path.

- [ ] **Step 8: Final build check**

```powershell
rtk cargo build --manifest-path src-tauri/Cargo.toml
npx tsc --noEmit
```

Expected: both clean.

- [ ] **Step 9: Commit**

```powershell
rtk git add src/components/Toast.tsx src/components/modals/ src/App.tsx
rtk git commit -m "feat: modals (RepoPicker, CommitDetails, AISettings) + Toast redesign"
```

---

## Self-Review

**Spec coverage check:**

| Design element | Covered by task |
|---|---|
| CSS vars (bg, fg, line, accent, branch colors) | Task 1 |
| Geist + Geist Mono fonts | Task 1 |
| Density modes (compact/regular/comfy) | Task 1 (CSS vars) |
| App 4-row grid (titlebar/actionbar/workspace/statusbar) | Task 3 |
| Titlebar with tabs + right cluster | Task 3 |
| ActionToolbar — branch selector, icon buttons, search | Task 4 |
| StatusBar | Task 3 |
| Sidebar — brand, sections, collapsible, bottom actions | Task 5 |
| Graph — canvas kept, CSS var colors, graph-wrap/toolbar | Task 6 |
| Diff — file tabs, hunk renderer, inline/split | Task 7 |
| Staging — file rows, commit box, AI bar (mocked) | Task 8 |
| Toast — blurred, icon badge | Task 9 |
| RepoPicker modal | Task 9 |
| CommitDetails modal | Task 9 |
| AISettings modal (mocked) | Task 9 |
| Empty state | Task 3 |
| Loading state | Task 3 |
| ConflictResolver | Skipped (shell-visual-first; no data) |
| PR panel | Skipped (shell-visual-first) |

**Placeholder scan:** No TBD/TODO/similar found in step code.

**Type consistency check:**
- `DiffFile`, `DiffHunk`, `DiffLine` defined in Task 7 Step 1 and used in Steps 2-3 ✓
- `ToastItem` defined and used in Task 9 Step 1 ✓
- `BranchInfo.is_remote` — check src/types.ts before assuming (noted in Task 5)
- `CommitDetailsInfo` field names — check src/types.ts before assuming (noted in Task 9)
