// Builds `gitsu://` links; the backend (deeplink.rs) validates them when they are opened.

export function openRepoLink(path: string): string {
  return `gitsu://open?path=${encodeURIComponent(path)}`;
}

export function cloneRepoLink(url: string): string {
  return `gitsu://clone?url=${encodeURIComponent(url)}`;
}
