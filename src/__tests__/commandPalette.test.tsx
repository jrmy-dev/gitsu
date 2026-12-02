import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { fuzzyMatch, highlightSegments, rankFuzzy } from '../utils/fuzzy';
import {
  actionForKey, actionState, allConflicts, bindingProblem, bindingsOf, conflictsFor, getAction, registerActions,
  withBinding, withoutOverride, type AppAction,
} from '../actions/registry';
import { APP_ACTIONS } from '../actions/appActions';
import { findShortcut } from '../shortcuts';
import { formatShortcut, matchShortcut, normalizeSpec, specFromEvent } from '../keys';
import { orderActions, rankActions, CommandPalette } from '../components/CommandPalette';
import { activeModal, closeModal, openModal } from '../stores/appStore';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
}) as KeyboardEvent;

describe('fuzzyMatch', () => {
  it('requires the query characters in order', () => {
    expect(fuzzyMatch('psh', 'Push')).not.toBeNull();
    expect(fuzzyMatch('hsp', 'Push')).toBeNull();
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, indices: [] });
    expect(fuzzyMatch('toolong', 'tool')).toBeNull();
  });

  it('is case-insensitive and ignores spaces in the query', () => {
    expect(fuzzyMatch('NEW BR', 'New branch…')?.indices).toEqual([0, 1, 2, 4, 5]);
  });

  it('prefers word starts and consecutive runs', () => {
    const boundary = fuzzyMatch('sa', 'Stage all changes')!;
    expect(boundary.indices).toEqual([0, 6]);
    const ranked = rankFuzzy(['Discard all', 'Stage all changes', 'Unstage all changes'], 'sac', s => s);
    expect(ranked[0].item).toBe('Stage all changes');
  });

  it('ranks exact prefixes and shorter texts first', () => {
    const ranked = rankFuzzy(['Pull (rebase)', 'Push', 'Force push…', 'Pull'], 'pu', s => s).map(r => r.item);
    expect(ranked.slice(0, 2).sort()).toEqual(['Pull', 'Push']);
    expect(ranked.indexOf('Force push…')).toBeGreaterThan(1);
  });

  it('matches path segments of files', () => {
    const files = ['src/components/Graph.tsx', 'src/graph/laneLayout.ts', 'README.md'];
    const ranked = rankFuzzy(files, 'cgra', f => f);
    expect(ranked[0].item).toBe('src/components/Graph.tsx');
  });

  it('falls back to secondary text without highlighting', () => {
    const items = [{ title: 'Settings', kw: 'preferences options' }];
    const r = rankFuzzy(items, 'prefs', i => i.title, i => i.kw);
    expect(r).toHaveLength(1);
    expect(r[0].indices).toEqual([]);
  });

  it('splits text into highlighted runs', () => {
    expect(highlightSegments('Fetch', [0, 1])).toEqual([{ text: 'Fe', hit: true }, { text: 'tch', hit: false }]);
    expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', hit: false }]);
  });
});

describe('key specs', () => {
  it('normalizes Ctrl to Mod off macOS only', () => {
    expect(normalizeSpec('Ctrl+Tab', false)).toBe(normalizeSpec('Mod+Tab', false));
    expect(normalizeSpec('Ctrl+Tab', true)).not.toBe(normalizeSpec('Mod+Tab', true));
    expect(normalizeSpec('Shift+Mod+k', false)).toBe('Mod+Shift+k');
  });

  it('records combos from key events', () => {
    expect(specFromEvent(key('k', { ctrlKey: true, shiftKey: true }), false)).toBe('Mod+Shift+K');
    expect(specFromEvent(key('k', { metaKey: true }), true)).toBe('Mod+K');
    expect(specFromEvent(key('Control', { ctrlKey: true }), false)).toBeNull();
    expect(specFromEvent(key('F11'), false)).toBe('F11');
  });

  it('matches zoom keys with or without Shift and on the numpad', () => {
    expect(matchShortcut(key('=', { ctrlKey: true }), 'Mod+=', false)).toBe(true);
    expect(matchShortcut(key('+', { ctrlKey: true, shiftKey: true }), 'Mod+=', false)).toBe(true);
    expect(matchShortcut(key('-', { ctrlKey: true }), 'Mod+-', false)).toBe(true);
  });

  it('matches digits by physical key on AZERTY', () => {
    expect(matchShortcut({ ...key('&', { ctrlKey: true }), code: 'Digit1' } as KeyboardEvent, 'Mod+1', false)).toBe(true);
  });

  it('formats arrows, Enter and Ctrl+Tab', () => {
    expect(formatShortcut('Shift+ArrowDown', false)).toBe('Shift+↓');
    expect(formatShortcut('Mod+Shift+Enter', false)).toBe('Ctrl+Shift+Enter');
    expect(formatShortcut('Ctrl+Tab', true)).toBe('⌃⇥');
  });
});

