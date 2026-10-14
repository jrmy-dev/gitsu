import { createSignal } from 'solid-js';

/** The file the diff panel shows: what "Open in external diff tool" (Ctrl/⌘+D) opens. */
export interface DiffTarget {
  repoId: string;
  path: string;
  /** Working tree side, or the commit for a commit's change. */
  side?: 'staged' | 'unstaged' | 'conflicted';
  sha?: string;
}

export const [diffTarget, setDiffTarget] = createSignal<DiffTarget | null>(null);
