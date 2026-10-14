// Sidebar-only "hide tags" toggle, remembered per repository in localStorage.
import { createSignal } from 'solid-js';

const KEY = 'gitsu_sidebar_hidden_tags';

function load(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const [hidden, setHidden] = createSignal<string[]>(load());

/** The list with `path` added or removed. */
export function toggled(list: string[], path: string, hide: boolean): string[] {
  const rest = list.filter(p => p !== path);
  return hide ? [...rest, path] : rest;
}

export function tagsHidden(repoPath: string | undefined): boolean {
  return !!repoPath && hidden().includes(repoPath);
}

export function setTagsHidden(repoPath: string, hide: boolean): void {
  const next = toggled(hidden(), repoPath, hide);
  setHidden(next);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* the toggle still works for this session */ }
}