describe('action registry', () => {
  it('has no conflicting default bindings', () => {
    expect(allConflicts({})).toEqual([]);
  });

  it('registers every action id once', () => {
    const ids = APP_ACTIONS.map(a => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['palette', 'fetch', 'pull', 'pullRebase', 'push', 'forcePush', 'newBranch', 'newTag', 'stash',
      'stashPop', 'undo', 'openRepo', 'cloneRepo', 'search', 'settings', 'terminal', 'theme', 'merge', 'rebase',
      'bisect', 'cherryPick', 'worktrees', 'prPanel', 'stageAll', 'unstageAll', 'discardAll', 'commit',
      'toggleAmend', 'closeTab', 'reopenTab', 'zoomIn', 'fullscreen', 'shortcuts', 'fileHistory', 'checkout']) {
      expect(getAction(id), id).toBeDefined();
    }
  });

  it('applies overrides and keeps defaults otherwise', () => {
    expect(bindingsOf('fetch', {})).toEqual(['Mod+Shift+F']);
    expect(bindingsOf('fetch', { fetch: ['Mod+Alt+G'] })).toEqual(['Mod+Alt+G']);
    expect(bindingsOf('fetch', { fetch: [] })).toEqual([]);
    expect(withoutOverride({ fetch: [] }, 'fetch')).toEqual({});
  });

  it('resolves a key against overrides', () => {
    const ov = { fetch: ['Mod+Alt+G'] };
    expect(actionForKey(key('g', { ctrlKey: true, altKey: true }), 'global', ov)?.action.id).toBe('fetch');
    expect(actionForKey(key('F', { ctrlKey: true, shiftKey: true }), 'global', ov)).toBeNull();
    expect(actionForKey(key('j'), 'graph', {})?.action.id).toBe('graph.next');
    expect(actionForKey(key('j'), 'global', {})).toBeNull();
  });

  it('detects conflicts and can steal a combo', () => {
    expect(conflictsFor('Mod+Shift+L', 'fetch', {}).map(a => a.id)).toEqual(['pull']);
    const stolen = withBinding({}, 'fetch', 'Mod+Shift+L', true);
    expect(stolen.fetch).toEqual(['Mod+Shift+L']);
    expect(stolen.pull).toEqual([]);
    expect(allConflicts(stolen)).toEqual([]);
    expect(allConflicts(withBinding({}, 'fetch', 'Mod+Shift+L')).map(c => c.ids.sort())).toEqual([['fetch', 'pull']]);
  });

  it('refuses single keys for global actions but allows them in the graph', () => {
    expect(bindingProblem(getAction('fetch')!, 'G')).toMatch(/single keys/);
    expect(bindingProblem(getAction('fetch')!, 'F5')).toBeNull();
    expect(bindingProblem(getAction('graph.next')!, 'N')).toBeNull();
  });

  it('explains why an action is unavailable', () => {
    expect(actionState(getAction('fetch')!, false)).toEqual({ enabled: false, reason: 'Open a repository first' });
    expect(actionState(getAction('settings')!, false).enabled).toBe(true);
    const custom: AppAction = { id: 't.custom', title: 'Custom', category: 'View', enabled: () => 'Not today', run: () => {} };
    registerActions([custom]);
    expect(actionState(custom).reason).toBe('Not today');
  });
});

