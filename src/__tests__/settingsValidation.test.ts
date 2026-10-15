import { describe, expect, it } from 'vitest';
import { fetchIntervalError, formatPlainNumber, friendlyAiError, parseLocaleNumber } from '../utils/settingsValidation';

describe('fetchIntervalError', () => {
  it('accepts 0 and values from 30 seconds', () => {
    expect(fetchIntervalError('0')).toBeNull();
    expect(fetchIntervalError('30')).toBeNull();
    expect(fetchIntervalError(' 300 ')).toBeNull();
  });
  it('rejects non-integers, too small and too large values', () => {
    expect(fetchIntervalError('abc')).toMatch(/whole number/);
    expect(fetchIntervalError('')).toMatch(/whole number/);
    expect(fetchIntervalError('12.5')).toMatch(/whole number/);
    expect(fetchIntervalError('10')).toMatch(/Minimum/);
    expect(fetchIntervalError('90000')).toMatch(/Maximum/);
  });
});

describe('parseLocaleNumber', () => {
  it('accepts a decimal point or comma', () => {
    expect(parseLocaleNumber('12.5')).toBe(12.5);
    expect(parseLocaleNumber('12,5')).toBe(12.5);
    expect(parseLocaleNumber(' 1,35 ')).toBe(1.35);
    expect(parseLocaleNumber('14')).toBe(14);
  });
  it('rejects text', () => {
    expect(parseLocaleNumber('')).toBeNull();
    expect(parseLocaleNumber('1,2,3')).toBeNull();
    expect(parseLocaleNumber('abc')).toBeNull();
  });
});

describe('formatPlainNumber', () => {
  it('always uses a decimal point', () => {
    expect(formatPlainNumber(12.5)).toBe('12.5');
    expect(formatPlainNumber(1.35)).toBe('1.35');
  });
});

describe('friendlyAiError', () => {
  it('explains HTTP codes and keeps the code', () => {
    expect(friendlyAiError('Request failed: 401 Unauthorized')).toMatch(/API key was rejected \(HTTP 401\)/);
    expect(friendlyAiError('status 429')).toMatch(/Rate limit/);
    expect(friendlyAiError('HTTP 503')).toMatch(/\(HTTP 503\)/);
  });
  it('leaves unknown errors untouched', () => {
    expect(friendlyAiError('something odd')).toBe('something odd');
  });
});
