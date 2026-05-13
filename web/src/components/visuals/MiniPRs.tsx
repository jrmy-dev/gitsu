const PRS = [
  { num: 412, t: "Virtualize diff hunks for huge files",  st: "review" },
  { num: 410, t: "Conflict resolver: 3-way merge UI",     st: "open" },
  { num: 409, t: "Fix graph column collapse",             st: "open" },
  { num: 405, t: "WIP: pluggable AI providers",          st: "draft" },
];

export default function MiniPRs() {
  return (
    <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 6 }}>
      {PRS.map((p, i) => (
        <div key={i} style={{
          display: "grid", gridTemplateColumns: "12px 1fr auto", gap: 8, alignItems: "center",
          padding: "5px 10px", background: "var(--bg-2)", border: "1px solid var(--line)",
          borderRadius: 6, fontFamily: "var(--font-mono)", fontSize: 10.5,
        }}>
          <span style={{
            width: 8, height: 8, borderRadius: "50%",
            background: p.st === "draft" ? "var(--fg-3)" : p.st === "review" ? "oklch(0.78 0.13 80)" : "var(--add)",
          }}/>
          <span style={{ color: "var(--fg-1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.t}</span>
          <span style={{ color: "var(--fg-3)" }}>#{p.num}</span>
        </div>
      ))}
    </div>
  );
}
