import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { fuzzyMatch, highlightSegments, rankFuzzy } from '../utils/fuzzy';
import {
  actionForKey, actionState, allConflicts, bindingProblem, bindingsOf, conflictsFor, getAction, isHidden, registerActions,
  registerPicker, withBinding, withoutOverride, type AppAction, type PaletteProps,
} from '../actions/registry';
import { APP_ACTIONS } from '../actions/appActions';
import { REPO_TOOL_ACTIONS } from '../actions/repoToolActions';
import { findShortcut, shortcutRows } from '../shortcuts';
import { setActiveRepoId, setOpenRepos, type ManagedRepo } from '../stores/repoStore';
import { formatShortcut, matchShortcut, normalizeSpec, specFromEvent } from '../keys';
import { groupByReason, orderActions, rankActions, CommandPalette } from '../components/CommandPalette';
import { activeModal, closeModal, openModal } from '../stores/appStore';
import { HOSTING_ACTIONS } from '../actions/hostingActions';
import { invoke } from '@tauri-apps/api/core';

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

describe('palette availability', () => {
  const repo = (o: Partial<ManagedRepo>): ManagedRepo => ({
    id: 's1', path: 'C:/src/s', name: 's', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
    ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0, ...o,
  });
  afterEach(() => { setActiveRepoId(null); setOpenRepos([]); });

  it('refuses to stash with conflicted files, as the toolbar does', () => {
    setOpenRepos([repo({ conflicted_count: 2, unstaged_count: 1 })]);
    setActiveRepoId('s1');
    expect(actionState(getAction('stash')!)).toEqual({ enabled: false, reason: 'Resolve the conflicted files first' });
    setOpenRepos([repo({})]);
    expect(actionState(getAction('stash')!).reason).toBe('Nothing to stash');
    setOpenRepos([repo({ unstaged_count: 1 })]);
    expect(actionState(getAction('stash')!).enabled).toBe(true);
  });

  it('lists built-in keys with their context in the shortcut list', () => {
    const rows = shortcutRows();
    expect(rows.find(r => r.id === 'commit')).toMatchObject({ action: 'Commit (in the commit message)', kbd: formatShortcut('Mod+Enter') });
    expect(rows.find(r => r.id === 'findInView')).toMatchObject({ action: 'Find in file or diff (when a file or diff is open)', kbd: formatShortcut('Mod+F') });
  });
});

