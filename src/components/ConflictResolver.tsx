import { createSignal, createEffect, createResource, For, Show, on } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './modals/ModalFrame';
import { activeModal, closeModal } from '../stores/appStore';
import { getActiveRepo } from '../stores/repoStore';
import { showToast } from './Toast';
import { confirm } from './ConfirmDialog';
import { errorMessage, toastError } from '../utils/errorHandler';
import { exclusive } from '../gitActions';
import { abortCommand, canSkipStep, detectRepoState, opLabel, skipCurrentStep, type RepoOpState } from './RepoStateBanner';
import type { ConflictDetails, ConflictFile } from '../types';

type Choice = 'ours' | 'theirs' | 'both' | 'manual';

const CHOICES: { value: Choice; label: string; hint: string }[] = [
  { value: 'ours',   label: 'Ours',   hint: 'Keep the current branch version' },
  { value: 'theirs', label: 'Theirs', hint: 'Take the incoming version' },
  { value: 'both',   label: 'Both',   hint: 'Ours followed by theirs' },
  { value: 'manual', label: 'Edit',   hint: 'Edit the merged file by hand' },
];

export function ConflictResolver() {
  const repoId = () => getActiveRepo()?.id;
  const fromBranch = () => (activeModal()?.props as { fromBranch?: string } | undefined)?.fromBranch;

  const [opState, setOpState] = createSignal<RepoOpState>('none');
  const [resolved, setResolved] = createSignal<string[]>([]);
  const [activePath, setActivePath] = createSignal<string | null>(null);
  const [choices, setChoices] = createSignal<Record<string, Choice>>({});
  const [manualText, setManualText] = createSignal<Record<string, string>>({});
  const [message, setMessage] = createSignal(fromBranch() ? `Merge branch '${fromBranch()}'` : '');
  const [busy, setBusy] = createSignal<string | null>(null);

  const [conflicts, { refetch }] = createResource(repoId, async (id) => {
    try {
      const [files, state] = await Promise.all([
        invoke<ConflictFile[]>('cmd_get_conflicts', { repoId: id }),
        detectRepoState(id),
      ]);
      setOpState(state.kind);
      return files;
    } catch (e) {
      toastError(e, 'Could not load conflicts');
      return [] as ConflictFile[];
    }
  });

  // Keep a valid selection as files get resolved.
  createEffect(on(conflicts, (files) => {
    if (!files) return;
    if (!files.some(f => f.path === activePath())) setActivePath(files[0]?.path ?? null);
  }));

  const active = () => conflicts()?.find(f => f.path === activePath()) ?? null;

  // The working-tree file (with conflict markers) seeds the manual editor.
  // Tagged with its path: while the next file loads, `details()` still holds the previous one.
  const [details] = createResource(
    () => (repoId() && activePath() ? [repoId()!, activePath()!] as const : null),
    async ([id, path]) => {
      try {
        return { path, data: await invoke<ConflictDetails>('cmd_get_conflict_details', { repoId: id, path }), error: null };
      } catch (e) {
        return { path, data: null, error: errorMessage(e, 'Could not read the conflicted file') };
      }
    },
  );
  const detailsFor = (path: string) => {
    const d = details();
    return d && d.path === path ? d : null;
  };

  // Rebase swaps the sides: "ours" is the branch being rebased onto, "theirs" the replayed commit.
  const oursLabel = () => {
    const d = activePath() ? detailsFor(activePath()!)?.data : null;
    if (d?.ours_label) return d.ours_label;
    return opState() === 'rebase' ? 'onto (upstream)' : getActiveRepo()?.branch ?? 'HEAD';
  };
  const theirsLabel = () => {
    const d = activePath() ? detailsFor(activePath()!)?.data : null;
    if (d?.theirs_label) return d.theirs_label;
    if (opState() === 'rebase') return 'commit being rebased';
    return fromBranch() ?? '';
  };

  const choiceFor = (path: string) => choices()[path];
  const setChoice = (path: string, c: Choice) => setChoices(prev => ({ ...prev, [path]: c }));
  // Until edited, the manual editor shows the working-tree file with its conflict markers.
  const manualFor = (path: string) =>
    manualText()[path] ?? (detailsFor(path)?.data?.current ?? '');
  const manualReady = (path: string) => manualText()[path] !== undefined || !!detailsFor(path)?.data;

  const remaining = () => conflicts()?.length ?? 0;
  const loaded = () => conflicts.state === 'ready';

  async function resolveActive() {
    const id = repoId();
    const file = active();
    if (!id || !file) return;
    const choice = choiceFor(file.path);
    if (!choice) return;
    if (choice === 'manual' && !manualReady(file.path)) return;
    const content = choice === 'manual' ? manualFor(file.path) : null;
    if (content !== null && /^(<{7}|={7}|>{7})/m.test(content)) {
      const ok = await confirm({
        title: 'Conflict markers remain',
        message: `${file.path} still contains <<<<<<< / ======= / >>>>>>> markers. Mark it resolved anyway?`,
        confirmLabel: 'Mark resolved',
      });
      if (!ok) return;
    }
    await markDone(file.path, () => invoke('cmd_resolve_conflict', {
      repoId: id, path: file.path, strategy: choice, content,
    }));
  }

  /** Stages the file as it is on disk (resolved in an external editor). */
  async function markResolvedAsIs() {
    const id = repoId();
    const file = active();
    if (!id || !file) return;
    const current = detailsFor(file.path)?.data?.current ?? '';
    if (/^(<{7}|={7}|>{7})/m.test(current)) {
      const ok = await confirm({
        title: 'Conflict markers remain',
        message: `${file.path} on disk still contains <<<<<<< / ======= / >>>>>>> markers. Mark it resolved anyway?`,
        confirmLabel: 'Mark resolved',
      });
      if (!ok) return;
    }
    await markDone(file.path, () => invoke('cmd_mark_conflict_resolved', { repoId: id, path: file.path }));
  }

  async function markDone(path: string, run: () => Promise<unknown>) {
    const id = repoId();
    if (!id) return;
    setBusy('resolve');
    try {
      await exclusive(id, 'conflict resolution', async () => {
        try {
          await run();
          setResolved(prev => [...prev.filter(p => p !== path), path]);
        } catch (e) {
          toastError(e, `Could not resolve ${path}`);
        }
      });
      await refetch();
    } finally {
      setBusy(null);
    }
  }

  async function skip() {
    const id = repoId();
    const state = opState();
    if (!id || !canSkipStep(state)) return;
    setBusy('skip');
    try {
      const finished = await skipCurrentStep(id, state);
      if (finished) closeModal();
      else { setResolved([]); await refetch(); }
    } finally {
      setBusy(null);
    }
  }

  const commitsResult = () => opState() === 'merge' || opState() === 'cherry-pick' || opState() === 'revert';

  async function finish() {
    const id = repoId();
    if (!id || remaining() > 0) return;
    setBusy('finish');
    try {
      await exclusive(id, 'finish', async () => {
        try {
          if (commitsResult()) {
            // Also concludes cherry-pick / revert (keeping the original author); null message = git's default.
            const sha = await invoke<string>('cmd_complete_merge', { repoId: id, message: message().trim() || null });
            showToast(`${opLabel(opState())} completed`, 'success', typeof sha === 'string' ? sha.slice(0, 7) : undefined);
          } else if (opState() === 'rebase') {
            await invoke('cmd_continue_rebase', { repoId: id });
            showToast('Rebase continued', 'success');
          } else {
            showToast('Conflicts resolved', 'success', 'Resolved files are staged — commit them from the staging panel.');
          }
          closeModal();
        } catch (e) {
          toastError(e, opState() === 'rebase' ? 'Could not continue rebase' : `Could not complete ${opLabel(opState()).toLowerCase()}`);
        }
      });
    } finally {
      setBusy(null);
    }
  }

  async function abort() {
    const id = repoId();
    const state = opState();
    if (!id || state === 'none') return;
    const ok = await confirm({
      title: `Abort ${opLabel(state).toLowerCase()}?`,
      message: state === 'rebase'
        ? 'The rebase will stop and the branch will be restored to where it was before the rebase.'
        : `All conflict resolutions will be discarded and the branch restored to its state before the ${opLabel(state).toLowerCase()}.`,
      confirmLabel: 'Abort',
      dangerConfirm: true,
    });
    if (!ok) return;
    setBusy('abort');
    try {
      await exclusive(id, 'abort', async () => {
        try {
          await invoke(abortCommand(state), { repoId: id });
          showToast(`${opLabel(state)} aborted`, 'info');
          closeModal();
        } catch (e) {
          toastError(e, 'Abort failed');
        }
      });
    } finally {
      setBusy(null);
    }
  }

  const finishLabel = () => opState() === 'rebase' ? 'Continue rebase' : commitsResult() ? `Commit ${opLabel(opState()).toLowerCase()}` : 'Done';
  const title = () => opState() === 'none' ? 'Resolve conflicts' : `Resolve ${opLabel(opState()).toLowerCase()} conflicts`;

  return (
    <ModalFrame
      title={title()}
      subtitle={fromBranch() ? `Merging ${fromBranch()} into ${getActiveRepo()?.branch ?? 'HEAD'}` : 'Pick a side or edit each conflicted file, then continue'}
      width="1140px"
      busy={busy() !== null}
      footer={
        <>
          <Show when={opState() !== 'none'}>
            <button class="btn-danger" disabled={busy() !== null} onClick={abort}>
              Abort {opLabel(opState()).toLowerCase()}
            </button>
          </Show>
          <Show when={canSkipStep(opState())}>
            <button class="btn-secondary" disabled={busy() !== null} title="Drop the commit being applied and continue with the next one" onClick={skip}>
              Skip commit
            </button>
          </Show>
          <div class="conflict-footer-status">
            <Show when={loaded()}>
              {remaining() > 0
                ? <span class="conflict-status-bad">{remaining()} unresolved · cannot continue</span>
                : <span class="conflict-status-ok">All conflicts resolved</span>}
            </Show>
          </div>
          <button class="btn-secondary" disabled={busy() !== null} onClick={closeModal}>Close</button>
          <button class="btn-primary" disabled={!loaded() || remaining() > 0 || busy() !== null} onClick={finish}>
            {busy() === 'finish' ? 'Working…' : finishLabel()}
          </button>
        </>
      }
    >
      <div class="conflict-resolver">
        <div class="conflict-file-list">
          <For each={conflicts() ?? []}>
            {(f) => (
              <button
                class="conflict-file-row"
                classList={{ active: activePath() === f.path }}
                onClick={() => setActivePath(f.path)}
                title={f.path}
              >
                <span class="conflict-dot conflict-dot-bad" />
                <span class="conflict-file-name">{f.path}</span>
              </button>
            )}
          </For>
          <For each={resolved().filter(p => !conflicts()?.some(f => f.path === p))}>
            {(p) => (
              <div class="conflict-file-row resolved" title={p}>
                <span class="conflict-dot conflict-dot-ok" />
                <span class="conflict-file-name">{p}</span>
              </div>
            )}
          </For>
        </div>

        <div class="conflict-hunks">
          <Show when={conflicts.loading && !conflicts()}>
            <div class="conflict-empty"><span class="spinner" /> Loading conflicts…</div>
          </Show>

          <Show when={loaded() && remaining() === 0}>
            <div class="conflict-empty">
              <Show
                when={commitsResult()}
                fallback={
                  <span>
                    {opState() === 'rebase'
                      ? 'No conflicts left. Continue the rebase to apply the remaining commits.'
                      : resolved().length ? 'All conflicts resolved.' : 'No conflicted files in this repository.'}
                  </span>
                }
              >
                <div class="conflict-commit-box">
                  <span>All conflicts resolved. Commit the {opLabel(opState()).toLowerCase()}:</span>
                  <textarea
                    class="form-input conflict-commit-msg"
                    placeholder="Commit message (leave empty for git's default)"
                    value={message()}
                    onInput={e => setMessage(e.currentTarget.value)}
                  />
                </div>
              </Show>
            </div>
          </Show>

          <Show when={active()}>
            {(file) => (
              <div class="conflict-hunk-card">
                <div class="conflict-hunk-header">
                  <span class="conflict-hunk-label" title={file().path}>{file().path}</span>
                  <div class="conflict-chips">
                    <For each={CHOICES}>
                      {(c) => (
                        <button
                          class="conflict-chip"
                          classList={{ active: choiceFor(file().path) === c.value }}
                          title={c.hint}
                          onClick={() => setChoice(file().path, c.value)}
                        >
                          {c.label}
                        </button>
                      )}
                    </For>
                  </div>
                  <button
                    class="btn-secondary conflict-resolve-btn"
                    disabled={busy() !== null}
                    title="Stage the file as it is on disk (after editing it in an external editor)"
                    onClick={markResolvedAsIs}
                  >
                    Mark resolved (keep file)
                  </button>
                  <button
                    class="btn-primary conflict-resolve-btn"
                    disabled={!choiceFor(file().path) || busy() !== null || (choiceFor(file().path) === 'manual' && !manualReady(file().path))}
                    onClick={resolveActive}
                  >
                    {busy() === 'resolve' ? 'Saving…' : 'Mark resolved'}
                  </button>
                </div>
                <Show when={detailsFor(file().path)?.error}>
                  {(err) => <div class="conflict-details-error" role="alert">{err()}</div>}
                </Show>

                <Show
                  when={choiceFor(file().path) === 'manual'}
                  fallback={
                    <div class="conflict-three-pane">
                      <div class="conflict-pane" classList={{ chosen: ['ours', 'both'].includes(choiceFor(file().path) ?? '') }}>
                        <div class="conflict-pane-header conflict-ours">Ours · {oursLabel()}</div>
                        <pre class="conflict-pane-code">{file().ours}</pre>
                      </div>
                      <div class="conflict-pane conflict-pane-base">
                        <div class="conflict-pane-header">Base</div>
                        <pre class="conflict-pane-code">{file().base ?? '(no common ancestor)'}</pre>
                      </div>
                      <div class="conflict-pane" classList={{ chosen: ['theirs', 'both'].includes(choiceFor(file().path) ?? '') }}>
                        <div class="conflict-pane-header conflict-theirs">Theirs{theirsLabel() ? ` · ${theirsLabel()}` : ''}</div>
                        <pre class="conflict-pane-code">{file().theirs}</pre>
                      </div>
                    </div>
                  }
                >
                  <Show when={manualReady(file().path)} fallback={<div class="conflict-empty"><span class="spinner" /> Loading file…</div>}>
                  <textarea
                    class="conflict-editor"
                    spellcheck={false}
                    value={manualFor(file().path)}
                    onInput={e => {
                      const v = e.currentTarget.value;
                      setManualText(prev => ({ ...prev, [file().path]: v }));
                    }}
                  />
                  </Show>
                </Show>
              </div>
            )}
          </Show>
        </div>
      </div>
    </ModalFrame>
  );
}
