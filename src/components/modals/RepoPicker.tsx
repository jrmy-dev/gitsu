import { createSignal, createMemo, For, Show } from 'solid-js';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import {
  openRepo, loadRecentRepos, removeRecentRepo, openRepos, switchRepo,
  setOpenRepos, setActiveRepoId, notifyRepoChanged,
} from '../../stores/repoStore';
import type { ManagedRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { errorMessage } from '../../utils/errorHandler';
import { joinPath, looksLikeCloneUrl, matchesFilter, repoNameFromUrl } from '../../utils/shellUtils';

type Tab = 'open' | 'clone';

const LAST_CLONE_DIR_KEY = 'gitsu_last_clone_dir';

export function RepoPicker(props: { onClose?: () => void; initialTab?: Tab }) {
  const [tab, setTab] = createSignal<Tab>(props.initialTab ?? 'open');
  const [filter, setFilter] = createSignal('');
  const [recent, setRecent] = createSignal(loadRecentRepos());
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<{ message: string; path?: string } | null>(null);

  const [cloneUrl, setCloneUrl] = createSignal('');
  const [cloneParent, setCloneParent] = createSignal<string>((() => {
    try { return localStorage.getItem(LAST_CLONE_DIR_KEY) ?? ''; } catch { return ''; }
  })());
  // The backend picks the folder name itself (same rule as `git clone`); mirrored here for the preview.
  const effectiveCloneName = () => (cloneUrl().trim() ? repoNameFromUrl(cloneUrl()) : '');
  const cloneTarget = () =>
    cloneParent() && effectiveCloneName() ? joinPath(cloneParent(), effectiveCloneName()) : '';

  const openPaths = createMemo(() => new Set(openRepos().map(r => r.path.replace(/\\/g, '/').toLowerCase())));
  const isOpen = (path: string) => openPaths().has(path.replace(/\\/g, '/').toLowerCase());

  const filtered = () => recent().filter(r => matchesFilter(`${r.name} ${r.path}`, filter()));

  async function openPath(path: string) {
    const p = path.trim();
    if (!p || busy()) return;
    setError(null);
    setBusy('open');
    try {
      await openRepo(p);
      closeModal();
    } catch (e) {
      setError({ message: errorMessage(e, 'Could not open repository'), path: p });
    } finally {
      setBusy(null);
    }
  }

  async function browse() {
    try {
      const path = await dialogOpen({ directory: true, multiple: false, title: 'Open a Git repository' });
      if (typeof path === 'string') await openPath(path);
    } catch (e) {
      setError({ message: errorMessage(e, 'Could not open folder dialog') });
    }
  }

  async function browseCloneParent() {
    try {
      const path = await dialogOpen({
        directory: true, multiple: false, title: 'Clone into folder',
        defaultPath: cloneParent() || undefined,
      });
      if (typeof path === 'string') setCloneParent(path);
    } catch (e) {
      setError({ message: errorMessage(e, 'Could not open folder dialog') });
    }
  }

  async function clone() {
    const url = cloneUrl().trim();
    const target = cloneTarget();
    if (!url || !target || busy()) return;
    setError(null);
    setBusy('clone');
    try {
      const repo = await invoke<ManagedRepo>('cmd_clone', { url, parentDir: cloneParent().trim() });
      try { localStorage.setItem(LAST_CLONE_DIR_KEY, cloneParent()); } catch {}
      // cmd_clone registers the repo itself; reuse openRepo for tab/recents bookkeeping.
      try {
        await openRepo(repo?.path ?? target);
      } catch {
        if (repo?.id) {
          setOpenRepos(prev => (prev.some(r => r.id === repo.id) ? prev : [...prev, repo]));
          setActiveRepoId(repo.id);
          notifyRepoChanged();
        }
      }
      showToast(`Cloned ${repo?.name ?? effectiveCloneName()}`, 'success', target);
      closeModal();
    } catch (e) {
      setError({ message: errorMessage(e, 'Clone failed') });
    } finally {
      setBusy(null);
    }
  }

  function forget(path: string) {
    removeRecentRepo(path);
    setRecent(loadRecentRepos());
    if (error()?.path === path) setError(null);
  }

  function activate(path: string) {
    const existing = openRepos().find(r => r.path.replace(/\\/g, '/').toLowerCase() === path.replace(/\\/g, '/').toLowerCase());
    if (existing) { switchRepo(existing.id); closeModal(); return; }
    void openPath(path);
  }

  const submit = () => {
    if (tab() === 'clone') { void clone(); return; }
    const f = filter().trim();
    // Typed/pasted a path rather than a filter term: open it directly.
    if (/^([a-z]:[\\/]|\/|\\\\|~)/i.test(f)) { void openPath(f); return; }
    const first = filtered()[0];
    if (first) activate(first.path);
  };

  return (
    <ModalFrame
      title="Open Repository"
      subtitle="Open a local repository or clone a remote one"
      width={640}
      onClose={props.onClose}
      busy={busy() === 'clone'}
      onSubmit={submit}
      footer={
        <>
          <Show when={tab() === 'open'}>
            <button class="btn-secondary" style="margin-right:auto" onClick={browse} disabled={!!busy()}>Browse…</button>
            <button class="btn-secondary" onClick={() => closeModal()}>Cancel</button>
          </Show>
          <Show when={tab() === 'clone'}>
            <button class="btn-secondary" style="margin-right:auto" onClick={() => closeModal()} disabled={busy() === 'clone'}>Cancel</button>
            <button
              class="btn-primary"
              onClick={clone}
              disabled={!cloneUrl().trim() || !cloneTarget() || !!busy()}
            >
              {busy() === 'clone' ? 'Cloning…' : 'Clone'}
            </button>
          </Show>
        </>
      }
    >
      <div class="repo-picker">
        <div class="repo-picker-tabs" role="tablist">
          <button class="scope-btn" role="tab" aria-selected={tab() === 'open'} classList={{ active: tab() === 'open' }} onClick={() => { setTab('open'); setError(null); }}>Open</button>
          <button class="scope-btn" role="tab" aria-selected={tab() === 'clone'} classList={{ active: tab() === 'clone' }} onClick={() => { setTab('clone'); setError(null); }}>Clone</button>
        </div>

        <Show when={tab() === 'open'}>
          <input
            class="form-input"
            autofocus
            placeholder="Filter recent repositories, or paste a folder path and press Enter"
            value={filter()}
            onInput={e => { setFilter(e.currentTarget.value); setError(null); }}
          />

          <Show when={error()}>
            {(err) => (
              <div class="repo-picker-error" role="alert">
                <span>{err().message}</span>
                <Show when={err().path && recent().some(r => r.path === err().path)}>
                  <button class="btn-secondary repo-picker-error-btn" onClick={() => forget(err().path!)}>Remove from recents</button>
                </Show>
              </div>
            )}
          </Show>

          <div class="repo-picker-section-label">Recent</div>
          <div class="repo-picker-list">
            <For each={filtered()} fallback={
              <div class="repo-picker-empty">
                {recent().length === 0
                  ? 'No recent repositories yet — browse to a folder or drop one on the window.'
                  : 'No recent repository matches this filter.'}
              </div>
            }>
              {(repo) => (
                <div
                  class="recent-repo-row"
                  role="button"
                  tabIndex={0}
                  classList={{ busy: busy() === 'open' }}
                  onClick={() => activate(repo.path)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); activate(repo.path); } }}
                >
                  <div class="recent-repo-tile">{repo.name.slice(0, 1).toUpperCase()}</div>
                  <div style="flex:1;min-width:0">
                    <div class="recent-repo-name">
                      {repo.name}
                      <Show when={isOpen(repo.path)}><span class="recent-repo-open">open</span></Show>
                    </div>
                    <div class="recent-repo-path">{repo.path}</div>
                  </div>
                  <button
                    class="recent-repo-remove"
                    title="Remove from recents"
                    aria-label={`Remove ${repo.name} from recents`}
                    onClick={e => { e.stopPropagation(); forget(repo.path); }}
                  >×</button>
                </div>
              )}
            </For>
          </div>
          <div class="repo-picker-hint">Tip: you can also drop a folder anywhere on the window.</div>
        </Show>

        <Show when={tab() === 'clone'}>
          <div class="modal-form">
            <label class="form-label">Repository URL</label>
            <input
              class="form-input mono"
              autofocus
              placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
              value={cloneUrl()}
              disabled={busy() === 'clone'}
              onInput={e => { setCloneUrl(e.currentTarget.value); setError(null); }}
            />
            <Show when={cloneUrl().trim() && !looksLikeCloneUrl(cloneUrl())}>
              <div class="repo-picker-hint">This doesn't look like a Git URL — cloning may fail.</div>
            </Show>

            <label class="form-label" style="margin-top:10px">Clone into folder</label>
            <div style="display:flex;gap:6px">
              <input
                class="form-input mono"
                style="flex:1"
                placeholder="Choose a parent folder…"
                value={cloneParent()}
                disabled={busy() === 'clone'}
                onInput={e => setCloneParent(e.currentTarget.value)}
              />
              <button class="btn-secondary" onClick={browseCloneParent} disabled={busy() === 'clone'}>Browse…</button>
            </div>

            <Show when={cloneTarget()}>
              <div class="repo-picker-hint">Will clone into <code>{cloneTarget()}</code></div>
            </Show>
          </div>

          <Show when={busy() === 'clone'}>
            <div class="repo-picker-progress">
              <div class="spinner" />
              <span>Cloning {effectiveCloneName()}… this can take a while for large repositories.</span>
            </div>
          </Show>

          <Show when={error()}>
            {(err) => <div class="repo-picker-error" role="alert"><span>{err().message}</span></div>}
          </Show>
        </Show>
      </div>
    </ModalFrame>
  );
}
