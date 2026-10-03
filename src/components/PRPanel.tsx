import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { setPrPanelOpen, openModal } from '../stores/appStore';
import { getActiveRepo } from '../stores/repoStore';
import type { PR } from '../types';
import { parseRemoteUrl } from '../utils/shellUtils';
import type { RemoteRepoRef } from '../utils/shellUtils';
import { errorMessage } from '../utils/errorHandler';
import { openExternal } from '../utils/external';
import { showToast } from './Toast';

interface PRPanelProps { repoId: string | null }

const PROVIDER_LABEL: Record<RemoteRepoRef['provider'], string> = {
  github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket',
};

export type PRLoadResult =
  | { kind: 'ok'; prs: PR[]; remote: RemoteRepoRef }
  | { kind: 'no-remote' }
  | { kind: 'unauth'; remote: RemoteRepoRef }
  | { kind: 'error'; remote: RemoteRepoRef; message: string };

/** Finds the hosted remote (origin first) of a repo. */
export async function findHostedRemote(repoId: string): Promise<RemoteRepoRef | null> {
  const remotes = await invoke<[string, string][]>('cmd_list_remotes', { repoId }).catch(() => []);
  const ordered = [...remotes].sort(([a], [b]) => (a === 'origin' ? -1 : b === 'origin' ? 1 : 0));
  for (const [, url] of ordered) {
    const parsed = parseRemoteUrl(url);
    if (parsed) return parsed;
  }
  return null;
}

export async function loadPullRequests(repoId: string): Promise<PRLoadResult> {
  const remote = await findHostedRemote(repoId);
  if (!remote) return { kind: 'no-remote' };
  const authed = await invoke<boolean>('cmd_is_provider_authenticated', { provider: remote.provider }).catch(() => false);
  if (!authed) return { kind: 'unauth', remote };
  try {
    const prs = await invoke<PR[]>('cmd_list_prs', {
      provider: remote.provider,
      repoOwner: remote.owner,
      repoName: remote.name,
    });
    return { kind: 'ok', prs, remote };
  } catch (e) {
    return { kind: 'error', remote, message: errorMessage(e, 'Could not load pull requests') };
  }
}

