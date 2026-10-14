import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerDropTarget, useDraggable, cancelDrag, type DropInfo } from '../dnd';
import { dragging } from '../stores/dragStore';
import type { DragSource } from '../stores/dragStore';

function box(el: HTMLElement, left: number, top: number, width: number, height: number) {
  document.body.appendChild(el);
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  return el;
}

const move = (x: number, y: number, buttons = 1) => window.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, buttons }));
const up = (x: number, y: number) => window.dispatchEvent(new MouseEvent('mouseup', { clientX: x, clientY: y }));

function press(src: DragSource, x: number, y: number) {
  const el = document.createElement('div');
  useDraggable(src).onMouseDown({ button: 0, clientX: x, clientY: y, currentTarget: el } as unknown as MouseEvent);
}

const branch: DragSource = { kind: 'ref', id: 'ref:feature', payload: { name: 'feature' }, label: 'feature' };
const cleanups: (() => void)[] = [];

afterEach(() => {
  cancelDrag();
  cleanups.splice(0).forEach(c => c());
  document.body.innerHTML = '';
});

describe('pointer drag and drop', () => {
  it('drops on the smallest valid target under the pointer, with the drop position', () => {
    const row = box(document.createElement('div'), 0, 0, 400, 30);
    const pill = box(document.createElement('span'), 10, 5, 60, 20);
    const onRow = vi.fn();
    const onPill = vi.fn();
    cleanups.push(registerDropTarget(row, { kind: 'commit', id: 'row' }, ['ref'], onRow));
    cleanups.push(registerDropTarget(pill, { kind: 'ref', id: 'pill' }, ['ref'], onPill));

    press(branch, 200, 200);
    move(203, 201);
    expect(dragging()).toBe(false); // under the threshold: still a click
    move(30, 15);
    expect(dragging()).toBe(true);
    expect(document.querySelector('.dnd-ghost')?.textContent).toBe('feature');
    expect(pill.classList.contains('gitsu-drop-target-hover')).toBe(true);
    up(30, 15);

    expect(onRow).not.toHaveBeenCalled();
    expect(onPill).toHaveBeenCalledTimes(1);
    const info = onPill.mock.calls[0][0] as DropInfo;
    expect(info).toMatchObject({ sourceKind: 'ref', sourceId: 'ref:feature', targetId: 'pill', x: 30, y: 15 });
    expect(dragging()).toBe(false);
    expect(document.querySelector('.dnd-ghost')).toBeNull();
    expect(pill.className).toBe('');
  });

  it('does not drop on a target that refuses the source, and marks it invalid while hovered', () => {
    const row = box(document.createElement('div'), 0, 0, 400, 30);
    const onDrop = vi.fn();
    cleanups.push(registerDropTarget(row, { kind: 'commit', id: 'row' }, ['ref'], onDrop, () => false));
    press(branch, 200, 200);
    move(100, 15);
    expect(row.classList.contains('gitsu-drop-target-accept')).toBe(false);
    expect(document.body.classList.contains('dnd-invalid')).toBe(true);
    up(100, 15);
    expect(onDrop).not.toHaveBeenCalled();
    expect(document.body.classList.contains('dnd-invalid')).toBe(false);
  });

  it('cancels on Escape and when the button was released outside the window', () => {
    const row = box(document.createElement('div'), 0, 0, 400, 30);
    const onDrop = vi.fn();
    cleanups.push(registerDropTarget(row, { kind: 'commit', id: 'row' }, ['ref'], onDrop));

    press(branch, 200, 200);
    move(100, 15);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(dragging()).toBe(false);
    up(100, 15);
    expect(onDrop).not.toHaveBeenCalled();

    press(branch, 200, 200);
    move(100, 15);
    move(100, 15, 0);
    expect(dragging()).toBe(false);
    expect(document.querySelector('.dnd-ghost')).toBeNull();
    expect(row.classList.contains('gitsu-drop-target-accept')).toBe(false);
  });
});
