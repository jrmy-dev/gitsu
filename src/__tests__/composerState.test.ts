import { describe, it, expect } from 'vitest';
import { commitButtonLabel, commitDisabledReason } from '../utils/composerState';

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
