import { createSignal, createEffect, createMemo, on, onCleanup, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  diffMode, setDiffMode, blameOn, setBlameOn, repoVersion,
  selectedFilePath, setSelectedFilePath, setSelectedCommitSha,
} from '../stores/repoStore';
import { activeModal } from '../stores/appStore';
import { exclusive } from '../gitActions';
import {
  fetchWorkdirStatus, fetchWorkdirDiff, selectWorkdirFile, selectedFileSide, WIP_SHA,
} from '../stores/workdirStore';
import type { WorkdirEntry, WorkdirSnapshot } from '../stores/workdirStore';
import { SignatureBadge } from './SignatureBadge';
import { snapshotSummary } from './graph/graphModel';
import type { CommitDetailsInfo, BlameLineDTO, FileChange, HunkDTO, LfsChange } from '../types';
import { formatBytes, lfsChangeFromDiff } from '../utils/lfs';
import {
  parseUnifiedDiff, diffLineCount, toSplitRows, splitPath, fromHunkDTOs, hunkFlags, countChanges, lineKey, planLineStaging,
} from '../utils/diffParser';
import type { FileDiff, DiffHunk, DiffLine } from '../utils/diffParser';
import { discardPrompt, discardUndoNote, statusCode, statusClass, statusTitle } from '../utils/fileStatus';
import { discardCoverage, reportUndoCoverage, type UndoCoverage } from '../utils/discardUndo';
import type { WorkdirStatus } from '../utils/fileStatus';
import { normalizeBlame, startsBlameRun } from '../utils/blame';
import { errorMessage, toastError } from '../utils/errorHandler';
import { exactDate, formatDate } from '../utils/dateFormat';
import { binaryNotice, formatCount, largeDiffNotice } from '../utils/diffNotice';
import { AuthorAvatar } from './graph/AuthorAvatar';
import { useConfirm } from './ConfirmDialog';
import { confirmDestructive } from '../utils/destructive';
import { showToast } from './Toast';
import { diffPrefs, diffViewArg, diffViewKey, diffWrap, navigateChange, setDiffPrefs } from '../stores/diffPrefs';
import { openFileView, WORKTREE } from '../stores/fileViewStore';
import { OverflowMenu, type OverflowItem } from './OverflowMenu';
import { createToolbarFit, hiddenAt } from '../utils/toolbarFit';
import { isImagePath } from '../utils/textFile';
import type { Seg } from '../utils/highlight';
import {
  CodeText, createDiffHighlighter, withWordDiff, DiffViewControls, FileActionButtons, useChangeNavigation, type SideRef,
} from './fileview/shared';
import { ImageDiff } from './fileview/ImageDiff';
import { RestoreFiles } from './modals/RestoreFiles';
import { openDiffTool } from '../externalTools';
import { setDiffTarget } from '../stores/diffTarget';
import { FileListBar } from './FileListParts';
import { createFindHost, DIFF_FIND_SELECTOR, FindBar } from './FindBar';
import {
  buildFileTree, filterFiles, flattenTree, loadFileListPrefs, saveFileListPrefs, sortFiles, type FileListPrefs,
} from '../utils/fileTree';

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

