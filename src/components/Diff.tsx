import { createSignal, createEffect, createMemo, on, onCleanup, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  diffMode, setDiffMode, blameOn, setBlameOn, repoVersion,
  selectedFilePath, setSelectedFilePath, setSelectedCommitSha,
} from '../stores/repoStore';
import { activeModal, openModal } from '../stores/appStore';
import { exclusive } from '../gitActions';
import {
  fetchWorkdirStatus, fetchWorkdirDiff, selectWorkdirFile, selectedFileSide, WIP_SHA,
} from '../stores/workdirStore';
import type { WorkdirEntry, WorkdirSnapshot } from '../stores/workdirStore';
import type { CommitDetailsInfo, BlameLineDTO, FileChange, HunkDTO } from '../types';
import {
  parseUnifiedDiff, diffLineCount, toSplitRows, splitPath, fromHunkDTOs, hunkFlags, countChanges, lineKey, planLineStaging,
} from '../utils/diffParser';
import type { FileDiff, DiffHunk, DiffLine } from '../utils/diffParser';
import { statusCode, statusClass, statusTitle } from '../utils/fileStatus';
import type { WorkdirStatus } from '../utils/fileStatus';
import { normalizeBlame } from '../utils/blame';
import { errorMessage, toastError } from '../utils/errorHandler';
import { Avatar } from '../icons';
import { useConfirm } from './ConfirmDialog';
import { showToast } from './Toast';

/** Above this many diff lines the file is not rendered until the user asks for it. */
const LARGE_DIFF_LINES = 3000;

const EMPTY_WD: WorkdirSnapshot = { staged: [], unstaged: [], conflicted: [] };

interface DiffProps {
  repoId:      string | null;
  selectedSha: string | null;
}

interface ListItem {
  path:       string;
  status:     WorkdirStatus;
  side?:      WorkdirEntry['side'];
  additions?: number;
  deletions?: number;
}

function formatDate(secs: number): string {
  return new Date(secs * 1000).toLocaleString('en', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]!.toUpperCase()).join('');
}

