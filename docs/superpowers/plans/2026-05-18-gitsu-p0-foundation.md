# Gitsu Refined — P0: Foundation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename all design tokens, install `@tanstack/solid-virtual`, rewrite stores, and add new DTO types — creating the shared foundation that all parallel groups (G1–G4) depend on.

**Architecture:** Full token rename in `tokens.css` (no aliases), followed by a sed sweep across all component files, then store rewrites that add new UI state per the design spec.

**Tech Stack:** SolidJS, TypeScript, CSS custom properties, pnpm

---

### Task 1: Install @tanstack/solid-virtual

**Files:**
- Modify: `package.json`

- [ ] **Step 1: Install the package**

```powershell
pnpm add @tanstack/solid-virtual
```

Expected: `pnpm-lock.yaml` updates, no errors.

- [ ] **Step 2: Verify import works**

```powershell
node -e "require('./node_modules/@tanstack/solid-virtual/package.json')" && echo "OK"
```

Expected: `OK`

---

### Task 2: Rewrite tokens.css :root block

**Files:**
- Modify: `src/styles/tokens.css`

The file currently has `--bg-0`…`--bg-4`, `--fg-0`…`--fg-3`, `--line`, `--line-soft`, `--accent-fg`. Replace the entire `:root { … }` block (keep font-face declarations above it and all utility classes / component styles below it).

- [ ] **Step 1: Replace the :root block**

Find the `:root {` opening line and replace through the closing `}` with:

```css
:root {
  /* ── Backgrounds ──────────────────────────────────────────────────────── */
  --bg:   oklch(0.16 0.006 60);   /* main canvas */
  --bg-2: oklch(0.22 0.006 60);   /* panel / card / input */
  --bg-3: oklch(0.28 0.006 60);   /* hover + active states */

  /* ── Borders ──────────────────────────────────────────────────────────── */
  --border:        oklch(0.28 0.005 60 / 0.50);
  --border-strong: oklch(0.28 0.005 60 / 1);

  /* ── Foreground ───────────────────────────────────────────────────────── */
  --fg:   oklch(0.96 0.005 60);   /* primary text */
  --fg-2: oklch(0.78 0.005 60);   /* secondary */
  --fg-3: oklch(0.60 0.005 60);   /* tertiary / labels */
  --fg-4: oklch(0.46 0.005 60);   /* muted / placeholders */

  /* ── Accent — persimmon ───────────────────────────────────────────────── */
  --accent:        oklch(0.72 0.18 30);
  --accent-2:      oklch(0.64 0.18 30);
  --accent-fg:     oklch(0.12 0.02 30);  /* text on accent bg */
  --accent-soft:   oklch(0.72 0.18 30 / 0.12);
  --accent-soft-2: oklch(0.72 0.18 30 / 0.20);

  /* ── Semantic ─────────────────────────────────────────────────────────── */
  --feat:       #2b7a3d;
  --feat-soft:  rgba(43, 122, 61, 0.15);
  --fix:        #c96442;
  --fix-soft:   rgba(201, 100, 66, 0.15);
  --chore:      #5a6470;
  --chore-soft: rgba(90, 100, 112, 0.15);
  --added:      #2b7a3d;
  --removed:    #c93e3e;

  /* ── Spacing ──────────────────────────────────────────────────────────── */
  --row-h:     32px;   /* overridden by density toggle */
  --radius-sm: 4px;
  --radius-md: 6px;
  --radius-lg: 10px;
  --radius-xl: 14px;

  /* ── Shadows (dark-adjusted — higher opacity than light-mode handoff) ─── */
  --shadow-sm:  0 1px 2px rgba(10,8,6,0.10), 0 0 0 1px rgba(20,15,10,0.08);
  --shadow-md:  0 4px 14px rgba(10,8,6,0.22), 0 0 0 1px rgba(20,15,10,0.10);
  --shadow-lg:  0 16px 40px rgba(10,8,6,0.35), 0 0 0 1px rgba(20,15,10,0.10);
  --shadow-pop: 0 24px 60px rgba(10,8,6,0.45), 0 0 0 1px rgba(20,15,10,0.12);

  /* ── Branch lane colors (5-color, recycle — never add a 6th) ─────────── */
  --lane-0: #d97757;
  --lane-1: #7a5cd9;
  --lane-2: #2b7a3d;
  --lane-3: #3b82f6;
  --lane-4: #c93e3e;
}
```

