import { describe, it, expect, vi, afterEach } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve([])) }));

import { CherryPickPanel } from '../components/modals/CherryPickPanel';
import { closeModal, openModal } from '../stores/appStore';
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

describe('interactive cherry-pick keyboard', () => {
  afterEach(() => { closeModal(); document.body.innerHTML = ''; });

  it('moves the focus between row checkboxes, toggles natively and announces a reorder', async () => {
    const commits = ['aaaaaaa1', 'bbbbbbb2', 'ccccccc3'].map(sha => ({ sha, message_short: sha, author: 'A' }));
    await openModal('cherry-pick', { commits });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => createComponent(CherryPickPanel, {}), host);
    const boxes = () => [...document.querySelectorAll<HTMLInputElement>('.cp-row input[type="checkbox"]')];
    const key = (k: string, altKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey, bubbles: true }));

    boxes()[0].focus();
    key('ArrowDown');
    expect(document.activeElement).toBe(boxes()[1]);

    boxes()[1].click();
    expect(boxes()[1].checked).toBe(false);
    expect(document.activeElement).toBe(boxes()[1]);

    key('ArrowUp', true);
    expect([...document.querySelectorAll('.cp-sha')].map(e => e.textContent)).toEqual(['bbbbbbb', 'aaaaaaa', 'ccccccc']);
    expect(document.activeElement).toBe(boxes()[0]);
    expect(document.querySelector('.cp-notice')?.textContent).toBe('Moved bbbbbbb to position 1 of 3');
    dispose();
  });
});
