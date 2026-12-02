import { describe, it, expect } from 'vitest';
import { hunkLabel, recomposeSubtitle } from '../utils/aiCompose';
import { defaultAgentBranch } from '../utils/agentBranch';

describe('recomposeSubtitle', () => {
  it('never leaks undefined when there is no base', () => {
    expect(recomposeSubtitle(3, null)).toBe('3 unpushed commits · review before rewriting');
    expect(recomposeSubtitle(1, undefined)).not.toContain('undefined');
  });
  it('shortens the base sha', () => {
    expect(recomposeSubtitle(2, 'abcdef1234567')).toBe('2 unpushed commits above abcdef1 · review before rewriting');
  });
});

describe('defaultAgentBranch', () => {
  it('is derived from the date', () => {
    expect(defaultAgentBranch(new Date(2026, 9, 5, 9, 7))).toBe('agent/20261005-0907');
  });
});

import { mergeChecksWarning } from '../utils/hosting';
describe('mergeChecksWarning', () => {
  it('warns on failed and pending checks only', () => {
    expect(mergeChecksWarning('Failure')).toMatch(/failed/);
    expect(mergeChecksWarning('Pending')).toMatch(/running/);
    expect(mergeChecksWarning('Success')).toBeNull();
    expect(mergeChecksWarning('Unknown')).toBeNull();
  });
});

import { friendlyError } from '../utils/hosting';
describe('friendlyError', () => {
  it('maps HTTP failures to guidance and keeps the raw text', () => {
    const f = friendlyError('Bad credentials (401)');
    expect(f.reauth).toBe(true);
    expect(f.detail).toBe('Bad credentials (401)');
    expect(friendlyError('OpenAI: rate limited (429)').title).toBe('Rate limit reached');
    expect(friendlyError('HTTP 503').title).toMatch(/problems/);
    expect(friendlyError('weird').title).toBe('Something went wrong');
  });
});

describe('hunkLabel', () => {
  it('turns a diff header into a readable range', () => {
    expect(hunkLabel('@@ -5,7 +5,7 @@ DEFAULTS')).toBe('DEFAULTS · lines 5–11');
    expect(hunkLabel('@@ -1 +1 @@')).toBe('line 1');
    expect(hunkLabel('src/app.ts')).toBe('src/app.ts');
  });
});
