import { createSignal } from 'solid-js';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { closeRepo, openRepo, type ManagedRepo } from '../stores/repoStore';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';

/** Locate… : registers the repository from its new folder and drops the stale tab. */
export async function locateMissingRepo(repo: ManagedRepo): Promise<void> {
  let picked: string | string[] | null;
  try {
    picked = await dialogOpen({ directory: true, multiple: false, title: `Locate ${repo.name}` });
  } catch (e) {
    toastError(e, 'Could not open folder picker');
    return;
  }
  const path = typeof picked === 'string' ? picked : null;
  if (!path) return;
  try {
    const next = await openRepo(path);
    if (next.id !== repo.id) await closeRepo(repo.id);
    showToast(`Opened ${next.name}`, 'success', next.path);
  } catch (e) {
    toastError(e, 'Could not open that folder');
  }
}

export async function removeMissingRepo(repo: ManagedRepo): Promise<void> {
  try {
    await closeRepo(repo.id);
  } catch (e) {
    toastError(e, 'Could not remove repository');
  }
}

/** Shown instead of the graph when the active repository's folder is gone. */
export function MissingRepoPanel(props: { repo: ManagedRepo }) {
  const [busy, setBusy] = createSignal(false);
  const run = (fn: (r: ManagedRepo) => Promise<void>) => async () => {
    if (busy()) return;
    setBusy(true);
    try { await fn(props.repo); } finally { setBusy(false); }
  };
  return (
    <div class="app-empty-state missing-repo" role="alert">
      <span class="app-empty-title">Folder not found</span>
      <span class="app-empty-sub">{props.repo.name} was moved, deleted, or is on a disconnected drive.</span>
      <span class="missing-repo-path">{props.repo.path}</span>
      <div class="missing-repo-actions">
        <button class="app-empty-btn" disabled={busy()} onClick={run(locateMissingRepo)}>Locate…</button>
        <button class="btn-secondary" disabled={busy()} onClick={run(removeMissingRepo)}>Remove from list</button>
      </div>
    </div>
  );
}