function isEditable(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  if (!t) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

export function Diff(props: DiffProps) {
  const { confirm } = useConfirm();
  const mode = () => (props.selectedSha && props.selectedSha !== WIP_SHA ? 'commit' : 'workdir');
  const commitSha = () => (mode() === 'commit' ? props.selectedSha : null);

  // ── Commit data ────────────────────────────────────────────────────────────
  const [details,    setDetails]    = createSignal<CommitDetailsInfo | null>(null);
  const [detailsErr, setDetailsErr] = createSignal<string | null>(null);
  const [commitFile, setCommitFile] = createSignal<string | null>(null);

  createEffect(() => {
    const id = props.repoId;
    const sha = commitSha();
    repoVersion();
    if (!id || !sha) { setDetails(null); setDetailsErr(null); return; }
    setDetailsErr(null);
    invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId: id, sha }).then(
      d => {
        if (props.repoId !== id || commitSha() !== sha) return;
        setDetails(d);
        const cur = commitFile();
        if (!cur || !d.changed_files.some(f => f.path === cur)) {
          setCommitFile(d.changed_files[0]?.path ?? null);
        }
      },
      e => {
        if (props.repoId !== id || commitSha() !== sha) return;
        const msg = errorMessage(e);
        setDetails(null);
        // Stale SHA after a rewrite (amend, rebase): close silently instead of showing an error.
        if (/revspec|not found|Object not found/i.test(msg)) setSelectedCommitSha(null);
        else setDetailsErr(msg);
      },
    );
  });

  const detailsMatch = () => {
    const d = details(); const sha = commitSha();
    return !!d && !!sha && (d.sha === sha || d.sha.startsWith(sha));
  };

  // ── Working-tree data ──────────────────────────────────────────────────────
  const [wd,        setWd]        = createSignal<WorkdirSnapshot>(EMPTY_WD);
  const [wdDiffs,   setWdDiffs]   = createSignal<Map<string, FileDiff> | null>(null);
  const [wdErr,     setWdErr]     = createSignal<string | null>(null);

  createEffect(() => {
    const id = props.repoId;
    const version = repoVersion();
    if (!id || mode() !== 'workdir') return;
    const current = () => props.repoId === id && repoVersion() === version && mode() === 'workdir';
    fetchWorkdirStatus(id, version).then(s => { if (current()) setWd(s); }, () => {});
    fetchWorkdirDiff(id, version).then(
      m => { if (current()) { setWdDiffs(m); setWdErr(null); } },
      e => { if (current()) setWdErr(errorMessage(e)); },
    );
  });

  const wdEntry = (): WorkdirEntry | null => {
    const path = selectedFilePath();
    if (!path) return null;
    const side = selectedFileSide();
    const s = wd();
    const all = [...s.conflicted, ...s.staged, ...s.unstaged];
    return all.find(e => e.path === path && e.side === side) ?? all.find(e => e.path === path) ?? null;
  };
  const isPartiallyStaged = (path: string) =>
    wd().staged.some(e => e.path === path) && wd().unstaged.some(e => e.path === path);

  // ── Active file + its diff ─────────────────────────────────────────────────
  const activePath = () => (mode() === 'commit' ? commitFile() : selectedFilePath());

  const [commitDiff,    setCommitDiff]    = createSignal<FileDiff | null>(null);
  const [commitDiffErr, setCommitDiffErr] = createSignal<string | null>(null);
  const [loadingDiff,   setLoadingDiff]   = createSignal(false);

  createEffect(() => {
    const id = props.repoId;
    const sha = commitSha();
    const path = commitFile();
    const version = repoVersion();
    const d = details();
    if (!id || !sha || !path || !d || !detailsMatch()) { setCommitDiff(null); return; }
    const parent = d.parents[0] ?? '';
    // A pathspec on the new name alone would hide the old side of a rename (showing a full
    // add): diff the whole commit for renames and pick the file out of it.
    const status = d.changed_files.find(f => f.path === path)?.status;
    const renamed = typeof status === 'object' && status !== null && 'Renamed' in status;
    setLoadingDiff(true);
    setCommitDiffErr(null);
    invoke<string>('cmd_get_diff', { repoId: id, fromSha: parent, toSha: d.sha, path: renamed ? null : path }).then(
      text => {
        if (props.repoId !== id || commitSha() !== sha || commitFile() !== path || repoVersion() !== version) return;
        const files = parseUnifiedDiff(text);
        const match = files.find(f => f.newPath === path) ?? files.find(f => f.path === path || f.oldPath === path);
        setCommitDiff(match ?? (renamed ? null : files[0] ?? null));
        setLoadingDiff(false);
      },
      e => {
        if (props.repoId !== id || commitSha() !== sha || commitFile() !== path || repoVersion() !== version) return;
        setCommitDiff(null);
        setCommitDiffErr(errorMessage(e));
        setLoadingDiff(false);
      },
    );
  });

  // Precise per-side hunks (index→workdir = unstaged, HEAD→index = staged) for the selected
  // working-tree file. Null means "not loaded / unsupported": fall back to the combined diff.
  interface SideHunks { hunks: DiffHunk[]; binary: boolean; truncated: boolean }
  const [wipHunks, setWipHunks] = createSignal<{ path: string; unstaged: SideHunks; staged: SideHunks } | null>(null);
  const side = (dtos: HunkDTO[]): SideHunks => ({ hunks: fromHunkDTOs(dtos), ...hunkFlags(dtos) });
  createEffect(() => {
    const id = props.repoId;
    const path = selectedFilePath();
    const version = repoVersion();
    if (!id || !path || mode() !== 'workdir') { setWipHunks(null); return; }
    invoke<HunkDTO[]>('cmd_get_commit_hunks', { repoId: id, sha: WIP_SHA, path }).then(
      dtos => {
        if (props.repoId !== id || selectedFilePath() !== path || repoVersion() !== version) return;
        setWipHunks({
          path,
          unstaged: side(dtos.filter(h => !h.staged)),
          staged:   side(dtos.filter(h => h.staged)),
        });
      },
      () => { if (props.repoId === id && selectedFilePath() === path) setWipHunks(null); },
    );
  });

  const precise = () => {
    const w = wipHunks();
    return mode() === 'workdir' && !!w && w.path === selectedFilePath() ? w : null;
  };

  const fileDiff = (): FileDiff | null => {
    if (mode() === 'commit') return commitDiff();
    const path = selectedFilePath();
    if (!path) return null;
    const combined = wdDiffs()?.get(path) ?? null;
    const w = precise();
    const e = wdEntry();
    if (!w || !e || combined?.binary) return combined;
    const mine = e.side === 'staged' ? w.staged : w.unstaged;
    const other = e.side === 'staged' ? w.unstaged : w.staged;
    if (!mine.hunks.length && !mine.binary && !other.hunks.length && !other.binary) return combined;
    return {
      oldPath: combined?.oldPath ?? path, newPath: combined?.newPath ?? path, path,
      status: combined?.status ?? 'modified', binary: mine.binary, truncated: mine.truncated,
      hunks: mine.hunks, ...countChanges(mine.hunks),
    };
  };

  // ── Per-file UI state (reset when the file changes) ────────────────────────
  const [forceLarge, setForceLarge] = createSignal(false);
  const [selLines,   setSelLines]   = createSignal<Set<string>>(new Set());
  const [busy,       setBusy]       = createSignal(false);
  let lastClicked: string | null = null;

  createEffect(on([activePath, mode, () => props.repoId, selectedFileSide], () => {
    setForceLarge(false);
    setSelLines(new Set<string>());
    lastClicked = null;
  }));
  createEffect(on(repoVersion, () => { setSelLines(new Set<string>()); lastClicked = null; }, { defer: true }));

  const isUnstagedSide = () => mode() === 'workdir' && wdEntry()?.side === 'unstaged';
  const canStagePartial = () => {
    const e = wdEntry(); const f = fileDiff();
    if (!isUnstagedSide() || !e || e.status === 'Untracked' || !f || f.binary || f.truncated) return false;
    // Hunk/line indices refer to the index→workdir diff. Without per-side hunks we only have
    // HEAD→workdir, which lines up only when nothing of this file is staged yet.
    return !!precise() || !isPartiallyStaged(e.path);
  };
  // Staged side: hunk / line indices refer to the HEAD→index hunks, only known precisely.
  const canUnstagePartial = () => {
    const e = wdEntry(); const f = fileDiff();
    if (mode() !== 'workdir' || e?.side !== 'staged' || !precise() || !f || f.binary || f.truncated) return false;
    return true;
  };
  const canPartial = () => canStagePartial() || canUnstagePartial();

  // ── Blame (commit mode only: the backend blames committed content) ─────────
  const [blame, setBlame] = createSignal<Map<number, BlameLineDTO>>(new Map());
  createEffect(() => {
    const id = props.repoId; const sha = commitSha(); const path = commitFile();
    if (!blameOn() || !id || !sha || !path) { setBlame(new Map()); return; }
    invoke<unknown>('cmd_get_blame', { repoId: id, filePath: path, sha }).then(
      raw => { if (props.repoId === id && commitSha() === sha && commitFile() === path) setBlame(normalizeBlame(raw)); },
      () => { if (props.repoId === id) setBlame(new Map()); },
    );
  });
  const showBlame = () => blameOn() && mode() === 'commit' && diffMode() === 'inline';

  // ── Actions ────────────────────────────────────────────────────────────────
  async function run(action: () => Promise<unknown>, errorTitle: string) {
    const id = props.repoId;
    if (!id || busy()) return;
    setBusy(true);
    try {
      await exclusive(id, 'staging', async () => {
        try { await action(); } catch (e) { toastError(e, errorTitle); }
      });
    } finally {
      setBusy(false);
    }
  }

  const stageFile = () => {
    const e = wdEntry(); if (!e) return;
    return run(async () => {
      await invoke('cmd_stage_file', { repoId: props.repoId, path: e.path });
      selectWorkdirFile(e.path, 'staged');
    }, `Failed to stage ${e.path}`);
  };
  const unstageFile = () => {
    const e = wdEntry(); if (!e) return;
    return run(async () => {
      await invoke('cmd_unstage_file', { repoId: props.repoId, path: e.path });
      selectWorkdirFile(e.path, 'unstaged');
    }, `Failed to unstage ${e.path}`);
  };
  const discardFile = async () => {
    const e = wdEntry(); if (!e || e.side === 'conflicted') return;
    const untracked = e.status === 'Untracked';
    const includeStaged = e.side === 'staged';
    const ok = await confirm({
      title: untracked ? 'Delete untracked file?' : includeStaged ? 'Discard all changes?' : 'Discard changes?',
      message: untracked
        ? `${e.path} is not tracked by Git and will be deleted. This cannot be undone.`
        : includeStaged
          ? `Staged and unstaged changes to ${e.path} will be lost; the file goes back to its last committed state. This cannot be undone.`
          : `Unstaged changes to ${e.path} will be lost. This cannot be undone.`,
      confirmLabel: untracked ? 'Delete' : 'Discard',
      dangerConfirm: true,
    });
    if (ok) await run(() => invoke('cmd_discard_changes', { repoId: props.repoId, path: e.path, includeStaged }), `Failed to discard ${e.path}`);
  };
  const stageHunk = (idx: number) => {
    const path = selectedFilePath(); if (!path) return;
    return run(() => invoke('cmd_stage_hunk', { repoId: props.repoId, path, hunkIdx: idx }), 'Failed to stage hunk');
  };
  const unstageHunk = (idx: number) => {
    const path = selectedFilePath(); if (!path) return;
    return run(() => invoke('cmd_unstage_hunk', { repoId: props.repoId, path, hunkIndex: idx }), 'Failed to unstage hunk');
  };
  const unstageSelectedLines = () => {
    const path = selectedFilePath(); const sel = selLines();
    if (!path || !sel.size) return;
    const { addedRanges, removedRanges } = planLineStaging(sel);
    return run(async () => {
      await invoke('cmd_unstage_lines', { repoId: props.repoId, path, addedRanges, removedRanges });
      showToast(`Unstaged ${sel.size} line${sel.size > 1 ? 's' : ''}`, 'success');
    }, 'Failed to unstage lines');
  };
  const stageSelectedLines = () => {
    const path = selectedFilePath(); const sel = selLines(); const f = fileDiff();
    if (!path || !sel.size || !f) return;
    const { addedRanges, removedRanges } = planLineStaging(sel);
    return run(async () => {
      await invoke('cmd_stage_lines', { repoId: props.repoId, path, addedRanges, removedRanges });
      showToast(`Staged ${sel.size} line${sel.size > 1 ? 's' : ''}`, 'success');
    }, 'Failed to stage lines');
  };

  function toggleLine(line: DiffLine, shift: boolean) {
    const key = lineKey(line);
    if (!canPartial() || !key) return;
    const next = new Set(selLines());
    if (shift && lastClicked) {
      const keys = (fileDiff()?.hunks ?? []).flatMap(h => h.lines).map(lineKey).filter((k): k is string => !!k);
      const a = keys.indexOf(lastClicked); const b = keys.indexOf(key);
      if (a >= 0 && b >= 0) for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(k);
      else next.add(key);
    } else if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    lastClicked = key;
    setSelLines(next);
  }

  function closePanel() {
    setSelectedCommitSha(null);
    setSelectedFilePath(null);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || activeModal() || isEditable(e.target)) return;
    closePanel();
  };
  document.addEventListener('keydown', onKey);
  onCleanup(() => document.removeEventListener('keydown', onKey));

  // ── File lists ─────────────────────────────────────────────────────────────
  const commitItems = (): ListItem[] =>
    detailsMatch()
      ? details()!.changed_files.map((f: FileChange) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions }))
      : [];

  const wdItems = (list: WorkdirEntry[]): ListItem[] =>
    list.map(e => {
      const f = isPartiallyStaged(e.path) ? undefined : wdDiffs()?.get(e.path);
      return { path: e.path, status: e.status, side: e.side, additions: f?.additions, deletions: f?.deletions };
    });

  const activeStatus = (): WorkdirStatus | null => {
    if (mode() === 'commit') return details()?.changed_files.find(f => f.path === commitFile())?.status ?? null;
    return wdEntry()?.status ?? null;
  };

  const commitTotals = createMemo(() => {
    let a = 0, d = 0;
    for (const f of details()?.changed_files ?? []) { a += f.additions; d += f.deletions; }
    return { a, d };
  });

  const commitBody = () => {
    const m = details()?.message ?? '';
    const idx = m.indexOf('\n');
    return idx < 0 ? '' : m.slice(idx + 1).trim();
  };

  const copySha = () => {
    const sha = details()?.sha; if (!sha) return;
    navigator.clipboard.writeText(sha).then(
      () => showToast('SHA copied', 'success', sha.slice(0, 12)),
      e => toastError(e, 'Copy failed'),
    );
  };

  return (
    <div class="diff-viewer dv" data-mode={mode()}>
      {/* ── Header ── */}
      <div class="dv-head">
        <Show
          when={mode() === 'commit'}
          fallback={
            <div class="dv-head-main">
              <div class="dv-subject">Working tree changes</div>
              <div class="dv-meta">
                <span>{wd().staged.length} staged</span>
                <span class="dv-dot">·</span>
                <span>{wd().unstaged.length} unstaged</span>
                <Show when={wd().conflicted.length > 0}>
                  <span class="dv-dot">·</span>
                  <span class="dv-conflict">{wd().conflicted.length} conflicted</span>
                </Show>
              </div>
            </div>
          }
        >
          <Show
            when={detailsMatch() && details()}
            fallback={<div class="dv-head-main"><div class="dv-subject dv-muted">{detailsErr() ? `Error: ${detailsErr()}` : 'Loading commit…'}</div></div>}
          >
            {(d) => (
              <div class="dv-head-main">
                <div class="dv-subject" title={d().message_short}>{d().message_short || '(no message)'}</div>
                <Show when={commitBody()}>
                  <pre class="dv-msg-body">{commitBody()}</pre>
                </Show>
                <div class="dv-meta">
                  <Avatar name={d().author} col={1} size={16} />
                  <span class="dv-author" title={d().author_email}>{d().author}</span>
                  <span class="dv-dot">·</span>
                  <span>{formatDate(d().date)}</span>
                  <span class="dv-dot">·</span>
                  <button class="dv-sha" onClick={copySha} title="Copy full SHA">
                    {d().sha.slice(0, 7)}
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><rect x="4" y="4" width="6.5" height="6.5" rx="1.2" stroke="currentColor" stroke-width="1.1"/><path d="M8 4V2.7c0-.7-.5-1.2-1.2-1.2H2.7c-.7 0-1.2.5-1.2 1.2v4.1c0 .7.5 1.2 1.2 1.2H4" stroke="currentColor" stroke-width="1.1"/></svg>
                  </button>
                  <Show when={d().parents.length > 0}>
                    <span class="dv-dot">·</span>
                    <span class="dv-parents">
                      {d().parents.length > 1 ? 'parents' : 'parent'}
                      <For each={d().parents}>
                        {(p) => <button class="dv-parent" title={`Select ${p}`} onClick={() => setSelectedCommitSha(p)}>{p.slice(0, 7)}</button>}
                      </For>
                    </span>
                  </Show>
                  <span class="dv-dot">·</span>
                  <span>{d().changed_files.length} file{d().changed_files.length === 1 ? '' : 's'}</span>
                  <Show when={commitTotals().a > 0}><span class="dv-add">+{commitTotals().a}</span></Show>
                  <Show when={commitTotals().d > 0}><span class="dv-rem">−{commitTotals().d}</span></Show>
                </div>
              </div>
            )}
          </Show>
        </Show>
        <button class="dv-close" title="Close (Esc)" onClick={closePanel}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
      </div>

      <div class="dv-main" classList={{ 'is-workdir': mode() === 'workdir' }}>
        {/* ── File list ── */}
        <div class="dv-files">
          <Show
            when={mode() === 'commit'}
            fallback={
              <>
                <FileGroup title="Conflicted" items={wdItems(wd().conflicted)} activePath={activePath()} activeSide={wdEntry()?.side}
                  onPick={(it) => selectWorkdirFile(it.path, it.side!)} />
                <FileGroup title="Staged" items={wdItems(wd().staged)} activePath={activePath()} activeSide={wdEntry()?.side}
                  onPick={(it) => selectWorkdirFile(it.path, it.side!)} />
                <FileGroup title="Unstaged" items={wdItems(wd().unstaged)} activePath={activePath()} activeSide={wdEntry()?.side}
                  onPick={(it) => selectWorkdirFile(it.path, it.side!)} />
                <Show when={!wd().staged.length && !wd().unstaged.length && !wd().conflicted.length}>
                  <div class="dv-files-empty">Working tree clean</div>
                </Show>
              </>
            }
          >
            <FileGroup items={commitItems()} activePath={activePath()} onPick={(it) => setCommitFile(it.path)} />
            <Show when={detailsMatch() && commitItems().length === 0}>
              <div class="dv-files-empty">No file changes</div>
            </Show>
          </Show>
        </div>

        {/* ── Diff content ── */}
        <div class="dv-content">
          <Show
            when={activePath()}
            fallback={<div class="dv-empty">{mode() === 'commit' ? (detailsMatch() ? 'Select a file to see its changes' : '') : 'Select a file to see its changes'}</div>}
          >
            <div class="dv-toolbar">
              <Show when={activeStatus()}>
                <span class={`file-status-badge wt-stat-${statusClass(activeStatus())}`} title={statusTitle(activeStatus())}>{statusCode(activeStatus())}</span>
              </Show>
              <span class="dv-file-path" title={activePath()!}>
                <span class="wt-dir">{splitPath(activePath()!).dir}</span>{splitPath(activePath()!).name}
              </span>
              <Show when={(fileDiff()?.additions ?? 0) > 0}><span class="dv-add">+{fileDiff()!.additions}</span></Show>
              <Show when={(fileDiff()?.deletions ?? 0) > 0}><span class="dv-rem">−{fileDiff()!.deletions}</span></Show>
              <Show when={mode() === 'workdir' && wdEntry()}>
                <span class="dv-side-pill">{wdEntry()!.side === 'staged' ? 'Staged' : wdEntry()!.status === 'Untracked' ? 'Untracked' : wdEntry()!.side === 'conflicted' ? 'Conflicted' : 'Unstaged'}</span>
              </Show>

              <div class="diff-toolbar-right">
                <Show when={mode() === 'workdir' && wdEntry()?.side === 'unstaged'}>
                  <Show when={selLines().size > 0}>
                    <button class="diff-tool-btn accent" disabled={busy()} onClick={stageSelectedLines}>
                      Stage {selLines().size} line{selLines().size > 1 ? 's' : ''}
                    </button>
                    <button class="diff-tool-btn" onClick={() => setSelLines(new Set<string>())}>Clear</button>
                  </Show>
                  <button class="diff-tool-btn wt-danger" disabled={busy()} onClick={discardFile}>
                    {wdEntry()!.status === 'Untracked' ? 'Delete' : 'Discard'}
                  </button>
                  <button class="diff-tool-btn accent" disabled={busy()} onClick={stageFile}>Stage file</button>
                </Show>
                <Show when={mode() === 'workdir' && wdEntry()?.side === 'staged'}>
                  <Show when={selLines().size > 0}>
                    <button class="diff-tool-btn" disabled={busy()} onClick={unstageSelectedLines}>
                      Unstage {selLines().size} line{selLines().size > 1 ? 's' : ''}
                    </button>
                    <button class="diff-tool-btn" onClick={() => setSelLines(new Set<string>())}>Clear</button>
                  </Show>
                  <button class="diff-tool-btn wt-danger" disabled={busy()} title="Discard staged and unstaged changes" onClick={discardFile}>Discard</button>
                  <button class="diff-tool-btn" disabled={busy()} onClick={unstageFile}>Unstage file</button>
                </Show>
                <div class="diff-seg">
                  <button class="diff-seg-btn" classList={{ active: diffMode() === 'inline' }} aria-pressed={diffMode() === 'inline'} onClick={() => setDiffMode('inline')}>Inline</button>
                  <button class="diff-seg-btn" classList={{ active: diffMode() === 'split' }} aria-pressed={diffMode() === 'split'} onClick={() => setDiffMode('split')}>Split</button>
                </div>
                <Show when={mode() === 'commit' && activeStatus() !== 'Deleted' && details()}>
                  {(d) => (
                    <button
                      class="diff-tool-btn"
                      title="Show the whole file as it is in this commit"
                      onClick={() => openModal('file-at-commit', { sha: d().sha, path: activePath()! })}
                    >View file</button>
                  )}
                </Show>
                <Show when={mode() === 'commit'}>
                  <button
                    class="diff-tool-btn"
                    classList={{ active: blameOn() && diffMode() === 'inline' }}
                    aria-pressed={blameOn() && diffMode() === 'inline'}
                    disabled={diffMode() === 'split'}
                    onClick={() => setBlameOn(v => !v)}
                    title={diffMode() === 'split' ? 'Blame is only available in inline mode' : 'Toggle blame'}
                  >Blame</button>
                </Show>
              </div>
            </div>

            <Show when={mode() === 'workdir' && !precise() && wdEntry() && isPartiallyStaged(wdEntry()!.path)}>
              <div class="dv-notice">This file has staged and unstaged changes — showing the combined diff against HEAD. Hunk and line staging are disabled for it.</div>
            </Show>
            <Show when={canPartial() && diffMode() === 'inline'}>
              <div class="dv-hint">Tip: click changed lines (Shift for a range) to {canUnstagePartial() ? 'unstage' : 'stage'} only those lines.</div>
            </Show>

            <div class="dv-body">
              <DiffBody
                file={fileDiff()}
                loading={mode() === 'commit' ? loadingDiff() : wdDiffs() === null}
                error={mode() === 'commit' ? commitDiffErr() : wdErr()}
                forceLarge={forceLarge()}
                onForceLarge={() => setForceLarge(true)}
                split={diffMode() === 'split'}
                canStageHunks={canPartial()}
                hunkLabel={canUnstagePartial() ? 'Unstage hunk' : 'Stage hunk'}
                busy={busy()}
                onStageHunk={(idx) => (canUnstagePartial() ? unstageHunk(idx) : stageHunk(idx))}
                selected={selLines()}
                onLineClick={toggleLine}
                blame={showBlame() ? blame() : null}
              />
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}

