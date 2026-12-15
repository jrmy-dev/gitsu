import { describe, it, expect } from 'vitest';
import { aiButtonLabel, aiDisabledReason, commitButtonLabel, commitDisabledReason, isConcluding, usesPreparedMessage } from '../utils/composerState';

const base = { hasRepo: true, busy: false, amend: false, subject: 'fix: x', stagedCount: 1, changesCount: 0 };

describe('commitDisabledReason', () => {
  it('is null when a message and staged files exist', () => {
    expect(commitDisabledReason(base)).toBeNull();
  });
  it('reports a clean tree before the missing message', () => {
    expect(commitDisabledReason({ ...base, subject: '', stagedCount: 0 })).toBe('Nothing to commit');
  });
  it('asks for a message when there is something to commit', () => {
    expect(commitDisabledReason({ ...base, subject: ' ' })).toBe('Enter a commit message');
    expect(commitDisabledReason({ ...base, subject: '', amend: true })).toBe('Enter the amended commit message');
  });
  it('allows an amend on a clean tree', () => {
    expect(commitDisabledReason({ ...base, amend: true, stagedCount: 0 })).toBeNull();
  });
  it('handles no repository and busy', () => {
    expect(commitDisabledReason({ ...base, hasRepo: false })).toBe('No repository open');
    expect(commitDisabledReason({ ...base, busy: true })).toBe('Working…');
    expect(commitDisabledReason({ ...base, unreadable: true })).toBe('This repository cannot be read');
  });
});

describe('commitButtonLabel', () => {
  const l = { amend: false, push: false, stagedCount: 2, changesCount: 0 };
  it('names the staged file count', () => {
    expect(commitButtonLabel(l)).toBe('Commit 2 files');
    expect(commitButtonLabel({ ...l, stagedCount: 1 })).toBe('Commit 1 file');
  });
  it('appends the push suffix only', () => {
    expect(commitButtonLabel({ ...l, push: true })).toBe('Commit 2 files & push');
  });
  it('offers stage all when nothing is staged', () => {
    expect(commitButtonLabel({ ...l, stagedCount: 0, changesCount: 3 })).toBe('Stage all & commit (3)');
  });
  it('labels amend and the bare commit', () => {
    expect(commitButtonLabel({ ...l, amend: true })).toBe('Amend last commit');
    expect(commitButtonLabel({ ...l, stagedCount: 0 })).toBe('Commit');
  });
});

describe('aiButtonLabel', () => {
  it('only offers Regenerate for a message that came from the AI', () => {
    expect(aiButtonLabel({ streaming: false, fromAi: false, subject: 'x' })).toBe('Suggest with AI');
    expect(aiButtonLabel({ streaming: false, fromAi: true, subject: 'x' })).toBe('↻ Regenerate');
    expect(aiButtonLabel({ streaming: true, fromAi: true, subject: 'x' })).toBe('Generating…');
  });
});

describe('aiDisabledReason', () => {
  it('explains the clean tree and nothing else', () => {
    expect(aiDisabledReason({ amend: false, stagedCount: 0, changesCount: 0 })).toBe('Nothing to summarise');
    expect(aiDisabledReason({ amend: true, stagedCount: 0, changesCount: 0 })).toBeNull();
    expect(aiDisabledReason({ amend: false, stagedCount: 0, changesCount: 2 })).toBeNull();
  });
});

describe('commitDisabledReason while concluding a merge', () => {
  const merging = { ...base, subject: '', concluding: true };
  it('accepts an empty message and a clean tree', () => {
    expect(commitDisabledReason(merging)).toBeNull();
    expect(commitDisabledReason({ ...merging, stagedCount: 0, changesCount: 0 })).toBeNull();
  });
  it('still reports the other blockers', () => {
    expect(commitDisabledReason({ ...merging, busy: true })).toBe('Working…');
    expect(commitDisabledReason({ ...merging, hasRepo: false })).toBe('No repository open');
  });
});

describe('regenerate label', () => {
  it('falls back to Suggest once the subject is emptied', () => {
    expect(aiButtonLabel({ streaming: false, fromAi: true, subject: '' })).toBe('Suggest with AI');
  });
});

describe('isConcluding', () => {
  const m = { operation: 'merging', amend: false, conflictedCount: 0, stagedCount: 0, changesCount: 0 };
  it('is never true without a merge, cherry-pick or revert', () => {
    expect(isConcluding({ ...m, operation: null, stagedCount: 2 })).toBe(false);
    expect(isConcluding({ ...m, operation: 'rebasing', stagedCount: 2 })).toBe(false);
    expect(isConcluding({ ...m, operation: 'bisecting', stagedCount: 2 })).toBe(false);
  });
  it('allows an empty merge but not an empty cherry-pick or revert', () => {
    expect(isConcluding(m)).toBe(true);
    expect(isConcluding({ ...m, operation: 'cherry-picking' })).toBe(false);
    expect(isConcluding({ ...m, operation: 'reverting' })).toBe(false);
    expect(isConcluding({ ...m, operation: 'cherry-picking', stagedCount: 1 })).toBe(true);
    expect(isConcluding({ ...m, operation: 'reverting', changesCount: 1 })).toBe(true);
  });
  it('waits for conflicts and ignores an amend', () => {
    expect(isConcluding({ ...m, conflictedCount: 1 })).toBe(false);
    expect(isConcluding({ ...m, amend: true })).toBe(false);
  });
});

describe('usesPreparedMessage', () => {
  it('needs concluding and an empty message', () => {
    expect(usesPreparedMessage(true, ' ', '')).toBe(true);
    expect(usesPreparedMessage(true, 'x', '')).toBe(false);
    expect(usesPreparedMessage(true, '', 'body')).toBe(false);
    expect(usesPreparedMessage(false, '', '')).toBe(false);
  });
});
