// A small Markdown subset (headings, lists, paragraphs, links, bold, inline code) parsed into
// plain data. The UI renders it as text nodes and elements, never as HTML, so nothing in the
// source can inject markup or scripts.

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'link'; text: string; href: string };

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; inline: Inline[] }
  | { kind: 'list'; items: Inline[][] }
  | { kind: 'paragraph'; inline: Inline[] };

/** Only absolute http(s) links become links; anything else (javascript:, relative paths) stays text. */
export function safeHref(href: string): string | null {
  try {
    const u = new URL(href.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const INLINE_RE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  const push = (node: Inline) => {
    const prev = out[out.length - 1];
    if (node.kind === 'text' && prev?.kind === 'text') prev.text += node.text;
    else if (node.kind !== 'text' || node.text) out.push(node);
  };
  for (const m of src.matchAll(INLINE_RE)) {
    push({ kind: 'text', text: src.slice(last, m.index) });
    if (m[1] !== undefined) push({ kind: 'code', text: m[1] });
    else if (m[2] !== undefined) push({ kind: 'bold', text: m[2] });
    else {
      const href = safeHref(m[4]);
      push(href ? { kind: 'link', text: m[3], href } : { kind: 'text', text: m[3] });
    }
    last = (m.index ?? 0) + m[0].length;
  }
  push({ kind: 'text', text: src.slice(last) });
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: Inline[][] | null = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', inline: parseInline(paragraph.join(' ')) });
    if (list) blocks.push({ kind: 'list', items: list });
    paragraph = [];
    list = null;
  };
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const item = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (heading) {
      flush();
      blocks.push({ kind: 'heading', level: heading[1].length as 1 | 2 | 3 | 4, inline: parseInline(heading[2]) });
    } else if (item) {
      if (paragraph.length) flush();
      (list ??= []).push(parseInline(item[1]));
    } else if (list && /^\s+/.test(raw)) {
      // Continuation of the previous list item.
      list[list.length - 1].push(...parseInline(` ${line.trim()}`));
    } else {
      if (list) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}

export interface ChangelogSection {
  /** `0.2.0`, or null for text that is not under a version heading. */
  version: string | null;
  markdown: string;
}

const VERSION_HEADING = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?/;

/** Splits a semantic-release changelog into one section per `## [x.y.z]` heading. */
export function changelogSections(md: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let current: ChangelogSection | null = null;
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    const m = VERSION_HEADING.exec(line);
    if (m) {
      current = { version: m[1], markdown: `${line}\n` };
      sections.push(current);
    } else if (current) {
      current.markdown += `${line}\n`;
    }
  }
  return sections;
}

function parts(v: string): number[] {
  return v.split('-')[0].split('.').map(n => Number(n) || 0);
}

/** Compares `x.y.z` versions (pre-release suffixes sort before the release). */
export function compareVersions(a: string, b: string): number {
  const pa = parts(a), pb = parts(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  const ra = a.includes('-'), rb = b.includes('-');
  return ra === rb ? 0 : ra ? -1 : 1;
}

/** Sections newer than `since` and not newer than `upTo` (the running version). */
export function sectionsBetween(sections: ChangelogSection[], since: string | null, upTo: string | null): ChangelogSection[] {
  return sections.filter(s => s.version
    && (!since || compareVersions(s.version, since) > 0)
    && (!upTo || compareVersions(s.version, upTo) <= 0));
}
