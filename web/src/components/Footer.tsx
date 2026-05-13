import GitsuMark from "./icons/GitsuMark";

export default function Footer() {
  return (
    <footer>
      <div className="wrap">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 16 }}>
          <div className="footer-brand">
            <div className="name">
              <GitsuMark size={20}/>
              gitsu<span className="dot">.</span>
            </div>
            <p>Un client Git desktop natif, open source, augmenté à l'IA.<br/>Construit avec Tauri 2, Rust et SolidJS.</p>
          </div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--fg-3)", display: "flex", gap: 16 }}>
            <span>v0.4.0-rc.2</span>
            <span>·</span>
            <span>build 8a4f3c1</span>
            <span>·</span>
            <span>MIT</span>
          </div>
        </div>
        <div className="footer-bottom" style={{ justifyContent: "center" }}>
          <span>© 2026 Gitsu — Tous droits réservés</span>
        </div>
      </div>
    </footer>
  );
}
