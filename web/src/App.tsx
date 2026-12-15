import { useEffect, useRef, useState } from "react";
import { GitsuMark } from "./components/Marks";
import {
  AiPolicy, CommandLedger, Facts, Hero, Limits, LocalFirst, Showcase,
} from "./components/Sections";
import { Tour } from "./components/Tour";
import { Install } from "./components/Install";
import { REPO_URL } from "./release";
import { useScrollReveal } from "./motion";

const NAV = [
  { href: "#features", label: "Features" },
  { href: "#local", label: "Local-first" },
  { href: "#ai", label: "AI" },
  { href: "#limits", label: "Limits" },
];

/** True once the page has scrolled past the top sentinel; draws the header's rule. */
function useScrolled() {
  const sentinel = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setScrolled(!e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return { sentinel, scrolled };
}

export default function App() {
  useScrollReveal();
  const { sentinel, scrolled } = useScrolled();

  return (
    <>
      <a className="skip-link" href="#content">Skip to content</a>
      <div ref={sentinel} id="top" className="top-sentinel" aria-hidden="true" />
      <header className="site-header" data-scrolled={scrolled}>
        <div className="wrap">
          <a className="wordmark" href="#top" aria-label="Gitsu, back to top">
            <GitsuMark />
            gitsu
          </a>
          <nav className="site-nav" aria-label="Sections">
            <ul>
              {NAV.map((n) => (
                <li key={n.href} className="nav-section"><a href={n.href}>{n.label}</a></li>
              ))}
              <li><a href={REPO_URL}>Source</a></li>
              <li><a className="nav-download" href="#install">Install</a></li>
            </ul>
          </nav>
        </div>
      </header>

      <main id="content">
        <Hero />
        <Showcase />
        <Facts />
        <Tour />
        <CommandLedger />
        <LocalFirst />
        <AiPolicy />
        <Limits />
        <Install />
      </main>

      <footer className="site-footer">
        <div className="wrap footer-grid">
          <div className="footer-about">
            <a className="wordmark" href="#top" aria-label="Gitsu, back to top">
              <GitsuMark size={24} />
              gitsu
            </a>
            <p>Free software under the MIT license, written in Rust and SolidJS on Tauri&nbsp;2.</p>
          </div>
          <ul className="footer-links">
            <li><a href={REPO_URL}>Source code</a></li>
            <li><a href={`${REPO_URL}/blob/main/docs/USER_GUIDE.md`}>User guide</a></li>
            <li><a href={`${REPO_URL}/blob/main/FEATURES.md`}>Feature registry</a></li>
            <li><a href={`${REPO_URL}/blob/main/CHANGELOG.md`}>Changelog</a></li>
            <li><a href={`${REPO_URL}/issues/new`}>Report a problem</a></li>
            <li><a href="/legal.html">Privacy &amp; legal</a></li>
          </ul>
        </div>
      </footer>
    </>
  );
}
