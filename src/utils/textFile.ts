// Small helpers for file views and the editor: line endings, image and Markdown detection.

export type Eol = 'lf' | 'crlf';
export type EolSetting = 'auto' | Eol;

/** The dominant line ending of `text`; `fallback` when it has no line break. */
export function detectEol(text: string, fallback: Eol): Eol {
  let crlf = 0;
  let lf = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    if (i > 0 && text[i - 1] === '\r') crlf++; else lf++;
  }
  if (!crlf && !lf) return fallback;
  return crlf > lf ? 'crlf' : 'lf';
}

/** Some lines end with CRLF and others with LF. */
export function hasMixedEol(text: string): boolean {
  const crlf = /\r\n/.test(text);
  return crlf && /(^|[^\r])\n/.test(text);
}

export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** `text` with every line break written as `eol`. */
export function applyEol(text: string, eol: Eol): string {
  const lf = normalizeEol(text);
  return eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf;
}

/** Line ending for files without one yet, from the editor setting. */
export function defaultEol(setting: EolSetting, windows: boolean): Eol {
  if (setting === 'auto') return windows ? 'crlf' : 'lf';
  return setting;
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
};

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function imageMime(path: string): string | null {
  return IMAGE_MIME[extension(path)] ?? null;
}

export function isImagePath(path: string | null | undefined): boolean {
  return !!path && imageMime(path) !== null;
}

export function isMarkdownPath(path: string | null | undefined): boolean {
  return !!path && ['md', 'markdown', 'mdown', 'mkd'].includes(extension(path));
}

/** "12 B", "3.4 KB", "1.2 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
