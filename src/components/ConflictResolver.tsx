import { createSignal, createEffect, createMemo, createResource, For, Show, Suspense, lazy, on } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './modals/ModalFrame';
import { activeModal, appSettings, closeModal } from '../stores/appStore';
import { effectiveSettings } from '../stores/repoSettings';
import { getActiveRepo } from '../stores/repoStore';
import { showToast } from './Toast';
import { confirm } from './ConfirmDialog';
import { errorMessage, toastError } from '../utils/errorHandler';
import { exclusive } from '../gitActions';
import { abortCommand, canSkipStep, continuesWithSequencer, detectRepoState, opLabel, skipCurrentStep, type RepoOpState } from './RepoStateBanner';
import type { ConflictDetails, ConflictFile, RebaseResult } from '../types';
import { AIConflictAssist } from './ai/AIConflictAssist';
import { openMergeTool } from '../externalTools';
import type { MergeSnapshot, MergeToolControl } from './mergetool/MergeTool';
import { editLegend, isRegularFileMode, sideDetail, sideRoles } from '../utils/mergeTool';
import { abortCopy } from '../utils/dialogCopy';
import { detectEol, hasMixedEol } from '../utils/textFile';

const MergeTool = lazy(() => import('./mergetool/MergeTool'));
const ConflictTextEditor = lazy(() => import('./mergetool/ConflictTextEditor'));

type Choice = 'merge' | 'ours' | 'theirs' | 'both' | 'manual';

