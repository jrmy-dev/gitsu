# Gitsu Refined Redesign — Design Spec

**Date:** 2026-05-18  
**Source:** `design_handoff_gitsu_refined/README.md`  
**Prototype:** `design_handoff_gitsu_refined/Gitsu Refined.html`

---

## Overview

Full UI redesign of the Gitsu desktop Git client. The design handoff defines a pixel-accurate prototype (React/JSX) covering every screen and interaction. This spec records the implementation decisions made before execution.

**Fidelity target:** High. All structure, spacing, animations, interactions, and token names must match the prototype. Colors are remapped to the existing dark palette (see Token Strategy below).

---

## Decisions

### Theme
- **Dark mode is preserved as default.** The handoff is light-first; we remap all handoff color token names to dark-palette equivalents.
- Light mode is a future concern. The new token structure must support it (via `[data-theme=light]` override block), but is not implemented now.

### Token Strategy
**Replace entirely** — rename all existing `--bg-0`…`--fg-3` variables to the handoff's token names. Update all existing component files accordingly. No aliases or compatibility shims.

Mapping (handoff name → dark value):

| Handoff token | Dark equivalent |
|---|---|
| `--bg` | `oklch(0.16 0.006 60)` — was `--bg-0`, main canvas / app shell |
| `--bg-2` | `oklch(0.22 0.006 60)` — was `--bg-2`, panel / card / input (sidebar uses this) |
| `--bg-3` | `oklch(0.28 0.006 60)` — was between `--bg-3`/`--bg-4`, hover + active states |
| `--border` | `oklch(0.28 0.005 60 / 0.5)` — was `--line-soft` |
| `--border-strong` | `oklch(0.28 0.005 60 / 1)` — was `--line` |
| `--fg` | `oklch(0.96 0.005 60)` — was `--fg-0` |
| `--fg-2` | `oklch(0.78 0.005 60)` — was `--fg-1` |
| `--fg-3` | `oklch(0.60 0.005 60)` — was `--fg-2` |
| `--fg-4` | `oklch(0.46 0.005 60)` — was `--fg-3` |
| `--accent` | `oklch(0.72 0.18 30)` — unchanged (persimmon) |
| `--accent-2` | `oklch(0.64 0.18 30)` — new hover variant |
| `--accent-soft` | `oklch(0.72 0.18 30 / 0.12)` — new |
| `--accent-soft-2` | `oklch(0.72 0.18 30 / 0.20)` — new |

New semantic tokens to add (not in existing file):

```css
--feat:         #2b7a3d;
--feat-soft:    rgba(43,122,61,0.15);
--fix:          #c96442;
--fix-soft:     rgba(201,100,66,0.15);
--chore:        #5a6470;
--chore-soft:   rgba(90,100,112,0.15);
--added:        #2b7a3d;
--removed:      #c93e3e;

--row-h:        32px;
--radius-sm:    4px;
--radius-md:    6px;
--radius-lg:    10px;
--radius-xl:    14px;

--shadow-sm:    0 1px 2px rgba(20,15,10,0.10), 0 0 0 1px rgba(20,15,10,0.08);
--shadow-md:    0 4px 14px rgba(10,8,6,0.20), 0 0 0 1px rgba(20,15,10,0.10);
--shadow-lg:    0 16px 40px rgba(10,8,6,0.32), 0 0 0 1px rgba(20,15,10,0.10);
--shadow-pop:   0 24px 60px rgba(10,8,6,0.45), 0 0 0 1px rgba(20,15,10,0.12);
```

Note: shadow opacities are increased vs. handoff because dark-on-dark requires stronger shadow.

Branch lane colors (unchanged, 5-color cycling):
```js
['#d97757', '#7a5cd9', '#2b7a3d', '#3b82f6', '#c93e3e']
```

### Implementation Strategy
**Port + refactor:** Re-implement each component from the prototype in SolidJS, replacing existing files in-place. Backend (Rust/Tauri) wiring is preserved.

### Execution
**Parallel subagents** in 4 groups. G1 (shell) finalizes tokens and merges first. G2/G3/G4 merge afterward in any order.

---

## Implementation Groups

### G1 — Shell (must merge first)
**Files:** `src/styles/tokens.css`, `src/App.tsx` (layout), `src/components/Titlebar.tsx`, `src/components/ActionToolbar.tsx`, `src/components/StatusBar.tsx`, `src/components/Sidebar.tsx`

