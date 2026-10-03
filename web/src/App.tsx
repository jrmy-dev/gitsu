import { GitsuMark } from "./components/Marks";
import { AiPolicy, CommandLedger, Conflicts, GraphAnatomy, Hero, Limits } from "./components/Sections";
import { Install } from "./components/Install";
import { REPO_URL } from "./release";

const NAV = [
  { href: "#graph", label: "The graph" },
  { href: "#commands", label: "Commands" },
  { href: "#conflicts", label: "Conflicts" },
  { href: "#ai", label: "AI" },
  { href: "#limits", label: "Limits" },
];

export default function App() {
  return (
    <>
      <a className="skip-link" href="#content">Skip to content</a>
      <header className="site-header">
        <div className="wrap">
          <a className="wordmark" href="/" aria-label="Gitsu home">
            <GitsuMark />
            gitsu
          </a>
          <nav className="site-nav" aria-label="Sections">
            <ul>
              {NAV.map((n) => (
                <li key={n.href} className="nav-section"><a href={n.href}>{n.label}</a></li>
              ))}
              <li><a href={REPO_URL}>Source code</a></li>
              <li><a className="nav-download" href="#install">Install</a></li>
            </ul>
          </nav>
        </div>
      </header>

      <main id="content">
        <Hero />
        <GraphAnatomy />
        <CommandLedger />
        <Conflicts />
        <AiPolicy />
        <Limits />
        <Install />
      </main>

      <footer className="site-footer night">
        <div className="wrap grid">
          <div className="footer-about">
            <p>Gitsu is free software under the MIT license, written in Rust and SolidJS on Tauri&nbsp;2.</p>
          </div>
          <ul className="footer-links">
            <li><a href={REPO_URL}>Source code</a></li>
            <li><a href={`${REPO_URL}/blob/main/docs/USER_GUIDE.md`}>User guide</a></li>
            <li><a href={`${REPO_URL}/blob/main/CHANGELOG.md`}>Changelog</a></li>
            <li><a href={`${REPO_URL}/issues/new`}>Report a problem</a></li>
          </ul>
        </div>
      </footer>
    </>
  );
}
