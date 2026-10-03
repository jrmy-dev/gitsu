import { useEffect, useState } from "react";

export const REPO_URL = "https://github.com/jrmy-dev/gitsu";
export const RELEASES_URL = `${REPO_URL}/releases/latest`;

export type Platform = "windows" | "macos" | "linux";

export interface Installer {
  platform: Platform;
  /** What the file is, in the words a user picks by: "Installer", "Debian package"... */
  kind: string;
  name: string;
  size: number;
  url: string;
}

export type ReleaseState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; version: string; installers: Installer[] };

interface GithubAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

// Order inside a platform = recommendation order.
const KINDS: Array<{ test: RegExp; platform: Platform; kind: string }> = [
  { test: /_x64-setup\.exe$/, platform: "windows", kind: "Installer" },
  { test: /\.msi$/, platform: "windows", kind: "MSI package" },
  { test: /\.dmg$/, platform: "macos", kind: "Disk image (Intel and Apple Silicon)" },
  { test: /\.deb$/, platform: "linux", kind: "Debian / Ubuntu package" },
  { test: /\.rpm$/, platform: "linux", kind: "Fedora / openSUSE package" },
  { test: /\.AppImage$/, platform: "linux", kind: "AppImage" },
];

export function toInstallers(assets: GithubAsset[]): Installer[] {
  const out: Installer[] = [];
  for (const k of KINDS) {
    const a = assets.find((asset) => k.test.test(asset.name));
    if (a) out.push({ platform: k.platform, kind: k.kind, name: a.name, size: a.size, url: a.browser_download_url });
  }
  return out;
}

// The hero button and the install table read the same release: fetch it once.
let request: Promise<ReleaseState> | null = null;

function loadLatestRelease(): Promise<ReleaseState> {
  request ??= fetch("https://api.github.com/repos/jrmy-dev/gitsu/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
  })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
    .then((data: { tag_name: string; assets: GithubAsset[] }): ReleaseState => {
      const installers = toInstallers(data.assets ?? []);
      return installers.length
        ? { status: "ready", version: data.tag_name.replace(/^v/, ""), installers }
        : { status: "error" };
    })
    // Rate limits and offline visitors land here; the UI falls back to the releases page.
    .catch((): ReleaseState => ({ status: "error" }));
  return request;
}

export function useLatestRelease(): ReleaseState {
  const [state, setState] = useState<ReleaseState>({ status: "loading" });
  useEffect(() => {
    let alive = true;
    loadLatestRelease().then((s) => { if (alive) setState(s); });
    return () => { alive = false; };
  }, []);
  return state;
}

export function detectPlatform(): Platform | null {
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua) && !/iPhone|iPad/i.test(ua)) return "macos";
  if (/Linux/i.test(ua) && !/Android/i.test(ua)) return "linux";
  return null;
}

export const PLATFORM_LABEL: Record<Platform, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};

/** Real size from the release, in MB: "5.3 MB". */
export function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}
