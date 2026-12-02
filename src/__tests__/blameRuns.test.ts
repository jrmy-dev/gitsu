import { describe, expect, it } from 'vitest';
import { startsBlameRun } from '../utils/blame';
import type { BlameLineDTO } from '../types';

const line = (sha: string): BlameLineDTO => ({ line_number: 1, sha, author: 'A', date: 0, message: 'm' });

describe('startsBlameRun', () => {
  it('annotates the first line and every change of commit', () => {
    expect(startsBlameRun(undefined, line('a'))).toBe(true);
    expect(startsBlameRun(line('a'), line('b'))).toBe(true);
  });
  it('skips consecutive lines of the same commit and unblamed lines', () => {
    expect(startsBlameRun(line('a'), line('a'))).toBe(false);
    expect(startsBlameRun(line('a'), undefined)).toBe(false);
  });
});
