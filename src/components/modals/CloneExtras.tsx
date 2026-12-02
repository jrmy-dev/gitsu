// Clone dialog parts: repositories of connected accounts, clone options, progress.
import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { errorMessage } from '../../utils/errorHandler';
import {
  cloneUsesCli, filterHostedRepos, formatCloneProgress,
  EXTRA_FLAG_HINT, type CloneOptionsInput, type CloneOptionsPayload, type CloneProgress, type HostedRepo,
} from '../../utils/cloneOptions';
import '../../styles/lifecycle.css';

type Provider = 'github' | 'gitlab' | 'bitbucket';
const PROVIDERS: { id: Provider; label: string }[] = [
  { id: 'github', label: 'GitHub' }, { id: 'gitlab', label: 'GitLab' }, { id: 'bitbucket', label: 'Bitbucket' },
];

/** Lists the repositories of a connected account; picking one fills the URL. */
export function AccountRepoBrowser(props: { disabled: boolean; onPick: (url: string, repo: HostedRepo) => void }): JSX.Element {
  const [connected] = createResource(async () => {
    const users = await Promise.all(PROVIDERS.map(p =>
      invoke<{ login: string } | null>('cmd_get_provider_user', { provider: p.id }).catch(() => null)));
    return PROVIDERS.flatMap((p, i) => (users[i] ? [{ ...p, login: users[i]!.login }] : []));
  });
  const [provider, setProvider] = createSignal<Provider | null>(null);
  const [repos, setRepos] = createSignal<HostedRepo[]>([]);
  const [page, setPage] = createSignal(0);
  const [hasMore, setHasMore] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal('');
  const [protocol, setProtocol] = createSignal<'https' | 'ssh'>('https');
  const [selected, setSelected] = createSignal<string | null>(null);
  let loadSeq = 0;

  async function load(p: Provider, next: number) {
    const seq = ++loadSeq;
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<{ repos: HostedRepo[]; has_more: boolean }>('cmd_list_provider_repos', { provider: p, page: next });
      if (seq !== loadSeq) return;
      setRepos(prev => (next === 1 ? res.repos : [...prev, ...res.repos]));
      setHasMore(res.has_more);
      setPage(next);
    } catch (e) {
      if (seq === loadSeq) setError(errorMessage(e, 'Could not list repositories'));
    } finally {
      if (seq === loadSeq) setLoading(false);
    }
  }

  function choose(p: Provider) {
    setProvider(p);
    setRepos([]);
    setSelected(null);
    void load(p, 1);
  }

  const shown = createMemo(() => filterHostedRepos(repos(), query()));
  const urlOf = (r: HostedRepo) => (protocol() === 'ssh' && r.ssh_url ? r.ssh_url : r.https_url);
  const pick = (r: HostedRepo) => { setSelected(r.full_name); props.onPick(urlOf(r), r); };

  return (
    <details class="lc-details">
      <summary>Browse repositories of a connected account</summary>
      <Show when={!connected.loading} fallback={<div class="lc-dim">Checking accounts…</div>}>
        <Show when={(connected() ?? []).length > 0} fallback={<div class="lc-dim">No account connected. Add a token in Settings › Accounts.</div>}>
          <div class="lc-row">
            <div class="repo-picker-tabs" role="tablist" aria-label="Account">
              <For each={connected()}>
                {(p) => (
                  <button class="scope-btn" role="tab" aria-selected={provider() === p.id} classList={{ active: provider() === p.id }} disabled={props.disabled} onClick={() => choose(p.id)}>
                    {p.label} <span class="lc-dim">{p.login}</span>
                  </button>
                )}
              </For>
            </div>
            <div class="repo-picker-tabs" role="radiogroup" aria-label="Clone URL protocol" style="margin-left:auto">
              <button class="scope-btn" role="radio" aria-checked={protocol() === 'https'} classList={{ active: protocol() === 'https' }} onClick={() => setProtocol('https')}>HTTPS</button>
              <button class="scope-btn" role="radio" aria-checked={protocol() === 'ssh'} classList={{ active: protocol() === 'ssh' }} onClick={() => setProtocol('ssh')}>SSH</button>
            </div>
          </div>
          <Show when={provider()}>
            <input class="form-input" style="margin-top:6px" placeholder="Filter repositories" value={query()} onInput={e => setQuery(e.currentTarget.value)} disabled={props.disabled} />
            <div class="lc-account-list" role="listbox" aria-label="Repositories">
              <For each={shown()} fallback={<div class="repo-picker-empty">{loading() ? 'Loading…' : 'No repository matches.'}</div>}>
                {(r) => (
                  <button
                    class="lc-account-row"
                    role="option"
                    aria-selected={selected() === r.full_name}
                    classList={{ selected: selected() === r.full_name }}
                    disabled={props.disabled}
                    title={r.description ?? r.full_name}
                    onClick={() => pick(r)}
                  >
                    <span class="lc-account-name">{r.full_name}</span>
                    <Show when={r.private}><span class="lc-badge">private</span></Show>
                  </button>
                )}
              </For>
            </div>
            <div class="lc-row" style="margin-top:4px">
              <span class="lc-dim">{repos().length} loaded{query() ? `, ${shown().length} shown` : ''}</span>
              <Show when={hasMore()}>
                <button class="btn-secondary" style="margin-left:auto" disabled={loading() || props.disabled} onClick={() => void load(provider()!, page() + 1)}>
                  {loading() ? 'Loading…' : 'Load more'}
                </button>
              </Show>
            </div>
            <Show when={error()}><div class="repo-picker-error" role="alert"><span>{error()}</span></div></Show>
          </Show>
        </Show>
      </Show>
    </details>
  );
}

