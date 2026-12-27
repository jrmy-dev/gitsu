import { describe, it, expect } from 'vitest';
import { aiButtonLabel, aiDisabledReason, aiErrorSummary, amendBlockedReason, commitButtonLabel, commitDisabledReason, concludingDraft, concludingName, isConcluding, preparedMessageDraft, usesPreparedMessage } from '../utils/composerState';
import { buildCommitMessage } from '../utils/commitMessage';
import type { CommitDraft } from '../stores/repoStore';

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
  it('asks to resolve conflicts instead of reporting a clean tree', () => {
    expect(commitDisabledReason({ ...base, stagedCount: 0, conflictedCount: 1 })).toBe('Resolve the conflicted file first');
    expect(commitDisabledReason({ ...base, stagedCount: 0, conflictedCount: 3 })).toBe('Resolve the 3 conflicted files first');
  });
  it('sends a rebase waiting to continue to the banner, after the conflicts', () => {
    expect(commitDisabledReason({ ...base, rebasing: true })).toBe('Continue the rebase from the banner');
    expect(commitDisabledReason({ ...base, rebasing: true, conflictedCount: 1 })).toBe('Resolve the conflicted file first');
    expect(commitDisabledReason({ ...base, rebasing: false })).toBeNull();
  });
  it('does not call an unread or unreadable status a clean tree', () => {
    // The staging panel says it is reading the tree: the composer does not repeat it (Composer keeps Commit disabled).
    expect(commitDisabledReason({ ...base, stagedCount: 0, status: 'loading' })).toBeNull();
    expect(commitDisabledReason({ ...base, stagedCount: 0, status: 'error' })).toBe('Working tree status unavailable');
    expect(commitDisabledReason({ ...base, stagedCount: 0, status: 'ready' })).toBe('Nothing to commit');
    expect(commitDisabledReason({ ...base, status: 'error' })).toBeNull();
  });
});

describe('amendBlockedReason', () => {
  it('blocks during a merge, cherry-pick or revert', () => {
    expect(amendBlockedReason('merging', false)).toBe('Cannot amend while a merge is in progress');
    expect(amendBlockedReason('cherry-picking', false)).toBe('Cannot amend while a cherry-pick is in progress');
    expect(amendBlockedReason('reverting', false)).toBe('Cannot amend while a revert is in progress');
  });
  it('blocks a rebase waiting to continue but not an edit stop or no operation', () => {
    expect(amendBlockedReason('rebasing', true)).toBe('Continue the rebase from the banner');
    expect(amendBlockedReason('rebasing', false)).toBeNull();
    expect(amendBlockedReason(null, false)).toBeNull();
  });
  it('blocks during a bisect', () => {
    expect(amendBlockedReason('bisecting', false)).toBe('Cannot amend while a bisect is in progress');
  });
  it('blocks on an unborn branch, but not while the history is unknown', () => {
    expect(amendBlockedReason(null, false, false)).toBe('No commit to amend yet');
    expect(amendBlockedReason(null, false, null)).toBeNull();
    expect(amendBlockedReason(null, false, true)).toBeNull();
    expect(amendBlockedReason('merging', false, false)).toBe('Cannot amend while a merge is in progress');
  });
});

describe('commitDisabledReason during a bisect', () => {
  it('refuses any commit, after the conflicts', () => {
    expect(commitDisabledReason({ ...base, operation: 'bisecting' })).toBe('Finish or abort the bisect first');
    expect(commitDisabledReason({ ...base, operation: 'bisecting', conflictedCount: 1 })).toBe('Resolve the conflicted file first');
    expect(commitDisabledReason({ ...base, operation: 'merging' })).toBeNull();
  });
});

