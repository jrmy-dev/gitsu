import { useState, useEffect } from "react";
import LIcon from "./icons/LIcon";

const BRANCH_VARS = ["--br-0", "--br-1", "--br-2", "--br-3", "--br-4", "--br-5"];
function brColor(i: number) { return `var(${BRANCH_VARS[i % 6]})`; }

const SEED_COMMITS = [
  { sha: "a47b021", kind: "feat",     msg: "auth: SSH keychain macOS",          who: "noor",  col: 0, parents: [] as number[],  when: "12d" },
  { sha: "55ea0c4", kind: "feat",     msg: "settings: AI provider registry",    who: "noor",  col: 0, parents: [0],              when: "7d" },
  { sha: "9b5d712", kind: "chore",    msg: "ci: mold linker on linux",          who: "tomas", col: 0, parents: [1],              when: "6d", tag: "v0.4.0-rc.1" },
  { sha: "0bf7c52", kind: "fix",      msg: "watcher: debounce FSEvent",         who: "noor",  col: 2, parents: [2],              when: "2d" },
  { sha: "3c4a9d6", kind: "refactor", msg: "ipc: collapse 11 cmds",             who: "tomas", col: 0, parents: [2],              when: "yest" },
  { sha: "7e0a221", kind: "feat",     msg: "ai: streaming SSE suggestions",     who: "noor",  col: 0, parents: [4],              when: "yest", branch: "main" },
  { sha: "2d710a8", kind: "fix",      msg: "graph: prevent col collapse",       who: "tomas", col: 3, parents: [5],              when: "3h" },
  { sha: "bc91e02", kind: "feat",     msg: "diff: streaming tokenizer",         who: "léa",   col: 1, parents: [5],              when: "1h" },
  { sha: "8a4f3c1", kind: "feat",     msg: "diff: virtualize >5k hunks",        who: "léa",   col: 1, parents: [7],              when: "now", branch: "feat/diff-virt", head: true },
];

const LANE_W = 18;
const ROW_H = 36;
const PAD_L = 14;
const GRAPH_W = 5 * LANE_W + PAD_L;
function laneX(c: number) { return c * LANE_W + LANE_W / 2 + PAD_L; }

export default function HeroDag() {
  const [n, setN] = useState(3);

  useEffect(() => {
    const t = setInterval(() => {
      setN((v) => (v < SEED_COMMITS.length ? v + 1 : v));
    }, 700);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      setN(3);
      setTimeout(() => setN(SEED_COMMITS.length), 8000);
    }, 14000);
    return () => clearInterval(t);
  }, []);

  const shown = SEED_COMMITS.slice(0, n);

  const edges: { from: number; to: number; fromCol: number; toCol: number }[] = [];
  shown.forEach((c, i) => {
    (c.parents || []).forEach((p) => {
      if (p < shown.length) edges.push({ from: i, to: p, fromCol: c.col, toCol: shown[p].col });
    });
  });

  const totalH = shown.length * ROW_H;

  return (
    <div className="window">
      <div className="window-bar">
        <div className="traffic"><span/><span/><span/></div>
        <div className="title">gitsu/core — feat/diff-virtualized</div>
        <div style={{ marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 10.5, color: "var(--fg-3)" }}>
          {shown.length} commits
        </div>
      </div>

      <div style={{ position: "relative", minHeight: 320, overflow: "hidden" }}>
        {/* Graph SVG — edges + dots */}
        <svg
          width={GRAPH_W}
          height={totalH}
          style={{ position: "absolute", left: 0, top: 0, zIndex: 2, pointerEvents: "none" }}
        >
          {/* Swimlane tints */}
          {[0, 1, 2, 3].map((col) => (
            <rect key={col} x={laneX(col) - LANE_W / 2} y={0} width={LANE_W} height={totalH} fill={brColor(col)} opacity="0.07"/>
          ))}

          {/* Edges */}
          {edges.map((e, ei) => {
            const y1 = e.from * ROW_H + ROW_H / 2;
            const y2 = e.to * ROW_H + ROW_H / 2;
            const x1 = laneX(e.fromCol);
            const x2 = laneX(e.toCol);
            if (x1 === x2) {
              return <line key={ei} x1={x1} y1={y1} x2={x2} y2={y2} stroke={brColor(e.fromCol)} strokeWidth="1.8"/>;
            }
            const midY = (y1 + y2) / 2;
            const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
            return <path key={ei} d={d} stroke={brColor(e.fromCol)} strokeWidth="1.8" fill="none"/>;
          })}

          {/* Dots */}
          {shown.map((c, i) => {
            const cx = laneX(c.col);
            const cy = i * ROW_H + ROW_H / 2;
            return (
              <g key={c.sha}>
                {c.head && (
                  <circle cx={cx} cy={cy} r="9" fill="none" stroke={brColor(c.col)} strokeWidth="1.4" opacity="0.4">
                    <animate attributeName="r" from="6" to="14" dur="1.6s" repeatCount="indefinite"/>
                    <animate attributeName="opacity" from="0.55" to="0" dur="1.6s" repeatCount="indefinite"/>
                  </circle>
                )}
                <circle cx={cx} cy={cy} r={c.head ? 5 : 4} fill={brColor(c.col)} stroke="var(--bg-1)" strokeWidth="2"/>
              </g>
            );
          })}
        </svg>

        {/* Commit rows — shifted right of the graph */}
        <div style={{ paddingLeft: GRAPH_W }}>
          {shown.map((c, i) => (
            <div
              key={c.sha}
              style={{
                height: ROW_H,
                display: "grid",
                gridTemplateColumns: "1fr 54px 42px",
                alignItems: "center",
                gap: 10,
                padding: "0 12px 0 8px",
                fontFamily: "var(--font-mono)",
                fontSize: 11.5,
                animation: `commit-appear 0.4s ease-out backwards`,
                animationDelay: i === shown.length - 1 ? "0s" : undefined,
                overflow: "hidden",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, overflow: "hidden" }}>
                {c.branch && (
                  <span className="pill" style={{ background: brColor(c.col), flexShrink: 0 }}>
                    {LIcon.branch(9)} {c.branch}
                  </span>
                )}
                {c.tag && (
                  <span className="pill" style={{ background: "oklch(0.78 0.13 80)", flexShrink: 0 }}>
                    {c.tag}
                  </span>
                )}
                <span className={"kind kind-" + c.kind} style={{ flexShrink: 0 }}>{c.kind}</span>
                <span style={{ color: "var(--fg-0)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {c.msg}
                </span>
              </div>
              <div style={{ color: "var(--fg-2)", fontSize: 11, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.who}</div>
              <div style={{ color: "var(--fg-3)", fontSize: 10.5, textAlign: "right" }}>{c.when}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
