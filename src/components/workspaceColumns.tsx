// Columns of the workspace overview table. Later features (pull requests, issues) add their
// own column with `registerWorkspaceColumn` instead of editing the table.
import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import type { RepoSummary } from '../utils/repoManagement';
import type { WorkspaceRepo } from '../stores/repoLibrary';

export interface WorkspaceRow {
  repo: WorkspaceRepo;
  summary: RepoSummary | undefined;
}

export interface WorkspaceColumn {
  id: string;
  label: string;
  /** CSS grid track, e.g. `minmax(120px, 1fr)`. */
  width: string;
  render: (row: WorkspaceRow) => JSX.Element;
  /** Whether the column applies to a workspace of these repositories; a column without it always shows. */
  shownFor?: (paths: string[]) => Promise<boolean>;
}

const statusText = (s: RepoSummary | undefined): string => {
  if (!s) return '…';
  if (!s.available) return 'Folder not found';
  // Clean is the norm: only a repository with changes says something.
  return s.dirty ? `${s.changes} changed` : '';
};

const columns: WorkspaceColumn[] = [
  { id: 'name', label: 'Repository', width: 'minmax(140px, 1.2fr)', render: (r) => <span class="rm-cell-name" title={r.repo.path}>{r.repo.name}</span> },
  { id: 'branch', label: 'Branch', width: 'minmax(100px, 1fr)', render: (r) => <span class="mono">{r.summary?.branch ?? '…'}</span> },
  {
    id: 'status', label: 'Changes', width: 'minmax(90px, 0.8fr)',
    render: (r) => <span classList={{ 'rm-dirty': !!r.summary?.dirty, 'rm-missing': r.summary?.available === false }}>{statusText(r.summary)}</span>,
  },
  {
    id: 'sync', label: 'Ahead / behind', width: 'minmax(90px, 0.7fr)',
    render: (r) => (
      // Same wording as the status bar: zero sides are dropped, "Up to date" only once a fetch could tell.
      <Show when={r.summary?.available}>
        <Show when={r.summary!.ahead || r.summary!.behind} fallback={<Show when={r.summary!.last_fetch}><span class="rm-synced">Up to date</span></Show>}>
          <span class="mono">{[r.summary!.ahead ? `↑${r.summary!.ahead}` : '', r.summary!.behind ? `↓${r.summary!.behind}` : ''].filter(Boolean).join(' ')}</span>
        </Show>
      </Show>
    ),
  },
];

export function registerWorkspaceColumn(column: WorkspaceColumn): void {
  if (!columns.some(c => c.id === column.id)) columns.push(column);
}

export function workspaceColumns(): WorkspaceColumn[] {
  return columns;
}

/** The columns that apply to a workspace of these repositories (a failed check hides its column). */
export async function columnsFor(paths: string[]): Promise<WorkspaceColumn[]> {
  const shown = await Promise.all(columns.map(c => (c.shownFor ? c.shownFor(paths).catch(() => false) : true)));
  return columns.filter((_, i) => shown[i]);
}
