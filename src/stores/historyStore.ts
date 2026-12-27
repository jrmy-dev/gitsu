import { createResource, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, repoVersion } from './repoStore';
import type { RedoPlan, UndoPlan } from '../types';

/**
 * What Undo and Redo would do now in the active repository, shared by the toolbar and the palette so both
 * refuse the same way (the palette offered Redo while the toolbar said "Nothing to redo").
 * Refetched on every repository change; null while the backend cannot say.
 */
const plans = createRoot(() => {
  const source = () => { const id = activeRepoId(); return id ? { id, v: repoVersion() } : undefined; };
  // async + catch: a failed or odd invoke resolves to null instead of leaving the resource errored, which would throw on read.
  const [undoPlan] = createResource(source, async ({ id }) => {
    try { return (await invoke<UndoPlan>('cmd_describe_undo', { repoId: id })) ?? null; } catch { return null; }
  });
  // Redo is offered after an Undo, while HEAD and the branch are still what the Undo left.
  const [redoPlan] = createResource(source, async ({ id }) => {
    try { return (await invoke<RedoPlan>('cmd_describe_redo', { repoId: id })) ?? null; } catch { return null; }
  });
  return { undoPlan, redoPlan };
});

export const { undoPlan, redoPlan } = plans;