/** Shallow / blobless / single-branch / sparse / submodule options and extra flags. */
export function CloneOptionsFields(props: {
  value: CloneOptionsInput;
  onChange: (v: CloneOptionsInput) => void;
  payload: CloneOptionsPayload;
  url: string;
  error: string | null;
  disabled: boolean;
}): JSX.Element {
  const set = (patch: Partial<CloneOptionsInput>) => props.onChange({ ...props.value, ...patch });
  return (
    <details class="lc-details">
      <summary>Options (shallow, blobless, single branch, sparse checkout, submodules, flags)</summary>
      <div class="lc-grid2">
        <div>
          <label class="form-label" for="clone-depth">Depth <span class="lc-dim">(commits; empty = full history)</span></label>
          <input id="clone-depth" class="form-input" type="number" min="1" value={props.value.depth} disabled={props.disabled} onInput={e => set({ depth: e.currentTarget.value })} />
        </div>
        <div>
          <label class="form-label" for="clone-since">Or history since</label>
          <input id="clone-since" class="form-input" type="date" value={props.value.since} disabled={props.disabled} onInput={e => set({ since: e.currentTarget.value })} />
        </div>
        <div>
          <label class="form-label" for="clone-branch">Branch <span class="lc-dim">(empty = default)</span></label>
          <input id="clone-branch" class="form-input mono" value={props.value.branch} disabled={props.disabled} onInput={e => set({ branch: e.currentTarget.value })} />
        </div>
        <div style="justify-content:flex-end">
          <label class="form-checkbox">
            <input type="checkbox" checked={props.value.singleBranch} disabled={props.disabled} onChange={e => set({ singleBranch: e.currentTarget.checked })} />
            Only this branch
          </label>
        </div>
      </div>
      <label class="form-label" for="clone-sparse">Sparse checkout folders <span class="lc-dim">(one per line; empty = everything)</span></label>
      <textarea id="clone-sparse" class="form-input mono" rows="2" placeholder="src/app" value={props.value.sparse} disabled={props.disabled} onInput={e => set({ sparse: e.currentTarget.value })} />
      <label class="form-checkbox" style="margin-top:8px">
        <input type="checkbox" checked={props.value.recurseSubmodules} disabled={props.disabled} onChange={e => set({ recurseSubmodules: e.currentTarget.checked })} />
        Initialize and update submodules (recursive)
      </label>
      <label class="form-checkbox" style="margin-top:8px">
        <input type="checkbox" checked={props.value.blobless} disabled={props.disabled} onChange={e => set({ blobless: e.currentTarget.checked })} />
        Blobless clone <span class="lc-dim">(--filter=blob:none: file contents are downloaded on demand)</span>
      </label>
      <label class="form-label" for="clone-flags" style="margin-top:8px">Extra git clone flags <span class="lc-dim">(space separated, optional)</span></label>
      <input id="clone-flags" class="form-input mono" placeholder="--no-tags --jobs=4" value={props.value.extraFlags} disabled={props.disabled} aria-describedby="clone-flags-hint" onInput={e => set({ extraFlags: e.currentTarget.value })} />
      <p class="modal-hint" id="clone-flags-hint">{EXTRA_FLAG_HINT}</p>
      <Show when={props.error}><span class="form-error">{props.error}</span></Show>
      <Show when={!props.error && cloneUsesCli(props.payload, props.url)}>
        <p class="modal-hint">
          These options use the Git CLI: it cannot ask for credentials (stored GitHub, GitLab and Bitbucket tokens and your credential
          helper still apply) and shows no transfer percentage.
        </p>
      </Show>
      <Show when={props.value.recurseSubmodules && !cloneUsesCli(props.payload, props.url)}>
        <p class="modal-hint">Submodules are fetched by the Git CLI after the clone and cannot ask for credentials.</p>
      </Show>
    </details>
  );
}

export function CloneProgressView(props: { progress: CloneProgress | null; name: string }): JSX.Element {
  return (
    <div class="lc-progress" role="status">
      <div class="lc-progress-bar">
        <div
          class="lc-progress-fill"
          classList={{ indeterminate: props.progress?.percent == null }}
          style={props.progress?.percent != null ? { width: `${props.progress.percent}%` } : undefined}
        />
      </div>
      <span class="lc-progress-text">{props.progress ? formatCloneProgress(props.progress) : `Connecting to clone ${props.name}…`}</span>
    </div>
  );
}
