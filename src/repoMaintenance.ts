// "Repository maintenance": git maintenance run --task=gc on the active repository.
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from './gitActions';
import { endTask, upsertTask } from './stores/taskStore';
import { openRepos } from './stores/repoStore';
import { showToast } from './components/Toast';
import { toastError } from './utils/errorHandler';
import { formatBytes } from './utils/cloneOptions';

interface MaintenanceResult { command: string; size_before: number; size_after: number }

/** Runs maintenance under the repository's operation lock; `cancelMaintenance` stops it. */
export async function runMaintenance(repoId: string): Promise<boolean> {
  const name = openRepos().find(r => r.id === repoId)?.name ?? 'repository';
  const taskId = `maintenance-${repoId}`;
  let ok = false;
  await exclusive(repoId, 'maintenance', async () => {
    upsertTask({ id: taskId, label: `Maintenance of ${name}`, percent: null });
    try {
      const r = await invoke<MaintenanceResult>('cmd_repo_maintenance', { repoId });
      ok = true;
      const saved = r.size_before - r.size_after;
      showToast(
        `Maintenance of ${name} done`,
        'success',
        `${r.command} · objects ${formatBytes(r.size_before)} → ${formatBytes(r.size_after)}${saved > 0 ? ` (${formatBytes(saved)} freed)` : ''}`,
      );
    } catch (e) {
      toastError(e, `Maintenance of ${name} failed`);
    } finally {
      endTask(taskId);
    }
  });
  return ok;
}

export function cancelMaintenance(repoId: string): void {
  invoke('cmd_cancel_operation', { repoId }).catch(e => toastError(e, 'Could not cancel'));
}
