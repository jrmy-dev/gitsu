interface GitsuMarkProps {
  size?: number;
  accent?: string;
}

export default function GitsuMark({ size = 22, accent = "var(--accent)" }: GitsuMarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
      <path
        d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z"
        fill={accent}
      />
      <circle cx="16" cy="11" r="2.4" fill="oklch(0.18 0.04 30)"/>
      <circle cx="16.7" cy="10.3" r="0.7" fill="oklch(0.96 0.005 60)"/>
      <path d="M9.5 20v6.5c0 .8.4 1.5 1.2 1.5s1.3-.7 1.3-1.5V20" stroke={accent} strokeWidth="1.6" strokeLinecap="round" fill="none"/>
      <path d="M14 20v8c0 .8.4 1.5 1 1.5s1-.7 1-1.5v-8" stroke={accent} strokeWidth="1.6" strokeLinecap="round" fill="none"/>
      <path d="M18 20v8c0 .8.5 1.5 1 1.5s1-.7 1-1.5v-8" stroke={accent} strokeWidth="1.6" strokeLinecap="round" fill="none"/>
      <path d="M22.5 20v6.5c0 .8.5 1.5 1.3 1.5s1.2-.7 1.2-1.5V20" stroke={accent} strokeWidth="1.6" strokeLinecap="round" fill="none"/>
    </svg>
  );
}
