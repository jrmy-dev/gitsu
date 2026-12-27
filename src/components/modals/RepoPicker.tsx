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
import { WarningLine } from '../ConfirmDialog';
import { Icon } from '../../icons';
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
import { nextIndex } from '../../utils/a11y';

type Tab = 'open' | 'clone';

const LAST_CLONE_DIR_KEY = 'gitsu_last_clone_dir';
/** A typed or pasted folder path rather than a filter term (drive letter, root, UNC or home). */
const looksLikePath = (f: string) => /^([a-z]:[\\/]|\/|\\\\|~)/i.test(f.trim());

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
  // Not blocking (Clone stays enabled): a warning line under a neutral field, since red means blocked everywhere else.
  const urlLooksWrong = () => !cloneUrlError() && !!cloneUrl().trim() && !looksLikeCloneUrl(cloneUrl());
  const effectiveCloneName = () => (cloneUrl().trim() ? repoNameFromUrl(cloneUrl()) : '');
  const cloneTarget = () =>
    cloneParent() && effectiveCloneName() ? joinPath(cloneParent(), effectiveCloneName()) : '';
  const [cloneOpts, setCloneOpts] = createSignal(EMPTY_CLONE_OPTIONS);
  const clonePayload = createMemo(() => toClonePayload(cloneOpts()));
  const cloneOptsError = () => cloneOptionsError(clonePayload());
  // Why Clone is disabled, written in the footer like the other dialogs; nothing while a clone runs.
  const cloneBlocker = () => {
    if (busy()) return null;
    if (!cloneUrl().trim()) return 'Enter a repository URL';
    if (cloneUrlError()) return cloneUrlError();
    if (!cloneParent().trim()) return 'Choose a destination folder';
    // No folder name can be derived from the URL (cloneTarget is empty).
    if (!cloneTarget()) return 'Enter a repository URL';
    return cloneOptsError();
  };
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

  function selectTab(next: Tab) {
    setTab(next);
    setError(null);
  }

  // APG tabs with automatic activation: arrows, Home and End move to a tab and select it.
  const TABS: Tab[] = ['open', 'clone'];
  function onTabsKey(e: KeyboardEvent) {
    const key = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : e.key;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    const i = nextIndex(TABS.indexOf(tab()), TABS.length, key);
    if (i < 0) return;
    e.preventDefault();
    selectTab(TABS[i]!);
    document.getElementById(`rp-tab-${TABS[i]}`)?.focus();
  }

  const submit = () => {
    if (tab() === 'clone') { void clone(); return; }
    const f = filter().trim();
    // Typed/pasted a path rather than a filter term: open it directly.
    if (looksLikePath(f)) { void openPath(f); return; }
    const first = filtered()[0];
    if (first) activate(first.path);
  };

  return (
    <ModalFrame
      title={tab() === 'clone' ? 'Clone repository' : 'Open repository'}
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
          {/* Cancel sits right before the primary on both tabs; "Cancel clone" takes the same slot. */}
          <Show when={tab() === 'clone'}>
            <Show
              when={busy() === 'clone'}
              fallback={<button class="btn-secondary" onClick={() => closeModal()}>Cancel</button>}
            >
              <button class="btn-secondary" onClick={cancelClone} disabled={cancelling()}>
                {cancelling() ? 'Cancelling…' : 'Cancel clone'}
              </button>
            </Show>
            <Show when={cloneBlocker()}><span class="modal-why" id="rp-clone-why">{cloneBlocker()}</span></Show>
            <button
              class="btn-primary"
              onClick={clone}
              disabled={!cloneUrl().trim() || !cloneTarget() || !!busy() || !!cloneOptsError() || !!cloneUrlError()}
              title={cloneBlocker() ?? undefined}
              aria-describedby={cloneBlocker() ? 'rp-clone-why' : undefined}
              aria-busy={busy() === 'clone' ? 'true' : undefined}
            >
              {busy() === 'clone' ? 'Cloning…' : 'Clone'}
            </button>
          </Show>
        </>
      }
    >
      <div class="repo-picker">
        <div class="repo-picker-tabs" role="tablist" aria-label="Open or clone" onKeyDown={onTabsKey}>
          <button
            id="rp-tab-open" class="scope-btn" role="tab" aria-selected={tab() === 'open'} aria-controls="rp-panel-open"
            tabIndex={tab() === 'open' ? 0 : -1} classList={{ active: tab() === 'open' }} onClick={() => selectTab('open')}
          >Open</button>
          <button
            id="rp-tab-clone" class="scope-btn" role="tab" aria-selected={tab() === 'clone'} aria-controls="rp-panel-clone"
            tabIndex={tab() === 'clone' ? 0 : -1} classList={{ active: tab() === 'clone' }} onClick={() => selectTab('clone')}
          >Clone</button>
        </div>

        <Show when={tab() === 'open'}>
          <div role="tabpanel" id="rp-panel-open" aria-labelledby="rp-tab-open" class="repo-picker-panel">
          <input
            class="form-input"
            autofocus
            aria-label="Filter recent repositories or enter a folder path"
            placeholder="Filter recent repositories, or paste a folder path and press Enter"
            value={filter()}
            onInput={e => { setFilter(e.currentTarget.value); setError(null); }}
          />

          <Show when={error()}>
            {(err) => (
              <div class="repo-picker-error" role="alert">
                <span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span>
                <span class="repo-picker-error-text">
                  {err().message}
                  <Show when={err().detail}><details class="lc-details"><summary>Details</summary><pre class="raw-detail">{err().detail}</pre></details></Show>
                </span>
                <Show when={err().path && recent().some(r => pathKey(r.path) === pathKey(err().path!))}>
                  <button class="btn-secondary repo-picker-error-btn" onClick={() => forget(err().path!)}>Remove from recents</button>
                </Show>
              </div>
            )}
          </Show>

          {/* The empty states say "recent" themselves; a heading over no rows read as an orphan. */}
          <Show when={filtered().length}><div class="repo-picker-section-label">Recent</div></Show>
          <div class="repo-picker-list">
            {/* A typed path is opened, not matched: when opening it failed, the error above already speaks. */}
            <For each={filtered()} fallback={
              <Show when={!(recent().length && looksLikePath(filter()) && error())}>
                <div class="repo-picker-empty" role="status">
                  {recent().length === 0
                    ? 'No recent repositories yet: browse to a folder or drop one on the window.'
                    : looksLikePath(filter()) ? 'Press Enter to open this folder.' : 'No recent repository matches this filter.'}
                </div>
              </Show>
            }>
              {(repo) => (
                // Two sibling buttons, not a button inside a role="button": nested controls are unreachable for assistive tech.
                <div class="recent-repo-row" classList={{ busy: busy() === 'open' }}>
                  <button
                    type="button"
                    class="recent-repo-main"
                    onClick={() => activate(repo.path)}
                    onKeyDown={e => { if (e.key === 'Enter') e.stopPropagation(); }}
                  >
                    <span class="recent-repo-tile">{repo.name.slice(0, 1).toUpperCase()}</span>
                    <span class="recent-repo-text">
                      <span class="recent-repo-name">
                        {repo.name}
                        <Show when={isOpen(repo.path)}><span class="recent-repo-open">open</span></Show>
                      </span>
                      <span class="recent-repo-path" title={repo.path}>{middleTruncatePath(repo.path)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="recent-repo-remove"
                    title="Remove from recents"
                    aria-label={`Remove ${repo.name} from recents`}
                    onClick={() => forget(repo.path)}
                  >{Icon.cross(12)}</button>
                </div>
              )}
            </For>
          </div>
          <div class="repo-picker-hint">Drop a folder anywhere on the window to open it.</div>
          </div>
        </Show>

        <Show when={tab() === 'clone'}>
          <div role="tabpanel" id="rp-panel-clone" aria-labelledby="rp-tab-clone" class="repo-picker-panel">
          <div class="modal-form">
            <label class="form-label" for="rp-clone-url">Repository URL</label>
            {/* While cloning the values stay readable (read-only, not greyed out): they are what the user waits on. */}
            <input
              id="rp-clone-url"
              class="form-input mono"
              classList={{ invalid: !!cloneUrlError() }}
              aria-invalid={!!cloneUrlError()}
              aria-describedby={cloneUrlError() ? 'rp-clone-url-error' : urlLooksWrong() ? 'rp-clone-url-warning' : undefined}
              autofocus
              placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
              value={cloneUrl()}
              readOnly={busy() === 'clone'}
              onInput={e => { setCloneUrl(e.currentTarget.value); setError(null); }}
            />
            <Show when={props.initialCloneUrl && cloneUrl() === props.initialCloneUrl}>
              <div class="repo-picker-hint" role="status">Requested by a gitsu:// link. Check the URL, choose a destination, then press Clone.</div>
            </Show>
            <Show when={cloneUrlError()} fallback={
              <Show when={urlLooksWrong()}>
                <WarningLine id="rp-clone-url-warning" text="This does not look like a Git URL: cloning may fail." />
              </Show>
            }>
              {(msg) => <div class="form-error" id="rp-clone-url-error" role="alert">{msg()}</div>}
            </Show>

            <label class="form-label" for="rp-clone-parent">Clone into folder</label>
            <div style="display:flex;gap:6px">
              <input
                id="rp-clone-parent"
                class="form-input mono"
                style="flex:1"
                placeholder="Choose a parent folder…"
                value={cloneParent()}
                readOnly={busy() === 'clone'}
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
            <CloneProgressView progress={cloneProgress()} url={cloneUrl()} />
          </Show>

          <Show when={error()}>
            {(err) => (
              <div class="repo-picker-error" role="alert">
                <span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span>
                <span class="repo-picker-error-text">{err().message}</span>
              </div>
            )}
          </Show>
          </div>
        </Show>
      </div>
    </ModalFrame>
  );
}
