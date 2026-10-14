import { describe, it, expect } from 'vitest';
import { changelogSections, compareVersions, parseInline, parseMarkdown, safeHref, sectionsBetween } from '../utils/releaseNotes';

const CHANGELOG = `# Changelog

## [0.3.0](https://github.com/jrmy-dev/gitsu/compare/v0.2.0...v0.3.0) (2026-10-20)

### Features

* per-repository settings ([abc1234](https://github.com/jrmy-dev/gitsu/commit/abc1234))

## [0.2.0](https://github.com/jrmy-dev/gitsu/compare/v0.1.1...v0.2.0) (2026-10-03)

### Bug Fixes

* **ui:** fix \`dates\`

## [0.1.1](https://example.com) (2026-10-01)

* first
`;

describe('markdown subset', () => {
  it('parses headings, lists, paragraphs and inline marks', () => {
    const blocks = parseMarkdown('# Title\n\nSome **bold** and `code`.\n\n* one\n* [two](https://x.dev/a)\n  continued\n- three');
    expect(blocks.map(b => b.kind)).toEqual(['heading', 'paragraph', 'list']);
    expect(blocks[1]).toEqual({ kind: 'paragraph', inline: [
      { kind: 'text', text: 'Some ' }, { kind: 'bold', text: 'bold' }, { kind: 'text', text: ' and ' }, { kind: 'code', text: 'code' }, { kind: 'text', text: '.' },
    ] });
    const list = blocks[2];
    expect(list.kind === 'list' && list.items.length).toBe(3);
    expect(list.kind === 'list' && list.items[1]).toEqual([{ kind: 'link', text: 'two', href: 'https://x.dev/a' }, { kind: 'text', text: ' continued' }]);
  });

  it('never produces links to unsafe targets and keeps HTML as text', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('/relative')).toBeNull();
    expect(safeHref('https://github.com/x')).toBe('https://github.com/x');
    expect(parseInline('[click](javascript:alert(1))').some(n => n.kind === 'link')).toBe(false);
    expect(parseInline('[x](javascript:alert)').every(n => n.kind === 'text')).toBe(true);
    const html = parseMarkdown('<img src=x onerror=alert(1)>');
    expect(html).toEqual([{ kind: 'paragraph', inline: [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }] }]);
  });
});

describe('changelog sections', () => {
  const sections = changelogSections(CHANGELOG);

  it('splits per version heading', () => {
    expect(sections.map(s => s.version)).toEqual(['0.3.0', '0.2.0', '0.1.1']);
    expect(sections[1].markdown).toContain('fix `dates`');
    expect(sections[0].markdown).not.toContain('0.2.0)');
  });

  it('keeps the releases after the previous version up to the running one', () => {
    expect(sectionsBetween(sections, '0.1.1', '0.3.0').map(s => s.version)).toEqual(['0.3.0', '0.2.0']);
    expect(sectionsBetween(sections, '0.2.0', '0.2.0')).toEqual([]);
    expect(sectionsBetween(sections, null, '0.2.0').map(s => s.version)).toEqual(['0.2.0', '0.1.1']);
  });

  it('compares versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });
});
