import type { JSX } from 'solid-js';

// Shared SVG props for stroke-based icons
const S = (s: number) => ({
  width: s, height: s, viewBox: "0 0 16 16", fill: "none",
  stroke: "currentColor", "stroke-width": "1.5",
  "stroke-linecap": "round" as const, "stroke-linejoin": "round" as const,
});

export const Icon = {
  branch: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="6" r="1.5"/>
      <path d="M4 4.5v7M4 9.5C4 7 6 6 8 6h2.5"/>
    </svg>
  ),
  tag: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M2 2h6l6 6-6 6-6-6V2z"/><circle cx="5" cy="5" r="1"/>
    </svg>
  ),
  stash: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <rect x="2" y="3" width="12" height="3" rx="1"/>
      <rect x="2" y="7" width="12" height="3" rx="1" opacity=".7"/>
      <rect x="2" y="11" width="12" height="3" rx="1" opacity=".4"/>
    </svg>
  ),
  remote: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>
    </svg>
  ),
  chev: (s = 12, dir: 'down' | 'right' | 'up' | 'left' = 'down'): JSX.Element => {
    const r = { down: 0, right: -90, up: 180, left: 90 }[dir];
    return (
      <svg {...S(s)} style={{ transform: `rotate(${r}deg)` }}>
        <path d="M4 6l4 4 4-4"/>
      </svg>
    );
  },
  search: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="7" cy="7" r="4.5"/><path d="M11 11l3 3"/>
    </svg>
  ),
  plus: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6">
      <path d="M8 3v10M3 8h10"/>
    </svg>
  ),
  minus: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6">
      <path d="M3 8h10"/>
    </svg>
  ),
  pencil: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.2">
      <path d="M10.5 2.5l3 3L6 13H3v-3l7.5-7.5zM9 4l3 3"/>
    </svg>
  ),
  arrowUp: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.2">
      <path d="M8 13V3M4 7l4-4 4 4"/>
    </svg>
  ),
  arrowDown: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.2">
      <path d="M8 3v10M4 9l4 4 4-4"/>
    </svg>
  ),
  settings: (s = 14): JSX.Element => (
    <svg {...S(s)} stroke-width="1.5">
      <line x1="3" y1="5" x2="13" y2="5"/>
      <line x1="3" y1="8" x2="13" y2="8"/>
      <line x1="3" y1="11" x2="13" y2="11"/>
      <circle cx="6" cy="5" r="1.5" fill="currentColor" stroke="none"/>
      <circle cx="10" cy="8" r="1.5" fill="currentColor" stroke="none"/>
      <circle cx="6" cy="11" r="1.5" fill="currentColor" stroke="none"/>
    </svg>
  ),
  folder: (s = 14): JSX.Element => (
    <svg {...S(s)} stroke-width="1.4" stroke-linejoin="round">
      <path d="M2 4a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1V4z"/>
    </svg>
  ),
  pull: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M8 3v8M5 8l3 3 3-3M3 14h10"/>
    </svg>
  ),
  push: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M8 13V5M5 8l3-3 3 3M3 2h10"/>
    </svg>
  ),
  fetch: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M3 8a5 5 0 019-3M13 8a5 5 0 01-9 3"/>
      <path d="M12 2v3h-3M4 14v-3h3"/>
    </svg>
  ),
  pr: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="13" r="1.5"/>
      <path d="M4 4.5v7M12 7v4.5M9 4l3-1-1 3"/>
    </svg>
  ),
  spark: (s = 12): JSX.Element => (
    <svg width={s} height={s} viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 1l1.6 4.4L14 7l-4.4 1.6L8 13l-1.6-4.4L2 7l4.4-1.6L8 1zM13 11l.7 1.8L15.5 13l-1.8.7L13 15.5l-.7-1.8L10.5 13l1.8-.7L13 11z"/>
    </svg>
  ),
  check: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="2">
      <path d="M3 8.5l3.5 3.5L13 5"/>
    </svg>
  ),
  cross: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6">
      <path d="M4 4l8 8M12 4l-8 8"/>
    </svg>
  ),
  spinner: (s = 12): JSX.Element => (
    <svg {...S(s)} stroke-width="1.6" style={{ animation: "spin 0.9s linear infinite" }}>
      <path d="M8 1.5a6.5 6.5 0 016.5 6.5"/>
    </svg>
  ),
  more: (s = 14): JSX.Element => (
    <svg width={s} height={s} viewBox="0 0 16 16" fill="currentColor">
      <circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/>
    </svg>
  ),
  // Pull request: two commits on the source branch, an arrow into the target branch.
  pullRequest: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/>
      <path d="M4 5v6M12 11V6.5a2 2 0 0 0-2-2H7M8.5 3 7 4.5 8.5 6"/>
    </svg>
  ),
  cloud: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M4.6 12.5h6.9a2.9 2.9 0 0 0 .3-5.8A4 4 0 0 0 4.1 7.6a2.5 2.5 0 0 0 .5 4.9Z"/>
    </svg>
  ),
  gear: (s = 14): JSX.Element => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>
  ),
  // Stash: an archive box (changes put aside).
  stashBox: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <rect x="2" y="3" width="12" height="3" rx="0.8"/>
      <path d="M3 6v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3"/>
    </svg>
  ),
  // Bisect: a commit line searched with a magnifier.
  bisect: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M4 2v12"/><circle cx="4" cy="4" r="1.3"/><circle cx="4" cy="12" r="1.3"/>
      <circle cx="10.5" cy="7.5" r="2.6"/><path d="m12.4 9.4 2 2"/>
    </svg>
  ),
  worktree: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5Z"/>
      <path d="M6.5 7.5v3M6.5 9c0-1.2 3-1 3-2.5"/>
    </svg>
  ),
  submodule: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5L8 1.8Z"/><path d="M2.5 5 8 8l5.5-3M8 8v6.2"/>
    </svg>
  ),
  collapse: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M2 6l3-3 3 3M14 10l-3 3-3-3"/>
    </svg>
  ),
  eye: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/>
    </svg>
  ),
  eyeOff: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M6.2 4A6.8 6.8 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a12 12 0 0 1-1.9 2.4M10.4 11.9A6.5 6.5 0 0 1 8 12.5C4 12.5 1.5 8 1.5 8a12.3 12.3 0 0 1 2.6-3.1M6.6 6.6a2 2 0 0 0 2.8 2.8M2 2l12 12"/>
    </svg>
  ),
  activity: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M1.5 8h3l2-4.5 3 9 2-4.5h3"/>
    </svg>
  ),
  star: (s = 14, filled = false): JSX.Element => (
    <svg {...S(s)} fill={filled ? 'currentColor' : 'none'}>
      <path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/>
    </svg>
  ),
  pin: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M6 2h4M7 2v4L4.5 9h7L9 6V2M8 9v5"/>
    </svg>
  ),
  target: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2"/>
    </svg>
  ),
  warning: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M8 2.2l6.2 11H1.8z"/><path d="M8 6.5v3"/><circle cx="8" cy="11.4" r=".5" fill="currentColor"/>
    </svg>
  ),
  // Operation glyphs, the same paths as the toolbar's Merge / Rebase / Cherry-pick / Undo buttons.
  merge: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><path d="M4 5v6M4 7c0 3 5 1 7 4"/>
    </svg>
  ),
  rebase: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="4" cy="3" r="1.3"/><circle cx="4" cy="8" r="1.3"/><circle cx="4" cy="13" r="1.3"/><circle cx="12" cy="8" r="1.3"/><path d="M4 4.3v2.4M4 9.3v2.4M5.3 8H10.7"/>
    </svg>
  ),
  cherry: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="5.5" cy="11" r="2.5"/><circle cx="11.5" cy="11" r="2.5"/><path d="M5.5 8.5C5.5 5 8 4 10 2.5M11.5 8.5C11.5 5 9 4 7 2.5"/>
    </svg>
  ),
  revert: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <path d="M4 7h6.5a3 3 0 0 1 0 6H5M4 7l3-3M4 7l3 3"/>
    </svg>
  ),
  info: (s = 14): JSX.Element => (
    <svg {...S(s)}>
      <circle cx="8" cy="8" r="6"/><path d="M8 7.5V11"/><circle cx="8" cy="5.2" r=".5" fill="currentColor"/>
    </svg>
  ),
  external: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M9 3h4v4M13 3L7.5 8.5"/><path d="M11.5 9.5V13H3V4.5h3.5"/>
    </svg>
  ),
  refresh: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.5v3h-3"/>
    </svg>
  ),
  agents: (s = 16): JSX.Element => (
    <svg {...S(s)}>
      <rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 5V2.5M6 9h.01M10 9h.01M1.5 9v1.5M14.5 9v1.5"/>
    </svg>
  ),
  copy: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5V3A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/>
    </svg>
  ),
};

export function GitsuMark(props: { size?: number; accent?: string }): JSX.Element {
  const size = props.size ?? 22;
  const accent = props.accent ?? "var(--accent)";
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
      <path
        d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z"
        fill={accent}
      />
      <circle cx="16" cy="11" r="2.4" fill="oklch(0.18 0.04 30)"/>
      <circle cx="16.7" cy="10.3" r="0.7" fill="oklch(0.96 0.005 60)"/>
      <path d="M9.5 20v6.5c0 .8.4 1.5 1.2 1.5s1.3-.7 1.3-1.5V20" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
      <path d="M14 20v8c0 .8.4 1.5 1 1.5s1-.7 1-1.5v-8" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
      <path d="M18 20v8c0 .8.5 1.5 1 1.5s1-.7 1-1.5v-8" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
      <path d="M22.5 20v6.5c0 .8.5 1.5 1.3 1.5s1.2-.7 1.2-1.5V20" stroke={accent} stroke-width="1.6" stroke-linecap="round" fill="none"/>
    </svg>
  );
}

