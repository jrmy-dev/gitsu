import { describe, expect, it } from 'vitest';
import {
  conePatternProblem, describeRunStep, finishPlan, flowBase, flowNameProblem, gitflowConfigProblem, looksLikeSha,
  parsePatterns, samePath, shouldResumeFlow, suggestWorktreePath, worktreeBranch, worktreeLeaf, type GitFlowConfig,
} from '../utils/repoTools';
import {
  commitPointerBlocker, discardChangesBlocker, discardSubmoduleConfirm, pointersMessage, removeSubmoduleConfirm, submodulePathFromUrl,
  updateOverPointerConfirm,
} from '../repoTools/submodules';
import { removalReport, shouldDeleteRemote } from '../repoTools/worktrees';
import { parseTimeoutSecs } from '../repoTools/bisectRun';

const CFG: GitFlowConfig = {
  main_branch: 'main', develop_branch: 'develop', feature_prefix: 'feature/', release_prefix: 'release/',
  hotfix_prefix: 'hotfix/', support_prefix: 'support/', version_tag_prefix: 'v',
};

describe('worktree helpers', () => {
  it('reads the branch of a worktree', () => {
    expect(worktreeBranch({ branch: 'refs/heads/feat/x', is_detached: false })).toBe('feat/x');
    expect(worktreeBranch({ branch: 'detached', is_detached: true })).toBeNull();
  });

  it('suggests a sibling folder named after the ref', () => {
    expect(suggestWorktreePath('C:/code/app', 'feat/login')).toBe('C:/code/app-feat-login');
    expect(suggestWorktreePath('C:\\code\\app\\', 'origin/fix x')).toBe('C:\\code\\app-origin-fix-x');
    expect(worktreeLeaf('refs/heads/a/b')).toBe('a-b');
    expect(worktreeLeaf('///')).toBe('worktree');
  });

  it('compares paths across separators and case', () => {
    expect(samePath('C:/Code/App/', 'c:\\code\\app')).toBe(true);
    expect(samePath('C:/code/app', 'C:/code/app2')).toBe(false);
  });

  it('tells commits from branch names', () => {
    expect(looksLikeSha('0123abc')).toBe(true);
    expect(looksLikeSha('feature/abc')).toBe(false);
  });
});

describe('sparse checkout patterns', () => {
  it('drops blank lines and comments', () => {
    expect(parsePatterns(' src \n\n# note\r\ndocs/\n')).toEqual(['src', 'docs/']);
  });

  it('refuses wildcards in cone mode', () => {
    expect(conePatternProblem('src/app')).toBeNull();
    expect(conePatternProblem('*.md')).toMatch(/cone mode/);
    expect(conePatternProblem('!docs')).toMatch(/cone mode/);
    expect(conePatternProblem('../x')).toMatch(/\.\./);
  });
});

describe('GitFlow', () => {
  it('picks the base of each branch type', () => {
    expect(flowBase(CFG, 'feature')).toBe('develop');
    expect(flowBase(CFG, 'release')).toBe('develop');
    expect(flowBase(CFG, 'hotfix')).toBe('main');
    expect(flowBase(CFG, 'support')).toBe('main');
  });

  it('validates names with their prefix', () => {
    expect(flowNameProblem(CFG, 'feature', 'login')).toBeNull();
    expect(flowNameProblem(CFG, 'feature', '')).toMatch(/Enter a feature name/);
    expect(flowNameProblem(CFG, 'release', '1..2')).toMatch(/\.\./);
  });

  it('validates the init form', () => {
    expect(gitflowConfigProblem(CFG)).toBeNull();
    expect(gitflowConfigProblem({ ...CFG, develop_branch: 'main' })).toMatch(/different/);
    expect(gitflowConfigProblem({ ...CFG, hotfix_prefix: '' })).toMatch(/Hotfix prefix/);
    expect(gitflowConfigProblem({ ...CFG, main_branch: 'a b' })).toMatch(/Main branch/);
  });

  it('describes the finish steps', () => {
    expect(finishPlan(CFG, 'feature', 'login', { delete_branch: true, rebase: true })).toEqual([
      'Rebase feature/login on develop',
      'Merge feature/login into develop (no fast-forward)',
      'Delete feature/login',
      'Check out develop',
    ]);
    expect(finishPlan(CFG, 'release', '1.2.0', { delete_branch: false, rebase: false })).toEqual([
      'Merge release/1.2.0 into main (no fast-forward)',
      'Tag main as v1.2.0',
      'Merge release/1.2.0 into develop (no fast-forward)',
      'Check out develop',
    ]);
  });
});

