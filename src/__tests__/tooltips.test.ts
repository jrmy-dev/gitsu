import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initTooltips } from '../utils/tooltips';

let dispose: () => void = () => {};
/** MutationObserver callbacks run as microtasks. */
const flush = () => Promise.resolve();

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  dispose = initTooltips();
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function button(html: string): HTMLButtonElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host.querySelector('button')!;
}

function hover(el: Element) {
  el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 1, clientY: 1 }));
}

describe('tooltip manager', () => {
  it('moves a title to data-tip and names an icon-only button', async () => {
    const b = button('<button title="Close panel"><svg></svg></button>');
    await flush();
    expect(b.hasAttribute('title')).toBe(false);
    expect(b.getAttribute('data-tip')).toBe('Close panel');
    expect(b.getAttribute('aria-label')).toBe('Close panel');
  });

  it('describes a button that has its own text', async () => {
    const b = button('<button title="Fetch, then merge the upstream">Pull</button>');
    await flush();
    expect(b.getAttribute('aria-label')).toBeNull();
    expect(b.getAttribute('aria-description')).toBe('Fetch, then merge the upstream');
  });

  it('shows one role=tooltip after 400 ms of hover, linked by aria-describedby, and Escape hides it', async () => {
    const b = button('<button data-tip="Stage all">S</button>');
    await flush();
    hover(b);
    vi.advanceTimersByTime(16);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    vi.advanceTimersByTime(400);
    const tips = document.querySelectorAll('[role="tooltip"]');
    expect(tips).toHaveLength(1);
    expect(tips[0]!.textContent).toBe('Stage all');
    expect(b.getAttribute('aria-describedby')).toBe(tips[0]!.id);

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const below = vi.fn();
    document.body.addEventListener('keydown', below);
    b.dispatchEvent(esc);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(b.hasAttribute('aria-describedby')).toBe(false);
    // The dialog under the tooltip does not see this Escape.
    expect(below).not.toHaveBeenCalled();
  });

  it('does not describe a control twice, nor one focus cannot reach', async () => {
    // Its title became its aria-description: the tooltip would repeat it.
    const described = button('<button title="Fetch, then merge the upstream">Pull</button>');
    await flush();
    hover(described);
    vi.advanceTimersByTime(420);
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    expect(described.hasAttribute('aria-describedby')).toBe(false);
    document.dispatchEvent(new Event('pointerdown'));

    // An icon button named by its title.
    const named = button('<button title="Close panel"><svg></svg></button>');
    await flush();
    hover(named);
    vi.advanceTimersByTime(420);
    expect(named.hasAttribute('aria-describedby')).toBe(false);
    document.dispatchEvent(new Event('pointerdown'));

    // A plain span: no reader reaches it by focus.
    const host = document.createElement('div');
    host.innerHTML = '<span data-tip="3 to push · 1 to pull">↑3 ↓1</span>';
    document.body.appendChild(host);
    const span = host.querySelector('span')!;
    hover(span);
    vi.advanceTimersByTime(420);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('3 to push · 1 to pull');
    expect(span.hasAttribute('aria-describedby')).toBe(false);
  });

  it('shows at once on keyboard focus', async () => {
    const b = button('<button title="Open settings">Settings</button>');
    await flush();
    const matches = vi.spyOn(b, 'matches').mockImplementation(sel => sel === ':focus-visible');
    b.focus();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Open settings');
    b.blur();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    matches.mockRestore();
  });

  it('migrates a later title change again and drops a removed one', async () => {
    const b = button('<button title="First"><svg></svg></button>');
    await flush();
    b.setAttribute('title', 'Second');
    await flush();
    expect(b.hasAttribute('title')).toBe(false);
    expect(b.getAttribute('data-tip')).toBe('Second');
    expect(b.getAttribute('aria-label')).toBe('Second');
    b.removeAttribute('title');
    expect(b.hasAttribute('data-tip')).toBe(false);
    expect(b.hasAttribute('aria-label')).toBe(false);
  });

  it('keeps the name of a labelled field and describes it instead', async () => {
    const host = document.createElement('div');
    host.innerHTML = '<label for="f">Remote URL</label><input id="f" title="https or ssh">';
    document.body.appendChild(host);
    await flush();
    const input = host.querySelector('input')!;
    expect(input.hasAttribute('aria-label')).toBe(false);
    expect(input.getAttribute('aria-description')).toBe('https or ssh');
  });

  it('migrates a title inside a toolbar button wrapper too', async () => {
    const b = button('<div class="toolbar-btn-wrap"><button title="Push">P</button></div>');
    await flush();
    expect(b.hasAttribute('title')).toBe(false);
    expect(b.getAttribute('data-tip')).toBe('Push');
  });

  it('shows further data-tip lines as reasons and the data-tip-kbd shortcut', () => {
    const host = document.createElement('div');
    host.innerHTML = '<div class="toolbar-btn-wrap" data-tip="Pull\nHEAD is detached"><button>P</button></div>'
      + '<div class="toolbar-btn-wrap" data-tip="Fetch" data-tip-kbd="Ctrl+Shift+F"><button>F</button></div>';
    document.body.appendChild(host);
    const [pull, fetch] = host.querySelectorAll('button');
    hover(pull!);
    vi.advanceTimersByTime(420);
    let tip = document.querySelector('[role="tooltip"]')!;
    expect(tip.querySelector('.toolbar-tooltip-reason')?.textContent).toBe('HEAD is detached');
    expect(tip.textContent).toBe('PullHEAD is detached');
    expect(tip.querySelector('.tooltip-kbd')).toBeNull();

    document.dispatchEvent(new Event('pointerdown'));
    hover(fetch!);
    vi.advanceTimersByTime(420);
    tip = document.querySelector('[role="tooltip"]')!;
    expect(tip.querySelector('.tooltip-kbd')?.textContent).toBe('Ctrl+Shift+F');
    expect(tip.querySelector('.toolbar-tooltip-reason')).toBeNull();
  });

  it('skips a data-tip-truncated label that is not cut off', () => {
    const host = document.createElement('div');
    host.innerHTML = '<span data-tip="feat: short subject" data-tip-truncated>feat: short subject</span>';
    document.body.appendChild(host);
    const label = host.querySelector('span')!;
    hover(label);
    vi.advanceTimersByTime(420);
    // jsdom lays nothing out: scrollWidth and clientWidth are both 0, so the label fits.
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 300 });
    Object.defineProperty(label, 'clientWidth', { configurable: true, value: 120 });
    document.dispatchEvent(new Event('pointerdown'));
    hover(label);
    vi.advanceTimersByTime(420);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('feat: short subject');
  });

  it('shows nothing while a button is held (a press or a drag) and hides on dragstart', async () => {
    const b = button('<button title="Drag me">D</button>');
    await flush();
    b.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 1, clientY: 1, buttons: 1 }));
    vi.advanceTimersByTime(420);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    hover(b);
    vi.advanceTimersByTime(420);
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    b.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });
});
