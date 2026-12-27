import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { errorMessage } from '../utils/errorHandler';

describe('errorMessage', () => {
  it('drops the trailing OS error code', () => {
    expect(errorMessage('Access is denied. (os error 5)')).toBe('Access is denied.');
    expect(errorMessage(new Error('The system cannot find the path specified. (os error 3) '))).toBe('The system cannot find the path specified.');
  });

  it('keeps a code that is not at the end, and other text unchanged', () => {
    expect(errorMessage('failed (os error 2): retry')).toBe('failed (os error 2): retry');
    expect(errorMessage({ message: 'Push rejected' })).toBe('Push rejected');
  });

  it('falls back when nothing is left', () => {
    expect(errorMessage('(os error 5)')).toBe('Operation failed');
    expect(errorMessage(null, 'Could not open')).toBe('Could not open');
  });
});
