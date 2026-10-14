import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { absolutePath, folderOf, mergeOutcome } from '../externalTools';
import { onPanelNavKey } from '../panelNav';

describe('paths', () => {
  it('keeps the repository separators', () => {
    expect(absolutePath('C:\\repos\\app', 'src/a.ts')).toBe('C:\\repos\\app\\src\\a.ts');
    expect(absolutePath('/home/me/app/', 'src/a.ts')).toBe('/home/me/app/src/a.ts');
    expect(folderOf('src/ui/a.ts')).toBe('src/ui');
    expect(folderOf('a.ts')).toBe('');
  });
});

describe('mergeOutcome', () => {
  it('reports what the merge tool left', () => {
    expect(mergeOutcome({ success: true, conflicted: false, markers: false })).toBe('resolved');
    expect(mergeOutcome({ success: true, conflicted: true, markers: false })).toBe('offer-resolve');
    expect(mergeOutcome({ success: false, conflicted: true, markers: true })).toBe('markers');
    expect(mergeOutcome({ success: false, conflicted: true, markers: false })).toBe('failed');
  });
});

describe('h / l between panels', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="sidebar"><div data-nav tabindex="0" id="side">branch</div></div>
      <div class="graph-container" tabindex="0" id="graph"></div>
      <div class="staging-panel"><div class="wt-row" tabindex="0" id="row">file</div><input id="filter" /></div>`;
    // jsdom has no layout: report every element as visible.
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return document.body; } });
  });

  const press = (key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    onPanelNavKey(e);
    return e;
  };

  it('h from the right panel and l from the sidebar go back to the graph', () => {
    document.getElementById('row')!.focus();
    expect(press('h').defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('graph');
    document.getElementById('side')!.focus();
    press('l');
    expect(document.activeElement?.id).toBe('graph');
  });

  it('ignores typing, modifiers and the other direction', () => {
    document.getElementById('filter')!.focus();
    expect(press('h').defaultPrevented).toBe(false);
    document.getElementById('row')!.focus();
    expect(press('h', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press('l').defaultPrevented).toBe(false);
    expect(document.activeElement?.id).toBe('row');
  });
});
