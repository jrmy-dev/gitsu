export default function MiniGraph() {
  return (
    <svg viewBox="0 0 220 140" width="100%" height="100%">
      <rect x="20" y="0" width="14" height="140" fill="var(--br-0)" opacity="0.08"/>
      <rect x="50" y="0" width="14" height="140" fill="var(--br-1)" opacity="0.08"/>
      <rect x="80" y="0" width="14" height="140" fill="var(--br-2)" opacity="0.08"/>
      <path d="M27 130 C 27 80, 57 80, 57 30" fill="none" stroke="var(--br-1)" strokeWidth="2"/>
      <line x1="27" y1="130" x2="27" y2="20" stroke="var(--br-0)" strokeWidth="2"/>
      <path d="M27 70 C 27 60, 87 60, 87 90" fill="none" stroke="var(--br-2)" strokeWidth="2"/>
      <line x1="87" y1="90" x2="87" y2="130" stroke="var(--br-2)" strokeWidth="2"/>
      {([[27, 20], [57, 30], [27, 70], [87, 90], [27, 130], [87, 130]] as [number, number][]).map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={i === 1 ? 5 : 4}
                fill={i === 1 ? "var(--br-1)" : i % 2 ? "var(--br-2)" : "var(--br-0)"}
                stroke="var(--bg-1)" strokeWidth="2"/>
      ))}
      <rect x="115" y="22" width="86" height="16" rx="3" fill="var(--br-1)"/>
      <text x="121" y="33" fontFamily="var(--font-mono)" fontSize="10" fill="oklch(0.16 0.04 30)" fontWeight="600">feat/diff</text>
      <text x="115" y="74" fontFamily="var(--font-mono)" fontSize="10" fill="var(--fg-2)">ai: streaming…</text>
      <text x="115" y="94" fontFamily="var(--font-mono)" fontSize="10" fill="var(--fg-2)">fix: column collapse</text>
      <text x="115" y="134" fontFamily="var(--font-mono)" fontSize="10" fill="var(--fg-2)">chore: deps bump</text>
    </svg>
  );
}
