import { createSignal, onMount, onCleanup, createEffect } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { CommitInfo, CommitGraph, LayoutNode } from '../types';

const LANE_WIDTH = 24;
const ROW_HEIGHT = 28;
const NODE_RADIUS = 6;
const CANVAS_PADDING_X = 16;
const CANVAS_PADDING_Y = 8;

function getLaneColors(): string[] {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  return ['--br-0','--br-1','--br-2','--br-3','--br-4','--br-5'].map(v =>
    cs.getPropertyValue(v).trim() || '#888'
  );
}

interface GraphProps {
  repoPath: string | null;
  onCommitSelect: (sha: string) => void;
  refreshKey?: number;
  onLoad?: (count: number) => void;
}

export function Graph(props: GraphProps) {
  let canvasRef: HTMLCanvasElement | undefined;
  let containerRef: HTMLDivElement | undefined;
  let rafId = 0;
  let dirty = true;

  const [commits, setCommits] = createSignal<CommitInfo[]>([]);
  const [layout, setLayout] = createSignal<LayoutNode[]>([]);
  const [selectedSha, setSelectedSha] = createSignal<string | null>(null);
  const [scrollY, setScrollY] = createSignal(0);
  const [zoom, setZoom] = createSignal(1);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const loadGraph = async (repoPath: string) => {
    setLoading(true);
    setError(null);
    try {
      const graph = await invoke<CommitGraph>('cmd_get_commit_graph', {
        repoPath: repoPath,
        maxCount: 10000,
      });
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

  // Load when repoPath or refreshKey changes
  createEffect(() => {
    void props.refreshKey; // track refreshKey as a dependency
    const path = props.repoPath;
    if (path) loadGraph(path);
  });

  // Mark dirty on scroll/zoom/selection changes so render loop picks it up
  createEffect(() => {
    scrollY(); zoom(); selectedSha(); layout();
    dirty = true;
  });

  const render = () => {
    if (!canvasRef || !dirty) return;
    dirty = false;

    const ctx = canvasRef.getContext('2d');
    if (!ctx) return;

    const LANE_COLORS = getLaneColors();

    const w = canvasRef.width;
    const h = canvasRef.height;
    const z = zoom();
    const sy = scrollY();
    const nodes = layout();

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg-0').trim() || '#0f172a';
    ctx.fillRect(0, 0, w, h);

    if (!nodes.length) {
      ctx.fillStyle = '#475569';
      ctx.font = '14px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(
        loading() ? 'Loading…' : error() ? `Error: ${error()}` : 'Open a repository',
        w / 2,
        h / 2
      );
      return;
    }

    // Viewport culling: only render nodes visible in [sy, sy + h/z]
    const viewTop = sy / z;
    const viewBottom = (sy + h) / z;
    const firstRow = Math.max(0, Math.floor((viewTop - CANVAS_PADDING_Y) / ROW_HEIGHT) - 1);
    const lastRow = Math.ceil((viewBottom - CANVAS_PADDING_Y) / ROW_HEIGHT) + 1;

    ctx.save();
    ctx.translate(0, -sy);
    ctx.scale(1, z);

    const nodeY = (n: LayoutNode) => CANVAS_PADDING_Y + n.y * ROW_HEIGHT + ROW_HEIGHT / 2;
    const nodeX = (n: LayoutNode) => CANVAS_PADDING_X + n.x * LANE_WIDTH + NODE_RADIUS;

    // Build sha → node map for fast parent lookup (only for visible range ± buffer)
    const buffer = 60;
    const visibleSet = new Set<number>();
    for (let i = Math.max(0, firstRow - buffer); i <= Math.min(nodes.length - 1, lastRow + buffer); i++) {
      visibleSet.add(i);
    }

    // Build sha → index map
    const shaToIdx = new Map<string, number>();
    nodes.forEach((n, i) => shaToIdx.set(n.sha, i));

    // Draw edges first (so nodes render on top)
    ctx.lineWidth = 1.5;
    for (let i = firstRow; i <= Math.min(nodes.length - 1, lastRow); i++) {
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
          // Same lane — straight line
          ctx.moveTo(nx, ny);
          ctx.lineTo(px, py);
        } else {
          // Different lane — bezier curve
          const mid = (ny + py) / 2;
          ctx.moveTo(nx, ny);
          ctx.bezierCurveTo(nx, mid, px, mid, px, py);
        }
        ctx.stroke();
      }
    }

    // Draw commit labels (right of node)
    ctx.textBaseline = 'middle';
    ctx.font = `${Math.round(11 * Math.max(0.7, Math.min(1.2, z)))}px "JetBrains Mono", "Fira Code", monospace`;

    for (let i = firstRow; i <= Math.min(nodes.length - 1, lastRow); i++) {
      const node = nodes[i];
      const commit = commits()[i];
      if (!commit) continue;

      const nx = nodeX(node);
      const ny = nodeY(node);
      const isSelected = node.sha === selectedSha();
      const color = LANE_COLORS[node.color_index % LANE_COLORS.length];

      // Node circle
      ctx.beginPath();
      ctx.arc(nx, ny, NODE_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#f8fafc' : color;
      ctx.fill();
      if (isSelected) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.lineWidth = 1.5;
      }

      // Commit message
      const labelX = CANVAS_PADDING_X + 8 * LANE_WIDTH + 8;
      const maxWidth = canvasRef!.width - labelX - 8;
      ctx.fillStyle = isSelected ? '#f8fafc' : '#94a3b8';
      ctx.fillText(commit.message_short, labelX, ny, maxWidth > 0 ? maxWidth : undefined);

      // Short SHA
      ctx.fillStyle = '#475569';
      ctx.font = `${Math.round(10 * Math.max(0.7, Math.min(1.2, z)))}px monospace`;
      ctx.fillText(commit.sha.slice(0, 7), labelX - 60, ny);
      ctx.font = `${Math.round(11 * Math.max(0.7, Math.min(1.2, z)))}px "JetBrains Mono", "Fira Code", monospace`;
    }

    ctx.restore();
  };

  const loop = () => {
    render();
    rafId = requestAnimationFrame(loop);
  };

  const resizeCanvas = () => {
    if (!canvasRef || !containerRef) return;
    canvasRef.width = containerRef.clientWidth;
    canvasRef.height = containerRef.clientHeight;
    dirty = true;
  };

  onMount(() => {
    resizeCanvas();
    rafId = requestAnimationFrame(loop);

    const ro = new ResizeObserver(resizeCanvas);
    if (containerRef) ro.observe(containerRef);

    canvasRef?.addEventListener('wheel', handleWheel, { passive: false });

    onCleanup(() => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      canvasRef?.removeEventListener('wheel', handleWheel);
    });
  });

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const delta = e.deltaY > 0 ? 0.9 : 1.1;
      setZoom((z) => Math.max(0.3, Math.min(4, z * delta)));
    } else {
      setScrollY((y) => {
        const totalHeight = layout().length * ROW_HEIGHT * zoom();
        const maxScroll = Math.max(0, totalHeight - (canvasRef?.height ?? 0));
        return Math.max(0, Math.min(maxScroll, y + e.deltaY));
      });
    }
    dirty = true;
  };

  const handleClick = (e: MouseEvent) => {
    if (!canvasRef) return;
    const rect = canvasRef.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = (e.clientY - rect.top + scrollY()) / zoom();

    for (const node of layout()) {
      const nx = CANVAS_PADDING_X + node.x * LANE_WIDTH + NODE_RADIUS;
      const ny = CANVAS_PADDING_Y + node.y * ROW_HEIGHT + ROW_HEIGHT / 2;
      if (Math.hypot(mx - nx, my - ny) <= NODE_RADIUS * 2) {
        setSelectedSha(node.sha);
        props.onCommitSelect(node.sha);
        dirty = true;
        return;
      }
    }
  };

  return (
    <div ref={containerRef} class="graph-table" onClick={handleClick}>
      <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }}/>
    </div>
  );
}
