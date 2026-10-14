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
}

const statusText = (s: RepoSummary | undefined): string => {
  if (!s) return '…';
  if (!s.available) return 'Folder not found';
  return s.dirty ? `${s.changes} changed` : 'Clean';
};

const columns: WorkspaceColumn[] = [
  { id: 'name', label: 'Repository', width: 'minmax(140px, 1.2fr)', render: (r) => <span class="rm-cell-name" title={r.repo.path}>{r.repo.name}</span> },
  { id: 'branch', label: 'Branch', width: 'minmax(100px, 1fr)', render: (r) => <span class="mono">{r.summary?.branch ?? '…'}</span> },
  {
    id: 'status', label: 'Status', width: 'minmax(90px, 0.8fr)',
    render: (r) => <span classList={{ 'rm-dirty': !!r.summary?.dirty, 'rm-missing': r.summary?.available === false }}>{statusText(r.summary)}</span>,
  },
  {
    id: 'sync', label: 'Ahead / behind', width: 'minmax(90px, 0.7fr)',
    render: (r) => (
      <Show when={r.summary?.available} fallback={<span class="lc-dim">—</span>}>
        <span class="mono">↑{r.summary!.ahead} ↓{r.summary!.behind}</span>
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
