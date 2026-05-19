# Gitsu Refined — G2: History

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the commit history panel — virtualized commit list with TypeBadge/RefChip primitives, new SVG graph renderer with lane allocation, filter row, drag-and-drop engine with spring ghost and radial action menu.

**Architecture:** `CommitFilter` sits above the commit list. `Graph` renders commits + SVG lanes together in a virtualized list (each row = graph SVG segment + commit metadata). `dnd.ts` is a standalone drag/drop engine with no JSX dependency — it exports hooks `useDraggable` and `useDropTarget`.

**Tech Stack:** SolidJS, `@tanstack/solid-virtual`, CSS custom properties, `requestAnimationFrame`

**Prerequisites:** P0 Foundation plan completed and merged to main.

---

### Task 1: Shared primitives — TypeBadge and RefChip

**Files:**
- Create: `src/components/primitives.tsx`

These are used by both the commit list and modals. Build them once here.

- [ ] **Step 1: Write the file**

```tsx
import type { CommitType, RefKind } from '../types';

// ── TypeBadge ─────────────────────────────────────────────────────────────────

interface TypeBadgeProps { type: CommitType }

const TYPE_COLORS: Record<NonNullable<CommitType>, string> = {
  feat:  'var(--feat)',
  fix:   'var(--fix)',
  chore: 'var(--chore)',
  WIP:   'var(--fg-4)',
};
const TYPE_BG: Record<NonNullable<CommitType>, string> = {
  feat:  'var(--feat-soft)',
  fix:   'var(--fix-soft)',
  chore: 'var(--chore-soft)',
  WIP:   'var(--bg-3)',
};

export function TypeBadge(props: TypeBadgeProps) {
  if (!props.type) return null;
  return (
    <span
      class="type-badge"
      style={`color:${TYPE_COLORS[props.type]};background:${TYPE_BG[props.type]}`}
    >
      {props.type.toUpperCase()}
    </span>
  );
}

// ── RefChip ───────────────────────────────────────────────────────────────────

interface RefChipProps { name: string; kind: RefKind; color?: string }

const REF_STYLES: Record<RefKind, string> = {
  HEAD:   'background:var(--accent);color:white',
  local:  'background:var(--bg-3);color:var(--fg-2)',
  remote: 'background:var(--bg-3);color:var(--fg-3)',
  tag:    'background:rgba(161,98,7,0.15);color:#a16207',
};

export function RefChip(props: RefChipProps) {
  return (
    <span
      class="ref-chip"
      style={props.color ? `background:${props.color}20;color:${props.color}` : REF_STYLES[props.kind]}
    >
      {props.name}
    </span>
  );
}
```

- [ ] **Step 2: Add CSS to tokens.css**

```css
/* ── Primitives ──────────────────────────────────────────────────────────── */
.type-badge {
  font-size: 10px;
  font-weight: 600;
  font-family: 'Geist Mono', monospace;
  padding: 1px 5px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
  white-space: nowrap;
}

.ref-chip {
  font-family: 'Geist Mono', monospace;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  flex-shrink: 0;
}
```

---

### Task 2: CommitFilter.tsx — filter row

**Files:**
- Modify: `src/components/CommitFilter.tsx`

Reference: README §5a Filter row — 56px tall, search input + scope segmented + count + funnel.

- [ ] **Step 1: Rewrite CommitFilter**

