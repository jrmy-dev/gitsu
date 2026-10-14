/** The Gitsu octopus, from the app's brand asset. */
export function GitsuMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z"
        fill="var(--persimmon)"
      />
      <circle cx="16" cy="11" r="2.4" fill="oklch(0.18 0.04 30)" />
      <circle cx="16.7" cy="10.3" r="0.7" fill="oklch(0.96 0.005 60)" />
      {[
        "M9.5 20v6.5c0 .8.4 1.5 1.2 1.5s1.3-.7 1.3-1.5V20",
        "M14 20v8c0 .8.4 1.5 1 1.5s1-.7 1-1.5v-8",
        "M18 20v8c0 .8.5 1.5 1 1.5s1-.7 1-1.5v-8",
        "M22.5 20v6.5c0 .8.5 1.5 1.3 1.5s1.2-.7 1.2-1.5V20",
      ].map((d) => (
        <path key={d} d={d} stroke="var(--persimmon)" strokeWidth="1.6" strokeLinecap="round" />
      ))}
    </svg>
  );
}

/**
 * A branch leaving the main line and coming back — the shape the whole product draws.
 * Used as a section mark instead of a library icon.
 */
export function LaneMark({ animate = false }: { animate?: boolean }) {
  return (
    <svg className="lane-mark" width="34" height="18" viewBox="0 0 34 18" aria-hidden="true">
      <line x1="2" y1="13" x2="32" y2="13" stroke="var(--lane-0)" />
      <path
        className={animate ? "draw" : undefined}
        d="M7 13 C 11 13, 11 4, 16 4 C 21 4, 21 13, 27 13"
        stroke="var(--lane-1)"
      />
      <circle cx="7" cy="13" r="3" fill="var(--lane-0)" />
      <circle cx="16" cy="4" r="3" fill="var(--lane-1)" />
      <circle cx="27" cy="13" r="3" fill="var(--bg)" stroke="var(--lane-0)" strokeWidth="2" />
    </svg>
  );
}
