// Style presets and custom instructions per AI feature (mirrors `ai/styles.rs`), plus the
// "what will be sent" summary formatting.

export type AiFeature = 'commit' | 'pr' | 'explain' | 'compose' | 'stash' | 'conflict';

// `tab` is the short name of the style tabs, which must fit on one row; `label` stays the full name in prompts and dialogs.
export const AI_FEATURES: { id: AiFeature; label: string; tab: string }[] = [
  { id: 'commit', label: 'Commit message', tab: 'Commit' },
  { id: 'compose', label: 'Compose commits', tab: 'Compose' },
  { id: 'explain', label: 'Explain', tab: 'Explain' },
  { id: 'pr', label: 'Pull request description', tab: 'Pull request' },
  { id: 'stash', label: 'Stash message', tab: 'Stash' },
  { id: 'conflict', label: 'Conflict resolution', tab: 'Conflicts' },
];

export type StylePreset = 'imperative' | 'summary50' | 'no_body' | 'concise' | 'issue' | 'language';

export const STYLE_PRESETS: { id: StylePreset; label: string; hint: string }[] = [
  { id: 'imperative', label: 'Imperative mood', hint: '“Add”, not “Added”' },
  { id: 'summary50', label: '50-character summary', hint: 'Short first line' },
  { id: 'no_body', label: 'Summary only', hint: 'No body' },
  { id: 'concise', label: 'Concise', hint: 'No filler' },
  { id: 'issue', label: 'Include issue number', hint: 'From the branch name (feat/123-…, PROJ-42)' },
  { id: 'language', label: 'Respond in language', hint: 'e.g. French' },
];

const MESSAGE_PRESETS: StylePreset[] = ['imperative', 'summary50', 'no_body', 'concise', 'issue', 'language'];

/** Presets a feature accepts (the backend ignores the others). */
export function presetsFor(feature: AiFeature): StylePreset[] {
  switch (feature) {
    case 'commit':
    case 'compose': return MESSAGE_PRESETS;
    case 'stash': return ['imperative', 'summary50', 'concise', 'issue', 'language'];
    case 'pr': return ['concise', 'issue', 'language'];
    default: return ['concise', 'language'];
  }
}

export interface FeatureStyle { presets: string[]; language: string; custom: string }

export interface AIStyles {
  max_input_tokens: number;
  features: Record<string, FeatureStyle>;
  acknowledged: string[];
}

export const DEFAULT_MAX_INPUT_TOKENS = 8000;

export function emptyStyles(): AIStyles {
  return { max_input_tokens: DEFAULT_MAX_INPUT_TOKENS, features: {}, acknowledged: [] };
}

export function styleOf(styles: AIStyles, feature: AiFeature): FeatureStyle {
  const s = styles.features[feature];
  return { presets: s?.presets ?? [], language: s?.language ?? '', custom: s?.custom ?? '' };
}

export function withStyle(styles: AIStyles, feature: AiFeature, patch: Partial<FeatureStyle>): AIStyles {
  return { ...styles, features: { ...styles.features, [feature]: { ...styleOf(styles, feature), ...patch } } };
}

export function togglePreset(styles: AIStyles, feature: AiFeature, preset: StylePreset): AIStyles {
  if (!presetsFor(feature).includes(preset)) return styles;
  const current = styleOf(styles, feature).presets;
  const presets = current.includes(preset) ? current.filter(p => p !== preset) : [...current, preset];
  return withStyle(styles, feature, { presets });
}

/** Number of presets / custom text set for a feature (shown on its tab). */
export function styleCount(styles: AIStyles, feature: AiFeature): number {
  const s = styleOf(styles, feature);
  const allowed = presetsFor(feature);
  return s.presets.filter(p => allowed.includes(p as StylePreset)).length + (s.custom.trim() ? 1 : 0);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Mirrors Rust `PayloadSummary` (cmd_ai_preview). */
export interface PayloadSummary {
  feature: AiFeature;
  files: number;
  file_names: string[];
  bytes: number;
  excluded: string[];
  truncated: boolean;
  provider: string;
  model: string;
  endpoint: string;
  acknowledged: boolean;
}

/** Text of the one-time confirmation before a feature first sends data. */
export function describePayload(s: PayloadSummary, featureLabel: string): { message: string; detail: string } {
  const files = `${s.files} file${s.files === 1 ? '' : 's'}`;
  const message =
    `${featureLabel} sends ${files} (${formatBytes(s.bytes)} in total) to ${s.provider} · ${s.model}.` +
    (s.truncated ? ' The input is shortened to the maximum input size (Settings › AI › Max input tokens).' : '') +
    ' This is asked once per feature.';
  const lines = [`Endpoint: ${s.endpoint}`];
  if (s.file_names.length) lines.push(`Files: ${s.file_names.join(', ')}${s.files > s.file_names.length ? ', …' : ''}`);
  if (s.excluded.length) lines.push(`Not sent (may contain secrets): ${s.excluded.join(', ')}`);
  return { message, detail: lines.join('\n') };
}
