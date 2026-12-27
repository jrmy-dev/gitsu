import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { GitProfile } from '../types';
import { errorMessage, toastError } from '../utils/errorHandler';
import { showToast } from './Toast';
import { confirm } from './ConfirmDialog';
import '../styles/signing.css';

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
  // The email error sits under its field and marks it; other errors stay above the buttons.
  const [errorField, setErrorField] = createSignal<'email' | null>(null);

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
    if (!p.name.trim() || !p.email.trim()) { setErrorField(null); setError('Name and email are required'); return; }
    if (!/^[^\s@]+@[^\s@]+$/.test(p.email.trim())) { setErrorField('email'); setError('Enter a valid email address'); return; }
    setError(null);
    setErrorField(null);
    try {
      await invoke('cmd_save_profile', { profile: { ...p, name: p.name.trim(), email: p.email.trim() } });
      setEditing(null);
      showToast('Profile saved', 'success');
      refetch();
    } catch (e: unknown) {
      setErrorField(null);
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
    <div class="gp-profiles">
      <div class="lc-row">
        <h3 class="settings-section-title lc-grow">Git profiles</h3>
        {/* One editor at a time: a second New would discard what is being typed. */}
        <button class="btn-secondary" disabled={!!editing()} onClick={() => setEditing(newProfile())}>New profile</button>
      </div>
      <p class="settings-hint">A profile is a name, e-mail and signing key applied to a repository's Git config in one click.</p>

      <Show when={editing()}>
        {(p) => (
          <div class="gp-editor">
            {/* The label names the field and, quieter in mono, the config key it writes. */}
            <label class="form-label" for="profile-name">Name <code class="gc-key">user.name</code></label>
            <input
              id="profile-name"
              class="form-input"
              placeholder="Your name"
              value={p().name}
              onInput={(e) => setEditing({ ...p(), name: e.currentTarget.value })}
            />
            <label class="form-label" for="profile-email">Email <code class="gc-key">user.email</code></label>
            <input
              id="profile-email"
              class="form-input"
              type="email"
              placeholder="you@example.com"
              classList={{ invalid: errorField() === 'email' }}
              aria-invalid={errorField() === 'email'}
              aria-describedby={errorField() === 'email' ? 'profile-error' : undefined}
              value={p().email}
              onInput={(e) => { setEditing({ ...p(), email: e.currentTarget.value }); if (errorField() === 'email') { setErrorField(null); setError(null); } }}
            />
            <Show when={errorField() === 'email' && error()}>
              {(err) => <p class="form-error" id="profile-error" role="alert">{err()}</p>}
            </Show>
            <label class="form-checkbox">
              <input
                type="checkbox"
                checked={p().sign_with_gpg}
                onChange={(e) => setEditing({ ...p(), sign_with_gpg: e.currentTarget.checked })}
              />
              Sign commits
            </label>
            <Show when={p().sign_with_gpg}>
              <label class="form-label" for="profile-gpg">Signing key <code class="gc-key">user.signingkey</code></label>
              <input
                id="profile-gpg"
                class="form-input mono"
                aria-describedby="profile-gpg-hint"
                value={p().gpg_key_id ?? ''}
                onInput={(e) => setEditing({ ...p(), gpg_key_id: e.currentTarget.value || null })}
              />
              {/* Applying a profile writes commit.gpgsign and user.signingkey only, never gpg.format. */}
              <p class="settings-hint" id="profile-gpg-hint">Uses the signature format set in the Signing tab: a key ID or fingerprint for OpenPGP or X.509, a key file for SSH.</p>
            </Show>
            <Show when={errorField() !== 'email' && error()}>
              {(err) => <p class="form-error" role="alert">{err()}</p>}
            </Show>
            <div class="gp-editor-actions">
              <button class="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
              <button class="btn-primary" onClick={save}>Save</button>
            </div>
          </div>
        )}
      </Show>

      <Show when={profiles()?.length}>
        <div class="sg-keys">
          <For each={profiles()}>
            {(p) => (
              <div class="sg-key gp-profile">
                <div class="sg-key-main">
                  <span class="sg-key-name">{p.name}</span>
                  <span class="sg-key-meta">{p.email}{p.sign_with_gpg ? ' · Signs commits' : ''}</span>
                </div>
                <button
                  class="btn-secondary rm-btn"
                  onClick={() => apply(p)}
                  disabled={!props.repoId || applying() === p.id}
                  title={props.repoId ? 'Write user.name / user.email to the active repository config' : 'Open a repository to apply a profile'}
                >
                  {applying() === p.id ? 'Applying…' : 'Apply'}
                </button>
                {/* Quiet text buttons: Apply is the row's action, editing and deleting a profile are rarer. Neutral
                    Delete: the confirm says danger, and a column of red buttons said it once per row. */}
                <button class="keybind-btn" onClick={() => setEditing(p)}>Edit</button>
                <button class="keybind-btn" onClick={() => remove(p)}>Delete</button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={!profiles.loading && profiles()?.length === 0 && !editing()}>
        <p class="settings-hint">No profiles.</p>
      </Show>
    </div>
  );
}
