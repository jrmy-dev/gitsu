import { createVirtualizer } from '@tanstack/solid-virtual';
import { createSignal, createEffect, For, Show, onCleanup } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { selectedCommitSha, setSelectedCommitSha, commitFilter, commitScope, setCommitCount } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import type { CommitInfo, RefLabel, StashInfo } from '../types';
import { TypeBadge } from './primitives';
import { useDraggable, registerDropTarget } from '../dnd';
import { showToast } from './Toast';
import { CommitContextMenu } from './CommitContextMenu';

// ── Lane allocator ────────────────────────────────────────────────────────────

const LANE_COLORS = ['#d97757','#7a5cd9','#3b82f6','#2b9e5c','#c93e3e','#b07d2e','#2b7a7a','#9b59b6','#e67e22'];

interface MergeEdge {
  fromLane: number;
  toLane:   number;
  kind:     'diverge' | 'converge'; // diverge = branch out below, converge = branch in from above
}

interface RowLayout {
  sha:             string;
  lane:            number;
  color:           string;
  isMerge:         boolean;
  hasContinuation: boolean; // own lane has a parent assigned below
  activeLanes:     Array<{ lane: number; color: string }>;
  convergingLanes: number[]; // these lanes only draw their LOWER half (arc handles upper)
  mergeEdges:      MergeEdge[];
}

function allocateLanes(commits: Array<{ sha: string; parents: string[] }>): RowLayout[] {
  const laneAlloc = new Map<number, string>(); // lane → sha expected there
  const shaToLane = new Map<string, number>();
  const result: RowLayout[] = [];

  for (const commit of commits) {
    let lane = shaToLane.get(commit.sha);
    if (lane === undefined) {
      lane = 0;
      while (laneAlloc.has(lane)) lane++;
    }

    // Snapshot active lanes before freeing this commit's slot
    const activeLanes: Array<{ lane: number; color: string }> = [];
    for (const [l] of laneAlloc.entries()) {
      activeLanes.push({ lane: l, color: LANE_COLORS[l % LANE_COLORS.length] });
    }
    if (!activeLanes.find(al => al.lane === lane)) {
      activeLanes.push({ lane, color: LANE_COLORS[lane % LANE_COLORS.length] });
    }
    activeLanes.sort((a, b) => a.lane - b.lane);

    laneAlloc.delete(lane);
    shaToLane.delete(commit.sha);

    const mergeEdges:      MergeEdge[] = [];
    const convergingLanes: number[]    = [];
    let   hasContinuation              = false;

    for (let pi = 0; pi < commit.parents.length; pi++) {
      const pSha = commit.parents[pi];

      if (shaToLane.has(pSha)) {
        // Parent already tracked on another lane — draw convergence arc
        const pLane = shaToLane.get(pSha)!;
        if (pLane !== lane) {
          mergeEdges.push({ fromLane: pLane, toLane: lane, kind: 'converge' });
          convergingLanes.push(pLane);
        }
        continue;
      }

      let pLane: number;
      if (pi === 0) {
        pLane = lane;           // first parent continues straight down
        hasContinuation = true;
      } else {
        pLane = 0;
        while (laneAlloc.has(pLane)) pLane++;
        mergeEdges.push({ fromLane: lane, toLane: pLane, kind: 'diverge' });
      }
      laneAlloc.set(pLane, pSha);
      shaToLane.set(pSha, pLane);
    }

    result.push({
      sha:  commit.sha,
      lane,
      color:           LANE_COLORS[lane % LANE_COLORS.length],
      isMerge:         commit.parents.length >= 2,
      hasContinuation,
      activeLanes,
      convergingLanes,
      mergeEdges,
    });
  }

  return result;
}

// ── Graph component ───────────────────────────────────────────────────────────

const ROW_H = 32;

interface GraphProps { repoId: string | null }

interface CtxMenuState { sha: string; message: string; author: string; date: number; x: number; y: number }
interface RefCtxState  { name: string; kind: string; x: number; y: number }

