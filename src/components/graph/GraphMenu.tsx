import { createSignal, createUniqueId, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { focusFirstMenuItem, handleMenuKey } from '../../utils/a11y';
import { fitMenu } from '../../utils/menuPlacement';
import { Icon } from '../../icons';

interface MenuShellProps {
  x:        number;
  y:        number;
  onClose:  () => void;
  /** Accessible name of a menu without a MenuHeader (a header names the menu itself). */
  label?:   string;
  /** Position from the rendered menu (its measured size), in place of x / y; still kept inside the window. */
  place?:   (menu: HTMLDivElement) => { x: number; y: number };
  children: JSX.Element;
}

/** Fixed-position context menu that stays inside the viewport and closes on Escape / outside click. */
export function MenuShell(props: MenuShellProps) {
  let el!: HTMLDivElement;
  const opener = document.activeElement as HTMLElement | null;
  onCleanup(() => {
    const active = document.activeElement;
    // A submenu row clicked last leaves the focus in that submenu's own .gmenu, outside `el`.
    if (opener?.isConnected && (!active || active === document.body || el?.contains(active) || active.closest('.gmenu-submenu'))) opener.focus({ preventScroll: true });
  });

  onMount(() => {
    const fit = () => { const p = props.place?.(el) ?? { x: props.x, y: props.y }; fitMenu(el, p.x, p.y); };
    fit();
    // Content can change after mount (remotes load, sections expand): keep it inside the window.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    ro?.observe(el);
    onCleanup(() => ro?.disconnect());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { e.preventDefault(); props.onClose(); }
      // An open submenu handles its own keys (arrows inside it, Left/Escape back to its row).
      else if ((e.target as Element | null)?.closest?.('.gmenu-submenu')) return;
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); props.onClose(); }
      else handleMenuKey(e, el);
    };
    // The header already names the object ("Branch feature/pricing"): it names the menu too.
    const header = props.label ? null : el.querySelector<HTMLElement>('.gmenu-header');
    if (header) {
      header.id ||= createUniqueId();
      el.setAttribute('aria-labelledby', header.id);
    }
    focusFirstMenuItem(el);
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  return (
    <Portal>
      <div class="gmenu-backdrop" onMouseDown={props.onClose} onContextMenu={(e) => { e.preventDefault(); props.onClose(); }} />
      <div ref={el} class="gmenu" role="menu" aria-label={props.label} style={`left:${props.x}px;top:${props.y}px`} onContextMenu={(e) => e.preventDefault()}>
        {props.children}
      </div>
    </Portal>
  );
}

export function MenuHeader(props: { kind?: string; title: string; sub?: string }) {
  return (
    <div class="gmenu-header">
      <Show when={props.kind}><div class="gmenu-kind">{props.kind}</div></Show>
      <div class="gmenu-title" title={props.title}>{props.title}</div>
      <Show when={props.sub}><div class="gmenu-sub" title={props.sub}>{props.sub}</div></Show>
    </div>
  );
}

/** Row-sized wordings (28 characters at most, so a 400px menu never cuts them) of the long reasons menus share. */
const SHORT_REASONS: [RegExp, string][] = [
  [/^No upstream branch/, 'No upstream'],
  [/ is not on GitHub, GitLab or Bitbucket/, 'Not on a hosting service'],
  [/^No GitHub, GitLab or Bitbucket remote/, 'No hosting remote'],
  [/^Checked out: /, 'Checked out'],
  [/^Delete: switch to another branch/, 'Checked out'],
  [/^Only commits of the current branch|does not contain this commit/, 'Not on this branch'],
  [/^The parent is a merge commit/, 'Parent is a merge commit'],
  [/^Merge commit in range/, 'Merge commit in range'],
  [/^Split needs a diff panel/, 'Needs a wider panel'],
  [/^Merge commits cannot be rewritten/, 'Merge commit'],
  [/^No branch is checked out/, 'Detached HEAD'],
  [/^This is the current commit/, 'Already the current commit'],
  [/^Has commits not on /, 'Diverged from upstream'],
  [/^Up to date with /, 'Up to date'],
  [/^Ahead of /, 'Ahead of upstream'],
  // Detached HEAD: there is no branch to be "already on".
  [/^HEAD already contains/, 'Already in HEAD'],
  [/already contains (these|this) commit/, 'Already on this branch'],
  [/newest commit of the branch/, 'Already the newest'],
  [/already the recorded one/, 'Already recorded'],
  [/No local changes to discard/, 'No local changes'],
  [/no commits of its own to replay/, 'Nothing to replay'],
];

