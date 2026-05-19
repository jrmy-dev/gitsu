# Gitsu Refined — G1: Shell

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the 6-band app layout, title bar with multi-repo tabs, toolbar with tooltips, full sidebar with all 7 collapsible sections, and status bar.

**Architecture:** `App.tsx` holds the layout shell (flex column, 6 bands). Each band is its own component. Sidebar sections use `grid-template-rows: 0fr / 1fr` collapse animation. All visual specs come from `design_handoff_gitsu_refined/Gitsu Refined.html` — inspect element for pixel measurements.

**Tech Stack:** SolidJS, CSS custom properties (from P0 foundation), Tauri `@tauri-apps/api`

**Prerequisites:** P0 Foundation plan completed and merged to main.

---

### Task 1: App.tsx — 6-band layout shell

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: Replace layout structure in App.tsx**

Remove the existing JSX return (keep all signal/effect logic at the top). Replace the return with:

```tsx
return (
  <ConfirmProvider>
    <div class="app-shell">
      <Titlebar />
      <ActionToolbar />
      <Show when={bisect().active}>
        <div class="bisect-slot" />
        {/* BisectBanner wired in integration pass — G4 implements it */}
      </Show>
      <div class="app-main">
        <Sidebar />
        <div class="app-center">
          <CommitFilter />
          <div class="app-center-body">
            <Graph repoId={activeRepoId()} />
            <Show when={selectedCommitSha() || selectedFilePath()}>
              <Diff repoId={activeRepoId()} selectedSha={selectedCommitSha()} />
            </Show>
          </div>
        </div>
        <div class="app-right">
          <Staging repoId={activeRepoId()} />
        </div>
      </div>
      <Show when={terminalOpen()}>
        <IntegratedTerminal />
      </Show>
      <StatusBar />
      {/* Modals, overlays, toasts */}
      <ToastContainer />
      <Show when={activeModal()?.name === 'repo-picker'}>
        <RepoPicker />
      </Show>
      <Show when={activeModal()?.name === 'commit-details'}>
        <CommitDetails sha={activeModal()?.props as string} />
      </Show>
      <Show when={activeModal()?.name === 'ai-settings'}>
        <AISettings />
      </Show>
      <Show when={prPanelOpen()}>
        <PRPanel repoId={activeRepoId()} />
      </Show>
    </div>
  </ConfirmProvider>
);
```

- [ ] **Step 2: Add App.css layout rules**

In `src/App.css`, add:

```css
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background: var(--bg);
  color: var(--fg);
  font-family: 'Geist', sans-serif;
  font-size: 13px;
}

.app-main {
  display: grid;
  grid-template-columns: 252px 1fr 340px;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.app-center {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--border);
  border-right: 1px solid var(--border);
}

.app-center-body {
  display: grid;
  grid-template-rows: 1.4fr 1fr;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}

.app-right {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.bisect-slot {
  /* placeholder height 0; BisectBanner will override with real height */
  height: 0;
}
```

- [ ] **Step 3: Update imports in App.tsx**

Add missing imports:
```tsx
import { terminalOpen, prPanelOpen, activeModal } from './stores/appStore';
import { bisect, selectedCommitSha, selectedFilePath, activeRepoId } from './stores/repoStore';
import { PRPanel } from './components/PRPanel';
```

Remove imports of deleted stores (`settingsStore`, `workspaceStore`). Replace `loadSettings` call in `onMount` with `loadAppSettings` from `appStore`.

---

### Task 2: Titlebar.tsx

**Files:**
- Modify: `src/components/Titlebar.tsx`

Reference: `design_handoff_gitsu_refined/Gitsu Refined.html` → `.titlebar` section.

- [ ] **Step 1: Rewrite Titlebar component**

