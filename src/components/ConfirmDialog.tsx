import { createSignal, Show, createContext, useContext, createEffect, onCleanup } from 'solid-js';
import type { ParentProps } from 'solid-js';

interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  dangerConfirm?: boolean;
}

interface ConfirmContextValue {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

const ConfirmContext = createContext<ConfirmContextValue>();

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export function ConfirmProvider(props: ParentProps) {
  const [pending, setPending] = createSignal<PendingConfirm | null>(null);

  const confirm = (opts: ConfirmOptions): Promise<boolean> => {
    if (pending()) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      setPending({ ...opts, resolve });
    });
  };

  const handleConfirm = () => {
    pending()?.resolve(true);
    setPending(null);
  };

  const handleCancel = () => {
    pending()?.resolve(false);
    setPending(null);
  };

  createEffect(() => {
    if (!pending()) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCancel();
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });

  return (
    <ConfirmContext.Provider value={{ confirm }}>
      {props.children}
      <Show when={pending()}>
        {(p) => (
          <div
            style={{
              position: 'fixed', inset: 0, 'z-index': 9000,
              background: 'oklch(0 0 0 / 0.6)',
              display: 'flex', 'align-items': 'center', 'justify-content': 'center',
            }}
            onClick={handleCancel}
          >
            <div
              style={{
                background: 'var(--bg-2)', border: '1px solid var(--border-strong)',
                'border-radius': '8px', padding: '24px', 'max-width': '380px', width: '100%',
                'box-shadow': 'var(--shadow-pop)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <h3 style={{ margin: '0 0 8px', 'font-size': '14px', 'font-weight': 600, color: 'var(--fg)' }}>
                {p().title}
              </h3>
              <p style={{ margin: '0 0 20px', 'font-size': '12px', color: 'var(--fg-3)', 'line-height': '1.5' }}>
                {p().message}
              </p>
              <div style={{ display: 'flex', gap: '8px', 'justify-content': 'flex-end' }}>
                <button
                  onClick={handleCancel}
                  style={{
                    padding: '6px 14px', background: 'var(--bg-2)', border: '1px solid var(--border-strong)',
                    'border-radius': '4px', color: 'var(--fg-2)', 'font-size': '12px', cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirm}
                  style={{
                    padding: '6px 14px',
                    background: p().dangerConfirm ? 'var(--color-danger, #991b1b)' : 'var(--accent)',
                    border: 'none', 'border-radius': '4px', color: 'white',
                    'font-size': '12px', cursor: 'pointer', 'font-weight': 500,
                  }}
                >
                  {p().confirmLabel ?? 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmContextValue {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside ConfirmProvider');
  return ctx;
}
