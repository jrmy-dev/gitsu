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

describe('fenced code blocks', () => {
  it('renders a fence as one block, one line per line, without the fence or language tag', () => {
    const blocks = parseMarkdown('Getting started\n\n```sh\npnpm install\npnpm dev\n```\n\nDone');
    expect(blocks).toEqual([
      { kind: 'paragraph', inline: [{ kind: 'text', text: 'Getting started' }] },
      { kind: 'codeblock', text: 'pnpm install\npnpm dev' },
      { kind: 'paragraph', inline: [{ kind: 'text', text: 'Done' }] },
    ]);
  });

  it('keeps markdown markers and blank lines inside the fence literal, and closes an open fence at the end', () => {
    expect(parseMarkdown('~~~\n# not a heading\n\n* not a list\n~~~')).toEqual([{ kind: 'codeblock', text: '# not a heading\n\n* not a list' }]);
    expect(parseMarkdown('```\nopen')).toEqual([{ kind: 'codeblock', text: 'open' }]);
  });
});

describe('fence edge cases', () => {
  const code = (src: string) => parseMarkdown(src).filter(b => b.kind === 'codeblock').map(b => (b.kind === 'codeblock' ? b.text : ''));

  it('does not open a backtick fence when the info string holds a backtick', () => {
    expect(parseMarkdown('```x``` text\n\nafter').map(b => b.kind)).toEqual(['paragraph', 'paragraph']);
  });

  it('caps the opener indent at 3 spaces', () => {
    expect(code('    ```\n    not a fence')).toEqual([]);
    expect(code('   ```\nin\n   ```')).toEqual(['in']);
  });

  it('closes only with the same character and at least the same length', () => {
    expect(code('~~~\na\n```\nb\n~~~')).toEqual(['a\n```\nb']);
    expect(code('````\na\n```\nb\n````')).toEqual(['a\n```\nb']);
    expect(code('```\na\n``` trailing\nb\n```')).toEqual(['a\n``` trailing\nb']);
  });

  it('handles CRLF input and an unclosed fence', () => {
    expect(code('```sh\r\npnpm i\r\npnpm dev\r\n```\r\n')).toEqual(['pnpm i\npnpm dev']);
    expect(code('```\nrest\nof doc')).toEqual(['rest\nof doc']);
  });

  it('keeps HTML inside a code block as plain text', () => {
    expect(code('```\n<img src=x onerror=alert(1)>\n```')).toEqual(['<img src=x onerror=alert(1)>']);
  });
});

describe('changelog filtering details', () => {
  it('keeps brand names and identifiers as written', () => {
    const [s] = changelogSections('## [1.0.0](https://x) (2026-11-01)\n\n* macOS builds\n* npm audit\n* pickers.ts rewrite\n* useFoo hook\n* per-repo settings\n* fix crash\n');
    expect(s.markdown).toMatch(/\* macOS builds\n\* npm audit\n\* pickers\.ts rewrite\n\* useFoo hook\n\* Per-repo settings\n\* Fix crash\n/);
  });

  it('sentence-cases section headings without their glyph, and drops pull request and issue references', () => {
    const [s] = changelogSections('## [1.0.0](https://x) (2026-11-01)\n\n### \u26a0 BREAKING CHANGES\n\n* new config format\n\n### Bug Fixes\n\n* auto-fetch no longer blocks (#24), closes #3, #4\n\n### Performance Improvements\n\n* faster graph ([abc1234](https://x/commit/abc1234)) (#9)\n');
    expect(s.markdown).toContain('### Breaking changes\n');
    expect(s.markdown).toContain('### Bug fixes\n');
    expect(s.markdown).toContain('### Performance\n');
    expect(s.markdown).toContain('* Auto-fetch no longer blocks\n');
    expect(s.markdown).toContain('* Faster graph\n');
    expect(s.markdown).not.toMatch(/#\d|\u26a0/);
  });

  it('drops linked references as semantic-release writes them', () => {
    const [s] = changelogSections('## [1.3.0](https://x) (2026-12-23)\n\n### Features\n\n* decode blame ([#24](https://x/issues/24)) ([d1af3dc](https://x/commit/d1af3dc0)), closes [#3](https://x/issues/3)\n* rescan agents ([#23](https://x/issues/23)), closes [#1](https://x/issues/1) [#2](https://x/issues/2)\n');
    expect(s.markdown).toContain('* Decode blame\n* Rescan agents\n');
  });

  it('copies fenced blocks verbatim', () => {
    const [s] = changelogSections('## [1.0.0](https://x) (2026-11-01)\n\n### Features\n\n* run it:\n\n```sh\n### Chores\n* keep me (abc1234)\n```\n\n* later\n');
    expect(s.markdown).toContain('```sh\n### Chores\n* keep me (abc1234)\n```');
    expect(s.markdown).toContain('* Later');
  });

  it('drops a release with nothing left after filtering', () => {
    const out = changelogSections('## [1.1.0](https://x) (2026-11-02)\n\n### Chores\n\n* bump\n\n## [1.0.0](https://x) (2026-11-01)\n\n### Features\n\n* thing\n');
    expect(out.map(x => x.version)).toEqual(['1.0.0']);
  });
});

describe('changelog sections', () => {
  const sections = changelogSections(CHANGELOG);

  it('splits per version heading', () => {
    expect(sections.map(s => s.version)).toEqual(['0.3.0', '0.2.0', '0.1.1']);
    expect(sections[1].markdown).toContain('Fix `dates`');
    expect(sections[0].markdown).not.toContain('0.2.0)');
  });

  it('drops commit hashes and the generator footer from the notes', () => {
    const [first] = changelogSections(`## [1.0.0](https://x/compare) (2026-11-01)

* new thing ([abc1234](https://x/commit/abc1234))
* plain (4d2752c)

This file is generated by [semantic-release](https://x) from commits. Do not edit it by hand.
`);
    expect(first.markdown).toContain('* New thing\n');
    expect(first.markdown).toContain('* Plain\n');
    expect(first.markdown).not.toMatch(/abc1234|4d2752c|generated by/);
    expect(changelogSections('## 1.0.0\n\n* limit raised to 1000000 (1000000) and (deadbeef)\n')[0].markdown).toContain('(1000000) and (deadbeef)');
  });

  it('capitalizes bullets and leaves out internal sections', () => {
    const [first] = changelogSections(`## [1.0.0](https://x) (2026-11-01)

### Features

* **ui:** add a thing
* already Fine

### Chores

* bump deps

### Refactor

* move code

### Bug Fixes

* fix a crash
`);
    expect(first.markdown).toContain('* **ui:** Add a thing\n');
    expect(first.markdown).toContain('* already Fine'.replace('already', 'Already'));
    expect(first.markdown).toContain('* Fix a crash');
    expect(first.markdown).not.toMatch(/bump deps|move code|Chores|Refactor/);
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
