import { useMemo } from "react";
import { LaneMark } from "./Marks";
import {
  PLATFORM_LABEL, RELEASES_URL, REPO_URL, detectPlatform, formatSize, useLatestRelease,
} from "../release";

export function Install() {
  const release = useLatestRelease();
  const platform = useMemo(detectPlatform, []);

  return (
    <section id="install" className="section" aria-labelledby="install-title">
      <div className="wrap grid">
        <div className="install-head">
          <p className="kicker"><LaneMark /> install</p>
          <h2 id="install-title">Install Gitsu</h2>
          <p className="lead">Files come straight from the latest release on GitHub.</p>
        </div>

        <div className="install-list">
          <p className="status" role="status">
            {release.status === "loading" && "Reading the latest release from GitHub…"}
            {release.status === "ready" && `Version ${release.version}`}
          </p>

          {release.status === "loading" && (
            <ul className="installers" aria-hidden="true">
              <li className="placeholder-row" />
              <li className="placeholder-row" />
              <li className="placeholder-row" />
            </ul>
          )}

          {release.status === "error" && (
            <p className="notice">
              The file list couldn't be loaded from GitHub just now. The installers are listed
              on{" "}
              <a href={RELEASES_URL}>the releases page</a>.
            </p>
          )}

          {release.status === "ready" && (
            <ul className="installers">
              {release.installers.map((i) => (
                <li key={i.name} className="installer" data-current={i.platform === platform}>
                  <span>
                    <span className="installer-os">{PLATFORM_LABEL[i.platform]}</span>{" "}
                    <span className="installer-kind">— {i.kind}</span>
                  </span>
                  <a href={i.url}>
                    Download<span className="visually-hidden"> {i.name}</span> · {formatSize(i.size)}
                  </a>
                  <span className="installer-file">{i.name}</span>
                </li>
              ))}
            </ul>
          )}

          <p className="notice">
            Installers aren't signed yet. On Windows, choose “More info”, then “Run anyway”. On
            macOS, open the app the first time with a right-click, then “Open”.
          </p>
        </div>

        <div className="source">
          <h3>Or build from source</h3>
          <pre className="terminal">
            <code>
              <span className="prompt">$ </span>git clone {REPO_URL}{"\n"}
              <span className="prompt">$ </span>cd gitsu &amp;&amp; pnpm install{"\n"}
              <span className="prompt">$ </span>pnpm tauri build
            </code>
          </pre>
          <p>
            You need stable Rust, Node 22 and pnpm 11. Per-system details are in the{" "}
            <a href={`${REPO_URL}#build-from-source`}>README</a>.
          </p>
        </div>
      </div>
    </section>
  );
}