// ── File list group ──────────────────────────────────────────────────────────

function FileGroup(props: {
  title?: string;
  items: ListItem[];
  activePath: string | null;
  activeSide?: WorkdirEntry['side'];
  onPick: (it: ListItem) => void;
}) {
  return (
    <Show when={props.items.length > 0}>
      <Show when={props.title}>
        <div class="dv-files-title">{props.title} <span class="staging-count">{props.items.length}</span></div>
      </Show>
      <For each={props.items}>
        {(it) => {
          const parts = splitPath(it.path);
          const active = () => props.activePath === it.path && (!it.side || !props.activeSide || props.activeSide === it.side);
          return (
            <button
              class="dv-file"
              classList={{ active: active() }}
              title={`${it.path} — ${statusTitle(it.status)}`}
              onClick={() => props.onPick(it)}
            >
              <span class={`file-status-badge wt-stat-${statusClass(it.status)}`}>{statusCode(it.status)}</span>
              <span class="dv-file-name">
                <span class="wt-name">{parts.name}</span>
                <Show when={parts.dir}><span class="wt-dir"> {parts.dir}</span></Show>
              </span>
              <span class="wt-lines">
                <Show when={(it.additions ?? 0) > 0}><span class="add">+{it.additions}</span></Show>
                <Show when={(it.deletions ?? 0) > 0}><span class="rem">−{it.deletions}</span></Show>
              </span>
            </button>
          );
        }}
      </For>
    </Show>
  );
}

