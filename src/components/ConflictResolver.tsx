import { createSignal, createEffect, createMemo, createResource, For, Show, Suspense, lazy, on } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './modals/ModalFrame';
import { activeModal, closeModal } from '../stores/appStore';
import { togglePanel } from '../stores/layoutStore';
import { requestComposerFocus } from '../utils/composerState';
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
import { editLegend, isRegularFileMode, sideDetail, sideNote, sideRoles, splitSideSha } from '../utils/mergeTool';
import { abortCopy } from '../utils/dialogCopy';
import { detectEol, hasMixedEol } from '../utils/textFile';
import { diffIds, splitLines } from '../utils/diff3';
import { Icon } from '../icons';

const MergeTool = lazy(() => import('./mergetool/MergeTool'));
const ConflictTextEditor = lazy(() => import('./mergetool/ConflictTextEditor'));

type Choice = 'merge' | 'ours' | 'theirs' | 'both' | 'manual';

const CHOICES: { value: Choice; label: string; hint: string }[] = [
  // "Merge" alone would read as the Git operation, next to the external merge tool button.
  { value: 'merge',  label: '3-way merge',  hint: 'Built-in 3-way merge: resolve each conflict, edit the result' },
  { value: 'ours',   label: 'Current', hint: 'Keep the Current version' },
  { value: 'theirs', label: 'Incoming', hint: 'Take the Incoming version' },
  { value: 'both',   label: 'Both',   hint: 'Current followed by Incoming' },
  { value: 'manual', label: 'Edit',   hint: 'Edit the merged file by hand' },
];

/** Lines of a text without their terminators; a final newline does not open an empty last line. */
const textLines = (text: string): string[] => splitLines(text).map(l => l.replace(/\r?\n$/, ''));

/** Indexes of the lines of `side` that differ from `base`, by the line diff the merge tool uses. */
function linesChangedFromBase(base: string | null, side: string): Set<number> {
  const changed = new Set<number>();
  if (base == null) return changed;
  const ids = new Map<string, number>();
  const idOf = (l: string) => { let v = ids.get(l); if (v === undefined) { v = ids.size; ids.set(l, v); } return v; };
  const b = textLines(base).map(idOf);
  for (const h of diffIds(b, textLines(side).map(idOf))) for (let i = h.nStart; i < h.nEnd; i++) changed.add(i);
  return changed;
}

/**
 * One side of the conflict as numbered lines; with a base, the lines that side changed are tinted
 * (`tint`), so the plain view shows where the two versions part ways without opening the merge tool.
 */
function ConflictPaneCode(props: { text: string; base?: string | null; tint?: 'current' | 'incoming' }) {
  const lines = createMemo(() => textLines(props.text));
  const changed = createMemo(() => (props.tint ? linesChangedFromBase(props.base ?? null, props.text) : new Set<number>()));
  return (
    <pre class="conflict-pane-code has-gutter">
      <span class="cpl-body">
        <For each={lines()}>
          {(line, i) => (
            <span class="cpl" classList={{ [`changed-${props.tint}`]: !!props.tint && changed().has(i()) }}>
              <span class="cpl-ln" aria-hidden="true">{i() + 1}</span>{line}
            </span>
          )}
        </For>
      </span>
    </pre>
  );
}

