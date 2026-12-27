import { For, Show } from 'solid-js';
import type { CommitType } from '../types';

// ── TypeBadge ─────────────────────────────────────────────────────────────────

interface TypeBadgeProps { type: CommitType }

// Only the two types a reader scans for get a colour; the rest stay in the row's muted text colour.
const TYPE_COLORS: Partial<Record<NonNullable<CommitType>, string>> = {
  feat: 'var(--added)',
  fix:  'var(--fix)',
};

// Solid components run once: the null check must stay reactive or a reused
// row whose type becomes null would read TYPE_COLORS[null].
export function TypeBadge(props: TypeBadgeProps) {
  return (
    <Show when={props.type}>
      {(type) => (
        <span
          class="type-badge"
          style={TYPE_COLORS[type()] ? `color:${TYPE_COLORS[type()]}` : undefined}
        >
          {type()}
        </span>
      )}
    </Show>
  );
}

// ── PathCode ──────────────────────────────────────────────────────────────────

/**
 * A file path in code style that wraps only after a separator: a long Windows path in a hint broke mid-name or
 * overflowed. Each segment stays whole; a `<wbr>` follows every `\` and `/`.
 */
export function PathCode(props: { path: string; class?: string }) {
  const parts = () => props.path.split(/(?<=[\\/])/);
  return (
    <code class={props.class}>
      <For each={parts()}>{(seg) => <><span class="path-seg">{seg}</span><wbr /></>}</For>
    </code>
  );
}
