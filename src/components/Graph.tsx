import { createSignal, createEffect, onMount, onCleanup, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { CommitInfo, CommitGraph, LayoutNode, BranchInfo } from '../types';
import { NoCommits } from '../components/EmptyStates';
import { CommitContextMenu } from './CommitContextMenu';
import { CommitFilter } from './CommitFilter';

const LANE_W = 18;
const ROW_H = 26;
const NODE_R = 5;
const CANVAS_PX = 10;
const VIRTUAL_BUFFER = 30;

function getLaneColors(): string[] {
  const cs = getComputedStyle(document.documentElement);
  return ['--br-0','--br-1','--br-2','--br-3','--br-4','--br-5'].map(v =>
    cs.getPropertyValue(v).trim() || '#888'
  );
}

function relativeDate(ts: number): string {
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(ts * 1000).toLocaleDateString();
}

const CONV_TYPES = ['feat','fix','docs','style','refactor','perf','test','chore','ci','build','revert'];

function extractConvType(msg: string): string | null {
  for (const t of CONV_TYPES) {
    if (msg.startsWith(t + ':') || msg.startsWith(t + '(') || msg.startsWith(t + '!')) return t;
  }
  return null;
}

function extractMsg(msg: string): string {
  const m = msg.match(/^[a-z]+(?:\([^)]*\))?!?:\s*(.*)/);
  return m ? m[1] : msg;
}

interface GraphProps {
  repoId: string | null;
  onCommitSelect: (sha: string) => void;
  refreshKey?: number;
  onLoad?: (count: number) => void;
  isDirty?: boolean;
  dirtyFileCount?: number;
  branches?: BranchInfo[];
  onRefresh?: () => void;
}

