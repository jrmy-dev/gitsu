import { describe, it, expect, vi } from 'vitest';

vi.mock('../components/Toast', () => ({ showToast: vi.fn() }));

import { plainGitError, toastError } from '../utils/errorHandler';
import { showToast } from '../components/Toast';

describe('plainGitError', () => {
  it('explains an unreachable host without the raw git text', () => {
    expect(plainGitError("fatal: unable to access 'https://github.com/acme/app.git/': Could not resolve host: github.com"))
      .toBe('Cannot reach github.com. Check your connection.');
  });

  it('explains a rejected push', () => {
    expect(plainGitError('! [rejected] main -> main (fetch first)')).toBe('The remote has new commits. Pull first, then push again.');
  });

  it('leaves readable messages alone', () => {
    expect(plainGitError('Branch name already exists')).toBeNull();
  });
});

describe('toastError', () => {
  it('shows the plain message and keeps the raw output as detail', () => {
    const raw = '! [rejected] main -> main (fetch first)';
    toastError(raw, 'Push failed');
    expect(showToast).toHaveBeenCalledWith('Push failed', 'error', 'The remote has new commits. Pull first, then push again.', raw);
  });
});

describe('plainGitError safety', () => {
  it('never shows credentials embedded in the URL', () => {
    const raw = "fatal: unable to access 'https://user:tok3n@github.com/a/b.git/': Could not resolve host: github.com";
    expect(plainGitError(raw)).toBe('Cannot reach github.com. Check your connection.');
    toastError(raw);
    const call = vi.mocked(showToast).mock.calls.at(-1)!;
    expect(JSON.stringify(call)).not.toContain('tok3n');
  });

  it('leaves hook output alone', () => {
    expect(plainGitError('pre-push hook failed:\nconnection refused by test server')).toBeNull();
    expect(plainGitError('husky - pre-commit hook exited\nAuthentication failed in script')).toBeNull();
  });

  it('only classifies transport lines', () => {
    expect(plainGitError('Tests failed\nsome log: connection refused')).toBeNull();
    expect(plainGitError('Pushing\nfatal: unable to access \'https://github.com/a/b\': Connection refused')).toContain('Cannot reach github.com');
  });
});