describe('palette ordering', () => {
  const acts = APP_ACTIONS.filter(a => !a.hidden);

  it('puts recent actions first', () => {
    const ordered = orderActions(acts, ['push', 'fetch']);
    expect(ordered.slice(0, 2).map(a => a.id)).toEqual(['push', 'fetch']);
  });

  it('matches categories and keywords on word prefixes only, not as scattered letters', () => {
    // "gitflow" used to find "Git LFS: …" rows through letters spread over the category and keywords.
    const hits = rankActions([...acts, ...REPO_TOOL_ACTIONS], 'gitflow', []);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some(r => /LFS/.test(r.item.title))).toBe(false);
    const secondary = (a: AppAction) => `${a.category} ${(a.keywords ?? []).join(' ')}`;
    expect(rankFuzzy([...acts, ...REPO_TOOL_ACTIONS], 'gitflow', a => a.title, secondary).some(r => /LFS/.test(r.item.title))).toBe(true);
    const words = (a: AppAction) => `${a.category} ${(a.keywords ?? []).join(' ')}`.toLowerCase().split(/[\s/\\\-_.:()[\]@]+/);
    for (const r of hits) expect(r.indices.length > 0 || words(r.item).some(w => w.startsWith('gitflow')), r.item.title).toBe(true);
    // Pickers keep the subsequence match on their secondary text (paths).
    expect(rankFuzzy([{ t: 'index.ts', p: 'src/search/index.ts' }], 'srch', i => i.t, i => i.p)).toHaveLength(1);
  });

  it('boosts recent actions among fuzzy matches', () => {
    const plain = rankActions(acts, 'pu', []).map(r => r.item.id);
    const boosted = rankActions(acts, 'pu', ['forcePush']).map(r => r.item.id);
    expect(boosted.indexOf('forcePush')).toBeLessThan(plain.indexOf('forcePush'));
  });

  it('puts disabled rows last, grouped by reason in first-appearance order', () => {
    const rows = [{ id: 'a', r: 'x' }, { id: 'b', r: null }, { id: 'c', r: 'y' }, { id: 'd', r: 'x' }, { id: 'e', r: null }];
    expect(groupByReason(rows, row => row.r).map(row => row.id)).toEqual(['b', 'e', 'a', 'd', 'c']);
    const usable = [{ id: 'a', r: null }];
    expect(groupByReason(usable, row => row.r)).toBe(usable);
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

  function mount(props: PaletteProps = {}) {
    openModal('palette', props);
    dispose = render(() => <CommandPalette />, host);
    return host.querySelector<HTMLInputElement>('.palette-input')!;
  }

  it('filters, highlights, explains disabled actions and closes on Escape', async () => {
    const input = mount();
    input.value = 'fetch';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const options = [...host.querySelectorAll('.palette-option')];
    const fetchRow = options.find(o => o.textContent?.includes('Fetch') && o.getAttribute('aria-disabled') === 'true')!;
    expect(fetchRow.querySelector('.palette-hit')).not.toBeNull();
    expect(fetchRow.textContent).toContain('Open a repository first');
    // Rows found by category only follow the title hits, under their own header and without a category tag.
    const header = [...host.querySelectorAll('.palette-section')].find(h => h.textContent === 'Matches “fetch” by category');
    const split = header ? options.indexOf(header.nextElementSibling as Element) : options.length;
    for (const o of options.slice(split)) expect(o.querySelector('.palette-category')).toBeNull();
    // Inside the title hits, unavailable rows sort after the usable ones; the default selection is the first usable row.
    const flags = options.slice(0, split).map(o => o.getAttribute('aria-disabled') === 'true');
    expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)));
    const firstUsable = options.find(o => o.getAttribute('aria-disabled') !== 'true') ?? options[0];
    expect(input.getAttribute('aria-activedescendant')).toBe(firstUsable.id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const second = host.querySelectorAll('.palette-option')[options.indexOf(firstUsable) + 1];
    if (second) expect(input.getAttribute('aria-activedescendant')).toBe(second.id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(activeModal()).toBeNull();
  });

  it('keeps category matches to a few rows, and says a category only when the title hits differ', () => {
    const input = mount();
    for (const q of ['branch', 'fetch', 'stash', 'theme']) {
      input.value = q;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      const options = [...host.querySelectorAll('.palette-option')];
      const header = [...host.querySelectorAll('.palette-section')].find(h => h.textContent === `Matches “${q}” by category`);
      const split = header ? options.indexOf(header.nextElementSibling as Element) : options.length;
      if (header) {
        expect(split, q).toBeLessThan(5);
        expect(options.length - split, q).toBeLessThanOrEqual(3);
      }
      const cats = new Set(options.slice(0, split).map(o => o.querySelector('.palette-category')?.textContent).filter(Boolean));
      expect(cats.size === 0 || cats.size > 1, q).toBe(true);
    }
  });

  it('opens on a usable row when no query is typed, grouped under one header per category', () => {
    const input = mount();
    const options = [...host.querySelectorAll('.palette-option')];
    const usable = options.find(o => o.getAttribute('aria-disabled') !== 'true');
    if (usable) expect(input.getAttribute('aria-activedescendant')).toBe(usable.id);
    const headers = [...host.querySelectorAll('.palette-section')].map(s => s.textContent);
    expect(headers).toContain('Application');
    expect(new Set(headers).size).toBe(headers.length);
    // The header says the category: no row repeats it.
    expect(host.querySelector('.palette-category')).toBeNull();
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

  it('says the reason on every disabled picker row, and tells "no match" from "nothing to list"', async () => {
    registerPicker({
      id: 'test-reasons', title: 'Test', placeholder: 'Item…', noun: 'thing', emptyText: 'No thing',
      load: () => [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta', disabledReason: 'No upstream' }, { id: 'c', label: 'Gamma', disabledReason: 'No upstream' }],
      pick: () => {},
    });
    const input = mount({ picker: 'test-reasons' });
    await new Promise(r => setTimeout(r, 0));
    const reasons = [...host.querySelectorAll('.palette-option')].map(o => o.querySelector('.palette-reason')?.textContent ?? null);
    expect(reasons).toEqual([null, 'No upstream', 'No upstream']);
    input.value = 'zzz';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(host.querySelector('.palette-empty')?.textContent).toBe('No thing matches “zzz”');
  });

  it('says a shared reason once per run of commands, and always on the active row', () => {
    const input = mount();
    input.value = 'pu';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const options = [...host.querySelectorAll<HTMLElement>('.palette-option')];
    // A row under a disabled row with the same reason (no repository is open, so most rows share one).
    const quiet = options.findIndex((o, i) => i > 0 && o.getAttribute('aria-disabled') === 'true'
      && options[i - 1].getAttribute('aria-disabled') === 'true' && !o.querySelector('.palette-reason'));
    expect(quiet).toBeGreaterThan(0);
    options[quiet].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(options[quiet].querySelector('.palette-reason')?.textContent).toBeTruthy();
  });

  it('says one line instead of listing a picker whose rows are all disabled', async () => {
    registerPicker({
      id: 'test-all-blocked', title: 'Test', placeholder: 'Item…', allBlockedText: 'Nothing can be picked',
      load: () => [{ id: 'a', label: 'Alpha', disabledReason: 'No upstream' }, { id: 'b', label: 'Beta', disabledReason: 'Ahead of upstream' }],
      pick: () => {},
    });
    mount({ picker: 'test-all-blocked' });
    await new Promise(r => setTimeout(r, 0));
    expect(host.querySelectorAll('.palette-option')).toHaveLength(0);
    expect(host.querySelector('.palette-empty')?.textContent).toBe('Nothing can be picked');
  });

  it('says the shared reason when every picker row is blocked by it', async () => {
    registerPicker({
      id: 'test-all-shared', title: 'Test', placeholder: 'Item…',
      load: () => [{ id: 'a', label: 'Alpha', disabledReason: 'No upstream' }, { id: 'b', label: 'Beta', disabledReason: 'No upstream' }],
      pick: () => {},
    });
    mount({ picker: 'test-all-shared' });
    await new Promise(r => setTimeout(r, 0));
    expect(host.querySelector('.palette-empty')?.textContent).toBe('No upstream');
  });

  it('shows no shortcut on a disabled row', () => {
    const input = mount();
    input.value = 'fetch';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    for (const o of host.querySelectorAll('.palette-option[aria-disabled="true"]')) expect(o.querySelector('.palette-kbd')).toBeNull();
  });

  it('lists the themes with a chip, System first, then Light and Dark sections', async () => {
    mount({ picker: 'theme' });
    await new Promise(r => setTimeout(r, 0));
    const labels = [...host.querySelectorAll('.palette-option .palette-label')].map(l => l.textContent);
    expect(labels[0]).toContain('System');
    expect([...host.querySelectorAll('.palette-section')].map(s => s.textContent)).toEqual(['Light', 'Dark']);
    expect(host.querySelectorAll('.palette-option .palette-swatch')).toHaveLength(labels.length);
  });

  it('names the query when no command matches', () => {
    const input = mount();
    input.value = 'zzqqxxjj';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(host.querySelector('.palette-empty')?.textContent).toBe('No command matches “zzqqxxjj”');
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

describe('hosting commands without an API remote', () => {
  const repo: ManagedRepo = {
    id: 'h1', path: 'C:/src/h', name: 'h', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
    ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0,
  };
  afterEach(() => { setActiveRepoId(null); setOpenRepos([]); vi.mocked(invoke).mockImplementation(() => Promise.resolve(null)); });

  it('keeps Issues… listed while the remotes are unknown, and hides it when no remote is on a hosting service', async () => {
    const issues = HOSTING_ACTIONS.find(a => a.id === 'hosting.issues')!;
    const pipelines = HOSTING_ACTIONS.find(a => a.id === 'hosting.pipelines')!;
    expect(isHidden(issues)).toBe(false);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === 'cmd_get_remotes'
      ? [{ name: 'origin', url: 'ssh://git@build.local/app.git', push_url: null, hosted: false }] : null));
    setOpenRepos([repo]);
    setActiveRepoId('h1');
    await vi.waitFor(() => expect(isHidden(issues)).toBe(true));
    expect(isHidden(pipelines)).toBe(true);
  });
});
