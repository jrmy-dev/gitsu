import { createEffect, createMemo, createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { adoptRepo, notifyRepoChanged, type ManagedRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { settled } from '../../utils/resource';
import { LoadError } from '../LoadError';
import { validateRefName } from '../../utils/refNames';
import { joinPath } from '../../utils/shellUtils';
import { onRadioKey } from '../../utils/a11y';
import { Icon } from '../../icons';
import { filterTemplates, folderNameError, remoteRepoNameError, toggleTemplate } from '../../utils/initRepo';
import { sortWorkspaces, workspaceBlocker, workspaceLabel, type BitbucketWorkspace } from '../../utils/bitbucketWorkspaces';
import '../../styles/lifecycle.css';

interface LicenseInfo { id: string; name: string; needs_author: boolean }
interface InitDefaults {
  gitignore_templates: string[];
  licenses: LicenseInfo[];
  default_branch: string;
  author: string;
  year: number;
  lfs_version: string | null;
}
interface HostedRepo { full_name: string; https_url: string; ssh_url: string; web_url: string }
interface ProviderUser { login: string }

type RemoteProvider = 'none' | 'github' | 'gitlab' | 'bitbucket';
const PROVIDER_NAME = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' } as const;

// Shared with the clone dialog: the folder new repositories usually go to.
const LAST_DIR_KEY = 'gitsu_last_clone_dir';

export function InitRepoModal() {
  const [defaultsResource, { refetch: refetchDefaults }] = createResource(() => invoke<InitDefaults>('cmd_init_defaults'));
  // Reading a failed resource would throw to the app error boundary, so the dialog only ever reads this.
  const defaults = () => settled(defaultsResource);
  const [accounts] = createResource(async () => {
    const user = (p: string) => invoke<ProviderUser | null>('cmd_get_provider_user', { provider: p }).catch(() => null);
    const [github, gitlab, bitbucket] = await Promise.all([user('github'), user('gitlab'), user('bitbucket')]);
    return { github, gitlab, bitbucket };
  });

  const [parent, setParent] = createSignal((() => { try { return localStorage.getItem(LAST_DIR_KEY) ?? ''; } catch { return ''; } })());
  const [name, setName] = createSignal('');
  const [branch, setBranch] = createSignal<string | null>(null);
  const [description, setDescription] = createSignal('');
  const [query, setQuery] = createSignal('');
  const [templates, setTemplates] = createSignal<string[]>([]);
  const [license, setLicense] = createSignal('');
  const [author, setAuthor] = createSignal<string | null>(null);
  const [year, setYear] = createSignal<number | null>(null);
  const [readme, setReadme] = createSignal(true);
  const [commit, setCommit] = createSignal(true);
  const [lfs, setLfs] = createSignal(false);
  const [remote, setRemote] = createSignal<RemoteProvider>('none');
  // Bitbucket repositories are created in a workspace.
  // The failure is a value: reading a failed resource would throw inside the dialog.
  const [workspaceResult, { refetch: refetchWorkspaces }] = createResource(
    () => (remote() === 'bitbucket' ? accounts()?.bitbucket?.login ?? null : undefined),
    async (login): Promise<{ list: BitbucketWorkspace[]; error: string | null }> => {
      try {
        return { list: sortWorkspaces(await invoke<BitbucketWorkspace[]>('cmd_list_bitbucket_workspaces'), login), error: null };
      } catch (e) {
        return { list: [], error: errorMessage(e, 'Could not list your Bitbucket workspaces') };
      }
    },
  );
  const workspaces = () => workspaceResult()?.list;
  const [workspace, setWorkspace] = createSignal('');
  createEffect(() => { const list = workspaces(); if (list?.length && !workspace()) setWorkspace(list[0].slug); });
  const [isPrivate, setIsPrivate] = createSignal(true);
  const [protocol, setProtocol] = createSignal<'https' | 'ssh'>('https');
  const [busy, setBusy] = createSignal<string | null>(null);
  const [touched, setTouched] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const branchValue = () => branch() ?? defaults()?.default_branch ?? 'main';
  const authorValue = () => author() ?? defaults()?.author ?? '';
  const yearValue = () => year() ?? defaults()?.year ?? new Date().getFullYear();
  const selectedLicense = () => defaults()?.licenses.find(l => l.id === license());
  const shown = createMemo(() => filterTemplates(defaults()?.gitignore_templates ?? [], query(), templates()));
  const lfsAvailable = () => !!defaults()?.lfs_version;
  // A failed defaults load says nothing about Git LFS: the dimmed row names that cause, never "not installed".
  const lfsReason = () =>
    defaultsResource.error ? 'Defaults not loaded' : defaults() && !lfsAvailable() ? 'Git LFS is not installed' : undefined;
  const hasFiles = () => templates().length > 0 || !!license() || readme();

  const nameError = () => folderNameError(name());
  const branchError = () => validateRefName(branchValue(), 'branch');
  const authorError = () => (selectedLicense()?.needs_author && !authorValue().trim() ? 'Enter the copyright holder' : null);
  const workspaceError = () => (remote() === 'bitbucket' ? (workspaceResult()?.error ?? workspaceBlocker(workspaces(), workspace())) : null);
  const remoteError = () => (remote() !== 'none' ? remoteRepoNameError(name().trim()) ?? workspaceError() : null);
  const firstError = () => (!parent().trim() ? 'Choose a parent folder' : null) ?? nameError() ?? branchError() ?? authorError() ?? remoteError();

  const showName = () => (touched() || !!name().trim()) && nameError();

  async function browse() {
    try {
      const path = await dialogOpen({ directory: true, multiple: false, title: 'Create the repository in', defaultPath: parent() || undefined });
      if (typeof path === 'string') setParent(path);
    } catch (e) {
      setError(errorMessage(e, 'Could not open folder dialog'));
    }
  }

  async function create() {
    setTouched(true);
    if (firstError() || busy()) return;
    setError(null);
    setBusy('Creating the repository…');
    let repo: ManagedRepo;
    try {
      repo = await invoke<ManagedRepo>('cmd_init_repository', {
        options: {
          parent_dir: parent().trim(),
          name: name().trim(),
          default_branch: branchValue().trim(),
          gitignore: templates(),
          license: license() || null,
          author: authorValue().trim() || null,
          year: yearValue(),
          readme: readme(),
          description: description().trim() || null,
          initial_commit: commit(),
          lfs: lfs() && lfsAvailable(),
        },
      });
    } catch (e) {
      setError(errorMessage(e, 'Could not create the repository'));
      setBusy(null);
      return;
    }
    try { localStorage.setItem(LAST_DIR_KEY, parent().trim()); } catch {}
    adoptRepo(repo);
    notifyRepoChanged();

    const provider = remote();
    if (provider !== 'none') {
      try {
        setBusy(`Creating ${name().trim()} on ${PROVIDER_NAME[provider]}…`);
        const hosted = await invoke<HostedRepo>('cmd_create_remote_repo', {
          provider, name: name().trim(), description: description().trim() || null, private: isPrivate(),
          workspace: provider === 'bitbucket' ? workspace() : null,
        });
        setBusy('Pushing…');
        const url = protocol() === 'ssh' && hosted.ssh_url ? hosted.ssh_url : hosted.https_url;
        const pushed = await invoke<boolean>('cmd_publish_repo', { repoId: repo.id, url, interactive: true });
        notifyRepoChanged();
        showToast(
          pushed ? `Published ${hosted.full_name}` : `Added origin ${hosted.full_name}`,
          'success',
          pushed ? hosted.web_url : 'Push after your first commit.',
        );
      } catch (e) {
        toastError(e, `Created ${repo.name} locally, but publishing it failed`);
      }
    } else {
      showToast(`Created ${repo.name}`, 'success', repo.path);
    }
    setBusy(null);
    closeModal();
  }

  const connected = (p: 'github' | 'gitlab' | 'bitbucket') => !!accounts()?.[p];

  return (
    <ModalFrame
      title="New repository"
      width={620}
      busy={!!busy()}
      onSubmit={create}
      footer={
        <>
          {/* An error already shown under its field (name, branch, workspace) is not repeated in the footer. */}
          <Show when={!busy() && firstError() && firstError() !== (showName() || branchError()) && firstError() !== workspaceError()}><span class="modal-why" id="init-repo-why">{firstError()}</span></Show>
          <button class="btn-secondary" disabled={!!busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!!busy() || !defaults() || !!firstError()} aria-busy={busy() ? 'true' : undefined} aria-describedby={!busy() && firstError() && firstError() !== (showName() || branchError()) && firstError() !== workspaceError() ? 'init-repo-why' : undefined} onClick={create}>
            {busy() ? 'Creating…' : 'Create repository'}
          </button>
        </>
      }
    >
      <div class="modal-form init-repo">
        <Show when={defaultsResource.error}><LoadError error={defaultsResource.error} fallback="Could not load the repository defaults" onRetry={() => void refetchDefaults()} /></Show>
        <label class="form-label" for="init-parent">Parent folder</label>
        <div class="lc-row">
          <input id="init-parent" class="form-input mono lc-grow" placeholder="Choose a folder…" value={parent()} disabled={!!busy()} onInput={e => setParent(e.currentTarget.value)} />
          <button class="btn-secondary" onClick={browse} disabled={!!busy()}>Browse…</button>
        </div>

        <div class="lc-grid2">
          <div>
            <label class="form-label" for="init-name">Name</label>
            <input id="init-name" class="form-input mono" autofocus spellcheck={false} classList={{ invalid: !!showName() }} aria-invalid={!!showName()} placeholder="my-project" value={name()} disabled={!!busy()} onInput={e => setName(e.currentTarget.value)} />
            <Show when={showName()}><span class="form-error" role="alert">{nameError()}</span></Show>
          </div>
          <div>
            <label class="form-label" for="init-branch">Default branch</label>
            <input id="init-branch" class="form-input mono" spellcheck={false} classList={{ invalid: !!branchError() }} aria-invalid={!!branchError()} value={branchValue()} disabled={!!busy()} onInput={e => setBranch(e.currentTarget.value)} />
            <Show when={branchError()}><span class="form-error" role="alert">{branchError()}</span></Show>
          </div>
        </div>
        <Show when={parent().trim() && name().trim() && !nameError()}>
          <div class="repo-picker-hint">Will create <code>{joinPath(parent().trim(), name().trim())}</code></div>
        </Show>

        <label class="form-label" for="init-desc">Description</label>
        <input id="init-desc" class="form-input" placeholder="A short description" aria-describedby="init-desc-hint" value={description()} disabled={!!busy()} onInput={e => setDescription(e.currentTarget.value)} />
        <div class="settings-hint" id="init-desc-hint">Optional. Used by the README and the remote.</div>

        {/* A failed load shows its error at the top: a filter with nothing to filter and an empty box would only leave a gap. */}
        <Show when={!defaultsResource.error}>
          <label class="form-label" for="init-gitignore">.gitignore templates</label>
          <input id="init-gitignore" class="form-input" placeholder="Filter templates (Node, Python, Rust, macOS…)" value={query()} disabled={!!busy()} onInput={e => setQuery(e.currentTarget.value)} />
          <span class="sr-only" role="status">{/* An empty result is announced by its own line below. */}{defaultsResource.loading || !shown().length ? '' : `${shown().length} template${shown().length === 1 ? '' : 's'}`}</span>
          <div class="lc-template-list" role="group" aria-label=".gitignore templates">
            {/* Loading has no list yet: an empty-list line would be false. */}
            <For each={shown()} fallback={defaultsResource.loading ? null : <span class="lc-dim" role="status">{query().trim() ? 'No template matches.' : 'No templates available.'}</span>}>
              {(t) => (
                <label class="lc-chip" classList={{ selected: templates().includes(t) }}>
                  <input type="checkbox" checked={templates().includes(t)} disabled={!!busy()} onChange={() => setTemplates(s => toggleTemplate(s, t))} />
                  {t}
                </label>
              )}
            </For>
          </div>
        </Show>

        <div class="lc-license-row" classList={{ 'with-holder': !!selectedLicense()?.needs_author }}>
          <div>
            <label class="form-label" for="init-license">License</label>
            <select id="init-license" class="form-input" value={license()} disabled={!!busy()} onChange={e => setLicense(e.currentTarget.value)}>
              <option value="">None</option>
              <For each={defaults()?.licenses ?? []}>{(l) => <option value={l.id}>{l.name}</option>}</For>
            </select>
          </div>
          <Show when={selectedLicense()?.needs_author}>
            <div>
              <label class="form-label" for="init-author">Copyright holder</label>
              <input id="init-author" class="form-input" classList={{ invalid: touched() && !!authorError() }} value={authorValue()} disabled={!!busy()} onInput={e => setAuthor(e.currentTarget.value)} />
            </div>
            <div>
              <label class="form-label" for="init-year">Year</label>
              <input id="init-year" class="form-input" type="text" inputmode="numeric" maxlength="4" value={yearValue()} disabled={!!busy()} onInput={e => {
                // A text field accepts letters: keep the digits only, so what is shown is the year that is used.
                const digits = e.currentTarget.value.replace(/\D/g, '');
                if (digits !== e.currentTarget.value) e.currentTarget.value = digits;
                setYear(Number(digits) || null);
              }} />
            </div>
          </Show>
        </div>

        <label class="form-checkbox form-option">
          <input type="checkbox" checked={readme()} disabled={!!busy()} onChange={e => setReadme(e.currentTarget.checked)} />
          Add a README.md
        </label>
        <label class="form-checkbox">
          <input type="checkbox" checked={commit()} disabled={!!busy() || !hasFiles()} onChange={e => setCommit(e.currentTarget.checked)} />
          Create an initial commit with these files
        </label>

        <label class="form-checkbox" title={lfsReason()}>
          <input type="checkbox" checked={lfs() && lfsAvailable()} disabled={!!busy() || !lfsAvailable()} onChange={e => setLfs(e.currentTarget.checked)} />
          Set up Git LFS
          <Show when={lfsReason()}>{(r) => <span class="form-checkbox-note">{r()}</span>}</Show>
        </label>

        <label class="form-label" for="init-remote">Remote repository</label>
        <select id="init-remote" class="form-input" value={remote()} disabled={!!busy()} onChange={e => setRemote(e.currentTarget.value as RemoteProvider)}>
          <option value="none">None (local only)</option>
          <option value="github" disabled={!connected('github')}>
            GitHub{accounts()?.github ? ` · ${accounts()!.github!.login}` : ': connect an account in Settings › Accounts'}
          </option>
          <option value="gitlab" disabled={!connected('gitlab')}>
            GitLab{accounts()?.gitlab ? ` · ${accounts()!.gitlab!.login}` : ': connect an account in Settings › Accounts'}
          </option>
          <option value="bitbucket" disabled={!connected('bitbucket')}>
            Bitbucket{accounts()?.bitbucket ? ` · ${accounts()!.bitbucket!.login}` : ': connect an account in Settings › Accounts'}
          </option>
        </select>
        <Show when={remote() === 'bitbucket'}>
          {/* Nothing to choose (failed request or no workspace): one load-error line instead of an empty select, as in the fork dialog. */}
          <Show when={workspaceResult.loading || workspaces()?.length} fallback={<>
            <span class="form-label">Workspace</span>
            {/* Keeps the field's id: e2e/audit.mjs scrolls to #init-workspace in the no-workspace scene. */}
            <div id="init-workspace">
              <LoadError error={workspaceError()} fallback="Could not list your Bitbucket workspaces" onRetry={workspaceResult()?.error ? () => void refetchWorkspaces() : undefined} />
            </div>
          </>}>
            {/* One workspace is a fact, not a choice: a select that opens onto nothing else reads as broken. */}
            <Show when={workspaces()?.length !== 1} fallback={<>
              <span class="form-label">Workspace</span>
              <p class="modal-hint" id="init-workspace">{workspaceLabel(workspaces()![0])}</p>
            </>}>
              <label class="form-label" for="init-workspace">Workspace</label>
              <select
                id="init-workspace" class="form-input" value={workspace()} disabled={!!busy() || !workspaces()?.length} onChange={e => setWorkspace(e.currentTarget.value)}
                classList={{ invalid: !!workspaceError() && !workspaceResult.loading }} aria-invalid={!!workspaceError() && !workspaceResult.loading}
              >
                <For each={workspaces() ?? []}>{(w) => <option value={w.slug}>{workspaceLabel(w)}</option>}</For>
              </select>
            </Show>
            <Show when={workspaceError() && !workspaceResult.loading}><span class="form-error" role="alert">{workspaceError()}</span></Show>
          </Show>
        </Show>
        <Show when={remote() !== 'none'}>
          <div class="lc-row" style="margin-top:6px">
            <label class="form-checkbox">
              <input type="checkbox" checked={isPrivate()} disabled={!!busy()} onChange={e => setIsPrivate(e.currentTarget.checked)} />
              Private
            </label>
            <span class="lc-dim" style="margin-left:auto">Remote URL</span>
            <div class="repo-picker-tabs" role="radiogroup" aria-label="Remote URL protocol" onKeyDown={onRadioKey}>
              <button class="scope-btn" role="radio" aria-checked={protocol() === 'https'} tabIndex={protocol() === 'https' ? 0 : -1} classList={{ active: protocol() === 'https' }} onClick={() => setProtocol('https')}>HTTPS</button>
              <button class="scope-btn" role="radio" aria-checked={protocol() === 'ssh'} tabIndex={protocol() === 'ssh' ? 0 : -1} classList={{ active: protocol() === 'ssh' }} onClick={() => setProtocol('ssh')}>SSH</button>
            </div>
          </div>
          <div class="repo-picker-hint">
            Creates an empty repository named <code>{name().trim() || '…'}</code>, adds it as <code>origin</code>
            {commit() && hasFiles() ? ' and pushes the initial commit.' : '. Push after your first commit.'}
          </div>
        </Show>

        <Show when={busy()}>
          <div class="repo-picker-progress"><div class="spinner" /><span>{busy()}</span></div>
        </Show>
        <Show when={error()}>
          <div class="repo-picker-error" role="alert"><span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span><span class="repo-picker-error-text">{error()}</span></div>
        </Show>
      </div>
    </ModalFrame>
  );
}
