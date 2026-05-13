const FEATURES = [
  "Graph DAG 50k commits",
  "Conflit 3-way intégré",
  "Rebase drag & drop",
  "IA commit messages",
  "Terminal embarqué",
  "Worktrees natifs",
  "Recherche sémantique",
  "Pull Requests inline",
  "Blame & Bisect guidé",
  "0 subscription",
  "MIT open source",
  "Tauri 2 · 180 MB",
];

export default function LogosStrip() {
  const doubled = [...FEATURES, ...FEATURES];
  return (
    <div className="logos-strip">
      <div className="label">Tout ce dont vous avez besoin, sans le reste</div>
      <div className="logos-track">
        {doubled.map((n, i) => (
          <span key={i} className="logo-item">{n}</span>
        ))}
      </div>
    </div>
  );
}
