import { createMemo, createSignal, For, Index, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { confirm } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { appSettings, closeModal, openModal } from '../../stores/appStore';
import { friendlyError } from '../../utils/hosting';
import { exclusive } from '../../gitActions';
import { errorMessage } from '../../utils/errorHandler';
import { ensureAiConsent } from '../../actions/aiActions';
import {
  dropGroup, moveGroup, moveUnits, planFromDraft, planProblem, hunkLabel, recomposeSubtitle, setMessage, splitFiles, toGroupSpecs, unitsByFile,
  type ChangeUnit, type ComposeDraft, type ComposePlan, type ComposeSource,
} from '../../utils/aiCompose';
import { Icon } from '../../icons';
import { StateNotice } from '../hosting/shared';
import '../../styles/ai.css';

interface ComposeOutcome { commits: string[]; backup_ref: string | null; left_over: string[] }

const summaryOf = (message: string) => message.split('\n')[0].trim();

export function AIComposeModal(props: { repoId: string; source: ComposeSource }) {
  const [draft, setDraft] = createSignal<ComposeDraft | null>(null);
  const [plan, setPlan] = createSignal<ComposePlan>({ groups: [], dropped: [] });
  const [phase, setPhase] = createSignal<'idle' | 'loading' | 'review' | 'applying'>('idle');
  const [error, setError] = createSignal<string | null>(null);
  const [skipHooks, setSkipHooks] = createSignal(appSettings().skip_hooks_by_default);
  const [openPatch, setOpenPatch] = createSignal<string | null>(null);

  const isRange = () => props.source.kind === 'range';
  const units = () => draft()?.units ?? [];
  const split = createMemo(() => splitFiles(plan(), units()));
  const problem = () => planProblem(plan());
  const busy = () => phase() === 'loading' || phase() === 'applying';

  onMount(() => { void prepare(); });

  async function prepare() {
    if (busy()) return;
    setError(null);
    if (!(await ensureAiConsent(props.repoId, { feature: 'compose', source: props.source }))) {
      if (!draft()) setPhase('idle');
      return;
    }
    setPhase('loading');
    try {
      const d = await invoke<ComposeDraft>('cmd_ai_compose_prepare', { repoId: props.repoId, source: props.source });
      setDraft(d);
      setPlan(planFromDraft(d));
      setPhase('review');
    } catch (e) {
      setError(errorMessage(e, 'Could not propose commits'));
      setPhase(draft() ? 'review' : 'idle');
    }
  }

  async function apply() {
    const d = draft();
    if (!d || problem() || busy()) return;
    const n = plan().groups.length;
    if (isRange()) {
      const ok = await confirm({
        title: `Rewrite ${d.commits.length} unpushed commit${d.commits.length === 1 ? '' : 's'}?`,
        message: `They will be replaced by ${n} new commit${n === 1 ? '' : 's'} with the same final content${plan().dropped.length ? ' (dropped changes stay staged)' : ''}. A backup ref keeps the original commits.`
          + (d.other_authors?.length
            ? ` Some were written by ${d.other_authors.join(', ')}: a new commit keeps its author only when all its changes come from one original commit; otherwise you are the author and they are credited as Co-authored-by.`
            : ''),
        detail: d.commits.join('\n'),
        // Not red: the backup ref keeps the original commits, so nothing is lost.
        confirmLabel: 'Recompose',
      });
      if (!ok) return;
    }
    setPhase('applying');
    setError(null);
    let outcome: ComposeOutcome | null = null;
    const ran = await exclusive(props.repoId, 'compose commits', async () => {
      try {
        outcome = await invoke<ComposeOutcome>('cmd_ai_compose_apply', {
          repoId: props.repoId,
          source: props.source,
          fingerprint: d.fingerprint,
          groups: toGroupSpecs(plan(), d.units),
          skipHooks: skipHooks(),
        });
      } catch (e) {
        setError(errorMessage(e, 'Could not create the commits'));
      }
    });
    setPhase('review');
    const out = outcome as ComposeOutcome | null;
    if (!ran || !out) return;
    const created = `${out.commits.length} commit${out.commits.length === 1 ? '' : 's'} created`;
    const notes = [
      out.backup_ref ? `Originals kept at ${out.backup_ref}` : '',
      out.left_over.length ? `Left uncommitted: ${out.left_over.join(', ')}` : '',
    ].filter(Boolean).join(' · ');
    showToast(created, 'success', notes || undefined);
    closeModal();
  }

  const targets = (currentKey: string | null) => [
    ...plan().groups.map((g, i) => ({ value: g.key, label: `Commit ${i + 1}: ${summaryOf(g.message) || '(no message)'}` }))
      .filter(t => t.value !== currentKey),
    { value: 'new', label: 'New commit' },
    ...(currentKey === 'drop' ? [] : [{ value: 'drop', label: 'Leave uncommitted' }]),
  ];

  function MoveSelect(p: { ids: string[]; from: string | null; label: string }) {
    return (
      <select
        class="form-input ai-move"
        aria-label={p.label}
        value=""
        disabled={busy()}
        onChange={e => {
          const to = e.currentTarget.value;
          e.currentTarget.value = '';
          if (to) setPlan(moveUnits(plan(), p.ids, to));
        }}
      >
        <option value="">{p.from === 'drop' ? 'Restore to…' : 'Move to…'}</option>
        <For each={targets(p.from)}>{t => <option value={t.value}>{t.label}</option>}</For>
      </select>
    );
  }

  function FileList(p: { ids: string[]; from: string }) {
    return (
      <div class="ai-files">
        <For each={unitsByFile(p.ids, units())}>
          {(file) => (
            <div class="ai-file">
              <div class="ai-file-row">
                <span class="ai-file-path" title={file.path}>{file.path}</span>
                <Show when={split().has(file.path)}><span class="ai-badge" title="Parts of this file are in other commits">split</span></Show>
                <MoveSelect ids={file.units.map(u => u.id)} from={p.from} label={`Move ${file.path}`} />
              </div>
              <For each={file.units}>
                {(u: ChangeUnit) => (
                  <div class="ai-unit">
                    <button class="ai-unit-toggle" onClick={() => setOpenPatch(openPatch() === u.id ? null : u.id)} aria-expanded={openPatch() === u.id}>
                      <span class="ai-unit-label">{u.hunk === null ? u.label : `Hunk ${u.hunk + 1} · ${hunkLabel(u.label)}`}</span>
                      {/* Zero sides are left out: a "−0" on every unit was noise. */}
                      <span class="ai-unit-stat">
                        <Show when={u.added}><span class="add">+{u.added}</span></Show>
                        <Show when={u.added && u.removed}>{' '}</Show>
                        <Show when={u.removed}><span class="rem">−{u.removed}</span></Show>
                      </span>
                    </button>
                    <Show when={file.units.length > 1}>
                      <MoveSelect ids={[u.id]} from={p.from} label={`Move hunk ${(u.hunk ?? 0) + 1} of ${file.path}`} />
                    </Show>
                    <Show when={openPatch() === u.id}>
                      <pre class="ai-patch">{u.patch}</pre>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    );
  }

  const title = () => (isRange() ? 'Recompose unpushed commits' : 'Compose commits');
  const subtitle = () => {
    const d = draft();
    if (!d) return props.source.kind === 'working' ? (props.source.scope === 'staged' ? 'From the staged changes' : 'From all working changes') : 'From the unpushed commits';
    return isRange()
      ? recomposeSubtitle(d.commits.length, d.base)
      : `${d.units.length} change${d.units.length === 1 ? '' : 's'} · review, then create the commits`;
  };

  return (
    <ModalFrame
      title={title()}
      subtitle={subtitle()}
      width="980px"
      busy={phase() === 'applying'}
      footer={
        <>
          {/* Shown exactly while Create commits is (a kept proposal survives a failed regenerate): before the first
              proposal it qualified an action that was not there, and a hidden ticked box must never still apply. */}
          <Show when={!!draft() && phase() !== 'loading'}>
            <label class="ai-skip-hooks" title="Commit without running the pre-commit and commit-msg hooks (like git commit --no-verify)">
              <input type="checkbox" checked={skipHooks()} onChange={e => setSkipHooks(e.currentTarget.checked)} />
              Skip hooks
            </label>
          </Show>
          <Show when={problem() && phase() === 'review'}>
            <span class="ai-problem">{problem()}</span>
          </Show>
          {/* While the error box shows, its Retry is the one way to ask again. */}
          <Show when={phase() !== 'loading' && !error()}>
            <button class="btn-secondary" disabled={busy()} onClick={() => void prepare()}>
              {draft() ? 'Regenerate' : 'Propose commits'}
            </button>
          </Show>
          {/* Initial focus on Cancel, not on "Skip hooks": a reflexive Space must not turn the hooks off. */}
          <button class="btn-secondary" autofocus disabled={phase() === 'applying'} onClick={() => closeModal()}>{error() && !draft() ? 'Done' : 'Cancel'}</button>
          {/* No dead primary under an error with nothing to commit; a proposal kept after a failed regenerate keeps it. */}
          <Show when={phase() !== 'loading' && (!error() || !!draft())}>
            <button class="btn-primary" disabled={!draft() || !!problem() || busy()} onClick={() => void apply()}>
              {phase() === 'applying' ? 'Committing…' : plan().groups.length === 0 ? 'Create commits' : `Create ${plan().groups.length} commit${plan().groups.length === 1 ? '' : 's'}`}
            </button>
          </Show>
        </>
      }
    >
      <div class="ai-compose">
        <Show when={error()}>
          {(msg) => {
            const f = () => friendlyError(msg());
            const unreadable = () => /json|parse|valid/i.test(msg());
            return (
              // The hosting notice, so one failure looks and is toned the same everywhere: amber for a wait, red otherwise.
              <StateNotice tone={f().wait && !unreadable() ? 'warn' : 'error'} icon={Icon.warning(16)}
                title={unreadable() ? "The model's answer could not be used" : f().title}
                text={(unreadable() ? 'It was not in the expected format. Retry, or pick another model in Settings › AI.' : f().hint) || undefined}
                detail={unreadable() || f().title !== 'Something went wrong' ? '' : msg()}>
                <button class="btn-secondary" disabled={busy()} onClick={() => void prepare()}>Retry</button>
                <button class="btn-secondary" onClick={() => openModal('ai-settings')}>AI settings…</button>
              </StateNotice>
            );
          }}
        </Show>
        {/* Always rendered: a live region inserted together with its text is often not announced. */}
        <div class="ai-progress" role="status">
          <Show when={phase() === 'loading'}><span class="spinner" aria-hidden="true" /> Asking the model to group the changes…</Show>
        </div>
        <Show when={phase() === 'idle' && !draft() && !error()}>
          <div class="ai-progress">Nothing was sent.</div>
        </Show>
        <Show when={draft()}>
          {(d) => (
            <>
              <Show when={d().excluded.length > 0}>
                <div class="ai-note ai-note-warn" role="note"><strong>Not sent and not committed</strong> (may contain secrets): {d().excluded.join(', ')}</div>
              </Show>
              <Show when={d().truncated}>
                <div class="ai-note">Some diffs were not sent (maximum input size): the model only saw their file names.</div>
              </Show>
              <ol class="ai-groups">
                <Index each={plan().groups}>
                  {(g, i) => (
                    <li class="ai-group">
                      <div class="ai-group-head">
                        <span class="ai-group-title">Commit {i + 1}</span>
                        <button class="diff-tool-btn" disabled={busy() || i === 0} title="Move up" aria-label="Move commit up" onClick={() => setPlan(moveGroup(plan(), g().key, -1))}>{Icon.chev(12, 'up')}</button>
                        <button class="diff-tool-btn" disabled={busy() || i === plan().groups.length - 1} title="Move down" aria-label="Move commit down" onClick={() => setPlan(moveGroup(plan(), g().key, 1))}>{Icon.chev(12, 'down')}</button>
                        <button class="diff-tool-btn" disabled={busy()} title="Leave these changes uncommitted" onClick={() => setPlan(dropGroup(plan(), g().key))}>Drop</button>
                      </div>
                      <textarea
                        class="form-input ai-message"
                        classList={{ invalid: !g().message.trim() }}
                        aria-label={`Message of commit ${i + 1}`}
                        value={g().message}
                        disabled={busy()}
                        rows={Math.min(6, Math.max(2, g().message.split('\n').length))}
                        onInput={e => setPlan(setMessage(plan(), g().key, e.currentTarget.value))}
                      />
                      <FileList ids={g().units} from={g().key} />
                    </li>
                  )}
                </Index>
              </ol>
              <Show when={plan().dropped.length > 0}>
                <div class="ai-dropped">
                  <div class="ai-group-title">Left uncommitted ({plan().dropped.length})</div>
                  <FileList ids={plan().dropped} from="drop" />
                </div>
              </Show>
            </>
          )}
        </Show>
      </div>
    </ModalFrame>
  );
}
