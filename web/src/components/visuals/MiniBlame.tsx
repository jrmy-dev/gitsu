const rows = [
  { sha: "8a4f3c1", who: "léa",  ln: "function virtualize(hunks) {" },
  { sha: "bc91e02", who: "léa",  ln: "  const obs = new IO();" },
  { sha: "7e0a221", who: "noor", ln: "  return hunks.filter(h =>" },
  { sha: "bc91e02", who: "léa",  ln: "    obs.isVisible(h.id));" },
  { sha: "8a4f3c1", who: "léa",  ln: "}" },
];

export default function MiniBlame() {
  return (
    <div className="mini-blame" style={{ width: "100%" }}>
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <span className="sha">{r.sha}</span>
          <span className="who">{r.who}</span>
          <span className="ln">{r.ln}</span>
        </div>
      ))}
    </div>
  );
}
