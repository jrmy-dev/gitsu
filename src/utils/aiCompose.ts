// Review state of "Compose commits": the proposed groups, edited by the user (messages,
// moving changes between groups, dropping groups) before they are applied. Pure helpers.

/** Mirrors Rust `ChangeUnit`. */
export interface ChangeUnit {
  id: string;
  path: string;
  hunk: number | null;
  label: string;
  patch: string;
  added: number;
  removed: number;
}

/** Mirrors Rust `ComposeSource`. */
export type ComposeSource =
  | { kind: 'working'; scope: 'staged' | 'all' }
  | { kind: 'range'; base: string | null };

/** Mirrors Rust `ComposeDraft` (cmd_ai_compose_prepare). */
export interface ComposeDraft {
  units: ChangeUnit[];
  excluded: string[];
  fingerprint: string;
  base: string | null;
  commits: string[];
  /** Range: authors of the replaced commits other than the user. */
  other_authors?: string[];
  groups: { message: string; changes: string[] }[];
  truncated: boolean;
}

export interface EditableGroup { key: string; message: string; units: string[] }

export interface ComposePlan { groups: EditableGroup[]; dropped: string[] }

/** Mirrors Rust `GroupSpec`. */
export interface GroupSpec { message: string; units: { path: string; hunk: number | null }[] }

let keySeq = 0;
const newKey = () => `g${++keySeq}`;

export function planFromDraft(draft: ComposeDraft): ComposePlan {
  return {
    groups: draft.groups.map(g => ({ key: newKey(), message: g.message, units: [...g.changes] })),
    dropped: [],
  };
}

function withoutUnits(plan: ComposePlan, ids: string[]): ComposePlan {
  return {
    groups: plan.groups.map(g => ({ ...g, units: g.units.filter(u => !ids.includes(u)) })),
    dropped: plan.dropped.filter(u => !ids.includes(u)),
  };
}

/**
 * Moves changes to the group `to` ('new': a new group at the end, 'drop': left uncommitted).
 * Groups emptied by the move are removed.
 */
export function moveUnits(plan: ComposePlan, ids: string[], to: string): ComposePlan {
  if (!ids.length) return plan;
  const rest = withoutUnits(plan, ids);
  if (to === 'drop') {
    return { groups: rest.groups.filter(g => g.units.length), dropped: [...rest.dropped, ...ids] };
  }
  let groups = rest.groups;
  if (to === 'new' || !groups.some(g => g.key === to)) {
    groups = [...groups, { key: newKey(), message: '', units: ids }];
  } else {
    groups = groups.map(g => (g.key === to ? { ...g, units: [...g.units, ...ids] } : g));
  }
  return { groups: groups.filter(g => g.units.length), dropped: rest.dropped };
}

/** Drops a whole group: its changes stay uncommitted. */
export function dropGroup(plan: ComposePlan, key: string): ComposePlan {
  const g = plan.groups.find(x => x.key === key);
  if (!g) return plan;
  return { groups: plan.groups.filter(x => x.key !== key), dropped: [...plan.dropped, ...g.units] };
}

export function moveGroup(plan: ComposePlan, key: string, dir: -1 | 1): ComposePlan {
  const i = plan.groups.findIndex(g => g.key === key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= plan.groups.length) return plan;
  const groups = [...plan.groups];
  [groups[i], groups[j]] = [groups[j], groups[i]];
  return { ...plan, groups };
}

export function setMessage(plan: ComposePlan, key: string, message: string): ComposePlan {
  return { ...plan, groups: plan.groups.map(g => (g.key === key ? { ...g, message } : g)) };
}

/** Why the plan cannot be applied, or null. */
export function planProblem(plan: ComposePlan): string | null {
  if (!plan.groups.length) return 'No commit left: every change was dropped';
  const i = plan.groups.findIndex(g => !g.message.trim());
  if (i >= 0) return `Commit ${i + 1} needs a message`;
  return null;
}

export function toGroupSpecs(plan: ComposePlan, units: ChangeUnit[]): GroupSpec[] {
  const byId = new Map(units.map(u => [u.id, u] as const));
  return plan.groups.map(g => ({
    message: g.message.trim(),
    units: g.units.map(id => byId.get(id)).filter((u): u is ChangeUnit => !!u).map(u => ({ path: u.path, hunk: u.hunk })),
  }));
}