**Key work:**
- Rewrite `tokens.css`: rename all existing tokens, add new semantic + spacing tokens
- Global token rename sweep: find-replace all old `--bg-0`…`--bg-4`, `--fg-0`…`--fg-3`, `--line`, `--line-soft`, `--accent-fg` references across every file in `src/` before dispatching G2/G3/G4
- App.tsx layout adds a `{/* bisect banner slot */}` empty `<div class="bisect-slot">` — G4 implements `BisectBanner.tsx`; the integration pass wires the import
- App layout: 6-band flex column (titlebar 38px, toolbar 52px, bisect banner conditional, main 3-col grid, terminal panel conditional, status bar 28px)
- Titlebar: macOS traffic lights, repo tabs (status dot, close, new), right cluster (bell, settings, OS chrome)
- Toolbar: 8 groups separated by 1×20px dividers; 28×28 icon buttons; tooltip with kbd shortcut (dark bg, mono kbd right, fade+slide 0.12s/0.14s)
- Sidebar: all 7 sections (Local/Remotes/PRs/Tags/Stashes/Worktrees/Submodules) with `grid-template-rows` collapse animation 220ms cubic-bezier(.2,.7,.3,1); footer with density toggle
- StatusBar: mono 11.5px, branch dot, ↑↓ counts, changed count, +/-, bisect indicator, toast region, synced pill, terminal toggle

**New dependencies:** none

---

### G2 — History
**Files:** `src/components/Graph.tsx`, `src/components/CommitFilter.tsx`, `src/components/CommitContextMenu.tsx`, `src/dnd.ts` (new), `src/components/AggregatedGraph.tsx`

**Key work:**
- Commit list: `@tanstack/solid-virtual` virtualization; `var(--row-h)` row height; grid `56px 1fr auto auto auto`; TypeBadge + RefChip primitives; WIP row with dashed pulsing ring SVG; double-click → Commit Details modal
- Graph SVG renderer: stable lane allocation (column per branch tip, recycle on branch end); straight lines + cubic bezier on lane changes; WIP node dashed pulsing circle; bisect highlighting
- Filter row: search input with "Ask AI" pill trigger (opens Semantic Search modal); scope segmented control (All/Local/Current); commit count; filter funnel
- DnD engine (`dnd.ts`): `useDraggable` + `useDropTarget` hooks; 4px deadzone; spring ghost follow (0.32 lerp, `requestAnimationFrame`); radial action menu on multi-action drop (semicircle r=84px); `gitsu-drop-target-accept`/`-hover` CSS classes; Escape cancels
- Action map: `commit|commit` → cherry-pick/reorder/reset; `commit|branch` → cherry-pick/reset-branch; `branch|branch` → merge/rebase/compare; `file|stage` → stage; `file|unstage` → unstage

**New dependencies:** `@tanstack/solid-virtual`

---

### G3 — Working Tree
**Files:** `src/components/Diff.tsx`, `src/components/Staging.tsx`, `src/components/BlameGutter.tsx`, `src/components/Composer.tsx` (new, replaces inline in App.tsx)

**Key work:**
- Diff viewer: CodeMirror 6 with custom gutters; file tabs strip; inline/split segmented toggle; blame gutter (178px, sha+age+author per line from `git blame --line-porcelain`); per-hunk staging chip ("Stage hunk" ↔ "✓ Hunk staged"); per-line stage checkbox (22px, opacity 0.25→1 on hover); split mode = two CodeMirror instances side-by-side with 1px border divider
- Staging panel: Staged section (min-height 48px, drop zone accept/hover states); Changes section (flex 1); FileRow = checkbox + status badge (14×14) + mono path
- Commit composer: Conventional/Gitmoji/Freeform template tabs; provider chip → AI Settings modal; subject row (type select + scope + subject, or emoji picker + subject); 72-char ruler + color-coded counter; body textarea (collapsible); AI row with streaming via Tauri event channel (`ai_stream`); Commit button (accent bg, scale .98 active)

