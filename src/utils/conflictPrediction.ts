// Conflict prediction results (cmd_predict_conflicts / cmd_predict_branch_conflicts): what the
// status bar shows, pairs the user chose to ignore, and the notes of the merge / rebase dialogs.

export interface LineSpan { start: number; end: number }

export interface PredictedConflict {
  path: string;
  their_path: string | null;
  kind: string;
  ranges: LineSpan[];
}

export interface ConflictPrediction {
  target: string;
  role: 'upstream' | 'target';
  head_oid: string;
  target_oid: string;
  status: 'clean' | 'conflicts' | 'up_to_date' | 'fast_forward' | 'error' | 'timeout';
  conflicts: PredictedConflict[];
  cached: boolean;
}

/** Background results are asked for again at most this many times per repository state. */
export const MAX_RETRIES = 15;

/** Whether to ask again for results still computing. */
export function shouldRetry(s: PredictionSummary, attempts: number): boolean {
  return s.pending && attempts < MAX_RETRIES;
}

/** "main, develop" → ["main", "develop"]. */
export function parseTargets(setting: string): string[] {
  return setting.split(/[,\s]+/).map(t => t.trim()).filter(Boolean);
}

/** An ignored pair stays ignored until either side gets a new commit. */
export function pairKey(p: Pick<ConflictPrediction, 'head_oid' | 'target_oid'>): string {
  return `${p.head_oid}:${p.target_oid}`;
}

export interface PredictionSummary {
  /** Targets with predicted conflicts, not ignored. */
  conflicting: ConflictPrediction[];
  /** Distinct conflicting files over those targets. */
  files: number;
  /** Some result is still being computed. */
  pending: boolean;
}

export function summarize(predictions: readonly ConflictPrediction[], ignored: ReadonlySet<string>): PredictionSummary {
  const conflicting = predictions.filter(p => p.status === 'conflicts' && p.conflicts.length > 0 && !ignored.has(pairKey(p)));
  const files = new Set(conflicting.flatMap(p => p.conflicts.map(c => c.path))).size;
  return { conflicting, files, pending: predictions.some(p => p.status === 'timeout') };
}

/** Status bar label, counting files (a file may hold several conflicts): "2 conflicting files with main". */
export function indicatorLabel(s: PredictionSummary): string {
  if (!s.conflicting.length) return '';
  const names = s.conflicting.map(p => p.target);
  if (names.length === 1) return `${s.files} conflicting file${s.files === 1 ? '' : 's'} with ${names[0]}`;
  return `${s.files} conflicting file${s.files === 1 ? '' : 's'} with ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "lines 4–5, 12" */
export function rangesLabel(ranges: readonly LineSpan[]): string {
  if (!ranges.length) return '';
  const parts = ranges.map(r => (r.start === r.end ? `${r.start}` : `${r.start}–${r.end}`));
  const single = ranges.length === 1 && ranges[0].start === ranges[0].end;
  return `${single ? 'line' : 'lines'} ${parts.join(', ')}`;
}

const KIND_LABELS: Record<string, string> = {
  'modify/delete': 'deleted on the other branch',
  'delete/modify': 'deleted on this branch',
  'add/add': 'added on both branches',
  binary: 'binary file',
  rename: 'renamed differently',
};

export function conflictDetail(c: PredictedConflict): string {
  const what = KIND_LABELS[c.kind] ?? rangesLabel(c.ranges);
  return [c.their_path ? `→ ${c.their_path}` : '', what].filter(Boolean).join(' · ');
}

/** Sentence for the merge / rebase dialogs; null when there is nothing worth saying. */
export function predictionNote(p: ConflictPrediction | null, op: 'merge' | 'rebase'): string | null {
  if (!p) return null;
  switch (p.status) {
    case 'clean':
      return op === 'merge' ? 'No conflicts expected.' : 'No conflicts expected (estimated from the branch tips).';
    case 'conflicts': {
      const n = p.conflicts.length;
      const shown = p.conflicts.slice(0, 3).map(c => c.path).join(', ');
      const more = n > 3 ? ` and ${n - 3} more` : '';
      const est = op === 'rebase' ? ' (estimated from the branch tips)' : '';
      return `Likely conflicts in ${n} file${n === 1 ? '' : 's'}${est}: ${shown}${more}`;
    }
    default:
      return null;
  }
}

/** The prediction as a short sentence plus the file list, for the merge and rebase confirmations. */
export function predictionHint(p: ConflictPrediction | null): { note: string | null; files: string[] } {
  if (!p) return { note: null, files: [] };
  if (p.status === 'clean') return { note: 'No conflicts expected.', files: [] };
  if (p.status === 'conflicts') {
    const n = p.conflicts.length;
    return { note: `Likely conflicts in ${n} file${n === 1 ? '' : 's'}:`, files: p.conflicts.map(c => c.path) };
  }
  return { note: null, files: [] };
}

// ── Ignored pairs (per machine, bounded) ─────────────────────────────────────

const IGNORE_KEY = 'gitsu.conflictPrediction.ignored';
const MAX_IGNORED = 200;

export function loadIgnored(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(IGNORE_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function withIgnored(ignored: ReadonlySet<string>, key: string): Set<string> {
  const list = [...ignored.values()].filter(k => k !== key);
  list.push(key);
  return new Set(list.slice(-MAX_IGNORED));
}

export function saveIgnored(ignored: ReadonlySet<string>): void {
  try { localStorage.setItem(IGNORE_KEY, JSON.stringify([...ignored])); } catch { /* storage unavailable */ }
}