/** First name of an author: the narrow inline-blame gutter shows it instead of ambiguous initials. */
export function blameName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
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
  const wdSummary = () => {
    const w = wd();
    const n = w.staged.length + w.unstaged.length + w.conflicted.length;
    if (!n) return 'Working tree clean';
    return `${n.toLocaleString('en')} changed file${n === 1 ? '' : 's'} (${snapshotSummary(w)}). Select a file in the list to see its changes.`;
  };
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
    const view = diffViewArg();
    const viewKey = diffViewKey();
    const current = () => props.repoId === id && commitSha() === sha && commitFile() === path && repoVersion() === version && diffViewKey() === viewKey;
    setLoadingDiff(true);
    setCommitDiffErr(null);
    invoke<string>('cmd_get_diff', { repoId: id, fromSha: parent, toSha: d.sha, path: renamed ? null : path, view }).then(
      text => {
        if (!current()) return;
        const files = parseUnifiedDiff(text);
        const match = files.find(f => f.newPath === path) ?? files.find(f => f.path === path || f.oldPath === path);
        setCommitDiff(match ?? (renamed ? null : files[0] ?? null));
        setLoadingDiff(false);
      },
      e => {
        if (!current()) return;
        setCommitDiff(null);
        setCommitDiffErr(errorMessage(e));
        setLoadingDiff(false);
      },
    );
  });

  // Precise per-side hunks (index→workdir = unstaged, HEAD→index = staged) for the selected
  // working-tree file. Null means "not loaded / unsupported": fall back to the combined diff.
  interface SideHunks { hunks: DiffHunk[]; binary: boolean; truncated: boolean; lfs: LfsChange | null }
  const [wipHunks, setWipHunks] = createSignal<{ path: string; viewKey: string; unstaged: SideHunks; staged: SideHunks } | null>(null);
  const side = (dtos: HunkDTO[]): SideHunks => ({ hunks: fromHunkDTOs(dtos), ...hunkFlags(dtos), lfs: dtos.find(d => d.lfs)?.lfs ?? null });
  createEffect(() => {
    const id = props.repoId;
    const path = selectedFilePath();
    const version = repoVersion();
    const view = diffViewArg();
    const viewKey = diffViewKey();
    if (!id || !path || mode() !== 'workdir') { setWipHunks(null); return; }
    invoke<HunkDTO[]>('cmd_get_commit_hunks', { repoId: id, sha: WIP_SHA, path, view }).then(
      dtos => {
        if (props.repoId !== id || selectedFilePath() !== path || repoVersion() !== version || diffViewKey() !== viewKey) return;
        setWipHunks({
          path,
          viewKey,
          unstaged: side(dtos.filter(h => !h.staged)),
          staged:   side(dtos.filter(h => h.staged)),
        });
      },
      () => { if (props.repoId === id && selectedFilePath() === path) setWipHunks(null); },
    );
  });

  const precise = () => {
    const w = wipHunks();
    return mode() === 'workdir' && !!w && w.path === selectedFilePath() && w.viewKey === diffViewKey() ? w : null;
  };
  // Non-default view (whitespace ignored, full file): hunks no longer match the backend's
  // staging diff, so partial staging is refused and only the precise per-side hunks are shown.
  const customView = () => !!diffViewArg();
  const whitespaceIgnored = () => diffPrefs().ignoreWhitespace;
  const fullFile = () => diffPrefs().layout === 'full';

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
    if (!customView() && !mine.hunks.length && !mine.binary && !other.hunks.length && !other.binary) return combined;
    return {
      oldPath: combined?.oldPath ?? path, newPath: combined?.newPath ?? path, path,
      status: combined?.status ?? 'modified', binary: mine.binary, truncated: mine.truncated,
      hunks: mine.hunks, ...countChanges(mine.hunks),
    };
  };

  // Git LFS files show their pointer details instead of a text or binary diff.
  const lfsChange = (): LfsChange | null => {
    if (mode() === 'commit') return lfsChangeFromDiff(commitDiff());
    const w = precise();
    const e = wdEntry();
    if (!w || !e) return null;
    return (e.side === 'staged' ? w.staged : w.unstaged).lfs;
  };
  const isLfs = () => !!lfsChange() || (mode() === 'workdir' && !!wdEntry()?.lfs);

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
    if (!isUnstagedSide() || !e || e.status === 'Untracked' || !f || f.binary || f.truncated || whitespaceIgnored()) return false;
    // Hunk/line indices refer to the index→workdir diff. Without per-side hunks we only have
    // HEAD→workdir, which lines up only when nothing of this file is staged yet.
    return !!precise() || !isPartiallyStaged(e.path);
  };
  // Staged side: hunk / line indices refer to the HEAD→index hunks, only known precisely.
  const canUnstagePartial = () => {
    const e = wdEntry(); const f = fileDiff();
    if (mode() !== 'workdir' || e?.side !== 'staged' || !precise() || !f || f.binary || f.truncated || whitespaceIgnored()) return false;
    return true;
  };
  const canPartial = () => canStagePartial() || canUnstagePartial();

  // ── Old / new sides of the active file (highlighting, images) ──────────────
  const sides = (): { old: SideRef | null; new: SideRef | null } | null => {
    const path = activePath();
    if (!path) return null;
    if (mode() === 'commit') {
      const d = details();
      if (!d || !detailsMatch()) return null;
      const st = activeStatus();
      const oldPath = commitDiff()?.oldPath ?? path;
      const parent = d.parents[0];
      return {
        old: parent && st !== 'Added' ? { rev: parent, path: oldPath } : null,
        new: st === 'Deleted' ? null : { rev: d.sha, path },
      };
    }
    const e = wdEntry();
    if (!e || e.side === 'conflicted') return null;
    if (e.side === 'staged') {
      return { old: e.status === 'Added' ? null : { rev: 'HEAD', path }, new: e.status === 'Deleted' ? null : { rev: 'INDEX', path } };
    }
    // Combined diff against HEAD when the per-side hunks are unavailable.
    const base = !precise() && isPartiallyStaged(path) ? 'HEAD' : 'INDEX';
    return { old: e.status === 'Untracked' ? null : { rev: base, path }, new: e.status === 'Deleted' ? null : { rev: 'WORKTREE', path } };
  };
  const highlight = createDiffHighlighter(() => {
    const f = fileDiff(); const s = sides(); const id = props.repoId;
    return f && s && id ? { repoId: id, file: f, ...s } : null;
  });
  const isSvg = () => /\.svg$/i.test(activePath() ?? '');
  const [svgAsText, setSvgAsText] = createSignal(false);
  const showImage = () => isImagePath(activePath()) && !!sides() && !(svgAsText() && isSvg());
  // A commit's LFS pointer is only known once its diff is loaded: never show it as an image.
  const imageView = () => {
    if (!showImage() || isLfs()) return false;
    if (mode() !== 'commit') return true;
    const d = commitDiff();
    const loaded = !!d && (d.path === activePath() || d.newPath === activePath());
    return loaded && !commitDiffErr();
  };
  const canEdit = () => mode() === 'workdir' && !!wdEntry() && wdEntry()!.status !== 'Deleted' && wdEntry()!.side !== 'conflicted';

  let bodyEl: HTMLDivElement | undefined;
  let rootEl: HTMLDivElement | undefined;
  useChangeNavigation(() => bodyEl);
  const find = createFindHost(() => rootEl);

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
    const includeStaged = e.side === 'staged';
    const ok = await confirm({
      ...discardPrompt(e.path, e.status, includeStaged, await discardCoverage(props.repoId, [e.path])),
      dangerConfirm: true,
    });
    if (ok) await run(async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_changes', { repoId: props.repoId, path: e.path, includeStaged })), `Failed to discard ${e.path}`);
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

  // Discard: unstaged side reverts the working file; staged side also removes it from the index.
  const discardHunk = async (idx: number) => {
    const path = selectedFilePath(); const e = wdEntry();
    if (!path || !e) return;
    const staged = e.side === 'staged';
    const undo = discardUndoNote(await discardCoverage(props.repoId, [path]));
    const ok = await confirmDestructive({
      title: 'Discard hunk?',
      message: staged
        ? `This hunk is removed from the index and from ${path} on disk. ${undo}`
        : `This hunk's changes to ${path} will be lost. ${undo}`,
      confirmLabel: 'Discard hunk',
    });
    if (ok) await run(async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_hunk', { repoId: props.repoId, path, hunkIdx: idx, staged })), 'Failed to discard hunk');
  };
  const discardSelectedLines = async () => {
    const path = selectedFilePath(); const sel = selLines(); const e = wdEntry();
    if (!path || !sel.size || !e) return;
    const staged = e.side === 'staged';
    const n = `${sel.size} line${sel.size > 1 ? 's' : ''}`;
    const undo = discardUndoNote(await discardCoverage(props.repoId, [path]));
    const ok = await confirmDestructive({
      title: `Discard ${n}?`,
      message: staged
        ? `The selected changes are removed from the index and from ${path} on disk. ${undo}`
        : `The selected changes to ${path} will be lost. ${undo}`,
      confirmLabel: 'Discard',
    });
    if (!ok) return;
    const { addedRanges, removedRanges } = planLineStaging(sel);
    await run(async () => {
      reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_lines', { repoId: props.repoId, path, addedRanges, removedRanges, staged }));
      showToast(`Discarded ${n}`, 'success');
    }, 'Failed to discard lines');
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

  // Commit file list view: list / tree and sort persisted for this panel, filter for the session.
  const [listPrefs, setListPrefs] = createSignal<FileListPrefs>(loadFileListPrefs('commit'));
  const [fileFilter, setFileFilter] = createSignal('');
  const updateListPrefs = (p: FileListPrefs) => { setListPrefs(p); saveFileListPrefs('commit', p); };

  // The file shown here is what Ctrl/⌘+D opens in the external diff tool.
  createEffect(() => {
    const id = props.repoId; const path = activePath();
    if (!id || !path) { setDiffTarget(null); return; }
    setDiffTarget(mode() === 'commit'
      ? (detailsMatch() ? { repoId: id, path, sha: details()!.sha } : null)
      : { repoId: id, path, side: wdEntry()?.side ?? 'unstaged' });
  });
  onCleanup(() => setDiffTarget(null));

  // Paths pre-checked in the Restore files dialog (open while non-null).
  const [restoring, setRestoring] = createSignal<string[] | null>(null);

  const copySha = () => {
    const sha = details()?.sha; if (!sha) return;
    navigator.clipboard.writeText(sha).then(
      () => showToast('SHA copied', 'success', sha.slice(0, 12)),
      e => toastError(e, 'Copy failed'),
    );
  };

  const fit = createToolbarFit(8);
  // A wide line in the previous file or hunk list must not leave the gutter scrolled out of view.
  createEffect(on(() => [activePath(), fileDiff()?.hunks.length], () => { if (bodyEl) bodyEl.scrollLeft = 0; }, { defer: true }));
  // Anything that changes which controls the toolbar holds can change whether it wraps.
  createEffect(() => {
    activePath(); mode(); wdEntry()?.side; selLines().size; diffMode(); isSvg(); canEdit(); details();
    fit.refit();
  });

  /** Items hidden from the bar at the current fit level; mirrors the `tb-pN` buttons. */
  const overflowItems = (): OverflowItem[] => {
    const path = activePath();
    const id = props.repoId;
    if (!path || !id) return [];
    const lv = fit.level();
    const d = details();
    const w = wdEntry();
    const items: OverflowItem[] = [];
    const add = (prio: number, item: OverflowItem) => { if (hiddenAt(lv, prio)) items.push(item); };
    add(7, { label: 'Ignore whitespace', checked: diffPrefs().ignoreWhitespace, onClick: () => setDiffPrefs({ ignoreWhitespace: !diffPrefs().ignoreWhitespace }) });
    add(7, { label: 'Wrap long lines', checked: diffWrap(), onClick: () => setDiffPrefs({ wrap: !diffWrap() }) });
    add(6, { label: 'File history', sepBefore: true, onClick: () => void openFileView(id, path, 'history') });
    add(6, { label: 'Blame file', onClick: () => void openFileView(id, path, 'blame', { rev: mode() === 'commit' ? d?.sha : WORKTREE }) });
    if (mode() === 'commit') {
      add(6, {
        label: 'Inline blame', checked: blameOn() && diffMode() === 'inline', disabled: diffMode() === 'split',
        title: diffMode() === 'split' ? 'Blame is only available in inline mode' : undefined,
        onClick: () => setBlameOn(v => !v),
      });
    }
    if (canEdit()) add(5, { label: 'Edit file', sepBefore: true, onClick: () => void openFileView(id, path, 'file', { rev: WORKTREE, edit: true }) });
    if (mode() === 'commit' && d) {
      add(4, { label: 'Restore…', sepBefore: true, onClick: () => setRestoring([path]) });
      if (activeStatus() !== 'Deleted') add(3, { label: 'View file', onClick: () => void openFileView(id, path, 'file', { rev: d.sha }) });
    }
    if (mode() === 'commit' ? !!d : !!w && w.side !== 'conflicted' && w.status !== 'Untracked') {
      add(2, {
        label: 'External diff', sepBefore: true,
        onClick: () => void openDiffTool(id, mode() === 'commit'
          ? { path, sha: d!.sha }
          : { path, side: w!.side === 'staged' ? 'staged' : 'unstaged' }),
      });
    }
    if (isSvg()) add(1, { label: 'SVG source', checked: svgAsText(), onClick: () => setSvgAsText(v => !v) });
    if (!fileDiff()?.binary) {
      const layout = diffPrefs().layout;
      add(8, { label: 'Inline view', sepBefore: true, checked: diffMode() === 'inline', onClick: () => setDiffMode('inline') });
      add(8, { label: 'Split view', checked: diffMode() === 'split', onClick: () => setDiffMode('split') });
      add(8, { label: 'Changed parts only', checked: layout === 'hunks', onClick: () => setDiffPrefs({ layout: 'hunks' }) });
      add(8, { label: 'Whole file', checked: layout === 'full', onClick: () => setDiffPrefs({ layout: 'full' }) });
      add(8, { label: 'Previous change', onClick: () => navigateChange(-1) });
      add(8, { label: 'Next change', onClick: () => navigateChange(1) });
    }
    return items;
  };

  return (
    <div class="diff-viewer dv" data-mode={mode()} ref={rootEl}>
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
                  <AuthorAvatar name={d().author} email={d().author_email} size={16} />
                  <span class="dv-author" title={d().author_email}>{d().author}</span>
                  <span class="dv-dot">·</span>
                  <span title={exactDate(d().date)}>{formatDate(d().date)}</span>
                  <span class="dv-dot">·</span>
                  <button class="dv-sha" onClick={copySha} title="Copy full SHA">
                    {d().sha.slice(0, 7)}
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><rect x="4" y="4" width="6.5" height="6.5" rx="1.2" stroke="currentColor" stroke-width="1.1"/><path d="M8 4V2.7c0-.7-.5-1.2-1.2-1.2H2.7c-.7 0-1.2.5-1.2 1.2v4.1c0 .7.5 1.2 1.2 1.2H4" stroke="currentColor" stroke-width="1.1"/></svg>
                  </button>
                  <Show when={d().parents.length > 0}>
                    <span class="dv-dot">·</span>
                    <span class="dv-parents">
                      <span class="dv-parents-label">{d().parents.length > 1 ? 'parents' : 'parent'}</span>
                      <For each={d().parents}>
                        {(p) => <button class="dv-parent" title={`Select ${p}`} onClick={() => setSelectedCommitSha(p)}>{p.slice(0, 7)}</button>}
                      </For>
                    </span>
                  </Show>
                  <span class="dv-dot">·</span>
                  <span>{d().changed_files.length} file{d().changed_files.length === 1 ? '' : 's'}</span>
                  {/* The stat comes before the optional chips so it stays on the first row at narrow widths. */}
                  <Show when={commitTotals().a > 0}><span class="dv-add">+{formatCount(commitTotals().a)}</span></Show>
                  <Show when={commitTotals().d > 0}><span class="dv-rem">−{formatCount(commitTotals().d)}</span></Show>
                  <Show when={props.repoId}>{(id) => <SignatureBadge repoId={id()} sha={d().sha} />}</Show>
                  <Show when={d().changed_files.length > 0}>
                    <button class="dv-parent" title="Restore files of this commit into the working tree" onClick={() => setRestoring([])}>Restore files…</button>
                  </Show>
                </div>
              </div>
            )}
          </Show>
        </Show>
        <button class="dv-close" title="Close (Esc)" onClick={closePanel}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
      </div>

      <Show when={restoring() && mode() === 'commit' && detailsMatch() && props.repoId}>
        <RestoreFiles
          repoId={props.repoId!}
          sha={details()!.sha}
          parent={details()!.parents[0] ?? null}
          files={details()!.changed_files.map(f => ({ path: f.path, status: f.status }))}
          initial={restoring()!}
          onClose={() => setRestoring(null)}
        />
      </Show>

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
            <Show when={commitItems().length > 1 || fileFilter()}>
              <FileListBar prefs={listPrefs()} onPrefs={updateListPrefs} filter={fileFilter()} onFilter={setFileFilter} />
            </Show>
            <FileGroup items={sortFiles(filterFiles(commitItems(), fileFilter()), listPrefs().sort)} tree={listPrefs().mode === 'tree'}
              activePath={activePath()} onPick={(it) => setCommitFile(it.path)} />
            <Show when={detailsMatch() && commitItems().length === 0}>
              <div class="dv-files-empty">No file changes</div>
            </Show>
          </Show>
        </div>

        {/* ── Diff content ── */}
        <div class="dv-content">
          <Show
            when={activePath()}
            fallback={
              <div class="dv-empty">
                {mode() === 'commit' ? (detailsMatch() ? 'Select a file to see its changes' : '') : wdSummary()}
              </div>
            }
          >
            <div class="dv-toolbar has-overflow" data-hide={fit.level()} ref={fit.bind}>
              <Show when={activeStatus()}>
                <span class={`file-status-badge wt-stat-${statusClass(activeStatus())}`} title={statusTitle(activeStatus())}>{statusCode(activeStatus())}</span>
              </Show>
              <span class="dv-file-path" title={activePath()!}>
                <span class="wt-dir">{splitPath(activePath()!).dir}</span>{splitPath(activePath()!).name}
              </span>
              <Show when={isLfs()}><span class="lfs-badge" title="Stored with Git LFS">LFS</span></Show>
              <Show when={(fileDiff()?.additions ?? 0) > 0}><span class="dv-add">+{formatCount(fileDiff()!.additions)}</span></Show>
              <Show when={(fileDiff()?.deletions ?? 0) > 0}><span class="dv-rem">−{formatCount(fileDiff()!.deletions)}</span></Show>
              <Show when={mode() === 'workdir' && wdEntry()}>
                <span class="dv-side-pill">{wdEntry()!.side === 'staged' ? 'Staged' : wdEntry()!.status === 'Untracked' ? 'Untracked' : wdEntry()!.side === 'conflicted' ? 'Conflicted' : 'Unstaged'}</span>
              </Show>

              <div class="diff-toolbar-right">
                <Show when={mode() === 'workdir' && wdEntry()?.side === 'unstaged'}>
                  <Show when={selLines().size > 0}>
                    <button class="diff-tool-btn accent" disabled={busy()} onClick={stageSelectedLines}>
                      Stage {selLines().size} line{selLines().size > 1 ? 's' : ''}
                    </button>
                    <button class="diff-tool-btn wt-danger" disabled={busy()} onClick={discardSelectedLines}>
                      Discard {selLines().size} line{selLines().size > 1 ? 's' : ''}
                    </button>
                    <button class="diff-tool-btn" onClick={() => setSelLines(new Set<string>())}>Clear</button>
                  </Show>
                  <button class="diff-tool-btn wt-danger" disabled={busy()} onClick={discardFile}>
                    {wdEntry()!.status === 'Untracked' ? 'Delete permanently…' : 'Discard'}
                  </button>
                  <button class="diff-tool-btn accent" disabled={busy()} onClick={stageFile}>Stage file</button>
                </Show>
                <Show when={mode() === 'workdir' && wdEntry()?.side === 'staged'}>
                  <Show when={selLines().size > 0}>
                    <button class="diff-tool-btn" disabled={busy()} onClick={unstageSelectedLines}>
                      Unstage {selLines().size} line{selLines().size > 1 ? 's' : ''}
                    </button>
                    <button class="diff-tool-btn wt-danger" disabled={busy()} onClick={discardSelectedLines}
                      title="Remove the selected lines from the index and the working file">
                      Discard {selLines().size} line{selLines().size > 1 ? 's' : ''}
                    </button>
                    <button class="diff-tool-btn" onClick={() => setSelLines(new Set<string>())}>Clear</button>
                  </Show>
                  <button class="diff-tool-btn wt-danger" disabled={busy()} title="Discard staged and unstaged changes" onClick={discardFile}>Discard</button>
                  <button class="diff-tool-btn" disabled={busy()} onClick={unstageFile}>Unstage file</button>
                </Show>
                <Show when={!fileDiff()?.binary}>
                <div class="diff-seg tb-p8">
                  <button class="diff-seg-btn" classList={{ active: diffMode() === 'inline' }} aria-pressed={diffMode() === 'inline'} onClick={() => setDiffMode('inline')}>Inline</button>
                  <button class="diff-seg-btn" classList={{ active: diffMode() === 'split' }} aria-pressed={diffMode() === 'split'} onClick={() => setDiffMode('split')}>Split</button>
                </div>
                <DiffViewControls />
                </Show>
                <Show when={isSvg()}>
                  <button class="diff-tool-btn tb-p1" classList={{ active: svgAsText() }} aria-pressed={svgAsText()} onClick={() => setSvgAsText(v => !v)}
                    title="Compare the SVG source instead of the rendered images">SVG source</button>
                </Show>
                <Show when={props.repoId}>
                  {(id) => (
                    <FileActionButtons repoId={id()} path={activePath()!} canEdit={canEdit()}
                      rev={mode() === 'commit' ? details()?.sha : undefined} />
                  )}
                </Show>
                <Show when={props.repoId && (mode() === 'commit' ? !!details() : wdEntry() && wdEntry()!.side !== 'conflicted' && wdEntry()!.status !== 'Untracked')}>
                  <button class="diff-tool-btn tb-p2" title="Open in the external diff tool (Ctrl/⌘+D)"
                    onClick={() => void openDiffTool(props.repoId!, mode() === 'commit'
                      ? { path: activePath()!, sha: details()!.sha }
                      : { path: activePath()!, side: wdEntry()!.side === 'staged' ? 'staged' : 'unstaged' })}>External diff</button>
                </Show>
                <Show when={mode() === 'commit' && details() && props.repoId}>
                  <button class="diff-tool-btn tb-p4" title="Restore this file (or others of the commit) from this commit or from before it"
                    onClick={() => setRestoring([activePath()!])}>Restore…</button>
                </Show>
                <Show when={mode() === 'commit' && activeStatus() !== 'Deleted' && details() && props.repoId}>
                  <button
                    class="diff-tool-btn tb-p3"
                    title="Show the whole file as it is in this commit"
                    onClick={() => void openFileView(props.repoId!, activePath()!, 'file', { rev: details()!.sha })}
                  >View file</button>
                </Show>
                <Show when={mode() === 'commit'}>
                  <button
                    class="diff-tool-btn tb-p6"
                    classList={{ active: blameOn() && diffMode() === 'inline' }}
                    aria-pressed={blameOn() && diffMode() === 'inline'}
                    disabled={diffMode() === 'split'}
                    onClick={() => setBlameOn(v => !v)}
                    title={diffMode() === 'split' ? 'Blame is only available in inline mode' : 'Toggle blame'}
                  >Blame</button>
                </Show>
                <OverflowMenu items={overflowItems()} />
              </div>
            </div>

            <Show when={mode() === 'workdir' && !precise() && wdEntry() && isPartiallyStaged(wdEntry()!.path)}>
              <div class="dv-notice">This file has staged and unstaged changes — showing the combined diff against HEAD. Hunk and line staging are disabled for it.</div>
            </Show>
            <Show when={mode() === 'workdir' && whitespaceIgnored() && (wdEntry()?.side === 'unstaged' || wdEntry()?.side === 'staged') && wdEntry()?.status !== 'Untracked'}>
              <div class="dv-notice">Whitespace changes are hidden: hunk and line staging are disabled. Turn off “Ignore whitespace” to stage parts of this file.</div>
            </Show>
            <Show when={canPartial() && diffMode() === 'inline' && selLines().size === 0}>
              <div class="dv-hint">Tip: click changed lines (Shift for a range) to {canUnstagePartial() ? 'unstage' : 'stage'} only those lines.{fullFile() ? ' Hunk buttons are available in the Hunks view.' : ''}</div>
            </Show>

            <Show when={find.open()}>
              <FindBar root={() => bodyEl} selector={DIFF_FIND_SELECTOR} onClose={find.close} />
            </Show>
            <div class="dv-body" ref={bodyEl}>
              <Show when={imageView() && props.repoId}>
                <ImageDiff repoId={props.repoId!} old={sides()!.old} new={sides()!.new} />
              </Show>
              <Show when={!imageView()}>
              <Show when={lfsChange()} fallback={<DiffBody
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
                onDiscardHunk={(idx) => void discardHunk(idx)}
                selected={selLines()}
                onLineClick={toggleLine}
                blame={showBlame() ? blame() : null}
                hunkActions={!fullFile()}
                highlight={highlight}
                wrap={diffWrap()}
              />}>
                {(c) => <LfsChangeView change={c()} />}
              </Show>
              </Show>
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
  /** Folder tree instead of the path list. */
  tree?: boolean;
}) {
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
  const toggle = (path: string) => {
    const next = new Set(collapsed());
    if (next.has(path)) next.delete(path); else next.add(path);
    setCollapsed(next);
  };
  const rows = () => (props.tree
    ? flattenTree(buildFileTree(props.items), collapsed())
    : props.items.map(item => ({ kind: 'file' as const, item, depth: 0 })));
  return (
    <Show when={props.items.length > 0}>
      <Show when={props.title}>
        <div class="dv-files-title">{props.title} <span class="staging-count">{props.items.length}</span></div>
      </Show>
      <For each={rows()}>
        {(row) => {
          if (row.kind === 'folder') {
            return (
              <button class="dv-file dv-folder" style={{ 'padding-left': `${6 + row.depth * 12}px` }} title={row.folder.path}
                aria-expanded={!row.collapsed} onClick={() => toggle(row.folder.path)}>
                <span class="wt-folder-chevron" classList={{ collapsed: row.collapsed }} aria-hidden="true">▾</span>
                <span class="dv-file-name"><span class="wt-dir">{row.folder.name}/</span></span>
                <span class="staging-count">{row.folder.count}</span>
              </button>
            );
          }
          const it = row.item;
          const parts = splitPath(it.path);
          const active = () => props.activePath === it.path && (!it.side || !props.activeSide || props.activeSide === it.side);
          return (
            <button
              class="dv-file"
              classList={{ active: active() }}
              style={props.tree ? { 'padding-left': `${6 + (row.depth + 1) * 12}px` } : undefined}
              title={`${it.path} — ${statusTitle(it.status)}`}
              onClick={() => props.onPick(it)}
            >
              <span class={`file-status-badge wt-stat-${statusClass(it.status)}`}>{statusCode(it.status)}</span>
              <span class="dv-file-name">
                <span class="wt-name">{parts.name}</span>
                <Show when={parts.dir && !props.tree}><span class="wt-dir"><bdo dir="ltr">{parts.dir}</bdo></span></Show>
              </span>
              <span class="wt-lines">
                <Show when={(it.additions ?? 0) > 0}><span class="add">+{formatCount(it.additions!)}</span></Show>
                <Show when={(it.deletions ?? 0) > 0}><span class="rem">−{formatCount(it.deletions!)}</span></Show>
              </span>
            </button>
          );
        }}
      </For>
    </Show>
  );
}

