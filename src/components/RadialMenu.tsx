import { Show, For } from 'solid-js';
import { dragging, dragPointer, dragActions, endDrag } from '../stores/dragStore';
import { dispatchRadialAction } from '../dnd';

export function RadialMenu() {
  const RADIUS = 84;
  const visible = () => dragging() === 'menu';
  const actions = () => dragActions();
  const center  = () => dragPointer();

  function chipPosition(index: number, total: number) {
    const startAngle = -180;
    const step = total > 1 ? 180 / (total - 1) : 0;
    const angleDeg = startAngle + index * step;
    const rad = angleDeg * Math.PI / 180;
    return {
      x: center().x + RADIUS * Math.cos(rad),
      y: center().y + RADIUS * Math.sin(rad),
    };
  }

  return (
    <Show when={visible()}>
      <div class="radial-backdrop" onClick={() => endDrag()} />
      <For each={actions()}>
        {(action, i) => {
          const pos = () => chipPosition(i(), actions().length);
          return (
            <button
              class="radial-chip"
              classList={{ danger: !!action.danger }}
              style={`position:fixed;left:${pos().x}px;top:${pos().y}px;transform:translate(-50%,-50%)`}
              onClick={() => dispatchRadialAction(action.action)}
            >
              {action.label}
            </button>
          );
        }}
      </For>
    </Show>
  );
}
