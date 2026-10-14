import { createMemo, Index, Show } from 'solid-js';
import type { RowLayout } from './laneLayout';
import { authorInitials, type GraphRow } from './graphModel';
import { avatarFill, avatarUrl } from './avatars';

export const LANE_PALETTE_SIZE = 10;

export interface GraphGeometry {
  rowH:  number;
  laneW: number;
  nodeR: number;
  pad:   number;
}

export const DENSITY_GEOMETRY: Record<'compact' | 'regular' | 'comfy', GraphGeometry> = {
  compact: { rowH: 24, laneW: 18, nodeR: 7,  pad: 6 },
  regular: { rowH: 30, laneW: 22, nodeR: 9,  pad: 6 },
  comfy:   { rowH: 36, laneW: 26, nodeR: 11, pad: 8 },
};

export const laneVar = (lane: number) => `var(--graph-lane-${lane % LANE_PALETTE_SIZE})`;

interface NodeDesc {
  index:    number;
  y:        number;
  x:        number;
  lane:     number;
  kind:     'commit' | 'merge' | 'wip' | 'stash';
  initials: string;
  fill:     string;
  email:    string;
  name:     string;
  selected: boolean;
  dimmed:   boolean;
  head:     boolean;
  /** Real lane is beyond the drawn ones: drawn on the last lane with an overflow mark. */
  overflow: boolean;
}

export interface GraphCanvasProps {
  rows:       GraphRow[];
  layout:     RowLayout[];
  start:      number;            // first rendered row index
  end:        number;            // last rendered row index (inclusive)
  geo:        GraphGeometry;
  width:      number;
  selected:   Set<number>;       // selected row indices
  matches:    Set<number> | null;
  /** Rows of the hovered branch: the others are dimmed. */
  highlight?: Set<number> | null;
  headSha:    string | null;
  refRows:    Set<number>;       // rows that show ref pills (draw connector)
  /** History continues below the last loaded row: fade its lines out. */
  dangling:   boolean;
  /** Lanes actually drawn; deeper lanes are folded onto the last one. */
  maxLanes?:  number;
}

/**
 * One SVG for the whole rendered window: lines are batched into a path per
 * lane color, so rows join seamlessly and the DOM stays small while scrolling.
 */