describe('commitButtonLabel', () => {
  const l = { amend: false, push: false, stagedCount: 2, changesCount: 0 };
  it('names the staged file count', () => {
    expect(commitButtonLabel(l)).toBe('Commit 2 files');
    expect(commitButtonLabel({ ...l, stagedCount: 1 })).toBe('Commit 1 file');
  });
  it('appends the push suffix only', () => {
    expect(commitButtonLabel({ ...l, push: true })).toBe('Commit 2 files and push');
  });
  it('offers stage all when nothing is staged', () => {
    expect(commitButtonLabel({ ...l, stagedCount: 0, changesCount: 3 })).toBe('Stage and commit 3 files');
  });
  it('labels amend and the bare commit', () => {
    expect(commitButtonLabel({ ...l, amend: true })).toBe('Amend last commit');
    expect(commitButtonLabel({ ...l, stagedCount: 0 })).toBe('Commit');
  });
  it('names the concluded operation instead of the file count', () => {
    expect(commitButtonLabel({ ...l, concluding: 'merge' })).toBe('Commit merge');
    expect(commitButtonLabel({ ...l, concluding: 'cherry-pick', push: true })).toBe('Commit cherry-pick and push');
    expect(commitButtonLabel({ ...l, concluding: 'revert', stagedCount: 0, changesCount: 2 })).toBe('Commit revert');
    expect(commitButtonLabel({ ...l, concluding: null })).toBe('Commit 2 files');
  });
  it('maps the stopped operation to the name of its commit', () => {
    expect(concludingName('merging')).toBe('merge');
    expect(concludingName('cherry-picking')).toBe('cherry-pick');
    expect(concludingName('reverting')).toBe('revert');
    expect(concludingName('bisecting')).toBeNull();
    expect(concludingName(null)).toBeNull();
  });
});

describe('aiButtonLabel', () => {
  it('only offers Regenerate for a message that came from the AI', () => {
    expect(aiButtonLabel({ streaming: false, fromAi: false, subject: 'x' })).toBe('Suggest with AI');
    expect(aiButtonLabel({ streaming: false, fromAi: true, subject: 'x' })).toBe('Regenerate');
    expect(aiButtonLabel({ streaming: true, fromAi: true, subject: 'x' })).toBe('Generating…');
  });
});

describe('aiDisabledReason', () => {
  it('explains the clean tree and nothing else', () => {
    expect(aiDisabledReason({ amend: false, stagedCount: 0, changesCount: 0 })).toBe('Nothing to summarize');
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

describe('aiErrorSummary', () => {
  it('maps the provider HTTP failures and keeps other errors as they are', () => {
    expect(aiErrorSummary('OpenRouter rejected the API key (401) — check it in Settings · AI', 'OpenRouter')).toBe('OpenRouter rejected the API key.');
    expect(aiErrorSummary('OpenRouter: rate limited (429) — free models have low limits', 'OpenRouter')).toBe('OpenRouter is rate limiting requests. Try again in a minute.');
    expect(aiErrorSummary('OpenAI API error 503: overloaded', 'OpenAI')).toBe('OpenAI is unavailable right now.');
    expect(aiErrorSummary('The model returned 429: rate limited', 'OpenRouter')).toBe('OpenRouter is rate limiting requests. Try again in a minute.');
    expect(aiErrorSummary('Nothing to summarize: 500 lines', 'OpenAI')).toBe('Nothing to summarize: 500 lines');
  });
});

describe('concluding commit message', () => {
  const draft: CommitDraft = { template: 'gitmoji', type: 'feat', scope: 'api', emoji: '✨', subject: "Merge branch 'topic'", body: '', push: false };
  it('ignores the gitmoji and the conventional prefix', () => {
    expect(buildCommitMessage(concludingDraft(draft, true))).toBe("Merge branch 'topic'");
    expect(buildCommitMessage(concludingDraft({ ...draft, template: 'conventional' }, true))).toBe("Merge branch 'topic'");
  });
  it('keeps the template outside a concluding commit', () => {
    expect(buildCommitMessage(concludingDraft(draft, false))).toBe("✨ Merge branch 'topic'");
  });
});

describe('preparedMessageDraft', () => {
  it('splits Git\'s prepared message into subject and description', () => {
    expect(preparedMessageDraft("Merge branch 'topic'\n\nConflicts resolved by hand.\n")).toEqual({ subject: "Merge branch 'topic'", body: 'Conflicts resolved by hand.' });
    expect(preparedMessageDraft("Revert \"x\"\r\n\r\nThis reverts commit abc.\r\n")).toEqual({ subject: 'Revert "x"', body: 'This reverts commit abc.' });
  });
  it('has no description for a one-line message', () => {
    expect(preparedMessageDraft("Merge branch 'topic'\n")).toEqual({ subject: "Merge branch 'topic'", body: '' });
  });
});
