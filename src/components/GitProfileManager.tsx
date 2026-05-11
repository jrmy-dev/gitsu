import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { GitProfile } from '../types';

interface Props {
  repoPath: string;
}

function newProfile(): GitProfile {
  return {
    id: crypto.randomUUID(),
    name: '',
    email: '',
    sign_with_gpg: false,
    gpg_key_id: null,
  };
}

export function GitProfileManager(props: Props) {
  const [editing, setEditing] = createSignal<GitProfile | null>(null);
  const [applying, setApplying] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const [profiles, { refetch }] = createResource<GitProfile[]>(() =>
    invoke<GitProfile[]>('cmd_get_profiles').catch(() => [])
  );

  const save = async () => {
    const p = editing();
    if (!p || !p.name.trim() || !p.email.trim()) return;
    setError(null);
    try {
      await invoke('cmd_save_profile', { profile: p });
      setEditing(null);
      refetch();
    } catch (e: unknown) {
      setError(typeof e === 'string' ? e : 'Save failed');
    }
  };

  const remove = async (id: string) => {
    await invoke('cmd_delete_profile', { id });
    refetch();
  };

  const apply = async (id: string) => {
    setApplying(id);
    try {
      await invoke('cmd_apply_profile', { repoPath: props.repoPath, profileId: id });
    } finally {
      setApplying(null);
    }
  };

  return (
    <div class="p-4 space-y-3 max-w-md">
      <div class="flex items-center justify-between mb-2">
        <h3 class="text-white font-semibold">Git Profiles</h3>
        <button
          onClick={() => setEditing(newProfile())}
          class="text-xs px-2 py-1 bg-blue-700 hover:bg-blue-600 text-white rounded"
        >
          + New
        </button>
      </div>

      <Show when={editing()}>
        {(p) => (
          <div class="border border-blue-600 rounded p-3 space-y-2 bg-gray-800">
            <input
              placeholder="Git user.name"
              value={p().name}
              onInput={(e) => setEditing({ ...p(), name: e.currentTarget.value })}
              class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
            />
            <input
              placeholder="Git user.email"
              value={p().email}
              onInput={(e) => setEditing({ ...p(), email: e.currentTarget.value })}
              class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
            />
            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={p().sign_with_gpg}
                onChange={(e) => setEditing({ ...p(), sign_with_gpg: e.currentTarget.checked })}
              />
              Sign commits with GPG
            </label>
            <Show when={p().sign_with_gpg}>
              <input
                placeholder="GPG key ID"
                value={p().gpg_key_id ?? ''}
                onInput={(e) => setEditing({ ...p(), gpg_key_id: e.currentTarget.value || null })}
                class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
              />
            </Show>
            <Show when={error()}>
              {(err) => <p class="text-red-400 text-xs">{err()}</p>}
            </Show>
            <div class="flex gap-2">
              <button onClick={save} class="flex-1 py-1.5 bg-blue-700 hover:bg-blue-600 text-white text-sm rounded">Save</button>
              <button onClick={() => setEditing(null)} class="flex-1 py-1.5 bg-gray-600 hover:bg-gray-500 text-white text-sm rounded">Cancel</button>
            </div>
          </div>
        )}
      </Show>

      <For each={profiles()}>
        {(p) => (
          <div class="border border-gray-700 rounded p-3 flex items-center justify-between">
            <div>
              <p class="text-white text-sm font-medium">{p.name}</p>
              <p class="text-gray-400 text-xs">{p.email}</p>
              <Show when={p.sign_with_gpg}>
                <p class="text-yellow-600 text-xs">GPG signed</p>
              </Show>
            </div>
            <div class="flex gap-2">
              <button
                onClick={() => apply(p.id)}
                disabled={applying() === p.id}
                class="text-xs px-2 py-1 bg-green-800 hover:bg-green-700 text-white rounded disabled:opacity-40"
              >
                {applying() === p.id ? 'Applying…' : 'Apply to repo'}
              </button>
              <button
                onClick={() => setEditing(p)}
                class="text-xs px-2 py-1 bg-gray-700 hover:bg-gray-600 text-white rounded"
              >
                Edit
              </button>
              <button
                onClick={() => remove(p.id)}
                class="text-xs px-2 py-1 bg-red-900 hover:bg-red-800 text-white rounded"
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </For>

      <Show when={!profiles.loading && profiles()?.length === 0 && !editing()}>
        <p class="text-gray-500 text-sm text-center py-4">No profiles yet. Create one to manage multiple Git identities.</p>
      </Show>
    </div>
  );
}