/** The short form shown on a disabled row; the full sentence stays in the tooltip. */
export function shortReason(full: string | undefined): string | undefined {
  if (!full) return undefined;
  return SHORT_REASONS.find(([re]) => re.test(full))?.[1] ?? full;
}

// Acronyms and ref names keep their case ("HEAD already contains…").
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
/** "Move down", "Move down and fixup", "Reword, edit and drop": sentence case, the first action leads. */
const joinAnd = (actions: readonly string[]) => {
  const [first, ...rest] = actions.map((a, i) => (i ? lowerFirst(a) : a));
  return rest.length ? `${[first, ...rest.slice(0, -1)].join(', ')} and ${rest[rest.length - 1]}` : first ?? '';
};

/** A note standing for hidden rows names them first: "Move up: already the newest", never a bare reason under rows that work. */
export function actionNote(actions: readonly string[], reason: string): string {
  return `${joinAnd(actions)}: ${lowerFirst(shortReason(reason) ?? reason)}`;
}

/** Delay before a hovered submenu row opens or a left one closes: crossing a row on the way down opens nothing. */
const SUBMENU_DELAY = 150;

/** The open submenu's .gmenu, beside its row: flipped to the left / shifted up when it would leave the window. */
function Submenu(props: { row: HTMLElement; id: string; onClose: (refocus: boolean) => void; onPointer: (inside: boolean) => void; children: JSX.Element }) {
  let el!: HTMLDivElement;
  onMount(() => {
    const place = () => {
      const r = props.row.getBoundingClientRect();
      const w = el.getBoundingClientRect().width;
      const x = r.right + w + 8 > window.innerWidth ? r.left - w : r.right;
      fitMenu(el, x, r.top - 4);
    };
    place();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    ro?.observe(el);
    // Window capture, like the parent menu (which skips keys from inside a submenu): no other Escape listener runs first.
    const onKey = (e: KeyboardEvent) => {
      if (!el.contains(e.target as Node)) return;
      if (e.key === 'ArrowLeft' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); props.onClose(true); }
      else if (handleMenuKey(e, el)) e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => { ro?.disconnect(); window.removeEventListener('keydown', onKey, true); });
  });
  return (
    <Portal>
      <div ref={el} id={props.id} class="gmenu gmenu-submenu" role="menu" aria-label={props.row.querySelector('.gmenu-label')?.textContent ?? undefined}
        style={`left:${props.row.getBoundingClientRect().right}px;top:${props.row.getBoundingClientRect().top}px`}
        onMouseEnter={() => props.onPointer(true)} onMouseLeave={() => props.onPointer(false)} onContextMenu={(e) => e.preventDefault()}>
        {props.children}
      </div>
    </Portal>
  );
}