- [ ] **Step 2: Add keyframe animations after :root**

Append after the `:root` block (before any component styles):

```css
/* ── Animations ───────────────────────────────────────────────────────────── */

@keyframes gitsu-fadein {
  from { opacity: 0; transform: translateY(4px); }
  to   { opacity: 1; transform: translateY(0); }
}

@keyframes gitsu-slideover {
  from { opacity: 0; transform: translateX(40px); }
  to   { opacity: 1; transform: translateX(0); }
}

@keyframes gitsu-pulse {
  0%, 100% { box-shadow: inset 0 0 0 2px var(--accent-soft); }
  50%       { box-shadow: inset 0 0 0 2px var(--accent); }
}

@keyframes gitsu-spin {
  to { transform: rotate(360deg); }
}

@keyframes gitsu-shimmer {
  0%   { background-position: -200% center; }
  100% { background-position:  200% center; }
}

@keyframes gitsu-dashflow {
  to { stroke-dashoffset: -20; }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 80ms !important;
  }
}

/* ── DnD utility classes ──────────────────────────────────────────────────── */

.gitsu-drop-target-accept {
  box-shadow: inset 0 0 0 1px var(--accent-soft-2);
}

.gitsu-drop-target-hover {
  animation: gitsu-pulse 1.2s ease-in-out infinite;
}
```

---

### Task 3: Sed sweep — rename token references in all src/ files

**Files:**
- Modify: every `.tsx`, `.ts`, `.css` file in `src/` that references old token names

The renames must be done in a specific order to avoid double-replacement (e.g. `--fg-2 → --fg-3` before `--fg-1 → --fg-2`).

- [ ] **Step 1: fg renames (reverse order)**

```powershell
# In the gitsu project root
$files = Get-ChildItem -Recurse -Path src -Include *.tsx,*.ts,*.css | Select-Object -ExpandProperty FullName

foreach ($f in $files) {
  $content = Get-Content $f -Raw
  # Reverse order to avoid double-substitution
  $content = $content -replace 'var\(--fg-3\)', 'var(--fg-4)'
  $content = $content -replace 'var\(--fg-2\)', 'var(--fg-3)'
  $content = $content -replace 'var\(--fg-1\)', 'var(--fg-2)'
  $content = $content -replace 'var\(--fg-0\)', 'var(--fg)'
  Set-Content $f $content -NoNewline
}
echo "fg rename done"
```

Expected: `fg rename done`

- [ ] **Step 2: bg renames**

```powershell
foreach ($f in $files) {
  $content = Get-Content $f -Raw
  # --bg-4 → --bg-3  (before --bg-3 has meaning changed)
  $content = $content -replace 'var\(--bg-4\)', 'var(--bg-3)'
  # --bg-1 → --bg-2
  $content = $content -replace 'var\(--bg-1\)', 'var(--bg-2)'
  # --bg-0 → --bg
  $content = $content -replace 'var\(--bg-0\)', 'var(--bg)'
  Set-Content $f $content -NoNewline
}
echo "bg rename done"
```

- [ ] **Step 3: border renames (--line-soft first)**

```powershell
foreach ($f in $files) {
  $content = Get-Content $f -Raw
  $content = $content -replace 'var\(--line-soft\)', 'var(--border)'
  $content = $content -replace 'var\(--line\)',      'var(--border-strong)'
  Set-Content $f $content -NoNewline
}
echo "border rename done"
```

- [ ] **Step 4: Verify no old token names remain**

```powershell
Select-String -Path (Get-ChildItem -Recurse -Path src -Include *.tsx,*.ts,*.css) `
  -Pattern 'var\(--bg-[0-4]\)|var\(--fg-[0-3]\)|var\(--line\b|var\(--line-soft'
