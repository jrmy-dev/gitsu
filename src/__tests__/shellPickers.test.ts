import { describe, it, expect } from 'vitest';
import { displayPath } from '../actions/pickers';

describe('displayPath', () => {
  it('uses backslashes for Windows drive and UNC paths', () => {
    expect(displayPath('C:/gitsu-shots/ui-kit')).toBe('C:\\gitsu-shots\\ui-kit');
    expect(displayPath('C:\\gitsu-shots\\gone')).toBe('C:\\gitsu-shots\\gone');
    expect(displayPath('\\\\server\\share/repo')).toBe('\\\\server\\share\\repo');
  });

  it('leaves POSIX paths alone', () => {
    expect(displayPath('/home/me/repo')).toBe('/home/me/repo');
  });
});
