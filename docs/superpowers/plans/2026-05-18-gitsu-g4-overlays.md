# Gitsu Refined — G4: Overlays

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement all modal dialogs, the PR slide-over, the terminal panel, and the bisect banner.

**Architecture:** `ModalFrame` is a shared shell used by every modal. Each modal is a separate file under `src/components/modals/`. PR slide-over is `PRPanel.tsx`. Terminal uses `IntegratedTerminal.tsx` with xterm.js. Bisect banner is a new `BisectBanner.tsx` — App.tsx wires it in during the integration pass.

**Tech Stack:** SolidJS, xterm.js (`xterm` + `xterm-addon-fit` — already installed), Tauri events

**Prerequisites:** P0 Foundation plan completed and merged to main.

---

### Task 1: ModalFrame — shared modal shell

**Files:**
- Create: `src/components/modals/ModalFrame.tsx`

Reference: README §Modals. All modals: `shadow-pop`, 12px radius, `gitsu-fadein` 160-200ms, backdrop `rgba(20,15,10,0.4)`, Escape closes.

- [ ] **Step 1: Write ModalFrame.tsx**

```tsx
import { onMount, onCleanup, type JSX } from 'solid-js';
import { closeModal } from '../../stores/appStore';

interface ModalFrameProps {
  title:    string;
  subtitle?: string;
  icon?:    JSX.Element;
  width:    number | string;
  footer?:  JSX.Element;
  onClose?: () => void;
  children: JSX.Element;
}

export function ModalFrame(props: ModalFrameProps) {
  function handleClose() {
    props.onClose?.();
    closeModal();
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) handleClose();
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') handleClose();
  }

  onMount(() => window.addEventListener('keydown', handleKeyDown));
  onCleanup(() => window.removeEventListener('keydown', handleKeyDown));

  const w = typeof props.width === 'number' ? `${props.width}px` : props.width;

  return (
    <div class="modal-backdrop" onClick={handleBackdropClick}>
      <div
        class="modal-frame gitsu-fadein"
        style={`width: ${w}; max-height: 82vh`}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div class="modal-header">
          <div class="modal-header-left">
            {props.icon && <span class="modal-icon">{props.icon}</span>}
            <div>
              <div class="modal-title">{props.title}</div>
              {props.subtitle && <div class="modal-subtitle">{props.subtitle}</div>}
            </div>
          </div>
          <button class="modal-close-btn" onClick={handleClose} aria-label="Close">×</button>
        </div>

        {/* Body */}
        <div class="modal-body">
          {props.children}
        </div>

        {/* Footer */}
        {props.footer && (
          <div class="modal-footer">
            {props.footer}
          </div>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Add modal CSS to tokens.css**

```css
/* ── Modal ───────────────────────────────────────────────────────────────── */
.modal-backdrop {
  position: fixed; inset: 0; z-index: 500;
  background: rgba(20,15,10,0.4);
  display: flex; align-items: center; justify-content: center;
  animation: gitsu-fadein 120ms cubic-bezier(.2,.7,.3,1) both;
}

.modal-frame {
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-pop);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.modal-header-left { display: flex; align-items: center; gap: 10px; }
.modal-icon { color: var(--accent-2); display: flex; align-items: center; }
.modal-title { font-size: 14px; font-weight: 600; color: var(--fg); }
.modal-subtitle { font-size: 12px; color: var(--fg-3); margin-top: 1px; }

.modal-close-btn {
  width: 24px; height: 24px;
  border-radius: var(--radius-md);
  border: none; background: transparent;
  color: var(--fg-3); cursor: pointer; font-size: 16px;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms;
}
.modal-close-btn:hover { background: var(--bg-3); color: var(--fg); }

.modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--border);
  background: var(--bg-2);
  flex-shrink: 0;
}

/* Shared modal button styles */
.btn-primary {
  padding: 6px 16px; border-radius: var(--radius-md);
  border: none; background: var(--accent); color: white;
  font-size: 13px; font-family: 'Geist', sans-serif;
  cursor: pointer; transition: background 120ms, transform 80ms;
}
.btn-primary:hover  { background: var(--accent-2); }
.btn-primary:active { transform: scale(0.98); }
.btn-primary:disabled { background: var(--bg-3); color: var(--fg-4); cursor: not-allowed; }

.btn-secondary {
  padding: 6px 16px; border-radius: var(--radius-md);
  border: 1px solid var(--border); background: var(--bg-3); color: var(--fg-2);
  font-size: 13px; font-family: 'Geist', sans-serif;
  cursor: pointer; transition: background 120ms;
}
.btn-secondary:hover { background: var(--bg-3); border-color: var(--border-strong); }

.btn-danger {
  padding: 6px 16px; border-radius: var(--radius-md);
  border: none; background: transparent; color: var(--removed);
  font-size: 13px; font-family: 'Geist', sans-serif; cursor: pointer;
}
.btn-danger:hover { text-decoration: underline; }
```

---

### Task 2: New Branch modal (460px)

**Files:**
- Create: `src/components/modals/NewBranch.tsx`

- [ ] **Step 1: Write NewBranch.tsx**

```tsx
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { getActiveRepo } from '../../stores/repoStore';