```tsx
import { commitFilter, setCommitFilter, commitScope, setCommitScope } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import type { CommitScope } from '../stores/repoStore';

interface CommitFilterProps { count: number }

const SCOPES: CommitScope[] = ['all', 'local', 'current'];
const SCOPE_LABELS: Record<CommitScope, string> = { all: 'All', local: 'Local', current: 'Current' };

export function CommitFilter(props: CommitFilterProps) {
  return (
    <div class="filter-row">
      <div class="filter-search">
        <svg class="filter-search-icon" width="14" height="14" viewBox="0 0 14 14" fill="none">
          <circle cx="6" cy="6" r="4" stroke="currentColor" stroke-width="1.3"/>
          <path d="M9.5 9.5l2.5 2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <input
          class="filter-input"
          type="text"
          placeholder="Search commits…"
          value={commitFilter()}
          onInput={e => setCommitFilter(e.currentTarget.value)}
        />
        <button
          class="filter-ai-pill"
          onClick={() => openModal('search')}
          title="Semantic search (⌘P)"
        >
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
            <path d="M5.5 1l.8 2.4L8.7 4l-2.4.8L5.5 7.2l-.8-2.4L2.3 4l2.4-.8L5.5 1Z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
          </svg>
          Ask AI
        </button>
      </div>

      <div class="filter-scope">
        {SCOPES.map(s => (
          <button
            class="scope-btn"
            classList={{ active: commitScope() === s }}
            onClick={() => setCommitScope(s)}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
      </div>

      <span class="filter-count">{props.count} commits</span>

      <button class="filter-funnel" title="Filter options">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <path d="M2 3.5h10M4 7h6M6 10.5h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
      </button>
    </div>
  );
}
```

- [ ] **Step 2: Add filter row CSS**

```css
/* ── Filter row ──────────────────────────────────────────────────────────── */
.filter-row {
  height: 56px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.filter-search {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 0 8px;
  height: 32px;
  transition: border-color 120ms;
}
.filter-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.filter-search-icon { color: var(--fg-4); flex-shrink: 0; }
.filter-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  color: var(--fg);
  font-size: 12.5px;
  font-family: 'Geist', sans-serif;
}
.filter-input::placeholder { color: var(--fg-4); }

.filter-ai-pill {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent-soft);
  color: var(--accent-2);
  font-size: 11.5px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms;
}
.filter-ai-pill:hover { background: var(--accent-soft-2); }

.filter-scope {
  display: flex;
  align-items: center;
  background: var(--bg-2);
  border-radius: 20px;
  padding: 2px;
  gap: 1px;
  flex-shrink: 0;
}
.scope-btn {
  padding: 3px 10px;
  border-radius: 16px;
  border: none;
  background: transparent;
  color: var(--fg-3);
  font-size: 12px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  transition: background 120ms, color 120ms;
}
.scope-btn:hover  { color: var(--fg-2); }
.scope-btn.active { background: var(--bg); color: var(--fg); box-shadow: var(--shadow-sm); }

.filter-count {
  font-family: 'Geist Mono', monospace;
  font-size: 12px;
  color: var(--fg-4);
  flex-shrink: 0;
}

.filter-funnel {
  width: 28px; height: 28px;
  border-radius: var(--radius-md);
  border: none;
  background: transparent;
  color: var(--fg-3);
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 120ms;
  flex-shrink: 0;
}
.filter-funnel:hover { background: var(--bg-2); color: var(--fg); }
```

---

### Task 3: Graph.tsx — new commit graph with virtualized list

**Files:**
- Modify: `src/components/Graph.tsx`

Reference: README §5b Commit list + §5 graph notes. The graph SVG rail is 56px wide. Each row is `var(--row-h)` (32px regular). Lane colors cycle through `--lane-0`…`--lane-4`.

Lane allocation algorithm (must match `graph.jsx` behavior):
- Maintain a `lanes: (sha|null)[]` array
- For each commit in render order: assign to the lane that currently holds this sha (parent tracking), or find the first free lane, or push a new lane
- Mark parent commits as "claimed" in the lane they'll appear in
- Recycle a lane when its commit has been rendered and all children have been processed

- [ ] **Step 1: Write the lane allocator**

Create a pure TypeScript function (no SolidJS) at top of `Graph.tsx`:

