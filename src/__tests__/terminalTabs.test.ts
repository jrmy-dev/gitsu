import { describe, expect, it } from 'vitest';
import { closeAllMessage, closeAllPlan, cycleId, moveId, nthId, reorderIds } from '../utils/terminalTabs';

const ids = ['a', 'b', 'c', 'd'];

describe('terminal tab ordering', () => {
  it('reorders before and after a target', () => {
    expect(reorderIds(ids, 'a', 'c', false)).toEqual(['b', 'a', 'c', 'd']);
    expect(reorderIds(ids, 'a', 'c', true)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderIds(ids, 'd', 'a', false)).toEqual(['d', 'a', 'b', 'c']);
    expect(reorderIds(ids, 'b', 'b', true)).toEqual(ids);
    expect(reorderIds(ids, 'x', 'b', true)).toEqual(ids);
  });

  it('moves one place and stops at the ends', () => {
    expect(moveId(ids, 'b', -1)).toEqual(['b', 'a', 'c', 'd']);
    expect(moveId(ids, 'b', 1)).toEqual(['a', 'c', 'b', 'd']);
    expect(moveId(ids, 'a', -1)).toEqual(ids);
    expect(moveId(ids, 'd', 1)).toEqual(ids);
  });

  it('cycles with wrap-around', () => {
    expect(cycleId(ids, 'd', 1)).toBe('a');
    expect(cycleId(ids, 'a', -1)).toBe('d');
    expect(cycleId(ids, 'b', 1)).toBe('c');
    expect(cycleId(['a'], 'a', 1)).toBeNull();
    expect(cycleId(ids, null, 1)).toBe('a');
  });

  it('picks the nth tab, 9 being the last', () => {
    expect(nthId(ids, 2)).toBe('b');
    expect(nthId(ids, 5)).toBeNull();
    expect(nthId(ids, 9)).toBe('d');
    expect(nthId([], 1)).toBeNull();
  });

  it('asks to confirm as soon as one session runs, and lists exactly what closes', () => {
    const a = { id: 'a', exitCode: null }, b = { id: 'b', exitCode: 0 }, c = { id: 'c', exitCode: null };
    const plan = closeAllPlan([a, b, c]);
    expect(plan.confirm).toBe(true);
    expect(plan.running).toEqual([a, c]);
    expect(plan.sessions).toEqual([a, b, c]);
    expect(closeAllPlan([a]).confirm).toBe(true);
    expect(closeAllPlan([b]).confirm).toBe(false);
    expect(closeAllPlan([]).sessions).toEqual([]);
  });

  it('names running sessions and agents in the confirmation', () => {
    const msg = closeAllMessage([{ title: 'Terminal 1', agent: null }, { title: 'fix-bug', agent: 'claude' }]);
    expect(msg).toContain('2 terminal sessions are still running: Terminal 1, fix-bug (claude agent)');
    expect(closeAllMessage([{ title: 'T', agent: null }])).toContain('1 terminal session is still running');
    const many = closeAllMessage(Array.from({ length: 10 }, (_, i) => ({ title: `T${i}`, agent: null })));
    expect(many).toContain(', and 2 more');
  });
});