export function Graph(props: GraphProps) {
  const [allCommits, setAllCommits] = createSignal<CommitInfo[]>([]);
  const [laidOut,    setLaidOut]    = createSignal<RowLayout[]>([]);
  const [stashShas,  setStashShas]  = createSignal<Set<string>>(new Set());
  const [refreshTick, setRefreshTick] = createSignal(0);
  const [ctxMenu,    setCtxMenu]    = createSignal<CtxMenuState | null>(null);
  const [refCtx,     setRefCtx]     = createSignal<RefCtxState | null>(null);
  let scrollEl!: HTMLDivElement;

  // Derived: filter-aware list used for rendering (flat mode when filter active)
  const isFiltered      = () => commitFilter().trim().length > 0;
  const displayCommits  = () => {
    const q = commitFilter().toLowerCase().trim();
    if (!q) return allCommits();
    return allCommits().filter(c =>
      c.message_short.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.sha.startsWith(q)
    );
  };
  // O(1) layout lookup by sha — works even when filter reorders indices
  const laidOutMap = () => {
    const m = new Map<string, RowLayout>();
    for (const l of laidOut()) if (l) m.set(l.sha, l);
    return m;
  };
  const totalLanes = () => Math.max(1, laidOut().reduce((m, l) => Math.max(m, (l?.lane ?? 0) + 1), 1));
  const graphW     = () => Math.max(56, totalLanes() * LANE_W + 8);

  const virtualizer = createVirtualizer({
    get count()       { return displayCommits().length; },
    getScrollElement: () => scrollEl,
    estimateSize:     () => ROW_H,
    overscan:         12,
  });

  // Load commits + stashes whenever repoId or refreshTick changes
  createEffect(async () => {
    refreshTick(); // reactive dependency
    const id = props.repoId;
    if (!id) { setAllCommits([]); setLaidOut([]); setCommitCount(0); return; }
    try {
      const [commitResult, stashResult] = await Promise.all([
        invoke<CommitInfo[]>('cmd_list_commits', { repoId: id, maxCount: 5000 }),
        invoke<StashInfo[]>('cmd_list_stashes', { repoId: id }),
      ]);
      if (props.repoId !== id) return;
      const stashCommits: CommitInfo[] = stashResult.map(s => ({
        sha:           s.sha,
        parents:       s.parent_sha ? [s.parent_sha] : [],
        author:        'Stash',
        author_email:  '',
        date:          0,
        message:       s.message,
        message_short: s.message.replace(/^(WIP on|On) \S+: /, ''),
        refs:          [{ name: `stash@{${s.index}}`, kind: 'tag' as const, is_head: false }],
      }));
      setStashShas(new Set(stashResult.map(s => s.sha)));

      // Insert each stash immediately BEFORE its parent commit so the lane
      // branches off at the correct position (matching GitKraken's placement).
      const byParent = new Map<string, CommitInfo[]>();
      const orphans:  CommitInfo[] = [];
      for (const s of stashCommits) {
        const p = s.parents[0];
        if (p) { if (!byParent.has(p)) byParent.set(p, []); byParent.get(p)!.push(s); }
        else   orphans.push(s);
      }
      const all: CommitInfo[] = [...orphans];
      for (const c of commitResult) {
        const attached = byParent.get(c.sha);
        if (attached) all.push(...attached);
        all.push(c);
      }

      setAllCommits(all);
      setCommitCount(commitResult.length);
      setLaidOut(allocateLanes(all.map(c => ({ sha: c.sha, parents: c.parents ?? [] }))));
    } catch {}
  });

  const refreshGraph = () => setRefreshTick(t => t + 1);

  // Keyboard navigation
  const selectedIndex = () => displayCommits().findIndex(c => c.sha === selectedCommitSha());
  function navigateBy(delta: number) {
    const all = displayCommits();
    const idx = selectedIndex();
    const next = Math.max(0, Math.min(all.length - 1, (idx < 0 ? 0 : idx) + delta));
    const c = all[next];
    if (c) { setSelectedCommitSha(c.sha); virtualizer.scrollToIndex(next, { align: 'auto' }); }
  }

  // Quick commit action helpers
  async function quickCherryPick(sha: string) {
    const id = props.repoId;
    if (!id) return;
    try {
      await invoke('cmd_cherry_pick', { repoId: id, commitSha: sha });
      showToast(`Cherry-picked ${sha.slice(0, 7)}`, 'success');
      refreshGraph();
    } catch (e: any) { showToast(e?.message ?? 'Cherry-pick failed', 'error'); }
  }
  function quickCreateBranch(sha: string) {
    const name = prompt('New branch name:');
    if (!name?.trim() || !props.repoId) return;
    invoke('cmd_create_branch', { repoId: props.repoId, name: name.trim(), fromSha: sha })
      .then(() => { showToast(`Branch "${name.trim()}" created`, 'success'); refreshGraph(); })
      .catch((e: any) => showToast(e?.message ?? 'Failed', 'error'));
  }

  return (
    <div class="graph-wrap-outer">
      {/* Sticky column header */}
      <div class="graph-header-row" style={`--graph-w: ${graphW()}px`}>
        <div class="graph-col-refs">REFS</div>
        <Show when={!isFiltered()}><div class="graph-col-graph"></div></Show>
        <div class="graph-col-msg">COMMIT</div>
        <div class="graph-col-author">AUTHOR</div>
        <div class="graph-col-sha">SHA</div>
        <div class="graph-col-time">TIME</div>
      </div>

      {/* Scrollable commit list */}
      <div
        class="graph-container"
        ref={el => (scrollEl = el)}
        style={`--graph-w: ${graphW()}px`}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown')  { e.preventDefault(); navigateBy(1); }
          if (e.key === 'ArrowUp')    { e.preventDefault(); navigateBy(-1); }
          if (e.key === 'Enter')      { const s = selectedCommitSha(); if (s && s !== 'WIP') openModal('commit-details', s); }
          if (e.key === 'Escape')     { setSelectedCommitSha(null); }
        }}
      >
        <div style={`height: ${virtualizer.getTotalSize()}px; position: relative`}>
          <For each={virtualizer.getVirtualItems()}>
            {(vrow) => {
              const commit     = () => displayCommits()[vrow.index];
              const laid       = () => laidOutMap().get(commit()?.sha ?? '');
              const isSelected = () => selectedCommitSha() === commit()?.sha;
              const isWip      = () => commit()?.sha === 'WIP';
              const isStash    = () => stashShas().has(commit()?.sha ?? '');
              const isSpecial  = () => isWip() || isStash();
              const isHead     = () => !isSpecial() && (commit()?.refs ?? []).some(r => r.is_head);

              const sha = () => commit()?.sha ?? '';
              const dnd = useDraggable({ kind: isSpecial() ? 'wip' : 'commit', id: sha(), payload: commit(), ghost: () => null as any });
              let rowEl!: HTMLDivElement;

              createEffect(() => {
                if (!rowEl || isSpecial()) return;
                const repoId = props.repoId;
                const clean = registerDropTarget(
                  rowEl,
                  { kind: 'commit', id: sha() },
                  ['commit', 'branch'],
                  async (info) => {
                    if (!repoId) return;
                    try {
                      if (info.action === 'cherry-pick') {
                        await invoke('cmd_cherry_pick', { repoId, commitSha: info.sourceId });
                        showToast(`Cherry-picked ${info.sourceId.slice(0, 7)}`, 'success');
                        refreshGraph();
                      } else if (info.action === 'reset') {
                        await invoke('cmd_reset', { repoId, toSha: sha(), mode: 'mixed' });
                        showToast(`Reset to ${sha().slice(0, 7)}`, 'success');
                        refreshGraph();
                      }
                    } catch (e: any) { showToast(e?.message ?? 'Operation failed', 'error'); }
                  }
                );
                onCleanup(clean);
              });

              return (
                <div
                  ref={el => rowEl = el}
                  class="commit-row"
                  classList={{ selected: isSelected(), wip: isWip(), stash: isStash(), head: isHead(), filtered: isFiltered() }}
                  style={`position:absolute;top:${vrow.start}px;width:100%;height:${ROW_H}px;${!isSpecial() ? 'cursor:pointer' : ''}`}
                  onMouseDown={isSpecial() ? undefined : dnd.onMouseDown}
                  onClick={() => setSelectedCommitSha(p => p === sha() ? null : sha())}
                  onDblClick={() => !isSpecial() && openModal('commit-details', sha())}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (isSpecial()) return;
                    const c = commit();
                    if (c) setCtxMenu({ sha: c.sha, message: c.message_short, author: c.author, date: c.date, x: e.clientX, y: e.clientY });
                  }}
                >
                  {/* Column 1 — branch/tag labels */}
                  <div class="commit-refs-col">
                    <Show when={(commit()?.refs ?? []).length > 0}>
                      <RefPills
                        refs={commit()!.refs}
                        laneColor={laid()?.color}
                        onRefContextMenu={(name, kind, x, y) => setRefCtx({ name, kind, x, y })}
                      />
                    </Show>
                  </div>

                  {/* Column 2 — graph rail (hidden in filter mode) */}
                  <Show when={!isFiltered()}>
                    <div class="commit-graph-rail">
                      <GraphRail
                        rowLayout={laid()}
                        rowH={ROW_H}
                        totalLanes={totalLanes()}
                        isWip={isWip()}
                        isStash={isStash()}
                        isSelected={isSelected()}
                      />
                    </div>
                  </Show>

                  {/* Column 3 — commit message */}
                  <div class="commit-main">
                    <Show when={commit()}>
                      <Show when={isStash()}>
                        <span class="stash-icon">⚑</span>
                      </Show>
                      <Show when={!isSpecial()}>
                        <TypeBadge type={getCommitType(commit()!.message_short ?? '')} />
                      </Show>
                      <span class="commit-subject" classList={{ 'wip-subject': isWip(), 'stash-subject': isStash() }}>
                        {commit()!.message_short}
                      </span>
                    </Show>
                  </div>

                  {/* Columns 4-6 — author / hash / time */}
                  <div class="commit-author">
                    <Show when={!isSpecial()}>
                      <AuthorAvatar name={commit()?.author ?? ''} />
                      <span class="commit-author-name">{commit()?.author ?? ''}</span>
                    </Show>
                  </div>
                  <span class="commit-hash">
                    <Show when={!isSpecial()}>{sha().slice(0, 7)}</Show>
                    <Show when={isWip()}><span style="color:var(--fix);font-style:italic;opacity:0.8">working tree</span></Show>
                    <Show when={isStash()}><span style="color:var(--accent);font-style:italic;opacity:0.7">stash</span></Show>
                  </span>
                  <span class="commit-time">
                    <Show when={!isSpecial()}>{formatRelTime(commit()?.date ?? 0)}</Show>
                  </span>

                  {/* Inline hover action buttons */}
                  <Show when={!isSpecial()}>
                    <div class="commit-actions">
                      <button
                        class="commit-action-btn"
                        title="Cherry-pick"
                        onClick={(e) => { e.stopPropagation(); quickCherryPick(sha()); }}
                      >
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                          <circle cx="8" cy="4" r="2"/><path d="M8 6v6M5 10c0 2 6 2 6 0"/>
                        </svg>
                        Pick
                      </button>
                      <button
                        class="commit-action-btn"
                        title="Create branch here"
                        onClick={(e) => { e.stopPropagation(); quickCreateBranch(sha()); }}
                      >
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                          <circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/>
                          <path d="M4 5v6M4 9c0-3 8-2 8-4"/>
                        </svg>
                        Branch
                      </button>
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </div>

      {/* Commit right-click context menu */}
      <Show when={ctxMenu()}>
        <CommitContextMenu
          commit={{ sha: ctxMenu()!.sha, message_short: ctxMenu()!.message, author: ctxMenu()!.author, date: ctxMenu()!.date }}
          repoId={props.repoId ?? ''}
          x={ctxMenu()!.x}
          y={ctxMenu()!.y}
          onClose={() => setCtxMenu(null)}
          onRefresh={refreshGraph}
        />
      </Show>

      {/* Ref pill right-click context menu */}
      <Show when={refCtx()}>
        <RefContextMenu
          name={refCtx()!.name}
          kind={refCtx()!.kind}
          x={refCtx()!.x}
          y={refCtx()!.y}
          repoId={props.repoId ?? ''}
          onClose={() => setRefCtx(null)}
          onRefresh={refreshGraph}
        />
      </Show>
    </div>
  );
}

