// Long-running background work shown in the status bar (clone, bulk fetch / pull, maintenance).
import { createSignal } from 'solid-js';

export interface BackgroundTask {
  id: string;
  label: string;
  detail?: string;
  /** 0–100, or null when unknown (indeterminate). */
  percent: number | null;
}

const [tasks, setTasks] = createSignal<BackgroundTask[]>([]);
export { tasks };

export function upsertTask(task: BackgroundTask): void {
  setTasks(prev => (prev.some(t => t.id === task.id) ? prev.map(t => (t.id === task.id ? task : t)) : [...prev, task]));
}

export function endTask(id: string): void {
  setTasks(prev => prev.filter(t => t.id !== id));
}
