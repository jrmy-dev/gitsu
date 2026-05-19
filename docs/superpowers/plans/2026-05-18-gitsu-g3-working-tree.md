# Gitsu Refined — G3: Working Tree

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the diff viewer (CodeMirror 6, inline/split/blame), staging panel (drop zones, file rows), and commit composer (Conventional/Gitmoji/Freeform tabs + AI streaming).

**Architecture:** `Diff.tsx` owns the CodeMirror 6 editor instances. `Staging.tsx` owns the file lists with DnD drop targets. `Composer.tsx` is a new component extracted from App.tsx — it handles all commit template logic and AI streaming via Tauri event channel.

**Tech Stack:** SolidJS, CodeMirror 6 (`@codemirror/*` already installed), Tauri event channel for AI streaming

**Prerequisites:** P0 Foundation plan completed and merged to main.

---

### Task 1: Diff.tsx — CodeMirror 6 diff viewer

**Files:**
- Modify: `src/components/Diff.tsx`

Reference: README §5c Diff viewer. CodeMirror packages already installed: `@codemirror/view`, `@codemirror/state`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/theme-one-dark`.

- [ ] **Step 1: Create CodeMirror diff setup helpers**

At top of `Diff.tsx`:

```tsx
import {
  EditorView, ViewPlugin, Decoration, DecorationSet,
  ViewUpdate, lineNumbers, highlightActiveLineGutter,
  keymap
} from '@codemirror/view';
import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { defaultKeymap } from '@codemirror/commands';
import type { HunkDTO, LineDTO, BlameLineDTO } from '../types';

// ── Theme — matches Gitsu dark ─────────────────────────────────────────────────

const gitsuTheme = EditorView.theme({
  '&': {
    background: 'transparent',
    color: 'var(--fg-2)',
    fontFamily: "'Geist Mono', monospace",
    fontSize: '11.5px',
  },
  '.cm-scroller': { overflow: 'auto', lineHeight: '20px' },
  '.cm-gutters': {
    background: 'var(--bg)',
    border: 'none',
    borderRight: '1px solid var(--border)',
    color: 'var(--fg-4)',
    minWidth: '44px',
    fontSize: '11px',
    fontFamily: "'Geist Mono', monospace",
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px', textAlign: 'right' },
  '.cm-line': { padding: '0 8px' },
  '.cm-activeLine': { background: 'transparent' },
  '.line-add': { background: 'rgba(43,122,61,0.15)', color: 'var(--added)' },
  '.line-del': { background: 'rgba(201,62,62,0.15)', color: 'var(--removed)' },
}, { dark: true });

// ── Line decoration ────────────────────────────────────────────────────────────

const addMark = Decoration.line({ class: 'line-add' });
const delMark = Decoration.line({ class: 'line-del' });

function buildDecorations(view: EditorView, lines: LineDTO[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (let i = 0; i < lines.length; i++) {
    const kind = lines[i]?.kind;
    if (kind === 'add' || kind === 'del') {
      const line = view.state.doc.line(i + 1);
      if (kind === 'add') builder.add(line.from, line.from, addMark);
      else                builder.add(line.from, line.from, delMark);
    }
  }
  return builder.finish();
}

function diffDecorationPlugin(lines: LineDTO[]) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = buildDecorations(view, lines); }
      update(update: ViewUpdate) {
        if (update.docChanged) this.decorations = buildDecorations(update.view, lines);
      }
    },
    { decorations: v => v.decorations }
  );
}

// ── Build doc text from lines ──────────────────────────────────────────────────

