import { describe, it, expect, vi, beforeEach } from 'vitest';

const invokeMock = vi.fn((..._args: unknown[]) => Promise.resolve(null as unknown));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
const confirmMock = vi.fn(() => Promise.resolve(false));
vi.mock('../components/ConfirmDialog', () => ({
  confirm: () => confirmMock(),
  promptText: vi.fn(),
  isDialogOpen: () => false,
}));
const busy = new Set<string>();
vi.mock('../gitActions', () => ({ isRepoBusy: (id: string) => busy.has(id) }));

import '../actions/appActions';
import { actionForKey } from '../actions/registry';
import { matchShortcut } from '../keys';
import { blockNativeCombo, findShortcut } from '../shortcuts';
import { takePushMovedNotice } from '../actions/notices';
import { fileListItems } from '../actions/pickers';
import { applyCheckedRepo, setOpenRepos, openRepos, type ManagedRepo } from '../stores/repoStore';
import { closeTab, closeTabs } from '../stores/tabStore';
import { closedNotOpen } from '../utils/tabs';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
}) as KeyboardEvent;
const ctrl = (k: string, code: string, extra: Partial<KeyboardEvent> = {}) => key(k, { ctrlKey: true, code, ...extra });
const hit = (e: KeyboardEvent) => actionForKey(e, 'global', {})?.action.id;

describe('AZERTY digit row', () => {
  it('goes to tabs by physical digit even where the key prints a symbol', () => {
    expect(hit(ctrl('&', 'Digit1'))).toBe('tab.goto1');
    expect(hit(ctrl('é', 'Digit2'))).toBe('tab.goto2');
    expect(hit(ctrl('-', 'Digit6'))).toBe('tab.goto6');
    expect(hit(ctrl('_', 'Digit8'))).toBe('tab.goto8');
    expect(hit(ctrl('ç', 'Digit9'))).toBe('tab.gotoLast');
    expect(hit(ctrl('à', 'Digit0'))).toBe('zoomReset');
  });

  it('never lets a digit-row symbol trigger zoom', () => {
    expect(matchShortcut(ctrl('-', 'Digit6'), 'Mod+-', false)).toBe(false);
  });

  it('zooms by printed key elsewhere on the keyboard', () => {
    expect(hit(ctrl('-', 'NumpadSubtract'))).toBe('zoomOut');
    expect(hit(ctrl('+', 'NumpadAdd'))).toBe('zoomIn');
    expect(hit(ctrl('=', 'Equal'))).toBe('zoomIn');
    expect(hit(ctrl('+', 'Equal', { shiftKey: true }))).toBe('zoomIn');
    // The physical US minus key prints ')' on AZERTY: zoom out as a fallback.
    expect(hit(ctrl(')', 'Minus'))).toBe('zoomOut');
  });

  it('prefers the printed key over physical fallbacks (QWERTZ minus sits on the Slash key)', () => {
    expect(hit(ctrl('-', 'Slash'))).toBe('zoomOut');
    expect(hit(ctrl('/', 'Slash'))).toBe('shortcuts');
  });

  it('keeps digits working without a code (synthetic events)', () => {
    expect(hit(ctrl('3', ''))).toBe('tab.goto3');
  });
});

describe('Option / Alt combos', () => {
  it('falls back to the physical letter when Option changes the key on macOS', () => {
    const e = key('ƒ', { metaKey: true, altKey: true, code: 'KeyF' });
    expect(matchShortcut(e, 'Mod+Alt+F', true)).toBe(true);
    expect(matchShortcut(e, 'Mod+Alt+G', true)).toBe(false);
  });

  it('does not use the physical letter without Alt (AZERTY Z is on KeyW)', () => {
    expect(matchShortcut(ctrl('z', 'KeyW'), 'Mod+W', false)).toBe(false);
    expect(hit(ctrl('z', 'KeyW'))).toBe('undo');
  });
});

describe('terminal allow-list', () => {
  const inTerm = (e: KeyboardEvent, mac = false) => findShortcut(e, true, true, false, true, mac)?.id ?? null;

  it('leaves readline combos to the shell', () => {
    expect(inTerm(ctrl('/', 'Slash'))).toBeNull();
    expect(inTerm(ctrl('-', 'Minus'))).toBeNull();
    expect(inTerm(ctrl('=', 'Equal'))).toBeNull();
    expect(inTerm(ctrl(',', 'Comma'))).toBeNull();
    expect(inTerm(ctrl('w', 'KeyW'))).toBeNull();
    expect(inTerm(ctrl('p', 'KeyP'))).toBeNull();
  });

  it('lets tab, terminal and Ctrl+Shift+letter combos through', () => {
    expect(inTerm(ctrl('`', 'Backquote'))).toBe('terminal');
    expect(inTerm(ctrl('Tab', 'Tab'))).toBe('nextTab');
    expect(inTerm(ctrl('Tab', 'Tab', { shiftKey: true }))).toBe('prevTab');
    expect(inTerm(ctrl('&', 'Digit1'))).toBe('tab.goto1');
    expect(inTerm(key('F11', { code: 'F11' }))).toBe('fullscreen');
    expect(inTerm(ctrl('F', 'KeyF', { shiftKey: true }))).toBe('fetch');
  });

  it('lets every ⌘ combo through on macOS', () => {
    // The key is matched with the test platform's Ctrl; the allow-list is told it is a Mac.
    expect(inTerm(ctrl(',', 'Comma'), true)).toBe('settings');
  });
});

