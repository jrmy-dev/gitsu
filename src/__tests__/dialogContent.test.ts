import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import {
  commitLabel, commitSubject, deleteTagPrompt, dropCommitsPrompt, dropStashPrompt, plural, stashName, trustLabel, undoDetail,
} from '../utils/dialogCopy';
import { subjectLimit } from '../utils/commitMessage';
import { cherryPickBlocker } from '../components/cherryPickPlan';
import { treeIndent } from '../utils/fileTree';
import { operationCommit, operationMeta } from '../components/RepoStateBanner';

describe('subjectLimit', () => {
  it('is silent under 60 characters', () => {
    expect(subjectLimit(10)).toEqual({ level: 'ok', message: null });
  });
  it('warns when close to the limit, with the remaining count', () => {
    expect(subjectLimit(71)).toEqual({ level: 'near', message: '1 character left before the 72 limit.' });
    expect(subjectLimit(60).message).toBe('12 characters left before the 72 limit.');
  });
  it('flags a subject over 72 characters without blocking anything', () => {
    expect(subjectLimit(72).level).toBe('near');
    const over = subjectLimit(92);
    expect(over.level).toBe('over');
    expect(over.message).toContain('20 characters over the 72 limit');
    expect(subjectLimit(73).message).toContain('1 character over');
  });
});

describe('cherryPickBlocker', () => {
  it('asks for a SHA, then for enough characters', () => {
    expect(cherryPickBlocker('', undefined, false)).toMatch(/Enter the SHA/);
    expect(cherryPickBlocker('abc', undefined, false)).toMatch(/at least 7/);
    expect(cherryPickBlocker('abc 1234', undefined, false)).toMatch(/no spaces/);
  });
  it('reports an unknown commit only once the lookup is done', () => {
    expect(cherryPickBlocker('abc1234', undefined, true)).toBeNull();
    expect(cherryPickBlocker('abc1234', false, false)).toMatch(/No commit/);
    expect(cherryPickBlocker('abc1234', true, false)).toBeNull();
  });
});

describe('treeIndent', () => {
  it('steps by one chevron width and never goes negative', () => {
    expect(treeIndent(0)).toBe('6px');
    expect(treeIndent(2)).toBe('38px');
    expect(treeIndent(-1)).toBe('6px');
  });
});

describe('dialog copy', () => {
  it('pluralises', () => {
    expect(plural(1, 'commit')).toBe('1 commit');
    expect(plural(3, 'commit')).toBe('3 commits');
    expect(plural(2, 'entry', 'entries')).toBe('2 entries');
  });
  it('labels a commit with its subject', () => {
    expect(commitLabel('abcdef1234', 'fix: x\n\nbody')).toBe('abcdef1 fix: x');
    expect(commitLabel('abcdef1234')).toBe('abcdef1');
    expect(commitSubject('x'.repeat(100), 10)).toBe('xxxxxxxxx…');
  });
  it('words the drop confirmation for one and several commits', () => {
    const one = dropCommitsPrompt(['abcdef1234'], ['fix: x']);
    expect(one.title).toBe('Drop this commit?');
    expect(one.message).toMatch(/^Its changes are/);
    expect(one.detail).toBe('abcdef1 fix: x');
    const two = dropCommitsPrompt(['a1a1a1a1', 'b2b2b2b2'], ['one', 'two']);
    expect(two.title).toBe('Drop these 2 commits?');
    expect(two.detail).toBe('a1a1a1a one\nb2b2b2b two');
    expect(two.confirmLabel).toBe('Drop 2 commits');
  });
  it('builds the undo detail without repeating lines', () => {
    expect(undoDetail('Commit “x”', 'Commit “x”', 'abcdef1234')).toBe('Commit “x”\nBack to abcdef1');
    expect(undoDetail('Commit “x”', 'Moves HEAD back', null)).toBe('Commit “x”\nMoves HEAD back');
  });
  it('names a stash by its message, not its index', () => {
    expect(stashName({ index: 0, message: 'On main: wip: login' })).toBe('wip: login');
    expect(stashName({ index: 2, message: '' })).toBe('stash@{2}');
    expect(dropStashPrompt({ index: 1, message: 'WIP on main: 1234567 x' }).message).toContain('“1234567 x” (stash@{1})');
  });
  it('quotes tag names the same way everywhere', () => {
    expect(deleteTagPrompt('v1').message).toContain('“v1”');
  });
  it('keeps the trust button short', () => {
    expect(trustLabel('host')).toBe('Trust host');
    expect(trustLabel('certificate')).toBe('Trust certificate');
  });
});

describe('operation banner', () => {
  it('extracts the commit a cherry-pick or revert is applying', () => {
    expect(operationCommit('cherry-pick', 'Cherry-picked commit abc1234 fix: x')).toBe('abc1234 fix: x');
    expect(operationCommit('revert', 'Revert of abc1234 fix: x')).toBe('abc1234 fix: x');
    expect(operationCommit('merge', 'Incoming abc')).toBeNull();
    expect(operationCommit('revert', undefined)).toBeNull();
  });
  it('prefixes the progress with the commit', () => {
    expect(operationMeta('cherry-pick', 'abc1234 x', '2 conflicted files')).toBe('Cherry-picking abc1234 x · 2 conflicted files');
    expect(operationMeta('revert', 'abc1234 x', 'ready to commit')).toBe('Reverting abc1234 x · ready to commit');
    expect(operationMeta('merge', null, 'ready to commit')).toBe('ready to commit');
  });
});