```

Expected: no output (zero matches).

---

### Task 4: Rewrite src/stores/appStore.ts

**Files:**
- Create: `src/stores/appStore.ts`
- Modify: `src/stores/settingsStore.ts` → delete (replaced)
- Modify: `src/stores/workspaceStore.ts` → delete (replaced, multi-repo now in repoStore tabs)

- [ ] **Step 1: Create appStore.ts**

```typescript
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export type Theme    = 'dark' | 'light' | 'system';
export type Density  = 'compact' | 'regular' | 'comfy';
export type AIProvider = 'anthropic' | 'openai' | 'openrouter' | 'ollama';

export interface AIConfig {
  provider:  AIProvider;
  model:     string;
  apiKeyRef: string | null;
  features: {
    commitMsg:      boolean;
    prSummary:      boolean;
    semanticSearch: boolean;
  };
}

export interface AppSettings {
  theme:                   Theme;
  density:                 Density;
  accent:                  string;
  ai:                      AIConfig;
  author_name:             string;
  author_email:            string;
  gpg_sign_commits:        boolean;
  gpg_key_id:              string | null;
  default_branch:          string;
  diff_context_lines:      number;
  auto_fetch_interval_secs: number;
  confirm_destructive_ops: boolean;
  external_editor:         string | null;
}

export const [terminalOpen,  setTerminalOpen]  = createSignal(false);
export const [prPanelOpen,   setPrPanelOpen]   = createSignal(false);
export const [activeModal,   setActiveModal]   = createSignal<{ name: string; props?: unknown } | null>(null);
export const [recentAction,  setRecentAction]  = createSignal<string | null>(null);
export const [appSettings,   setAppSettings]   = createSignal<AppSettings | null>(null);

export function openModal(name: string, props?: unknown) {
  setActiveModal({ name, props });
}
export function closeModal() {
  setActiveModal(null);
}

let _flashTimer: ReturnType<typeof setTimeout> | null = null;
export function flashAction(message: string) {
  if (_flashTimer) clearTimeout(_flashTimer);
  setRecentAction(message);
  _flashTimer = setTimeout(() => setRecentAction(null), 2600);
}

const DENSITY_ROW_H: Record<Density, string> = {
  compact: '28px',
  regular: '32px',
  comfy:   '38px',
};

function applyTheme(theme: Theme) {
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
}

function applyDensity(density: Density) {
  document.documentElement.style.setProperty('--row-h', DENSITY_ROW_H[density]);
}

export async function loadAppSettings(): Promise<void> {
  try {
    const s = await invoke<AppSettings>('cmd_get_settings');
    setAppSettings(s);
    applyTheme(s.theme);
    applyDensity(s.density);
  } catch (e) {
    console.error('loadAppSettings:', e);
  }
}

export async function updateAppSettings(updates: Partial<AppSettings>): Promise<void> {
  const current = appSettings();
  if (!current) return;
  const updated = { ...current, ...updates };
  await invoke('cmd_save_settings', { settings: updated });
  setAppSettings(updated);
  if (updates.theme   !== undefined) applyTheme(updates.theme);
  if (updates.density !== undefined) applyDensity(updates.density);
}
```

- [ ] **Step 2: Delete old store files**

```powershell
Remove-Item src/stores/settingsStore.ts
Remove-Item src/stores/workspaceStore.ts
echo "old stores deleted"
```

---

### Task 5: Rewrite src/stores/repoStore.ts

**Files:**
- Modify: `src/stores/repoStore.ts`

- [ ] **Step 1: Replace full content**

```typescript
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export interface ManagedRepo {
  id:               string;
  path:             string;
  name:             string;
  branch:           string;
  is_dirty:         boolean;
  opened_at:        number;
  last_accessed_at: number;
}

export type DiffMode      = 'inline' | 'split';
export type CommitScope   = 'all' | 'local' | 'current';
export type CommitTemplate = 'conventional' | 'gitmoji' | 'freeform';

