import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import {
  abortCopy, commitLabel, commitSubject, conflictFilesDetail, deleteBranchPrompt, deleteRemoteBranchPrompt, deleteRemoteTagPrompt, deleteTagPrompt, mergePrompt, rebasePrompt, removeRemotePrompt, resetPrompt, revertCommitsPrompt, dropCommitsPrompt, dropStashPrompt, forgetCredentialsPrompt, forgetCredentialsResult, plural, stashName, trustLabel, undoSentence, restoreFilesPrompt,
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
    expect(one.message).toMatch(/Undo can bring it back\.$/);
    expect(one.dangerConfirm).toBe(true);
    expect(one.detail).toBe('abcdef1 fix: x');
    const two = dropCommitsPrompt(['a1a1a1a1', 'b2b2b2b2'], ['one', 'two']);
    expect(two.title).toBe('Drop these 2 commits?');
    expect(two.detail).toBe('a1a1a1a one\nb2b2b2b two');
    expect(two.confirmLabel).toBe('Drop 2 commits');
  });
  it('turns the backend undo description into a plain sentence', () => {
    expect(undoSentence("Undo 'reset: moving to HEAD': move 'main' back to 24113b9")).toBe("Move 'main' back to 24113b9.");
    expect(undoSentence('Brings the branch back.')).toBe('Brings the branch back.');
    expect(undoSentence('')).toBeNull();
  });
  it('words every confirm as what happens, what is lost, whether it can be undone', () => {
    for (const c of [
      deleteBranchPrompt('feature/x', false), deleteBranchPrompt('feature/x', true), removeRemotePrompt('origin', 2),
      deleteRemoteBranchPrompt('x', 'origin'), deleteRemoteTagPrompt('v1', ['origin']), resetPrompt('soft', 'abcdef1234'),
      resetPrompt('hard', 'abcdef1234', 'fix: x'), revertCommitsPrompt(['a1a1a1a1']), dropStashPrompt({ index: 0, message: 'wip' }), deleteTagPrompt('v1'),
      mergePrompt('a', 'b', { note: null, files: [] }),
    ]) {
      expect(c.title).toMatch(/\?$/);
      expect(c.message.split(String.fromCharCode(10)).length).toBeGreaterThanOrEqual(3);
      expect(c.message).toMatch(/undo|Undo/);
      expect(c.message).not.toMatch(/DISCARDED/);
    }
  });
  it('splits the rebase confirm into labelled blocks with the Undo note last', () => {
    const r = rebasePrompt('main', '07eb78f', 'The 2 commits', { note: null, files: ['src/pricing.ts'] });
    expect(r.message).toBe('The 2 commits of “main” are replayed on top of “07eb78f” and get new SHAs. Nothing is lost.');
    expect(r.detailLabel).toBe('Likely conflicts (1 file)');
    expect(r.detail).toBe('src/pricing.ts');
    expect(r.warning).toMatch(/force push/);
        expect(r.title).toMatch(/\?$/);
    expect(r.note).toMatch(/not pushed/);
    const one = rebasePrompt('main', 'dev', 'The commit', { note: 'Likely conflicts in 1 file:', files: ['a.ts'] }, true);
    expect(one.message).toBe('The commit of “main” is replayed on top of “dev” and gets a new SHA. Nothing is lost.');
    expect(one.detailLabel).toBe('Likely conflicts (1 file)');
    const clean = rebasePrompt('main', 'dev', 'The commit', { note: null, files: [] }, true);
    expect(clean.detailLabel).toBeUndefined();
    expect(clean.message).toContain('is replayed');
    expect(rebasePrompt('a', 'b', 'The commits', { note: 'No conflicts expected.', files: [] }).message).toContain('No conflicts expected.');
  });
  it('never claims Undo for a file restore', () => {
    const r = restoreFilesPrompt('src/a.ts', 'abc1234', 1);
    expect(r.title).toBe('Restore src/a.ts?');
    expect(r.message).toContain('Undo does not cover this.');
    expect(r.dangerConfirm).toBe(true);
    expect(r.message).toContain('It has no uncommitted changes, so nothing is overwritten.');
    expect(restoreFilesPrompt('2 files', 'abc1234', 2).message).toContain('None of them has any uncommitted changes, so nothing is overwritten.');
  });
  it('titles name the object in curly quotes and the button repeats the verb', () => {
    const p = deleteBranchPrompt('feature/x', false);
    expect(p.title).toBe('Delete branch “feature/x”?');
    expect(p.confirmLabel).toBe('Delete branch');
    expect(deleteBranchPrompt('feature/x', true).confirmLabel).toBe('Force delete branch');
    expect(resetPrompt('hard', 'abcdef1234', 'fix: x')).toMatchObject({ title: 'Hard reset to abcdef1?', confirmLabel: 'Hard reset', detail: 'abcdef1 fix: x', dangerConfirm: true });
    expect(resetPrompt('soft', 'abcdef1234').dangerConfirm).toBe(false);
  });
  it('lists the predicted conflict files in the detail box, not in the sentence', () => {
    const m = mergePrompt('a', 'b', { note: 'Likely conflicts in 1 file:', files: ['src/pricing.ts'] });
    expect(m.detail).toBe('src/pricing.ts');
    expect(m.message).toContain('Likely conflicts in 1 file:');
    expect(conflictFilesDetail(Array.from({ length: 10 }, (_, i) => `f${i}`))).toMatch(/and 2 more$/);
  });
  it('names a stash by its message, not its index', () => {
    expect(stashName({ index: 0, message: 'On main: wip: login' })).toBe('wip: login');
    expect(stashName({ index: 2, message: '' })).toBe('stash@{2}');
    expect(dropStashPrompt({ index: 1, message: 'WIP on main: 1234567 x' }).message).toContain('stash@{1}');
  });
  it('quotes tag names the same way everywhere', () => {
    expect(deleteTagPrompt('v1').title).toContain('“v1”');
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

describe('forget saved credentials copy', () => {
  it('lists what is removed and keeps AI and SSH keys out of it', () => {
    const p = forgetCredentialsPrompt(2, 1);
    expect(p.message).toContain('the saved logins of 2 hosts in the Git credential helper and 1 connected account token in the OS keychain');
    expect(p.message).toContain('AI provider keys and SSH keys are kept');
    expect(p.message).toContain('Git Credential Manager forget those logins too');
    expect(p.message).toContain('self-hosted servers added for them are removed');
    expect(p.message).toContain('Only logins saved with this version');
    expect(forgetCredentialsPrompt(0, 3).message).toContain('3 connected account tokens');
    expect(forgetCredentialsPrompt(0, 3).message).not.toContain('credential helper and');
  });
  it('reports the result, with failures', () => {
    expect(forgetCredentialsResult({ hosts: ['github.com', 'git.corp'], accounts: 1, errors: [] })).toEqual({ title: 'Saved credentials forgotten', detail: 'github.com, git.corp' });
    expect(forgetCredentialsResult({ hosts: [], accounts: 0, errors: [] })).toEqual({ title: 'No saved credentials', detail: undefined });
    const failed = forgetCredentialsResult({ hosts: ['a'], accounts: 0, errors: ['git credential reject failed for https://a'] });
    expect(failed.title).toBe('Some credentials could not be forgotten');
    expect(failed.detail).toContain('Removed the saved logins of 1 host');
    expect(failed.detail).toContain('git credential reject failed');
  });
});

describe('abortCopy', () => {
  it('says the same thing for every operation and names the branch', () => {
    const merge = abortCopy('merge', 'main');
    expect(merge.title).toBe('Abort the merge?');
    expect(merge.message).toBe('Your conflict resolutions are discarded and “main” goes back to how it was before the merge.');
    expect(merge.confirmLabel).toBe('Abort merge');
    expect(merge.dangerConfirm).toBe(true);
    expect(abortCopy('rebase', 'main').confirmLabel).toBe('Abort rebase');
  });

  it('reads naturally for patch application', () => {
    const am = abortCopy('patch application', 'main');
    expect(am.title).toBe('Abort applying the patches?');
    expect(am.confirmLabel).toBe('Abort patch application');
  });

  it('does not name a detached HEAD as a branch', () => {
    expect(abortCopy('rebase', 'HEAD').message).toContain('and the branch goes back');
    expect(abortCopy('revert', null).message).toContain('and the branch goes back');
  });
});
