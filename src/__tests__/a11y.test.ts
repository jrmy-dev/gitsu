import { describe, it, expect } from 'vitest';
import { handleMenuKey, isContextMenuKey, menuItems, nextIndex } from '../utils/a11y';

describe('nextIndex', () => {
  it.each([
    ['ArrowDown', 1, 2],
    ['ArrowUp', 1, 0],
    ['ArrowDown', -1, 0],
    ['ArrowUp', -1, 2],
    ['Home', 1, 0],
    ['End', 1, 2],
    ['Escape', 1, -1],
  ] as const)('%s from %i returns %i', (key, current, expected) => {
    expect(nextIndex(current, 3, key)).toBe(expected);
  });

  it('wraps by default and stops at the boundary when wrapping is disabled', () => {
    expect(nextIndex(2, 3, 'ArrowDown')).toBe(0);
    expect(nextIndex(0, 3, 'ArrowUp')).toBe(2);
    expect(nextIndex(2, 3, 'ArrowDown', false)).toBe(2);
    expect(nextIndex(0, 3, 'ArrowUp', false)).toBe(0);
  });

  it('has no destination in an empty list', () => {
    expect(nextIndex(-1, 0, 'ArrowDown')).toBe(-1);
    expect(nextIndex(-1, 0, 'Home')).toBe(-1);
  });
});

describe('isContextMenuKey', () => {
  it('recognizes ContextMenu and Shift+F10 but leaves plain F10 alone', () => {
    expect(isContextMenuKey(new KeyboardEvent('keydown', { key: 'ContextMenu' }))).toBe(true);
    expect(isContextMenuKey(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true }))).toBe(true);
    expect(isContextMenuKey(new KeyboardEvent('keydown', { key: 'F10' }))).toBe(false);
  });
});

describe('menu navigation', () => {
  it('skips disabled buttons and only consumes navigation keys', () => {
    const menu = document.createElement('div');
    const first = document.createElement('button');
    first.setAttribute('role', 'menuitem');
    const disabled = document.createElement('button');
    disabled.className = 'gmenu-item';
    disabled.disabled = true;
    const last = document.createElement('button');
    last.className = 'gmenu-item';
    menu.append(first, disabled, last);
    document.body.append(menu);
    try {
      expect(menuItems(menu)).toEqual([first, last]);
      first.focus();
      const down = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
      expect(handleMenuKey(down, menu)).toBe(true);
      expect(down.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(last);

      const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      expect(handleMenuKey(escape, menu)).toBe(false);
      expect(escape.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(last);
    } finally {
      menu.remove();
    }
  });
});
