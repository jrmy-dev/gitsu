import { describe, it, expect } from 'vitest';
import { MAX_FILTERS, filtersFull, matchingFilter, parseSavedFilters, removeFilter, upsertFilter, type SavedPrFilter } from '../utils/savedPrFilters';

const f = (name: string, over: Partial<SavedPrFilter> = {}): SavedPrFilter => ({ name, state: 'open', scope: 'mine', query: '', ...over });

describe('saved PR filters', () => {
  it('drops malformed and duplicate entries', () => {
    const parsed = parseSavedFilters([
      f('Mine'), f('mine', { query: 'x' }), { name: '', state: 'open', scope: 'all', query: '' },
      { name: 'Bad state', state: 'nope', scope: 'all', query: '' }, null, 'x', f('Review', { scope: 'review' }),
    ]);
    expect(parsed.map(p => p.name)).toEqual(['Mine', 'Review']);
    expect(parseSavedFilters({})).toEqual([]);
  });

  it('upserts by name, ignoring case, and keeps the list sorted', () => {
    let list = upsertFilter([], f('Zeta'));
    list = upsertFilter(list, f('alpha'));
    list = upsertFilter(list, f('ALPHA', { state: 'merged' }));
    expect(list.map(x => [x.name, x.state])).toEqual([['ALPHA', 'merged'], ['Zeta', 'open']]);
  });

  it('refuses a new filter when the list is full but still replaces an existing one', () => {
    const full = Array.from({ length: MAX_FILTERS }, (_, i) => f(`filter ${String(i).padStart(2, '0')}`));
    expect(filtersFull(full, 'brand new')).toBe(true);
    expect(upsertFilter(full, f('brand new'))).toBe(full);
    expect(upsertFilter(full, f('FILTER 01', { state: 'merged' })).find(x => x.name === 'FILTER 01')?.state).toBe('merged');
  });

  it('removes by name', () => {
    expect(removeFilter([f('a'), f('b')], 'a').map(x => x.name)).toEqual(['b']);
  });

  it('finds the filter equal to the current settings', () => {
    const list = [f('Mine', { query: 'bug' })];
    expect(matchingFilter(list, { state: 'open', scope: 'mine', query: ' bug ' })?.name).toBe('Mine');
    expect(matchingFilter(list, { state: 'closed', scope: 'mine', query: 'bug' })).toBeNull();
  });
});
