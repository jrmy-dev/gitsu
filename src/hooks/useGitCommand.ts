import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export function useGitCommand<T>(commandName: string) {
  const [data, setData] = createSignal<T | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const execute = async (args: Record<string, unknown> = {}): Promise<T | null> => {
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<T>(commandName, args);
      setData(() => result);
      return result;
    } catch (e) {
      setError(String(e));
      return null;
    } finally {
      setLoading(false);
    }
  };

  return { data, loading, error, execute };
}
