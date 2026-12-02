import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { highlightText, segText, sideText, tokensToLines, type Span } from '../utils/highlight';
import { externalHref, renderMarkdown, sanitizeHtml } from '../utils/markdown';
import { changeStarts, nextChange } from '../utils/diffNav';
import { applyEol, defaultEol, detectEol, formatBytes, hasMixedEol, imageMime, isImagePath, isMarkdownPath, normalizeEol } from '../utils/textFile';
import { diffViewArg, diffViewKey, parseDiffPrefs } from '../stores/diffPrefs';
import { cssFontFamily, settingsFromBackend, settingsToBackend } from '../stores/appStore';
import { blameHeat, blameRuns } from '../components/fileview/BlameView';
import { parseUnifiedDiff } from '../utils/diffParser';

describe('tokensToLines', () => {
  it('splits a multi-line token so every line keeps its class', () => {
    const text = 'a /* one\ntwo */ b\nc';
    const spans: Span[] = [{ from: 2, to: 15, cls: 'tok-comment' }, { from: 16, to: 17, cls: 'tok-variableName' }];
    const lines = tokensToLines(text, spans);
    expect(lines).toEqual([
      [{ text: 'a ' }, { text: '/* one', cls: 'tok-comment' }],
      [{ text: 'two */', cls: 'tok-comment' }, { text: ' ' }, { text: 'b', cls: 'tok-variableName' }],
      [{ text: 'c' }],
    ]);
  });

  it('drops CR of CRLF lines and keeps empty lines', () => {
    const text = 'x\r\n\r\ny';
    const lines = tokensToLines(text, [{ from: 0, to: 1, cls: 'k' }, { from: 5, to: 6, cls: 'k' }]);
    expect(lines.map(segText)).toEqual(['x', '', 'y']);
    expect(lines[2]).toEqual([{ text: 'y', cls: 'k' }]);
  });

  it('gives a trailing newline its empty last line', () => {
    expect(tokensToLines('a\n', []).map(segText)).toEqual(['a', '']);
  });
});

describe('sideText', () => {
  it('rebuilds each side of a diff by line number', () => {
    const [f] = parseUnifiedDiff([
      'diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js',
      '@@ -2,2 +2,2 @@', ' keep', '-old', '+new', '',
    ].join('\n'));
    expect(sideText(f.hunks, 'old')).toBe('\nkeep\nold');
    expect(sideText(f.hunks, 'new')).toBe('\nkeep\nnew');
  });
});

describe('highlightText', () => {
  it('highlights a whole file with the grammar of its extension', async () => {
    const lines = await highlightText('demo.js', 'const s = "x";\n/* a\n b */ let y = 1;');
    expect(lines).not.toBeNull();
    expect(lines![0].find(s => s.text === 'const')?.cls).toMatch(/tok-keyword/);
    expect(lines![0].find(s => s.text === '"x"')?.cls).toMatch(/tok-string/);
    expect(lines![1][0].cls).toMatch(/tok-comment/);
    expect(lines![2][0]).toEqual({ text: ' b */', cls: expect.stringMatching(/tok-comment/) });
    expect(lines!.map(segText)).toEqual(['const s = "x";', '/* a', ' b */ let y = 1;']);
  });

  it('returns null for unknown languages and huge texts', async () => {
    expect(await highlightText('notes.unknownext', 'x')).toBeNull();
    expect(await highlightText('a.js', 'x'.repeat(1_000_001))).toBeNull();
  });
});

