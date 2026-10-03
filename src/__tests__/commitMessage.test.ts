import { describe, it, expect } from 'vitest';
import { buildCommitMessage, parseCommitMessage } from '../utils/commitMessage';
import type { CommitDraft } from '../stores/repoStore';

const TYPES = ['feat', 'fix', 'chore', 'docs'];
const BASE: CommitDraft = { template: 'conventional', type: 'feat', scope: '', emoji: '✨', subject: '', body: '', push: false };

/** What an amend without edits produces: parse into the draft, then rebuild. */
function roundTrip(message: string, template: CommitDraft['template']): string {
  return buildCommitMessage({ ...BASE, template, ...parseCommitMessage(message, template, TYPES) });
}

describe('commit message parse → build round trip', () => {
  it('keeps the breaking-change marker', () => {
    expect(roundTrip('feat!: drop node 16', 'conventional')).toBe('feat!: drop node 16');
    expect(roundTrip('fix(api)!: rename field', 'conventional')).toBe('fix(api)!: rename field');
    expect(parseCommitMessage('feat!: x', 'conventional', TYPES).breaking).toBe(true);
  });

  it('adds no type to a message that had none', () => {
    expect(roundTrip('Update README', 'conventional')).toBe('Update README');
    expect(parseCommitMessage('Update README', 'conventional', TYPES).type).toBe('');
  });

  it('keeps unknown prefixes as plain text', () => {
    expect(roundTrip('deps: bump vite', 'conventional')).toBe('deps: bump vite');
  });

  it('keeps scope and body', () => {
    const msg = 'fix(ui): align toolbar\n\nThe icons were 1px off.\n\n- second paragraph';
    expect(roundTrip(msg, 'conventional')).toBe(msg);
  });

  it('adds no emoji in gitmoji mode when there was none', () => {
    expect(roundTrip('Plain subject', 'gitmoji')).toBe('Plain subject');
    expect(roundTrip('🐛 fix crash', 'gitmoji')).toBe('🐛 fix crash');
  });

  it('is identity for freeform', () => {
    expect(roundTrip('feat: anything\n\nbody', 'freeform')).toBe('feat: anything\n\nbody');
  });

  it('normalizes CRLF and surrounding blank lines only', () => {
    expect(roundTrip('feat: x\r\n\r\nbody\r\n', 'conventional')).toBe('feat: x\n\nbody');
  });

  it('builds an explicit breaking draft', () => {
    expect(buildCommitMessage({ ...BASE, type: 'chore', breaking: true, subject: 'x' })).toBe('chore!: x');
    expect(buildCommitMessage({ ...BASE, type: '', scope: 'ignored', subject: 'x' })).toBe('x');
  });
});