export function Graph(props: GraphProps) {
  let canvasRef: HTMLCanvasElement | undefined;
  let laneColRef: HTMLDivElement | undefined;
  let rowsRef: HTMLDivElement | undefined;
  let rafId = 0;
  let dirty = true;
  let canvasScrollTop = 0;

  const [commits, setCommits] = createSignal<CommitInfo[]>([]);
  const [layout, setLayout] = createSignal<LayoutNode[]>([]);
  const [selectedSha, setSelectedSha] = createSignal<string | null>(null);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [containerH, setContainerH] = createSignal(600);
  const [contextMenu, setContextMenu] = createSignal<{ commit: CommitInfo; x: number; y: number } | null>(null);
  const [filteredCommits, setFilteredCommits] = createSignal<CommitInfo[]>([]);
  const [filterCollapsed, setFilterCollapsed] = createSignal(true);

  const laneColWidth = () => {
    const nodes = layout();
    if (!nodes.length) return 60;
    const maxX = nodes.reduce((m, n) => Math.max(m, n.x), 0);
    return Math.max(60, Math.min(240, CANVAS_PX * 2 + (maxX + 1) * LANE_W + NODE_R * 2));
  };

  const wipOffset = () => props.isDirty ? 1 : 0;
  const totalRows = () => {
    const commitList = filteredCommits().length > 0 ? filteredCommits() : commits();
    return commitList.length + wipOffset();
  };

  const firstVisible = () => Math.max(0, Math.floor(scrollTop() / ROW_H) - VIRTUAL_BUFFER);
  const lastVisible = () => Math.min(totalRows() - 1, Math.ceil((scrollTop() + containerH()) / ROW_H) + VIRTUAL_BUFFER);

  const topPad = () => firstVisible() * ROW_H;
  const bottomPad = () => Math.max(0, (totalRows() - 1 - lastVisible()) * ROW_H);

  const refsBySha = () => {
    const map = new Map<string, Array<{ name: string; isHead: boolean; isRemote: boolean }>>();
    for (const b of (props.branches ?? [])) {
      const refs = map.get(b.target_sha) ?? [];
      refs.push({ name: b.is_head ? `HEAD → ${b.name}` : b.name, isHead: b.is_head, isRemote: !b.is_local });
      map.set(b.target_sha, refs);
    }
    return map;
  };

  const loadGraph = async (repoId: string) => {
    setLoading(true);
    setError(null);
    try {
      const graph = await invoke<CommitGraph>('cmd_get_commit_graph', { repoId, maxCount: 10000 });
      setCommits(graph.commits);
      setLayout(graph.layout);
      props.onLoad?.(graph.commits.length);
      dirty = true;
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    void props.refreshKey;
    const id = props.repoId;
    if (id) { setSelectedSha(null); loadGraph(id); }
  });

  // Mark canvas dirty when relevant state changes
  createEffect(() => {
    scrollTop(); selectedSha(); layout(); props.isDirty; props.branches;
    dirty = true;
  });

  const resizeCanvas = () => {
    if (!canvasRef || !laneColRef) return;
    const dpr = window.devicePixelRatio || 1;
    canvasRef.width = laneColRef.clientWidth * dpr;
    canvasRef.height = laneColRef.clientHeight * dpr;
    if (rowsRef) setContainerH(rowsRef.clientHeight);
    dirty = true;
  };

  const render = () => {
    if (!canvasRef || !laneColRef || !dirty) return;
    dirty = false;

    const ctx = canvasRef.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = laneColRef.clientWidth;
    const h = laneColRef.clientHeight;
    const sy = canvasScrollTop;
    const wip = wipOffset();
    const LANE_COLORS = getLaneColors();
    const nodes = layout();

    ctx.clearRect(0, 0, canvasRef.width, canvasRef.height);

    const bgColor = getComputedStyle(document.documentElement).getPropertyValue('--bg-0').trim() || '#0f172a';
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvasRef.width, canvasRef.height);

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.translate(0, -sy);

    const nodeY = (n: LayoutNode) => (n.y + wip) * ROW_H + ROW_H / 2;
    const nodeX = (n: LayoutNode) => CANVAS_PX + n.x * LANE_W + NODE_R;

    const firstRow = Math.max(0, Math.floor(sy / ROW_H) - 2);
    const lastRow = Math.min(nodes.length - 1, Math.ceil((sy + h) / ROW_H) + 2);

    const shaToIdx = new Map<string, number>();
    nodes.forEach((n, i) => shaToIdx.set(n.sha, i));

    // Draw edges
    ctx.lineWidth = 1.5;
    for (let i = firstRow; i <= lastRow; i++) {
      const node = nodes[i];
      const nx = nodeX(node);
      const ny = nodeY(node);
      for (const parentSha of node.parents) {
        const pi = shaToIdx.get(parentSha);
        if (pi === undefined) continue;
        const parent = nodes[pi];
        const px = nodeX(parent);
        const py = nodeY(parent);
        ctx.beginPath();
        ctx.strokeStyle = LANE_COLORS[node.color_index % LANE_COLORS.length] + '88';
        if (nx === px) {
          ctx.moveTo(nx, ny); ctx.lineTo(px, py);
        } else {
          const mid = (ny + py) / 2;
          ctx.moveTo(nx, ny);
          ctx.bezierCurveTo(nx, mid, px, mid, px, py);
        }
        ctx.stroke();
      }
    }

    // Draw WIP node
    if (props.isDirty) {
      const wx = CANVAS_PX + NODE_R;
      const wy = ROW_H / 2;
      ctx.beginPath();
      ctx.arc(wx, wy, NODE_R, 0, Math.PI * 2);
      ctx.strokeStyle = LANE_COLORS[0];
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (nodes.length > 0) {
        const fn = nodes[0];
        ctx.beginPath();
        ctx.strokeStyle = LANE_COLORS[0] + '88';
        ctx.lineWidth = 1.5;
        ctx.moveTo(wx, wy + NODE_R);
        ctx.lineTo(nodeX(fn), nodeY(fn) - NODE_R);
        ctx.stroke();
      }
    }

    // Draw nodes
    for (let i = firstRow; i <= lastRow; i++) {
      const node = nodes[i];
      const nx = nodeX(node);
      const ny = nodeY(node);
      const color = LANE_COLORS[node.color_index % LANE_COLORS.length];
      const isSel = node.sha === selectedSha();
      const radius = isSel ? NODE_R + 2 : NODE_R;

      // Focus ring for selected node (GitKraken-style)
      if (isSel) {
        ctx.beginPath();
        ctx.arc(nx, ny, radius + 3, 0, Math.PI * 2);
        ctx.strokeStyle = '#3b82f6' + '55'; // blue, semi-transparent
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Node fill
      ctx.beginPath();
      ctx.arc(nx, ny, radius, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? '#f8fafc' : color;
      ctx.fill();

      // Node border
      if (isSel) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.lineWidth = 1.5;
    }

    ctx.restore();
  };

  // suppress unused variable warning — w is used for canvas sizing context
  void (0 as unknown as number);

  const loop = () => {
    render();
    rafId = requestAnimationFrame(loop);
  };

  const handleScroll = (e: Event) => {
    const el = e.currentTarget as HTMLDivElement;
    canvasScrollTop = el.scrollTop;
    setScrollTop(el.scrollTop);
    dirty = true;
  };

  onMount(() => {
    resizeCanvas();
    rafId = requestAnimationFrame(loop);

    const ro = new ResizeObserver(() => { resizeCanvas(); dirty = true; });
    if (laneColRef) ro.observe(laneColRef);
    if (rowsRef) ro.observe(rowsRef);

    onCleanup(() => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    });
  });

  // Visible commit slice (accounting for WIP row offset)
  const visibleCommits = () => {
    const wip = wipOffset();
    const visStart = Math.max(0, firstVisible() - wip);
    const visEnd = Math.max(0, lastVisible() - wip);
    const commitList = filteredCommits().length > 0 ? filteredCommits() : commits();
    return commitList.slice(visStart, visEnd + 1).map((c, idx) => ({
      commit: c,
      index: visStart + idx,
    }));
  };

  const wipRowVisible = () => props.isDirty && firstVisible() === 0;

  return (
    <div class="graph-wrap" style={{ display: 'flex', 'flex-direction': 'column', 'min-height': 0, flex: 1 }}>
      {/* Filter panel */}
      <Show when={!filterCollapsed()}>
        <div style={{ 'border-bottom': '1px solid var(--line)', padding: '8px', background: 'var(--bg-1)' }}>
          <CommitFilter
            commits={commits()}
            branches={props.branches}
            onFilter={setFilteredCommits}
          />
        </div>
      </Show>

      <div style={{ display: 'flex', 'flex-direction': 'column', 'min-height': 0, flex: 1 }}>
        <div style={{ padding: '4px', display: 'flex', gap: '4px', 'border-bottom': '1px solid var(--line)' }}>
          <button
            class="icon-btn-sm"
            title={filterCollapsed() ? 'Show filter' : 'Hide filter'}
            onClick={() => setFilterCollapsed(!filterCollapsed())}
            style={{ color: 'var(--fg-2)' }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 4h12M4 8h8M6 12h4"/>
            </svg>
          </button>
        </div>

        <div class="graph-body">
          {/* Left: canvas for branch lines + nodes */}
          <div
            ref={laneColRef}
            class="graph-lane-col"
            style={{ width: `${laneColWidth()}px` }}
          >
            <canvas ref={canvasRef} />
          </div>

        {/* Right: scrollable HTML rows */}
        <div
          ref={rowsRef}
          class="graph-rows-area"
          onScroll={handleScroll}
        >
          {/* Top virtual spacer */}
          <div style={{ height: `${topPad()}px`, 'flex-shrink': 0 }} />

          {/* WIP row */}
          <Show when={props.isDirty && wipRowVisible()}>
            <div
              class={`graph-row wip${selectedSha() === 'WIP' ? ' selected' : ''}`}
              style={{ height: `${ROW_H}px` }}
              onClick={() => { setSelectedSha('WIP'); dirty = true; props.onCommitSelect('WIP'); }}
            >
              <div class="cell msg">
                <span class="kind wip">WIP</span>
                <span class="text">Uncommitted Changes</span>
                <Show when={(props.dirtyFileCount ?? 0) > 0}>
                  <span class="ref-chip" style={{ background: 'var(--accent-soft)', 'border-color': 'var(--accent-line)', color: 'var(--accent)' }}>
                    {props.dirtyFileCount} file{(props.dirtyFileCount ?? 0) !== 1 ? 's' : ''}
                  </span>
                </Show>
              </div>
              <div class="cell author" />
              <div class="cell sha" />
              <div class="cell date" style={{ color: 'var(--fg-3)' }}>now</div>
            </div>
          </Show>

          {/* Commit rows */}
          <For each={visibleCommits()}>
            {({ commit }) => {
              const refs = () => refsBySha().get(commit.sha) ?? [];
              const convType = () => extractConvType(commit.message_short);
              const msgText = () => convType() ? extractMsg(commit.message_short) : commit.message_short;

              return (
                <div
                  class={`graph-row${selectedSha() === commit.sha ? ' selected' : ''}`}
                  style={{ height: `${ROW_H}px` }}
                  onClick={() => {
                    setSelectedSha(commit.sha);
                    props.onCommitSelect(commit.sha);
                    dirty = true;
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelectedSha(commit.sha);
                    props.onCommitSelect(commit.sha);
                    dirty = true;
                    setContextMenu({ commit, x: e.clientX, y: e.clientY });
                  }}
                >
                  <div class="cell msg">
                    <Show when={convType()}>
                      {(t) => <span class={`kind ${t()}`}>{t()}</span>}
                    </Show>
                    <span class="text">{msgText()}</span>
                    <For each={refs()}>
                      {(ref) => (
                        <span class={`ref-chip${ref.isHead ? ' head' : ref.isRemote ? ' remote' : ''}`}>
                          {ref.name}
                        </span>
                      )}
                    </For>
                  </div>
                  <div class="cell author">{commit.author}</div>
                  <div class="cell sha">{commit.sha.slice(0, 7)}</div>
                  <div class="cell date">{relativeDate(commit.date)}</div>
                </div>
              );
            }}
          </For>

          {/* Bottom virtual spacer */}
          <div style={{ height: `${bottomPad()}px`, 'flex-shrink': 0 }} />
        </div>
        </div>
      </div>

      {/* Context menu */}
      <Show when={contextMenu()}>
        {(ctx) => (
          <CommitContextMenu
            commit={ctx().commit}
            repoId={props.repoId!}
            x={ctx().x}
            y={ctx().y}
            onClose={() => setContextMenu(null)}
            onRefresh={() => { props.onRefresh?.(); setContextMenu(null); }}
          />
        )}
      </Show>

      {/* Loading/error overlays */}
      <Show when={loading() && !commits().length}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex', 'align-items': 'center', 'justify-content': 'center', background: 'var(--bg-0)', color: 'var(--fg-3)', 'font-size': '12px', 'pointer-events': 'none' }}>
          Loading…
        </div>
      </Show>
      <Show when={error()}>
        <div style={{ padding: '12px', color: 'var(--rem)', 'font-size': '12px', 'font-family': 'var(--font-mono)' }}>
          {error()}
        </div>
      </Show>
      <Show when={!loading() && !error() && props.repoId && commits().length === 0}>
        <NoCommits />
      </Show>
    </div>
  );
}
