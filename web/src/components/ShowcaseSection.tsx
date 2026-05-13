import { useState } from "react";
import HeroDag from "./HeroDag";
import MiniConflict from "./visuals/MiniConflict";
import MiniRebase from "./visuals/MiniRebase";
import MiniBlame from "./visuals/MiniBlame";

const DIFF_LINES = [
  { t: " ", ln: 148, code: "function DiffViewer({ file, mode = 'inline' }) {" },
  { t: " ", ln: 149, code: "  const [hunks, setHunks] = useStore(diffStore);" },
  { t: "-", ln: 150, code: "  const visible = hunks;" },
  { t: "-", ln: 151, code: "  // TODO: virtualize when n > 200" },
  { t: "+", ln: 150, code: "  const visible = useVirtualHunks(hunks, {" },
  { t: "+", ln: 151, code: "    estimateSize: (h) => h.lines.length * LINE_H," },
  { t: "+", ln: 152, code: "    overscan: 6," },
  { t: "+", ln: 153, code: "  });" },
  { t: " ", ln: 154, code: "" },
  { t: " ", ln: 155, code: "  return (" },
  { t: " ", ln: 156, code: "    <div ref={parentRef} class={mode === 'split' ? 'two-col' : 'one-col'}>" },
  { t: " ", ln: 157, code: "      {visible.map((h) => (" },
];

function ShowcaseGraph() {
  return <div style={{ padding: 24, fontFamily: "var(--font-mono)", fontSize: 12.5 }}><HeroDag/></div>;
}

function ShowcaseDiff() {
  return (
    <div style={{ padding: 0, fontFamily: "var(--font-mono)", fontSize: 12, lineHeight: 1.7 }}>
      <div style={{ padding: "10px 16px", background: "oklch(0.20 0.005 60)", borderBottom: "1px solid var(--line-soft)", color: "var(--fg-2)", fontSize: 11 }}>
        <span style={{ color: "var(--accent)" }}>@@ -148,12 +148,18 @@</span>
        <span style={{ color: "var(--fg-3)", fontStyle: "italic", marginLeft: 14 }}>function DiffViewer({"{"} file, mode {"}"})</span>
      </div>
      {DIFF_LINES.map((l, i) => (
        <div key={i} style={{
          display: "grid",
          gridTemplateColumns: "60px 30px 1fr",
          background: l.t === "+" ? "oklch(0.32 0.06 150 / 0.18)" : l.t === "-" ? "oklch(0.32 0.07 25 / 0.18)" : "transparent",
          padding: "0 16px",
        }}>
          <span style={{ color: "var(--fg-3)", textAlign: "right", paddingRight: 8 }}>{l.ln}</span>
          <span style={{ color: l.t === "+" ? "var(--add)" : l.t === "-" ? "var(--rem)" : "var(--fg-3)", textAlign: "center" }}>{l.t}</span>
          <span style={{ color: l.t === "+" ? "oklch(0.94 0.06 150)" : l.t === "-" ? "oklch(0.94 0.06 25)" : "var(--fg-1)" }}>{l.code}</span>
        </div>
      ))}
    </div>
  );
}

const TABS = [
  { id: "graph",    lbl: "Graph" },
  { id: "diff",     lbl: "Diff" },
  { id: "conflict", lbl: "Conflits" },
  { id: "rebase",   lbl: "Rebase" },
  { id: "blame",    lbl: "Blame" },
];

function ShowcaseInner({ view }: { view: string }) {
  if (view === "graph")    return <ShowcaseGraph/>;
  if (view === "diff")     return <ShowcaseDiff/>;
  if (view === "conflict") return <div style={{ padding: 24 }}><MiniConflict/></div>;
  if (view === "rebase")   return <div style={{ padding: 32, maxWidth: 540, margin: "0 auto" }}><MiniRebase/></div>;
  if (view === "blame")    return <div style={{ padding: 24, maxWidth: 600, margin: "0 auto" }}><MiniBlame/></div>;
  return null;
}

export default function ShowcaseSection() {
  const [active, setActive] = useState("graph");

  return (
    <section className="showcase">
      <div className="wrap">
        <div className="section-head reveal">
          <span className="eyebrow">Aperçu</span>
          <h2>Cinq écrans, <span className="accent">zéro friction.</span></h2>
          <p>Chaque vue est conçue pour être lisible à 1 m comme à 10 cm. Densité réglable.</p>
        </div>
        <div className="showcase-tabs reveal">
          {TABS.map((t) => (
            <button key={t.id}
                    className={"showcase-tab" + (active === t.id ? " active" : "")}
                    onClick={() => setActive(t.id)}>
              {t.lbl}
            </button>
          ))}
        </div>
        <div className="showcase-frame reveal">
          <ShowcaseInner view={active}/>
        </div>
      </div>
    </section>
  );
}
