/**
 * Exit motion for floating surfaces without touching the components that own them.
 * When Solid removes a dialog, menu or popover, a detached copy is put back for a moment
 * so polish.css can fade it out. The copy is inert (no focus, no pointer events, hidden
 * from assistive tech) and always removed after GHOST_MS, so it never blocks the UI.
 */
import { motionReduced } from './motion';

export const EXIT_SELECTOR = '.modal-backdrop, .confirm-backdrop, .palette-backdrop, .gmenu, .wt-menu, .sb-ctx-menu, .bsw-pop, .pr-slideover';
const GHOST_MS = 200;
/** Surfaces positioned against their container, not the window: their copy goes back into the parent they left. */
const IN_PLACE_SELECTOR = '.pr-slideover';

/** The removed node itself, or a Portal container whose direct child is a surface. */
function isSurface(node: Node): node is HTMLElement {
  if (!(node instanceof HTMLElement) || node.classList.contains('motion-ghost')) return false;
  if (node.matches(EXIT_SELECTOR)) return true;
  for (const child of node.children) if (child.matches(EXIT_SELECTOR)) return true;
  return false;
}

function ghost(node: HTMLElement, parent: Node) {
  node.classList.add('motion-ghost');
  node.setAttribute('inert', '');
  node.setAttribute('aria-hidden', 'true');
  // Focus traps look for the topmost aria-modal dialog: the copy must not count.
  for (const el of [node, ...node.querySelectorAll('[aria-modal]')]) el.removeAttribute('aria-modal');
  const host = node.matches(IN_PLACE_SELECTOR) && parent.isConnected ? parent : document.body;
  host.appendChild(node);
  setTimeout(() => node.remove(), GHOST_MS);
}

export function startExitMotion(root: Node = document.body): () => void {
  const observer = new MutationObserver((records) => {
    if (motionReduced()) return;
    for (const record of records) {
      for (const node of record.removedNodes) {
        // Moved nodes (reordered by Solid) are connected again by the time this runs.
        if (!node.isConnected && isSurface(node)) ghost(node, record.target);
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