export interface CommitDraft {
  template: CommitTemplate;
  type:     string;
  scope:    string;
  emoji:    string;
  subject:  string;
  body:     string;
  push:     boolean;
}

export interface BisectState {
  active:    boolean;
  good:      string;
  bad:       string;
  current:   string;
  total:     number;
  remaining: number;
}

export interface SidebarSections {
  local:      boolean;
  remotes:    boolean;
  prs:        boolean;
  tags:       boolean;
  stash:      boolean;
  worktrees:  boolean;
  submodules: boolean;
}

const RECENT_KEY   = 'gitsu_recent_repos';
const SECTIONS_KEY = 'gitsu_sidebar_sections';
const MAX_RECENT   = 10;

export const [openRepos,         setOpenRepos]         = createSignal<ManagedRepo[]>([]);
export const [activeRepoId,      setActiveRepoId]      = createSignal<string | null>(null);
export const [selectedCommitSha, setSelectedCommitSha] = createSignal<string | null>(null);
export const [selectedFilePath,  setSelectedFilePath]  = createSignal<string | null>(null);
export const [diffMode,          setDiffMode]          = createSignal<DiffMode>('inline');
export const [blameOn,           setBlameOn]           = createSignal(false);
export const [commitFilter,      setCommitFilter]      = createSignal('');
export const [commitScope,       setCommitScope]       = createSignal<CommitScope>('all');
export const [sidebarSections,   setSidebarSections]   = createSignal<SidebarSections>({
  local: true, remotes: true, prs: false, tags: false,
  stash: false, worktrees: false, submodules: false,
});
export const [commitDraft,       setCommitDraft]       = createSignal<CommitDraft>({
  template: 'conventional', type: 'feat', scope: '',
  emoji: '✨', subject: '', body: '', push: false,
});
export const [bisect,            setBisect]            = createSignal<BisectState>({
  active: false, good: '', bad: '', current: '', total: 0, remaining: 0,
});

export const getActiveRepo = (): ManagedRepo | null => {
  const id = activeRepoId();
  return openRepos().find(r => r.id === id) ?? null;
};

export function toggleSidebarSection(key: keyof SidebarSections) {
  const next = { ...sidebarSections(), [key]: !sidebarSections()[key] };
  setSidebarSections(next);
  try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(next)); } catch {}
}