// ── GraphRail SVG ─────────────────────────────────────────────────────────────

const LANE_W = 18;
const DOT_R  = 4;

interface GraphRailProps {
  rowLayout:  RowLayout | undefined;
  rowH:       number;
  totalLanes: number;
  isWip:      boolean;
  isStash:    boolean;
  isSelected: boolean;
}

function GraphRail(props: GraphRailProps) {
  const w    = () => Math.max(56, props.totalLanes * LANE_W + 8);
  const lane = () => props.rowLayout?.lane ?? 0;
  const cx   = () => lane() * LANE_W + 12;
  const mid  = () => props.rowH / 2;
  const clr  = () => props.rowLayout?.color ?? LANE_COLORS[0];
  const convergingSet = () => new Set(props.rowLayout?.convergingLanes ?? []);

  return (
    <svg width={w()} height={props.rowH} style="overflow:visible;display:block">
      {/* Vertical lane lines — each lane only draws the segment it owns */}
      <For each={props.rowLayout?.activeLanes ?? []}>
        {(al) => {
          const isOwnLane    = al.lane === lane();
          const isConverging = convergingSet().has(al.lane);
          // Converging lanes: their upper portion is replaced by the bezier arc
          const y1 = isConverging ? mid() : 0;
          // Own lane without continuation: stop at the dot, don't go below
          const y2 = (isOwnLane && !(props.rowLayout?.hasContinuation ?? true)) ? mid() : props.rowH;
          if (y1 >= y2) return null;
          return (
            <line
              x1={al.lane * LANE_W + 12} y1={y1}
              x2={al.lane * LANE_W + 12} y2={y2}
              stroke={al.color} stroke-width="1.5" stroke-linecap="round"
            />
          );
        }}
      </For>

      {/* Bezier arcs — diverge (branch out below dot) and converge (branch in from above) */}
      <For each={props.rowLayout?.mergeEdges ?? []}>
        {(edge) => {
          const x1 = edge.fromLane * LANE_W + 12;
          const x2 = edge.toLane   * LANE_W + 12;
          if (edge.kind === 'diverge') {
            // Start at commit dot, curve DOWN to new lane at bottom of row
            return (
              <path
                d={`M ${x1} ${mid()} C ${x1} ${props.rowH} ${x2} ${mid()} ${x2} ${props.rowH}`}
                fill="none"
                stroke={LANE_COLORS[edge.toLane % LANE_COLORS.length]}
                stroke-width="1.5" stroke-linecap="round"
              />
            );
          } else {
            // Start at top of row (other lane), curve DOWN to commit dot
            return (
              <path
                d={`M ${x1} 0 C ${x1} ${mid()} ${x2} 0 ${x2} ${mid()}`}
                fill="none"
                stroke={LANE_COLORS[edge.fromLane % LANE_COLORS.length]}
                stroke-width="1.5" stroke-linecap="round"
              />
            );
          }
        }}
      </For>

      {/* Commit dot */}
      <Show when={!props.isWip && !props.isStash}>
        <Show when={props.isSelected}>
          <circle cx={cx()} cy={mid()} r={DOT_R + 4} fill="none" stroke={clr()} stroke-width="1.5" opacity="0.35" />
        </Show>
        <circle
          cx={cx()} cy={mid()}
          r={props.rowLayout?.isMerge ? DOT_R + 1.5 : DOT_R}
          fill={clr()}
        />
        <Show when={props.rowLayout?.isMerge}>
          <circle cx={cx()} cy={mid()} r={DOT_R + 3} fill="none" stroke={clr()} stroke-width="1" opacity="0.3" />
        </Show>
      </Show>
      {/* WIP dot — spinning dashed ring */}
      <Show when={props.isWip}>
        <circle cx={cx()} cy={mid()} r={DOT_R + 4} fill="none" stroke={clr()} stroke-width="1.5" stroke-dasharray="4 3" style="animation: gitsu-spin 12s linear infinite" />
        <circle cx={cx()} cy={mid()} r={DOT_R} fill={clr()} />
      </Show>
      {/* Stash dot — diamond shape via rotated square */}
      <Show when={props.isStash}>
        <Show when={props.isSelected}>
          <circle cx={cx()} cy={mid()} r={DOT_R + 4} fill="none" stroke={clr()} stroke-width="1.5" opacity="0.35" />
        </Show>
        <rect
          x={cx() - DOT_R} y={mid() - DOT_R}
          width={DOT_R * 2} height={DOT_R * 2}
          fill={clr()} rx="1"
          style={`transform-origin: ${cx()}px ${mid()}px; transform: rotate(45deg)`}
        />
      </Show>
    </svg>
  );
}

