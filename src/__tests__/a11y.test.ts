import { describe, it, expect } from 'vitest';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey, lastInputModality, menuItems, nextIndex, onRadioKey, setupDialogFocus } from '../utils/a11y';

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
  it('reaches aria-disabled rows, skips natively disabled ones and only consumes navigation keys', () => {
    const menu = document.createElement('div');
    const first = document.createElement('button');
    first.setAttribute('role', 'menuitem');
    // A menu row with a reason stays reachable (APG): the arrows land on it, its click does nothing.
    const blocked = document.createElement('button');
    blocked.className = 'gmenu-item';
    blocked.setAttribute('aria-disabled', 'true');
    const disabled = document.createElement('button');
    disabled.className = 'gmenu-item';
    disabled.disabled = true;
    const last = document.createElement('button');
    last.className = 'gmenu-item';
    menu.append(first, blocked, disabled, last);
    document.body.append(menu);
    try {
      expect(menuItems(menu)).toEqual([first, blocked, last]);
      first.focus();
      const down = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
      expect(handleMenuKey(down, menu)).toBe(true);
      expect(down.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(blocked);
      handleMenuKey(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }), menu);
      expect(document.activeElement).toBe(last);

      const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      expect(handleMenuKey(escape, menu)).toBe(false);
      expect(escape.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(last);
    } finally {
      menu.remove();
    }
  });

  it('hides the first item ring after a right click and keeps it after a key press', () => {
    const menu = document.createElement('div');
    menu.innerHTML = '<button class="gmenu-item">View details</button>';
    document.body.append(menu);
    const item = menu.querySelector('button')!;
    try {
      window.dispatchEvent(new Event('pointerdown'));
      focusFirstMenuItem(menu);
      expect(document.activeElement).toBe(item);
      expect(item.hasAttribute('data-focus-quiet')).toBe(true);
      // Arrow navigation brings the ring back.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      expect(item.hasAttribute('data-focus-quiet')).toBe(false);

      item.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true }));
      focusFirstMenuItem(menu);
      expect(document.activeElement).toBe(item);
      expect(item.hasAttribute('data-focus-quiet')).toBe(false);
    } finally {
      menu.remove();
    }
  });
});

describe('dialog initial focus', () => {
  const open = async (build: (root: HTMLElement) => void) => {
    const root = document.createElement('div');
    build(root);
    document.body.append(root);
    // jsdom has no layout, so tabbables() finds nothing: the Cancel button is passed as the initial target, as ConfirmDialog does.
    const dispose = setupDialogFocus(root, () => root.querySelector<HTMLElement>('button'));
    await Promise.resolve();
    return { root, done: () => { dispose(); root.remove(); } };
  };

  it('skips checkboxes and lands on the first text field', async () => {
    const { root, done } = await open((r) => { r.innerHTML = '<label><input type="checkbox"> Skip hooks</label><input type="text" id="msg">'; });
    try {
      expect(document.activeElement).toBe(root.querySelector('#msg'));
    } finally { done(); }
  });

  it('keeps the focus ring after a keyboard open and hides it after a pointer open', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(lastInputModality()).toBe('keyboard');
    const keyboard = await open((r) => { r.innerHTML = '<button class="confirm-cancel">Cancel</button>'; });
    try {
      expect(document.activeElement).toBe(keyboard.root.querySelector('button'));
      expect(keyboard.root.querySelector('button')!.hasAttribute('data-focus-quiet')).toBe(false);
    } finally { keyboard.done(); }

    window.dispatchEvent(new Event('pointerdown'));
    expect(lastInputModality()).toBe('pointer');
    const pointer = await open((r) => { r.innerHTML = '<button class="confirm-cancel">Cancel</button>'; });
    try {
      expect(pointer.root.querySelector('button')!.hasAttribute('data-focus-quiet')).toBe(true);
    } finally { pointer.done(); }
  });

  it('quiet-focuses a non-text initial target after a pointer open, never a text field', async () => {
    window.dispatchEvent(new Event('pointerdown'));
    const root = document.createElement('div');
    root.innerHTML = '<input type="checkbox" id="opt"><input type="text" id="name">';
    document.body.append(root);
    const box = root.querySelector<HTMLElement>('#opt')!;
    const dispose = setupDialogFocus(root, () => box);
    await Promise.resolve();
    try {
      expect(document.activeElement).toBe(box);
      expect(box.hasAttribute('data-focus-quiet')).toBe(true);
    } finally { dispose(); root.remove(); }

    const textRoot = document.createElement('div');
    textRoot.innerHTML = '<input type="text" id="name">';
    document.body.append(textRoot);
    const disposeText = setupDialogFocus(textRoot);
    await Promise.resolve();
    try {
      expect(document.activeElement).toBe(textRoot.querySelector('#name'));
      expect(textRoot.querySelector('#name')!.hasAttribute('data-focus-quiet')).toBe(false);
    } finally { disposeText(); textRoot.remove(); }
  });

  it('returns focus to what opened a menu when the dialog came from a menu item', async () => {
    const row = document.createElement('button');
    row.textContent = 'feature/auth';
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.innerHTML = '<button role="menuitem">Delete…</button>';
    document.body.append(row, menu);
    row.focus();
    menu.querySelector('button')!.focus();
    // The menu closes before the dialog mounts: its item is gone and focus is on <body>.
    menu.remove();
    const root = document.createElement('div');
    root.innerHTML = '<button>Cancel</button>';
    document.body.append(root);
    const dispose = setupDialogFocus(root, () => root.querySelector<HTMLElement>('button'));
    await Promise.resolve();
    expect(document.activeElement).toBe(root.querySelector('button'));
    dispose();
    root.remove();
    await Promise.resolve();
    try {
      expect(document.activeElement).toBe(row);
    } finally { row.remove(); }
  });
});

describe('onRadioKey', () => {
  it('moves and checks the next radio with the arrow keys, wrapping, and ignores other keys', () => {
    const group = document.createElement('div');
    group.setAttribute('role', 'radiogroup');
    group.innerHTML = '<button role="radio" id="a">HTTPS</button><button role="radio" id="b">SSH</button>';
    document.body.append(group);
    const [a, b] = [...group.querySelectorAll<HTMLButtonElement>('button')] as [HTMLButtonElement, HTMLButtonElement];
    const clicked: string[] = [];
    a.onclick = () => clicked.push('a');
    b.onclick = () => clicked.push('b');
    const press = (key: string) => {
      const e = new KeyboardEvent('keydown', { key, cancelable: true });
      Object.defineProperty(e, 'currentTarget', { value: group });
      onRadioKey(e as KeyboardEvent & { currentTarget: HTMLElement });
      return e;
    };
    try {
      a.focus();
      expect(press('ArrowRight').defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(b);
      press('ArrowDown');
      expect(document.activeElement).toBe(a);
      expect(clicked).toEqual(['b', 'a']);
      expect(press('Enter').defaultPrevented).toBe(false);
      expect(clicked).toEqual(['b', 'a']);
    } finally {
      group.remove();
    }
  });
});
