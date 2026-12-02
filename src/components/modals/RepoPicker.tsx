import { createSignal, createMemo, For, Show, onCleanup } from 'solid-js';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AccountRepoBrowser, CloneOptionsFields, CloneProgressView } from './CloneExtras';
import { endTask, upsertTask } from '../../stores/taskStore';
import {
  EMPTY_CLONE_OPTIONS, cloneOptionsError, formatCloneProgress, toClonePayload, type CloneProgress,
} from '../../utils/cloneOptions';
import { ModalFrame } from './ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import {
  openRepo, loadRecentRepos, removeRecentRepo, openRepos, switchRepo, adoptRepo, notifyRepoChanged,
} from '../../stores/repoStore';
import type { ManagedRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { errorMessage } from '../../utils/errorHandler';
import { friendlyRepoError } from '../../utils/repoErrors';
import { withBackgroundNotice } from '../../utils/notifications';
import { joinPath, looksLikeCloneUrl, matchesFilter, middleTruncatePath, pathKey, repoNameFromUrl } from '../../utils/shellUtils';
import { validateRemoteUrl } from '../../utils/remotes';

type Tab = 'open' | 'clone';

const LAST_CLONE_DIR_KEY = 'gitsu_last_clone_dir';

export function RepoPicker(props: { onClose?: () => void; initialTab?: Tab; initialFilter?: string; initialCloneUrl?: string }) {
  const [tab, setTab] = createSignal<Tab>(props.initialTab ?? 'open');
  const [filter, setFilter] = createSignal(props.initialFilter ?? '');
  const [recent, setRecent] = createSignal(loadRecentRepos());
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<{ message: string; path?: string; detail?: string } | null>(null);

  const [cloneUrl, setCloneUrl] = createSignal(props.initialCloneUrl ?? '');
  const [cloneParent, setCloneParent] = createSignal<string>((() => {
    try { return localStorage.getItem(LAST_CLONE_DIR_KEY) ?? ''; } catch { return ''; }
  })());
  // The backend picks the folder name itself (same rule as `git clone`); mirrored here for the preview.
  // Same rules as adding a remote: `ext::` / `fd::` run commands, a leading dash is an option.
  const cloneUrlError = () => (cloneUrl().trim() ? validateRemoteUrl(cloneUrl()) : null);
  const effectiveCloneName = () => (cloneUrl().trim() ? repoNameFromUrl(cloneUrl()) : '');
  const cloneTarget = () =>
    cloneParent() && effectiveCloneName() ? joinPath(cloneParent(), effectiveCloneName()) : '';
  const [cloneOpts, setCloneOpts] = createSignal(EMPTY_CLONE_OPTIONS);
  const clonePayload = createMemo(() => toClonePayload(cloneOpts()));
  const cloneOptsError = () => cloneOptionsError(clonePayload());
  const [cloneId, setCloneId] = createSignal<string | null>(null);
  const [cloneProgress, setCloneProgress] = createSignal<CloneProgress | null>(null);
  const [cancelling, setCancelling] = createSignal(false);
  let unlistenProgress: (() => void) | undefined;
  onCleanup(() => unlistenProgress?.());

  const openPaths = createMemo(() => new Set(openRepos().map(r => pathKey(r.path))));
  const isOpen = (path: string) => openPaths().has(pathKey(path));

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
      setError({ ...friendlyRepoError(errorMessage(e, 'Could not open repository'), 'open'), path: p });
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
    if (!url || !target || busy() || cloneOptsError() || cloneUrlError()) return;
    setError(null);
    setBusy('clone');
    setCancelling(false);
    setCloneProgress(null);
    const id = crypto.randomUUID();
    const name = effectiveCloneName();
    setCloneId(id);
    upsertTask({ id, label: `Cloning ${name}`, percent: null });
    try {
      unlistenProgress = await listen<CloneProgress>('clone-progress', (event) => {
        const p = event.payload;
        if (p.clone_id !== id) return;
        if (p.phase === 'warning') {
          showToast(`${name}: cloned with a warning`, 'warn', p.message ?? undefined);
          return;
        }
        setCloneProgress(p);
        upsertTask({ id, label: `Cloning ${name}`, detail: formatCloneProgress(p), percent: p.percent });
      });
    } catch {
      // Not running inside Tauri: no progress events.
    }
    try {
      const repo = await withBackgroundNotice('Clone', name, () => invoke<ManagedRepo>('cmd_clone', {
        url, parentDir: cloneParent().trim(), interactive: true, options: clonePayload(), cloneId: id,
      }));
      try { localStorage.setItem(LAST_CLONE_DIR_KEY, cloneParent()); } catch {}
      adoptRepo(repo);
      notifyRepoChanged();
      showToast(`Cloned ${repo.name}`, 'success', repo.path);
      closeModal();
    } catch (e) {
      setError(friendlyRepoError(errorMessage(e, 'Clone failed'), 'clone'));
    } finally {
      unlistenProgress?.();
      unlistenProgress = undefined;
      endTask(id);
      setCloneId(null);
      setBusy(null);
    }
  }

  async function cancelClone() {
    const id = cloneId();
    if (!id) return;
    setCancelling(true);
    try {
      await invoke('cmd_cancel_clone', { cloneId: id });
    } catch (e) {
      setError({ message: errorMessage(e, 'Could not cancel the clone') });
    }
  }

  function forget(path: string) {
    removeRecentRepo(path);
    setRecent(loadRecentRepos());
    if (error()?.path === path) setError(null);
  }

  function activate(path: string) {
    const existing = openRepos().find(r => pathKey(r.path) === pathKey(path));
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
      title="Open repository"
      subtitle="Open a local repository or clone a remote one"
      width={640}
      onClose={props.onClose}
      busy={busy() === 'clone'}
      onSubmit={submit}
      footer={
        <>
          <Show when={tab() === 'open'}>
            <button class="btn-secondary" onClick={browse} disabled={!!busy()}>Browse…</button>
            <button class="btn-secondary" style="margin-right:auto" onClick={() => openModal('init-repo')} disabled={!!busy()}>New repository…</button>
            <button class="btn-secondary" onClick={() => closeModal()}>Cancel</button>
          </Show>
          <Show when={tab() === 'clone'}>
            <Show
              when={busy() === 'clone'}
              fallback={<button class="btn-secondary" style="margin-right:auto" onClick={() => closeModal()}>Cancel</button>}
            >
              <button class="btn-secondary" style="margin-right:auto" onClick={cancelClone} disabled={cancelling()}>
                {cancelling() ? 'Cancelling…' : 'Cancel clone'}
              </button>
            </Show>
            <button
              class="btn-primary"
              onClick={clone}
              disabled={!cloneUrl().trim() || !cloneTarget() || !!busy() || !!cloneOptsError() || !!cloneUrlError()}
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
                <span>
                  {err().message}
                  <Show when={err().detail}><details class="lc-details"><summary>Details</summary><pre class="raw-detail">{err().detail}</pre></details></Show>
                </span>
                <Show when={err().path && recent().some(r => pathKey(r.path) === pathKey(err().path!))}>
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
                    <div class="recent-repo-path" title={repo.path}>{middleTruncatePath(repo.path)}</div>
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
              classList={{ invalid: !!cloneUrlError() }}
              aria-invalid={!!cloneUrlError()}
              autofocus
              placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
              value={cloneUrl()}
              disabled={busy() === 'clone'}
              onInput={e => { setCloneUrl(e.currentTarget.value); setError(null); }}
            />
            <Show when={props.initialCloneUrl && cloneUrl() === props.initialCloneUrl}>
              <div class="repo-picker-hint" role="status">Requested by a gitsu:// link. Check the URL, choose a destination, then press Clone.</div>
            </Show>
            <Show when={cloneUrlError()} fallback={
              <Show when={cloneUrl().trim() && !looksLikeCloneUrl(cloneUrl())}>
                <div class="repo-picker-hint">This doesn't look like a Git URL — cloning may fail.</div>
              </Show>
            }>
              {(msg) => <div class="form-error" role="alert">{msg()}</div>}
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

            <AccountRepoBrowser disabled={busy() === 'clone'} onPick={(url) => { setCloneUrl(url); setError(null); }} />
            <CloneOptionsFields
              value={cloneOpts()}
              onChange={setCloneOpts}
              payload={clonePayload()}
              url={cloneUrl()}
              error={cloneOptsError()}
              disabled={busy() === 'clone'}
            />
          </div>

          <Show when={busy() === 'clone'}>
            <CloneProgressView progress={cloneProgress()} name={effectiveCloneName()} />
          </Show>

          <Show when={error()}>
            {(err) => <div class="repo-picker-error" role="alert"><span>{err().message}</span></div>}
          </Show>
        </Show>
      </div>
    </ModalFrame>
  );
}
