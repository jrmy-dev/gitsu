import { createEffect, createRoot, createSignal, on } from 'solid-js';
import { activeRepoId, selectedCommitSha, setRepoLeaveGuard } from './repoStore';
import { registerFileViewer } from '../actions/pickers';
import { focusCommitInGraph, revealCommitInGraph } from '../components/graph/graphStore';
import { showToast } from '../components/Toast';

// The file view (history, blame, file content / editor) shown in place of the diff below
// the graph. It stays open while its own "show in graph" moves the graph selection, and
// closes when the user selects something else or switches repository.

export type FileViewTab = 'history' | 'blame' | 'file';
/** Working tree revision name understood by the backend file commands. */
export const WORKTREE = 'WORKTREE';

/** Encoding picked per file (`repoId:path`) for this session, shared by the file and blame tabs. */
export const chosenEncoding = new Map<string, string>();

export interface FileViewState {
  repoId: string;
  path: string;
  tab: FileViewTab;
  /** WORKTREE or a commit SHA (blame and file tabs). */
  rev: string;
  /** Open the file tab in the editor. */
  edit?: boolean;
}

const [fileView, setFileViewSignal] = createSignal<FileViewState | null>(null);
export { fileView };

/**
 * Asked before the view goes away (unsaved editor changes); false keeps it. Answers `true`
 * synchronously when there is nothing to lose, so tab switches stay immediate.
 */
let leaveGuard: (() => boolean | Promise<boolean>) | null = null;

export function setLeaveGuard(fn: (() => boolean | Promise<boolean>) | null): void {
  leaveGuard = fn;
}

async function mayLeave(): Promise<boolean> {
  return leaveGuard ? leaveGuard() : true;
}

// Switching or closing the repository tab drops the view: ask the editor first.
setRepoLeaveGuard(() => (leaveGuard ? leaveGuard() : true));

export async function openFileView(repoId: string, path: string, tab: FileViewTab, opts: { rev?: string; edit?: boolean } = {}): Promise<void> {
  if (!(await mayLeave())) return;
  setFileViewSignal({ repoId, path, tab, rev: opts.rev ?? WORKTREE, edit: opts.edit });
}

/** Switches tab (and revision; the path too, for a commit from before a rename) of the open view. */
export async function showFileViewTab(tab: FileViewTab, rev?: string, edit = false, path?: string): Promise<void> {
  const cur = fileView();
  if (!cur || !(await mayLeave())) return;
  setFileViewSignal({ ...cur, tab, rev: rev ?? cur.rev, edit, path: path ?? cur.path });
}

export async function closeFileView(): Promise<boolean> {
  if (!fileView()) return true;
  if (!(await mayLeave())) return false;
  setFileViewSignal(null);
  return true;
}

let keepOnSelection = false;

/** Selects `sha` in the graph without closing the file view, loading the history down to it if needed. */
export function revealCommit(sha: string): void {
  const before = selectedCommitSha();
  keepOnSelection = true;
  if (focusCommitInGraph(sha)) {
    // Unchanged selection: no effect will consume the flag.
    if (selectedCommitSha() === before) keepOnSelection = false;
    return;
  }
  void revealCommitInGraph(sha).then(found => {
    if (!found || selectedCommitSha() === before) keepOnSelection = false;
    if (!found) showToast('Commit not shown in the graph', 'info', 'It may be hidden by the current scope or hidden refs.');
  });
}

createRoot(() => {
  createEffect(on(activeRepoId, id => {
    const v = fileView();
    if (v && v.repoId !== id) setFileViewSignal(null);
  }, { defer: true }));
  createEffect(on(selectedCommitSha, () => {
    if (keepOnSelection) { keepOnSelection = false; return; }
    if (fileView()) void closeFileView();
  }, { defer: true }));
});

registerFileViewer('history', (repoId, path) => { void openFileView(repoId, path, 'history'); });
registerFileViewer('blame', (repoId, path) => { void openFileView(repoId, path, 'blame'); });
registerFileViewer('file', (repoId, path, rev) => { void openFileView(repoId, path, 'file', { rev }); });