/** A group's changes by file, in first-seen order. */
export function unitsByFile(ids: string[], units: ChangeUnit[]): { path: string; units: ChangeUnit[] }[] {
  const byId = new Map(units.map(u => [u.id, u] as const));
  const out: { path: string; units: ChangeUnit[] }[] = [];
  for (const id of ids) {
    const u = byId.get(id);
    if (!u) continue;
    const entry = out.find(e => e.path === u.path);
    if (entry) entry.units.push(u);
    else out.push({ path: u.path, units: [u] });
  }
  return out;
}

/** Files with changes in more than one group (committed in several steps). */
export function splitFiles(plan: ComposePlan, units: ChangeUnit[]): Set<string> {
  const byId = new Map(units.map(u => [u.id, u] as const));
  const seen = new Map<string, string>();
  const split = new Set<string>();
  for (const g of plan.groups) {
    for (const id of g.units) {
      const p = byId.get(id)?.path;
      if (!p) continue;
      const prev = seen.get(p);
      if (prev && prev !== g.key) split.add(p);
      seen.set(p, g.key);
    }
  }
  return split;
}

function isMarker(line: string, c: string): boolean {
  const t = line.replace(/[\r\n]+$/, '');
  return t.length >= 7 && t.slice(0, 7) === c.repeat(7) && (t.length === 7 || t[7] === ' ');
}

/** Conflict blocks of a text (markers included), like the backend's `parse_conflicts`. */
export function conflictBlocks(text: string): { start: number; block: string }[] {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const offsets: number[] = [];
  let pos = 0;
  for (const l of lines) { offsets.push(pos); pos += l.length; }
  const out: { start: number; block: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isMarker(lines[i], '<')) { i++; continue; }
    let section = 0;
    let end = -1;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (section === 0 && isMarker(l, '|')) section = 1;
      else if (section < 2 && isMarker(l, '=')) section = 2;
      else if (section === 2 && isMarker(l, '>')) { end = j; break; }
      else if (isMarker(l, '<')) break;
    }
    if (end < 0) { i = Math.max(j, i + 1); continue; }
    out.push({ start: offsets[i], block: lines.slice(i, end + 1).join('') });
    i = end + 1;
  }
  return out;
}

export interface ConflictTarget {
  /** Position when the suggestions were made. */
  index: number;
  block: string;
  /** Lines around the block then (backend `ConflictHunk.before` / `after`). */
  before?: string;
  after?: string;
}

/**
 * The resolver text with conflict `target.index` replaced by an accepted suggestion, or null
 * when that block cannot be found for sure (edited, or ambiguous). `total`: number of blocks
 * when the suggestions were made; `accepted`: indexes accepted since. The position is only
 * trusted while no other block was resolved by hand (block count = total − accepted);
 * otherwise the block must be the only identical one with the same surrounding lines.
 */
export function acceptConflictSuggestion(
  text: string,
  target: ConflictTarget,
  resolution: string,
  accepted: readonly number[] = [],
  total?: number,
): string | null {
  const blocks = conflictBlocks(text);
  const fits = (b: { start: number; block: string }) =>
    b.block === target.block
    && text.slice(0, b.start).endsWith(target.before ?? '')
    && text.slice(b.start + b.block.length).startsWith(target.after ?? '');
  const position = target.index - accepted.filter(i => i < target.index).length;
  const positionTrusted = total === undefined || blocks.length === total - accepted.length;
  let hit = positionTrusted && blocks[position] && fits(blocks[position]) ? blocks[position] : undefined;
  if (!hit) {
    const same = blocks.filter(fits);
    if (same.length !== 1) return null;
    hit = same[0];
  }
  return text.slice(0, hit.start) + resolution + text.slice(hit.start + hit.block.length);
}

/** Modal subtitle of a recompose: the base is null when the unpushed commits reach the root. */
export function recomposeSubtitle(commitCount: number, base: string | null | undefined): string {
  const count = `${commitCount} unpushed commit${commitCount === 1 ? '' : 's'}`;
  return `${count}${base ? ` above ${base.slice(0, 7)}` : ''} · review before rewriting`;
}

/** "@@ -5,7 +5,7 @@ DEFAULTS" as "DEFAULTS · lines 5–11"; anything else is returned unchanged. */
export function hunkLabel(label: string): string {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@\s*(.*)$/.exec(label.trim());
  if (!m) return label;
  const start = Number(m[1]);
  const count = m[2] === undefined ? 1 : Number(m[2]);
  const range = count <= 1 ? `line ${start}` : `lines ${start}–${start + count - 1}`;
  return m[3] ? `${m[3]} · ${range}` : range;
}

/** Sentence case, as the rest of the UI writes badges. */
export const confidenceLabel = (c: string) => `${c.charAt(0).toUpperCase()}${c.slice(1)} confidence`;