```ts
const LANE_COLORS = ['#d97757','#7a5cd9','#2b7a3d','#3b82f6','#c93e3e'];

interface LaneCommit {
  sha:      string;
  parents:  string[];
  lane:     number;
  color:    string;
  edges:    Edge[];
}

interface Edge {
  fromLane: number;
  toLane:   number;
  fromY:    number;  // row index
  toY:      number;
}

function allocateLanes(commits: Array<{ sha: string; parents: string[] }>): LaneCommit[] {
  const lanes: (string | null)[] = [];        // sha currently expected in each lane
  const result: LaneCommit[] = [];
  const shaToLane = new Map<string, number>(); // pre-reserved lanes for parents

  for (const commit of commits) {
    // Find or claim a lane for this commit
    let lane = shaToLane.get(commit.sha);
    if (lane === undefined) {
      const free = lanes.indexOf(null);
      lane = free >= 0 ? free : lanes.length;
    }
    lanes[lane] = null;  // current commit consumed

    const color = LANE_COLORS[lane % LANE_COLORS.length];

    // Reserve lanes for parents
    const edges: Edge[] = [];
    for (let pi = 0; pi < commit.parents.length; pi++) {
      const pSha = commit.parents[pi];
      if (shaToLane.has(pSha)) continue; // already reserved
      const pLane = pi === 0
        ? lane  // first parent stays in same lane
        : (() => { const f = lanes.indexOf(null); return f >= 0 ? f : lanes.length; })();
      lanes[pLane] = pSha;
      shaToLane.set(pSha, pLane);
      if (pLane !== lane) {
        edges.push({ fromLane: lane, toLane: pLane, fromY: result.length, toY: -1 });
      }
    }

    shaToLane.delete(commit.sha);
    result.push({ sha: commit.sha, parents: commit.parents, lane, color, edges });
  }
  return result;
}
```

- [ ] **Step 2: Virtualized commit list**

Replace the Graph component body with a virtualized list using `@tanstack/solid-virtual`:

```tsx
import { createVirtualizer } from '@tanstack/solid-virtual';
import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { selectedCommitSha, setSelectedCommitSha, commitFilter, commitScope } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import type { CommitInfo } from '../types';
import { TypeBadge, RefChip } from './primitives';
// allocateLanes and LANE_COLORS are defined at the top of this same file — do NOT create a separate graphLanes file

interface GraphProps { repoId: string | null }

export function Graph(props: GraphProps) {
  const [commits,  setCommits]  = createSignal<CommitInfo[]>([]);
  const [laidOut,  setLaidOut]  = createSignal<ReturnType<typeof allocateLanes>>([]);
  let scrollEl: HTMLDivElement;

  const virtualizer = createVirtualizer({
    get count()       { return commits().length; },
    getScrollElement: () => scrollEl,
    estimateSize:     () => 32, // var(--row-h) default
    overscan:         10,
  });

  createEffect(async () => {
    const id = props.repoId;
    if (!id) { setCommits([]); return; }
    try {
      const result = await invoke<CommitInfo[]>('cmd_get_commits', {
        repoId: id,
        filter: commitFilter(),
        scope:  commitScope(),
        limit:  5000,
      });
      setCommits(result);
      setLaidOut(allocateLanes(result.map(c => ({ sha: c.sha, parents: c.parents }))));
    } catch {}
  });

  function handleRowClick(sha: string) {
    setSelectedCommitSha(prev => prev === sha ? null : sha);
  }

  function handleRowDblClick(sha: string) {
    openModal('commit-details', sha);
  }

  const items = () => virtualizer.getVirtualItems();

  return (
    <div class="graph-container" ref={el => scrollEl = el}>
      <div style={`height: ${virtualizer.getTotalSize()}px; position: relative`}>
        <For each={items()}>
          {(row) => {
            const commit  = () => commits()[row.index];
            const laid    = () => laidOut()[row.index];
            const isSelected = () => selectedCommitSha() === commit()?.sha;
            const isWip   = () => commit()?.sha === 'WIP';

            return (
              <div
                class="commit-row"
                classList={{ selected: isSelected(), wip: isWip() }}
                style={`position:absolute;top:${row.start}px;width:100%;height:${row.size}px`}
                onClick={() => handleRowClick(commit()?.sha ?? '')}
                onDblClick={() => handleRowDblClick(commit()?.sha ?? '')}
              >
                {/* Graph rail */}
                <div class="commit-graph-rail">
                  <GraphRail
                    rowIndex={row.index}
                    laid={laid()}
                    totalLanes={Math.max(1, laidOut().reduce((m,l) => Math.max(m, l?.lane ?? 0), 0) + 1)}
                    isWip={isWip()}
                  />
                </div>

                {/* Main cell */}
                <div class="commit-main">
                  <Show when={commit()}>
                    {/* TypeBadge derived from commit message */}
                    <TypeBadge type={getCommitType(commit()!.message_short)} />
                    <span class="commit-subject">{commit()!.message_short}</span>
                  </Show>
                </div>

                {/* Author */}
                <div class="commit-author">
                  <AuthorAvatar name={commit()?.author ?? ''} />
                  <span class="commit-author-name">{commit()?.author ?? ''}</span>
                </div>

                {/* Hash */}
                <span class="commit-hash">{commit()?.sha.slice(0, 7)}</span>

                {/* Time */}
                <span class="commit-time">{formatRelTime(commit()?.date ?? 0)}</span>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function getCommitType(msg: string): import('../types').CommitType {
  if (msg.startsWith('feat'))  return 'feat';
  if (msg.startsWith('fix'))   return 'fix';
  if (msg.startsWith('chore')) return 'chore';
  if (msg === 'WIP')           return 'WIP';
  return null;
}

function AuthorAvatar(props: { name: string }) {
  const hue = () => [...props.name].reduce((h, c) => h + c.charCodeAt(0), 0) % 360;
  const initials = () => props.name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div
      class="author-avatar"
      style={`background: hsl(${hue()}, 55%, 45%)`}
    >
      {initials()}
    </div>
  );
}

function formatRelTime(unix: number): string {
  if (!unix) return '';
  const diff = Math.floor((Date.now() / 1000 - unix));
  if (diff < 60)   return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff/60)}m`;
  if (diff < 86400)return `${Math.floor(diff/3600)}h`;
  return `${Math.floor(diff/86400)}d`;
}
```

- [ ] **Step 3: GraphRail SVG component**

```tsx
interface GraphRailProps {
  rowIndex:   number;
  laid:       LaneCommit | undefined;
  totalLanes: number;
  isWip:      boolean;
}