export function ConflictResolver() {
  const repoId = () => getActiveRepo()?.id;
  const fromBranch = () => (activeModal()?.props as { fromBranch?: string } | undefined)?.fromBranch;

  const [opState, setOpState] = createSignal<RepoOpState>('none');
  const [resolved, setResolved] = createSignal<string[]>([]);
  const [activePath, setActivePath] = createSignal<string | null>(null);
  const [choices, setChoices] = createSignal<Record<string, Choice>>({});
  const [manualText, setManualText] = createSignal<Record<string, string>>({});
  // Files typed into: the marker legend has done its job once the user is editing.
  const [typedIn, setTypedIn] = createSignal<Set<string>>(new Set());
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
  // Raw backend labels: they end up in the saved marker lines; `sideDetail` dresses them for display.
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
  const paneTitle = (role: string, label: string) =>
    `${sideDetail(label) ? `${role} · ${sideDetail(label)}` : role}${sideNote(label) ? ` (${sideNote(label)})` : ''}`;
  // Only the role is coloured; the commit id after it is code, like everywhere else.
  const paneDetail = (label: string) => {
    const d = sideDetail(label);
    if (!d) return null;
    const { sha, rest } = splitSideSha(d);
    return <> · {sha ? <><code>{sha}</code>{rest}</> : rest}</>;
  };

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
        title: `Mark ${file.path} resolved with markers left?`,
        message: `${file.path} still contains <<<<<<< / ======= / >>>>>>> markers.`,
        confirmLabel: 'Mark resolved',
        warn: true,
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
        title: `Mark ${file.path} resolved with markers left?`,
        message: `${file.path} on disk still contains <<<<<<< / ======= / >>>>>>> markers.`,
        confirmLabel: 'Mark resolved',
        warn: true,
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
    if (ok && commitsResult() && loaded() && remaining() === 0 && resolved().length > 0) handOffToComposer();
    return ok;
  }

  /**
   * The last conflict of a merge, cherry-pick or revert is resolved: the commit is the composer's (one place
   * to write it, with its templates, hooks and push options), so the resolver closes and hands it the focus.
   */
  function handOffToComposer() {
    const op = opLabel(opState()).toLowerCase();
    closeModal();
    togglePanel('right', false);
    requestComposerFocus();
    showToast('Conflicts resolved', 'success', `Commit the ${op} from the commit panel.`);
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
          if (continuesWithSequencer(opState())) {
            const res = await invoke<RebaseResult>('cmd_continue_rebase', { repoId: id });
            if (!res.success) {
              // Stopped again: on the next conflicts stay here; an edit stop goes to the banner.
              showToast(`${opLabel(opState())} stopped again`, res.conflicts.length ? 'warn' : 'info', res.message);
              if (res.conflicts.length) { setResolved([]); await refetch(); return; }
            } else {
              showToast(`${opLabel(opState())} completed`, 'success', res.message || undefined);
            }
          } else {
            showToast('Conflicts resolved', 'success', 'Resolved files are staged: commit them from the staging panel.');
          }
          closeModal();
        } catch (e) {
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

  const finishLabel = () => continuesWithSequencer(opState()) ? (opState() === 'am' ? 'Continue applying patches' : 'Continue rebase') : 'Done';
  const title = () => opState() === 'none' ? 'Resolve conflicts' : `Resolve ${opLabel(opState()).toLowerCase()} conflicts`;
  const allResolved = () => loaded() && remaining() === 0 && resolved().length > 0;
  // One file needs no rail (the hunk header names it), nor does the all-resolved state.
  const resolvedOnly = () => resolved().filter(p => !conflicts()?.some(f => f.path === p));
  const showRail = () => !allResolved() && (conflicts()?.length ?? 0) + resolvedOnly().length > 1;

  return (
    <ModalFrame
      title={title()}
      subtitle={allResolved() ? 'All conflicts resolved' : fromBranch() ? `Merging ${fromBranch()} into ${getActiveRepo()?.branch ?? 'HEAD'}` : `Pick a side or edit each conflicted file, then ${commitsResult() ? `commit the ${opLabel(opState()).toLowerCase()} from the commit panel` : 'continue'}`}
      width="min(1500px, 96vw)"
      busy={busy() !== null}
      footer={
        <>
          <Show when={opState() !== 'none'}>
            {/* Neutral like Skip commit: the abort confirm carries the danger. */}
            <button class="btn-secondary" disabled={busy() !== null} onClick={abort}>
              Abort {opLabel(opState()).toLowerCase()}
            </button>
          </Show>
          <Show when={canSkipStep(opState())}>
            <button class="btn-secondary" disabled={busy() !== null} title="Drop the commit being applied and continue with the next one" onClick={skip}>
              Skip commit
            </button>
          </Show>
          <div class="conflict-footer-status">
            {/* Once the subtitle says "All conflicts resolved", a footer status would only repeat it. */}
            <Show when={loaded() && !allResolved()}>
              {remaining() > 0
                ? <span class="conflict-status-bad"><span class="conflict-status-icon" aria-hidden="true">{Icon.warning(12)}</span>{remaining()} file{remaining() === 1 ? '' : 's'} left to resolve</span>
                : <span class="conflict-status-ok">{commitsResult() ? 'Ready to commit' : continuesWithSequencer(opState()) ? 'Ready to continue' : 'Files staged'}</span>}
            </Show>
          </div>
          <button class="btn-secondary" disabled={busy() !== null} onClick={closeModal}>Close</button>
          {/* A merge, cherry-pick or revert is committed from the composer: the resolver has no commit action of its own. */}
          <Show when={!commitsResult()}>
            <button class="btn-primary" disabled={!loaded() || remaining() > 0 || busy() !== null} aria-busy={busy() === 'finish' ? 'true' : undefined} onClick={finish}>
              {busy() === 'finish' ? 'Working…' : finishLabel()}
            </button>
          </Show>
        </>
      }
    >
      <div class="conflict-resolver">
        <Show when={showRail()}>
        <div class="conflict-file-list">
          <For each={conflicts() ?? []}>
            {(f) => (
              <button
                class="conflict-file-row"
                classList={{ active: activePath() === f.path }}
                aria-current={activePath() === f.path ? 'true' : undefined}
                onClick={() => setActivePath(f.path)}
                title={f.path}
              >
                <span class="conflict-dot conflict-dot-bad" />
                <span class="conflict-file-name">{f.path}</span>
              </button>
            )}
          </For>
          <For each={resolvedOnly()}>
            {(p) => (
              <div class="conflict-file-row resolved" title={p}>
                <span class="conflict-dot conflict-dot-ok" />
                <span class="conflict-file-name">{p}</span>
              </div>
            )}
          </For>
        </div>
        </Show>

        <div class="conflict-hunks">
          <Show when={conflicts.loading && !conflicts()}>
            <div class="conflict-empty"><span class="spinner" /> Loading conflicts…</div>
          </Show>

          <Show when={loaded() && remaining() === 0}>
            <div class="conflict-empty">
              <span>
                {commitsResult()
                  ? `No conflicted files. Commit the ${opLabel(opState()).toLowerCase()} from the commit panel.`
                  : continuesWithSequencer(opState())
                    ? `Click “${finishLabel()}” to apply the remaining commits.`
                    : resolved().length ? `Click “${finishLabel()}” to close; the files are staged, ready to commit from the staging panel.` : 'No conflicted files in this repository.'}
              </span>
            </div>
          </Show>

          <Show when={active()}>
            {(file) => (
              <div class="conflict-hunk-card">
                <div class="conflict-hunk-header">
                  <Show when={!showRail()}><span class="conflict-dot conflict-dot-bad" aria-hidden="true" /></Show>
                  <span class="conflict-hunk-label" title={file().path}>{file().path}</span>
                  <div class="conflict-chips" role="group" aria-label="Resolution">
                    <For each={choicesFor(file().path)}>
                      {(c) => (
                        <button
                          class="conflict-chip"
                          classList={{ active: choiceFor(file().path) === c.value }}
                          aria-pressed={choiceFor(file().path) === c.value}
                          title={c.hint}
                          onClick={() => setChoice(file().path, c.value)}
                        >
                          {c.label}
                        </button>
                      )}
                    </For>
                  </div>
                  {/* The chips' narrow-window form (layout.css swaps them at 1100px): one control keeps the header on one row. */}
                  <select
                    class="form-input conflict-view-select"
                    aria-label="Resolution"
                    value={choiceFor(file().path) ?? ''}
                    onChange={e => { const v = e.currentTarget.value as Choice; if (v) setChoice(file().path, v); }}
                  >
                    <Show when={!choiceFor(file().path)}><option value="" disabled>Choose…</option></Show>
                    <For each={choicesFor(file().path)}>
                      {/* `selected` too: the merge option appears with the details, in the same update that picks it. */}
                      {(c) => <option value={c.value} title={c.hint} selected={choiceFor(file().path) === c.value}>{c.label}</option>}
                    </For>
                  </select>
                  <Show when={!detailsFor(file().path)?.data?.lfs && choiceFor(file().path) !== 'merge'}>
                    <button
                      class="btn-secondary conflict-resolve-btn"
                      disabled={busy() !== null}
                      title="Resolve in the merge tool chosen in Settings › Tools; Gitsu offers to mark the file resolved when it closes"
                      onClick={() => { const id = repoId(); if (id) void openMergeTool(id, file().path); }}
                    >
                      External merge tool…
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
                        <div class="conflict-pane-header conflict-ours" title={paneTitle(roles().current, oursLabel())}>
                          <span class="side">{roles().current}</span>{paneDetail(oursLabel())}
                        </div>
                        <ConflictPaneCode text={file().ours} base={file().base} tint="current" />
                      </div>
                      <div class="conflict-pane conflict-pane-base">
                        <div class="conflict-pane-header">Base</div>
                        <Show when={file().base != null} fallback={<pre class="conflict-pane-code">(no common ancestor)</pre>}>
                          <ConflictPaneCode text={file().base!} />
                        </Show>
                      </div>
                      <div class="conflict-pane" classList={{ chosen: ['theirs', 'both'].includes(choiceFor(file().path) ?? '') }}>
                        <div class="conflict-pane-header conflict-theirs" title={paneTitle(roles().incoming, theirsLabel())}>
                          <span class="side">{roles().incoming}</span>{paneDetail(theirsLabel())}
                        </div>
                        <ConflictPaneCode text={file().theirs} base={file().base} tint="incoming" />
                      </div>
                    </div>
                  }
                >
                  <Show when={manualReady(file().path)} fallback={<div class="conflict-empty"><span class="spinner" /> Loading file…</div>}>
                  <Show when={!typedIn().has(file().path)}>
                    {/* The shared legend ends on the bare instruction; here it also says when to do it. */}
                    <div class="conflict-edit-legend" role="note">{editLegend(roles()).replace(/Delete the marker lines\.$/, 'Delete the marker lines once each block reads right.')}</div>
                  </Show>
                  <Show when={hasMixedEol(detailsFor(file().path)?.data?.current ?? '')}>
                    <div class="dv-notice">This file mixes CRLF and LF line endings: saving writes {detectEol(detailsFor(file().path)?.data?.current ?? '', 'lf').toUpperCase()} everywhere.</div>
                  </Show>
                  <Show when={file().path} keyed>
                    {(path) => (
                      <Suspense fallback={<div class="conflict-empty"><span class="spinner" /> Loading file…</div>}>
                        <ConflictTextEditor
                          text={manualFor(path)}
                          onInput={v => {
                            setManualText(prev => ({ ...prev, [path]: v }));
                            if (!typedIn().has(path)) setTypedIn(prev => new Set(prev).add(path));
                          }}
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
