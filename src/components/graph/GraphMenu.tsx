import { createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { focusFirstMenuItem, handleMenuKey } from '../../utils/a11y';

interface MenuShellProps {
  x:        number;
  y:        number;
  onClose:  () => void;
  children: JSX.Element;
}

/** Fixed-position context menu that stays inside the viewport and closes on Escape / outside click. */
export function MenuShell(props: MenuShellProps) {
  let el!: HTMLDivElement;
  const [pos, setPos] = createSignal({ left: props.x, top: props.y });
  const opener = document.activeElement as HTMLElement | null;
  onCleanup(() => {
    const active = document.activeElement;
    if (opener?.isConnected && (!active || active === document.body || el?.contains(active))) opener.focus({ preventScroll: true });
  });

  onMount(() => {
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(props.x, window.innerWidth - r.width - 4)),
      top:  Math.max(4, Math.min(props.y, window.innerHeight - r.height - 4)),
    });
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
      <div ref={el} class="gmenu" role="menu" style={`left:${pos().left}px;top:${pos().top}px`} onContextMenu={(e) => e.preventDefault()}>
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

export function MenuItem(props: { label: string; hint?: string; onClick: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; title?: string }) {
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
      <Show when={props.hint}><span class="gmenu-hint">{props.hint}</span></Show>
    </button>
  );
}

export function MenuSep() {
  return <div class="gmenu-sep" />;
}