// ── Git LFS object ───────────────────────────────────────────────────────────

function LfsChangeView(props: { change: LfsChange }): JSX.Element {
  const oid = (o: string | null, size: number | null) => (o ? o.slice(0, 12) : size !== null ? 'working copy' : 'none');
  return (
    <div class="lfs-change" role="group" aria-label="Git LFS object">
      <div class="lfs-change-title"><span class="lfs-badge">LFS</span> Git LFS object — the content is not diffed</div>
      <dl class="lfs-change-grid">
        <dt>Object</dt>
        <dd>
          <code title={props.change.old_oid ?? undefined}>{oid(props.change.old_oid, props.change.old_size)}</code>
          {' → '}
          <code title={props.change.new_oid ?? undefined}>{oid(props.change.new_oid, props.change.new_size)}</code>
        </dd>
        <dt>Size</dt>
        <dd>{formatBytes(props.change.old_size)} → {formatBytes(props.change.new_size)}</dd>
      </dl>
    </div>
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
  /** "Discard hunk" next to the stage / unstage button (working-tree diffs). */
  onDiscardHunk?: (idx: number) => void;
  selected:      Set<string>;
  onLineClick:   (line: DiffLine, shift: boolean) => void;
  blame:         Map<number, BlameLineDTO> | null;
  /** Stage / unstage hunk buttons (default: whenever lines can be staged). */
  hunkActions?:  boolean;
  highlight?:    (line: DiffLine) => Seg[] | null;
  wrap?:         boolean;
}

export function DiffBody(props: DiffBodyProps): JSX.Element {
  const lineCount = () => (props.file ? diffLineCount(props.file) : 0);
  return (
    <Show when={!props.error} fallback={<div class="dv-empty dv-error">{props.error}</div>}>
      <Show when={props.file} fallback={<div class="dv-empty">{props.loading ? 'Loading diff…' : 'No changes to show for this file.'}</div>}>
        {(file) => (
          <Show when={!file().binary} fallback={<div class="dv-empty">{binaryNotice(file().path)}</div>}>
            <Show when={file().truncated}>
              <div class="dv-notice dv-truncated" role="status">Diff truncated: this file is too large to display completely. Line staging is disabled for it.</div>
            </Show>
            <Show when={file().hunks.length > 0} fallback={<div class="dv-empty">No content changes (empty file or mode change only).</div>}>
              <Show
                when={props.forceLarge || lineCount() <= LARGE_DIFF_LINES}
                fallback={
                  <div class="dv-empty">
                    {largeDiffNotice(lineCount())}
                    <button class="diff-tool-btn" onClick={props.onForceLarge}>Show anyway</button>
                  </div>
                }
              >
                <div class="dv-lines" classList={{ split: props.split, 'with-blame': !!props.blame, wrap: !!props.wrap }}>
                  <For each={file().hunks}>
                    {(hunk, hi) => (
                      <>
                        <div class="dv-hunk-header">
                          <span class="dv-hunk-at">@@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@</span>
                          <span class="dv-hunk-ctx">{hunk.section}</span>
                          <Show when={props.canStageHunks && props.hunkActions !== false}>
                            <button class="diff-stage-hunk" disabled={props.busy} onClick={() => props.onStageHunk(hi())}>{props.hunkLabel ?? 'Stage hunk'}</button>
                            <Show when={props.onDiscardHunk}>
                              <button class="diff-stage-hunk wt-danger" disabled={props.busy} onClick={() => props.onDiscardHunk?.(hi())}>Discard hunk</button>
                            </Show>
                          </Show>
                        </div>
                        <Show when={props.split} fallback={<InlineHunk hunk={hunk} {...props} />}>
                          <SplitHunk hunk={hunk} highlight={props.highlight} />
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
  const segsFor = withWordDiff(() => props.hunk.lines, props.highlight);
  return (
    <For each={props.hunk.lines}>
      {(line, i) => {
        const b = () => (props.blame && line.newNo != null ? props.blame.get(line.newNo) : undefined);
        const prev = () => { const p = props.hunk.lines[i() - 1]; return props.blame && p?.newNo != null ? props.blame.get(p.newNo) : undefined; };
        const key = lineKey(line);
        const selectable = () => props.canStageHunks && !!key;
        return (
          <div
            class={`dv-row ${line.kind}`}
            classList={{ selected: !!key && props.selected.has(key), selectable: selectable() }}
            onClick={e => { if (selectable()) props.onLineClick(line, e.shiftKey); }}
          >
            <Show when={props.blame}>
              <span class="dv-blame" title={b() ? `${b()!.author} · ${exactDate(b()!.date)}\n${b()!.sha.slice(0, 7)} ${b()!.message}` : ''}>
                <Show when={startsBlameRun(prev(), b())}><span class="dv-blame-name">{blameName(b()!.author)}</span> <span class="dv-blame-date">{formatDate(b()!.date, 'short')}</span></Show>
              </span>
            </Show>
            <span class="dv-ln">{line.oldNo ?? ''}</span>
            <span class="dv-ln">{line.newNo ?? ''}</span>
            <span class="dv-sym">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
            <span class="dv-code"><CodeText text={line.content} segs={segsFor(line)} /><Show when={line.noNewline}><span class="dv-eof" title="No newline at end of file">⊘</span></Show></span>
          </div>
        );
      }}
    </For>
  );
}

function SplitHunk(props: { hunk: DiffHunk; highlight?: (line: DiffLine) => Seg[] | null }) {
  const rows = createMemo(() => toSplitRows(props.hunk.lines));
  const segsFor = withWordDiff(() => props.hunk.lines, props.highlight);
  return (
    <For each={rows()}>
      {(row) => (
        <div class="dv-srow">
          <span class="dv-ln" classList={{ [row.left?.kind ?? 'none']: true }}>{row.left?.oldNo ?? ''}</span>
          <span class="dv-code" classList={{ [row.left?.kind ?? 'none']: true }}>{row.left ? <CodeText text={row.left.content} segs={segsFor(row.left)} /> : ''}</span>
          <span class="dv-ln" classList={{ [row.right?.kind ?? 'none']: true }}>{row.right?.newNo ?? ''}</span>
          <span class="dv-code" classList={{ [row.right?.kind ?? 'none']: true }}>{row.right ? <CodeText text={row.right.content} segs={segsFor(row.right)} /> : ''}</span>
        </div>
      )}
    </For>
  );
}
