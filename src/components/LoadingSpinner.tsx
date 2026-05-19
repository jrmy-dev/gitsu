import type { JSX } from 'solid-js';

interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  class?: string;
}

const SIZE_MAP = {
  sm: '14px',
  md: '20px',
  lg: '32px',
} as const;

export function LoadingSpinner(props: SpinnerProps): JSX.Element {
  const size = () => SIZE_MAP[props.size ?? 'md'];
  return (
    <div
      class={props.class}
      style={{
        width: size(),
        height: size(),
        'border-radius': '50%',
        border: '2px solid var(--border-strong)',
        'border-top-color': 'var(--accent)',
        animation: 'spin 0.8s linear infinite',
        'flex-shrink': 0,
      }}
      aria-label="Loading"
    />
  );
}

export function SkeletonLine(props: { width?: string; height?: string }): JSX.Element {
  return (
    <div
      class="skeleton"
      style={{
        width: props.width ?? '100%',
        height: props.height ?? '14px',
      }}
    />
  );
}