// ── RefPills ──────────────────────────────────────────────────────────────────

const MAX_PILLS = 3;

function RefPills(props: {
  refs:               RefLabel[];
  laneColor?:         string;
  onRefContextMenu:   (name: string, kind: string, x: number, y: number) => void;
}) {
  const visible  = () => props.refs.slice(0, MAX_PILLS);
  const overflow = () => Math.max(0, props.refs.length - MAX_PILLS);

  return (
    <div class="commit-refs">
      <For each={visible()}>
        {(ref) => (
          <span
            class="commit-ref-pill"
            classList={{
              'ref-branch': ref.kind === 'branch',
              'ref-remote': ref.kind === 'remote',
              'ref-tag':    ref.kind === 'tag',
              'ref-head':   ref.is_head,
            }}
            style={ref.is_head ? `background:${props.laneColor ?? 'var(--accent)'};color:#fff` : ''}
            title={ref.name}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              props.onRefContextMenu(ref.name, ref.kind, e.clientX, e.clientY);
            }}
          >
            <Show when={ref.kind === 'branch' || ref.kind === 'remote'}>
              <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">
                <circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/>
                <path d="M4 5v6M4 9c0-3 8-2 8-4"/>
              </svg>
            </Show>
            <Show when={ref.kind === 'tag'}>
              <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">
                <path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5l-5.5 5.5L2 8.5Z"/>
              </svg>
            </Show>
            <span class="ref-pill-name">{shortenRefName(ref.name)}</span>
          </span>
        )}
      </For>
      <Show when={overflow() > 0}>
        <span class="commit-ref-overflow">+{overflow()}</span>
      </Show>
    </div>
  );
}