function hunksToText(hunks: HunkDTO[]): { text: string; lines: LineDTO[] } {
  const allLines: LineDTO[] = [];
  for (const hunk of hunks) {
    allLines.push(...hunk.lines);
  }
  return {
    text: allLines.map(l => l.content).join('\n'),
    lines: allLines,
  };
}
```

- [ ] **Step 2: Main Diff component**

```tsx
import { createSignal, createEffect, onCleanup, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { diffMode, setDiffMode, blameOn, setBlameOn, selectedFilePath } from '../stores/repoStore';
import type { HunkDTO, BlameLineDTO, FileChangeDTO } from '../types';

interface DiffProps {
  repoId:      string | null;
  selectedSha: string | null;
}

export function Diff(props: DiffProps) {
  const [hunks,    setHunks]    = createSignal<HunkDTO[]>([]);
  const [files,    setFiles]    = createSignal<FileChangeDTO[]>([]);
  const [activeFile, setActiveFile] = createSignal<string | null>(null);
  const [blameData,  setBlameData]  = createSignal<BlameLineDTO[]>([]);

  let editorRef: HTMLDivElement;
  let editorView: EditorView | null = null;

  // Load files changed in selected commit
  createEffect(async () => {
    const id  = props.repoId;
    const sha = props.selectedSha;
    if (!id || !sha) { setFiles([]); setHunks([]); return; }
    try {
      const changed = await invoke<FileChangeDTO[]>('cmd_get_commit_files', { repoId: id, sha });
      setFiles(changed);
      if (changed.length > 0 && !activeFile()) setActiveFile(changed[0].path);
    } catch {}
  });

  // Load diff for active file
  createEffect(async () => {
    const id   = props.repoId;
    const sha  = props.selectedSha;
    const file = activeFile();
    if (!id || !sha || !file) { setHunks([]); return; }
    try {
      const h = await invoke<HunkDTO[]>('cmd_get_diff', { repoId: id, sha, path: file });
      setHunks(h);
    } catch (e: any) {
      if (/revspec|not found|Object not found/.test(e?.message ?? '')) setHunks([]);
    }
  });

  // Load blame when toggled
  createEffect(async () => {
    if (!blameOn()) { setBlameData([]); return; }
    const id = props.repoId; const file = activeFile(); const sha = props.selectedSha;
    if (!id || !file || !sha) return;
    try {
      const b = await invoke<BlameLineDTO[]>('cmd_blame', { repoId: id, sha, path: file });
      setBlameData(b);
    } catch {}
  });

  // Mount CodeMirror
  createEffect(() => {
    const hunkData = hunks();
    if (!editorRef || !hunkData.length) return;

    editorView?.destroy();

    const { text, lines } = hunksToText(hunkData);

    editorView = new EditorView({
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          lineNumbers(),
          gitsuTheme,
          diffDecorationPlugin(lines),
          keymap.of(defaultKeymap),
        ],
      }),
      parent: editorRef,
    });
  });

  onCleanup(() => editorView?.destroy());

  return (
    <div class="diff-viewer">
      {/* File tabs */}
      <div class="diff-tabs">
        <For each={files()}>
          {(f) => (
            <button
              class="diff-tab"
              classList={{ active: activeFile() === f.path }}
              onClick={() => setActiveFile(f.path)}
            >
              <span class="diff-tab-name">{f.path.split('/').pop()}</span>
              <span class="diff-tab-adds">+{f.additions}</span>
              <span class="diff-tab-dels">−{f.deletions}</span>
            </button>
          )}
        </For>

        {/* Right toolbar */}
        <div class="diff-toolbar-right">
          <button class="diff-tool-btn" onClick={() => invoke('cmd_stage_file', { repoId: props.repoId, path: activeFile() })}>
            Stage
          </button>
          <div class="diff-seg">
            <button class="diff-seg-btn" classList={{ active: diffMode() === 'inline' }} onClick={() => setDiffMode('inline')}>Inline</button>
            <button class="diff-seg-btn" classList={{ active: diffMode() === 'split'  }} onClick={() => setDiffMode('split')}>Split</button>
          </div>
          <button
            class="diff-tool-btn"
            classList={{ active: blameOn() }}
            onClick={() => setBlameOn(v => !v)}
            title="Toggle blame (⌘⇧B)"
          >Blame</button>
        </div>
      </div>

      {/* Hunks */}
      <div class="diff-body">
        <Show when={diffMode() === 'inline'}>
          <For each={hunks()}>
            {(hunk, hi) => (
              <div class="diff-hunk">
                <div class="diff-hunk-header">
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
                  <span class="diff-hunk-at">{hunk.header}</span>
                  <button
                    class="diff-stage-hunk"
                    classList={{ staged: hunk.staged }}
                    onClick={() => invoke('cmd_stage_hunk', {
                      repoId: props.repoId,
                      path: activeFile(),
                      hunkIndex: hi(),
                    })}
                  >
                    {hunk.staged ? '✓ Hunk staged' : 'Stage hunk'}
                  </button>
                </div>
                <div class="diff-hunk-lines" ref={el => editorRef = el} />
              </div>
            )}
          </For>
        </Show>

        {/* Split mode — two editors side by side */}
        <Show when={diffMode() === 'split'}>
          <div class="diff-split">
            <div class="diff-split-pane">
              <div class="diff-split-label">Deletions</div>
              {/* CodeMirror for deletions rendered here */}
            </div>
            <div class="diff-split-divider" />
            <div class="diff-split-pane">
              <div class="diff-split-label">Additions</div>
              {/* CodeMirror for additions rendered here */}
            </div>
          </div>
        </Show>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Add Diff CSS**

```css
/* ── Diff viewer ─────────────────────────────────────────────────────────── */
.diff-viewer {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-top: 1px solid var(--border);
}

.diff-tabs {
  display: flex;
  align-items: center;
  background: var(--bg-2);
  border-bottom: 1px solid var(--border);
  padding: 0 6px;
  flex-shrink: 0;
  min-height: 34px;
  overflow-x: auto;
  scrollbar-width: none;
}
.diff-tabs::-webkit-scrollbar { display: none; }

.diff-tab {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border: none;
  background: transparent;
  color: var(--fg-3);
  font-size: 12px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  border-radius: var(--radius-md);
  flex-shrink: 0;
  transition: background 120ms;
}
.diff-tab:hover  { background: var(--bg-3); color: var(--fg-2); }
.diff-tab.active { background: var(--bg); color: var(--fg); }
.diff-tab-name { font-size: 12px; }
.diff-tab-adds { font-size: 11px; color: var(--added); font-family: 'Geist Mono', monospace; }
.diff-tab-dels { font-size: 11px; color: var(--removed); font-family: 'Geist Mono', monospace; }

.diff-toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding-left: 8px;
  flex-shrink: 0;
}
.diff-tool-btn {
  padding: 3px 8px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-2);
  color: var(--fg-2);
  font-size: 11.5px;
  cursor: pointer;
  transition: background 120ms;
}
.diff-tool-btn:hover  { background: var(--bg-3); }
.diff-tool-btn.active { background: var(--accent-soft); color: var(--accent-2); border-color: var(--accent-soft-2); }

.diff-seg {
  display: flex;
  background: var(--bg-3);
  border-radius: var(--radius-md);
  padding: 2px;
  gap: 1px;
}
.diff-seg-btn {
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--fg-3);
  font-size: 11.5px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  transition: background 120ms;
}
.diff-seg-btn.active { background: var(--bg-2); color: var(--fg); box-shadow: var(--shadow-sm); }

.diff-body {
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

.diff-hunk {}
.diff-hunk-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  background: var(--bg-2);
  border-bottom: 1px solid var(--border);
  color: var(--fg-3);
}
.diff-hunk-at {
  font-family: 'Geist Mono', monospace;
  font-size: 11px;
  flex: 1;
}
.diff-stage-hunk {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-3);
  color: var(--fg-3);
  cursor: pointer;
  transition: background 120ms, color 120ms;
}
.diff-stage-hunk:hover  { background: var(--accent-soft); color: var(--accent-2); }
.diff-stage-hunk.staged { background: var(--accent-soft); color: var(--accent-2); border-color: var(--accent-soft-2); }

.diff-hunk-lines { min-height: 20px; }

.diff-split {
  display: grid;
  grid-template-columns: 1fr 1px 1fr;
  height: 100%;
}
.diff-split-pane { overflow: auto; }
.diff-split-divider { background: var(--border); }
.diff-split-label {
  font-size: 11px;
  color: var(--fg-4);
  padding: 4px 8px;
  background: var(--bg-2);
  border-bottom: 1px solid var(--border);
}
```

---

### Task 2: Staging.tsx — staged/unstaged file panels with DnD

**Files:**
- Modify: `src/components/Staging.tsx`

Reference: README §6a Staged + §6b Changes. Both panels are DnD drop zones.

- [ ] **Step 1: Rewrite Staging**

```tsx
import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { registerDropTarget } from '../dnd';
import { dragging, dragSource } from '../stores/dragStore';
import type { FileChangeDTO } from '../types';

interface StagingProps { repoId: string | null }

export function Staging(props: StagingProps) {
  const [staged,   setStaged]   = createSignal<FileChangeDTO[]>([]);
  const [unstaged, setUnstaged] = createSignal<FileChangeDTO[]>([]);
  let stagedEl: HTMLDivElement;
  let unstagedEl: HTMLDivElement;

  createEffect(async () => {
    const id = props.repoId;
    if (!id) { setStaged([]); setUnstaged([]); return; }
    try {
      const status = await invoke<{ staged: FileChangeDTO[]; unstaged: FileChangeDTO[] }>(
        'cmd_get_status', { repoId: id }
      );
      setStaged(status.staged);
      setUnstaged(status.unstaged);
    } catch {}
  });

  async function stageFile(path: string) {
    await invoke('cmd_stage_file', { repoId: props.repoId, path });
    const id = props.repoId;
    if (!id) return;
    const status = await invoke<{ staged: FileChangeDTO[]; unstaged: FileChangeDTO[] }>(
      'cmd_get_status', { repoId: id }
    );
    setStaged(status.staged); setUnstaged(status.unstaged);
  }

  async function unstageFile(path: string) {
    await invoke('cmd_unstage_file', { repoId: props.repoId, path });
    const id = props.repoId;
    if (!id) return;
    const status = await invoke<{ staged: FileChangeDTO[]; unstaged: FileChangeDTO[] }>(
      'cmd_get_status', { repoId: id }
    );
    setStaged(status.staged); setUnstaged(status.unstaged);
  }

  // Register drop targets after mount
  createEffect(() => {
    if (!stagedEl || !unstagedEl) return;
    const cleanStaged = registerDropTarget(
      stagedEl, { kind: 'stage', id: 'staged-panel' }, ['file'],
      ({ sourceId }) => stageFile(sourceId)
    );
    const cleanUnstaged = registerDropTarget(
      unstagedEl, { kind: 'unstage', id: 'unstaged-panel' }, ['file'],
      ({ sourceId }) => unstageFile(sourceId)
    );
    return () => { cleanStaged(); cleanUnstaged(); };
  });

  const isAccepting = () => !!dragging() && dragSource()?.kind === 'file';

  return (
    <div class="staging-panel">
      {/* Staged section */}
      <div
        class="staging-section"
        ref={el => stagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <rect x="1.5" y="1.5" width="9" height="9" rx="2" stroke="var(--feat)" stroke-width="1.2"/>
            <path d="M3.5 6l2 2 3-3" stroke="var(--feat)" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
          <span class="staging-label">STAGED</span>
          <span class="staging-count">{staged().length}</span>
          <Show when={staged().length > 0}>
            <button
              class="staging-action-btn"
              onClick={() => invoke('cmd_unstage_all', { repoId: props.repoId })}
            >Unstage all</button>
          </Show>
        </div>
        <div class="staging-body" classList={{ empty: staged().length === 0 }}>
          <Show when={staged().length === 0}>
            <p class="staging-empty-hint">Drag a file here, or click ✓ below.</p>
          </Show>
          <For each={staged()}>
            {(f) => (
              <FileRow file={f} onUnstage={() => unstageFile(f.path)} />
            )}
          </For>
        </div>
      </div>

      {/* Changes section */}
      <div
        class="staging-section staging-changes"
        ref={el => unstagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">CHANGES</span>
          <span class="staging-count">{unstaged().length}</span>
          <Show when={unstaged().length > 0}>
            <button
              class="staging-action-btn accent"
              onClick={() => invoke('cmd_stage_all', { repoId: props.repoId })}
            >Stage all</button>
          </Show>
        </div>
        <div class="staging-body">
          <For each={unstaged()}>
            {(f) => (
              <FileRow file={f} onStage={() => stageFile(f.path)} />
            )}
          </For>
        </div>
      </div>

      {/* Composer — rendered below changes */}
      <Composer repoId={props.repoId} />
    </div>
  );
}

// ── FileRow ───────────────────────────────────────────────────────────────────

const STATUS_LABELS: Record<string, string> = {
  M: 'M', A: 'A', D: 'D', R: 'R', '?': '?',
};

interface FileRowProps {
  file:      FileChangeDTO;
  onStage?:  () => void;
  onUnstage?: () => void;
}

function FileRow(props: FileRowProps) {
  return (
    <div class="file-row">
      <input
        type="checkbox"
        class="file-row-check"
        checked={props.file.staged}
        onChange={() => props.file.staged ? props.onUnstage?.() : props.onStage?.()}
      />
      <span class="file-status-badge">{STATUS_LABELS[props.file.status as string] ?? '?'}</span>
      <span class="file-path">{props.file.path}</span>
    </div>
  );
}
```

- [ ] **Step 2: Add staging CSS**

```css
/* ── Staging panel ───────────────────────────────────────────────────────── */
.staging-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-2);
}

.staging-section {
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--border);
}
.staging-changes { flex: 1; min-height: 0; }

.staging-section-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px 6px;
  flex-shrink: 0;
}
.staging-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.6px;
  color: var(--accent-2);
  text-transform: uppercase;
  flex: 1;
}
.staging-count {
  font-family: 'Geist Mono', monospace;
  font-size: 11px;
  background: var(--bg-3);
  color: var(--fg-3);
  padding: 1px 5px;
  border-radius: var(--radius-sm);
}
.staging-action-btn {
  font-size: 11px;
  background: transparent;
  border: none;
  color: var(--fg-3);
  cursor: pointer;
  transition: color 120ms;
}
.staging-action-btn:hover { color: var(--fg); }
.staging-action-btn.accent { color: var(--accent-2); font-weight: 500; }

.staging-body {
  overflow-y: auto;
  min-height: 48px;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}
.staging-empty-hint {
  font-size: 12px;
  color: var(--fg-4);
  font-style: italic;
  padding: 12px 16px;
  margin: 0;
}

.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 14px;
  height: var(--row-h);
  transition: background 120ms;
}
.file-row:hover { background: var(--bg-3); }

.file-row-check {
  accent-color: var(--accent);
  flex-shrink: 0;
}
.file-status-badge {
  width: 14px; height: 14px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 10px;
  font-weight: 600;
  font-family: 'Geist Mono', monospace;
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
}
.file-path {
  font-family: 'Geist Mono', monospace;
  font-size: 11.5px;
  color: var(--fg-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
```

---

### Task 3: Composer.tsx — commit message composer

**Files:**
- Create: `src/components/Composer.tsx`

Reference: README §6c Commit composer. Three template tabs (Conventional/Gitmoji/Freeform). AI streaming via Tauri event channel `ai_stream`.

- [ ] **Step 1: Create Composer.tsx**

```tsx
import { createSignal, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { commitDraft, setCommitDraft } from '../stores/repoStore';
import { openModal, appSettings } from '../stores/appStore';
import type { CommitTemplate } from '../stores/repoStore';

const CONVENTIONAL_TYPES = [
  { value: 'feat',     color: 'var(--feat)' },
  { value: 'fix',      color: 'var(--fix)' },
  { value: 'chore',    color: 'var(--chore)' },
  { value: 'docs',     color: 'var(--fg-3)' },
  { value: 'refactor', color: 'var(--fg-3)' },
  { value: 'test',     color: 'var(--fg-3)' },
  { value: 'style',    color: 'var(--fg-3)' },
  { value: 'perf',     color: 'var(--fg-3)' },
];

const GITMOJIS = ['✨','🐛','📝','♻️','⚡','✅','🔧','🚀','🎨','🔥'];

interface ComposerProps { repoId: string | null }

export function Composer(props: ComposerProps) {
  const [showBody,    setShowBody]    = createSignal(false);
  const [streaming,   setStreaming]   = createSignal(false);
  const [showEmojis,  setShowEmojis]  = createSignal(false);
  let unlisten: (() => void) | null = null;

  const draft = commitDraft;
  const charCount = () => draft().subject.length;
  const charColor = () =>
    charCount() < 60 ? 'var(--feat)' :
    charCount() < 72 ? '#a16207'      :
                       'var(--removed)';

  const TABS: CommitTemplate[] = ['conventional', 'gitmoji', 'freeform'];
  const TAB_LABELS: Record<CommitTemplate, string> = {
    conventional: 'Conventional', gitmoji: 'Gitmoji', freeform: 'Freeform',
  };

  async function suggestWithAI() {
    if (streaming()) return;
    setStreaming(true);
    setCommitDraft(d => ({ ...d, subject: '' }));

    // Start streaming — Tauri emits 'ai-token' events
    unlisten = await listen<string>('ai-token', (event) => {
      setCommitDraft(d => ({ ...d, subject: d.subject + event.payload }));
    });

    try {
      await invoke('cmd_ai_stream', {
        repoId: props.repoId,
        prompt: 'Generate a commit message for the staged changes',
      });
    } catch {}

    unlisten?.();
    unlisten = null;
    setStreaming(false);
  }

  function stopStreaming() {
    unlisten?.();
    unlisten = null;
    setStreaming(false);
  }

  async function doCommit() {
    const d = draft();
    const message = d.template === 'conventional'
      ? `${d.type}${d.scope ? `(${d.scope})` : ''}: ${d.subject}${d.body ? `\n\n${d.body}` : ''}`
      : d.template === 'gitmoji'
      ? `${d.emoji} ${d.subject}${d.body ? `\n\n${d.body}` : ''}`
      : `${d.subject}${d.body ? `\n\n${d.body}` : ''}`;

    try {
      await invoke('cmd_commit', {
        repoId: props.repoId,
        message,
        push: d.push,
        amend: false,
      });
      setCommitDraft(d => ({ ...d, subject: '', body: '', scope: '' }));
    } catch (e) {
      console.error('commit failed:', e);
    }
  }

  // stagedCount is passed in as a prop from Staging.tsx which reads staged().length
  // The Composer receives it via: <Composer repoId={props.repoId} stagedCount={staged().length} />
  // Add `stagedCount: number` to ComposerProps and use props.stagedCount in the JSX

  return (
    <div class="composer">
      {/* Template tabs */}
      <div class="composer-tabs">
        <div class="composer-seg">
          <For each={TABS}>
            {(tab) => (
              <button
                class="composer-tab"
                classList={{ active: draft().template === tab }}
                onClick={() => setCommitDraft(d => ({ ...d, template: tab }))}
              >
                {TAB_LABELS[tab]}
              </button>
            )}
          </For>
        </div>
        <button
          class="composer-provider-chip"
          onClick={() => openModal('ai-settings')}
          title="AI settings"
        >
          <span class="provider-dot" />
          {appSettings()?.ai.provider ?? 'anthropic'}
        </button>
      </div>

      {/* Subject row */}
      <div class="composer-subject-row">
        <Show when={draft().template === 'conventional'}>
          <select
            class="composer-type-select"
            value={draft().type}
            onChange={e => setCommitDraft(d => ({ ...d, type: e.currentTarget.value }))}
          >
            <For each={CONVENTIONAL_TYPES}>
              {(t) => <option value={t.value}>{t.value}</option>}
            </For>
          </select>
          <span class="composer-punct">(</span>
          <input
            class="composer-scope-input"
            placeholder="scope"
            value={draft().scope}
            onInput={e => setCommitDraft(d => ({ ...d, scope: e.currentTarget.value }))}
          />
          <span class="composer-punct">):</span>
        </Show>

        <Show when={draft().template === 'gitmoji'}>
          <div style="position:relative">
            <button
              class="composer-emoji-btn"
              onClick={() => setShowEmojis(v => !v)}
            >{draft().emoji}</button>
            <Show when={showEmojis()}>
              <div class="emoji-picker">
                <For each={GITMOJIS}>
                  {(emoji) => (
                    <button
                      class="emoji-option"
                      onClick={() => { setCommitDraft(d => ({...d, emoji})); setShowEmojis(false); }}
                    >{emoji}</button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <input
          class="composer-subject-input"
          placeholder="Commit message…"
          value={draft().subject}
          onInput={e => setCommitDraft(d => ({ ...d, subject: e.currentTarget.value }))}
        />
        <Show when={streaming()}>
          <div class="composer-stream-indicator" />
        </Show>
      </div>

      {/* Ruler */}
      <div class="composer-ruler">
        <span class="ruler-count" style={`color:${charColor()}`}>{charCount()}/72</span>
        <div class="ruler-bar">
          <div
            class="ruler-fill"
            style={`width:${Math.min(charCount()/72*100, 100)}%;background:${charColor()}`}
          />
        </div>
        <button
          class="ruler-body-toggle"
          onClick={() => setShowBody(v => !v)}
          title="Toggle body"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"
            style={`transform:rotate(${showBody()?'180deg':'0deg'});transition:transform 200ms`}>
            <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>

      {/* Body */}
      <Show when={showBody()}>
        <textarea
          class="composer-body"
          placeholder="Optional extended description…"
          value={draft().body}
          onInput={e => setCommitDraft(d => ({ ...d, body: e.currentTarget.value }))}
        />
      </Show>

      {/* AI row */}
      <div class="composer-ai-row">
        <button
          class="composer-ai-btn"
          disabled={streaming()}
          onClick={suggestWithAI}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M6 1l.9 2.7L9.5 4l-2.6.9L6 7.5l-.9-2.6L2.5 4l2.6-.9L6 1Z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
          </svg>
          {streaming() ? 'Generating…' : 'Suggest with AI'}
        </button>
        <Show when={streaming()}>
          <button class="composer-stop-btn" onClick={stopStreaming}>Stop</button>
        </Show>
        <Show when={!streaming() && draft().subject}>
          <button class="composer-regen-btn" onClick={suggestWithAI}>↻ Regen</button>
        </Show>
        <div style="flex:1" />
        <label class="composer-push-toggle">
          <input
            type="checkbox"
            checked={draft().push}
            onChange={e => setCommitDraft(d => ({ ...d, push: e.currentTarget.checked }))}
          />
          push after
        </label>
      </div>

      {/* Commit row */}
      <div class="composer-commit-row">
        <button
          class="composer-commit-btn"
          classList={{ disabled: !draft().subject }}
          disabled={!draft().subject}
          onClick={doCommit}
        >
          {draft().push ? `Commit & push` : `Commit`}
          <Show when={stagedCount() > 0}>
            {` ${stagedCount()}`}
          </Show>
        </button>
        <button class="composer-amend-btn" title="Amend last commit"
          onClick={() => invoke('cmd_commit', { repoId: props.repoId, message: draft().subject, push: false, amend: true })}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2 9l7-7M6 2l4 4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Add Composer CSS**

```css
/* ── Composer ────────────────────────────────────────────────────────────── */
.composer {
  display: flex;
  flex-direction: column;
  gap: 0;
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

.composer-tabs {
  display: flex;
  align-items: center;
  padding: 6px 10px 4px;
  gap: 8px;
}
.composer-seg {
  display: flex;
  background: var(--bg-3);
  border-radius: 16px;
  padding: 2px;
  gap: 1px;
  flex: 1;
}
.composer-tab {
  flex: 1;
  padding: 3px 0;
  border-radius: 14px;
  border: none;
  background: transparent;
  color: var(--fg-3);
  font-size: 11.5px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  transition: background 120ms;
}
.composer-tab.active { background: var(--bg-2); color: var(--fg); box-shadow: var(--shadow-sm); }
.composer-provider-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: var(--radius-xl);
  border: 1px solid var(--border);
  background: var(--bg-3);
  color: var(--fg-3);
  font-size: 11px;
  font-family: 'Geist Mono', monospace;
  cursor: pointer;
  flex-shrink: 0;
}
.provider-dot {
  width: 6px; height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}

.composer-subject-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-2);
  padding: 4px 6px;
  position: relative;
}
.composer-subject-row:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.composer-type-select {
  border: none; background: transparent; color: var(--feat);
  font-size: 12px; font-family: 'Geist Mono', monospace; cursor: pointer;
}
.composer-punct { color: var(--fg-4); font-size: 12px; font-family: 'Geist Mono', monospace; }
.composer-scope-input {
  width: 64px;
  border: none; background: transparent; color: var(--fg-2); outline: none;
  font-size: 12px; font-family: 'Geist Mono', monospace;
}
.composer-subject-input {
  flex: 1;
  border: none; background: transparent; color: var(--fg); outline: none;
  font-size: 12.5px; font-family: 'Geist', sans-serif;
}
.composer-subject-input::placeholder { color: var(--fg-4); }
.composer-emoji-btn {
  border: none; background: transparent; cursor: pointer; font-size: 16px;
  padding: 0 2px;
}
.emoji-picker {
  position: absolute; top: 100%; left: 0; z-index: 100;
  display: grid; grid-template-columns: repeat(5, 1fr);
  gap: 2px; padding: 6px; border-radius: var(--radius-md);
  background: var(--bg-2); border: 1px solid var(--border);
  box-shadow: var(--shadow-md);
}
.emoji-option {
  width: 28px; height: 28px;
  border: none; background: transparent; cursor: pointer; font-size: 16px;
  border-radius: var(--radius-sm); transition: background 120ms;
}
.emoji-option:hover { background: var(--bg-3); }
.composer-stream-indicator {
  width: 3px; height: 100%; right: 0; top: 0; position: absolute;
  background: var(--accent); border-radius: 0 var(--radius-md) var(--radius-md) 0;
  animation: gitsu-pulse 1.2s ease-in-out infinite;
}

