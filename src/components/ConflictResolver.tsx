import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ConflictDetails, ConflictFile, ConflictStrategy } from '../types';

interface Props {
  repoId: string;
  conflicts: ConflictFile[];
  onAllResolved: () => void;
}

export function ConflictResolver(props: Props) {
  const [selected, setSelected] = createSignal<string | null>(
    props.conflicts[0]?.path ?? null
  );
  const [details, setDetails] = createSignal<ConflictDetails | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [resolved, setResolved] = createSignal<Set<string>>(new Set());

  createEffect(async () => {
    const path = selected();
    if (!path) return;
    setLoading(true);
    try {
      const d = await invoke<ConflictDetails>('cmd_get_conflict_details', {
        repoId: props.repoId,
        path,
      });
      setDetails(d);
    } catch (e) {
      console.error('conflict details error', e);
    } finally {
      setLoading(false);
    }
  });

  const resolve = async (strategy: ConflictStrategy) => {
    const path = selected();
    if (!path) return;
    setLoading(true);
    try {
      await invoke('cmd_resolve_conflict', {
        repoId: props.repoId,
        path,
        strategy: typeof strategy === 'string' ? strategy : JSON.stringify(strategy),
      });
      const next = new Set(resolved());
      next.add(path);
      setResolved(next);
      const remaining = props.conflicts.map((c) => c.path).filter((p) => !next.has(p));
      if (remaining.length === 0) {
        props.onAllResolved();
      } else {
        setSelected(remaining[0]);
      }
    } catch (e) {
      console.error('resolve error', e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div class="flex h-full bg-gray-900">
      {/* File list */}
      <div class="w-56 border-r border-gray-700 flex flex-col">
        <div class="p-3 border-b border-gray-700 text-yellow-400 font-semibold text-sm">
          Conflicts ({props.conflicts.length})
        </div>
        <For each={props.conflicts}>
          {(f) => (
            <button
              onClick={() => setSelected(f.path)}
              class={`text-left px-3 py-2 text-xs truncate border-b border-gray-800 ${
                selected() === f.path
                  ? 'bg-yellow-900 text-yellow-300'
                  : 'text-gray-300 hover:bg-gray-800'
              } ${resolved().has(f.path) ? 'line-through text-gray-500' : ''}`}
            >
              {f.path}
            </button>
          )}
        </For>
      </div>

      {/* Detail */}
      <div class="flex-1 flex flex-col min-w-0">
        <Show when={!loading() && details()}>
          {(d) => (
            <>
              {/* 3-way diff */}
              <div class={`grid gap-2 p-3 flex-1 overflow-auto ${d().base ? 'grid-cols-3' : 'grid-cols-2'}`}>
                <Show when={d().base}>
                  {(base) => (
                    <div class="flex flex-col min-h-0">
                      <div class="text-gray-400 text-xs uppercase mb-1 font-semibold">Base</div>
                      <pre class="flex-1 bg-gray-800 rounded p-2 text-xs text-gray-300 overflow-auto">{base()}</pre>
                    </div>
                  )}
                </Show>
                <div class="flex flex-col min-h-0">
                  <div class="text-blue-400 text-xs uppercase mb-1 font-semibold">Ours (HEAD)</div>
                  <pre class="flex-1 bg-blue-950 rounded p-2 text-xs text-gray-200 overflow-auto">{d().ours}</pre>
                </div>
                <div class="flex flex-col min-h-0">
                  <div class="text-red-400 text-xs uppercase mb-1 font-semibold">Theirs (incoming)</div>
                  <pre class="flex-1 bg-red-950 rounded p-2 text-xs text-gray-200 overflow-auto">{d().theirs}</pre>
                </div>
              </div>

              {/* Action buttons */}
              <div class="flex gap-2 p-3 border-t border-gray-700">
                <button
                  onClick={() => resolve('ours')}
                  disabled={loading()}
                  class="flex-1 py-2 bg-blue-700 hover:bg-blue-600 disabled:opacity-40 text-white text-sm rounded font-medium"
                >
                  Accept Ours
                </button>
                <button
                  onClick={() => resolve('theirs')}
                  disabled={loading()}
                  class="flex-1 py-2 bg-red-700 hover:bg-red-600 disabled:opacity-40 text-white text-sm rounded font-medium"
                >
                  Accept Theirs
                </button>
                <button
                  onClick={() => resolve('both')}
                  disabled={loading()}
                  class="flex-1 py-2 bg-purple-700 hover:bg-purple-600 disabled:opacity-40 text-white text-sm rounded font-medium"
                >
                  Keep Both
                </button>
              </div>
            </>
          )}
        </Show>
        <Show when={loading()}>
          <div class="flex-1 flex items-center justify-center text-gray-500 text-sm">Loading…</div>
        </Show>
      </div>
    </div>
  );
}
