import { describe, it, expect } from 'vitest';
import { addItems, branchItems, moveItem, pickedShas, togglePick, type PickItem } from '../components/cherryPickPlan';

const item = (sha: string, pick = true): PickItem => ({ sha, summary: sha, author: 'A', pick });

describe('interactive cherry-pick list', () => {
  const list = [item('a'), item('b'), item('c')];

  it('reorders, picks and drops', () => {
    expect(moveItem(list, 2, -1).map(i => i.sha)).toEqual(['a', 'c', 'b']);
    expect(moveItem(list, 0, -1).map(i => i.sha)).toEqual(['a', 'b', 'c']);
    expect(moveItem(list, 2, 1).map(i => i.sha)).toEqual(['a', 'b', 'c']);
    const dropped = togglePick(list, 1);
    expect(pickedShas(dropped)).toEqual(['a', 'c']);
    expect(pickedShas(togglePick(dropped, 1))).toEqual(['a', 'b', 'c']);
  });

  it('keeps the oldest commits of a long branch and reports the rest', () => {
    const commit = (sha: string, parents = ['p']) => ({ sha, message_short: sha, author: 'A', parents });
    const oldestFirst = [commit('c1'), commit('m', ['a', 'b']), commit('c2'), commit('c3')];
    expect(branchItems(oldestFirst, 3)).toEqual({ items: [item('c1'), item('c2')].map(i => ({ ...i, summary: i.sha })), truncated: true });
    expect(branchItems(oldestFirst.slice(0, 3), 3).truncated).toBe(false);
  });

  it('adds commits of a branch once, in order', () => {
    const next = addItems(list, [item('b'), item('d'), item('e'), item('d')]);
    expect(next.map(i => i.sha)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