describe('submodules and bisect run', () => {
  it('derives a submodule path from its URL', () => {
    expect(submodulePathFromUrl('https://github.com/org/my-lib.git')).toBe('my-lib');
    expect(submodulePathFromUrl('git@host:org/tool')).toBe('tool');
    expect(submodulePathFromUrl('C:\\repos\\lib\\')).toBe('lib');
  });

  it('describes a tested commit', () => {
    expect(describeRunStep({ tested_sha: 'abcdef1234', verdict: 'bad', exit_code: 1, output: '' })).toBe('abcdef1 bad (exit 1)');
    expect(describeRunStep({ tested_sha: 'abcdef1234', verdict: 'skip', exit_code: null, output: '' })).toBe('abcdef1 skip (no exit code)');
  });
});

describe('submodule removal confirmation', () => {
  const sub = {
    path: 'libs/lib', url: 'https://h/lib.git', branch: 'main', sha: 'a', is_initialized: true, has_changes: true,
    recorded_sha: 'a', pointer_changed: false, pointer_staged: false, dirty: true,
  };
  it('lists the work that would be lost and asks to remove anyway', () => {
    const c = removeSubmoduleConfirm(sub, ['1 uncommitted change', '2 stashes']);
    expect(c.confirmLabel).toBe('Remove anyway');
    expect(c.detail).toBe('1 uncommitted change\n2 stashes');
  });
  it('asks a plain confirmation when nothing would be lost', () => {
    const c = removeSubmoduleConfirm(sub, []);
    expect(c.confirmLabel).toBe('Remove submodule');
    // Nothing is lost: not a red confirm, and the message says why.
    expect(c).not.toHaveProperty('dangerConfirm');
    expect(c.message).toBe('Its folder and its repository under .git/modules are deleted, and the removal is staged with .gitmodules: commit it to finish. Nothing is lost: everything in it is on its remote.');
  });
  it('keeps the confirm red when work would be lost', () => {
    expect(removeSubmoduleConfirm(sub, ['1 uncommitted change']).dangerConfirm).toBe(true);
  });
});

