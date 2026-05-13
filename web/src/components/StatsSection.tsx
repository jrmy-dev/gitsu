function Stat({ num, unit, lbl, sub }: { num: string; unit?: string; lbl: string; sub: string }) {
  return (
    <div className="stat reveal">
      <div className="num">{num}{unit && <span className="unit">{unit}</span>}</div>
      <div className="lbl">{lbl}</div>
      <div className="sub">{sub}</div>
    </div>
  );
}

export default function StatsSection() {
  return (
    <section className="stats">
      <div className="wrap">
        <div className="stats-grid">
          <Stat num="72"  unit="ms" lbl="Premier paint sur diff 18k lignes" sub="vs 840 ms sans virtualisation"/>
          <Stat num="50k"           lbl="Commits affichables sans ralentir"  sub="DAG en O(n) sweep"/>
          <Stat num="4"             lbl="Providers IA supportés"             sub="Anthropic · OpenAI · OpenRouter · Ollama"/>
          <Stat num="180" unit="MB" lbl="Binary size · macOS arm64"         sub="Tauri 2 + Rust"/>
        </div>
      </div>
    </section>
  );
}