function relativeDate(secs: number): string {
  if (!secs) return '';
  const diff = Math.max(0, Date.now() / 1000 - secs);
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function CreatePRForm(props: { remote: RemoteRepoRef; onCreated: () => void; onCancel: () => void }) {
  const repo = getActiveRepo();
  const [title, setTitle] = createSignal('');
  const [description, setDescription] = createSignal('');
  const [head, setHead] = createSignal(repo?.branch ?? '');
  const [base, setBase] = createSignal('main');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const submit = async () => {
    if (!title().trim() || !head().trim() || !base().trim() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const pr = await invoke<PR>('cmd_create_pr', {
        provider: props.remote.provider,
        repoOwner: props.remote.owner,
        repoName: props.remote.name,
        title: title().trim(),
        description: description().trim() || null,
        head: head().trim(),
        base: base().trim(),
      });
      showToast(`Created pull request #${pr.number}`, 'success', pr.title);
      props.onCreated();
    } catch (e) {
      setError(errorMessage(e, 'Could not create pull request'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="pr-create modal-form">
      <label class="form-label">Title</label>
      <input class="form-input" autofocus value={title()} onInput={e => setTitle(e.currentTarget.value)} placeholder="Short summary of the change" />
      <div class="pr-create-branches">
        <div style="flex:1">
          <label class="form-label">From (head)</label>
          <input class="form-input mono" value={head()} onInput={e => setHead(e.currentTarget.value)} />
        </div>
        <span class="pr-create-arrow">→</span>
        <div style="flex:1">
          <label class="form-label">Into (base)</label>
          <input class="form-input mono" value={base()} onInput={e => setBase(e.currentTarget.value)} />
        </div>
      </div>
      <label class="form-label">Description</label>
      <textarea class="form-input" rows={5} value={description()} onInput={e => setDescription(e.currentTarget.value)} placeholder="Optional" />
      <Show when={error()}><div class="repo-picker-error" role="alert"><span>{error()}</span></div></Show>
      <div class="pr-create-actions">
        <button class="btn-secondary" onClick={props.onCancel} disabled={busy()}>Cancel</button>
        <button class="btn-primary" onClick={submit} disabled={busy() || !title().trim() || !head().trim() || !base().trim()}>
          {busy() ? 'Creating…' : 'Create pull request'}
        </button>
      </div>
      <div class="repo-picker-hint">Push {head() || 'the branch'} first so {PROVIDER_LABEL[props.remote.provider]} can find it.</div>
    </div>
  );
}

export function PRPanel(props: PRPanelProps) {
  const [creating, setCreating] = createSignal(false);
  const [result, { refetch }] = createResource<PRLoadResult, string>(
    () => props.repoId ?? undefined,
    (repoId) => loadPullRequests(repoId),
  );

  const prs = () => {
    const r = result();
    return r?.kind === 'ok' ? r.prs : [];
  };
  const remote = () => {
    const r = result();
    return r && r.kind !== 'no-remote' ? r.remote : null;
  };

  return (
    <>
      <div class="pr-backdrop" onClick={() => setPrPanelOpen(false)} />
      <div class="pr-slideover" role="dialog" aria-label="Pull requests">
        <div class="pr-header">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <circle cx="3" cy="3" r="1.5" stroke="var(--accent-2)" stroke-width="1.2"/>
            <circle cx="3" cy="11" r="1.5" stroke="var(--accent-2)" stroke-width="1.2"/>
            <circle cx="11" cy="3" r="1.5" stroke="var(--accent-2)" stroke-width="1.2"/>
            <path d="M3 4.5V9.5M8.5 5.5C9.5 3.5 11 4.5 11 4.5" stroke="var(--accent-2)" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
          <span class="pr-header-title">
            Pull Requests
            <Show when={remote()}>{(r) => <span class="pr-header-repo">{r().owner}/{r().name}</span>}</Show>
          </span>
          <Show when={result()?.kind === 'ok' && !creating()}>
            <button class="btn-secondary pr-header-btn" onClick={() => setCreating(true)}>New</button>
          </Show>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" onClick={() => refetch()} disabled={result.loading}>↻</button>
          <button class="modal-close-btn" aria-label="Close" onClick={() => setPrPanelOpen(false)}>×</button>
        </div>
        <div class="pr-body">
          <Show when={creating() && remote()}>
            {(r) => (
              <CreatePRForm
                remote={r()}
                onCancel={() => setCreating(false)}
                onCreated={() => { setCreating(false); refetch(); }}
              />
            )}
          </Show>
          <Show when={result.loading}>
            <div class="pr-loading"><div class="spinner" /> Loading pull requests…</div>
          </Show>
          <Show when={!creating()}>
            <For each={prs()}>
              {(pr) => (
                <div
                  class="pr-row"
                  role="button"
                  tabIndex={0}
                  title={`Open #${pr.number} in browser`}
                  onClick={() => openExternal(pr.url)}
                  onKeyDown={e => { if (e.key === 'Enter') openExternal(pr.url); }}
                >
                  <span class={`pr-state-dot pr-state-${pr.state.toLowerCase()}`} />
                  <div class="pr-row-body">
                    <div class="pr-row-meta">
                      <code class="pr-num">#{pr.number}</code>
                      <span class="pr-title">{pr.title}</span>
                    </div>
                    <div class="pr-row-branches">
                      <code>{pr.head_branch}</code>
                      <span>→</span>
                      <code>{pr.base_branch}</code>
                      <span class="pr-row-author">· {pr.author} · {relativeDate(pr.updated_at || pr.created_at)}</span>
                    </div>
                  </div>
                </div>
              )}
            </For>
          </Show>
          <Show when={result()?.kind === 'no-remote'}>
            <p class="staging-empty-hint">No GitHub, GitLab or Bitbucket remote found for this repository.</p>
          </Show>
          <Show when={result()?.kind === 'unauth'}>
            <p class="staging-empty-hint">
              Connect {PROVIDER_LABEL[remote()?.provider ?? 'github']} in{' '}
              <a href="#" onClick={(e) => { e.preventDefault(); setPrPanelOpen(false); openModal('settings', 'accounts'); }}>Settings → Accounts</a>
              {' '}to see pull requests.
            </p>
          </Show>
          <Show when={result()?.kind === 'error' && result()}>
            {(r) => <p class="staging-empty-hint pr-error">{(r() as { message: string }).message}</p>}
          </Show>
          <Show when={result()?.kind === 'ok' && prs().length === 0 && !creating()}>
            <p class="staging-empty-hint">No open pull requests.</p>
          </Show>
        </div>
      </div>
    </>
  );
}
