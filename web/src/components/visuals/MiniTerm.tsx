import { useState, useEffect } from "react";

export default function MiniTerm() {
  const [out, setOut] = useState("");
  const target = "  3 files changed, 217 insertions(+), 41 deletions(-)";

  useEffect(() => {
    let i = 0;
    const t = setInterval(() => {
      i += 2;
      setOut(target.slice(0, i));
      if (i >= target.length) clearInterval(t);
    }, 30);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="mini-term" style={{ width: "100%" }}>
      <div><span className="prompt">~/gitsu</span> <span style={{ color: "var(--fg-2)" }}>❯</span> git commit -am "perf: lazy lanes"</div>
      <div style={{ color: "var(--fg-3)" }}>[feat/diff-virtualized 8a4f3c1] perf: lazy lanes</div>
      <div style={{ color: "var(--fg-3)" }}>{out}<span className="cursor"/></div>
    </div>
  );
}
