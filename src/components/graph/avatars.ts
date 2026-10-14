// Author avatars: a blobatar generated locally from the author (no network request) or colored
// initials, as chosen in Settings › Appearance.
import { blobatar } from 'blobatar';
import { appSettings } from '../../stores/appStore';

/** Avatar colors come from the graph lane tokens (`--graph-lane-0` … `--graph-lane-9`). */
export const AVATAR_COLORS = 10;

export function avatarColorIndex(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % AVATAR_COLORS;
}

/** Background of an initials avatar, darkened so white initials stay readable in both themes. */
export function avatarFill(key: string): string {
  return `color-mix(in srgb, var(--graph-lane-${avatarColorIndex(key)}) 72%, #000)`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** What an author's blobatar is generated from: the e-mail address, else the name. */
export function avatarSeed(email: string | undefined, name: string | undefined): string | null {
  const e = normalizeEmail(email ?? '');
  if (e) return e;
  const n = (name ?? '').trim().toLowerCase();
  return n || null;
}

/** An SVG document as a `data:` URI for `<img src>` (percent-encoded, never parsed as HTML). */
export function svgDataUri(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// The graph shows the same few authors on thousands of rows: one SVG per seed.
const MAX_CACHED = 2000;
const cache = new Map<string, string>();

/** The blobatar data URI of `seed`, generated once. */
export function blobatarUri(seed: string, render: (seed: string) => string = blobatar): string {
  let uri = cache.get(seed);
  if (uri === undefined) {
    uri = svgDataUri(render(seed));
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value as string);
    cache.set(seed, uri);
  }
  return uri;
}

/** Picture of an author for the avatar style setting; null for initials. */
export function avatarUrl(email: string | undefined, name?: string): string | null {
  if (appSettings().avatar_style !== 'blobatar') return null;
  const seed = avatarSeed(email, name);
  return seed ? blobatarUri(seed) : null;
}
