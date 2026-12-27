import { onMount, onCleanup, createUniqueId, type JSX } from 'solid-js';
import { closeModal } from '../../stores/appStore';
import { isEditableTarget } from '../../shortcuts';
import { setupDialogFocus } from '../../utils/a11y';
import { Icon } from '../../icons';
import { withShas } from '../ConfirmDialog';

/** Standard dialog widths: callers pass a size name or a legacy pixel width, which snaps to the nearest standard. */
const SIZES = { sm: 460, md: 560, lg: 720 } as const;

export function modalWidth(width: number | string): string {
  if (typeof width === 'string') return width in SIZES ? `${SIZES[width as keyof typeof SIZES]}px` : width;
  if (width <= 500) return `${SIZES.sm}px`;
  if (width <= 600) return `${SIZES.md}px`;
  if (width <= 760) return `${SIZES.lg}px`;
  return `${width}px`;
}

interface ModalFrameProps {
  title:    string;
  subtitle?: string;
  icon?:    JSX.Element;
  width:    number | string | 'sm' | 'md' | 'lg';
  footer?:  JSX.Element;
  onClose?: () => void;
  /** Called on Enter in a single-line field, or Ctrl/⌘+Enter in a textarea. */
  onSubmit?: () => void;
  /** While true, Escape / backdrop / × don't close the modal (an operation is running). */
  busy?: boolean;
  /** Pins the frame near the top instead of centring it, for dialogs whose height changes with their content. */
  anchorTop?: boolean;
  /** Asked before Escape / backdrop / × close the frame; false keeps it open (unsaved changes). */
  beforeClose?: () => boolean | Promise<boolean>;
  children: JSX.Element;
}

export function ModalFrame(props: ModalFrameProps) {
  let bodyRef: HTMLDivElement | undefined;
  let frameRef: HTMLDivElement | undefined;
  const titleId = createUniqueId();
  const subId = createUniqueId();

  async function handleClose() {
    if (props.busy) return;
    if (props.beforeClose && !(await props.beforeClose())) return;
    props.onClose?.();
    closeModal();
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) handleClose();
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented) handleClose();
  }

  function handleFrameKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || !props.onSubmit || e.isComposing || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    const isTextarea = tag === 'TEXTAREA';
    if (isTextarea ? !(e.ctrlKey || e.metaKey) : !(tag === 'INPUT' && isEditableTarget(target))) return;
    e.preventDefault();
    props.onSubmit();
  }

  onMount(() => {
    window.addEventListener('keydown', handleKeyDown);
    // Native `autofocus` is unreliable for nodes inserted after page load; body fields
    // win over footer buttons, which win over the frame itself.
    if (frameRef) onCleanup(setupDialogFocus(frameRef, () => bodyRef?.querySelector<HTMLElement>('[autofocus]')));
  });
  onCleanup(() => window.removeEventListener('keydown', handleKeyDown));

  const w = modalWidth(props.width);

  return (
    <div class="modal-backdrop" classList={{ 'modal-backdrop-top': !!props.anchorTop }} onClick={handleBackdropClick}>
      <div
        ref={frameRef}
        class="modal-frame gitsu-fadein"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={props.subtitle ? subId : undefined}
        // Height caps live in forms.css; an inline value would outrank them.
        style={`width: ${w}; max-width: calc(100vw - 32px)`}
        onClick={e => e.stopPropagation()}
        onKeyDown={handleFrameKeyDown}
      >
        <div class="modal-header">
          <div class="modal-header-left">
            {props.icon && <span class="modal-icon">{props.icon}</span>}
            <div>
              <h2 class="modal-title" id={titleId}>{props.title}</h2>
              {props.subtitle && <div class="modal-subtitle" id={subId}>{withShas(props.subtitle)}</div>}
            </div>
          </div>
          <button class="modal-close-btn" onClick={handleClose} aria-label="Close" disabled={props.busy}>{Icon.cross(14)}</button>
        </div>

        <div class="modal-body" ref={bodyRef}>
          {props.children}
        </div>

        {props.footer && (
          <div class="modal-footer">
            {props.footer}
          </div>
        )}
      </div>
    </div>
  );
}
