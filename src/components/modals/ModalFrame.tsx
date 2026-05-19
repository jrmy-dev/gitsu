import { onMount, onCleanup, type JSX } from 'solid-js';
import { closeModal } from '../../stores/appStore';

interface ModalFrameProps {
  title:    string;
  subtitle?: string;
  icon?:    JSX.Element;
  width:    number | string;
  footer?:  JSX.Element;
  onClose?: () => void;
  children: JSX.Element;
}

export function ModalFrame(props: ModalFrameProps) {
  function handleClose() {
    props.onClose?.();
    closeModal();
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) handleClose();
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') handleClose();
  }

  onMount(() => window.addEventListener('keydown', handleKeyDown));
  onCleanup(() => window.removeEventListener('keydown', handleKeyDown));

  const w = typeof props.width === 'number' ? `${props.width}px` : props.width;

  return (
    <div class="modal-backdrop" onClick={handleBackdropClick}>
      <div
        class="modal-frame gitsu-fadein"
        style={`width: ${w}; max-height: 82vh`}
        onClick={e => e.stopPropagation()}
      >
        <div class="modal-header">
          <div class="modal-header-left">
            {props.icon && <span class="modal-icon">{props.icon}</span>}
            <div>
              <div class="modal-title">{props.title}</div>
              {props.subtitle && <div class="modal-subtitle">{props.subtitle}</div>}
            </div>
          </div>
          <button class="modal-close-btn" onClick={handleClose} aria-label="Close">×</button>
        </div>

        <div class="modal-body">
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