const LANE_W = 16; // px per lane
const DOT_R  = 4;

function GraphRail(props: GraphRailProps) {
  const w = () => Math.max(56, props.totalLanes * LANE_W + 8);
  const cx = () => (props.laid?.lane ?? 0) * LANE_W + 12;
  const cy = 16; // center of 32px row
  const color = () => props.laid?.color ?? LANE_COLORS[0];

  return (
    <svg width={w()} height="32" style="overflow:visible">
      {/* Vertical lines through occupied lanes above this row */}
      {/* (straight lines for commits in same lane) */}
      <line
        x1={cx()} y1="0" x2={cx()} y2="32"
        stroke={color()} stroke-width="1.5"
      />

      {/* Dot */}
      <Show when={!props.isWip}>
        <circle cx={cx()} cy={cy} r={DOT_R} fill={color()} />
      </Show>

      {/* WIP pulsing dashed ring */}
      <Show when={props.isWip}>
        <circle
          cx={cx()} cy={cy} r={DOT_R + 4}
          fill="none"
          stroke={color()}
          stroke-width="1.5"
          stroke-dasharray="4 3"
          style="animation: gitsu-spin 12s linear infinite"
        />
        <circle cx={cx()} cy={cy} r={DOT_R} fill={color()} />
      </Show>
    </svg>
  );
}
```

- [ ] **Step 4: Add commit list CSS**

```css
/* ── Commit list ─────────────────────────────────────────────────────────── */
.graph-container {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

.commit-row {
  display: grid;
  grid-template-columns: 56px 1fr auto auto auto;
  align-items: center;
  gap: 0;
  height: var(--row-h);
  cursor: pointer;
  transition: background 120ms linear;
}
.commit-row:hover    { background: var(--bg-2); }
.commit-row.selected { background: var(--accent-soft); }
.commit-row.wip      { font-style: italic; }

.commit-graph-rail {
  width: 56px;
  height: var(--row-h);
  overflow: hidden;
  flex-shrink: 0;
}

.commit-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0 8px;
}

