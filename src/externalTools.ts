// External tools from the UI: editors, terminal, file manager, diff and merge tools. The
// backend detects the tools and runs them without a shell; diff and merge tools report their
// exit through `external-tool-exit`.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { confirm } from './components/ConfirmDialog';
import { showToast } from './components/Toast';
import { exclusive } from './gitActions';
import { notifyRepoChanged, openRepos } from './stores/repoStore';
import { toastError } from './utils/errorHandler';
import { joinPath } from './utils/shellUtils';

export interface ToolInfo { id: string; name: string; program: string }
export interface DetectedTools {
  editors: ToolInfo[];
  terminals: ToolInfo[];
  diff_tools: ToolInfo[];
  git_diff_tool: string | null;
  git_merge_tool: string | null;
}

const [detected, setDetected] = createSignal<DetectedTools | null>(null);
export { detected as detectedTools };

let detecting: Promise<DetectedTools | null> | null = null;

/** Detects the installed tools once (again with `refresh`). */
export function detectTools(refresh = false): Promise<DetectedTools | null> {
  if (detecting && !refresh) return detecting;
  // Through a promise chain: a synchronous failure (no backend) must not escape either.
  detecting = Promise.resolve().then(() => invoke<DetectedTools>('cmd_detect_tools')).then(
    d => { setDetected(d); return d; },
    () => null,
  );
  return detecting;
}

export function openInEditor(repoId: string, path?: string, opts: { line?: number; editor?: string } = {}): Promise<void> {
  return invoke<void>('cmd_open_in_editor', { repoId, path: path ?? null, line: opts.line ?? null, editor: opts.editor ?? null })
    .catch(e => toastError(e, 'Could not open the editor'));
}

export function openTerminal(repoId: string, folder?: string): Promise<void> {
  return invoke<void>('cmd_open_terminal', { repoId, path: folder || null }).catch(e => toastError(e, 'Could not open a terminal'));
}

export function revealInFileManager(repoId: string, path?: string): Promise<void> {
  return invoke<void>('cmd_reveal_in_file_manager', { repoId, path: path ?? null }).catch(e => toastError(e, 'Could not open the file manager'));
}

/** The folder holding repository-relative `path` ("" for the root). */
export function folderOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Absolute path of a repository file, with the repository's own separators. */
export function absolutePath(repoPath: string, rel: string): string {
  return joinPath(repoPath, repoPath.includes('\\') ? rel.replace(/\//g, '\\') : rel);
}

export function copyFilePath(repoId: string, rel: string, absolute: boolean): void {
  const repo = openRepos().find(r => r.id === repoId);
  const text = absolute && repo ? absolutePath(repo.path, rel) : rel;
  navigator.clipboard.writeText(text).then(
    () => showToast('Path copied', 'success', text),
    e => toastError(e, 'Copy failed'),
  );
}

export type DiffToolTarget = { path: string; side?: 'staged' | 'unstaged'; sha?: string };

export function openDiffTool(repoId: string, target: DiffToolTarget): Promise<void> {
  return invoke<string>('cmd_open_diff_tool', { repoId, path: target.path, side: target.side ?? null, sha: target.sha ?? null })
    .then(() => showToast(`Opened ${target.path} in the diff tool`, 'info'))
    .catch(e => toastError(e, 'Could not open the diff tool'));
}

const mergeRuns = new Map<string, string>();

export function openMergeTool(repoId: string, path: string): Promise<void> {
  return invoke<string>('cmd_open_merge_tool', { repoId, path })
    .then(id => { mergeRuns.set(id, repoId); showToast(`Opened ${path} in the merge tool`, 'info', 'Save and close it to continue.'); })
    .catch(e => toastError(e, 'Could not open the merge tool'));
}

export interface ToolExit {
  id: string;
  kind: 'diff' | 'merge';
  path: string;
  success: boolean;
  error: string | null;
  conflicted: boolean;
  markers: boolean;
}

/** What to tell the user once a merge tool exits. */
export function mergeOutcome(exit: Pick<ToolExit, 'success' | 'conflicted' | 'markers'>): 'resolved' | 'offer-resolve' | 'markers' | 'failed' {
  if (!exit.conflicted) return 'resolved';
  if (exit.markers) return 'markers';
  return exit.success ? 'offer-resolve' : 'failed';
}

async function onToolExit(exit: ToolExit): Promise<void> {
  if (exit.kind === 'diff') {
    if (!exit.success && exit.error) showToast('The diff tool reported an error', 'warn', exit.path, exit.error);
    return;
  }
  const repoId = mergeRuns.get(exit.id);
  mergeRuns.delete(exit.id);
  notifyRepoChanged();
  switch (mergeOutcome(exit)) {
    case 'resolved':
      showToast(`${exit.path} resolved`, 'success', 'The merge tool staged it.');
      return;
    case 'markers':
      showToast(`${exit.path} still has conflict markers`, 'warn', 'Resolve them, then mark the file as resolved.');
      return;
    case 'failed':
      showToast('The merge tool did not finish', 'warn', exit.path, exit.error ?? undefined);
      return;
    case 'offer-resolve': {
      if (!repoId) return;
      const ok = await confirm({
        title: 'Mark as resolved?',
        message: `${exit.path} has no conflict markers left. Stage it as resolved?`,
        confirmLabel: 'Mark resolved',
      });
      if (!ok) return;
      await exclusive(repoId, 'conflicts', async () => {
        try {
          await invoke('cmd_mark_conflict_resolved', { repoId, path: exit.path });
          showToast(`${exit.path} marked as resolved`, 'success');
        } catch (e) {
          toastError(e, 'Could not mark as resolved');
        }
      });
    }
  }
}

let listening = false;

/** Listens to tool exits once for the app's lifetime. */
export function initExternalTools(): void {
  if (listening) return;
  listening = true;
  Promise.resolve()
    .then(() => listen<ToolExit>('external-tool-exit', e => { void onToolExit(e.payload); }))
    .catch(() => { listening = false; });
}
