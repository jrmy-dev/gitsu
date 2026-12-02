import { createMemo, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { ModalFrame } from './ModalFrame';
import { errorMessage } from '../../utils/errorHandler';
import { dedupeByPath, middleTruncatePath, pathKey } from '../../utils/shellUtils';
import { filterLibrary, type LibraryRepo } from '../../utils/repoManagement';
import { Icon } from '../../icons';
import { summaryOf, type Workspace } from '../../stores/repoLibrary';
import '../../styles/lifecycle.css';

export const WORKSPACE_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#8e4ec6', '#d6409f'];
const COLOR_NAMES: Record<string, string> = {
  '#e5484d': 'Red', '#f76b15': 'Orange', '#ffc53d': 'Yellow', '#46a758': 'Green',
  '#12a594': 'Teal', '#0090ff': 'Blue', '#8e4ec6': 'Purple', '#d6409f': 'Pink',
};
export const WORKSPACE_ICONS = ['folder', 'branch', 'cloud', 'remote', 'worktree', 'submodule', 'stash', 'tag'] as const;

export function workspaceIcon(name: string | null | undefined, size = 14): JSX.Element {
  const key = (WORKSPACE_ICONS as readonly string[]).includes(name ?? '') ? name! : 'folder';
  return (Icon as unknown as Record<string, (s: number) => JSX.Element>)[key](size);
}

/** Pre-filled content of a new workspace (an imported file). */
export interface WorkspaceDraft { name: string; repos: LibraryRepo[] }

/** Create (`workspace` null) or edit a workspace: name, color, icon, repositories. */
export function WorkspaceEditor(props: {
  workspace: Workspace | null;
  draft?: WorkspaceDraft;
  candidates: LibraryRepo[];
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element {
  const ws = props.workspace;
  const [name, setName] = createSignal(ws?.name ?? props.draft?.name ?? '');
  const [color, setColor] = createSignal<string | null>(ws?.color ?? WORKSPACE_COLORS[5]);
  const [icon, setIcon] = createSignal<string | null>(ws?.icon ?? 'folder');
  const [repos, setRepos] = createSignal<LibraryRepo[]>(ws?.repos.map(r => ({ path: r.path, name: r.name })) ?? props.draft?.repos ?? []);
  const [filter, setFilter] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const included = (path: string) => repos().some(r => pathKey(r.path) === pathKey(path));
  const toggle = (r: LibraryRepo) =>
    setRepos(prev => (included(r.path) ? prev.filter(x => pathKey(x.path) !== pathKey(r.path)) : [...prev, r]));
  const choices = createMemo(() => filterLibrary(dedupeByPath([...repos(), ...props.candidates]), filter()));

  async function addFolder() {
    try {
      const path = await dialogOpen({ directory: true, multiple: false, title: 'Add a repository to the workspace' });
      if (typeof path !== 'string') return;
      const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
      if (!included(path)) setRepos(prev => [...prev, { path, name }]);
    } catch (e) {
      setError(errorMessage(e, 'Could not open folder dialog'));
    }
  }

  // What is saved so far: a retry after a partial failure reuses the workspace created by the
  // first attempt and only applies the remaining repository changes.
  let savedId: string | null = ws?.id ?? null;
  let saved: LibraryRepo[] = ws?.repos.map(r => ({ path: r.path, name: r.name })) ?? [];

  async function save() {
    const n = name().trim();
    if (!n || busy()) return;
    setBusy(true);
    setError(null);
    try {
      savedId ??= (await invoke<Workspace>('cmd_create_workspace', { name: n })).id;
      const id = savedId;
      await invoke('cmd_update_workspace', { id, name: n, color: color(), icon: icon() });
      const failures: string[] = [];
      const has = (list: LibraryRepo[], path: string) => list.some(x => pathKey(x.path) === pathKey(path));
      for (const r of saved.filter(b => !included(b.path))) {
        await invoke('cmd_remove_repo_from_workspace', { workspaceId: id, repoPath: r.path })
          .then(() => { saved = saved.filter(x => pathKey(x.path) !== pathKey(r.path)); })
          .catch(e => failures.push(`${r.name}: ${errorMessage(e)}`));
      }
      for (const r of repos().filter(x => !has(saved, x.path))) {
        await invoke('cmd_add_repo_to_workspace', { workspaceId: id, repoPath: r.path })
          .then(() => { saved = [...saved, r]; })
          .catch(e => failures.push(`${r.name}: ${errorMessage(e)}`));
      }
      props.onSaved();
      if (failures.length) {
        setError(`Saved, but some repositories could not be updated:\n${failures.join('\n')}`);
        return;
      }
      props.onClose();
    } catch (e) {
      setError(errorMessage(e, 'Could not save the workspace'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={ws ? 'Edit workspace' : 'New workspace'}
      subtitle={props.draft ? 'Imported from a VS Code workspace file' : 'A group of repositories to open and follow together'}
      width={560}
      busy={busy()}
      onClose={props.onClose}
      onSubmit={save}
      footer={
        <>
          <button class="btn-secondary" style="margin-right:auto" onClick={addFolder} disabled={busy()}>Add folder…</button>
          <button class="btn-secondary" onClick={props.onClose} disabled={busy()}>Cancel</button>
          <button class="btn-primary" onClick={save} disabled={busy() || !name().trim()} title={name().trim() ? undefined : 'Enter a workspace name first'}>{busy() ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="ws-name">Name</label>
        <input id="ws-name" class="form-input" autofocus maxLength={80} value={name()} onInput={e => setName(e.currentTarget.value)} />

        <label class="form-label" style="margin-top:10px">Color and icon</label>
        <div class="lc-row" role="radiogroup" aria-label="Color">
          <For each={WORKSPACE_COLORS}>
            {(c) => (
              <button
                class="rm-swatch"
                role="radio"
                aria-checked={color() === c}
                aria-label={`Color ${COLOR_NAMES[c] ?? c}`}
                title={COLOR_NAMES[c] ?? c}
                classList={{ selected: color() === c }}
                style={{ background: c }}
                onClick={() => setColor(c)}
              />
            )}
          </For>
        </div>
        <div class="lc-row" role="radiogroup" aria-label="Icon" style="margin-top:6px">
          <For each={WORKSPACE_ICONS}>
            {(i) => (
              <button class="rm-icon-choice" role="radio" aria-checked={icon() === i} aria-label={`Icon ${i}`} title={i[0].toUpperCase() + i.slice(1)} classList={{ selected: icon() === i }} onClick={() => setIcon(i)}>
                {workspaceIcon(i)}
              </button>
            )}
          </For>
        </div>

        <label class="form-label" style="margin-top:10px">Repositories <span class="lc-dim">({repos().length} selected)</span></label>
        <input class="form-input" placeholder="Filter open, recent and scanned repositories" value={filter()} onInput={e => setFilter(e.currentTarget.value)} />
        <div class="lc-account-list" role="group" aria-label="Repositories">
          <For each={choices()} fallback={<div class="repo-picker-empty">No repository. Use Add folder… or scan project folders.</div>}>
            {(r) => (
              <label class="lc-account-row" title={summaryOf(r.path)?.available === false && !included(r.path) ? 'Folder not found' : undefined}>
                <input type="checkbox" checked={included(r.path)} onChange={() => toggle(r)} disabled={busy() || (summaryOf(r.path)?.available === false && !included(r.path))} />
                <span class="lc-account-name">{r.name}</span>
                <Show when={summaryOf(r.path)?.available === false}><span class="rm-missing">missing</span></Show>
                <span class="lc-dim" title={r.path}>{middleTruncatePath(r.path, 40)}</span>
              </label>
            )}
          </For>
        </div>
        <Show when={error()}>
          <div class="repo-picker-error" role="alert" style="white-space:pre-line"><span>{error()}</span></div>
        </Show>
      </div>
    </ModalFrame>
  );
}