describe('native keys over a modal', () => {
  it('keeps native editing keys in text fields', () => {
    expect(blockNativeCombo(ctrl('z', 'KeyZ'), true, false)).toBe(false);
    expect(blockNativeCombo(ctrl('z', 'KeyZ'), false, false)).toBe(true);
  });

  it('still blocks browser dialogs from text fields', () => {
    expect(blockNativeCombo(ctrl('p', 'KeyP'), true, false)).toBe(true);
    expect(blockNativeCombo(ctrl('o', 'KeyO'), true, false)).toBe(true);
  });

  it('ignores keys bound to nothing', () => {
    expect(blockNativeCombo(ctrl('a', 'KeyA'), false, false)).toBe(false);
  });
});

function memoryStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
}

describe('push moved notice', () => {
  it('shows once to upgrading users', () => {
    const s = memoryStore({ gitsu_recent_repos: '[]' });
    expect(takePushMovedNotice(s, {})).toBe(true);
    expect(takePushMovedNotice(s, {})).toBe(false);
  });

  it('stays silent on a fresh install and for custom bindings', () => {
    expect(takePushMovedNotice(memoryStore(), {})).toBe(false);
    expect(takePushMovedNotice(memoryStore({ gitsu_recent_repos: '[]' }), { push: ['Mod+Shift+U'] })).toBe(false);
  });
});

const repo = (id: string, path: string, extra: Partial<ManagedRepo> = {}): ManagedRepo => ({
  id, path, name: id, branch: '', is_dirty: false, staged_count: 0, unstaged_count: 0, ahead: 0, behind: 0,
  last_fetch: null, opened_at: 0, last_accessed_at: 0, ...extra,
});

describe('restored tab checks', () => {
  it('updates the checked tab in place', () => {
    const list = [repo('a', '/a'), repo('b', '/b'), repo('c', '/c')];
    const next = applyCheckedRepo(list, repo('b', '/b', { branch: 'main', common_dir: '/b/.git' }));
    expect(next.map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(next[1].branch).toBe('main');
    expect(applyCheckedRepo(list, repo('z', '/z'))).toEqual(list);
  });
});

describe('recently closed tabs', () => {
  it('hides entries whose folder is open again', () => {
    const closed = [
      { path: 'C:\\src\\a', name: 'a', closedAt: 2 },
      { path: 'C:\\src\\b', name: 'b', closedAt: 1 },
    ];
    expect(closedNotOpen(closed, [{ path: 'c:/src/a/' }]).map(e => e.name)).toEqual(['b']);
  });
});

describe('file picker items', () => {
  it('marks staged new files and applies per-state reasons', () => {
    const items = fileListItems(
      { tracked: ['a.ts', 'new.ts'], untracked: ['u.txt'], index_only: ['new.ts'], truncated: false },
      { 'index-only': 'not in HEAD', untracked: 'untracked' },
    );
    expect(items.map(i => [i.id, i.disabledReason ?? null])).toEqual([
      ['a.ts', null], ['new.ts', 'not in HEAD'], ['u.txt', 'untracked'],
    ]);
  });
});

describe('closing busy tabs', () => {
  beforeEach(() => {
    busy.clear();
    confirmMock.mockReset();
    invokeMock.mockClear();
    setOpenRepos([repo('a', '/a'), repo('b', '/b'), repo('c', '/c')]);
  });

  it('asks before closing a tab with a running operation', async () => {
    busy.add('a');
    confirmMock.mockResolvedValueOnce(false);
    expect(await closeTab('a')).toBe(false);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(openRepos().map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(await closeTab('b')).toBe(true);
    expect(confirmMock).toHaveBeenCalledTimes(1);
  });

  it('keeps busy tabs when "close others" is declined, asking once', async () => {
    busy.add('b').add('c');
    confirmMock.mockResolvedValueOnce(false);
    await closeTabs(['a', 'b', 'c']);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(openRepos().map(r => r.id)).toEqual(['b', 'c']);
  });
});