// ── Diff body ────────────────────────────────────────────────────────────────

export interface DiffBodyProps {
  file:          FileDiff | null;
  loading:       boolean;
  error:         string | null;
  forceLarge:    boolean;
  onForceLarge:  () => void;
  split:         boolean;
  canStageHunks: boolean;
  hunkLabel?:    string;
  busy:          boolean;
  onStageHunk:   (idx: number) => void;
  selected:      Set<string>;
  onLineClick:   (line: DiffLine, shift: boolean) => void;
  blame:         Map<number, BlameLineDTO> | null;
}

export function DiffBody(props: DiffBodyProps): JSX.Element {
  const lineCount = () => (props.file ? diffLineCount(props.file) : 0);
  return (
    <Show when={!props.error} fallback={<div class="dv-empty dv-error">{props.error}</div>}>
      <Show when={props.file} fallback={<div class="dv-empty">{props.loading ? 'Loading diff…' : 'No changes to show for this file.'}</div>}>
        {(file) => (
          <Show when={!file().binary} fallback={<div class="dv-empty">Binary file — no text diff available.</div>}>
            <Show when={file().truncated}>
              <div class="dv-notice dv-truncated" role="status">Diff truncated: this file is too large to display completely. Line staging is disabled for it.</div>
            </Show>
            <Show when={file().hunks.length > 0} fallback={<div class="dv-empty">No content changes (empty file or mode change only).</div>}>
              <Show
                when={props.forceLarge || lineCount() <= LARGE_DIFF_LINES}
                fallback={
                  <div class="dv-empty">
                    Large diff ({lineCount().toLocaleString('en')} lines) hidden for performance.
                    <button class="diff-tool-btn" onClick={props.onForceLarge}>Show anyway</button>
                  </div>
                }
              >
                <div class="dv-lines" classList={{ split: props.split, 'with-blame': !!props.blame }}>
                  <For each={file().hunks}>
                    {(hunk, hi) => (
                      <>
                        <div class="dv-hunk-header">
                          <span class="dv-hunk-at">@@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@</span>
                          <span class="dv-hunk-ctx">{hunk.section}</span>
                          <Show when={props.canStageHunks}>
                            <button class="diff-stage-hunk" disabled={props.busy} onClick={() => props.onStageHunk(hi())}>{props.hunkLabel ?? 'Stage hunk'}</button>
                          </Show>
                        </div>
                        <Show when={props.split} fallback={<InlineHunk hunk={hunk} {...props} />}>
                          <SplitHunk hunk={hunk} />
                        </Show>
                      </>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </Show>
        )}
      </Show>
    </Show>
  );
}

function InlineHunk(props: DiffBodyProps & { hunk: DiffHunk }) {
  return (
    <For each={props.hunk.lines}>
      {(line) => {
        const b = () => (props.blame && line.newNo != null ? props.blame.get(line.newNo) : undefined);
        const key = lineKey(line);
        const selectable = () => props.canStageHunks && !!key;
        return (
          <div
            class={`dv-row ${line.kind}`}
            classList={{ selected: !!key && props.selected.has(key), selectable: selectable() }}
            onClick={e => { if (selectable()) props.onLineClick(line, e.shiftKey); }}
          >
            <Show when={props.blame}>
              <span class="dv-blame" title={b() ? `${b()!.author} · ${formatDate(b()!.date)}\n${b()!.sha.slice(0, 7)} ${b()!.message}` : ''}>
                <Show when={b()}>{initials(b()!.author)} <span class="dv-blame-date">{new Date(b()!.date * 1000).toLocaleDateString('en', { month: 'short', day: 'numeric', year: '2-digit' })}</span></Show>
              </span>
            </Show>
            <span class="dv-ln">{line.oldNo ?? ''}</span>
            <span class="dv-ln">{line.newNo ?? ''}</span>
            <span class="dv-sym">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
            <span class="dv-code">{line.content}<Show when={line.noNewline}><span class="dv-eof" title="No newline at end of file">⊘</span></Show></span>
          </div>
        );
      }}
    </For>
  );
}

function SplitHunk(props: { hunk: DiffHunk }) {
  const rows = createMemo(() => toSplitRows(props.hunk.lines));
  return (
    <For each={rows()}>
      {(row) => (
        <div class="dv-srow">
          <span class="dv-ln" classList={{ [row.left?.kind ?? 'none']: true }}>{row.left?.oldNo ?? ''}</span>
          <span class="dv-code" classList={{ [row.left?.kind ?? 'none']: true }}>{row.left?.content ?? ''}</span>
          <span class="dv-ln" classList={{ [row.right?.kind ?? 'none']: true }}>{row.right?.newNo ?? ''}</span>
          <span class="dv-code" classList={{ [row.right?.kind ?? 'none']: true }}>{row.right?.content ?? ''}</span>
        </div>
      )}
    </For>
  );
}
