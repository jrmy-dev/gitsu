// h / l move the keyboard focus between the sidebar, the commit graph and the panels on its
// right (diff file list, staging lists), like moving left / right between panes.
import { isDialogOpen } from './components/ConfirmDialog';
import { activeModal } from './stores/appStore';

function focusFirst(selectors: string[]): boolean {
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.offsetParent !== null) {
      el.focus();
      return true;
    }
  }
  return false;
}

export function focusGraph(): boolean {
  return focusFirst(['.graph-container']);
}

export function focusSidebar(): boolean {
  return focusFirst(['.sidebar [data-nav][tabindex="0"]', '.sidebar [data-nav]']);
}

/** The diff panel's file list when a diff is open, else the staging lists. */
export function focusRightPanel(): boolean {
  return focusFirst([
    '.diff-viewer .dv-file.active',
    '.diff-viewer .dv-file',
    '.staging-panel .wt-row .file-row-check',
    '.staging-panel .wt-row',
  ]);
}

function isTyping(el: Element | null): boolean {
  const t = el as HTMLElement | null;
  if (!t) return false;
  return t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox'
    || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

/** Plain h / l pressed outside the graph (which handles its own keys through the registry). */
export function onPanelNavKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const key = e.key.toLowerCase();
  if (key !== 'h' && key !== 'l') return;
  const active = document.activeElement;
  if (isTyping(active) || activeModal() || isDialogOpen() || active?.closest('.graph-container, .xterm, .cm-editor, [role="menu"]')) return;
  const inSidebar = !!active?.closest('.sidebar');
  const inRight = !!active?.closest('.diff-viewer, .staging-panel');
  if ((inSidebar && key === 'l') || (inRight && key === 'h')) {
    if (focusGraph()) e.preventDefault();
  }
}

let installed = false;

export function installPanelNav(): void {
  if (installed) return;
  installed = true;
  document.addEventListener('keydown', onPanelNavKey);
}