export function GraphCanvas(props: GraphCanvasProps) {
  const scene = createMemo(() => {
    const { rowH, laneW, nodeR, pad } = props.geo;
    const half = rowH / 2;
    const rc = Math.min(half, laneW);
    const lastLane = Math.max(0, (props.maxLanes ?? Infinity) - 1);
    // Lanes past the visible width collapse onto the last lane instead of being clipped away.
    const x = (l: number) => pad + Math.min(l, lastLane) * laneW + laneW / 2;
    const lines: string[] = new Array(LANE_PALETTE_SIZE).fill('');
    const tail: string[] = new Array(LANE_PALETTE_SIZE).fill('');
    let tailY = -1;
    const connectors: string[] = new Array(LANE_PALETTE_SIZE).fill('');
    const nodes: NodeDesc[] = [];
    const lastRow = props.rows.length - 1;

    const start = Math.max(0, props.start);
    const end = Math.min(props.end, props.layout.length - 1, props.rows.length - 1);
    for (let i = start; i <= end; i++) {
      const r = props.layout[i];
      const row = props.rows[i];
      if (!r || !row) continue;
      const y0 = (i - start) * rowH;
      const ym = y0 + half;
      const y1 = y0 + rowH;
      const xn = x(r.lane);
      const hollow = row.kind === 'wip' || row.kind === 'worktree';
      const nodeEdge = row.kind === 'stash' ? nodeR * 0.8 : nodeR;
      const target = props.dangling && i === lastRow ? tail : lines;
      if (target === tail) tailY = y0;
      const add = (lane: number, d: string) => { target[lane % LANE_PALETTE_SIZE] += d; };

      for (const l of r.through) add(l, `M${x(l)} ${y0}V${y1}`);
      if (r.top) add(r.lane, `M${xn} ${y0}V${hollow ? ym - nodeEdge : ym}`);
      if (r.bottom) add(r.lane, `M${xn} ${hollow ? ym + nodeEdge : ym}V${y1}`);

      for (const l of r.joins) {
        const xl = x(l);
        const s = xl > xn ? 1 : -1;
        add(l, `M${xl} ${y0}Q${xl} ${ym} ${xl - s * rc} ${ym}H${xn}`);
      }
      for (const l of r.forks) {
        const xl = x(l);
        const s = xl > xn ? 1 : -1;
        add(l, `M${xn} ${ym}H${xl - s * rc}Q${xl} ${ym} ${xl} ${y1}`);
      }

      if (props.refRows.has(i)) {
        connectors[r.lane % LANE_PALETTE_SIZE] += `M0 ${ym}H${xn - nodeEdge}`;
      }

      const c = row.commit;
      nodes.push({
        index:    i,
        y:        ym,
        x:        xn,
        lane:     r.lane,
        kind:     row.kind === 'commit' ? (row.parents.length > 1 ? 'merge' : 'commit') : row.kind === 'worktree' ? 'wip' : row.kind,
        initials: authorInitials(c.author),
        fill:     avatarFill(c.author || c.author_email),
        email:    c.author_email,
        name:     c.author,
        selected: props.selected.has(i),
        dimmed:   (!!props.matches && !props.matches.has(i)) || (!!props.highlight && !props.highlight.has(i)),
        head:     row.sha === props.headSha,
        overflow: r.lane > lastLane,
      });
    }
    return { lines, tail, tailY, connectors, nodes };
  });

  const height = () => Math.max(0, (Math.min(props.end, props.rows.length - 1) - props.start + 1) * props.geo.rowH);
  const r = () => props.geo.nodeR;

  return (
    <svg
      class="graph-canvas"
      width={props.width}
      height={height()}
      style={`top:${props.start * props.geo.rowH}px;width:${props.width}px;height:${height()}px`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="graph-tail-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.45" stop-color="#fff" stop-opacity="1" />
          <stop offset="1" stop-color="#fff" stop-opacity="0" />
        </linearGradient>
        <mask id="graph-tail-mask" maskUnits="userSpaceOnUse" x="0" y={scene().tailY} width={props.width} height={props.geo.rowH}>
          <rect x="0" y={scene().tailY} width={props.width} height={props.geo.rowH} fill="url(#graph-tail-grad)" />
        </mask>
      </defs>

      <Index each={scene().connectors}>
        {(d, c) => <Show when={d()}><path class="graph-connector" d={d()} style={`stroke:${laneVar(c)}`} /></Show>}
      </Index>
      <Index each={scene().lines}>
        {(d, c) => <Show when={d()}><path class="graph-line" d={d()} style={`stroke:${laneVar(c)}`} /></Show>}
      </Index>
      <Show when={scene().tailY >= 0}>
        <g mask="url(#graph-tail-mask)">
          <Index each={scene().tail}>
            {(d, c) => <Show when={d()}><path class="graph-line" d={d()} style={`stroke:${laneVar(c)}`} /></Show>}
          </Index>
        </g>
      </Show>

      <Index each={scene().nodes}>
        {(n) => {
          const color = () => laneVar(n().lane);
          return (
            <g class="graph-node" classList={{ dimmed: n().dimmed, selected: n().selected, head: n().head, overflow: n().overflow }}>
              <Show when={n().overflow}>
                <title>{`Lane ${n().lane + 1}: graph too wide, shown on the last lane`}</title>
                <circle class="graph-node-overflow" cx={n().x} cy={n().y} r={r() + 2.5} style={`stroke:${color()}`} />
              </Show>
              <Show when={n().selected}>
                <circle class="graph-node-halo" cx={n().x} cy={n().y} r={r() + 3.5} style={`stroke:${color()}`} />
              </Show>
              <Show when={n().kind === 'commit'}>
                <circle
                  class="graph-node-avatar"
                  cx={n().x} cy={n().y} r={r()}
                  style={`fill:${n().fill};stroke:${color()}`}
                />
                <Show when={avatarUrl(n().email, n().name)} fallback={
                  <text class="graph-node-initials" x={n().x} y={n().y} style={`font-size:${Math.max(9, Math.round(r() * 0.95))}px`}>
                    {n().initials}
                  </text>
                }>
                  {(url) => (
                    <>
                      <clipPath id={`graph-av-${n().index}`}><circle cx={n().x} cy={n().y} r={r() - 1} /></clipPath>
                      <image
                        href={url()}
                        x={n().x - r() + 1} y={n().y - r() + 1} width={2 * r() - 2} height={2 * r() - 2}
                        clip-path={`url(#graph-av-${n().index})`}
                      />
                    </>
                  )}
                </Show>
              </Show>
              <Show when={n().kind === 'merge'}>
                <circle class="graph-node-merge" cx={n().x} cy={n().y} r={Math.max(3.5, r() * 0.48)} style={`fill:${color()}`} />
              </Show>
              <Show when={n().kind === 'wip'}>
                <circle class="graph-node-wip" cx={n().x} cy={n().y} r={r() - 0.5} style={`stroke:${color()}`} />
              </Show>
              <Show when={n().kind === 'stash'}>
                <rect
                  class="graph-node-stash"
                  x={n().x - r() * 0.8} y={n().y - r() * 0.8}
                  width={r() * 1.6} height={r() * 1.6} rx="3"
                  style={`stroke:${color()};fill:color-mix(in srgb, ${color()} 28%, var(--bg))`}
                />
              </Show>
            </g>
          );
        }}
      </Index>
    </svg>
  );
}