.commit-subject {
  font-size: 12.5px;
  color: var(--fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.commit-author {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  flex-shrink: 0;
}
.author-avatar {
  width: 14px; height: 14px;
  border-radius: 50%;
  font-size: 7px;
  font-weight: 700;
  color: white;
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
}
.commit-author-name {
  font-size: 12px;
  color: var(--fg-2);
  white-space: nowrap;
}

.commit-hash {
  font-family: 'Geist Mono', monospace;
  font-size: 11.5px;
  color: var(--fg-3);
  padding: 0 8px;
  flex-shrink: 0;
}

.commit-time {
  font-size: 11.5px;
  color: var(--fg-3);
  text-align: right;
  min-width: 50px;
  padding: 0 8px 0 0;
  flex-shrink: 0;
}
```

---

### Task 4: DnD engine

**Files:**
- Create: `src/dnd.ts`

Reference: README §Drag-and-Drop engine. Spring: `vx/vy` lerp factor `0.32`. Ghost offset: `+12, +8` from pointer. Deadzone: `4px`.

- [ ] **Step 1: Write dnd.ts**

```typescript
import {
  dragging, setDragging,
  dragSource, setDragSource,
  dragHover, setDragHover,
  dragActions, setDragActions,
  dragPointer, setDragPointer,
  startDrag, endDrag, showRadialMenu,
  DND_ACTION_MAP,
} from './stores/dragStore';
import type { DragSource, DropTarget } from './stores/dragStore';

// ── Spring ghost ───────────────────────────────────────────────────────────────

let ghostEl: HTMLElement | null = null;
let ghostX = 0, ghostY = 0;
let vx = 0, vy = 0;
let rafId = 0;

function animateGhost() {
  const ptr = dragPointer();
  const targetX = ptr.x + 12;
  const targetY = ptr.y + 8;
  vx += (targetX - ghostX) * 0.32;
  vy += (targetY - ghostY) * 0.32;
  vx *= 0.7; vy *= 0.7;
  ghostX += vx; ghostY += vy;
  if (ghostEl) {
    ghostEl.style.transform = `translate3d(${ghostX}px,${ghostY}px,0)`;
  }
  rafId = requestAnimationFrame(animateGhost);
}

function mountGhost(sourceEl: HTMLElement) {
  ghostEl = document.createElement('div');
  ghostEl.className = 'dnd-ghost';
  ghostEl.innerHTML = sourceEl.outerHTML;
  ghostEl.style.cssText = `
    position: fixed; top: 0; left: 0; pointer-events: none; z-index: 9999;
    opacity: 0.85; box-shadow: var(--shadow-pop); border-radius: var(--radius-md);
    background: var(--bg-2); padding: 6px 12px;
  `;
  document.body.appendChild(ghostEl);
  rafId = requestAnimationFrame(animateGhost);
}

function unmountGhost() {
  cancelAnimationFrame(rafId);
  ghostEl?.remove();
  ghostEl = null;
  vx = 0; vy = 0;
}

// ── Drop target registry ───────────────────────────────────────────────────────

interface RegisteredTarget {
  el:      HTMLElement;
  target:  DropTarget;
  accepts: string[];
  onDrop:  (info: DropInfo) => void;
}

interface DropInfo {
  action:       string;
  sourceKind:   string;
  sourceId:     string;
  sourcePayload: unknown;
  targetKind:   string;
  targetId:     string;
}

const targets: RegisteredTarget[] = [];

export function registerDropTarget(
  el: HTMLElement,
  target: DropTarget,
  accepts: string[],
  onDrop: (info: DropInfo) => void
): () => void {
  const entry = { el, target, accepts, onDrop };
  targets.push(entry);
  return () => {
    const i = targets.indexOf(entry);
    if (i >= 0) targets.splice(i, 1);
  };
}

function hitTest(x: number, y: number): RegisteredTarget | null {
  const src = dragSource();
  if (!src) return null;
  const matching = targets
    .filter(t => t.accepts.includes(src.kind))
    .filter(t => {
      const r = t.el.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    })
    .sort((a, b) => {
      const ra = a.el.getBoundingClientRect();
      const rb = b.el.getBoundingClientRect();
      return (ra.width * ra.height) - (rb.width * rb.height); // smallest area wins
    });
  return matching[0] ?? null;
}

function applyDropTargetClasses() {
  const src = dragSource();
  if (!src) return;
  for (const t of targets) {
    if (t.accepts.includes(src.kind)) {
      t.el.classList.add('gitsu-drop-target-accept');
    }
  }
}

function clearDropTargetClasses() {
  for (const t of targets) {
    t.el.classList.remove('gitsu-drop-target-accept', 'gitsu-drop-target-hover');
  }
}

// ── Global drag listeners ──────────────────────────────────────────────────────

let startX = 0, startY = 0;
let pendingSource: { src: DragSource; el: HTMLElement } | null = null;
let didStartDrag = false;

function onMouseMove(e: MouseEvent) {
  setDragPointer({ x: e.clientX, y: e.clientY });

  if (pendingSource && !didStartDrag) {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.sqrt(dx*dx + dy*dy) > 4) {
      didStartDrag = true;
      ghostX = e.clientX + 12;
      ghostY = e.clientY + 8;
      mountGhost(pendingSource.el);
      startDrag(pendingSource.src);
      applyDropTargetClasses();
    }
    return;
  }

  if (!dragging() || dragging() === 'menu') return;

  const hit = hitTest(e.clientX, e.clientY);
  const prev = dragHover();

  if (hit?.target.id !== prev?.id) {
    if (prev) {
      const prevEl = targets.find(t => t.target.id === prev.id);
      prevEl?.el.classList.remove('gitsu-drop-target-hover');
    }
    if (hit) {
      hit.el.classList.add('gitsu-drop-target-hover');
      setDragHover(hit.target);
    } else {
      setDragHover(null);
    }
  }
}

function onMouseUp(e: MouseEvent) {
  if (!didStartDrag) {
    pendingSource = null;
    return;
  }

  const hit = hitTest(e.clientX, e.clientY);
  const src = dragSource();

  unmountGhost();
  clearDropTargetClasses();

  if (hit && src) {
    const key = `${src.kind}|${hit.target.kind}`;
    const actions = DND_ACTION_MAP[key] ?? [];

    if (actions.length === 1) {
      hit.onDrop({
        action: actions[0].action,
        sourceKind: src.kind, sourceId: src.id, sourcePayload: src.payload,
        targetKind: hit.target.kind, targetId: hit.target.id,
      });
      endDrag();
    } else if (actions.length > 1) {
      showRadialMenu(actions);
      // Radial menu fires the drop via dispatchRadialAction()
    } else {
      endDrag();
    }
  } else {
    endDrag();
  }

  pendingSource = null;
  didStartDrag = false;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && dragging()) {
    unmountGhost();
    clearDropTargetClasses();
    endDrag();
    pendingSource = null;
    didStartDrag = false;
  }
}

