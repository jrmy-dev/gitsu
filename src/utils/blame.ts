import type { BlameLineDTO } from '../types';

/**
 * Normalizes cmd_get_blame output into a 1-based line -> blame map.
 * Accepts both the legacy shape (object keyed by 0-based line index as strings)
 * and the newer Vec of entries carrying a 1-based `line_number`.
 */
export function normalizeBlame(raw: unknown): Map<number, BlameLineDTO> {
  const map = new Map<number, BlameLineDTO>();
  if (!raw || typeof raw !== 'object') return map;

  if (Array.isArray(raw)) {
    raw.forEach((entry, i) => {
      if (!entry || typeof entry !== 'object') return;
      const e = entry as BlameLineDTO;
      const n = typeof e.line_number === 'number' && e.line_number > 0 ? e.line_number : i + 1;
      map.set(n, e);
    });
    return map;
  }

  for (const [key, value] of Object.entries(raw as Record<string, BlameLineDTO>)) {
    const idx = parseInt(key, 10);
    if (Number.isNaN(idx) || !value || typeof value !== 'object') continue;
    map.set(idx + 1, value);
  }
  return map;
}

/** Whether `cur` starts a run of lines from one commit (the annotation is shown once per run). */
export function startsBlameRun(prev: BlameLineDTO | undefined, cur: BlameLineDTO | undefined): boolean {
  return !!cur && (!prev || prev.sha !== cur.sha);
}
