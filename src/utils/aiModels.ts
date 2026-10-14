/** Model lists of the AI providers (`cmd_ai_list_models`) and how the model picker shows them. */

export interface ModelInfo {
  id: string;
  name: string;
  context_length: number | null;
  free: boolean;
}

export interface ModelList {
  models: ModelInfo[];
  source: 'live' | 'cached' | 'fallback';
  error: string | null;
  current_known: boolean | null;
}

export type ModelGroupId = 'auto' | 'free' | 'all';

export interface ModelGroup {
  id: ModelGroupId;
  label: string;
  models: ModelInfo[];
}

/** OpenRouter's router: picks a suitable model for each request. */
export const AUTO_MODEL = 'openrouter/auto';

/** Model of a fresh configuration; empty means "the first one the provider lists". */
export function defaultModel(provider: string): string {
  return provider === 'openrouter' ? AUTO_MODEL : '';
}

function matches(m: ModelInfo, terms: string[]): boolean {
  const hay = `${m.id} ${m.name}`.toLowerCase();
  return terms.every(t => hay.includes(t));
}

const byName = (a: ModelInfo, b: ModelInfo) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);

/**
 * Groups shown by the picker, filtered by `query` (every word must appear in the id or name):
 * Auto (OpenRouter only, always first), Free models sorted by name, then all models in the
 * provider's order. Empty groups are left out.
 */
export function groupModels(provider: string, models: ModelInfo[], query: string): ModelGroup[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const groups: ModelGroup[] = [];
  const rest = provider === 'openrouter' ? models.filter(m => m.id !== AUTO_MODEL) : models;
  if (provider === 'openrouter') {
    const listed = models.find(m => m.id === AUTO_MODEL);
    const auto: ModelInfo = { id: AUTO_MODEL, name: 'Auto', context_length: listed?.context_length ?? null, free: false };
    if (matches(auto, terms) || (listed && matches(listed, terms))) groups.push({ id: 'auto', label: 'Auto', models: [auto] });
  }
  const free = rest.filter(m => m.free && matches(m, terms)).sort(byName);
  if (free.length) groups.push({ id: 'free', label: 'Free models', models: free });
  const all = rest.filter(m => matches(m, terms));
  if (all.length) groups.push({ id: 'all', label: 'All models', models: all });
  return groups;
}

/** Options in keyboard order. */
export function flatOptions(groups: ModelGroup[]): ModelInfo[] {
  return groups.flatMap(g => g.models);
}

/** A typed id offered as-is when no listed model has it exactly (unlisted or new models). */
export function customCandidate(query: string, models: ModelInfo[]): string | null {
  const id = query.trim();
  if (!id || /\s/.test(id) || models.some(m => m.id === id)) return null;
  return id;
}

/** `131072` → `131K`, `1048576` → `1M`. */
export function formatContext(tokens: number | null): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    // Binary millions (1048576) read as "1M" too.
    const unit = tokens % 1_048_576 === 0 ? 1_048_576 : 1_000_000;
    return `${Number((tokens / unit).toFixed(1))}M`;
  }
  return `${Math.round(tokens / 1000)}K`;
}