// Install global listeners once
if (typeof window !== 'undefined') {
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup',   onMouseUp);
  window.addEventListener('keydown',   onKeyDown);
}

// ── useDraggable hook ─────────────────────────────────────────────────────────

export function useDraggable(source: DragSource) {
  return {
    onMouseDown(e: MouseEvent) {
      if (e.button !== 0) return;
      startX = e.clientX;
      startY = e.clientY;
      pendingSource = { src: source, el: e.currentTarget as HTMLElement };
      didStartDrag = false;
    },
  };
}

// ── Radial menu dispatch ──────────────────────────────────────────────────────

export function dispatchRadialAction(action: string) {
  const src = dragSource();
  const hover = dragHover();
  if (!src || !hover) { endDrag(); return; }
  const t = targets.find(t => t.target.id === hover.id);
  if (t) {
    t.onDrop({
      action,
      sourceKind: src.kind, sourceId: src.id, sourcePayload: src.payload,
      targetKind: hover.kind, targetId: hover.id,
    });
  }
  endDrag();
}
```

- [ ] **Step 2: Add RadialMenu component**

Create `src/components/RadialMenu.tsx`:

```tsx
import { Show, For } from 'solid-js';
import { dragging, dragPointer, dragActions, endDrag } from '../stores/dragStore';
import { dispatchRadialAction } from '../dnd';

