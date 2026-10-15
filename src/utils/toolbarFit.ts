import { createSignal, onCleanup } from 'solid-js';

/**
 * Progressive toolbar overflow. Items carry a `tb-pN` class (N = 1 is hidden first); the
 * toolbar's `data-hide` attribute is the highest priority currently hidden (see layout.css) and
 * the same level decides which items the "…" menu lists, so nothing is duplicated or lost.
 *
 * The level is the smallest one at which the controls cluster (`.diff-toolbar-right`) no
 * longer wraps below the first child, measured on the real layout.
 */
export function createToolbarFit(maxLevel: number): { level: () => number; bind: (el: HTMLElement) => void; refit: () => void } {
  const [level, setLevel] = createSignal(0);
  let el: HTMLElement | undefined;
  let raf = 0;
  let ro: ResizeObserver | undefined;

  const wrapped = () => {
    const controls = el?.querySelector<HTMLElement>(':scope > .diff-toolbar-right');
    const first = el?.firstElementChild as HTMLElement | null | undefined;
    if (!controls || !first || first === controls) return false;
    return controls.getBoundingClientRect().top >= first.getBoundingClientRect().bottom;
  };

  const fit = () => {
    raf = 0;
    if (!el?.isConnected) return;
    for (let l = 0; l <= maxLevel; l++) {
      setLevel(l);
      if (!wrapped()) break;
    }
  };

  const refit = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(fit);
  };

  const bind = (node: HTMLElement) => {
    el = node;
    if (typeof ResizeObserver !== 'undefined') {
      ro?.disconnect();
      ro = new ResizeObserver(refit);
      ro.observe(node);
    }
    refit();
  };

  onCleanup(() => {
    if (raf) cancelAnimationFrame(raf);
    ro?.disconnect();
  });

  return { level, bind, refit };
}

/** Whether the item of priority `prio` is currently hidden from the bar (so listed in the menu). */
export const hiddenAt = (level: number, prio: number): boolean => level >= prio;