describe('submodule pointer actions', () => {
  const state = { is_initialized: true, pointer_changed: false, pointer_staged: false, dirty: false };

  it('explains why a pointer change cannot be committed', () => {
    expect(commitPointerBlocker({ ...state, pointer_changed: true })).toBeNull();
    expect(commitPointerBlocker({ ...state, is_initialized: false })).toMatch(/Not initialized/);
    expect(commitPointerBlocker({ ...state, pointer_staged: true })).toMatch(/already staged/);
    expect(commitPointerBlocker(state)).toMatch(/already the recorded one/);
  });

  it('explains why submodule changes cannot be discarded', () => {
    expect(discardChangesBlocker({ ...state, dirty: true })).toBeNull();
    expect(discardChangesBlocker({ ...state, pointer_changed: true })).toBeNull();
    expect(discardChangesBlocker(state)).toMatch(/No local changes/);
    expect(discardChangesBlocker({ ...state, is_initialized: false, dirty: true })).toMatch(/Not initialized/);
  });

  it('lists what discarding loses in the body, never on the value plate', () => {
    const loss = { path: 'libs/lib', recorded_sha: 'abcdef0123', current_sha: 'abcdef0123', details: ['2 uncommitted changes'] };
    const c = discardSubmoduleConfirm('libs/lib', loss);
    // The counts are the sentence that says what is deleted: no generic line followed by an "It loses" repeat.
    expect(c.message).toBe('libs/lib is reset to the commit this repository records (abcdef0). It deletes 2 uncommitted changes. This cannot be undone.');
    expect(discardSubmoduleConfirm('libs/lib', undefined).message).toContain('Its uncommitted changes and untracked files are deleted.');
    // No pointer move: no value to show.
    expect(c.detail).toBeUndefined();
    expect(c.dangerConfirm).toBe(true);
    expect(discardSubmoduleConfirm('libs/lib', undefined).detail).toBeUndefined();
    expect(c).not.toHaveProperty('mono');
  });

  it('shows a moved pointer as one value line and names the recorded commit once', () => {
    const loss = {
      path: 'libs/lib', recorded_sha: 'c0ef5b3aa', current_sha: 'fedcba987',
      details: ['The checked-out commit fedcba9 goes back to the recorded commit c0ef5b3', '2 uncommitted changes', '1 commit at HEAD that no branch or remote has'],
    };
    const c = discardSubmoduleConfirm('libs/lib', loss);
    expect(c.detail).toBe('libs/lib  fedcba9 → c0ef5b3');
    expect(c.message).not.toContain('c0ef5b3');
    expect(c.message.split('\n')).toEqual([
      'libs/lib is reset to the commit this repository records. It deletes 2 uncommitted changes and 1 commit at HEAD that no branch or remote has. This cannot be undone.',
    ]);
  });

  it('warns before an update moves submodules back', () => {
    const loss = (path: string, extra: string[] = []) => ({ path, recorded_sha: 'aaaaaaa0', current_sha: 'bbbbbbb1', details: ['The checked-out commit bbbbbbb goes back to the recorded commit aaaaaaa', ...extra] });
    const one = updateOverPointerConfirm([loss('libs/a')]);
    expect(one.message).toBe('libs/a is on a commit this repository does not record. Updating checks out the recorded commit instead. To keep the new commit, commit the pointer change first.');
    expect(one.detail).toBe('libs/a  bbbbbbb → aaaaaaa');
    expect(one.confirmLabel).toBe('Move back and update');
    // Nothing to lose besides the pointer: a warning, not a danger.
    expect(one).toMatchObject({ warn: true, dangerConfirm: false });
    const two = updateOverPointerConfirm([loss('libs/a', ['1 commit at HEAD that no branch or remote has']), loss('libs/b', ['Commits at HEAD could not be checked (boom)'])]);
    expect(two.message.split('\n')).toEqual([
      '2 submodules are on commits this repository does not record. Updating checks out the recorded commits instead. To keep the new commits, commit the pointer changes first.',
      'libs/a loses 1 commit at HEAD that no branch or remote has.',
      'libs/b: commits at HEAD could not be checked (boom). This cannot be undone.',
    ]);
    expect(two.detail?.split('\n')).toHaveLength(2);
    // A submodule loses commits: the confirm is a danger one.
    expect(two).toMatchObject({ warn: false, dangerConfirm: true });
  });

  it('suggests one message for one pointer and a list for several', () => {
    expect(pointersMessage([{ path: 'libs/a', sha: 'x', message: 'Update submodule libs/a to abc1234\n\n- abc1234 Fix' }])).toBe('Update submodule libs/a to abc1234\n\n- abc1234 Fix');
    expect(pointersMessage([{ path: 'libs/a', sha: 'x', message: 'm' }, { path: 'libs/b', sha: 'y', message: 'n' }])).toBe('Update submodules libs/a, libs/b');
  });
});

describe('paused GitFlow finish', () => {
  it('resumes only after its own merge or rebase completed', () => {
    expect(shouldResumeFlow({ pending: null })).toBe(false);
    expect(shouldResumeFlow({ pending: { kind: 'hotfix', name: '1.0.1', step: 'Merge', completed: false } })).toBe(false);
    expect(shouldResumeFlow({ pending: { kind: 'hotfix', name: '1.0.1', step: 'Merge', completed: true } })).toBe(true);
  });
});

describe('worktree removal report and bisect run limit', () => {
  it('keeps the removal a success when only the branch deletion failed', () => {
    expect(removalReport('/w', { branch_deleted: 'topic', branch_error: null })).toEqual({ title: 'Worktree removed', kind: 'success', detail: '/w\nBranch topic deleted' });
    const r = removalReport('/w', { branch_deleted: null, branch_error: "Branch 'x' was kept: not fully merged" });
    expect(r.kind).toBe('warn');
    expect(r.detail).toContain('not fully merged');
  });
  it('parses the optional time limit', () => {
    expect(parseTimeoutSecs('')).toBeNull();
    expect(parseTimeoutSecs(' 30 ')).toBe(30);
    expect(parseTimeoutSecs('0')).toBeUndefined();
    expect(parseTimeoutSecs('1.5')).toBeUndefined();
    expect(parseTimeoutSecs('abc')).toBeUndefined();
  });
});

describe('worktree removal and the remote branch', () => {
  it('keeps the remote branch when the local branch could not be deleted', () => {
    expect(shouldDeleteRemote({ remoteBranch: 'origin/x' }, { branch_deleted: 'x', branch_error: null })).toBe(true);
    expect(shouldDeleteRemote({ remoteBranch: 'origin/x' }, { branch_deleted: null, branch_error: 'not fully merged' })).toBe(false);
    expect(shouldDeleteRemote({ remoteBranch: null }, { branch_deleted: 'x', branch_error: null })).toBe(false);
  });
});
