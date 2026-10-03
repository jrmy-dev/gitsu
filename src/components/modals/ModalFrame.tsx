import { onMount, onCleanup, type JSX } from 'solid-js';
import { closeModal } from '../../stores/appStore';
import { isEditableTarget } from '../../shortcuts';

interface ModalFrameProps {
  title:    string;
  subtitle?: string;
  icon?:    JSX.Element;
  width:    number | string;
  footer?:  JSX.Element;
  onClose?: () => void;
  /** Called on Enter in a single-line field, or Ctrl/⌘+Enter in a textarea. */
  onSubmit?: () => void;
  /** While true, Escape / backdrop / × don't close the modal (an operation is running). */
  busy?: boolean;
  children: JSX.Element;
}

const FOCUSABLE = 'input:not([type=hidden]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), select:not([disabled])';

export function ModalFrame(props: ModalFrameProps) {
  let bodyRef: HTMLDivElement | undefined;

  function handleClose() {
    if (props.busy) return;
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
    // Native `autofocus` is unreliable for nodes inserted after page load.
    queueMicrotask(() => {
      const el = bodyRef?.querySelector<HTMLElement>('[autofocus]') ?? bodyRef?.querySelector<HTMLElement>(FOCUSABLE);
      el?.focus();
      if (el instanceof HTMLInputElement && el.type === 'text') el.select();
    });
  });
  onCleanup(() => window.removeEventListener('keydown', handleKeyDown));

  const w = typeof props.width === 'number' ? `${props.width}px` : props.width;

  return (
    <div class="modal-backdrop" onClick={handleBackdropClick}>
      <div
        class="modal-frame gitsu-fadein"
        style={`width: ${w}; max-width: calc(100vw - 32px); max-height: 82vh`}
        onClick={e => e.stopPropagation()}
        onKeyDown={handleFrameKeyDown}
      >
        <div class="modal-header">
          <div class="modal-header-left">
            {props.icon && <span class="modal-icon">{props.icon}</span>}
            <div>
              <div class="modal-title">{props.title}</div>
              {props.subtitle && <div class="modal-subtitle">{props.subtitle}</div>}
            </div>
          </div>
          <button class="modal-close-btn" onClick={handleClose} aria-label="Close" disabled={props.busy}>×</button>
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
