import { createEffect, createResource, createSignal, createUniqueId, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { activeModal, appSettings, closeModal, updateAppSettings } from '../../stores/appStore';
import { exclusive } from '../../gitActions';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { quietFocus } from '../../utils/a11y';
import { loadRepoSettings } from '../../stores/repoSettings';
import {
  commitPointerBlocker, commitSubmodulePointers, confirmUpdateSubmodules, discardChangesBlocker, discardSubmoduleChanges, submodulePathFromUrl,
  type SubmoduleInfo, type SubmoduleRepoSettings,
} from '../../repoTools/submodules';

export function AddSubmoduleModal(props: { repoId: string }) {
  const [url, setUrl] = createSignal('');
  const [path, setPath] = createSignal('');
  const [pathEdited, setPathEdited] = createSignal(false);
  const [branch, setBranch] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const effectivePath = () => (pathEdited() ? path() : submodulePathFromUrl(url()));
  const canAdd = () => !busy() && !!url().trim() && !!effectivePath().trim();

  async function submit() {
    if (!canAdd()) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'add submodule', async () => {
        try {
          await invoke('cmd_add_submodule', { repoId: props.repoId, url: url().trim(), path: effectivePath().trim(), branch: branch().trim() || null });
          showToast('Submodule added', 'success', `${effectivePath()}: staged with .gitmodules. Commit to record it.`);
          closeModal();
        } catch (e) {
          toastError(e, 'Could not add the submodule');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title="Add submodule"
      width={520}
      busy={busy()}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!canAdd()} aria-busy={busy() ? 'true' : undefined} onClick={submit}>{busy() ? 'Cloning…' : 'Add submodule'}</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="sm-add-url">Repository URL</label>
        <input id="sm-add-url" class="form-input mono" autofocus placeholder="https://github.com/org/lib.git" value={url()} onInput={e => setUrl(e.currentTarget.value)} />
        <label class="form-label" for="sm-add-path" style="margin-top:10px">Path in this repository</label>
        <input id="sm-add-path" class="form-input mono" placeholder="libs/lib" value={effectivePath()} onInput={e => { setPath(e.currentTarget.value); setPathEdited(true); }} />
        <label class="form-label" for="sm-add-branch" style="margin-top:10px">Branch to follow</label>
        <input id="sm-add-branch" class="form-input mono" placeholder="Remote default branch" value={branch()} onInput={e => setBranch(e.currentTarget.value)} />
        <p class="settings-hint">Clones the repository into the path and stages it with <code>.gitmodules</code>.</p>
      </div>
    </ModalFrame>
  );
}

export function EditSubmoduleModal(props: { repoId: string }) {
  const sub = activeModal()?.props as SubmoduleInfo;
  const initialBranch = sub.branch === 'HEAD' ? '' : sub.branch;
  const [url, setUrl] = createSignal(sub.url);
  const [branch, setBranch] = createSignal(initialBranch);
  const [busy, setBusy] = createSignal(false);

  async function pointerAction(run: () => Promise<boolean>) {
    setBusy(true);
    try {
      if (await run()) closeModal();
    } finally {
      setBusy(false);
    }
  }

  /** Same act as the sidebar's "Initialize and update": checks out the recorded commit. */
  async function initializeAndUpdate(): Promise<boolean> {
    if (!(await confirmUpdateSubmodules(props.repoId, sub.path))) return false;
    let ok = false;
    await exclusive(props.repoId, 'update submodule', async () => {
      try {
        await invoke('cmd_update_submodules', { repoId: props.repoId, path: sub.path, recursive: false, init: true });
        showToast(`Updated ${sub.path}`, 'success');
        ok = true;
      } catch (e) {
        toastError(e, 'Submodule update failed');
      }
    });
    return ok;
  }

  const changed = () => url().trim() !== sub.url || branch().trim() !== initialBranch;
  const canSave = () => !busy() && !!url().trim() && changed();

  async function submit() {
    if (!canSave()) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'edit submodule', async () => {
        try {
          await invoke('cmd_edit_submodule', {
            repoId: props.repoId,
            path: sub.path,
            url: url().trim() !== sub.url ? url().trim() : null,
            branch: branch().trim() !== initialBranch ? branch().trim() : null,
          });
          showToast('Submodule updated', 'success', `${sub.path}: .gitmodules staged and URL synced`);
          closeModal();
        } catch (e) {
          toastError(e, 'Could not edit the submodule');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title="Edit submodule"
      subtitle={sub.path}
      width={520}
      busy={busy()}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!canSave()} aria-busy={busy() ? 'true' : undefined} onClick={submit}>{busy() ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="sm-edit-url">URL</label>
        <input id="sm-edit-url" class="form-input mono" autofocus value={url()} onInput={e => setUrl(e.currentTarget.value)} />
        <label class="form-label" for="sm-edit-branch" style="margin-top:10px">Branch to follow</label>
        <input id="sm-edit-branch" class="form-input mono" placeholder="Remote default branch" value={branch()} onInput={e => setBranch(e.currentTarget.value)} />
        <p class="settings-hint">Saved in <code>.gitmodules</code>, staged, and synced to the local configuration.</p>

        <div class="form-label" style="font-weight:600;margin-top:16px">Pointer</div>
        <p class="settings-hint">
          This repository records <code>{sub.recorded_sha.slice(0, 7) || 'none'}</code>
          <Show when={sub.pointer_changed}>; the checked-out commit is <code>{sub.sha.slice(0, 7)}</code></Show>.
        </p>
        {/* Not initialized, both pointer actions are dead: the one action that applies takes their place. */}
        <Show
          when={sub.is_initialized}
          fallback={
            <div class="lc-row">
              <span class="settings-hint">This submodule is not initialized.</span>
              <button class="btn-secondary" disabled={busy()} onClick={() => void pointerAction(initializeAndUpdate)}>Initialize and update</button>
            </div>
          }
        >
          <div class="lc-row">
            <button class="btn-secondary" disabled={busy() || !!commitPointerBlocker(sub)} onClick={() => void pointerAction(() => commitSubmodulePointers(props.repoId, sub.path))}>Commit pointer change</button>
            <button class="btn-secondary" disabled={busy() || !!discardChangesBlocker(sub)} onClick={() => void pointerAction(() => discardSubmoduleChanges(props.repoId, sub))}>Discard submodule changes…</button>
          </div>
          <Show when={commitPointerBlocker(sub) || discardChangesBlocker(sub)}>
            <p class="settings-hint">
              <Show when={commitPointerBlocker(sub)}>{(r) => <span>Commit pointer change: {r()}. </span>}</Show>
              <Show when={discardChangesBlocker(sub)}>{(r) => <span>Discard submodule changes: {r()}.</span>}</Show>
            </p>
          </Show>
        </Show>
      </div>
    </ModalFrame>
  );
}

type Choice = 'global' | 'on' | 'off';
const toChoice = (v: boolean | null | undefined): Choice => (v === true ? 'on' : v === false ? 'off' : 'global');
const fromChoice = (c: Choice): boolean | null => (c === 'on' ? true : c === 'off' ? false : null);

/** Global switches (Settings › Git and the submodule settings dialog). */
export function SubmoduleGlobalSettings(props: { title?: string; /** Where the per-repository override lives, from this block's point of view. */ overrideNote?: string }): JSX.Element {
  const s = appSettings;
  return (
    <div class="settings-section modal-form">
      <Show when={props.title}><h3 class="settings-section-title">{props.title}</h3></Show>
      <label class="form-checkbox">
        <input type="checkbox" checked={s().submodule_auto_update} onChange={e => void updateAppSettings({ submodule_auto_update: e.currentTarget.checked })} />
        Update submodules after checkout and pull
      </label>
      <label class="form-checkbox">
        <input type="checkbox" checked={s().submodule_fetch_recursive} onChange={e => void updateAppSettings({ submodule_fetch_recursive: e.currentTarget.checked })} />
        Fetch submodules when fetching
      </label>
      <p class="settings-hint">Only initialized submodules are updated or fetched. {props.overrideNote ?? 'Each repository can override these in its submodule settings.'}</p>
    </div>
  );
}

export function SubmoduleSettingsModal(props: { repoId: string }) {
  const [busy, setBusy] = createSignal(false);
  const [own, { mutate }] = createResource(() => props.repoId, async (repoId) => {
    try { return await invoke<SubmoduleRepoSettings>('cmd_get_submodule_settings', { repoId }); }
    catch (e) { toastError(e, 'Could not read the submodule settings'); return { auto_update: null, fetch_recursive: null }; }
  });

  async function save(next: SubmoduleRepoSettings) {
    setBusy(true);
    try {
      await invoke('cmd_set_submodule_settings', { repoId: props.repoId, settings: next });
      mutate(next);
      void loadRepoSettings(props.repoId).catch(() => {});
    } catch (e) {
      toastError(e, 'Could not save the submodule settings');
    } finally {
      setBusy(false);
    }
  }

  let form: HTMLDivElement | undefined;
  // The repository rows appear once their values load, after the dialog put the focus on the first global switch:
  // that placed focus moves up to the first row. A control the user reached meanwhile keeps it.
  createEffect(on(() => !!own(), (ready) => {
    if (!ready) return;
    queueMicrotask(() => {
      const first = form?.querySelector<HTMLSelectElement>('select:not(:disabled)');
      const active = document.activeElement as HTMLElement | null;
      const placed = !active || active === document.body || active === form?.closest('.modal-frame') || active === form?.querySelector('input[type="checkbox"]');
      if (!first || !placed) return;
      const quiet = !!active?.hasAttribute('data-focus-quiet');
      first.focus();
      if (quiet) quietFocus(first);
    });
  }, { defer: true }));

  const row = (label: string, key: keyof SubmoduleRepoSettings, global: boolean) => {
    const id = createUniqueId();
    return (
    <>
      <label class="form-label" for={id} style="margin-top:10px">{label}</label>
      <select
        id={id}
        class="form-input"
        disabled={busy() || own.loading}
        value={toChoice(own()?.[key])}
        onChange={e => { const cur = own(); if (cur) void save({ ...cur, [key]: fromChoice(e.currentTarget.value as Choice) }); }}
      >
        <For each={[['global', `Use the global setting (${global ? 'on' : 'off'})`], ['on', 'On for this repository'], ['off', 'Off for this repository']] as const}>
          {([v, text]) => <option value={v}>{text}</option>}
        </For>
      </select>
    </>
    );
  };

  return (
    <ModalFrame
      title="Submodule settings"
      width={520}
      busy={busy()}
      footer={<button class="btn-secondary" onClick={closeModal}>Done</button>}
    >
      <div class="modal-form" ref={form}>
        <h3 class="settings-section-title">This repository</h3>
        <Show when={own()}>
          {row('Update submodules after checkout and pull', 'auto_update', appSettings().submodule_auto_update)}
          {row('Fetch submodules when fetching', 'fetch_recursive', appSettings().submodule_fetch_recursive)}
        </Show>
        <h3 class="settings-section-title">All repositories</h3>
        <SubmoduleGlobalSettings overrideNote="The choices for this repository above override these." />
      </div>
    </ModalFrame>
  );
}