export function RadialMenu() {
  const RADIUS = 84;

  const visible = () => dragging() === 'menu';
  const actions = () => dragActions();
  const center  = () => dragPointer();

  function chipPosition(index: number, total: number) {
    // Arrange on upper semicircle (180° arc)
    const startAngle = -180;
    const step = total > 1 ? 180 / (total - 1) : 0;
    const angleDeg = startAngle + index * step;
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: center().x + RADIUS * Math.cos(rad),
      y: center().y + RADIUS * Math.sin(rad),
    };
  }

  return (
    <Show when={visible()}>
      {/* Backdrop */}
      <div
        class="radial-backdrop"
        onClick={() => endDrag()}
      />
      <For each={actions()}>
        {(action, i) => {
          const pos = () => chipPosition(i(), actions().length);
          return (
            <button
              class="radial-chip"
              classList={{ danger: !!action.danger }}
              style={`position:fixed;left:${pos().x}px;top:${pos().y}px;transform:translate(-50%,-50%)`}
              onClick={() => dispatchRadialAction(action.action)}
            >
              {action.label}
            </button>
          );
        }}
      </For>
    </Show>
  );
}
```

- [ ] **Step 3: Add RadialMenu CSS**

```css
/* ── Radial menu ─────────────────────────────────────────────────────────── */
.radial-backdrop {
  position: fixed; inset: 0; z-index: 998;
}

.radial-chip {
  position: fixed;
  z-index: 999;
  padding: 6px 14px;
  border-radius: var(--radius-xl);
  border: 1px solid var(--border);
  background: var(--bg-2);
  color: var(--fg);
  font-size: 12.5px;
  font-family: 'Geist', sans-serif;
  cursor: pointer;
  box-shadow: var(--shadow-md);
  animation: gitsu-fadein 160ms cubic-bezier(.2,.7,.3,1) both;
  transition: background 120ms, transform 80ms;
}
.radial-chip:hover   { background: var(--bg-3); transform: translate(-50%,-50%) scale(1.04); }
.radial-chip:active  { transform: translate(-50%,-50%) scale(0.96); }
.radial-chip.danger  { color: var(--removed); border-color: var(--removed); }
```

- [ ] **Step 4: Mount RadialMenu in App.tsx**

In `App.tsx`, add `<RadialMenu />` inside the app-shell div (alongside ToastContainer):

```tsx
import { RadialMenu } from './components/RadialMenu';
// ...
<RadialMenu />
```

---

### Task 5: Commit and verify

- [ ] **Step 1: Run tsc**

```powershell
npx tsc --noEmit 2>&1 | Select-Object -First 40
```

Fix any type errors. The graph component must compile without errors.

- [ ] **Step 2: Update FEATURES.md**

```markdown
- ✅ G2 History: virtualized commit list, TypeBadge/RefChip, graph lane allocator, DnD engine, radial menu — 2026-05-18
```

- [ ] **Step 3: Commit**

```powershell
rtk git add src/components/Graph.tsx src/components/CommitFilter.tsx src/components/primitives.tsx `
  src/components/RadialMenu.tsx src/dnd.ts FEATURES.md
rtk git commit -m "feat(g2): commit list, graph renderer, filter row, dnd engine"
```