/** A row that opens a nested menu (APG menu pattern): hover, Right arrow, Enter or Space open it; Left or Escape return. */
/** `itemClass`: the row class of the host menu (the sidebar's menu has its own rows). */
export function SubmenuItem(props: { label: string; itemClass?: string; children: JSX.Element }) {
  let row!: HTMLButtonElement;
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = (fn: () => void) => { clearTimeout(timer); timer = setTimeout(fn, SUBMENU_DELAY); };
  onCleanup(() => clearTimeout(timer));
  const show = (focusFirst: boolean) => {
    clearTimeout(timer);
    setOpen(true);
    if (focusFirst) queueMicrotask(() => { const sub = document.getElementById(id); if (sub) focusFirstMenuItem(sub); });
  };
  const close = (refocus: boolean) => {
    clearTimeout(timer);
    setOpen(false);
    if (refocus) row.focus({ preventScroll: true });
  };
  // Pointing at or arrowing to another row of the parent menu closes this submenu, as in native menus.
  const elsewhere = (e: Event) => open() && !row.contains(e.target as Node);
  const onParentHover = (e: Event) => { if (elsewhere(e)) later(() => close(false)); };
  const onParentFocus = (e: Event) => { if (elsewhere(e)) close(false); };
  onMount(() => {
    const parent = row.closest('[role="menu"]');
    parent?.addEventListener('mouseover', onParentHover);
    parent?.addEventListener('focusin', onParentFocus);
    onCleanup(() => { parent?.removeEventListener('mouseover', onParentHover); parent?.removeEventListener('focusin', onParentFocus); });
  });
  return (
    <>
      <button
        ref={row}
        class={`${props.itemClass ?? 'gmenu-item'} gmenu-subrow`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={open() ? id : undefined}
        onMouseEnter={() => later(() => show(false))}
        onMouseLeave={() => { if (!open()) clearTimeout(timer); }}
        // detail 0 = Enter or Space: the keyboard lands in the submenu; a pointer click only opens it.
        onClick={(e) => (open() && e.detail !== 0 ? close(false) : show(e.detail === 0))}
        onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); show(true); } }}
      >
        <span class="gmenu-label">{props.label}</span>
        <span class="gmenu-chevron" aria-hidden="true">{Icon.chev(10, 'right')}</span>
      </button>
      <Show when={open()}>
        <Submenu row={row} id={id} onClose={close} onPointer={(inside) => (inside ? clearTimeout(timer) : later(() => close(false)))}>
          {props.children}
        </Submenu>
      </Show>
    </>
  );
}

/** `ariaLabel`: full name when the label leans on a heading above it ("This file…" under "Ignore and stop tracking"). */
export function MenuItem(props: { label: string; ariaLabel?: string; hint?: string; hintClass?: string; onClick: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; title?: string; shortReason?: string; hideReason?: boolean }) {
  const reasonId = createUniqueId();
  // The short reason sits on the row; the full one stays reachable as the description.
  const reason = () => (props.disabled && !props.hideReason ? props.shortReason ?? shortReason(props.title) : undefined);
  return (
    <button
      class="gmenu-item"
      classList={{ danger: props.danger, checkable: props.checked !== undefined }}
      role={props.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={props.checked}
      aria-label={props.ariaLabel}
      aria-describedby={props.disabled && props.title ? reasonId : undefined}
      // aria-disabled, not disabled: the arrows still reach the row and its reason (APG menu pattern).
      aria-disabled={props.disabled ? 'true' : undefined}
      title={props.title ?? reason()}
      onClick={() => { if (!props.disabled) props.onClick(); }}
    >
      <Show when={props.checked !== undefined}><span class="gmenu-check" aria-hidden="true">{props.checked ? Icon.check(12) : null}</span></Show>
      <span class="gmenu-label">{props.label}</span>
      {/* A disabled row explains itself instead of advertising a shortcut that does nothing ("Alt+↓" on a blocked move). */}
      <Show when={props.disabled ? reason() : props.hint}>
        {(hint) => <span class={`gmenu-hint${props.disabled ? ' reason' : props.hintClass ? ` ${props.hintClass}` : ''}`} title={props.disabled ? props.title ?? hint() : hint()}>{hint()}</span>}
      </Show>
      <Show when={props.disabled && props.title}>
        <span id={reasonId} hidden>{props.title}</span>
      </Show>
    </button>
  );
}

export function MenuSep() {
  return <div class="gmenu-sep" role="separator" />;
}

/** Labelled group heading inside a long menu. */
export function MenuSection(props: { label: string }) {
  return <div class="gmenu-section" role="presentation">{props.label}</div>;
}

/** One explanation shared by the disabled rows of a group, instead of the same line under each. */
export function MenuNote(props: { text: string }) {
  return <div class="gmenu-note" role="presentation">{props.text}</div>;
}
