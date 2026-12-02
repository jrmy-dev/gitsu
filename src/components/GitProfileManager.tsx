import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { GitProfile } from '../types';
import { errorMessage, toastError } from '../utils/errorHandler';
import { showToast } from './Toast';
import { confirm } from './ConfirmDialog';

interface Props {
  repoId: string;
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

  const [profiles, { refetch }] = createResource<GitProfile[]>(async () => {
    try {
      return await invoke<GitProfile[]>('cmd_get_profiles');
    } catch (e) {
      toastError(e, 'Could not load Git profiles');
      return [];
    }
  });

  const save = async () => {
    const p = editing();
    if (!p) return;
    if (!p.name.trim() || !p.email.trim()) { setError('Name and email are required'); return; }
    if (!/^[^\s@]+@[^\s@]+$/.test(p.email.trim())) { setError('Enter a valid email address'); return; }
    setError(null);
    try {
      await invoke('cmd_save_profile', { profile: { ...p, name: p.name.trim(), email: p.email.trim() } });
      setEditing(null);
      showToast('Profile saved', 'success');
      refetch();
    } catch (e: unknown) {
      setError(errorMessage(e, 'Save failed'));
    }
  };

  const remove = async (p: GitProfile) => {
    const ok = await confirm({ title: `Delete Git profile “${p.name}”?`, message: `${p.name} <${p.email}> is removed from your profiles. Repositories already set to it keep their Git config. This cannot be undone.`, confirmLabel: 'Delete profile', dangerConfirm: true });
    if (!ok) return;
    try {
      await invoke('cmd_delete_profile', { id: p.id });
    } catch (e) {
      toastError(e, 'Delete failed');
    }
    refetch();
  };

  const apply = async (p: GitProfile) => {
    if (!props.repoId) return;
    setApplying(p.id);
    try {
      await invoke('cmd_apply_profile', { repoId: props.repoId, profileId: p.id });
      showToast(`Applied ${p.name} to this repository`, 'success', p.email);
    } catch (e) {
      toastError(e, 'Could not apply profile');
    } finally {
      setApplying(null);
    }
  };

  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: '10px', padding: '12px' }}>
      <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }}>
        <h3 class="settings-section-title">Git profiles</h3>
        <button class="btn-secondary provider-btn" onClick={() => setEditing(newProfile())}>New profile</button>
      </div>

      <Show when={editing()}>
        {(p) => (
          <div style={{ border: '1px solid var(--accent)', 'border-radius': '6px', padding: '10px', display: 'flex', 'flex-direction': 'column', gap: '8px', background: 'var(--bg-2)' }}>
            <label class="form-label" for="profile-name">Name (user.name)</label>
            <input
              id="profile-name"
              class="form-input"
              placeholder="Your Name"
              value={p().name}
              onInput={(e) => setEditing({ ...p(), name: e.currentTarget.value })}
            />
            <label class="form-label" for="profile-email">Email (user.email)</label>
            <input
              id="profile-email"
              class="form-input"
              type="email"
              placeholder="you@example.com"
              value={p().email}
              onInput={(e) => setEditing({ ...p(), email: e.currentTarget.value })}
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
              <label class="form-label" for="profile-gpg">GPG key ID</label>
              <input
                id="profile-gpg"
                class="form-input mono"
                value={p().gpg_key_id ?? ''}
                onInput={(e) => setEditing({ ...p(), gpg_key_id: e.currentTarget.value || null })}
              />
            </Show>
            <Show when={error()}>
              {(err) => <p class="form-error" role="alert">{err()}</p>}
            </Show>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button class="btn-primary provider-btn" onClick={save} style={{ flex: 1 }}>Save</button>
              <button class="btn-secondary provider-btn" onClick={() => setEditing(null)} style={{ flex: 1 }}>Cancel</button>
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
                class="btn-secondary provider-btn"
                onClick={() => apply(p)}
                disabled={!props.repoId || applying() === p.id}
                title={props.repoId ? 'Write user.name / user.email to the active repository config' : 'Open a repository to apply a profile'}
              >
                {applying() === p.id ? '…' : 'Apply'}
              </button>
              <button class="btn-secondary provider-btn" onClick={() => setEditing(p)}>Edit</button>
              <button class="btn-secondary provider-btn danger" onClick={() => remove(p)}>Delete</button>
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
