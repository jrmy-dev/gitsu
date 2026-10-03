/** The Gitsu octopus, from the app's brand asset. */
export function GitsuMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z"
        fill="var(--persimmon)"
      />
      <circle cx="16" cy="11" r="2.4" fill="var(--ink)" />
      <circle cx="16.7" cy="10.3" r="0.7" fill="var(--paper)" />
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
      <circle cx="27" cy="13" r="3" fill="var(--paper)" stroke="var(--lane-0)" strokeWidth="2" />
    </svg>
  );
}

interface CropProps {
  src: string;
  alt: string;
  /** Region to show, in pixels of the source image. */
  region: { x: number; y: number; w: number; h: number };
  source: { w: number; h: number };
  lazy?: boolean;
}

/**
 * Shows one region of a full-window screenshot at a readable size, keeping a single
 * source file per screenshot so it can be regenerated with `pnpm screenshots`.
 */
export function Crop({ src, alt, region, source, lazy = true }: CropProps) {
  return (
    <div className="crop" style={{ aspectRatio: `${region.w} / ${region.h}` }}>
      <img
        src={src}
        alt={alt}
        width={source.w}
        height={source.h}
        loading={lazy ? "lazy" : undefined}
        style={{
          width: `${(source.w / region.w) * 100}%`,
          left: `${(-region.x / region.w) * 100}%`,
          top: `${(-region.y / region.h) * 100}%`,
        }}
      />
    </div>
  );
}