```tsx
import { For, Show } from 'solid-js';
import { openRepos, activeRepoId, setActiveRepoId, closeRepo, switchRepo } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { openRepo } from '../stores/repoStore';

export function Titlebar() {
  async function handleNewTab() {
    const path = await dialogOpen({ directory: true });
    if (typeof path === 'string') await openRepo(path);
  }

  return (
    <div class="titlebar" data-tauri-drag-region>
      {/* macOS traffic lights */}
      <div class="titlebar-traffic">
        <span class="traffic red"   />
        <span class="traffic yellow"/>
        <span class="traffic green" />
      </div>

      {/* Repo tabs */}
      <div class="titlebar-tabs">
        <For each={openRepos()}>
          {(repo) => (
            <button
              class="repo-tab"
              classList={{ active: repo.id === activeRepoId() }}
              onClick={() => switchRepo(repo.id)}
            >
              <span
                class="repo-tab-dot"
                classList={{ dirty: repo.is_dirty }}
              />
              <span class="repo-tab-name">{repo.name}</span>
              <button
                class="repo-tab-close"
                onClick={(e) => { e.stopPropagation(); closeRepo(repo.id); }}
                aria-label="Close tab"
              >×</button>
            </button>
          )}
        </For>
        <button class="repo-tab-new" onClick={handleNewTab} title="Open repo (⌘O)">+</button>
      </div>

      {/* Right cluster */}
      <div class="titlebar-right">
        <button class="titlebar-btn" title="Notifications">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M7 1.5C4.5 1.5 2.5 3.5 2.5 6v3l-1 1h11l-1-1V6C11.5 3.5 9.5 1.5 7 1.5Z" stroke="currentColor" stroke-width="1.2"/>
            <path d="M5.5 10.5a1.5 1.5 0 003 0" stroke="currentColor" stroke-width="1.2"/>
          </svg>
        </button>
        <button class="titlebar-btn" onClick={() => openModal('settings')} title="Settings (⌘,)">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="7" cy="7" r="1.5" stroke="currentColor" stroke-width="1.2"/>
            <path d="M7 1v2M7 11v2M1 7h2M11 7h2M2.9 2.9l1.4 1.4M9.7 9.7l1.4 1.4M2.9 11.1l1.4-1.4M9.7 4.3l1.4-1.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
        <div class="titlebar-divider" />
        <button class="titlebar-chrome-btn" title="Minimize">─</button>
        <button class="titlebar-chrome-btn" title="Maximize">□</button>
        <button class="titlebar-chrome-btn titlebar-close" title="Close">×</button>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Add Titlebar CSS to tokens.css**

```css
/* ── Titlebar ────────────────────────────────────────────────────────────── */
.titlebar {
  height: 38px;
  display: flex;
  align-items: center;
  gap: 0;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
  user-select: none;
  -webkit-app-region: drag;
  flex-shrink: 0;
}

.titlebar-traffic {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 16px;
  -webkit-app-region: no-drag;
}

.traffic {
  width: 11px; height: 11px;
  border-radius: 50%;
  display: block;
}
.traffic.red    { background: #ff5f57; }
.traffic.yellow { background: #febc2e; }
.traffic.green  { background: #28c840; }

.titlebar-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-app-region: no-drag;
}
.titlebar-tabs::-webkit-scrollbar { display: none; }

.repo-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-2);
  font-size: 12.5px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  max-width: 180px;
  transition: background 120ms linear, color 120ms linear;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}
.repo-tab:hover { background: var(--bg-2); }
.repo-tab.active {
  background: var(--bg-2);
  color: var(--fg);
  border: 1px solid var(--border);
}

.repo-tab-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--fg-4);
  flex-shrink: 0;
  transition: background 120ms linear;
}
.repo-tab-dot.dirty { background: var(--accent); }

.repo-tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.repo-tab-close {
  width: 16px; height: 16px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--fg-4);
  cursor: pointer;
  opacity: 0;
  font-size: 13px;
  line-height: 1;
  display: flex; align-items: center; justify-content: center;
  transition: opacity 120ms linear, background 120ms linear;
  -webkit-app-region: no-drag;
}
.repo-tab:hover .repo-tab-close { opacity: 1; }
.repo-tab-close:hover { background: var(--bg-3); color: var(--fg); }

.repo-tab-new {
  width: 22px; height: 22px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-3);
  cursor: pointer;
  font-size: 16px;
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
  transition: background 120ms linear, color 120ms linear;
  -webkit-app-region: no-drag;
}
.repo-tab-new:hover { background: var(--bg-2); color: var(--fg); }

.titlebar-right {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 12px;
  -webkit-app-region: no-drag;
}

.titlebar-btn {
  width: 26px; height: 26px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-3);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms linear, color 120ms linear;
}
.titlebar-btn:hover { background: var(--bg-2); color: var(--fg); }