const CHOICES: { value: Choice; label: string; hint: string }[] = [
  { value: 'merge',  label: 'Merge',  hint: 'Built-in 3-way merge: resolve each conflict, edit the result' },
  { value: 'ours',   label: 'Current', hint: 'Keep the Current version' },
  { value: 'theirs', label: 'Incoming', hint: 'Take the Incoming version' },
  { value: 'both',   label: 'Both',   hint: 'Current followed by Incoming' },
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
  const [skipHooks, setSkipHooks] = createSignal(effectiveSettings(repoId()).skip_hooks_by_default);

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
    return opState() === 'rebase' ? 'the branch you rebase onto' : getActiveRepo()?.branch ?? 'HEAD';
  };
  const theirsLabel = () => {
    const d = activePath() ? detailsFor(activePath()!)?.data : null;
    if (d?.theirs_label) return d.theirs_label;
    if (opState() === 'rebase') return 'the commit being replayed';
    return fromBranch() ?? '';
  };

  const roles = () => sideRoles(opState() === 'rebase' ? 'rebase' : 'merge');
  const paneTitle = (role: string, label: string) => (sideDetail(label) ? `${role} · ${sideDetail(label)}` : role);

  // Text files on both sides open in the built-in merge tool; others keep whole-side choices.
  const mergeable = (path: string) => {
    const d = detailsFor(path)?.data;
    return !!d && !d.lfs && !d.binary && !d.ours_missing && !d.theirs_missing
      && isRegularFileMode(d.ours_mode) && isRegularFileMode(d.theirs_mode);
  };
  const choiceFor = (path: string): Choice | undefined => choices()[path] ?? (mergeable(path) ? 'merge' : undefined);
  const choicesFor = (path: string) => {
    const d = detailsFor(path)?.data;
    if (d?.lfs) return CHOICES.filter(c => c.value === 'ours' || c.value === 'theirs');
    return mergeable(path) ? CHOICES : CHOICES.filter(c => c.value !== 'merge');
  };
  const snapshots = new Map<string, MergeSnapshot>();
  let mergeControl: { path: string; control: MergeToolControl } | null = null;
  const applyInMergeTool = (path: string, ours: string, theirs: string, resolution: string): true | string =>
    mergeControl?.path === path ? mergeControl.control.applySuggestion(ours, theirs, resolution) : 'The merge tool is still loading.';
  // Stable per loaded file, so the merge tool is not rebuilt by unrelated updates.
  const loadedSource = createMemo(() => {
    const d = details();
    return d?.data ? { path: d.path, data: d.data } : null;
  });
  const mergeSource = (path: string) => (loadedSource()?.path === path ? loadedSource() : null);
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
    if (!choice || choice === 'merge') return;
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

  async function markDone(path: string, run: () => Promise<unknown>): Promise<boolean> {
    const id = repoId();
    if (!id) return false;
    let ok = false;
    setBusy('resolve');
    try {
      await exclusive(id, 'conflict resolution', async () => {
        try {
          await run();
          ok = true;
          snapshots.delete(path);
          setResolved(prev => [...prev.filter(p => p !== path), path]);
        } catch (e) {
          toastError(e, `Could not resolve ${path}`);
        }
      });
      await refetch();
    } finally {
      setBusy(null);
    }
    return ok;
  }

  /** Output of the built-in merge tool, written and staged. */
  function saveMerged(path: string, content: string): Promise<boolean> {
    const id = repoId();
    if (!id) return Promise.resolve(false);
    return markDone(path, () => invoke('cmd_resolve_conflict', { repoId: id, path, strategy: 'manual', content }));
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
            const sha = await invoke<string>('cmd_complete_merge', {
              repoId: id, message: message().trim() || null, skipHooks: skipHooks(),
            });
            showToast(`${opLabel(opState())} completed`, 'success', typeof sha === 'string' ? sha.slice(0, 7) : undefined);
          } else if (continuesWithSequencer(opState())) {
            const res = await invoke<RebaseResult>('cmd_continue_rebase', { repoId: id });
            if (!res.success) {
              // Stopped again: on the next conflicts stay here; an edit stop goes to the banner.
              showToast(`${opLabel(opState())} stopped again`, res.conflicts.length ? 'warn' : 'info', res.message);
              if (res.conflicts.length) { setResolved([]); await refetch(); return; }
            } else {
              showToast(`${opLabel(opState())} completed`, 'success', res.message || undefined);
            }
          } else {
            showToast('Conflicts resolved', 'success', 'Resolved files are staged — commit them from the staging panel.');
          }
          closeModal();
        } catch (e) {
          // A cherry-pick / revert sequence that stopped on the next commit's conflicts.
          const st = commitsResult() ? await detectRepoState(id).catch(() => null) : null;
          if (st && st.kind !== 'none' && st.conflicts > 0) {
            showToast(`${opLabel(opState())} stopped on the next commit`, 'warn', errorMessage(e));
            setResolved([]);
            await refetch();
            return;
          }
          toastError(e, continuesWithSequencer(opState()) ? `Could not continue the ${opLabel(opState()).toLowerCase()}` : `Could not complete ${opLabel(opState()).toLowerCase()}`);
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
    const ok = await confirm(abortCopy(opLabel(state).toLowerCase(), getActiveRepo()?.branch));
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

  const finishLabel = () => continuesWithSequencer(opState()) ? (opState() === 'am' ? 'Continue applying patches' : 'Continue rebase') : commitsResult() ? `Commit ${opLabel(opState()).toLowerCase()}` : 'Done';
  const title = () => opState() === 'none' ? 'Resolve conflicts' : `Resolve ${opLabel(opState()).toLowerCase()} conflicts`;

  return (
    <ModalFrame
      title={title()}
      subtitle={fromBranch() ? `Merging ${fromBranch()} into ${getActiveRepo()?.branch ?? 'HEAD'}` : 'Pick a side or edit each conflicted file, then continue'}
      width="min(1500px, 96vw)"
      busy={busy() !== null}
      footer={
        <>
          <Show when={opState() !== 'none'}>
            <button class="btn-secondary is-destructive" disabled={busy() !== null} onClick={abort}>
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
                    {continuesWithSequencer(opState())
                      ? `All conflicts resolved. Click “${finishLabel()}” to apply the remaining commits.`
                      : resolved().length ? `All conflicts resolved. Click “${finishLabel()}” to close; the files are staged, ready to commit from the staging panel.` : 'No conflicted files in this repository.'}
                  </span>
                }
              >
                <div class="conflict-commit-box">
                  <span>All conflicts resolved. Check the commit message, then click “{finishLabel()}”.</span>
                  <textarea
                    class="form-input conflict-commit-msg"
                    placeholder="Commit message (leave empty for git's default)"
                    spellcheck={appSettings().commit_spellcheck}
                    value={message()}
                    onInput={e => setMessage(e.currentTarget.value)}
                  />
                  <label class="conflict-skip-hooks" title="Commit without running the pre-commit and commit-msg hooks (like git commit --no-verify)">
                    <input type="checkbox" checked={skipHooks()} onChange={e => setSkipHooks(e.currentTarget.checked)} />
                    Skip hooks
                  </label>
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
                    <For each={choicesFor(file().path)}>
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
                  <Show when={!detailsFor(file().path)?.data?.lfs && choiceFor(file().path) !== 'merge'}>
                    <button
                      class="btn-secondary conflict-resolve-btn"
                      disabled={busy() !== null}
                      title="Resolve in the merge tool chosen in Settings › Tools; Gitsu offers to mark the file resolved when it closes"
                      onClick={() => { const id = repoId(); if (id) void openMergeTool(id, file().path); }}
                    >
                      Merge tool
                    </button>
                  </Show>
                  <button
                    class="btn-secondary conflict-resolve-btn"
                    disabled={busy() !== null}
                    title="Mark the file resolved and stage it exactly as it is on disk (after editing it in an external editor)"
                    onClick={markResolvedAsIs}
                  >
                    Keep file as is
                  </button>
                  <Show when={choiceFor(file().path) !== 'merge'}>
                    <button
                      class="btn-primary conflict-resolve-btn"
                      disabled={!choiceFor(file().path) || busy() !== null || (choiceFor(file().path) === 'manual' && !manualReady(file().path))}
                      onClick={resolveActive}
                    >
                      {busy() === 'resolve' ? 'Saving…' : 'Mark resolved'}
                    </button>
                  </Show>
                </div>
                <Show when={detailsFor(file().path)?.data?.lfs}>
                  <div class="dv-notice" role="note">Git LFS file: keep one whole side; its content is checked out once resolved.</div>
                </Show>
                <Show when={detailsFor(file().path)?.error}>
                  {(err) => <div class="conflict-details-error" role="alert">{err()}</div>}
                </Show>
                <Show when={repoId() && detailsFor(file().path)?.data && !detailsFor(file().path)?.data?.lfs}>
                  <AIConflictAssist
                    repoId={repoId()!}
                    path={file().path}
                    text={() => manualFor(file().path)}
                    onAccept={(t) => { setManualText(prev => ({ ...prev, [file().path]: t })); setChoice(file().path, 'manual'); }}
                    roles={{ current: roles().current, incoming: roles().incoming }}
                    apply={choiceFor(file().path) === 'merge' ? (h, r) => applyInMergeTool(file().path, h.ours, h.theirs, r) : undefined}
                  />
                </Show>

                <Show when={choiceFor(file().path) === 'merge' ? mergeSource(file().path) : null} keyed>
                  {({ path, data }) => (
                    <Suspense fallback={<div class="conflict-empty"><span class="spinner" /> Loading the merge tool…</div>}>
                      <MergeTool
                        repoId={repoId()!}
                        path={path}
                        sources={{ base: data.base ?? '', ours: data.ours, theirs: data.theirs }}
                        workingText={data.current}
                        labels={{ a: oursLabel(), b: theirsLabel() }}
                        roles={roles()}
                        busy={busy() !== null}
                        snapshot={snapshots.get(path)}
                        onSnapshot={(s) => { if (s) snapshots.set(path, s); else snapshots.delete(path); }}
                        onSave={(content) => saveMerged(path, content)}
                        onControl={(c) => {
                          if (c) mergeControl = { path, control: c };
                          else if (mergeControl?.path === path) mergeControl = null;
                        }}
                      />
                    </Suspense>
                  )}
                </Show>
                <Show when={choiceFor(file().path) !== 'merge'}>
                <Show
                  when={choiceFor(file().path) === 'manual'}
                  fallback={
                    <div class="conflict-three-pane">
                      <div class="conflict-pane" classList={{ chosen: ['ours', 'both'].includes(choiceFor(file().path) ?? '') }}>
                        <div class="conflict-pane-header conflict-ours">{paneTitle(roles().current, oursLabel())}</div>
                        <pre class="conflict-pane-code">{file().ours}</pre>
                      </div>
                      <div class="conflict-pane conflict-pane-base">
                        <div class="conflict-pane-header">Base</div>
                        <pre class="conflict-pane-code">{file().base ?? '(no common ancestor)'}</pre>
                      </div>
                      <div class="conflict-pane" classList={{ chosen: ['theirs', 'both'].includes(choiceFor(file().path) ?? '') }}>
                        <div class="conflict-pane-header conflict-theirs">{paneTitle(roles().incoming, theirsLabel())}</div>
                        <pre class="conflict-pane-code">{file().theirs}</pre>
                      </div>
                    </div>
                  }
                >
                  <Show when={manualReady(file().path)} fallback={<div class="conflict-empty"><span class="spinner" /> Loading file…</div>}>
                  <div class="conflict-edit-legend" role="note">{editLegend(roles())}</div>
                  <Show when={hasMixedEol(detailsFor(file().path)?.data?.current ?? '')}>
                    <div class="dv-notice">This file mixes CRLF and LF line endings: saving writes {detectEol(detailsFor(file().path)?.data?.current ?? '', 'lf').toUpperCase()} everywhere.</div>
                  </Show>
                  <Show when={file().path} keyed>
                    {(path) => (
                      <Suspense fallback={<div class="conflict-empty"><span class="spinner" /> Loading file…</div>}>
                        <ConflictTextEditor
                          text={manualFor(path)}
                          onInput={v => setManualText(prev => ({ ...prev, [path]: v }))}
                        />
                      </Suspense>
                    )}
                  </Show>
                  </Show>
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
