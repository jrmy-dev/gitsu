import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { parseUnifiedDiff, toSplitRows, toLineRanges, splitPath, diffLineCount, fromHunkDTOs, countChanges, planLineStaging } from '../utils/diffParser';
import { buildCommitMessage, parseCommitMessage } from '../utils/commitMessage';
import { normalizeBlame } from '../utils/blame';
import { statusCode, statusClass } from '../utils/fileStatus';
import { toSnapshot } from '../stores/workdirStore';
import type { CommitDraft } from '../stores/repoStore';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { bulkLabel, conflictPick, FileRow, NO_FILE_SHOWN } from '../components/Staging';

const COMMIT_PATCH = [
  'diff --git a/api.js b/api.js',
  'index 1111111..2222222 100644',
  '--- a/api.js',
  '+++ b/api.js',
  '@@ -1 +1,2 @@',
  ' fetch()',
  '+retry()',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('parses an appended line without blank rows (fetch/retry regression)', () => {
    const [f] = parseUnifiedDiff(COMMIT_PATCH);
    expect(f.path).toBe('api.js');
    expect(f.status).toBe('modified');
    expect(f.additions).toBe(1);
    expect(f.deletions).toBe(0);
    expect(f.hunks).toHaveLength(1);
    expect(f.hunks[0].lines).toEqual([
      { kind: 'ctx', content: 'fetch()', oldNo: 1, newNo: 1 },
      { kind: 'add', content: 'retry()', oldNo: null, newNo: 2 },
    ]);
  });

  it('strips CRLF and tracks old/new numbers across hunks', () => {
    const text = [
      'diff --git a/x.txt b/x.txt',
      '--- a/x.txt',
      '+++ b/x.txt',
      '@@ -2,3 +2,3 @@ fn main()',
      ' a\r',
      '-b\r',
      '+B\r',
      ' c\r',
      '@@ -10,2 +10,3 @@',
      ' j',
      '+k',
      ' l',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f.hunks).toHaveLength(2);
    expect(f.hunks[0].section).toBe('fn main()');
    expect(f.hunks[0].lines.map(l => [l.kind, l.content, l.oldNo, l.newNo])).toEqual([
      ['ctx', 'a', 2, 2], ['del', 'b', 3, null], ['add', 'B', null, 3], ['ctx', 'c', 4, 4],
    ]);
    expect(f.hunks[1].lines.map(l => [l.oldNo, l.newNo])).toEqual([[10, 10], [null, 11], [11, 12]]);
  });

  it('keeps content lines that look like headers inside a hunk', () => {
    const text = [
      'diff --git a/m.md b/m.md',
      '--- a/m.md',
      '+++ b/m.md',
      '@@ -1,2 +1,2 @@',
      '--- old rule',
      '+++ new rule',
      ' tail',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f.hunks[0].lines.map(l => [l.kind, l.content])).toEqual([
      ['del', '-- old rule'], ['add', '++ new rule'], ['ctx', 'tail'],
    ]);
  });

  it('handles no-newline markers, new files, deletions, binaries and multiple files', () => {
    const text = [
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      'index 0000000..3333333',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1 @@',
      '+hello',
      '\\ No newline at end of file',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/img.png b/img.png',
      'index 1..2 100644',
      'Binary files a/img.png and b/img.png differ',
      'diff --git a/dir/with space.txt b/dir/with space.txt',
      '--- a/dir/with space.txt',
      '+++ b/dir/with space.txt',
      '@@ -1 +1 @@',
      '-x',
      '+y',
      '',
    ].join('\n');
    const files = parseUnifiedDiff(text);
    expect(files.map(f => [f.path, f.status, f.binary])).toEqual([
      ['new.txt', 'added', false],
      ['gone.txt', 'deleted', false],
      ['img.png', 'modified', true],
      ['dir/with space.txt', 'modified', false],
    ]);
    expect(files[0].hunks[0].lines[0]).toMatchObject({ kind: 'add', content: 'hello', newNo: 1, noNewline: true });
    expect(files[1].hunks[0].lines[0]).toMatchObject({ kind: 'del', content: 'bye', oldNo: 1 });
    expect(diffLineCount(files[3])).toBe(2);
  });

  it('detects renames', () => {
    const text = [
      'diff --git a/old.js b/new.js',
      'similarity index 90%',
      'rename from old.js',
      'rename to new.js',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f).toMatchObject({ status: 'renamed', oldPath: 'old.js', newPath: 'new.js', path: 'new.js' });
  });

  it('returns [] for empty input', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('diff helpers', () => {
  it('pairs deletions with additions for split view', () => {
    const [f] = parseUnifiedDiff([
      'diff --git a/a b/a', '--- a/a', '+++ b/a',
      '@@ -1,3 +1,2 @@', ' k', '-x', '-y', '+z', '',
    ].join('\n'));
    const rows = toSplitRows(f.hunks[0].lines);
    expect(rows.map(r => [r.left?.content ?? null, r.right?.content ?? null])).toEqual([
      ['k', 'k'], ['x', 'z'], ['y', null],
    ]);
  });

  it('collapses line numbers into ranges', () => {
    expect(toLineRanges([5, 3, 4, 9, 10, 12, 4])).toEqual([[3, 5], [9, 10], [12, 12]]);
    expect(toLineRanges([])).toEqual([]);
  });

  it('splits paths', () => {
    expect(splitPath('src/a/b.ts')).toEqual({ dir: 'src/a/', name: 'b.ts' });
    expect(splitPath('README.md')).toEqual({ dir: '', name: 'README.md' });
  });
});

describe('HunkJson conversion and line staging', () => {
  const hunks = fromHunkDTOs([{
    header: '@@ -3,3 +3,3 @@ fn x()',
    lines: [
      { content: 'keep\r\n', kind: null },
      { content: 'old\n', kind: 'del' },
      { content: 'new\n', kind: 'add' },
      { content: 'tail', kind: null },
    ],
  }]);

  it('derives line numbers and strips newlines', () => {
    expect(hunks[0].section).toBe('fn x()');
    expect(hunks[0].lines.map(l => [l.kind, l.content, l.oldNo, l.newNo])).toEqual([
      ['ctx', 'keep', 3, 3], ['del', 'old', 4, null], ['add', 'new', null, 4], ['ctx', 'tail', 5, 5],
    ]);
    expect(countChanges(hunks)).toEqual({ additions: 1, deletions: 1 });
  });

  it('splits added and removed lines into separate ranges', () => {
    expect(planLineStaging(new Set(['+4']))).toEqual({ addedRanges: [[4, 4]], removedRanges: [] });
    expect(planLineStaging(new Set(['+4', '-4', '+5', '-9']))).toEqual({ addedRanges: [[4, 5]], removedRanges: [[4, 4], [9, 9]] });
  });
});

const draft = (over: Partial<CommitDraft>): CommitDraft => ({
  template: 'conventional', type: 'feat', scope: '', emoji: '✨', subject: '', body: '', push: false, ...over,
});

describe('commit messages', () => {
  it('builds conventional, gitmoji and freeform messages', () => {
    expect(buildCommitMessage(draft({ subject: ' add x ', scope: 'ui' }))).toBe('feat(ui): add x');
    expect(buildCommitMessage(draft({ subject: 'add x', body: 'why\n' }))).toBe('feat: add x\n\nwhy');
    expect(buildCommitMessage(draft({ template: 'gitmoji', subject: 'add x' }))).toBe('✨ add x');
    expect(buildCommitMessage(draft({ template: 'freeform', subject: 'Add x' }))).toBe('Add x');
  });

  it('refuses an empty subject', () => {
    expect(buildCommitMessage(draft({ subject: '   ', body: 'body only' }))).toBe('');
  });

  it('parses messages back into draft fields', () => {
    const types = ['feat', 'fix'];
    expect(parseCommitMessage('fix(api): retry\n\nBecause.', 'conventional', types))
      .toEqual({ type: 'fix', scope: 'api', breaking: false, subject: 'retry', body: 'Because.' });
    expect(parseCommitMessage('wip: stuff', 'conventional', types))
      .toEqual({ type: '', scope: '', breaking: false, subject: 'wip: stuff', body: '' });
    expect(parseCommitMessage('🐛 fix crash\r\n\r\nDetails', 'gitmoji', types))
      .toEqual({ emoji: '🐛', subject: 'fix crash', body: 'Details' });
    expect(parseCommitMessage('Plain', 'freeform', types)).toEqual({ subject: 'Plain', body: '' });
  });
});

describe('normalizeBlame', () => {
  const line = (n: number) => ({ line_number: n, sha: 'abc', author: 'A', date: 1, message: 'm' });

  it('accepts the legacy 0-based map', () => {
    const m = normalizeBlame({ '0': line(1), '1': line(1) });
    expect([...m.keys()]).toEqual([1, 2]);
  });

  it('accepts a Vec of 1-based lines', () => {
    const m = normalizeBlame([line(1), line(2), line(3)]);
    expect([...m.keys()]).toEqual([1, 2, 3]);
  });

  it('ignores garbage', () => {
    expect(normalizeBlame(null).size).toBe(0);
    expect(normalizeBlame('x').size).toBe(0);
  });
});

describe('status helpers', () => {
  it('maps the externally tagged FileStatus enum', () => {
    expect(statusCode('Modified')).toBe('M');
    expect(statusCode('Added')).toBe('A');
    expect(statusCode({ Renamed: 'b.ts' })).toBe('R');
    expect(statusCode({ Copied: 'b.ts' })).toBe('C');
    expect(statusCode('Untracked')).toBe('U');
    expect(statusCode('Conflicted')).toBe('!');
    expect(statusClass('Conflicted')).toBe('X');
    expect(statusClass('Unknown')).toBe('Q');
  });

  it('builds a snapshot with untracked and optional conflicted lists', () => {
    const snap = toSnapshot({
      staged: [{ path: 'a', status: 'Modified', additions: 0, deletions: 0 }],
      unstaged: [{ path: 'b', status: 'Deleted', additions: 0, deletions: 0 }, { path: 'c', status: 'Modified', additions: 0, deletions: 0 }],
      untracked: ['d'],
      conflicted: ['c'],
    });
    expect(snap.staged.map(e => [e.path, e.side])).toEqual([['a', 'staged']]);
    expect(snap.unstaged.map(e => [e.path, e.status])).toEqual([['b', 'Deleted'], ['d', 'Untracked']]);
    expect(snap.conflicted.map(e => e.path)).toEqual(['c']);
    expect(toSnapshot({ staged: [], unstaged: [], untracked: [] }).conflicted).toEqual([]);
  });
});

describe('bulk actions under a filter', () => {
  it('name the whole list without a filter and the shown files with one', () => {
    expect(bulkLabel('Stage', null)).toBe('Stage all');
    expect(bulkLabel('Unstage', null)).toBe('Unstage all');
    expect(bulkLabel('Discard', null)).toBe('Discard all');
    expect(bulkLabel('Stage', 3)).toBe('Stage 3 shown');
    expect(bulkLabel('Unstage', 1)).toBe('Unstage 1 shown');
    expect(bulkLabel('Discard', 2)).toBe('Discard 2 shown…');
    expect(NO_FILE_SHOWN).toBe('No file shown by the filter');
  });
  it('drop the count when the filter shows no file', () => {
    expect(bulkLabel('Stage', 0)).toBe('Stage shown');
    expect(bulkLabel('Unstage', 0)).toBe('Unstage shown');
    expect(bulkLabel('Discard', 0)).toBe('Discard shown…');
  });
});

describe('conflicted row selection', () => {
  it('ticks the checkbox when the selection changes after the row was rendered', () => {
    const [sel, setSel] = createSignal<Set<string>>(new Set());
    const toggle = () => setSel(s => (s.has('a.txt') ? new Set<string>() : new Set(['a.txt'])));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => FileRow({
      entry: { path: 'a.txt', status: 'Conflicted', side: 'conflicted' } as Parameters<typeof FileRow>[0]['entry'],
      selected: false, disabled: false, onSelect: () => {}, onContextMenu: () => {}, onMenuKey: () => {},
      pick: conflictPick(sel, 'a.txt', toggle),
    }), host);
    const box = host.querySelector<HTMLInputElement>('input.file-row-check')!;
    expect(box.checked).toBe(false);
    setSel(new Set(['a.txt'])); // "Select all" from the header
    expect(box.checked).toBe(true);
    box.click();
    expect(sel().has('a.txt')).toBe(false);
    expect(box.checked).toBe(false);
    dispose();
    host.remove();
  });
});
