export interface PatchFileStat { path: string; added: number | null; removed: number | null }

/** One row per path: a file touched by several commits of a patch series is listed once with summed counts. */
export function groupPatchFiles(files: PatchFileStat[]): PatchFileStat[] {
  const byPath = new Map<string, PatchFileStat>();
  for (const f of files) {
    const prev = byPath.get(f.path);
    if (!prev) { byPath.set(f.path, { ...f }); continue; }
    if (prev.added === null || f.added === null) { prev.added = null; prev.removed = null; continue; }
    prev.added += f.added;
    prev.removed = (prev.removed ?? 0) + (f.removed ?? 0);
  }
  return [...byPath.values()];
}