describe('markdown preview', () => {
  it('renders GitHub-flavoured Markdown', () => {
    const html = renderMarkdown('# Title\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<table>');
    expect(html).toContain('checkbox');
  });

  it('strips scripts, frames, handlers and javascript: links', () => {
    const html = renderMarkdown([
      '<script>alert(1)</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<img src=x onerror="alert(1)">',
      '<a href="javascript:alert(1)">bad</a>',
      '[also bad](javascript:alert(2))',
      '<div onclick="alert(3)" style="position:fixed">x</div>',
      '<form action="https://evil.example"><input></form>',
    ].join('\n\n'));
    expect(html).not.toMatch(/<script|<iframe|onerror|onclick|javascript:|<form|<input|style=/i);
    expect(renderMarkdown('- [x] done')).toMatch(/<input[^>]*disabled[^>]*type="checkbox"|<input[^>]*type="checkbox"[^>]*disabled/);
  });

  it('keeps safe links and replaces remote images by their alt text', () => {
    const html = renderMarkdown('[site](https://example.com) [mail](mailto:a@b.c) [top](#top)\n\n![logo](https://example.com/logo.png)');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('href="mailto:a@b.c"');
    expect(html).toContain('href="#top"');
    expect(html).not.toContain('<img');
    expect(html).toContain('[logo]');
  });

  it('drops relative links (nothing to open) and opens only http(s) / mailto externally', () => {
    expect(sanitizeHtml('<a href="docs/x.md">x</a>')).toBe('<a>x</a>');
    expect(externalHref('https://a.b')).toBe('https://a.b');
    expect(externalHref('mailto:x@y')).toBe('mailto:x@y');
    expect(externalHref('#anchor')).toBeNull();
    expect(externalHref('file:///etc/passwd')).toBeNull();
    expect(externalHref(null)).toBeNull();
  });
});

describe('change navigation', () => {
  it('finds the start of each run of changes', () => {
    expect(changeStarts(['ctx', 'add', 'add', 'ctx', 'del', 'add', 'ctx', 'del'])).toEqual([1, 4, 7]);
    expect(changeStarts([])).toEqual([]);
  });

  it('moves to the next or previous run and stops at the ends', () => {
    const starts = [1, 4, 7];
    expect(nextChange(starts, -1, 1)).toBe(1);
    expect(nextChange(starts, 1, 1)).toBe(4);
    expect(nextChange(starts, 5, 1)).toBe(7);
    expect(nextChange(starts, 7, 1)).toBeNull();
    expect(nextChange(starts, 7, -1)).toBe(4);
    expect(nextChange(starts, 1, -1)).toBeNull();
  });
});