function shortenRefName(name: string): string {
  const short = name.replace(/^refs\/(heads|remotes|tags)\//, '').replace(/^origin\//, '');
  return short.length > 14 ? short.slice(0, 13) + '…' : short;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getCommitType(msg: string): import('../types').CommitType {
  if (msg.startsWith('feat'))     return 'feat';
  if (msg.startsWith('fix'))      return 'fix';
  if (msg.startsWith('chore'))    return 'chore';
  if (msg.startsWith('docs'))     return 'docs';
  if (msg.startsWith('refactor')) return 'refactor';
  if (msg.startsWith('test'))     return 'test';
  if (msg.startsWith('style'))    return 'style';
  if (msg.startsWith('perf'))     return 'perf';
  if (msg.startsWith('ci'))       return 'ci';
  if (msg.startsWith('build'))    return 'build';
  if (msg.startsWith('revert'))   return 'revert';
  if (msg === 'WIP')              return 'WIP';
  return null;
}

function AuthorAvatar(props: { name: string }) {
  const hue      = () => [...props.name].reduce((h, c) => h + c.charCodeAt(0), 0) % 360;
  const initials = () => props.name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div class="author-avatar" style={`background: hsl(${hue()}, 55%, 45%)`}>
      {initials()}
    </div>
  );
}

function formatRelTime(unix: number): string {
  if (!unix) return '';
  const diff = Math.floor(Date.now() / 1000 - unix);
  if (diff < 60)    return `${diff}s`;
  if (diff < 3600)  return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

// ── RefContextMenu ────────────────────────────────────────────────────────────

interface RefContextMenuProps {
  name:      string;
  kind:      string;
  x:         number;
  y:         number;
  repoId:    string;
  onClose:   () => void;
  onRefresh: () => void;
}

function RefContextMenu(props: RefContextMenuProps) {
  const [loading, setLoading] = createSignal(false);
  const shortName = () => props.name.replace(/^refs\/(heads|remotes|tags)\//, '').replace(/^origin\//, '');
  const isLocal   = () => props.kind === 'branch';
  const isRemote  = () => props.kind === 'remote';

  const ax = () => Math.min(props.x, window.innerWidth  - 220);
  const ay = () => Math.min(props.y, window.innerHeight - 220);

  const run = async (fn: () => Promise<void>) => {
    setLoading(true);
    try { await fn(); props.onRefresh(); props.onClose(); }
    catch (e: any) { showToast(e?.message ?? String(e), 'error'); setLoading(false); }
  };

  const checkout   = () => run(() => invoke('cmd_checkout',      { repoId: props.repoId, refName: shortName() }));
  const deleteBranch = () => {
    if (!confirm(`Delete branch "${shortName()}"?`)) return;
    run(() => invoke('cmd_delete_branch', { repoId: props.repoId, name: shortName(), force: false }));
  };
  const forceDelete = () => {
    if (!confirm(`Force-delete branch "${shortName()}"? (unmerged commits will be lost)`)) return;
    run(() => invoke('cmd_delete_branch', { repoId: props.repoId, name: shortName(), force: true }));
  };
  const pushBranch = () => run(() => invoke('cmd_push', { repoId: props.repoId, remote: 'origin', branch: shortName(), force: false }));

  const menuStyle = {
    position: 'fixed' as const,
    left: `${ax()}px`, top: `${ay()}px`,
    'z-index': '200',
    background: 'var(--bg-1, #111827)',
    border: '1px solid var(--border, #1f2937)',
    'border-radius': '6px',
    'box-shadow': '0 8px 24px rgba(0,0,0,0.5)',
    'min-width': '200px',
    padding: '4px 0',
  };

  return (
    <>
      <div style={{ position: 'fixed', inset: '0', 'z-index': '199' }} onClick={props.onClose} onContextMenu={(e) => { e.preventDefault(); props.onClose(); }} />
      <div style={menuStyle}>
        <div style={{ padding: '6px 12px 4px', 'border-bottom': '1px solid var(--border,#1f2937)', 'margin-bottom': '4px' }}>
          <div style={{ 'font-size': '10px', color: 'var(--fg-3)', 'text-transform': 'uppercase', 'letter-spacing': '0.05em' }}>{props.kind}</div>
          <div style={{ 'font-size': '12px', color: 'var(--fg-1)', 'font-family': 'var(--font-mono)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'max-width': '180px' }}>{shortName()}</div>
        </div>

        <Show when={isLocal()}>
          <RCtxItem label="Checkout" onClick={checkout} disabled={loading()} />
          <RCtxItem label="Push to origin" onClick={pushBranch} disabled={loading()} />
          <div style={{ height: '1px', background: 'var(--border,#1f2937)', margin: '4px 0' }} />
          <RCtxItem label="Delete branch" onClick={deleteBranch} disabled={loading()} danger />
          <RCtxItem label="Force delete" onClick={forceDelete} disabled={loading()} danger />
        </Show>
        <Show when={isRemote()}>
          <RCtxItem label="Checkout (track)" onClick={checkout} disabled={loading()} />
        </Show>
        <Show when={props.kind === 'tag'}>
          <RCtxItem label="Checkout tag" onClick={checkout} disabled={loading()} />
        </Show>
      </div>
    </>
  );
}

function RCtxItem(props: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      style={{
        display: 'flex', 'align-items': 'center',
        width: '100%', padding: '6px 12px',
        background: 'none', border: 'none',
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        color: props.danger ? '#f87171' : 'var(--fg-1,#e2e8f0)',
        'font-size': '12px', 'text-align': 'left',
        opacity: props.disabled ? '0.5' : '1',
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = props.danger ? 'rgba(239,68,68,0.1)' : 'var(--bg-2,#1f2937)'; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = 'none'; }}
    >
      {props.label}
    </button>
  );
}
