import type { CSSProperties } from "react";

/*
  An illustration of the graph Gitsu draws: main on the left lane, a feature branch that
  leaves and merges back, and an open branch still in progress. It plays oldest to newest
  (bottom to top): lanes draw in, commits pop as the line reaches them, the merge lands,
  then the release tag. Every element's resting state is the final picture; the motion
  only exists inside `prefers-reduced-motion: no-preference` (see .hero-graph in CSS).
*/

const ROW = 46;
const TOP = 34;
const LANE_X = [34, 70, 106];
const TEXT_X = 146;
const CHAR = 7.8; // Geist Mono advance at 13px (0.6em)
const PILL_CHAR = 6.6; // at 11px

const y = (row: number) => TOP + row * ROW;

// Lane 0 draws over this window; everything else is timed against it.
const DRAW_START = 0.2;
const DRAW_SPAN = 1.4;
const ROWS = 10;
const reach = (row: number) => DRAW_START + DRAW_SPAN * ((ROWS - 1 - row) / (ROWS - 1));

interface Commit {
  row: number;
  lane: 0 | 1 | 2;
  msg: string;
  merge?: boolean;
  head?: boolean;
  at: number;
}

const COMMITS: Commit[] = [
  { row: 0, lane: 0, msg: "chore(release): 1.0.0", head: true, at: reach(0) },
  { row: 1, lane: 0, msg: "Merge branch 'feat/merge-tool'", merge: true, at: reach(1) + 0.05 },
  { row: 2, lane: 1, msg: "feat: take lines from either side", at: 1.3 },
  { row: 3, lane: 0, msg: "fix: keep CRLF when saving", at: reach(3) },
  { row: 4, lane: 2, msg: "feat: agent sessions", at: 1.22 },
  { row: 5, lane: 1, msg: "feat: three-way merge tool", at: 0.88 },
  { row: 6, lane: 0, msg: "perf: page history on scroll", at: reach(6) },
  { row: 7, lane: 2, msg: "feat: terminal sessions", at: 0.58 },
  { row: 8, lane: 0, msg: "feat: command palette", at: reach(8) },
  { row: 9, lane: 0, msg: "feat: commit graph", at: reach(9) },
];

const half = ROW / 2;
// Paths start at the oldest point so a dash offset draws them in commit order.
const LANES = [
  { lane: 0, d: `M${LANE_X[0]} ${y(9)} V${y(0)}`, at: DRAW_START, dur: DRAW_SPAN },
  {
    lane: 1,
    d: `M${LANE_X[0]} ${y(6)} C${LANE_X[0]} ${y(6) - half} ${LANE_X[1]} ${y(6) - half} ${LANE_X[1]} ${y(5)}
        V${y(2)} C${LANE_X[1]} ${y(2) - half} ${LANE_X[0]} ${y(2) - half} ${LANE_X[0]} ${y(1)}`,
    at: reach(6),
    dur: 0.85,
  },
  {
    lane: 2,
    d: `M${LANE_X[0]} ${y(8)} C${LANE_X[0]} ${y(8) - half} ${LANE_X[2]} ${y(8) - half} ${LANE_X[2]} ${y(7)} V${y(4)}`,
    at: reach(8),
    dur: 0.9,
  },
];

interface Ref {
  row: number;
  label: string;
  kind: "branch" | "tag" | "head";
  at: number;
}

const REFS: Ref[] = [
  { row: 0, label: "main", kind: "head", at: 1.75 },
  { row: 0, label: "v1.0.0", kind: "tag", at: 2.0 },
  { row: 4, label: "feat/agents", kind: "branch", at: 1.4 },
];

const delay = (s: number) => ({ "--d": `${s.toFixed(2)}s` }) as CSSProperties;

function pills() {
  const out = [];
  const cursor = new Map<number, number>();
  for (const ref of REFS) {
    const commit = COMMITS.find((c) => c.row === ref.row)!;
    const x = cursor.get(ref.row) ?? TEXT_X + commit.msg.length * CHAR + 12;
    const w = ref.label.length * PILL_CHAR + (ref.kind === "tag" ? 26 : 16);
    cursor.set(ref.row, x + w + 6);
    out.push(
      <g key={ref.label} className={`hg-ref hg-ref-${ref.kind}`} style={delay(ref.at)}>
        <rect x={x} y={y(ref.row) - 10} width={w} height={20} rx={4} />
        {ref.kind === "tag" && (
          <path className="hg-tag-icon" d={`M${x + 7} ${y(ref.row) - 3.5} h4 l3 3.5 -3 3.5 h-4z`} />
        )}
        <text x={x + (ref.kind === "tag" ? 18 : 8)} y={y(ref.row) + 4}>{ref.label}</text>
      </g>,
    );
  }
  return out;
}

export function HeroGraph() {
  const height = y(ROWS - 1) + TOP;
  return (
    <div className="hero-graph" role="img" aria-label="Illustration: a commit graph drawing itself. A feature branch leaves main, gets two commits and merges back; a second branch is still open; the newest commit on main is tagged v1.0.0.">
      <svg viewBox={`0 0 470 ${height}`} aria-hidden="true" focusable="false">
        <g className="hg-rows">
          {COMMITS.map((c) => (
            <line key={c.row} x1={0} x2={470} y1={y(c.row) + half} y2={y(c.row) + half} />
          ))}
        </g>

        {LANES.map((l) => (
          <path
            key={l.lane}
            className={`hg-lane hg-l${l.lane}`}
            d={l.d}
            pathLength={1}
            style={{ ...delay(l.at), "--dur": `${l.dur}s` } as CSSProperties}
          />
        ))}

        {COMMITS.map((c) => (
          <g key={c.row}>
            {c.merge && (
              <circle className={`hg-burst hg-l${c.lane}`} cx={LANE_X[c.lane]} cy={y(c.row)} r={9} style={delay(c.at)} />
            )}
            {c.head && <circle className="hg-head-ring" cx={LANE_X[c.lane]} cy={y(c.row)} r={12} />}
            <circle
              className={`hg-node hg-l${c.lane}${c.merge ? " hg-merge" : ""}`}
              cx={LANE_X[c.lane]}
              cy={y(c.row)}
              r={c.merge ? 5.5 : 8}
              style={delay(c.at)}
            />
            <text className={`hg-msg${c.head ? " hg-msg-head" : ""}`} x={TEXT_X} y={y(c.row) + 4.5} style={delay(c.at + 0.04)}>
              {c.msg}
            </text>
          </g>
        ))}

        {pills()}
      </svg>
    </div>
  );
}
