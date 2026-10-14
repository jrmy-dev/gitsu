import { describe, expect, it } from 'vitest';
import { isOwnershipError, isWslPath } from '../stores/repoStore';

describe('WSL repositories', () => {
  it('recognizes WSL paths', () => {
    for (const p of ['\\\\wsl$\\Ubuntu\\home\\me', '\\\\wsl.localhost\\Debian\\srv', '//wsl$/Ubuntu/x', '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\x']) {
      expect(isWslPath(p)).toBe(true);
    }
    for (const p of ['C:\\Users\\me', '\\\\server\\share', '/home/me', '\\\\wslx\\a']) {
      expect(isWslPath(p)).toBe(false);
    }
  });

  it('detects libgit2 ownership refusals', () => {
    expect(isOwnershipError("Not a Git repository: \\\\wsl$\\Ubuntu\\r (repository path '//wsl$/Ubuntu/r/' is not owned by current user)")).toBe(true);
    expect(isOwnershipError('Not a Git repository: C:\\x (could not find repository)')).toBe(false);
  });
});