**New dependencies:** `@codemirror/view`, `@codemirror/state`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/lang-diff`

---

### G4 — Overlays
**Files:** `src/components/modals/` (all modal files), `src/components/PRPanel.tsx`, `src/components/PullRequestPanel.tsx`, `src/components/IntegratedTerminal.tsx`, `src/components/BisectUI.tsx`

**Key work:**
- `ModalFrame` shared primitive: 12px radius, `shadow-pop`, border, 14×18 padded header, scrolling body `max-height: 82vh`, optional footer with `border-top bg-2`, `gitsu-fadein` 160-200ms on open, Escape closes
- Interactive Rebase modal (840px): drag-reorder rows; 6 action selects (pick/reword/squash/fixup/drop/exec) each color-coded; footer summary chips
- Conflict Resolver modal (1140px, 86vh): 260px file list / 1fr hunks; 3-column diff (Ours/Base/Theirs); per-hunk resolution chips; continue disabled until 0 unresolved
- AI Settings modal (680px): 4 provider cards with accent tints; model dropdown; API key field (keychain note); feature toggles; Test Connection feedback
- Repo Picker modal (620px): drop zone for folder drag; clone-from-URL row; recent repos list
- Bisect modal (520px) + Bisect Banner (conditional, orange gradient, Good/Bad/Skip/Abort)
- Semantic Search modal (640px): sparkle prompt + example chips; streaming result cards with AI reason
- Commit Details modal (720px): full commit metadata, files changed
- New Branch modal (460px), Stash modal (460px)
- Settings modal (820px, 80vh): 6 nav tabs; Appearance (theme cards, density seg, accent swatches); Authentication (OAuth providers); Shortcuts (2-col list)
- PR slide-over (540px from right): `gitsu-slideover` 260ms; left PR list with state+checks; right detail with AI Summary card; footer Merge/Mark ready
- Terminal panel: dark inside light; xterm.js; tab strip with 2px top accent border; `portable-pty` PTY via Tauri; prompt format `~/path git:(branch) ✗ cmd`

**New dependencies:** `@xterm/xterm`, `@xterm/addon-fit`

---

## State Management

### `src/stores/appStore.ts` (replaces `settingsStore.ts` + `workspaceStore.ts`)
```ts
tabs: RepoTab[], activeTabId: string
terminalOpen: boolean, prPanelOpen: boolean
activeModal: { name: string, props: unknown } | null
theme: 'light'|'dark'|'system'
density: 'compact'|'regular'|'comfy'   // drives --row-h: 28px / 32px / 38px
accent: string
aiConfig: { provider, model, apiKeyRef, features: { commitMsg, prSummary, semanticSearch } }
recentAction: string | null
```

### `src/stores/repoStore.ts` (rewritten)
```ts
selectedCommitSha: string | null
selectedFilePath: string | null
diffMode: 'inline'|'split'
blameOn: boolean
commitFilter: string
commitScope: 'all'|'local'|'current'
openSidebarSections: Record<string, boolean>
stagedFiles: Set<string>
commitDraft: { template: 'conventional'|'gitmoji'|'freeform', type, scope, emoji, subject, body, push: boolean }
bisect: { active: boolean, good: string, bad: string, current: string, total: number, remaining: number }
```

### `src/stores/dragStore.ts` (new)
```ts
dragging: false|true|'menu'
source: { kind: 'commit'|'branch'|'file'|'wip', id: string, payload: unknown, ghost: (rect) => JSX.Element } | null
hover: { kind: string, id: string } | null
actions: DragAction[]
pointer: { x: number, y: number }
```

`onboardingStore.ts` unchanged.

---

## IPC / Type Contracts

New `src/types.ts` to export all DTOs matching the handoff's `data.jsx` shapes:
`CommitDTO`, `BranchDTO`, `FileChangeDTO`, `PRDTO`, `HunkDTO`, `LineDTO`, `BlameLineDTO`

New `GitOp` tagged enum variants in `src-tauri/src/main.rs` (non-exhaustive — extend as needed):
`Stage`, `StageHunk`, `StageLine`, `Unstage`, `Blame`, `BisectStart/Good/Bad/Skip/Abort`, `WorktreeAdd/Remove/List`, `SubmoduleUpdate`, `ConflictList/Resolve/Abort/Continue`, `StashCreate/Apply/Pop/Drop`, `TagCreate`, `Rebase({ onto, plan: RebasePlan })`, `ai_stream` Tauri event channel.

---

## Animations

All keyframes in `tokens.css`:
- `gitsu-fadein`: opacity 0→1 + translateY 4px→0, 160-200ms cubic-bezier(.2,.7,.3,1)
- `gitsu-slideover`: translateX(40px)→0 + opacity, 260ms cubic-bezier(.2,.7,.3,1)
- `gitsu-pulse`: box-shadow pulse, 1200ms infinite ease-in-out
- `gitsu-spin`: rotate 360deg, 1000ms infinite linear
- `gitsu-shimmer`: background-position, 1800ms infinite ease-in-out
- `gitsu-dashflow`: stroke-dashoffset flow, 2000ms infinite linear

`@media (prefers-reduced-motion: reduce)`: disable infinite-loop keyframes; shorten transitions to ≤80ms.

---

## Execution Order

1. **Finalize tokens.css** (in main, before dispatching parallel groups)
2. **Dispatch G1, G2, G3, G4** in parallel via `dispatching-parallel-agents`
3. **Merge G1** into main first (shell + tokens foundation)
4. **Merge G2, G3, G4** in any order (no file conflicts between them)
5. **Integration pass**: wire all stores to all components, verify IPC contract, run `tsc` + `cargo clippy`
6. **Update FEATURES.md** to mark all implemented features ✅

---

## Hard Rules (from design handoff)

- Geist body, Geist Mono for code-shaped data only. Never mix.
- Same 5-lane branch color set. Recycle hues, don't add a 7th.
- Persimmon accent reserved for HEAD, primary buttons, focus rings, drop-target hovers, current-branch swatch.
- No emoji in UI chrome. Use the icon set from `src/icons.tsx`.
- Flat panels; shadows only on floating surfaces (modals, popovers, toasts, drag ghost).
- All row heights drive off `--row-h`. No hardcoded heights.
- Hover ≠ active ≠ selected. Three distinct visual states required everywhere.
