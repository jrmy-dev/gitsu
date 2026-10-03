import { Show } from 'solid-js';
import type { CommitType, RefKind } from '../types';

// ── TypeBadge ─────────────────────────────────────────────────────────────────

interface TypeBadgeProps { type: CommitType }

const TYPE_COLORS: Record<NonNullable<CommitType>, string> = {
  feat:    'var(--feat)',
  fix:     'var(--fix)',
  chore:   'var(--chore)',
  docs:    'var(--feat)',
  refactor:'var(--chore)',
  test:    'var(--chore)',
  style:   'var(--chore)',
  perf:    'var(--feat)',
  ci:      'var(--chore)',
  build:   'var(--chore)',
  revert:  'var(--fix)',
  WIP:     'var(--fg-4)',
};
const TYPE_BG: Record<NonNullable<CommitType>, string> = {
  feat:    'var(--feat-soft)',
  fix:     'var(--fix-soft)',
  chore:   'var(--chore-soft)',
  docs:    'var(--feat-soft)',
  refactor:'var(--chore-soft)',
  test:    'var(--chore-soft)',
  style:   'var(--chore-soft)',
  perf:    'var(--feat-soft)',
  ci:      'var(--chore-soft)',
  build:   'var(--chore-soft)',
  revert:  'var(--fix-soft)',
  WIP:     'var(--bg-3)',
};

// Solid components run once: the null check must stay reactive or a reused
// row whose type becomes null would read TYPE_COLORS[null].
export function TypeBadge(props: TypeBadgeProps) {
  return (
    <Show when={props.type}>
      {(type) => (
        <span
          class="type-badge"
          style={`color:${TYPE_COLORS[type()]};background:${TYPE_BG[type()]}`}
        >
          {type().toUpperCase()}
        </span>
      )}
    </Show>
  );
}

// ── RefChip ───────────────────────────────────────────────────────────────────

interface RefChipProps { name: string; kind: RefKind; color?: string }

const REF_STYLES: Record<RefKind, string> = {
  HEAD:   'background:var(--accent);color:white',
  local:  'background:var(--bg-3);color:var(--fg-2)',
  remote: 'background:var(--bg-3);color:var(--fg-3)',
  tag:    'background:rgba(161,98,7,0.15);color:#a16207',
};

export function RefChip(props: RefChipProps) {
  return (
    <span
      class="ref-chip"
      style={props.color ? `background:${props.color}20;color:${props.color}` : REF_STYLES[props.kind]}
    >
      {props.name}
    </span>
  );
}