.composer-ruler {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 10px;
}
.ruler-count {
  font-family: 'Geist Mono', monospace;
  font-size: 10.5px;
  flex-shrink: 0;
  transition: color 120ms;
}
.ruler-bar {
  flex: 1; height: 3px; border-radius: 2px;
  background: var(--bg-3); overflow: hidden;
}
.ruler-fill { height: 100%; border-radius: 2px; transition: width 120ms, background 120ms; }
.ruler-body-toggle {
  width: 20px; height: 20px;
  border: none; background: transparent; color: var(--fg-4); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}

.composer-body {
  margin: 0 10px;
  min-height: 70px;
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--fg);
  font-size: 12.5px;
  font-family: 'Geist', sans-serif;
  padding: 6px 8px;
  resize: vertical;
  outline: none;
}
.composer-body:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }

.composer-ai-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
}
.composer-ai-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--accent-soft-2);
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 12px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  transition: background 120ms;
}
.composer-ai-btn:hover:not(:disabled) { background: var(--accent-soft-2); }
.composer-ai-btn:disabled { opacity: 0.5; cursor: wait; }
.composer-stop-btn,
.composer-regen-btn {
  padding: 4px 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-3);
  color: var(--fg-2);
  font-size: 12px;
  cursor: pointer;
}
.composer-push-toggle {
  display: flex; align-items: center; gap: 5px;
  font-size: 11.5px; color: var(--fg-3); cursor: pointer;
}
.composer-push-toggle input { accent-color: var(--accent); }

