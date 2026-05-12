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
  collapse: (s = 12): JSX.Element => (
    <svg {...S(s)}>
      <path d="M2 6l3-3 3 3M14 10l-3 3-3-3"/>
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

// Avatar — colored circle with initials
export function Avatar(props: { name: string; col?: number; size?: number }): JSX.Element {
  const col = props.col ?? 0;
  const size = props.size ?? 16;
  const initials = props.name
    .split(/\s+/).filter(Boolean).slice(0, 2)
    .map(p => p[0].toUpperCase()).join('');
  return (
    <span
      class="avatar"
      style={{
        width: `${size}px`, height: `${size}px`,
        "font-size": `${Math.round(size * 0.5)}px`,
        background: `var(--br-${col % 6})`,
      }}
    >{initials}</span>
  );
}
