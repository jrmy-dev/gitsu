import { describe, expect, it } from 'vitest';
import { binaryNotice, formatCount, largeDiffNotice } from '../utils/diffNotice';

describe('diff notices', () => {
  it('groups thousands', () => {
    expect(formatCount(30002)).toBe('30,002');
    expect(formatCount(12)).toBe('12');
  });

  it('names the type of a binary file', () => {
    expect(binaryNotice('assets/logo.PNG')).toBe('Binary file (PNG image): no text diff available.');
    expect(binaryNotice('data.bin')).toBe('Binary file: no text diff available.');
    expect(binaryNotice('Makefile')).toBe('Binary file: no text diff available.');
  });

  it('formats the large diff notice', () => {
    expect(largeDiffNotice(30002)).toBe('Large diff (30,002 lines) hidden for performance.');
  });
});