describe('global shortcut rules', () => {
  it('maps the new defaults', () => {
    expect(findShortcut(key('p', { ctrlKey: true }), true, false)?.id).toBe('palette');
    expect(findShortcut(key('K', { ctrlKey: true, shiftKey: true }), false, true)?.id).toBe('push');
    expect(findShortcut(key('U', { ctrlKey: true, shiftKey: true }), false, true)?.id).toBe('unstageAll');
    expect(findShortcut(key('Tab', { ctrlKey: true }), false, true)?.id).toBe('nextTab');
    expect(findShortcut(key('9', { ctrlKey: true }), false, true)?.id).toBe('tab.gotoLast');
  });

  it('leaves Ctrl+letter to the shell in the terminal', () => {
    expect(findShortcut(key('w', { ctrlKey: true }), true, true, false, true, false)).toBeNull();
    expect(findShortcut(key('w', { ctrlKey: true }), true, true, false, false, false)?.id).toBe('closeTab');
    expect(findShortcut(key('F', { ctrlKey: true, shiftKey: true }), true, true, false, true, false)?.id).toBe('fetch');
    expect(findShortcut(key('`', { ctrlKey: true }), true, true, false, true, false)?.id).toBe('terminal');
    expect(findShortcut(key('w', { ctrlKey: true }), true, true, false, true, true)?.id).toBe('closeTab');
  });

  it('never fires graph letters globally, and F11 works while typing', () => {
    expect(findShortcut(key('j'), false, true)).toBeNull();
    expect(findShortcut(key('F11'), true, true)?.id).toBe('fullscreen');
  });

  it('lets zoom and fullscreen through an open dialog only', () => {
    expect(findShortcut(key('=', { ctrlKey: true }), false, true, true)?.id).toBe('zoomIn');
    expect(findShortcut(key('p', { ctrlKey: true }), false, true, true)).toBeNull();
  });
});

describe('palette ordering', () => {
  const acts = APP_ACTIONS.filter(a => !a.hidden);

  it('puts recent actions first', () => {
    const ordered = orderActions(acts, ['push', 'fetch']);
    expect(ordered.slice(0, 2).map(a => a.id)).toEqual(['push', 'fetch']);
  });

  it('boosts recent actions among fuzzy matches', () => {
    const plain = rankActions(acts, 'pu', []).map(r => r.item.id);
    const boosted = rankActions(acts, 'pu', ['forcePush']).map(r => r.item.id);
    expect(boosted.indexOf('forcePush')).toBeLessThan(plain.indexOf('forcePush'));
  });
});

describe('CommandPalette', () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    dispose?.();
    host.remove();
    closeModal();
  });

  function mount() {
    openModal('palette', {});
    dispose = render(() => <CommandPalette />, host);
    return host.querySelector<HTMLInputElement>('.palette-input')!;
  }

  it('filters, highlights, explains disabled actions and closes on Escape', async () => {
    const input = mount();
    input.value = 'fetch';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const options = [...host.querySelectorAll('.palette-option')];
    const first = options[0];
    const fetchRow = options.find(o => o.textContent?.includes('Fetch') && o.getAttribute('aria-disabled') === 'true')!;
    expect(fetchRow.querySelector('mark')).not.toBeNull();
    expect(fetchRow.textContent).toContain('Open a repository first');
    // Unavailable rows sort after the usable ones, and the default selection is the first row.
    const flags = options.map(o => o.getAttribute('aria-disabled') === 'true');
    expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)));
    expect(input.getAttribute('aria-activedescendant')).toBe(first.id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const second = host.querySelectorAll('.palette-option')[1];
    if (second) expect(input.getAttribute('aria-activedescendant')).toBe(second.id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(activeModal()).toBeNull();
  });

  it('opens on a usable row when no query is typed', () => {
    const input = mount();
    const options = [...host.querySelectorAll('.palette-option')];
    const flags = options.map(o => o.getAttribute('aria-disabled') === 'true');
    expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)));
    if (flags.includes(false)) expect(options[0].getAttribute('aria-disabled')).not.toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
  });

  it('enters a picker and goes back with Backspace', async () => {
    const input = mount();
    input.value = 'switch theme';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
    await new Promise(r => setTimeout(r, 0));
    expect(host.querySelector('.palette-crumb')?.textContent).toBe('Switch theme');
    expect([...host.querySelectorAll('.palette-option')].map(o => o.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Dark'), expect.stringContaining('Light')]),
    );
    input.value = '';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    expect(host.querySelector('.palette-crumb')).toBeNull();
  });
});

describe('ShortcutSettings', () => {
  it('records a combo, refuses a conflict and binds a free one', async () => {
    const { ShortcutSettings } = await import('../components/ShortcutSettings');
    const { appSettings } = await import('../stores/appStore');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => <ShortcutSettings />, host);
    const change = host.querySelector<HTMLButtonElement>('[aria-label="Change shortcut for Fetch"]')!;
    change.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'L', ctrlKey: true, shiftKey: true }));
    expect(host.querySelector('.keybind-problem')?.textContent).toContain('already used by “Pull”');
    expect(appSettings().key_bindings.fetch).toBeUndefined();

    change.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, altKey: true }));
    expect(appSettings().key_bindings.fetch).toEqual(['Mod+Alt+G']);
    expect(host.textContent).toContain('custom');
    dispose();
    host.remove();
  });
});
