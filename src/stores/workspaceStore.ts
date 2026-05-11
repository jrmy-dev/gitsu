import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { Workspace } from '../types';

export const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
export const [activeWorkspaceId, setActiveWorkspaceId] = createSignal<string | null>(null);

export const activeWorkspace = () =>
  workspaces().find(w => w.id === activeWorkspaceId()) ?? null;

async function reload() {
  try {
    const ws = await invoke<Workspace[]>('cmd_list_workspaces');
    setWorkspaces(ws);
  } catch {
    setWorkspaces([]);
  }
}

export async function initWorkspaces() {
  await reload();
  // Restore last active from localStorage
  const last = localStorage.getItem('gitsu_active_workspace');
  const all = workspaces();
  if (last && all.find(w => w.id === last)) {
    setActiveWorkspaceId(last);
  } else if (all.length > 0) {
    setActiveWorkspaceId(all[all.length - 1].id);
  }
}

export async function createWorkspace(name: string): Promise<Workspace> {
  const ws = await invoke<Workspace>('cmd_create_workspace', { name });
  await reload();
  setActiveWorkspaceId(ws.id);
  localStorage.setItem('gitsu_active_workspace', ws.id);
  return ws;
}

export async function deleteWorkspace(id: string) {
  await invoke('cmd_delete_workspace', { id });
  await reload();
  if (activeWorkspaceId() === id) {
    const remaining = workspaces();
    const next = remaining[remaining.length - 1]?.id ?? null;
    setActiveWorkspaceId(next);
    if (next) localStorage.setItem('gitsu_active_workspace', next);
    else localStorage.removeItem('gitsu_active_workspace');
  }
}

export async function renameWorkspace(id: string, newName: string) {
  await invoke('cmd_rename_workspace', { id, newName });
  await reload();
}

export function switchWorkspace(id: string) {
  setActiveWorkspaceId(id);
  localStorage.setItem('gitsu_active_workspace', id);
}

export async function addRepo(workspaceId: string, repoPath: string) {
  await invoke('cmd_add_repo_to_workspace', { workspaceId, repoPath });
  await reload();
}

export async function removeRepo(workspaceId: string, repoPath: string) {
  await invoke('cmd_remove_repo_from_workspace', { workspaceId, repoPath });
  await reload();
}