export function loadRecentRepos(): Array<{ path: string; name: string }> {
  try {
    const stored = localStorage.getItem(RECENT_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch { return []; }
}

function saveRecentRepo(repo: ManagedRepo) {
  try {
    const filtered = loadRecentRepos().filter(r => r.path !== repo.path);
    localStorage.setItem(RECENT_KEY, JSON.stringify(
      [{ path: repo.path, name: repo.name }, ...filtered].slice(0, MAX_RECENT)
    ));
  } catch {}
}

export async function initRepos(): Promise<void> {
  try {
    const repos = await invoke<ManagedRepo[]>('cmd_list_open_repos');
    setOpenRepos(repos);
    if (repos.length > 0) {
      try {
        const active = await invoke<ManagedRepo>('cmd_get_active_repo');
        setActiveRepoId(active.id);
      } catch { setActiveRepoId(repos[0].id); }
    }
  } catch {}
  try {
    const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}');
    setSidebarSections(prev => ({ ...prev, ...saved }));
  } catch {}
}

export async function openRepo(path: string): Promise<ManagedRepo> {
  const repo = await invoke<ManagedRepo>('cmd_register_repo', { path });
  setOpenRepos(prev => {
    const exists = prev.find(r => r.id === repo.id);
    return exists ? prev.map(r => r.id === repo.id ? repo : r) : [...prev, repo];
  });
  setActiveRepoId(repo.id);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
  saveRecentRepo(repo);
  return repo;
}

export async function closeRepo(repoId: string): Promise<void> {
  await invoke('cmd_close_repo', { repoId });
  const remaining = openRepos().filter(r => r.id !== repoId);
  if (activeRepoId() === repoId) {
    setActiveRepoId(remaining[0]?.id ?? null);
    setSelectedCommitSha(null);
    setSelectedFilePath(null);
  }
  setOpenRepos(remaining);
}

export async function switchRepo(repoId: string): Promise<void> {
  await invoke('cmd_set_active_repo', { repoId });
  setActiveRepoId(repoId);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
}

export async function refreshRepoStatus(repoId: string): Promise<void> {
  const updated = await invoke<ManagedRepo>('cmd_refresh_repo_status', { repoId });
  setOpenRepos(prev => prev.map(r => r.id === repoId ? updated : r));
}
```

---

### Task 6: Create src/stores/dragStore.ts

**Files:**
- Create: `src/stores/dragStore.ts`

- [ ] **Step 1: Write the file**

```typescript
import { createSignal } from 'solid-js';
import type { JSX } from 'solid-js';

export type DragSourceKind = 'commit' | 'branch' | 'file' | 'wip';
export type DropTargetKind = 'commit' | 'branch' | 'stage' | 'unstage';

export interface DragSource {
  kind:    DragSourceKind;
  id:      string;
  payload: unknown;
  ghost:   (rect: DOMRect) => JSX.Element;
}

export interface DropTarget {
  kind: DropTargetKind;
  id:   string;
}

export interface DragAction {
  label:   string;
  icon:    string;
  danger?: boolean;
  action:  string;
}

export const [dragging,    setDragging]    = createSignal<false | true | 'menu'>(false);
export const [dragSource,  setDragSource]  = createSignal<DragSource | null>(null);
export const [dragHover,   setDragHover]   = createSignal<DropTarget | null>(null);
export const [dragActions, setDragActions] = createSignal<DragAction[]>([]);
export const [dragPointer, setDragPointer] = createSignal({ x: 0, y: 0 });

export function startDrag(source: DragSource) {
  setDragSource(source);
  setDragging(true);
  document.body.style.cursor = 'grabbing';
}

export function endDrag() {
  setDragging(false);
  setDragSource(null);
  setDragHover(null);
  setDragActions([]);
  document.body.style.cursor = '';
}

export function showRadialMenu(actions: DragAction[]) {
  setDragActions(actions);
  setDragging('menu');
}

// Action map: which actions are possible for each source|target combination
export const DND_ACTION_MAP: Record<string, DragAction[]> = {
  'commit|commit': [
    { label: 'Cherry-pick', icon: 'cherry', action: 'cherry-pick' },
    { label: 'Reorder',     icon: 'move',   action: 'reorder' },
    { label: 'Reset here',  icon: 'reset',  action: 'reset', danger: true },
  ],
  'commit|branch': [
    { label: 'Cherry-pick',  icon: 'cherry', action: 'cherry-pick' },
    { label: 'Reset branch', icon: 'reset',  action: 'reset-branch', danger: true },
  ],
  'branch|branch': [
    { label: 'Merge',   icon: 'merge',  action: 'merge' },
    { label: 'Rebase',  icon: 'rebase', action: 'rebase' },
    { label: 'Compare', icon: 'diff',   action: 'compare' },
  ],
  'branch|commit': [
    { label: 'Reset branch', icon: 'reset', action: 'reset-branch', danger: true },
  ],
  'file|stage':   [{ label: 'Stage',   icon: 'plus',  action: 'stage' }],
  'file|unstage': [{ label: 'Unstage', icon: 'minus', action: 'unstage' }],
};
```

---

### Task 7: Add new DTOs to src/types.ts

**Files:**
- Modify: `src/types.ts`

- [ ] **Step 1: Append new types at end of file**

```typescript
// ── Handoff DTOs — match data.jsx shapes for IPC return values ────────────────

export type CommitType = 'feat' | 'fix' | 'chore' | 'WIP' | null;

export interface CommitDTO {
  id:           string;
  type:         CommitType;
  subject:      string;
  author:       string;
  hash:         string;
  time:         string;
  refs:         RefDTO[];
  filesChanged?: number;
  lane:         number;
  parents?:     string[];
  stats?: { added: number; removed: number; files: number };
}

export type RefKind = 'HEAD' | 'local' | 'remote' | 'tag';

export interface RefDTO {
  name:   string;
  kind:   RefKind;
  color?: string;
}

export interface BranchDTO {
  name:       string;
  head:       boolean;
  color:      string;
  ahead?:     number;
  behind?:    number;
  upstream?:  string;
  dirty?:     boolean;
  lastCommit?: string;
}

export interface FileChangeDTO {
  path:      string;
  status:    'M' | 'A' | 'D' | 'R' | '?';
  staged:    boolean;
  additions: number;
  deletions: number;
  isBinary:  boolean;
}

export interface PRDTO {
  number:    number;
  title:     string;
  branch:    string;
  base:      string;
  author:    string;
  state:     'open' | 'merged' | 'closed';
  draft:     boolean;
  comments:  number;
  additions: number;
  deletions: number;
  checks:    'success' | 'failure' | 'pending' | null;
  reviewer?: string;
  body?:     string;
}

export interface LineDTO {
  n1?:     number;
  n2?:     number;
  content: string;
  kind?:   'add' | 'del';
}

export interface HunkDTO {
  header: string;
  lines:  LineDTO[];
  staged: boolean;
}

export interface BlameLineDTO {
  sha:     string;
  author:  string;
  age:     string;
  subject: string;
}
```

---

### Task 8: Fix import errors caused by deleted stores

**Files:**
- Modify: every file that imported from `settingsStore` or `workspaceStore`

- [ ] **Step 1: Find all affected files**

```powershell
Select-String -Path (Get-ChildItem -Recurse -Path src -Include *.tsx,*.ts) `
  -Pattern 'from.*settingsStore|from.*workspaceStore'
```

- [ ] **Step 2: Update each file**

For each file found, replace:
```typescript
import { ... } from '../stores/settingsStore';
import { ... } from '../stores/workspaceStore';
```
with:
```typescript
import { appSettings, loadAppSettings, updateAppSettings, openModal } from '../stores/appStore';
```

Import only what the component actually uses. The component may need updating if it referenced `settings()` — change to `appSettings()`.

- [ ] **Step 3: Run TypeScript check**

```powershell
npx tsc --noEmit 2>&1 | Select-Object -First 40
```

Expected: 0 errors, or only errors in components that G1–G4 will rewrite (acceptable).

---

### Task 9: Update FEATURES.md and commit

**Files:**
- Modify: `FEATURES.md`

- [ ] **Step 1: Add entry to FEATURES.md under "Bug Fixes & Stabilization"**

```markdown
### Foundation Rewrite — 2026-05-18
- ✅ Design tokens renamed to match handoff (`--bg`, `--fg`, `--accent-soft`, etc.)
- ✅ New semantic tokens: `--feat`, `--fix`, `--chore`, `--added`, `--removed`, `--row-h`, `--radius-*`, `--shadow-*`
- ✅ New keyframe animations: `gitsu-fadein`, `gitsu-slideover`, `gitsu-pulse`, `gitsu-spin`, `gitsu-shimmer`, `gitsu-dashflow`
- ✅ `appStore.ts`: merged settings + workspace globals + modal/toast state
- ✅ `repoStore.ts`: rewritten with per-tab UI state (diffMode, blameOn, bisect, commitDraft, sidebarSections)
- ✅ `dragStore.ts`: new DnD state store
- ✅ `types.ts`: new DTO types (CommitDTO, BranchDTO, FileChangeDTO, PRDTO, HunkDTO, BlameLineDTO)
- ✅ `@tanstack/solid-virtual` added to dependencies
```

- [ ] **Step 2: Commit**

```powershell
rtk git add src/styles/tokens.css src/stores/ src/types.ts package.json pnpm-lock.yaml FEATURES.md
rtk git commit -m "feat(foundation): rename tokens, rewrite stores, add DTOs + @tanstack/solid-virtual"
```
