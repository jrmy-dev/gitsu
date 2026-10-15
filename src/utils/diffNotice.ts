// Wording of the diff panel's non-text states and the counters around it.

/** 30002 -> "30,002". */
export function formatCount(n: number): string {
  return n.toLocaleString('en');
}

const BINARY_KINDS: Record<string, string> = {
  png: 'PNG image', jpg: 'JPEG image', jpeg: 'JPEG image', gif: 'GIF image', webp: 'WebP image', bmp: 'BMP image', ico: 'icon',
  pdf: 'PDF document', zip: 'ZIP archive', gz: 'gzip archive', tar: 'tar archive', '7z': '7-Zip archive',
  exe: 'executable', dll: 'library', so: 'library', dylib: 'library', wasm: 'WebAssembly module',
  ttf: 'font', otf: 'font', woff: 'font', woff2: 'font', mp3: 'audio file', wav: 'audio file', mp4: 'video file', mov: 'video file',
};

/** "Binary file (PNG image): no text diff." — the type comes from the extension when it is a known one. */
export function binaryNotice(path: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  const kind = BINARY_KINDS[ext];
  return `Binary file${kind ? ` (${kind})` : ''}: no text diff available.`;
}

export function largeDiffNotice(lines: number): string {
  return `Large diff (${formatCount(lines)} lines) hidden for performance.`;
}
