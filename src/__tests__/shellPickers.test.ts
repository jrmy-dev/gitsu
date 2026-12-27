import { describe, it, expect } from 'vitest';
import { displayPath, fileItem } from '../actions/pickers';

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

describe('fileItem', () => {
  it('shows the name and its folder in the mono face of the staging list', () => {
    expect(fileItem('src/app/main.ts', 'tracked')).toMatchObject({ label: 'main.ts', detail: 'src/app', mono: true, detailMono: true });
    // The reason says the state: no "untracked" chip on top of it.
    expect(fileItem('README.md', 'untracked', { untracked: 'Untracked' })).toMatchObject({ label: 'README.md', detail: undefined, hint: undefined, disabledReason: 'Untracked' });
    expect(fileItem('README.md', 'untracked')).toMatchObject({ hint: 'untracked', disabledReason: undefined });
  });
});
