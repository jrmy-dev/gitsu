import { onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { focusFirstMenuItem, handleMenuKey } from '../../utils/a11y';
import { fitMenu } from '../../utils/menuPlacement';

interface MenuShellProps {
  x:        number;
  y:        number;
  onClose:  () => void;
  children: JSX.Element;
}

/** Fixed-position context menu that stays inside the viewport and closes on Escape / outside click. */
export function MenuShell(props: MenuShellProps) {
  let el!: HTMLDivElement;
  const opener = document.activeElement as HTMLElement | null;
  onCleanup(() => {
    const active = document.activeElement;
    if (opener?.isConnected && (!active || active === document.body || el?.contains(active))) opener.focus({ preventScroll: true });
  });

  onMount(() => {
    fitMenu(el, props.x, props.y);
    // Content can change after mount (remotes load, sections expand): keep it inside the window.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => fitMenu(el, props.x, props.y));
    ro?.observe(el);
    onCleanup(() => ro?.disconnect());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); props.onClose(); }
      else if (e.key === 'Tab') { e.preventDefault(); props.onClose(); }
      else handleMenuKey(e, el);
    };
    focusFirstMenuItem(el);
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  return (
    <Portal>
      <div class="gmenu-backdrop" onMouseDown={props.onClose} onContextMenu={(e) => { e.preventDefault(); props.onClose(); }} />
      <div ref={el} class="gmenu" role="menu" style={`left:${props.x}px;top:${props.y}px`} onContextMenu={(e) => e.preventDefault()}>
        {props.children}
      </div>
    </Portal>
  );
}

export function MenuHeader(props: { kind: string; title: string; sub?: string }) {
  return (
    <div class="gmenu-header">
      <div class="gmenu-kind">{props.kind}</div>
      <div class="gmenu-title" title={props.title}>{props.title}</div>
      <Show when={props.sub}><div class="gmenu-sub" title={props.sub}>{props.sub}</div></Show>
    </div>
  );
}

export function MenuItem(props: { label: string; hint?: string; onClick: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; title?: string; shortReason?: string; hideReason?: boolean }) {
  return (
    <button
      class="gmenu-item"
      classList={{ danger: props.danger, checkable: props.checked !== undefined }}
      role={props.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={props.checked}
      disabled={props.disabled}
      title={props.title}
      onClick={() => props.onClick()}
    >
      <Show when={props.checked !== undefined}><span class="gmenu-check" aria-hidden="true">{props.checked ? '✓' : ''}</span></Show>
      <span class="gmenu-label">{props.label}</span>
      <Show when={props.hint ?? (props.disabled && !props.hideReason ? props.shortReason ?? props.title : undefined)}>
        {(hint) => <span class="gmenu-hint" classList={{ reason: !props.hint }} title={hint()}>{hint()}</span>}
      </Show>
    </button>
  );
}

export function MenuSep() {
  return <div class="gmenu-sep" />;
}

/** Labelled group heading inside a long menu. */
export function MenuSection(props: { label: string }) {
  return <div class="gmenu-section" role="presentation">{props.label}</div>;
}

/** One explanation shared by the disabled rows of a group, instead of the same line under each. */
export function MenuNote(props: { text: string }) {
  return <div class="gmenu-note" role="presentation">{props.text}</div>;
}
