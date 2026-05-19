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

const inp = {
  background: 'var(--bg-2)',
  border: '1px solid var(--border-strong)',
  'border-radius': '4px',
  padding: '5px 8px',
  color: 'var(--fg)',
  'font-size': '12px',
  width: '100%',
} as const;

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
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: '10px', padding: '12px' }}>
      <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }}>
        <span style={{ 'font-size': '12px', 'font-weight': 600, color: 'var(--fg-2)', 'text-transform': 'uppercase', 'letter-spacing': '0.06em' }}>Git Profiles</span>
        <button class="btn sm primary" onClick={() => setEditing(newProfile())}>+ New</button>
      </div>

      <Show when={editing()}>
        {(p) => (
          <div style={{ border: '1px solid var(--accent)', 'border-radius': '6px', padding: '10px', display: 'flex', 'flex-direction': 'column', gap: '8px', background: 'var(--bg-2)' }}>
            <input
              placeholder="Git user.name"
              value={p().name}
              onInput={(e) => setEditing({ ...p(), name: e.currentTarget.value })}
              style={inp}
            />
            <input
              placeholder="Git user.email"
              value={p().email}
              onInput={(e) => setEditing({ ...p(), email: e.currentTarget.value })}
              style={inp}
            />
            <label style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'font-size': '12px', color: 'var(--fg-3)', cursor: 'pointer' }}>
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
                style={inp}
              />
            </Show>
            <Show when={error()}>
              {(err) => <p style={{ 'font-size': '11px', color: 'var(--rem)', margin: 0 }}>{err()}</p>}
            </Show>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button class="btn sm primary" onClick={save} style={{ flex: 1 }}>Save</button>
              <button class="btn sm" onClick={() => setEditing(null)} style={{ flex: 1 }}>Cancel</button>
            </div>
          </div>
        )}
      </Show>

      <For each={profiles()}>
        {(p) => (
          <div style={{ border: '1px solid var(--border-strong)', 'border-radius': '6px', padding: '8px 10px', display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '8px', background: 'var(--bg-2)' }}>
            <div style={{ 'min-width': 0 }}>
              <div style={{ 'font-size': '12px', 'font-weight': 600, color: 'var(--fg)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{p.name}</div>
              <div style={{ 'font-size': '11px', color: 'var(--fg-4)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{p.email}</div>
              <Show when={p.sign_with_gpg}>
                <div style={{ 'font-size': '10px', color: 'var(--warn)' }}>GPG signed</div>
              </Show>
            </div>
            <div style={{ display: 'flex', gap: '4px', 'flex-shrink': 0 }}>
              <button
                class="btn sm primary"
                onClick={() => apply(p.id)}
                disabled={applying() === p.id}
              >
                {applying() === p.id ? '…' : 'Apply'}
              </button>
              <button class="btn sm" onClick={() => setEditing(p)}>Edit</button>
              <button class="btn sm" style={{ color: 'var(--rem)' }} onClick={() => remove(p.id)}>Delete</button>
            </div>
          </div>
        )}
      </For>

      <Show when={!profiles.loading && profiles()?.length === 0 && !editing()}>
        <p style={{ 'font-size': '12px', color: 'var(--fg-4)', 'text-align': 'center', padding: '12px 0', margin: 0 }}>
          No profiles yet. Create one to manage multiple Git identities.
        </p>
      </Show>
    </div>
  );
}
