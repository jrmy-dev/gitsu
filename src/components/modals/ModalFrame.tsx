import { onMount, onCleanup, createUniqueId, type JSX } from 'solid-js';
import { closeModal } from '../../stores/appStore';
import { isEditableTarget } from '../../shortcuts';
import { setupDialogFocus } from '../../utils/a11y';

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

export function ModalFrame(props: ModalFrameProps) {
  let bodyRef: HTMLDivElement | undefined;
  let frameRef: HTMLDivElement | undefined;
  const titleId = createUniqueId();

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
    // Native `autofocus` is unreliable for nodes inserted after page load; body fields
    // win over footer buttons, which win over the frame itself.
    if (frameRef) onCleanup(setupDialogFocus(frameRef, () => bodyRef?.querySelector<HTMLElement>('[autofocus]')));
  });
  onCleanup(() => window.removeEventListener('keydown', handleKeyDown));

  const w = typeof props.width === 'number' ? `${props.width}px` : props.width;

  return (
    <div class="modal-backdrop" onClick={handleBackdropClick}>
      <div
        ref={frameRef}
        class="modal-frame gitsu-fadein"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={`width: ${w}; max-width: calc(100vw - 32px); max-height: 82vh`}
        onClick={e => e.stopPropagation()}
        onKeyDown={handleFrameKeyDown}
      >
        <div class="modal-header">
          <div class="modal-header-left">
            {props.icon && <span class="modal-icon">{props.icon}</span>}
            <div>
              <div class="modal-title" id={titleId}>{props.title}</div>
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