.titlebar-divider {
  width: 1px; height: 16px;
  background: var(--border);
  margin: 0 6px;
}

.titlebar-chrome-btn {
  width: 26px; height: 26px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-4);
  cursor: pointer;
  font-size: 12px;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms linear, color 120ms linear;
}
.titlebar-chrome-btn:hover { background: var(--bg-2); color: var(--fg); }
.titlebar-close:hover { background: var(--removed); color: white; }
```

---

### Task 3: ActionToolbar.tsx

**Files:**
- Modify: `src/components/ActionToolbar.tsx`

Reference: README §2 Toolbar. 8 groups separated by 1×20px dividers. All buttons 28×28px. Tooltip spec: dark bg, kbd monospace right, fade+slide 120ms/140ms.

- [ ] **Step 1: Create ToolbarBtn primitive and Tooltip**

Add at top of `ActionToolbar.tsx` (before the main component):

```tsx
interface ToolbarBtnProps {
  icon: JSX.Element;
  label: string;
  kbd?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

function ToolbarBtn(props: ToolbarBtnProps) {
  const [showTip, setShowTip] = createSignal(false);
  let timer: ReturnType<typeof setTimeout>;

  return (
    <div class="toolbar-btn-wrap" style="position:relative">
      <button
        class="toolbar-btn"
        classList={{ active: !!props.active, disabled: !!props.disabled }}
        data-active={props.active ? 'true' : undefined}
        disabled={props.disabled}
        onClick={props.onClick}
        onMouseEnter={() => { timer = setTimeout(() => setShowTip(true), 400); }}
        onMouseLeave={() => { clearTimeout(timer); setShowTip(false); }}
        aria-label={props.label}
      >
        {props.icon}
      </button>
      <Show when={showTip()}>
        <div class="toolbar-tooltip">
          <span>{props.label}</span>
          <Show when={props.kbd}>
            <span class="tooltip-kbd">{props.kbd}</span>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function ToolbarDivider() {
  return <div class="toolbar-divider" />;
}
```

- [ ] **Step 2: Rewrite ActionToolbar component body**

```tsx
export function ActionToolbar() {
  const branch = () => getActiveRepo()?.branch ?? 'main';

  return (
    <div class="toolbar">
      {/* Group 1: Branch pill */}
      <button class="branch-pill" onClick={() => openModal('new-branch')}>
        <span class="branch-dot" style={`background: var(--accent)`} />
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M3 1v5.5A2.5 2.5 0 005.5 9H9M3 1L1.5 2.5M3 1l1.5 1.5M9 6.5V9m0-2.5L7.5 8M9 6.5l1.5 1.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
        </svg>
        <span class="branch-name">{branch()}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
      </button>

      <ToolbarDivider />

      {/* Group 2: History */}
      <ToolbarBtn icon={<IconUndo />}  label="Undo"  kbd="⌘Z" />
      <ToolbarBtn icon={<IconRedo />}  label="Redo"  kbd="⌘⇧Z" />

      <ToolbarDivider />

      {/* Group 3: Sync */}
      <ToolbarBtn icon={<IconFetch />} label="Fetch"  kbd="⌘⇧F" onClick={() => invoke('cmd_fetch', { repoId: getActiveRepo()?.id })} />
      <ToolbarBtn icon={<IconPull />}  label="Pull"   kbd="⌘⇧P" onClick={() => invoke('cmd_pull',  { repoId: getActiveRepo()?.id })} />
      <ToolbarBtn icon={<IconPush />}  label="Push"   kbd="⌘⇧U" onClick={() => invoke('cmd_push',  { repoId: getActiveRepo()?.id })} />

      <ToolbarDivider />

      {/* Group 4: Branch ops */}
      <ToolbarBtn icon={<IconBranch />}  label="New branch"          kbd="⌘B"   onClick={() => openModal('new-branch')} />
      <ToolbarBtn icon={<IconMerge />}   label="Merge"                          onClick={() => openModal('merge')} />
      <ToolbarBtn icon={<IconRebase />}  label="Interactive rebase"             onClick={() => openModal('rebase')} />
      <ToolbarBtn icon={<IconCherry />}  label="Cherry-pick"                    onClick={() => openModal('cherry-pick')} />

      <ToolbarDivider />

      {/* Group 5: Working tree */}
      <ToolbarBtn icon={<IconStash />}   label="Stash"   onClick={() => openModal('stash')} />
      <ToolbarBtn icon={<IconTag />}     label="Tag"     onClick={() => openModal('new-tag')} />
      <ToolbarBtn icon={<IconBisect />}  label="Bisect"  onClick={() => openModal('bisect')} />

      <ToolbarDivider />

      {/* Group 6: Conflicts (only when conflict files exist) */}
      <ToolbarBtn icon={<IconConflict />} label="Resolve conflicts" onClick={() => openModal('conflicts')} />

      {/* Spacer */}
      <div style="flex:1" />

      {/* Group 7: Right cluster */}
      <ToolbarBtn icon={<IconSparkle />} label="Ask AI"        kbd="⌘P"  onClick={() => openModal('search')} />
      <ToolbarBtn icon={<IconPR />}      label="Pull Requests"           active={prPanelOpen()} onClick={() => setPrPanelOpen(v => !v)} />
      <ToolbarBtn icon={<IconTerminal />}label="Terminal"      kbd="⌘\`" active={terminalOpen()} onClick={() => setTerminalOpen(v => !v)} />
      <ToolbarBtn icon={<IconFolder />}  label="Open repo"    kbd="⌘O"  onClick={() => openModal('repo-picker')} />
    </div>
  );
}
```

- [ ] **Step 3: Add inline SVG icon helpers at bottom of file**

Each is a 16×16 SVG returning a `JSX.Element`. Example pattern:

```tsx
const IconUndo    = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4 5H10a3 3 0 010 6H7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M4 5L2 3M4 5l2-2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconRedo    = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M12 5H6a3 3 0 000 6h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M12 5l2-2M12 5l-2-2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconFetch   = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.3"/><path d="M8 5.5V10M5.5 8l2.5 2.5L10.5 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconPull    = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3v7M5 7l3 3 3-3M4 13h8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconPush    = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 13V6M5 9l3-3 3 3M4 3h8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconBranch  = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="5" cy="4" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="5" cy="12" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="11" cy="7" r="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M5 5.5V10.5M5 5.5C5 7.5 11 7 11 8.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconMerge   = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="5" cy="4" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="5" cy="12" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="11" cy="8" r="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M5 5.5V10.5M5 5.5C7 5.5 9.5 8 9.5 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconRebase  = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="5" cy="4" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="5" cy="12" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="11" cy="8" r="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M5 5.5v3M5 10.5V9M5 8.5l6-.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconCherry  = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="6" cy="11" r="2" stroke="currentColor" stroke-width="1.3"/><circle cx="11" cy="10" r="2" stroke="currentColor" stroke-width="1.3"/><path d="M6 9V6c0-2 2.5-4 5-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconStash   = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="3" y="6" width="10" height="7" rx="1" stroke="currentColor" stroke-width="1.3"/><path d="M3 6l2-3h6l2 3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 9.5h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconTag     = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2.5 8.5l5 5 5.5-5.5V3h-5.5L2.5 8.5Z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10.5" cy="5.5" r="1" fill="currentColor"/></svg>;
const IconBisect  = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.3"/></svg>;
const IconConflict= () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3v6M8 11v1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M8 1.5l6 11H2l6-11Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>;
const IconSparkle = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 2l1.2 3.6L13 7l-3.8 1.4L8 12l-1.2-3.6L3 7l3.8-1.4L8 2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>;
const IconPR      = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="4" cy="4" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="4" cy="12" r="1.5" stroke="currentColor" stroke-width="1.3"/><circle cx="12" cy="4" r="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4 5.5V10.5M9.5 6.5C10.5 4.5 12 5.5 12 5.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M9.5 6.5l2.5-2M9.5 6.5l2.5 2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>;
const IconTerminal= () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M5 7l2 2-2 2M9 11h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>;
const IconFolder  = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 5.5C2 4.7 2.7 4 3.5 4H6l1.5 1.5H13c.8 0 1.5.7 1.5 1.5V12c0 .8-.7 1.5-1.5 1.5H3.5C2.7 13.5 2 12.8 2 12V5.5Z" stroke="currentColor" stroke-width="1.3"/></svg>;
```

- [ ] **Step 4: Add toolbar CSS**

```css
/* ── Toolbar ─────────────────────────────────────────────────────────────── */
.toolbar {
  height: 52px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.toolbar-btn-wrap { position: relative; }

.toolbar-btn {
  width: 28px; height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-3);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms linear, color 120ms linear;
  flex-shrink: 0;
}
.toolbar-btn:hover           { background: var(--bg-2); color: var(--fg-2); }
.toolbar-btn:active          { transform: scale(0.96); transition-duration: 80ms; }
.toolbar-btn[data-active]    { background: var(--accent-soft); color: var(--accent-2); }
.toolbar-btn.disabled        { opacity: 0.35; pointer-events: none; }

.toolbar-divider {
  width: 1px; height: 20px;
  background: var(--border);
  margin: 0 3px;
  flex-shrink: 0;
}

.branch-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: var(--bg-2);
  color: var(--fg-2);
  font-size: 12.5px;
  font-weight: 500;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  transition: background 120ms linear;
  flex-shrink: 0;
}
.branch-pill:hover { background: var(--bg-3); }
.branch-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.branch-name {
  font-family: 'Geist Mono', monospace;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── Tooltip ─────────────────────────────────────────────────────────────── */
.toolbar-tooltip {
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  background: var(--fg);
  color: var(--bg);
  font-size: 11.5px;
  padding: 4px 8px;
  border-radius: var(--radius-md);
  white-space: nowrap;
  display: flex;
  gap: 8px;
  align-items: center;
  pointer-events: none;
  z-index: 1000;
  animation: gitsu-fadein 120ms cubic-bezier(.2,.7,.3,1) both;
  box-shadow: var(--shadow-sm);
}
.tooltip-kbd {
  font-family: 'Geist Mono', monospace;
  font-size: 10.5px;
  color: var(--fg-3);
  opacity: 0.7;
}
```

---

### Task 4: Sidebar.tsx

**Files:**
- Modify: `src/components/Sidebar.tsx`

Reference: README §4 Sidebar. Section collapse uses `grid-template-rows: 0fr / 1fr` transition 220ms cubic-bezier(.2,.7,.3,1).

- [ ] **Step 1: Create SidebarSection primitive**

At top of `Sidebar.tsx`:

```tsx
interface SidebarSectionProps {
  label: string;
  sectionKey: keyof SidebarSections;
  count?: number;
  action?: JSX.Element;
  children: JSX.Element;
}

function SidebarSection(props: SidebarSectionProps) {
  const open = () => sidebarSections()[props.sectionKey];

  return (
    <div class="sidebar-section">
      <div
        class="sidebar-section-header"
        onClick={() => toggleSidebarSection(props.sectionKey)}
      >
        <svg
          class="sidebar-chevron"
          classList={{ collapsed: !open() }}
          width="12" height="12" viewBox="0 0 12 12" fill="none"
        >
          <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="sidebar-section-label">{props.label}</span>
        <Show when={props.count !== undefined}>
          <span class="sidebar-section-count">{props.count}</span>
        </Show>
        <Show when={props.action}>
          <div class="sidebar-section-action" onClick={e => e.stopPropagation()}>
            {props.action}
          </div>
        </Show>
      </div>
      <div class="sidebar-section-body" classList={{ open: open() }}>
        <div class="sidebar-section-inner">
          {props.children}
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Rewrite Sidebar main component**

The component fetches branches, tags, stashes, worktrees, submodules from IPC and renders each section. Key structure:

```tsx
export function Sidebar() {
  const repoId = () => getActiveRepo()?.id;
  const [branches, setBranches] = createSignal<BranchInfo[]>([]);
  const [tags,     setTags]     = createSignal<TagInfo[]>([]);
  const [stashes,  setStashes]  = createSignal<StashInfo[]>([]);

  createEffect(async () => {
    const id = repoId();
    if (!id) { setBranches([]); setTags([]); setStashes([]); return; }
    try {
      const [b, t, s] = await Promise.all([
        invoke<BranchInfo[]>('cmd_list_branches',  { repoId: id }),
        invoke<TagInfo[]>   ('cmd_list_tags',       { repoId: id }),
        invoke<StashInfo[]> ('cmd_list_stashes',    { repoId: id }),
      ]);
      setBranches(b); setTags(t); setStashes(s);
    } catch {}
  });

  const localBranches  = () => branches().filter(b => b.is_local);
  const remoteBranches = () => branches().filter(b => !b.is_local);

  return (
    <div class="sidebar">
      {/* Header */}
      <div class="sidebar-header">
        <div class="sidebar-logo">
          <svg width="16" height="16" viewBox="0 0 16 16">
            <rect width="16" height="16" rx="4" fill="var(--accent)"/>
            {/* squid/gitsu mark */}
            <path d="M8 4c-2 0-3.5 1.5-3.5 3.5 0 1 .4 1.9 1 2.5L8 13l2.5-3c.6-.6 1-1.5 1-2.5C11.5 5.5 10 4 8 4Z" fill="white" fill-opacity=".9"/>
          </svg>
        </div>
        <span class="sidebar-brand">gitsu</span>
        <span class="sidebar-version">0.5.0</span>
      </div>

      {/* Scrollable sections */}
      <div class="sidebar-scroll">

        <SidebarSection
          label="LOCAL"
          sectionKey="local"
          count={localBranches().length}
          action={
            <button class="sidebar-add-btn" onClick={() => openModal('new-branch')} title="New branch">+</button>
          }
        >
          <For each={localBranches()}>
            {(branch) => (
              <div
                class="sidebar-branch-row"
                classList={{ head: branch.is_head }}
                onClick={() => invoke('cmd_checkout_branch', { repoId: repoId(), branchName: branch.name })}
              >
                <span class="branch-lane-dot" style={`background: var(--accent)`} />
                <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
                  <circle cx="2.5" cy="2.5" r="1.5" stroke="currentColor" stroke-width="1.1"/>
                  <circle cx="2.5" cy="8.5" r="1.5" stroke="currentColor" stroke-width="1.1"/>
                  <circle cx="8.5" cy="5" r="1.5" stroke="currentColor" stroke-width="1.1"/>
                  <path d="M2.5 4V7M2.5 4C2.5 6 8.5 5.5 8.5 6.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
                </svg>
                <span class="branch-row-name">{branch.name}</span>
                <Show when={branch.is_head}>
                  <span class="head-pill">HEAD</span>
                </Show>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection label="REMOTES" sectionKey="remotes" count={remoteBranches().length}>
          <For each={remoteBranches()}>
            {(branch) => (
              <div class="sidebar-remote-row">
                <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
                  <circle cx="5.5" cy="5.5" r="4" stroke="currentColor" stroke-width="1.1"/>
                  <path d="M1.5 5.5h8M5.5 1.5C4 3 3.5 4 3.5 5.5S4 8 5.5 9.5M5.5 1.5C7 3 7.5 4 7.5 5.5S7 8 5.5 9.5" stroke="currentColor" stroke-width="1.1"/>
                </svg>
                <span class="branch-row-name">{branch.name}</span>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection label="PULL REQUESTS" sectionKey="prs">
          <div class="sidebar-pr-empty">
            <button class="sidebar-view-all" onClick={() => setPrPanelOpen(true)}>View all →</button>
          </div>
        </SidebarSection>

        <SidebarSection label="TAGS" sectionKey="tags" count={tags().length}>
          <For each={tags()}>
            {(tag) => (
              <div class="sidebar-tag-row">
                <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
                  <path d="M1.5 5.5L5.5 1.5H9.5V5.5L5.5 9.5 1.5 5.5Z" stroke="#a16207" stroke-width="1.1"/>
                  <circle cx="7.5" cy="3.5" r=".8" fill="#a16207"/>
                </svg>
                <span class="branch-row-name" style="color:var(--fg-3)">{tag.name}</span>
                <span class="tag-sha">{tag.sha.slice(0, 7)}</span>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection label="STASHES" sectionKey="stash" count={stashes().length}>
          <For each={stashes()}>
            {(stash) => (
              <div class="sidebar-stash-row" onClick={() => openModal('stash-actions', stash)}>
                <span class="stash-index">stash@{{{stash.index}}}</span>
                <span class="stash-msg">{stash.message}</span>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection label="WORKTREES" sectionKey="worktrees">
          <div class="sidebar-footer-action">
            <button class="sidebar-add-btn-text" onClick={() => openModal('add-worktree')}>+ Add worktree…</button>
          </div>
        </SidebarSection>

        <SidebarSection label="SUBMODULES" sectionKey="submodules">
          {/* populated by G4 SubmoduleManager */}
        </SidebarSection>

      </div>

      {/* Footer */}
      <div class="sidebar-footer">
        <button class="sidebar-open-repo" onClick={() => openModal('repo-picker')}>
          Open Repo
        </button>
        <button class="sidebar-settings-btn" onClick={() => openModal('settings')}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="7" cy="7" r="1.5" stroke="currentColor" stroke-width="1.2"/>
            <path d="M7 1v1.5M7 11.5V13M1 7h1.5M11.5 7H13M2.9 2.9l1.1 1.1M10 10l1.1 1.1M2.9 11.1l1.1-1.1M10 4l1.1-1.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Add Sidebar CSS**

```css
/* ── Sidebar ─────────────────────────────────────────────────────────────── */
.sidebar {
  display: flex;
  flex-direction: column;
  background: var(--bg-2);
  border-right: 1px solid var(--border);
  min-height: 0;
  overflow: hidden;
}

.sidebar-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.sidebar-logo {
  width: 24px; height: 24px;
  border-radius: 6px;
  background: var(--accent);
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
}
.sidebar-brand {
  font-size: 15px;
  font-weight: 600;
  color: var(--fg);
  flex: 1;
}
.sidebar-version {
  font-family: 'Geist Mono', monospace;
  font-size: 10.5px;
  background: var(--bg-3);
  color: var(--fg-3);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}

.sidebar-scroll {
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

/* Section */
.sidebar-section {}
.sidebar-section-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px 6px 10px;
  cursor: pointer;
  user-select: none;
  transition: background 120ms linear;
}
.sidebar-section-header:hover { background: var(--bg-3); }
.sidebar-chevron {
  color: var(--fg-4);
  transition: transform 220ms cubic-bezier(.2,.7,.3,1);
  flex-shrink: 0;
}
.sidebar-chevron.collapsed { transform: rotate(-90deg); }
.sidebar-section-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.6px;
  color: var(--fg-3);
  text-transform: uppercase;
  flex: 1;
}
.sidebar-section-count {
  font-size: 10.5px;
  color: var(--fg-4);
  font-family: 'Geist Mono', monospace;
}
.sidebar-add-btn {
  width: 16px; height: 16px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--fg-3);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  display: flex; align-items: center; justify-content: center;
  opacity: 0;
  transition: opacity 120ms, background 120ms;
}
.sidebar-section-header:hover .sidebar-add-btn { opacity: 1; }
.sidebar-add-btn:hover { background: var(--bg-3); color: var(--fg); }

/* Section body collapse */
.sidebar-section-body {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 220ms cubic-bezier(.2,.7,.3,1);
}
.sidebar-section-body.open { grid-template-rows: 1fr; }
.sidebar-section-inner { overflow: hidden; }

/* Branch rows */
.sidebar-branch-row,
.sidebar-remote-row,
.sidebar-tag-row,
.sidebar-stash-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 14px 4px 24px;
  cursor: pointer;
  transition: background 120ms linear;
  height: var(--row-h);
}
.sidebar-branch-row:hover,
.sidebar-remote-row:hover,
.sidebar-tag-row:hover,
.sidebar-stash-row:hover { background: var(--bg-3); }
.sidebar-branch-row.head { background: var(--accent-soft); }

.branch-lane-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.branch-row-name {
  font-family: 'Geist Mono', monospace;
  font-size: 12px;
  color: var(--fg-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.head-pill {
  font-family: 'Geist Mono', monospace;
  font-size: 10px;
  background: var(--accent);
  color: white;
  padding: 1px 5px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
}
.tag-sha {
  font-family: 'Geist Mono', monospace;
  font-size: 10.5px;
  color: var(--fg-4);
}
.stash-index {
  font-family: 'Geist Mono', monospace;
  font-size: 10.5px;
  color: var(--fg-4);
  flex-shrink: 0;
}
.stash-msg {
  font-size: 12px;
  color: var(--fg-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

/* Footer */
.sidebar-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}
.sidebar-open-repo {
  flex: 1;
  height: 28px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-3);
  color: var(--fg-2);
  font-size: 12px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  transition: background 120ms;
}
.sidebar-open-repo:hover { background: var(--bg-3); border-color: var(--accent-soft); }
.sidebar-settings-btn {
  width: 28px; height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-3);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms;
}
.sidebar-settings-btn:hover { background: var(--bg-3); color: var(--fg); }

/* Footer actions */
.sidebar-add-btn-text {
  font-size: 11.5px;
  color: var(--accent-2);
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 4px 24px;
  text-align: left;
}
.sidebar-view-all {
  font-size: 11.5px;
  color: var(--accent-2);
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 4px 24px;
}
.sidebar-pr-empty { padding: 6px 0; }
```

---

### Task 5: StatusBar.tsx

**Files:**
- Modify: `src/components/StatusBar.tsx`

- [ ] **Step 1: Rewrite StatusBar**

```tsx
import { Show } from 'solid-js';
import { getActiveRepo } from '../stores/repoStore';
import { recentAction, terminalOpen, setTerminalOpen } from '../stores/appStore';

export function StatusBar() {
  const repo = () => getActiveRepo();

  return (
    <div class="statusbar">
      <Show when={repo()}>
        <>
          <span class="sb-dot" classList={{ dirty: !!repo()?.is_dirty }} />
          <span class="sb-mono">{repo()?.branch}</span>
          <span class="sb-sep">·</span>
          <span class="sb-mono sb-muted">↑0 ↓0</span>
        </>
      </Show>

      <div class="sb-spacer" />

      <Show when={recentAction()}>
        <span class="sb-toast">{recentAction()}</span>
      </Show>

      <button
        class="sb-terminal-toggle"
        classList={{ active: terminalOpen() }}
        onClick={() => setTerminalOpen(v => !v)}
        title="Toggle terminal (⌘`)"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <rect x="1" y="2" width="10" height="8" rx="1.2" stroke="currentColor" stroke-width="1.1"/>
          <path d="M3.5 5l1.5 1.5L3.5 8M6.5 8h2" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>
        </svg>
      </button>
    </div>
  );
}
```

- [ ] **Step 2: Add StatusBar CSS**

```css
/* ── Status bar ──────────────────────────────────────────────────────────── */
.statusbar {
  height: 28px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  background: var(--bg-2);
  border-top: 1px solid var(--border);
  font-family: 'Geist Mono', monospace;
  font-size: 11.5px;
  color: var(--fg-3);
  flex-shrink: 0;
}

.sb-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--fg-4);
  flex-shrink: 0;
  transition: background 120ms;
}
.sb-dot.dirty { background: var(--accent); }

.sb-mono  { font-family: 'Geist Mono', monospace; font-size: 11.5px; color: var(--fg-3); }
.sb-muted { color: var(--fg-4); }
.sb-sep   { color: var(--fg-4); }
.sb-spacer { flex: 1; }

.sb-toast {
  color: var(--accent-2);
  font-size: 11.5px;
  animation: gitsu-fadein 160ms cubic-bezier(.2,.7,.3,1) both;
}

.sb-terminal-toggle {
  width: 22px; height: 22px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--fg-4);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms, color 120ms;
}
.sb-terminal-toggle:hover { background: var(--bg-3); color: var(--fg); }
.sb-terminal-toggle.active { background: var(--accent-soft); color: var(--accent-2); }
```

---

### Task 6: Wire up missing imports and verify build

**Files:**
- Modify: `src/App.tsx` (any remaining import errors)

- [ ] **Step 1: Run tsc**

```powershell
npx tsc --noEmit 2>&1 | Select-Object -First 40
```

Fix any import errors (wrong paths, renamed exports). Components that G2/G3/G4 will rewrite may have TS errors — those are acceptable.

- [ ] **Step 2: Run dev server and smoke test**

```powershell
pnpm tauri dev 2>&1 | Select-Object -First 20
```

Expected: app opens, 6-band layout visible, titlebar tabs work, sidebar sections collapse/expand.

---

### Task 7: Update FEATURES.md and commit

- [ ] **Step 1: Update FEATURES.md**

Add under Pilier 8 / v1.0.0 section:

```markdown
- ✅ G1 Shell: 6-band layout, multi-repo tabs, toolbar w/tooltips, sidebar 7 sections w/collapse, statusbar — 2026-05-18
```

- [ ] **Step 2: Commit**

```powershell
rtk git add src/App.tsx src/App.css src/components/Titlebar.tsx src/components/ActionToolbar.tsx `
  src/components/Sidebar.tsx src/components/StatusBar.tsx FEATURES.md
rtk git commit -m "feat(g1): shell layout — titlebar, toolbar, sidebar, statusbar"
```
