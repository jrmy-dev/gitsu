import { describe, expect, it } from 'vitest';
import { binaryNotice, formatCount, largeDiffNotice } from '../utils/diffNotice';

describe('diff notices', () => {
  it('groups thousands', () => {
    expect(formatCount(30002)).toBe('30,002');
    expect(formatCount(12)).toBe('12');
  });

  it('words the binary detail without repeating the "Binary file" title', () => {
    expect(binaryNotice()).toBe('No text to show');
  });

  it('formats the large diff notice', () => {
    expect(largeDiffNotice(30002)).toBe('Large diff (30,002 lines) hidden for performance.');
  });
});
