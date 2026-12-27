// Clone dialog parts: repositories of connected accounts, clone options, progress.
import { createEffect, createMemo, createResource, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { errorMessage } from '../../utils/errorHandler';
import { onRadioKey } from '../../utils/a11y';
import { Icon } from '../../icons';
import {
  cloneUsesCli, extraFlagError, filterHostedRepos, formatCloneProgress, sinceDateError,
  ALLOWED_EXTRA_FLAGS, type CloneOptionsInput, type CloneOptionsPayload, type CloneProgress, type HostedRepo,
} from '../../utils/cloneOptions';
import { plural } from '../../utils/dialogCopy';
import { openModal } from '../../stores/appStore';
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

  // With one account there is nothing to pick: list it as soon as the panel opens (a closed panel makes no request).
  const [open, setOpen] = createSignal(false);
  createEffect(() => {
    const list = connected();
    if (open() && list?.length === 1 && !provider()) choose(list[0].id);
  });

  const shown = createMemo(() => filterHostedRepos(repos(), query()));
  const urlOf = (r: HostedRepo) => (protocol() === 'ssh' && r.ssh_url ? r.ssh_url : r.https_url);
  const pick = (r: HostedRepo) => { setSelected(r.full_name); props.onPick(urlOf(r), r); };

  return (
    <details class="lc-details" onToggle={e => {
      setOpen(e.currentTarget.open);
      // A lone account has no chip to click again: reopening the panel retries a failed listing.
      if (e.currentTarget.open && error() && provider() && !loading()) void load(provider()!, 1);
    }}>
      <summary>Browse repositories of a connected account</summary>
      <Show when={!connected.loading} fallback={<div class="lc-dim">Checking accounts…</div>}>
        <Show when={(connected() ?? []).length > 0} fallback={<div class="lc-dim">No account connected. <button class="link-btn" type="button" onClick={() => openModal('settings', 'accounts')}>Add a token in Settings › Accounts</button>.</div>}>
          <div class="lc-row">
            {/* Same "Provider · login" format as the New repository remote select. */}
            <Show when={connected()!.length > 1} fallback={<span class="lc-account-only">{`${connected()![0].label} · ${connected()![0].login}`}</span>}>
              {/* Picking an account only fills the list below: a single choice (radio group), not tabs. */}
              <div class="repo-picker-tabs" role="radiogroup" aria-label="Account" onKeyDown={onRadioKey}>
                <For each={connected()}>
                  {(p, i) => (
                    <button
                      class="scope-btn" role="radio" aria-checked={provider() === p.id} classList={{ active: provider() === p.id }}
                      tabIndex={(provider() ? provider() === p.id : i() === 0) ? 0 : -1}
                      disabled={props.disabled} onClick={() => choose(p.id)}
                    >
                      {`${p.label} · ${p.login}`}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <div class="repo-picker-tabs" role="radiogroup" aria-label="Clone URL protocol" style="margin-left:auto" onKeyDown={onRadioKey}>
              <button class="scope-btn" role="radio" aria-checked={protocol() === 'https'} tabIndex={protocol() === 'https' ? 0 : -1} classList={{ active: protocol() === 'https' }} onClick={() => setProtocol('https')}>HTTPS</button>
              <button class="scope-btn" role="radio" aria-checked={protocol() === 'ssh'} tabIndex={protocol() === 'ssh' ? 0 : -1} classList={{ active: protocol() === 'ssh' }} onClick={() => setProtocol('ssh')}>SSH</button>
            </div>
          </div>
          <Show when={provider()} fallback={<div class="lc-dim lc-account-foot">Pick an account to list its repositories.</div>}>
            <input class="form-input lc-account-filter" aria-label="Filter repositories" placeholder="Filter repositories" value={query()} onInput={e => setQuery(e.currentTarget.value)} disabled={props.disabled} />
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
            <div class="lc-row lc-account-foot">
              <span class="lc-dim">{shown().length === repos().length ? plural(repos().length, 'repository', 'repositories') : `${shown().length} of ${repos().length} repositories`}</span>
              <Show when={hasMore()}>
                <button class="btn-secondary" style="margin-left:auto" disabled={loading() || props.disabled} onClick={() => void load(provider()!, page() + 1)}>
                  {loading() ? 'Loading…' : 'Load more'}
                </button>
              </Show>
            </div>
            <Show when={error()}>
              <div class="repo-picker-error" role="alert"><span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span><span class="repo-picker-error-text">{error()}</span></div>
            </Show>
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
  // A date or flag error sits right under its own field; only errors that span fields keep the line at the end.
  const sinceError = () => sinceDateError(props.payload.since);
  const flagError = () => props.payload.extra_flags.map(extraFlagError).find(Boolean) ?? null;
  const otherError = () => (props.error && props.error !== sinceError() && props.error !== flagError() ? props.error : null);
  // The flags field is the last one: at the minimum size its error opens below the fold, so bring the line into view.
  let flagErrorEl: HTMLDivElement | undefined;
  createEffect(on(flagError, (err, prev) => {
    if (err && !prev) queueMicrotask(() => flagErrorEl?.scrollIntoView?.({ block: 'nearest' }));
  }));
  return (
    <details class="lc-details">
      <summary>Options <span class="lc-dim">shallow, sparse, submodules, flags</span></summary>
      <div class="lc-grid2">
        <div>
          <label class="form-label" for="clone-depth">Depth in commits</label>
          <input id="clone-depth" class="form-input" type="number" min="1" placeholder="Full history" value={props.value.depth} disabled={props.disabled} onInput={e => set({ depth: e.currentTarget.value })} />
        </div>
        <div>
          <label class="form-label" for="clone-since">Or history since</label>
          {/* Text, not a date input: the native one shows the system locale's mask inside an English UI. */}
          <input
            id="clone-since" class="form-input" type="text" inputmode="numeric" placeholder="YYYY-MM-DD" pattern="\d{4}-\d{2}-\d{2}"
            classList={{ invalid: !!sinceError() }} aria-invalid={!!sinceError()}
            aria-describedby={sinceError() ? 'clone-since-error' : undefined}
            value={props.value.since} disabled={props.disabled} onInput={e => set({ since: e.currentTarget.value })}
          />
          <Show when={sinceError()}><span class="form-error" id="clone-since-error">{sinceError()}</span></Show>
        </div>
        <div>
          <label class="form-label" for="clone-branch">Branch</label>
          <input id="clone-branch" class="form-input mono" placeholder="Default branch" value={props.value.branch} disabled={props.disabled} onInput={e => set({ branch: e.currentTarget.value })} />
        </div>
        <div class="lc-field-check">
          <label class="form-checkbox">
            <input type="checkbox" checked={props.value.singleBranch} disabled={props.disabled} onChange={e => set({ singleBranch: e.currentTarget.checked })} />
            Only this branch
          </label>
        </div>
      </div>
      <label class="form-label" for="clone-sparse">Sparse checkout folders, one per line</label>
      <textarea id="clone-sparse" class="form-input mono" rows="2" placeholder="All folders" value={props.value.sparse} disabled={props.disabled} onInput={e => set({ sparse: e.currentTarget.value })} />
      <label class="form-checkbox">
        <input type="checkbox" checked={props.value.recurseSubmodules} disabled={props.disabled} onChange={e => set({ recurseSubmodules: e.currentTarget.checked })} />
        Initialize and update submodules recursively
      </label>
      <label class="form-checkbox">
        <input type="checkbox" checked={props.value.blobless} disabled={props.disabled} onChange={e => set({ blobless: e.currentTarget.checked })} />
        Blobless clone <span class="lc-dim">Files download on demand</span>
      </label>
      <label class="form-label" for="clone-flags">Extra git clone flags</label>
      <input
        id="clone-flags" class="form-input mono" placeholder="--no-tags --jobs=4" value={props.value.extraFlags} disabled={props.disabled}
        classList={{ invalid: !!flagError() }} aria-invalid={!!flagError()}
        aria-describedby={flagError() ? 'clone-flags-error clone-flags-hint' : 'clone-flags-hint'} onInput={e => set({ extraFlags: e.currentTarget.value })}
      />
      <Show when={flagError()}><div ref={flagErrorEl} class="form-error" id="clone-flags-error">{flagError()}</div></Show>
      <p class="modal-hint lc-flag-list" id="clone-flags-hint">
        Allowed, separated by spaces: <For each={ALLOWED_EXTRA_FLAGS}>{(f) => <><code>{f}</code>{' '}</>}</For>
      </p>
      <Show when={otherError()}><div class="form-error">{otherError()}</div></Show>
      <Show when={!props.error && cloneUsesCli(props.payload, props.url)}>
        <p class="modal-hint">
          These options run the Git CLI: saved account tokens and your credential helper still apply, but it cannot ask for
          credentials and shows no transfer percentage.
        </p>
      </Show>
      <Show when={props.value.recurseSubmodules && !cloneUsesCli(props.payload, props.url)}>
        <p class="modal-hint">Submodules are fetched by the Git CLI after the clone and cannot ask for credentials.</p>
      </Show>
    </details>
  );
}

/** Host of a network clone URL (https, ssh, git, or scp-like user@host:path), null for a local path. */
export function cloneHost(url: string): string | null {
  const u = url.trim();
  if (!/^(https?|ssh|git):\/\//i.test(u) && !/^[^@\s/]+@[^:\s]+:/.test(u)) return null;
  return /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)/i.exec(u)?.[1] ?? null;
}

export function CloneProgressView(props: { progress: CloneProgress | null; url: string }): JSX.Element {
  // Before the first progress event nothing has been received: name only what is known, the host being reached.
  const waiting = () => { const host = cloneHost(props.url); return host ? `Connecting to ${host}…` : 'Preparing the clone…'; };
  const text = () => (props.progress ? formatCloneProgress(props.progress) : waiting());
  // The live region announces each phase once: the counters change many times a second and would flood a screen reader.
  const phase = createMemo(() => (props.progress ? text().split(/ \d| \(/)[0] : text()));
  return (
    <div class="lc-progress">
      <span class="sr-only" role="status">{phase()}</span>
      <div
        class="lc-progress-bar"
        role="progressbar"
        aria-label="Clone progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={props.progress?.percent ?? undefined}
        aria-valuetext={text()}
      >
        <div
          class="lc-progress-fill"
          classList={{ indeterminate: props.progress?.percent == null }}
          style={props.progress?.percent != null ? { width: `${props.progress.percent}%` } : undefined}
        />
      </div>
      <span class="lc-progress-text" aria-hidden="true">{text()}</span>
    </div>
  );
}
