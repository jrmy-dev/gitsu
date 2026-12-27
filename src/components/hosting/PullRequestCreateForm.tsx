// New pull / merge request form: branches, title, description (templates, AI), draft,
// reviewers, assignees, labels and milestone.
import { createEffect, createResource, createSignal, createUniqueId, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import type { BranchInfo, PR } from '../../types';
import { accountArgs, type RemoteRepoRef } from '../../utils/shellUtils';
import { errorMessage } from '../../utils/errorHandler';
import { confirm } from '../ConfirmDialog';
import { showToast } from '../Toast';
import {
  PROVIDER_LABEL, applyTemplate, defaultBaseBranch, isBranchPushed, prBranchChoices, prNoun, repoTarget, templateLabel, toggleIn,
  type PrTemplate, type RepoMetadata, type UserRef,
} from '../../utils/hosting';
import '../../styles/hosting.css';
import { Icon } from '../../icons';
import { invalidateBranchPrs } from '../../stores/branchPrStore';
import { ensureAiConsent } from '../../actions/aiActions';
import { stackCandidates, stackParentFor, stackedOnHint } from '../../utils/prStack';

/** Chosen items as removable chips, plus a select listing the others (also used by the new-issue form). */
export function MultiPick<T>(props: {
  label: string;
  options: T[];
  chosen: T[];
  key: (t: T) => string;
  text: (t: T) => string;
  onChange: (list: T[]) => void;
}) {
  const remaining = () => props.options.filter(o => !props.chosen.some(c => props.key(c) === props.key(o)));
  // The id is made here: each picker instance needs its own, and a caller-supplied one was easy to forget.
  const id = createUniqueId();
  return (
    <div class="hx-pick">
      <label class="form-label" for={id}>{props.label}</label>
      <div class="hx-pick-row">
        <For each={props.chosen}>
          {(c) => (
            <span class="hx-chip">
              {props.text(c)}
              <button class="hx-chip-x" aria-label={`Remove ${props.text(c)}`} onClick={() => props.onChange(toggleIn(props.chosen, c, (a, b) => props.key(a) === props.key(b)))}>{Icon.cross(10)}</button>
            </span>
          )}
        </For>
        <Show when={remaining().length > 0}>
          <select
            id={id}
            class="form-input hx-pick-add"
            aria-label={`Add ${props.label.toLowerCase()}`}
            value=""
            onChange={e => {
              const picked = remaining().find(o => props.key(o) === e.currentTarget.value);
              e.currentTarget.value = '';
              if (picked) props.onChange([...props.chosen, picked]);
            }}
          >
            <option value="">Add…</option>
            <For each={remaining()}>{(o) => <option value={props.key(o)}>{props.text(o)}</option>}</For>
          </select>
        </Show>
      </div>
    </div>
  );
}

export function PullRequestCreateForm(props: { remote: RemoteRepoRef; onCreated: () => void; onCancel: () => void; initialHead?: string; initialBase?: string }) {
  const repo = getActiveRepo();
  const noun = prNoun(props.remote.provider);
  const [title, setTitle] = createSignal('');
  const [description, setDescription] = createSignal('');
  const [head, setHead] = createSignal(props.initialHead ?? repo?.branch ?? '');
  const [base, setBase] = createSignal(props.initialBase ?? (appSettings().default_branch || 'main'));
  const [baseTouched, setBaseTouched] = createSignal(!!props.initialBase);
  const [draft, setDraft] = createSignal(false);
  const [reviewers, setReviewers] = createSignal<UserRef[]>([]);
  const [assignees, setAssignees] = createSignal<UserRef[]>([]);
  const [labels, setLabels] = createSignal<string[]>([]);
  const [milestone, setMilestone] = createSignal<number | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [generating, setGenerating] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const id = createUniqueId();
  // The same-branch message waits for the user to touch a field: the defaults often start equal.
  const [branchesEdited, setBranchesEdited] = createSignal(false);

  const [branches] = createResource(
    () => repo?.id,
    (repoId) => invoke<BranchInfo[]>('cmd_list_branches', { repoId }).catch(() => [] as BranchInfo[]),
  );

  // A branch built on another branch that has an open pull request defaults to that branch.
  const [openPrs] = createResource(
    () => ({ ...accountArgs(props.remote), repoOwner: props.remote.owner, repoName: props.remote.name, state: 'open' }),
    (args) => invoke<PR[]>('cmd_list_prs', args).catch(() => [] as PR[]),
  );
  const [stackedOn] = createResource(
    () => {
      const h = head().trim();
      const prs = openPrs();
      // The default base itself (a custom name LONG_LIVED does not know) is never stacked on a feature branch.
      if (h === defaultBaseBranch(branches() ?? [], appSettings().default_branch)) return undefined;
      return repo && h && prs ? { repoId: repo.id, head: h, prs, candidates: stackCandidates(prs, h) } : undefined;
    },
    async (a) => {
      if (!a.candidates.length) return null;
      const ancestors = await invoke<string[]>('cmd_stack_ancestors', { repoId: a.repoId, head: a.head, candidates: a.candidates }).catch(() => [] as string[]);
      return stackParentFor(a.prs, a.head, ancestors);
    },
  );
  createEffect(() => {
    const list = branches();
    const parent = stackedOn();
    if (baseTouched()) return;
    if (parent) setBase(parent.head_branch);
    else if (list) setBase(defaultBaseBranch(list, appSettings().default_branch));
  });
  const stackHint = () => {
    const parent = stackedOn();
    return parent && base().trim() === parent.head_branch ? stackedOnHint(parent, defaultBaseBranch(branches() ?? [], appSettings().default_branch)) : null;
  };

  const [templates] = createResource(
    () => repo?.id,
    (repoId) => invoke<PrTemplate[]>('cmd_pr_templates', { repoId }).catch(() => [] as PrTemplate[]),
  );
  // A single template fills the empty description, like the hosting services do.
  createEffect(() => {
    const list = templates();
    if (list?.length === 1 && !description().trim()) setDescription(list[0].body);
  });

  const [meta] = createResource(
    () => repoTarget(props.remote),
    (target) => invoke<RepoMetadata>('cmd_pr_metadata', { target }).catch(() => null),
  );
  const users = () => meta()?.users ?? [];
  const userText = (u: UserRef) => (u.name ? `${u.login} (${u.name})` : u.login);

  async function pickTemplate(path: string) {
    const list = templates() ?? [];
    const t = list.find(x => x.path === path);
    if (!t) return;
    const next = applyTemplate(description(), t, list);
    if (next !== null) { setDescription(next); return; }
    if (await confirm({ title: 'Replace the description?', message: `Replace what you wrote with the “${t.name}” template?`, confirmLabel: 'Replace' })) setDescription(t.body);
  }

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
    if (!(await ensureAiConsent(repo.id, { feature: 'pr', base_sha: baseSha, head_sha: headSha }))) return;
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

  const sameBranch = () => !!head().trim() && head().trim() === base().trim();
  const branchChoices = () => prBranchChoices(branches() ?? []);
  const pushed = () => isBranchPushed(branches() ?? [], head());
  const ready = () => !!title().trim() && !!head().trim() && !!base().trim() && !sameBranch() && !busy();
  const whyNot = () => (!title().trim() ? `Enter a title` : !head().trim() || !base().trim() ? 'Choose both branches' : sameBranch() && !branchesEdited() ? 'Head and base are the same branch' : null);

  const submit = async () => {
    if (!ready()) return;
    setBusy(true);
    setError(null);
    try {
      const pr = await invoke<PR & { warning: string | null }>('cmd_create_pr', {
        ...accountArgs(props.remote),
        repoOwner: props.remote.owner,
        repoName: props.remote.name,
        title: title().trim(),
        description: description().trim() || null,
        head: head().trim(),
        base: base().trim(),
        extra: {
          title: '', description: null, head: '', base: '',
          draft: draft(), reviewers: reviewers(), assignees: assignees(), labels: labels(), milestone: milestone(),
        },
      });
      if (pr.warning) showToast(`Created ${noun} #${pr.number}`, 'warn', pr.warning);
      else showToast(`Created ${noun} #${pr.number}`, 'success', pr.title);
      invalidateBranchPrs();
      props.onCreated();
    } catch (e) {
      setError(errorMessage(e, `Could not create the ${noun}`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="pr-create modal-form">
      {/* The form opens under the panel's own header: without a heading its first line was a bare "Title". */}
      <h3 class="hx-issue-heading">New {noun}</h3>
      <label class="form-label" for={`${id}-title`}>Title</label>
      <input id={`${id}-title`} class="form-input" autofocus value={title()} onInput={e => setTitle(e.currentTarget.value)} placeholder="Short summary of the change"
        aria-describedby={!busy() && whyNot() ? `${id}-why` : undefined} />
      <div class="pr-create-branches">
        <div>
          <label class="form-label" for="pr-head">From (head)</label>
          <input id="pr-head" list="pr-branch-choices" class="form-input mono" classList={{ invalid: sameBranch() && branchesEdited() }} aria-invalid={sameBranch() && branchesEdited()} value={head()} onInput={e => { setBranchesEdited(true); setHead(e.currentTarget.value); }} />
        </div>
        <span class="pr-create-arrow" aria-hidden="true">{Icon.chev(12, 'right')}</span>
        <div>
          <label class="form-label" for="pr-base">Into (base)</label>
          <input id="pr-base" list="pr-branch-choices" class="form-input mono" classList={{ invalid: sameBranch() && branchesEdited() }} aria-invalid={sameBranch() && branchesEdited()} value={base()} onInput={e => { setBranchesEdited(true); setBaseTouched(true); setBase(e.currentTarget.value); }} />
        </div>
        <datalist id="pr-branch-choices"><For each={branchChoices()}>{(b) => <option value={b} />}</For></datalist>
      </div>
      <Show when={sameBranch() && branchesEdited()}><span class="form-error" role="alert">Head and base are the same branch: there is nothing to compare.</span></Show>
      <Show when={stackHint()}>{(h) => <p class="hx-hint">{h()}</p>}</Show>
      {/* Always rendered: a live region inserted together with its text is often not announced. */}
      <span class="sr-only" role="status">{stackHint() ?? ''}</span>
      <div class="pr-create-desc-label">
        <label class="form-label" for={`${id}-body`}>Description</label>
        <Show when={(templates() ?? []).length > 0}>
          <select class="form-input hx-template" value="" aria-label="Template" onChange={e => { const v = e.currentTarget.value; e.currentTarget.value = ''; void pickTemplate(v); }}>
            <option value="">Template…</option>
            <For each={templates() ?? []}>{(t) => <option value={t.path}>{templateLabel(t, templates() ?? [])}</option>}</For>
          </select>
        </Show>
        <button class="btn-secondary pr-generate-btn" onClick={generate} disabled={generating() || busy()} title="Summarize the commits between base and head with AI">
          {generating() ? 'Generating…' : 'Generate description'}
        </button>
      </div>
      <textarea id={`${id}-body`} class="form-input resizable" rows={7} value={description()} onInput={e => setDescription(e.currentTarget.value)} placeholder="Markdown, optional" />
      <label class="hx-check">
        <input type="checkbox" checked={draft()} onChange={e => setDraft(e.currentTarget.checked)} />
        Create as draft
      </label>
      <Show when={props.remote.provider !== 'bitbucket'}>
        <Show when={!meta.loading} fallback={<p class="hx-hint">Loading reviewers and labels…</p>}>
          <div class="hx-pick-grid">
            <MultiPick label="Reviewers" options={users()} chosen={reviewers()} key={u => u.id} text={userText} onChange={setReviewers} />
            <MultiPick label="Assignees" options={users()} chosen={assignees()} key={u => u.id} text={userText} onChange={setAssignees} />
            <MultiPick label="Labels" options={(meta()?.labels ?? []).map(l => l.name)} chosen={labels()} key={l => l} text={l => l} onChange={setLabels} />
            <Show when={(meta()?.milestones ?? []).length > 0}>
              <div class="hx-pick">
                <label class="form-label" for={`${id}-milestone`}>Milestone</label>
                <select id={`${id}-milestone`} class="form-input" value={milestone() ?? ''} onChange={e => setMilestone(e.currentTarget.value ? Number(e.currentTarget.value) : null)}>
                  <option value="">None</option>
                  <For each={meta()?.milestones ?? []}>{(m) => <option value={m.id}>{m.title}</option>}</For>
                </select>
              </div>
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={error()}><div class="repo-picker-error" role="alert"><span>{error()}</span></div></Show>
      <div class="pr-create-actions">
        <Show when={!busy() && whyNot()}><span class="modal-why" id={`${id}-why`}>{whyNot()}</span></Show>
        <button class="btn-secondary" onClick={props.onCancel} disabled={busy()}>Cancel</button>
        <button class="btn-primary" onClick={submit} disabled={!ready()} aria-describedby={!busy() && whyNot() ? `${id}-why` : undefined}>
          {busy() ? 'Creating…' : draft() ? 'Create draft' : `Create ${noun}`}
        </button>
      </div>
      <Show when={!!head().trim() && !pushed() && !!branches()}>
        <div class="repo-picker-hint">{head()} is not on the remote yet: push it first so {PROVIDER_LABEL[props.remote.provider]} can find it.</div>
      </Show>
    </div>
  );
}