export function NewBranch() {
  const [name, setName] = createSignal('');
  const [checkout, setCheckout] = createSignal(true);

  async function create() {
    if (!name()) return;
    await invoke('cmd_create_branch', {
      repoId: getActiveRepo()?.id,
      name: name(),
      checkout: checkout(),
    });
  }

  return (
    <ModalFrame
      title="New Branch"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={() => import('../../stores/appStore').then(m => m.closeModal())}>
            Cancel
          </button>
          <button class="btn-primary" disabled={!name()} onClick={create}>
            Create branch
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Branch name</label>
        <input
          class="form-input mono"
          autofocus
          placeholder="feat/my-feature"
          value={name()}
          onInput={e => setName(e.currentTarget.value)}
        />
        <label class="form-label" style="margin-top:12px">Based on</label>
        <input class="form-input mono" value={getActiveRepo()?.branch ?? 'main'} readonly />
        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={checkout()} onChange={e => setCheckout(e.currentTarget.checked)} />
          Check out the new branch
        </label>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add shared form CSS**

```css
/* ── Modal forms ─────────────────────────────────────────────────────────── */
.modal-form { display: flex; flex-direction: column; gap: 4px; }
.form-label { font-size: 12px; color: var(--fg-3); }
.form-input {
  height: 32px; padding: 0 10px;
  border-radius: var(--radius-md); border: 1px solid var(--border);
  background: var(--bg-3); color: var(--fg);
  font-size: 13px; font-family: 'Geist', sans-serif;
  outline: none; transition: border-color 120ms;
}
.form-input.mono { font-family: 'Geist Mono', monospace; font-size: 12px; }
.form-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.form-checkbox {
  display: flex; align-items: center; gap: 8px;
  font-size: 12.5px; color: var(--fg-2); cursor: pointer;
}
.form-checkbox input { accent-color: var(--accent); }
```

---

### Task 3: Stash modal (460px)

**Files:**
- Create: `src/components/modals/Stash.tsx`

- [ ] **Step 1: Write Stash.tsx**

```tsx
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';

export function Stash() {
  const [msg, setMsg] = createSignal('');
  const [keepIndex, setKeepIndex] = createSignal(false);
  const [includeUntracked, setIncludeUntracked] = createSignal(true);

  async function doStash() {
    await invoke('cmd_stash_create', {
      repoId: getActiveRepo()?.id,
      message: msg() || null,
      keepIndex: keepIndex(),
      includeUntracked: includeUntracked(),
    });
    closeModal();
  }

  return (
    <ModalFrame
      title="Stash changes"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" onClick={doStash}>Stash</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Message (optional)</label>
        <input class="form-input" placeholder="Work in progress…" value={msg()} onInput={e => setMsg(e.currentTarget.value)} />
        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={keepIndex()} onChange={e => setKeepIndex(e.currentTarget.checked)} />
          Keep staged changes in index
        </label>
        <label class="form-checkbox" style="margin-top:6px">
          <input type="checkbox" checked={includeUntracked()} onChange={e => setIncludeUntracked(e.currentTarget.checked)} />
          Include untracked files
        </label>
      </div>
    </ModalFrame>
  );
}
```

---

### Task 4: Commit Details modal (720px)

**Files:**
- Modify: `src/components/modals/CommitDetails.tsx`

- [ ] **Step 1: Rewrite CommitDetails.tsx**

```tsx
import { createResource, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { TypeBadge, RefChip } from '../primitives';
import { getActiveRepo } from '../../stores/repoStore';
import type { CommitDetailsInfo } from '../../types';

interface CommitDetailsProps { sha: string }

export function CommitDetails(props: CommitDetailsProps) {
  const [details] = createResource(() => props.sha, async (sha) => {
    return invoke<CommitDetailsInfo>('cmd_get_commit_details', {
      repoId: getActiveRepo()?.id,
      sha,
    });
  });

  return (
    <ModalFrame title="Commit" width={720}>
      <div class="commit-details-body">
        <div class="commit-details-meta">
          <TypeBadge type={null} />
          <code class="commit-sha-badge">{props.sha.slice(0, 12)}</code>
        </div>
        <p class="commit-details-subject">{details()?.message_short}</p>
        <div class="commit-details-author">
          <span class="cd-author">{details()?.author}</span>
          <span class="cd-email">&lt;{details()?.author_email}&gt;</span>
        </div>
        <div class="commit-details-files">
          <For each={details()?.changed_files ?? []}>
            {(f) => (
              <div class="cd-file-row">
                <span class="cd-file-status">{typeof f.status === 'string' ? f.status : 'R'}</span>
                <span class="cd-file-path">{f.path}</span>
                <span class="cd-adds">+{f.additions}</span>
                <span class="cd-dels">−{f.deletions}</span>
              </div>
            )}
          </For>
        </div>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add CommitDetails CSS**

```css
.commit-details-body { display: flex; flex-direction: column; gap: 10px; }
.commit-details-meta { display: flex; align-items: center; gap: 8px; }
.commit-sha-badge {
  font-family: 'Geist Mono', monospace; font-size: 11px;
  background: var(--bg-3); color: var(--fg-3);
  padding: 2px 6px; border-radius: var(--radius-sm);
}
.commit-details-subject { font-size: 15px; font-weight: 600; color: var(--fg); margin: 0; line-height: 1.4; }
.commit-details-author { display: flex; gap: 8px; font-size: 12.5px; }
.cd-author { color: var(--fg-2); }
.cd-email  { color: var(--fg-3); }
.commit-details-files { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; }
.cd-file-row {
  display: flex; align-items: center; gap: 8px;
  padding: 3px 0; font-family: 'Geist Mono', monospace; font-size: 12px;
}
.cd-file-status { color: var(--accent-2); width: 14px; flex-shrink: 0; }
.cd-file-path { color: var(--fg-2); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-adds { color: var(--added); }
.cd-dels { color: var(--removed); }
```

---

### Task 5: Repo Picker modal (620px)

**Files:**
- Modify: `src/components/modals/RepoPicker.tsx`

- [ ] **Step 1: Rewrite RepoPicker.tsx**

```tsx
import { createSignal, For } from 'solid-js';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { openRepo, loadRecentRepos } from '../../stores/repoStore';

export function RepoPicker() {
  const [filter, setFilter] = createSignal('');
  const [cloneUrl, setCloneUrl] = createSignal('');
  const [isDrop, setIsDrop] = createSignal(false);
  const recent = loadRecentRepos();

  async function browse() {
    const path = await dialogOpen({ directory: true });
    if (typeof path === 'string') { await openRepo(path); closeModal(); }
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault(); setIsDrop(false);
    const path = e.dataTransfer?.files[0]?.path;
    if (path) { await openRepo(path); closeModal(); }
  }

  const filtered = () => recent.filter(r =>
    r.name.toLowerCase().includes(filter().toLowerCase()) ||
    r.path.toLowerCase().includes(filter().toLowerCase())
  );

  return (
    <ModalFrame title="Open Repository" width={620}>
      <div style="display:flex;flex-direction:column;gap:12px">
        {/* Search */}
        <input
          class="form-input"
          autofocus
          placeholder="Filter recent repos…"
          value={filter()}
          onInput={e => setFilter(e.currentTarget.value)}
        />

        {/* Drop zone */}
        <div
          class="repo-picker-drop"
          classList={{ dropping: isDrop() }}
          onDragOver={e => { e.preventDefault(); setIsDrop(true); }}
          onDragLeave={() => setIsDrop(false)}
          onDrop={handleDrop}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M3 10v6a1 1 0 001 1h12a1 1 0 001-1v-6M10 3v10M7 6l3-3 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span>Drop a folder anywhere</span>
          <button class="btn-secondary" style="padding:4px 12px;font-size:12px" onClick={browse}>Browse…</button>
        </div>

        {/* Clone URL */}
        <div style="display:flex;gap:6px">
          <input
            class="form-input mono"
            placeholder="Clone from URL…"
            style="flex:1"
            value={cloneUrl()}
            onInput={e => setCloneUrl(e.currentTarget.value)}
          />
          <button
            class="btn-secondary"
            disabled={!cloneUrl()}
            onClick={() => invoke('cmd_clone', { url: cloneUrl() })}
          >Clone</button>
        </div>

        {/* Recent list */}
        <For each={filtered()}>
          {(repo) => (
            <div
              class="recent-repo-row"
              onClick={async () => { await openRepo(repo.path); closeModal(); }}
            >
              <div class="recent-repo-tile" />
              <div style="flex:1;min-width:0">
                <div class="recent-repo-name">{repo.name}</div>
                <div class="recent-repo-path">{repo.path}</div>
              </div>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add RepoPicker CSS**

```css
.repo-picker-drop {
  display: flex; align-items: center; gap: 12px;
  padding: 16px; border-radius: var(--radius-lg);
  border: 1.5px dashed var(--border);
  color: var(--fg-3); font-size: 13px;
  transition: border-color 120ms, background 120ms;
  cursor: default;
}
.repo-picker-drop.dropping { border-color: var(--accent); background: var(--accent-soft); }
.repo-picker-drop svg { color: var(--fg-4); flex-shrink: 0; }

.recent-repo-row {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; border-radius: var(--radius-md); cursor: pointer;
  transition: background 120ms;
}
.recent-repo-row:hover { background: var(--bg-3); }
.recent-repo-tile {
  width: 32px; height: 32px; border-radius: var(--radius-md);
  background: var(--accent-soft); border: 1px solid var(--accent-soft-2);
  flex-shrink: 0;
}
.recent-repo-name { font-size: 13px; color: var(--fg); font-weight: 500; }
.recent-repo-path {
  font-family: 'Geist Mono', monospace; font-size: 11px; color: var(--fg-4);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
```

---

### Task 6: Semantic Search modal (640px)

**Files:**
- Modify: `src/components/SemanticSearch.tsx` → move to `src/components/modals/SemanticSearch.tsx`

- [ ] **Step 1: Rewrite as modal**

```tsx
import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { setSelectedCommitSha, getActiveRepo } from '../../stores/repoStore';

const EXAMPLES = [
  'Why did we add Tauri?',
  'Commits that touched vercel config',
  'Last week, by Jérémy',
];

interface SearchResult {
  sha:     string;
  subject: string;
  reason:  string;
}

export function SemanticSearch() {
  const [query,    setQuery]    = createSignal('');
  const [results,  setResults]  = createSignal<SearchResult[]>([]);
  const [loading,  setLoading]  = createSignal(false);

  async function doSearch() {
    if (!query()) return;
    setLoading(true); setResults([]);
    try {
      const r = await invoke<SearchResult[]>('cmd_semantic_search', {
        repoId: getActiveRepo()?.id,
        query: query(),
      });
      setResults(r);
    } catch {}
    setLoading(false);
  }

  return (
    <ModalFrame title="Semantic Search" width={640}>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;gap:6px">
          <div class="filter-search" style="flex:1">
            <svg class="filter-search-icon" width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M6.5 1.5l.6 1.8L10 4l-2.9.8L6.5 7l-.6-1.8L3 4l2.9-.8L6.5 1.5Z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
            </svg>
            <input
              class="filter-input"
              autofocus
              placeholder="Ask anything about your git history…"
              value={query()}
              onInput={e => setQuery(e.currentTarget.value)}
              onKeyDown={e => e.key === 'Enter' && doSearch()}
            />
          </div>
          <button class="btn-primary" onClick={doSearch} disabled={!query() || loading()}>
            {loading() ? '…' : 'Ask'}
          </button>
        </div>

        {/* Example chips */}
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <For each={EXAMPLES}>
            {(ex) => (
              <button
                class="search-example-chip"
                onClick={() => { setQuery(ex); doSearch(); }}
              >{ex}</button>
            )}
          </For>
        </div>

        {/* Results */}
        <Show when={loading()}>
          <div class="search-loading">
            <div class="spinner" />
            <span style="font-family:'Geist Mono',monospace;font-size:12px;color:var(--accent-2)">searching…</span>
          </div>
        </Show>

        <For each={results()}>
          {(r) => (
            <div
              class="search-result-card"
              onClick={() => { setSelectedCommitSha(r.sha); closeModal(); }}
            >
              <div class="src-header">
                <span class="src-subject">{r.subject}</span>
                <code class="src-sha">{r.sha.slice(0, 7)}</code>
              </div>
              <p class="src-reason">{r.reason}</p>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add search CSS**

```css
.search-example-chip {
  padding: 4px 10px; border-radius: var(--radius-xl);
  border: 1px solid var(--border); background: var(--bg-3); color: var(--fg-2);
  font-size: 12px; cursor: pointer; transition: background 120ms;
}
.search-example-chip:hover { background: var(--accent-soft); color: var(--accent-2); }

.search-loading { display: flex; align-items: center; gap: 10px; padding: 12px 0; }
.spinner {
  width: 16px; height: 16px;
  border: 2px solid var(--accent-soft); border-top-color: var(--accent-2);
  border-radius: 50%;
  animation: gitsu-spin 1s linear infinite;
}

.search-result-card {
  padding: 10px 12px; border-radius: var(--radius-md);
  border: 1px solid var(--border); background: var(--bg-3);
  cursor: pointer; transition: background 120ms;
  animation: gitsu-fadein 200ms cubic-bezier(.2,.7,.3,1) both;
}
.search-result-card:hover { background: var(--accent-soft); border-color: var(--accent-soft-2); }
.src-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.src-subject { font-size: 12.5px; color: var(--fg); flex: 1; }
.src-sha { font-family: 'Geist Mono', monospace; font-size: 11px; color: var(--fg-3); }
.src-reason { font-size: 12px; color: var(--fg-3); margin: 6px 0 0; line-height: 1.4; }
```

---

### Task 7: Interactive Rebase modal (840px)

**Files:**
- Modify: `src/components/InteractiveRebaseModal.tsx`

Reference: README §9.1. Drag-to-reorder rows; 6 action selects (pick/reword/squash/fixup/drop/exec); footer chip summary.

- [ ] **Step 1: Rewrite InteractiveRebaseModal**

Keep the existing drag-reorder logic but wrap in `ModalFrame` and match the design spec. Key structure:

```tsx
import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import type { RebaseAction, RebaseCommitPlan } from '../../types';

// NOTE: RebaseAction in types.ts uses 'edit' but spec uses 'exec' for shell command entries.
// Update types.ts RebaseAction to add 'exec': type RebaseAction = 'pick'|'reword'|'edit'|'squash'|'fixup'|'drop'|'exec'
const ACTION_COLORS: Record<RebaseAction | 'exec', string> = {
  pick:    'var(--feat)',
  reword:  '#3b82f6',
  edit:    '#7a5cd9',
  squash:  '#7a5cd9',
  fixup:   '#a16207',
  drop:    'var(--removed)',
  exec:    'var(--chore)',
};

interface RebaseModalProps {
  plan: RebaseCommitPlan[];
  onto: string;
}

export function InteractiveRebaseModal(props: RebaseModalProps) {
  const [commits, setCommits] = createSignal([...props.plan]);
  const [dragIndex, setDragIndex] = createSignal<number | null>(null);

  function updateAction(index: number, action: RebaseAction) {
    setCommits(c => c.map((r, i) => i === index ? { ...r, action } : r));
  }

  function handleDragStart(i: number) { setDragIndex(i); }
  function handleDragOver(e: DragEvent, i: number) {
    e.preventDefault();
    const di = dragIndex();
    if (di === null || di === i) return;
    setCommits(c => {
      const arr = [...c];
      const [item] = arr.splice(di, 1);
      arr.splice(i, 0, item);
      return arr;
    });
    setDragIndex(i);
  }
  function handleDragEnd() { setDragIndex(null); }

  async function startRebase() {
    await invoke('cmd_rebase_interactive', {
      repoId: getActiveRepo()?.id,
      onto: props.onto,
      plan: commits().map((c, i) => ({ sha: c.sha, action: c.action, order: i })),
    });
    closeModal();
  }

  const actionCounts = () => {
    const map: Partial<Record<RebaseAction, number>> = {};
    for (const c of commits()) map[c.action] = (map[c.action] ?? 0) + 1;
    return Object.entries(map) as [RebaseAction, number][];
  };

  return (
    <ModalFrame
      title="Interactive Rebase"
      subtitle={`${commits().length} commits onto ${props.onto} — drag to reorder`}
      width={840}
      footer={
        <>
          <div class="rebase-summary">
            <For each={actionCounts()}>
              {([action, count]) => (
                <span class="rebase-summary-chip" style={`color:${ACTION_COLORS[action]}`}>
                  ● {count} {action}
                </span>
              )}
            </For>
          </div>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" onClick={startRebase}>Start rebase</button>
        </>
      }
    >
      <div class="rebase-list">
        <For each={commits()}>
          {(commit, i) => (
            <div
              class="rebase-row"
              classList={{ drop: dragIndex() === i() }}
              draggable
              onDragStart={() => handleDragStart(i())}
              onDragOver={e => handleDragOver(e, i())}
              onDragEnd={handleDragEnd}
            >
              <svg class="rebase-grip" width="12" height="16" viewBox="0 0 12 16" fill="none">
                <circle cx="4" cy="4" r="1.2" fill="currentColor"/>
                <circle cx="4" cy="8" r="1.2" fill="currentColor"/>
                <circle cx="4" cy="12" r="1.2" fill="currentColor"/>
                <circle cx="8" cy="4" r="1.2" fill="currentColor"/>
                <circle cx="8" cy="8" r="1.2" fill="currentColor"/>
                <circle cx="8" cy="12" r="1.2" fill="currentColor"/>
              </svg>
              <select
                class="rebase-action-select"
                value={commit.action}
                style={`color:${ACTION_COLORS[commit.action]}`}
                onChange={e => updateAction(i(), e.currentTarget.value as RebaseAction)}
              >
                <For each={Object.keys(ACTION_COLORS) as RebaseAction[]}>
                  {(a) => <option value={a} style={`color:${ACTION_COLORS[a]}`}>{a}</option>}
                </For>
              </select>
              <span
                class="rebase-subject"
                classList={{ dropped: commit.action === 'drop' }}
              >{commit.message}</span>
              <code class="rebase-sha">{commit.sha.slice(0, 7)}</code>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add rebase CSS**

```css
.rebase-list { display: flex; flex-direction: column; gap: 2px; }
.rebase-row {
  display: flex; align-items: center; gap: 10px;
  padding: 6px 8px; border-radius: var(--radius-md);
  background: var(--bg-3); cursor: grab;
  border: 1px solid transparent; transition: background 120ms, border-color 120ms;
}
.rebase-row:hover { background: var(--bg-3); border-color: var(--border); }
.rebase-row.drop  { border: 1px dashed var(--accent); }
.rebase-grip { color: var(--fg-4); flex-shrink: 0; }
.rebase-action-select {
  width: 90px; padding: 3px 6px;
  border-radius: var(--radius-md); border: 1px solid var(--border);
  background: var(--bg-2); font-size: 12px;
  font-family: 'Geist Mono', monospace; cursor: pointer; outline: none;
}
.rebase-subject {
  flex: 1; font-size: 12.5px; color: var(--fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.rebase-subject.dropped { text-decoration: line-through; color: var(--fg-4); }
.rebase-sha {
  font-family: 'Geist Mono', monospace; font-size: 11px;
  color: var(--fg-3); flex-shrink: 0;
}
.rebase-summary {
  display: flex; align-items: center; gap: 12px; flex: 1;
  font-size: 11.5px; font-family: 'Geist Mono', monospace;
}
```

---

### Task 8: AI Settings modal (680px)

**Files:**
- Create: `src/components/modals/AISettings.tsx`

Reference: README §9.3. 4 provider cards; model dropdown; API key; feature toggles; Test Connection.

- [ ] **Step 1: Write AISettings.tsx**

```tsx
import { createSignal, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal, appSettings, updateAppSettings } from '../../stores/appStore';
import type { AIProvider } from '../../stores/appStore';

const PROVIDERS: { id: AIProvider; name: string; color: string; models: string[] }[] = [
  { id: 'anthropic',  name: 'Anthropic',  color: '#d97757',
    models: ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'] },
  { id: 'openai',     name: 'OpenAI',     color: '#1a7f64',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo'] },
  { id: 'openrouter', name: 'OpenRouter', color: '#7a5cd9',
    models: ['meta-llama/llama-3.3-70b-instruct', 'google/gemini-pro'] },
  { id: 'ollama',     name: 'Ollama',     color: '#3b82f6',
    models: ['llama3', 'mistral', 'codellama'] },
];

export function AISettings() {
  const ai = () => appSettings()?.ai;
  const [provider, setProvider] = createSignal<AIProvider>(ai()?.provider ?? 'anthropic');
  const [model,    setModel]    = createSignal(ai()?.model ?? '');
  const [apiKey,   setApiKey]   = createSignal('');
  const [testMsg,  setTestMsg]  = createSignal('');

  const currentProvider = () => PROVIDERS.find(p => p.id === provider())!;

  async function testConnection() {
    setTestMsg('Testing…');
    const start = Date.now();
    try {
      await invoke('cmd_test_ai_connection', { provider: provider(), model: model() });
      setTestMsg(`✓ ${currentProvider().name} reachable · ${Date.now() - start}ms`);
    } catch {
      setTestMsg('✗ Connection failed');
    }
  }

  async function save() {
    if (apiKey()) {
      await invoke('cmd_set_ai_key', { provider: provider(), key: apiKey() });
    }
    await updateAppSettings({ ai: {
      ...ai()!,
      provider: provider(),
      model: model() || currentProvider().models[0],
    }});
    closeModal();
  }

  return (
    <ModalFrame
      title="AI Settings"
      width={680}
      footer={
        <>
          <button class="btn-secondary" style="margin-right:auto" onClick={testConnection}>
            Test connection
          </button>
          <span style="font-size:12px;color:var(--fg-3)">{testMsg()}</span>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" onClick={save}>Save</button>
        </>
      }
    >
      <div style="display:flex;flex-direction:column;gap:16px">
        {/* Provider cards */}
        <div class="ai-provider-grid">
          <For each={PROVIDERS}>
            {(p) => (
              <div
                class="ai-provider-card"
                classList={{ active: provider() === p.id }}
                style={provider() === p.id ? `border-color:${p.color};background:${p.color}1a` : ''}
                onClick={() => { setProvider(p.id); setModel(p.models[0]); }}
              >
                <span class="provider-card-dot" style={`background:${p.color}`} />
                <span class="provider-card-name">{p.name}</span>
                <span class="provider-card-count">{p.models.length} models</span>
              </div>
            )}
          </For>
        </div>

        {/* Model */}
        <div class="modal-form">
          <label class="form-label">Model</label>
          <select class="form-input" value={model()} onChange={e => setModel(e.currentTarget.value)}>
            <For each={currentProvider().models}>
              {(m) => <option value={m}>{m}</option>}
            </For>
          </select>
        </div>

        {/* API key */}
        <div class="modal-form">
          <label class="form-label">
            {provider() === 'ollama' ? 'Base URL' : 'API Key'}
          </label>
          <input
            class="form-input mono"
            type={provider() === 'ollama' ? 'text' : 'password'}
            placeholder={provider() === 'ollama' ? 'http://localhost:11434' : 'sk-…'}
            value={apiKey()}
            onInput={e => setApiKey(e.currentTarget.value)}
          />
          {provider() !== 'ollama' && (
            <p style="font-size:11.5px;color:var(--fg-4);margin:4px 0 0">
              Stored in your OS keychain, never sent anywhere except the provider.
            </p>
          )}
        </div>

        {/* Features */}
        <div class="modal-form">
          <label class="form-label">Features</label>
          {([ ['commitMsg', 'Commit message generation'], ['prSummary', 'PR summary'], ['semanticSearch', 'Semantic search'] ] as [string, string][]).map(([key, label]) => (
            <label class="form-checkbox" style="margin-top:8px">
              <input
                type="checkbox"
                checked={!!(ai()?.features as Record<string, boolean>)[key]}
                onChange={e => {
                  const current = ai();
                  if (!current) return;
                  updateAppSettings({ ai: { ...current, features: { ...current.features, [key]: e.currentTarget.checked } } });
                }}
              />
              {label}
            </label>
          ))}
        </div>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add AI Settings CSS**

```css
.ai-provider-grid {
  display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px;
}
.ai-provider-card {
  display: flex; flex-direction: column; gap: 4px;
  padding: 10px; border-radius: var(--radius-md);
  border: 1px solid var(--border); background: var(--bg-3);
  cursor: pointer; transition: background 120ms, border-color 120ms;
}
.ai-provider-card:hover { border-color: var(--border-strong); }
.ai-provider-card.active {}
.provider-card-dot {
  width: 10px; height: 10px; border-radius: 50%;
}
.provider-card-name { font-size: 12.5px; font-weight: 500; color: var(--fg); }
.provider-card-count { font-size: 11px; color: var(--fg-4); }
```

---

### Task 9: Bisect modal + BisectBanner

**Files:**
- Create: `src/components/modals/Bisect.tsx`
- Create: `src/components/BisectBanner.tsx`

- [ ] **Step 1: Write Bisect.tsx**

```tsx
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo, setBisect } from '../../stores/repoStore';

export function BisectModal() {
  const [good, setGood] = createSignal('');
  const [bad,  setBad]  = createSignal('');

  async function start() {
    await invoke('cmd_bisect_start', { repoId: getActiveRepo()?.id, good: good(), bad: bad() });
    setBisect(prev => ({ ...prev, active: true, good: good(), bad: bad() }));
    closeModal();
  }

  return (
    <ModalFrame
      title="Git Bisect"
      subtitle="Binary search your history for a regression"
      width={520}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!good() || !bad()} onClick={start}>Start bisect</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Known-good commit (SHA or ref)</label>
        <input class="form-input mono" placeholder="abc1234" value={good()} onInput={e => setGood(e.currentTarget.value)} />
        <label class="form-label" style="margin-top:12px">Known-bad commit (SHA or ref)</label>
        <input class="form-input mono" placeholder="def5678" value={bad()} onInput={e => setBad(e.currentTarget.value)} />
        <div class="bisect-tip">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 3v5M7 10v1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M7 1.5l5.5 9.5H1.5L7 1.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>
          Git will checkout commits between good and bad. Mark each as good or bad until the regression commit is found.
        </div>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Write BisectBanner.tsx**

```tsx
import { Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { bisect, setBisect, getActiveRepo } from '../stores/repoStore';

export function BisectBanner() {
  return (
    <Show when={bisect().active}>
      <div class="bisect-banner">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 3v4M7 9v1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M7 1.5l5.5 9.5H1.5L7 1.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>
        <span class="bisect-title">Bisecting</span>
        <span class="bisect-meta">≈ {bisect().remaining} steps left · testing {bisect().current.slice(0, 7)}</span>
        <div class="bisect-progress">
          <div
            class="bisect-progress-fill"
            style={`width:${bisect().total ? (1 - bisect().remaining / bisect().total) * 100 : 0}%`}
          />
        </div>
        <button class="btn-feat" onClick={() => invoke('cmd_bisect_good', { repoId: getActiveRepo()?.id })}>Good</button>
        <button class="btn-bad"  onClick={() => invoke('cmd_bisect_bad',  { repoId: getActiveRepo()?.id })}>Bad</button>
        <button class="btn-secondary" style="padding:4px 10px;font-size:12px"
          onClick={() => invoke('cmd_bisect_skip', { repoId: getActiveRepo()?.id })}>Skip</button>
        <button class="btn-danger"
          onClick={async () => { await invoke('cmd_bisect_abort', { repoId: getActiveRepo()?.id }); setBisect(b => ({ ...b, active: false })); }}>
          Abort
        </button>
      </div>
    </Show>
  );
}
```

- [ ] **Step 3: Add Bisect CSS**

```css
.bisect-tip {
  display: flex; align-items: flex-start; gap: 8px;
  margin-top: 12px; padding: 10px; border-radius: var(--radius-md);
  background: var(--bg-3); color: var(--fg-2); font-size: 12px; line-height: 1.5;
}
.bisect-tip svg { color: #a16207; flex-shrink: 0; margin-top: 1px; }

.bisect-banner {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 14px;
  background: linear-gradient(to right, var(--accent-soft), transparent);
  border-bottom: 1px solid var(--accent-soft-2);
  flex-shrink: 0;
}
.bisect-title { font-size: 12.5px; font-weight: 500; color: var(--accent-2); flex-shrink: 0; }
.bisect-meta  { font-family: 'Geist Mono', monospace; font-size: 11.5px; color: var(--fg-3); flex-shrink: 0; }
.bisect-progress {
  flex: 1; height: 4px; border-radius: 2px; background: var(--bg-3); overflow: hidden;
}
.bisect-progress-fill {
  height: 100%; background: var(--accent); border-radius: 2px; transition: width 400ms;
}
.btn-feat {
  padding: 4px 10px; border-radius: var(--radius-md); border: none;
  background: var(--feat); color: white; font-size: 12px; cursor: pointer; flex-shrink: 0;
}
.btn-bad {
  padding: 4px 10px; border-radius: var(--radius-md); border: none;
  background: var(--removed); color: white; font-size: 12px; cursor: pointer; flex-shrink: 0;
}
```

---

### Task 10: PR slide-over (540px)

**Files:**
- Modify: `src/components/PRPanel.tsx`

Reference: README §8 PR slide-over. Slides in from right, 540px, `gitsu-slideover` animation.

- [ ] **Step 1: Rewrite PRPanel**

```tsx
import { createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { setPrPanelOpen } from '../stores/appStore';
import type { PRDTO } from '../types';

interface PRPanelProps { repoId: string | null }

const STATE_COLORS = {
  open:   'var(--feat)',
  merged: '#7a5cd9',
  closed: 'var(--removed)',
};

export function PRPanel(props: PRPanelProps) {
  const [prs] = createResource(() => props.repoId, async (id) => {
    return invoke<PRDTO[]>('cmd_list_prs', { repoId: id }).catch(() => []);
  });

  return (
    <>
      {/* Backdrop */}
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
                <span class="pr-state-dot" style={`background:${STATE_COLORS[pr.state]}`} />
                <div class="pr-row-body">
                  <div class="pr-row-meta">
                    <code class="pr-num">#{pr.number}</code>
                    <span class="pr-title">{pr.title}</span>
                  </div>
                  <div class="pr-row-branches">
                    <code>{pr.branch}</code>
                    <span>→</span>
                    <code>{pr.base}</code>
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
```

- [ ] **Step 2: Add PR slide-over CSS**

```css
.pr-backdrop {
  position: fixed; inset: 0; z-index: 400;
  background: rgba(20,15,10,0.2);
}
.pr-slideover {
  position: fixed; top: 0; right: 0; bottom: 0;
  width: 540px; z-index: 401;
  background: var(--bg-2); border-left: 1px solid var(--border);
  display: flex; flex-direction: column;
  animation: gitsu-slideover 260ms cubic-bezier(.2,.7,.3,1) both;
  box-shadow: var(--shadow-lg);
}
.pr-header {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 16px; border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.pr-header-title { font-size: 14px; font-weight: 600; color: var(--fg); flex: 1; }
.pr-body {
  flex: 1; overflow-y: auto;
  scrollbar-width: thin; scrollbar-color: var(--border) transparent;
}
.pr-row {
  display: flex; align-items: flex-start; gap: 10px;
  padding: 10px 16px; border-bottom: 1px solid var(--border);
  cursor: pointer; transition: background 120ms;
}
.pr-row:hover { background: var(--bg-3); }
.pr-state-dot {
  width: 9px; height: 9px; border-radius: 50%;
  flex-shrink: 0; margin-top: 4px;
}
.pr-row-body { flex: 1; min-width: 0; }
.pr-row-meta { display: flex; align-items: center; gap: 8px; }
.pr-num { font-family: 'Geist Mono', monospace; font-size: 11.5px; color: var(--fg-3); }
.pr-title { font-size: 12.5px; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.pr-row-branches {
  display: flex; gap: 6px; margin-top: 3px;
  font-family: 'Geist Mono', monospace; font-size: 10.5px; color: var(--fg-4);
}
```

---

### Task 11: IntegratedTerminal.tsx — xterm.js panel

**Files:**
- Modify: `src/components/IntegratedTerminal.tsx`

Reference: README §7. Dark inside light. `xterm` + `xterm-addon-fit` already installed.

- [ ] **Step 1: Rewrite IntegratedTerminal**

```tsx
import { onMount, onCleanup, createEffect } from 'solid-js';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getActiveRepo } from '../stores/repoStore';

export function IntegratedTerminal() {
  let containerRef: HTMLDivElement;
  let term: Terminal;
  let fitAddon: FitAddon;
  let unlisten: (() => void) | null = null;

  onMount(async () => {
    term = new Terminal({
      theme: {
        background:  '#1a1714',
        foreground:  '#f0eee9',
        cursor:      '#f0eee9',
        black:       '#231f1a',
        brightBlack: '#5a5450',
      },
      fontFamily: "'Geist Mono', monospace",
      fontSize:   13,
      lineHeight: 1.5,
      cursorBlink: true,
    });

    fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef);
    fitAddon.fit();

    // Start PTY
    try {
      await invoke('cmd_start_pty', {
        repoId: getActiveRepo()?.id,
        cols: term.cols,
        rows: term.rows,
      });
    } catch {}

    // Forward PTY output to terminal
    unlisten = await listen<string>('pty-output', (e) => {
      term.write(e.payload);
    });

    // Forward keypresses to PTY
    term.onData(data => {
      invoke('cmd_write_pty', { data });
    });

    term.onResize(({ cols, rows }) => {
      invoke('cmd_resize_pty', { cols, rows });
    });

    const observer = new ResizeObserver(() => fitAddon.fit());
    observer.observe(containerRef);
    onCleanup(() => { observer.disconnect(); unlisten?.(); term.dispose(); });
  });

  return (
    <div class="terminal-panel">
      <div class="terminal-tab-strip">
        <span class="terminal-tab active">Terminal</span>
        <button class="terminal-new-tab">+</button>
      </div>
      <div class="terminal-body" ref={el => containerRef = el} />
    </div>
  );
}
```

- [ ] **Step 2: Add terminal CSS**

```css
.terminal-panel {
  height: 280px;
  display: flex;
  flex-direction: column;
  background: #1a1714;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}
.terminal-tab-strip {
  display: flex;
  align-items: center;
  height: 32px;
  background: #231f1a;
  border-bottom: 1px solid rgba(255,255,255,0.06);
  padding: 0 8px;
  gap: 2px;
}
.terminal-tab {
  padding: 4px 10px;
  font-size: 12px;
  color: #8a8278;
  cursor: pointer;
  border-radius: var(--radius-md);
}
.terminal-tab.active {
  color: #f0eee9;
  border-top: 2px solid var(--accent);
}
.terminal-new-tab {
  width: 22px; height: 22px;
  border: none; background: transparent; color: #5a5450;
  cursor: pointer; font-size: 16px; margin-left: auto;
  display: flex; align-items: center; justify-content: center;
}
.terminal-new-tab:hover { color: #8a8278; }
.terminal-body { flex: 1; overflow: hidden; padding: 4px; }
.terminal-body .xterm { height: 100%; }
```

---

### Task 12: Wire BisectBanner + register all modals

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: Import BisectBanner and new modals in App.tsx**

```tsx
import { BisectBanner } from './components/BisectBanner';
import { NewBranch }    from './components/modals/NewBranch';
import { Stash }        from './components/modals/Stash';
import { SemanticSearch } from './components/modals/SemanticSearch';
import { BisectModal }  from './components/modals/Bisect';
import { AISettings }   from './components/modals/AISettings';
import { InteractiveRebaseModal } from './components/InteractiveRebaseModal';
```

- [ ] **Step 2: Replace bisect-slot with BisectBanner and add modal Show blocks**

In the App.tsx return, replace `<div class="bisect-slot" />` with `<BisectBanner />`.

Add new `<Show>` blocks for each new modal:

```tsx
<Show when={activeModal()?.name === 'new-branch'}>
  <NewBranch />
</Show>
<Show when={activeModal()?.name === 'stash'}>
  <Stash />
</Show>
<Show when={activeModal()?.name === 'search'}>
  <SemanticSearch />
</Show>
<Show when={activeModal()?.name === 'bisect'}>
  <BisectModal />
</Show>
<Show when={activeModal()?.name === 'ai-settings'}>
  <AISettings />
</Show>
```

- [ ] **Step 3: Run tsc**

```powershell
npx tsc --noEmit 2>&1 | Select-Object -First 40
```

---

### Task 13: Conflict Resolver modal (1140px, 86vh)

**Files:**
- Modify: `src/components/ConflictResolver.tsx` → wrap in ModalFrame

Reference: README §9.2. 260px file list / 1fr hunks. 3-column diff (Ours/Base/Theirs). Per-hunk resolution chips.

- [ ] **Step 1: Rewrite ConflictResolver.tsx**

```tsx
import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal } from '../stores/appStore';
import { getActiveRepo } from '../stores/repoStore';
import type { ConflictFile } from '../types';

type Resolution = 'ours' | 'theirs' | 'both' | 'manual' | null;

export function ConflictResolver() {
  const [files,       setFiles]       = createSignal<ConflictFile[]>([]);
  const [activeFile,  setActiveFile]  = createSignal<string | null>(null);
  const [resolutions, setResolutions] = createSignal<Record<string, Record<number, Resolution>>>({});

  // Load conflict files on mount
  invoke<ConflictFile[]>('cmd_list_conflicts', { repoId: getActiveRepo()?.id })
    .then(f => { setFiles(f); if (f.length) setActiveFile(f[0].path); })
    .catch(() => {});

  function setHunkResolution(path: string, hunkIndex: number, res: Resolution) {
    setResolutions(prev => ({
      ...prev,
      [path]: { ...(prev[path] ?? {}), [hunkIndex]: res },
    }));
  }

  const activeConflict = () => files().find(f => f.path === activeFile());
  const unresolvedCount = () => {
    let n = 0;
    for (const f of files()) {
      const res = resolutions()[f.path] ?? {};
      // Each file counts as 1 conflict unit for simplicity
      if (!Object.values(res).some(v => v !== null)) n++;
    }
    return n;
  };

  async function continueMerge() {
    // Apply all resolutions then continue
    await invoke('cmd_conflict_continue', { repoId: getActiveRepo()?.id });
    closeModal();
  }

  async function abortMerge() {
    await invoke('cmd_conflict_abort', { repoId: getActiveRepo()?.id });
    closeModal();
  }

  const CHIPS: { label: string; value: Resolution }[] = [
    { label: 'Ours',   value: 'ours' },
    { label: 'Theirs', value: 'theirs' },
    { label: 'Both',   value: 'both' },
    { label: 'Manual', value: 'manual' },
  ];

  return (
    <ModalFrame
      title="Resolve Conflicts"
      subtitle="Choose Ours, Theirs, Both, or edit manually for each hunk"
      width="1140px"
      footer={
        <>
          <button class="btn-danger" onClick={abortMerge}>Abort merge</button>
          <div style="flex:1;font-size:12px;color:var(--fg-3)">
            {unresolvedCount() > 0
              ? <span style="color:var(--removed)">{unresolvedCount()} unresolved · cannot continue</span>
              : <span style="color:var(--feat)">All conflicts resolved</span>}
          </div>
          <button class="btn-primary" disabled={unresolvedCount() > 0} onClick={continueMerge}>
            Continue merge
          </button>
        </>
      }
    >
      <div class="conflict-resolver">
        {/* File list */}
        <div class="conflict-file-list">
          <For each={files()}>
            {(f) => {
              const res = () => resolutions()[f.path] ?? {};
              const resolved = () => Object.values(res()).some(v => v !== null);
              return (
                <div
                  class="conflict-file-row"
                  classList={{ active: activeFile() === f.path }}
                  onClick={() => setActiveFile(f.path)}
                >
                  <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
                    <Show when={resolved()}>
                      <path d="M2.5 6.5l2.5 2.5 5-5" stroke="var(--feat)" stroke-width="1.3" stroke-linecap="round"/>
                    </Show>
                    <Show when={!resolved()}>
                      <path d="M6.5 3v4M6.5 9v1" stroke="var(--removed)" stroke-width="1.3" stroke-linecap="round"/>
                    </Show>
                  </svg>
                  <span class="conflict-file-name">{f.path.split('/').pop()}</span>
                </div>
              );
            }}
          </For>
        </div>

        {/* Hunk editor */}
        <div class="conflict-hunks">
          <Show when={activeConflict()}>
            {/* Single hunk card for the whole file */}
            <div class="conflict-hunk-card">
              <div class="conflict-hunk-header">
                <span class="conflict-hunk-label">Hunk 1</span>
                <div class="conflict-chips">
                  <For each={CHIPS}>
                    {(chip) => (
                      <button
                        class="conflict-chip"
                        classList={{ active: resolutions()[activeFile()!]?.[0] === chip.value }}
                        onClick={() => setHunkResolution(activeFile()!, 0, chip.value)}
                      >
                        {chip.label}
                      </button>
                    )}
                  </For>
                </div>
              </div>
              <div class="conflict-three-pane">
                <div class="conflict-pane">
                  <div class="conflict-pane-header" style="color:var(--feat)">Ours · {getActiveRepo()?.branch}</div>
                  <pre class="conflict-pane-code">{activeConflict()!.ours}</pre>
                </div>
                <div class="conflict-pane" style="border-left:1px solid var(--border);border-right:1px solid var(--border)">
                  <div class="conflict-pane-header" style="color:var(--fg-3)">Base</div>
                  <pre class="conflict-pane-code">{activeConflict()!.base ?? ''}</pre>
                </div>
                <div class="conflict-pane">
                  <div class="conflict-pane-header" style="color:#7a5cd9">Theirs</div>
                  <pre class="conflict-pane-code">{activeConflict()!.theirs}</pre>
                </div>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add Conflict Resolver CSS**

```css
.conflict-resolver {
  display: grid; grid-template-columns: 260px 1fr;
  height: 70vh; overflow: hidden;
}
.conflict-file-list {
  border-right: 1px solid var(--border);
  overflow-y: auto;
}
.conflict-file-row {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 12px; cursor: pointer;
  transition: background 120ms;
  border-bottom: 1px solid var(--border);
}
.conflict-file-row:hover  { background: var(--bg-3); }
.conflict-file-row.active { background: var(--accent-soft); }
.conflict-file-name { font-family: 'Geist Mono', monospace; font-size: 12px; color: var(--fg-2); }

.conflict-hunks { overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 12px; }
.conflict-hunk-card {
  border: 1px solid var(--border); border-radius: var(--radius-md); overflow: hidden;
}
.conflict-hunk-header {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 12px; background: var(--bg-2); border-bottom: 1px solid var(--border);
}
.conflict-hunk-label { font-family: 'Geist Mono', monospace; font-size: 11.5px; color: var(--fg-3); flex: 1; }
.conflict-chips { display: flex; gap: 6px; }
.conflict-chip {
  padding: 3px 10px; border-radius: var(--radius-md);
  border: 1px solid var(--border); background: var(--bg-3); color: var(--fg-2);
  font-size: 12px; cursor: pointer; transition: background 120ms, border-color 120ms;
}
.conflict-chip:hover  { background: var(--accent-soft); }
.conflict-chip.active { background: var(--accent-soft); color: var(--accent-2); border-color: var(--accent-soft-2); }

.conflict-three-pane { display: grid; grid-template-columns: 1fr 1fr 1fr; }
.conflict-pane { overflow: auto; }
.conflict-pane-header {
  font-size: 11px; padding: 4px 8px;
  background: var(--bg-2); border-bottom: 1px solid var(--border);
  font-family: 'Geist Mono', monospace;
}
.conflict-pane-code {
  font-family: 'Geist Mono', monospace; font-size: 11px;
  color: var(--fg-2); padding: 8px; margin: 0;
  white-space: pre; overflow-x: auto;
  line-height: 20px;
}
```

- [ ] **Step 3: Register in App.tsx**

```tsx
import { ConflictResolver } from './components/ConflictResolver';
// In the modal Show blocks:
<Show when={activeModal()?.name === 'conflicts'}>
  <ConflictResolver />
</Show>
```

---

### Task 14: Settings modal (820px, 80vh)

**Files:**
- Modify: `src/components/SettingsPanel.tsx` → wrap in ModalFrame + add all 6 nav tabs

Reference: README §9.10. Left nav 180px. Tabs: General / Appearance / AI / Authentication / Git profiles / Shortcuts.

- [ ] **Step 1: Rewrite SettingsPanel**

```tsx
import { createSignal, For, Show } from 'solid-js';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal, appSettings, updateAppSettings } from '../stores/appStore';
import type { Theme, Density } from '../stores/appStore';

type Tab = 'general' | 'appearance' | 'ai' | 'auth' | 'profiles' | 'shortcuts';

const TABS: { id: Tab; label: string }[] = [
  { id: 'general',    label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'ai',         label: 'AI' },
  { id: 'auth',       label: 'Authentication' },
  { id: 'profiles',   label: 'Git profiles' },
  { id: 'shortcuts',  label: 'Shortcuts' },
];

const ACCENTS = ['#d97757', '#7a5cd9', '#2b7a3d', '#3b82f6', '#5a6470'];

const SHORTCUTS = [
  { action: 'Open repo',          kbd: '⌘O' },
  { action: 'New branch',         kbd: '⌘B' },
  { action: 'Fetch',              kbd: '⌘⇧F' },
  { action: 'Pull',               kbd: '⌘⇧P' },
  { action: 'Push',               kbd: '⌘⇧U' },
  { action: 'Toggle terminal',    kbd: '⌘`' },
  { action: 'Search / Ask AI',    kbd: '⌘P' },
  { action: 'Settings',           kbd: '⌘,' },
  { action: 'Toggle blame',       kbd: '⌘⇧B' },
  { action: 'Undo',               kbd: '⌘Z' },
  { action: 'Redo',               kbd: '⌘⇧Z' },
];

export function SettingsPanel() {
  const [activeTab, setActiveTab] = createSignal<Tab>('appearance');
  const s = appSettings;

  return (
    <ModalFrame title="Settings" width="820px" footer={
      <button class="btn-primary" onClick={closeModal}>Done</button>
    }>
      <div class="settings-layout">
        {/* Nav */}
        <nav class="settings-nav">
          <For each={TABS}>
            {(tab) => (
              <button
                class="settings-nav-item"
                classList={{ active: activeTab() === tab.id }}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            )}
          </For>
        </nav>

        {/* Content */}
        <div class="settings-content">
          <Show when={activeTab() === 'appearance'}>
            <div class="settings-section">
              <h3 class="settings-section-title">Theme</h3>
              <div class="theme-cards">
                {(['dark', 'light', 'system'] as Theme[]).map(t => (
                  <button
                    class="theme-card"
                    classList={{ active: s()?.theme === t }}
                    onClick={() => updateAppSettings({ theme: t })}
                  >
                    <div class="theme-card-preview" data-theme={t} />
                    <span>{t.charAt(0).toUpperCase() + t.slice(1)}</span>
                  </button>
                ))}
              </div>

              <h3 class="settings-section-title" style="margin-top:20px">Density</h3>
              <div class="filter-scope">
                {(['compact', 'regular', 'comfy'] as Density[]).map(d => (
                  <button
                    class="scope-btn"
                    classList={{ active: s()?.density === d }}
                    onClick={() => updateAppSettings({ density: d })}
                  >{d}</button>
                ))}
              </div>

              <h3 class="settings-section-title" style="margin-top:20px">Accent color</h3>
              <div class="accent-swatches">
                <For each={ACCENTS}>
                  {(color) => (
                    <button
                      class="accent-swatch"
                      style={`background:${color}`}
                      classList={{ active: s()?.accent === color }}
                      onClick={() => updateAppSettings({ accent: color })}
                    />
                  )}
                </For>
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'shortcuts'}>
            <div class="shortcuts-grid">
              <For each={SHORTCUTS}>
                {(item) => (
                  <div class="shortcut-row">
                    <span class="shortcut-action">{item.action}</span>
                    <kbd class="shortcut-kbd">{item.kbd}</kbd>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={activeTab() === 'general'}>
            <div class="settings-section modal-form">
              <label class="form-label">Author name</label>
              <input class="form-input" value={s()?.author_name ?? ''} onInput={e => updateAppSettings({ author_name: e.currentTarget.value })} />
              <label class="form-label" style="margin-top:12px">Author email</label>
              <input class="form-input" value={s()?.author_email ?? ''} onInput={e => updateAppSettings({ author_email: e.currentTarget.value })} />
              <label class="form-label" style="margin-top:12px">Default branch</label>
              <input class="form-input mono" value={s()?.default_branch ?? 'main'} onInput={e => updateAppSettings({ default_branch: e.currentTarget.value })} />
            </div>
          </Show>
        </div>
      </div>
    </ModalFrame>
  );
}
```

- [ ] **Step 2: Add Settings CSS**

```css
.settings-layout { display: grid; grid-template-columns: 180px 1fr; gap: 0; min-height: 400px; }
.settings-nav {
  border-right: 1px solid var(--border);
  padding: 8px;
  display: flex; flex-direction: column; gap: 2px;
}
.settings-nav-item {
  padding: 7px 10px; border-radius: var(--radius-md);
  border: none; background: transparent; color: var(--fg-2);
  font-size: 13px; font-family: 'Geist', sans-serif;
  text-align: left; cursor: pointer; transition: background 120ms;
}
.settings-nav-item:hover  { background: var(--bg-3); }
.settings-nav-item.active { background: var(--accent-soft); color: var(--accent-2); font-weight: 500; }

.settings-content { padding: 0 16px; overflow-y: auto; }
.settings-section { display: flex; flex-direction: column; gap: 8px; }
.settings-section-title { font-size: 12px; font-weight: 600; color: var(--fg-3); margin: 0; }

.theme-cards { display: flex; gap: 10px; }
.theme-card {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 8px; border-radius: var(--radius-md);
  border: 1px solid var(--border); background: var(--bg-3);
  cursor: pointer; transition: border-color 120ms;
  font-size: 12px; color: var(--fg-2);
}
.theme-card:hover  { border-color: var(--border-strong); }
.theme-card.active { border-color: var(--accent); background: var(--accent-soft); }
.theme-card-preview {
  width: 80px; height: 50px; border-radius: var(--radius-sm);
  background: var(--bg); border: 1px solid var(--border);
}
.theme-card-preview[data-theme=light] { background: #fbfaf7; border-color: rgba(40,30,20,0.1); }
.theme-card-preview[data-theme=dark]  { background: #1a1714; border-color: rgba(255,255,255,0.08); }

.accent-swatches { display: flex; gap: 8px; }
.accent-swatch {
  width: 24px; height: 24px; border-radius: 50%;
  border: 2px solid transparent; cursor: pointer;
  transition: border-color 120ms, transform 80ms;
}
.accent-swatch:hover  { transform: scale(1.15); }
.accent-swatch.active { border-color: white; outline: 2px solid var(--accent); outline-offset: 2px; }

.shortcuts-grid { display: flex; flex-direction: column; gap: 2px; }
.shortcut-row {
  display: flex; align-items: center; justify-content: space-between;
  padding: 6px 8px; border-radius: var(--radius-sm);
}
.shortcut-row:nth-child(odd) { background: var(--bg-3); }
.shortcut-action { font-size: 12.5px; color: var(--fg-2); }
.shortcut-kbd {
  font-family: 'Geist Mono', monospace; font-size: 11.5px;
  background: var(--bg-2); color: var(--fg-3);
  padding: 2px 6px; border-radius: var(--radius-sm);
  border: 1px solid var(--border);
}
```

- [ ] **Step 3: Register in App.tsx**

```tsx
import { SettingsPanel } from './components/SettingsPanel';
// Add:
<Show when={activeModal()?.name === 'settings'}>
  <SettingsPanel />
</Show>
```

---

### Task 15: Update FEATURES.md and commit

- [ ] **Step 1: Update FEATURES.md**

```markdown
- ✅ G4 Overlays: ModalFrame, NewBranch, Stash, CommitDetails, RepoPicker, SemanticSearch, InteractiveRebase, AISettings, Bisect modal + Banner, PR slide-over, xterm.js terminal — 2026-05-18
```

- [ ] **Step 2: Commit**

```powershell
rtk git add src/components/modals/ src/components/BisectBanner.tsx `
  src/components/PRPanel.tsx src/components/IntegratedTerminal.tsx `
  src/components/InteractiveRebaseModal.tsx src/App.tsx FEATURES.md
rtk git commit -m "feat(g4): modals, PR panel, bisect banner, terminal"
```
