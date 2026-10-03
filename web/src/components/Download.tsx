import { useMemo } from "react";
import { PLATFORM_LABEL, RELEASES_URL, detectPlatform, formatSize, useLatestRelease } from "../release";

/**
 * Primary call to action: the installer for the visitor's OS, with its real size and
 * version read from the latest GitHub release. Works before the API answers (links to
 * the releases page) and after it fails (same link, said plainly).
 */
export function DownloadButton() {
  const release = useLatestRelease();
  const platform = useMemo(detectPlatform, []);

  if (!platform) {
    return (
      <div className="download">
        <a className="button" href="#install">See the installers</a>
        <span className="button-meta">Windows, macOS and Linux</span>
      </div>
    );
  }

  const label = `Download for ${PLATFORM_LABEL[platform]}`;

  if (release.status === "ready") {
    const pick = release.installers.find((i) => i.platform === platform);
    if (pick) {
      return (
        <div className="download">
          <a className="button" href={pick.url}>{label}</a>
          <span className="button-meta">
            v{release.version} · {pick.kind.toLowerCase()} · {formatSize(pick.size)}
          </span>
        </div>
      );
    }
  }

  return (
    <div className="download">
      <a className="button" href={RELEASES_URL}>{label}</a>
      <span className="button-meta" aria-live="polite">
        {release.status === "loading"
          ? "Looking up the latest version…"
          : "Files are listed on the GitHub releases page"}
      </span>
    </div>
  );
}