.composer-commit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px 10px;
}
.composer-commit-btn {
  flex: 1;
  height: 32px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent);
  color: white;
  font-size: 13px;
  font-weight: 500;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(217,119,87,0.25);
  transition: background 120ms, transform 80ms;
}
.composer-commit-btn:hover:not(:disabled) { background: var(--accent-2); }
.composer-commit-btn:active               { transform: scale(0.98); }
.composer-commit-btn.disabled             { background: var(--bg-3); color: var(--fg-4); box-shadow: none; }
.composer-amend-btn {
  width: 32px; height: 32px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-3);
  color: var(--fg-3);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms;
}
.composer-amend-btn:hover { background: var(--bg-3); color: var(--fg); }
```

---

### Task 4: Wire Composer into Staging and verify build

**Files:**
- Modify: `src/components/Staging.tsx`

- [ ] **Step 1: Import Composer in Staging.tsx**

At top of `Staging.tsx`:

```tsx
import { Composer } from './Composer';
```

Ensure `<Composer repoId={props.repoId} />` appears at the bottom of the `staging-panel` div (already in Task 2 Step 1 above).

- [ ] **Step 2: Run tsc**

```powershell
npx tsc --noEmit 2>&1 | Select-Object -First 40
```

- [ ] **Step 3: Update FEATURES.md and commit**

```markdown
- ✅ G3 Working tree: CodeMirror 6 diff viewer, per-hunk staging, staging panel DnD, commit composer (Conventional/Gitmoji/Freeform + AI streaming) — 2026-05-18
```

```powershell
rtk git add src/components/Diff.tsx src/components/Staging.tsx src/components/Composer.tsx FEATURES.md
rtk git commit -m "feat(g3): diff viewer, staging panel, commit composer + AI streaming"
```
