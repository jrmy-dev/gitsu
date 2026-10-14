import { describe, expect, it } from 'vitest';
import {
  conePatternProblem, describeRunStep, finishPlan, flowBase, flowNameProblem, gitflowConfigProblem, looksLikeSha,
  parsePatterns, samePath, shouldResumeFlow, suggestWorktreePath, worktreeBranch, worktreeLeaf, type GitFlowConfig,
} from '../utils/repoTools';
import { removeSubmoduleConfirm, submodulePathFromUrl } from '../repoTools/submodules';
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
  const sub = { path: 'libs/lib', url: 'https://h/lib.git', branch: 'main', sha: 'a', is_initialized: true, has_changes: true };
  it('lists the work that would be lost and asks to remove anyway', () => {
    const c = removeSubmoduleConfirm(sub, ['1 uncommitted change', '2 stashes']);
    expect(c.confirmLabel).toBe('Remove anyway');
    expect(c.detail).toBe('• 1 uncommitted change\n• 2 stashes');
  });
  it('asks a plain confirmation when nothing would be lost', () => {
    expect(removeSubmoduleConfirm(sub, []).confirmLabel).toBe('Remove');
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