describe('line endings and file kinds', () => {
  it('detects the dominant line ending', () => {
    expect(detectEol('a\r\nb\r\nc\n', 'lf')).toBe('crlf');
    expect(detectEol('a\nb\r\nc\n', 'crlf')).toBe('lf');
    expect(detectEol('single line', 'crlf')).toBe('crlf');
    expect(hasMixedEol('a\r\nb\n')).toBe(true);
    expect(hasMixedEol('a\r\nb\r\n')).toBe(false);
    expect(hasMixedEol('a\nb\n')).toBe(false);
  });

  it('writes every line break with the chosen ending', () => {
    expect(applyEol('a\nb\r\nc', 'crlf')).toBe('a\r\nb\r\nc');
    expect(applyEol('a\r\nb', 'lf')).toBe('a\nb');
    expect(normalizeEol('a\r\nb')).toBe('a\nb');
    expect(defaultEol('auto', true)).toBe('crlf');
    expect(defaultEol('auto', false)).toBe('lf');
    expect(defaultEol('lf', true)).toBe('lf');
  });

  it('recognizes images and Markdown', () => {
    for (const p of ['a.png', 'dir/b.JPG', 'c.jpeg', 'd.gif', 'e.webp', 'f.bmp', 'g.ico', 'h.svg']) expect(isImagePath(p), p).toBe(true);
    expect(isImagePath('a.txt')).toBe(false);
    expect(isImagePath('.png')).toBe(false);
    expect(imageMime('x.svg')).toBe('image/svg+xml');
    expect(isMarkdownPath('README.md')).toBe(true);
    expect(isMarkdownPath('notes.markdown')).toBe(true);
    expect(isMarkdownPath('a.mdx')).toBe(false);
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
});

describe('diff preferences', () => {
  it('parses stored prefs defensively', () => {
    expect(parseDiffPrefs(null)).toEqual({ layout: 'hunks', ignoreWhitespace: false, wrap: null, wordDiff: true });
    expect(parseDiffPrefs({ layout: 'full', ignoreWhitespace: true, wrap: false, wordDiff: false })).toEqual({ layout: 'full', ignoreWhitespace: true, wrap: false, wordDiff: false });
    expect(parseDiffPrefs({ layout: 'weird', wrap: 'yes' })).toEqual({ layout: 'hunks', ignoreWhitespace: false, wrap: null, wordDiff: true });
  });

  it('sends a view only when it differs from the stageable default', () => {
    expect(diffViewArg({ layout: 'hunks', ignoreWhitespace: false, wrap: true, wordDiff: true })).toBeUndefined();
    expect(diffViewArg({ layout: 'full', ignoreWhitespace: false, wrap: null, wordDiff: true })).toEqual({ ignoreWhitespace: false, fullFile: true });
    expect(diffViewArg({ layout: 'hunks', ignoreWhitespace: true, wrap: null, wordDiff: true })).toEqual({ ignoreWhitespace: true, fullFile: false });
    expect(diffViewKey({ layout: 'hunks', ignoreWhitespace: false, wrap: true, wordDiff: true })).toBe(diffViewKey({ layout: 'hunks', ignoreWhitespace: false, wrap: false, wordDiff: true }));
  });
});

describe('editor settings', () => {
  it('maps and clamps editor preferences', () => {
    const s = settingsFromBackend({ editor_font_size: 99, editor_tab_size: 0, editor_eol: 'crlf', syntax_highlighting: false }, null);
    expect(s.editor_font_size).toBe(32);
    expect(s.editor_tab_size).toBe(1);
    expect(s.editor_eol).toBe('crlf');
    expect(s.syntax_highlighting).toBe(false);
    const d = settingsFromBackend({ editor_eol: 'mac' }, null);
    expect(d.editor_eol).toBe('auto');
    expect(d.editor_line_numbers).toBe(true);
    const out = settingsToBackend({ ...d, editor_font_family: '  Fira Code ' }, {});
    expect(out.editor_font_family).toBe('Fira Code');
  });

  it('quotes font names for CSS', () => {
    expect(cssFontFamily('Fira Code')).toBe('"Fira Code"');
    expect(cssFontFamily('monospace')).toBe('monospace');
    expect(cssFontFamily('"A", B')).toBe('"A", B');
    expect(cssFontFamily('  ')).toBe('');
  });
});

describe('blame and history helpers', () => {
  it('scales age heat between the oldest and newest commit', () => {
    const heat = blameHeat([{ date: 100, committed: true }, { date: 300, committed: true }, { date: 0, committed: false }]);
    expect(heat(100)).toBe(0);
    expect(heat(200)).toBe(0.5);
    expect(heat(300)).toBe(1);
    expect(blameHeat([{ date: 5, committed: true }])(5)).toBe(1);
  });
  it('groups consecutive lines of one commit into runs', () => {
    const b = ['a', 'a', 'b', 'a'].map(sha => ({ sha }));
    expect(blameRuns(b, 4).map(r => [r.start, r.end])).toEqual([[0, 2], [2, 3], [3, 4]]);
    expect(blameRuns(b, 1).map(r => [r.start, r.end])).toEqual([[0, 1]]);
    expect(blameRuns([], 0)).toEqual([]);
  });
});

describe('blame runs with missing data', () => {
  it('never merges lines without blame into a run', () => {
    const b = [{ sha: 'a' }, undefined, undefined, { sha: 'a' }] as unknown as { sha: string }[];
    expect(blameRuns(b, 4).map(r => [r.start, r.end])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]]);
  });
});
