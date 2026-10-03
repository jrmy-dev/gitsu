import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { setupDialogFocus } from '../utils/a11y';
import { invoke } from '@tauri-apps/api/core';
import { setPrPanelOpen, openModal, appSettings } from '../stores/appStore';
import { getActiveRepo } from '../stores/repoStore';
import type { BranchInfo, PR } from '../types';
import { parseRemoteUrl } from '../utils/shellUtils';
import type { RemoteRepoRef } from '../utils/shellUtils';
import { errorMessage } from '../utils/errorHandler';
import { openExternal } from '../utils/external';
import { showToast } from './Toast';
import { Icon } from '../icons';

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

/**
 * The repository's default branch: what origin/HEAD points to, else the configured default
 * branch, else main/master when they exist.
 */
export function defaultBaseBranch(branches: BranchInfo[], configured: string): string {
  const remoteHead = branches.find(b => !b.is_local && b.name === 'origin/HEAD');
  if (remoteHead) {
    const twin = branches.find(b => !b.is_local && b.name.startsWith('origin/') && b.name !== 'origin/HEAD' && b.target_sha === remoteHead.target_sha
      && (b.name === `origin/${configured}` || b.name === 'origin/main' || b.name === 'origin/master'))
      ?? branches.find(b => !b.is_local && b.name.startsWith('origin/') && b.name !== 'origin/HEAD' && b.target_sha === remoteHead.target_sha);
    if (twin) return twin.name.slice('origin/'.length);
  }
  const names = new Set(branches.map(b => (b.is_local ? b.name : b.name.replace(/^[^/]+\//, ''))));
  if (configured && names.has(configured)) return configured;
  if (names.has('main')) return 'main';
  if (names.has('master')) return 'master';
  return configured || 'main';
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
  const [base, setBase] = createSignal(appSettings().default_branch || 'main');
  const [baseTouched, setBaseTouched] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [generating, setGenerating] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const [branches] = createResource(
    () => repo?.id,
    (repoId) => invoke<BranchInfo[]>('cmd_list_branches', { repoId }).catch(() => [] as BranchInfo[]),
  );
  createEffect(() => {
    const list = branches();
    if (list && !baseTouched()) setBase(defaultBaseBranch(list, appSettings().default_branch));
  });

  /** Tip of a branch name as typed (local first, then origin/<name>). */
  const tipOf = (name: string) => {
    const list = branches() ?? [];
    return list.find(b => b.is_local && b.name === name)?.target_sha
      ?? list.find(b => !b.is_local && b.name === `origin/${name}`)?.target_sha
      ?? list.find(b => b.name === name)?.target_sha
      ?? null;
  };

  const generate = async () => {
    if (!repo || generating()) return;
    const headSha = tipOf(head().trim());
    const baseSha = tipOf(base().trim());
    if (!headSha || !baseSha) { setError('Unknown head or base branch'); return; }
    setGenerating(true);
    setError(null);
    try {
      const text = await invoke<string>('cmd_generate_pr_summary', { repoId: repo.id, baseSha, headSha });
      const trimmed = text.trim();
      // A first "# Title" line fills an empty title; the rest is the description.
      const m = /^#+\s*(.+)\n+([\s\S]*)$/.exec(trimmed);
      if (m && !title().trim()) { setTitle(m[1].trim()); setDescription(m[2].trim()); }
      else setDescription(trimmed);
    } catch (e) {
      setError(errorMessage(e, 'Could not generate a description'));
    } finally {
      setGenerating(false);
    }
  };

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
          <input class="form-input mono" value={base()} onInput={e => { setBaseTouched(true); setBase(e.currentTarget.value); }} />
        </div>
      </div>
      <div class="pr-create-desc-label">
        <label class="form-label">Description</label>
        <button class="btn-secondary pr-generate-btn" onClick={generate} disabled={generating() || busy()} title="Summarize the commits between base and head with AI">
          {generating() ? 'Generating…' : 'Generate description'}
        </button>
      </div>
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

  // Focus moves into the panel and returns to the toolbar button on close.
  let panelEl!: HTMLDivElement;
  onMount(() => onCleanup(setupDialogFocus(panelEl)));

  return (
    <>
      <div class="pr-backdrop" onClick={() => setPrPanelOpen(false)} />
      <div class="pr-slideover" role="dialog" aria-modal="true" aria-label="Pull requests" ref={panelEl}>
        <div class="pr-header">
          <span class="pr-header-icon" aria-hidden="true">{Icon.pullRequest(14)}</span>
          <span class="pr-header-title">
            Pull requests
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
            <div class="pr-empty">
              <span class="pr-empty-icon" aria-hidden="true">{Icon.pullRequest(22)}</span>
              <p class="pr-empty-title">No hosted remote</p>
              <p class="pr-empty-text">
                Pull requests come from GitHub, GitLab or Bitbucket. This repository has no remote on those
                services — add one (for example <code>git remote add origin &lt;url&gt;</code> in the terminal), then
                connect your account so Gitsu can list and create pull requests.
              </p>
              <div class="pr-empty-actions">
                <button class="btn-primary" onClick={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }}>Connect account…</button>
                <button class="btn-secondary" onClick={() => refetch()}>Check again</button>
              </div>
            </div>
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
