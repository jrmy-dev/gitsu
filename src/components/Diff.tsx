import { createSignal, createEffect, createMemo, on, onCleanup, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  diffMode, setDiffMode, blameOn, setBlameOn, repoVersion, notifyRepoChanged,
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
import { binaryNotice, formatCount } from '../utils/diffNotice';
import { AuthorAvatar } from './graph/AuthorAvatar';
import { useConfirm } from './ConfirmDialog';
import { confirmDestructive } from '../utils/destructive';
import { showToast } from './Toast';
import { diffPrefs, diffViewArg, diffViewKey, diffWrap, setDiffPrefs } from '../stores/diffPrefs';
import { openFileView, WORKTREE } from '../stores/fileViewStore';
import { OverflowMenu, type OverflowItem } from './OverflowMenu';
import { createToolbarFit, hiddenAt } from '../utils/toolbarFit';
import { isImagePath } from '../utils/textFile';
import type { Seg } from '../utils/highlight';
import {
  CodeText, createDiffHighlighter, createDiffLayout, withWordDiff, DiffViewControls, useChangeNavigation,
  SPLIT_FALLBACK_TITLE, type SideRef,
} from './fileview/shared';
import { stashShas } from './graph/graphStore';
import { plural } from '../utils/dialogCopy';
import { ImageDiff } from './fileview/ImageDiff';
import { RestoreFiles } from './modals/RestoreFiles';
import { openDiffTool } from '../externalTools';
import { setDiffTarget } from '../stores/diffTarget';
import { FileListBar } from './FileListParts';
import { LoadError } from './LoadError';
import { Icon } from '../icons';
import { formatShortcut, shortcutHint } from '../shortcuts';
import { createFindHost, DIFF_FIND_SELECTOR, FindBar } from './FindBar';
import {
  buildFileTree, filterFiles, flattenTree, loadFileListPrefs, saveFileListPrefs, sortFiles, type FileListPrefs,
} from '../utils/fileTree';

/** Above this many diff lines the file is not rendered until the user asks for it. */
const LARGE_DIFF_LINES = 3000;
const LINE_PICK_TIP = `Click or Space to select this line, ${formatShortcut('Shift')}-click or Shift+arrows for a range`;

/** The "Click changed lines…" coaching line retires once the user has staged or unstaged by line. */
const LINE_HINT_KEY = 'gitsu_line_hint_seen';
const readLineHintSeen = () => { try { return localStorage.getItem(LINE_HINT_KEY) === '1'; } catch { return false; } };
const [lineHintSeen, setLineHintSeen] = createSignal(readLineHintSeen());
function markLineHintSeen() {
  setLineHintSeen(true);
  try { localStorage.setItem(LINE_HINT_KEY, '1'); } catch { /* storage unavailable: the hint just shows again next session */ }
}

/** The pressed line button unmounts with the selection: hand focus back to the line list, or the file list once the file is fully staged. */
function refocusAfterLineAction() {
  queueMicrotask(() => (document.querySelector<HTMLElement>('.dv-lines .dv-row.selectable[tabindex="0"]')
    ?? document.querySelector<HTMLElement>('.wt-row.selected, .file-row.selected'))?.focus());
}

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
  // The header carries the counts (the status bar's wording); the body only says what to do.
  const wdSummary = () => {
    const w = wd();
    return w.staged.length + w.unstaged.length + w.conflicted.length ? 'Select a file in the list to see its changes' : 'Working tree clean';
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
  // The selectable line holding the roving tab stop (keyboard line staging); null: the first one.
  const [cursor,     setCursor]     = createSignal<string | null>(null);
  const [busy,       setBusy]       = createSignal(false);
  let lastClicked: string | null = null;

  createEffect(on([activePath, mode, () => props.repoId, selectedFileSide], () => {
    setForceLarge(false);
    setSelLines(new Set<string>());
    setCursor(null);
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
  // Every consumer of the layout (rendering, blame, the hint) reads the layout the pane can show, not the stored preference.
  const layout = createDiffLayout();
  const viewMode = layout.effectiveMode;
  // A pane this narrow folds the Inline / Split segment into "…" as one checkable item.
  const narrowPane = () => { const w = layout.width(); return w !== null && w <= 760; };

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
  const showBlame = () => blameOn() && mode() === 'commit' && viewMode() === 'inline';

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
      markLineHintSeen();
      refocusAfterLineAction();
    }, 'Failed to unstage lines');
  };
  const stageSelectedLines = () => {
    const path = selectedFilePath(); const sel = selLines(); const f = fileDiff();
    if (!path || !sel.size || !f) return;
    const { addedRanges, removedRanges } = planLineStaging(sel);
    return run(async () => {
      await invoke('cmd_stage_lines', { repoId: props.repoId, path, addedRanges, removedRanges });
      showToast(`Staged ${sel.size} line${sel.size > 1 ? 's' : ''}`, 'success');
      markLineHintSeen();
      refocusAfterLineAction();
    }, 'Failed to stage lines');
  };

  // Discard: unstaged side reverts the working file; staged side also removes it from the index.
  const discardHunk = async (idx: number) => {
    const path = selectedFilePath(); const e = wdEntry();
    if (!path || !e) return;
    const staged = e.side === 'staged';
    const undo = discardUndoNote(await discardCoverage(props.repoId, [path]), 1, true);
    const ok = await confirmDestructive({
      title: 'Discard hunk?',
      // The Undo sentence is always its own second paragraph, never folded into the body sentence.
      message: [staged
        ? `This hunk is removed from the index and from ${path} on disk.`
        : `This hunk's changes to ${path} are lost.`, undo].filter(Boolean).join('\n'),
      confirmLabel: 'Discard hunk',
    });
    if (ok) await run(async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_hunk', { repoId: props.repoId, path, hunkIdx: idx, staged })), 'Failed to discard hunk');
  };
  const discardSelectedLines = async () => {
    const path = selectedFilePath(); const sel = selLines(); const e = wdEntry();
    if (!path || !sel.size || !e) return;
    const staged = e.side === 'staged';
    const n = `${sel.size} line${sel.size > 1 ? 's' : ''}`;
    const undo = discardUndoNote(await discardCoverage(props.repoId, [path]), 1, true);
    const ok = await confirmDestructive({
      title: `Discard ${n}?`,
      message: [staged
        ? `The selected changes are removed from the index and from ${path} on disk.`
        : `The selected changes to ${path} are lost.`, undo].filter(Boolean).join('\n'),
      confirmLabel: 'Discard',
    });
    if (!ok) return;
    const { addedRanges, removedRanges } = planLineStaging(sel);
    await run(async () => {
      reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_lines', { repoId: props.repoId, path, addedRanges, removedRanges, staged }));
      showToast(`Discarded ${n}`, 'success');
      refocusAfterLineAction();
    }, 'Failed to discard lines');
  };

  function toggleLine(line: DiffLine, shift: boolean) {
    const key = lineKey(line);
    if (key) toggleKey(key, shift);
  }

  /** `from`: the line a keyboard range starts on when nothing was picked yet (Shift+arrows). */
  function toggleKey(key: string, shift: boolean, from?: string) {
    if (!canPartial()) return;
    // A keyboard range starts on the line focus leaves, not on a line picked earlier and walked away from.
    if (shift && from) lastClicked = from;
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

  // Tier 8 (Hunks / Full file, change navigation) never folds: the bar wraps to a second row instead. Inline / Split
  // folds on the pane width instead (narrowPane), into "…" as "Split view".
  const fit = createToolbarFit(7);
  // A wide line in the previous file or hunk list must not leave the gutter scrolled out of view.
  createEffect(on(() => [activePath(), fileDiff()?.hunks.length], () => { if (bodyEl) bodyEl.scrollLeft = 0; }, { defer: true }));
  // Anything that changes which controls the toolbar holds can change whether it wraps.
  createEffect(() => {
    activePath(); mode(); wdEntry()?.side; selLines().size; diffMode(); viewMode(); narrowPane(); isSvg(); canEdit(); details(); fileDiff();
    fit.refit();
  });

  const tooLarge = () => { const f = fileDiff(); return !!f && !forceLarge() && diffLineCount(f) > LARGE_DIFF_LINES; };
  // Layout and view controls only change a text diff that is drawn: none for a binary, LFS, image or not-yet-shown large file.
  const viewControls = () => { const f = fileDiff(); return !!f && !f.binary && !tooLarge() && !isLfs() && !imageView(); };
  // Inline blame annotates drawn text lines: no toggle while the body is loading, failed, binary or held back as large.
  const blameShown = () => mode() === 'commit' && viewControls() && !commitDiffErr() && !loadingDiff();

  /** Items hidden from the bar at the current fit level; mirrors the `tb-pN` buttons. */
  const overflowItems = (): OverflowItem[] => {
    const path = activePath();
    const id = props.repoId;
    if (!path || !id) return [];
    const lv = fit.level();
    const d = details();
    const w = wdEntry();
    // Three groups, a separator only between them: the file's scope actions, view toggles, then the other views of the file.
    const scope: OverflowItem[] = [];
    const view: OverflowItem[] = [];
    const open: OverflowItem[] = [];
    const add = (list: OverflowItem[], prio: number, item: OverflowItem) => { if (hiddenAt(lv, prio)) list.push(item); };
    // One scope primary at a time: while lines are selected, the file-level actions wait in "…".
    if (selLines().size > 0 && mode() === 'workdir' && (w?.side === 'unstaged' || w?.side === 'staged')) {
      if (w.side === 'unstaged') scope.push({ label: 'Stage file', disabled: busy(), onClick: () => void stageFile() });
      else scope.push({ label: 'Unstage file', disabled: busy(), onClick: () => void unstageFile() });
      scope.push({ label: w.status === 'Untracked' ? 'Delete from disk…' : 'Discard…', disabled: busy(), onClick: () => void discardFile() });
    } else if (mode() === 'workdir' && w?.side === 'unstaged' && w.status === 'Untracked') {
      add(scope, 3, { label: 'Delete from disk…', disabled: busy(), onClick: () => void discardFile() });
    }
    if (narrowPane() && viewControls()) {
      view.push({
        label: 'Split view', checked: viewMode() === 'split', disabled: !layout.splitAvailable(),
        title: layout.splitAvailable() ? undefined : SPLIT_FALLBACK_TITLE,
        onClick: () => setDiffMode(viewMode() === 'split' ? 'inline' : 'split'),
      });
    }
    add(view, 7, { label: 'Ignore whitespace', checked: diffPrefs().ignoreWhitespace, onClick: () => setDiffPrefs({ ignoreWhitespace: !diffPrefs().ignoreWhitespace }) });
    add(view, 7, { label: 'Wrap long lines', checked: diffWrap(), onClick: () => setDiffPrefs({ wrap: !diffWrap() }) });
    if (blameShown()) {
      add(view, 6, {
        label: 'Inline blame', checked: blameOn() && viewMode() === 'inline', disabled: viewMode() === 'split',
        title: viewMode() === 'split' ? 'Blame is only available in inline mode' : undefined,
        onClick: () => setBlameOn(v => !v),
      });
    }
    if (isSvg()) add(view, 1, { label: 'SVG source', checked: svgAsText(), onClick: () => setSvgAsText(v => !v) });
    // Other views of the file live here at every width: the bar keeps the actions on this diff.
    open.push({ label: 'File history', title: shortcutHint('fileHistory') || undefined, onClick: () => void openFileView(id, path, 'history') });
    // Blame refuses images and binary files.
    if (!fileDiff()?.binary) open.push({ label: 'Blame file', onClick: () => void openFileView(id, path, 'blame', { rev: mode() === 'commit' ? d?.sha : WORKTREE }) });
    if (canEdit()) open.push({ label: 'Edit file', onClick: () => void openFileView(id, path, 'file', { rev: WORKTREE, edit: true }) });
    if (mode() === 'commit' && d && activeStatus() !== 'Deleted') open.push({ label: 'View file', onClick: () => void openFileView(id, path, 'file', { rev: d.sha }) });
    if (mode() === 'commit' ? !!d : !!w && w.side !== 'conflicted' && w.status !== 'Untracked') {
      open.push({
        label: 'Open in external diff tool', title: shortcutHint('externalDiff') || undefined,
        onClick: () => void openDiffTool(id, mode() === 'commit'
          ? { path, sha: d!.sha }
          : { path, side: w!.side === 'staged' ? 'staged' : 'unstaged' }),
      });
    }
    return [scope, view, open].filter(g => g.length > 0).flatMap((g, i) => g.map((it, j) => (i > 0 && j === 0 ? { ...it, sepBefore: true } : it)));
  };

  return (
    <div class="diff-viewer dv" data-mode={mode()} ref={el => { rootEl = el; layout.bind(el); }}>
      {/* ── Header ── */}
      <div class="dv-head">
        <Show
          when={mode() === 'commit'}
          fallback={
            <div class="dv-head-main">
              <div class="dv-subject">Uncommitted changes</div>
              <Show when={snapshotSummary(wd())}>
                {(summary) => <div class="dv-meta"><span>{summary()}</span></div>}
              </Show>
            </div>
          }
        >
          <Show
            when={detailsMatch() && details()}
            fallback={<div class="dv-head-main">{detailsErr() ? <LoadError error={detailsErr()} fallback="Could not load the commit" /> : <div class="dv-subject dv-muted">Loading commit…</div>}</div>}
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
                  {/* Beside the date, not at the end: a trust signal must never be the item the narrow meta line cuts. */}
                  <Show when={props.repoId}>{(id) => <SignatureBadge repoId={id()} sha={d().sha} />}</Show>
                  <span class="dv-dot">·</span>
                  <button class="dv-sha" onClick={copySha} title="Copy full SHA">
                    {d().sha.slice(0, 7)}
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><rect x="4" y="4" width="6.5" height="6.5" rx="1.2" stroke="currentColor" stroke-width="1.1"/><path d="M8 4V2.7c0-.7-.5-1.2-1.2-1.2H2.7c-.7 0-1.2.5-1.2 1.2v4.1c0 .7.5 1.2 1.2 1.2H4" stroke="currentColor" stroke-width="1.1"/></svg>
                  </button>
                  <Show when={d().parents.length > 0}>
                    {/* The dot belongs to the group: a narrow pane hides both, never leaving unlabelled SHA chips. */}
                    <span class="dv-parents">
                      <span class="dv-dot">·</span>
                      {/* A stash's other parents are its index and untracked snapshots: only the commit it was made on is named. */}
                      <span class="dv-parents-label">{stashShas().has(d().sha) ? 'base' : d().parents.length > 1 ? 'parents' : 'parent'}</span>
                      <For each={stashShas().has(d().sha) ? d().parents.slice(0, 1) : d().parents}>
                        {(p) => <button class="dv-parent" title={`Select ${p}`} onClick={() => setSelectedCommitSha(p)}>{p.slice(0, 7)}</button>}
                      </For>
                    </span>
                  </Show>
                  {/* One unit, hidden in a narrow pane: the file list beside it shows the same count and stat. */}
                  <span class="dv-meta-files">
                    <span class="dv-dot">·</span>
                    <span>{d().changed_files.length} file{d().changed_files.length === 1 ? '' : 's'}</span>
                    <Show when={commitTotals().a > 0}><span class="dv-add">+{formatCount(commitTotals().a)}</span></Show>
                    <Show when={commitTotals().d > 0}><span class="dv-rem">−{formatCount(commitTotals().d)}</span></Show>
                  </span>
                </div>
              </div>
            )}
          </Show>
        </Show>
        {/* An action, not data: beside the close button, so a long meta line never pushes it onto a row of its own. */}
        <Show when={mode() === 'commit' && detailsMatch() && details()!.changed_files.length > 0}>
          <button class="diff-tool-btn dv-restore-btn" title="Restore files of this commit into the working tree" onClick={() => setRestoring(activePath() ? [activePath()!] : [])}>Restore files…</button>
        </Show>
        <button class="dv-close" title={`Close (${formatShortcut('Escape')})`} onClick={closePanel}>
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
              {/* A commit's file row and header already show the stat: only the working-tree file says it here. */}
              <Show when={mode() === 'workdir' && (fileDiff()?.additions ?? 0) > 0}><span class="dv-add">+{formatCount(fileDiff()!.additions)}</span></Show>
              <Show when={mode() === 'workdir' && (fileDiff()?.deletions ?? 0) > 0}><span class="dv-rem">−{formatCount(fileDiff()!.deletions)}</span></Show>
              {/* An untracked file's "U" letter already says it: no second tag. */}
              <Show when={mode() === 'workdir' && wdEntry() && !(wdEntry()!.status === 'Untracked' && activeStatus())}>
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
                  <Show when={selLines().size === 0}>
                    {/* Folds into "…" before the bar wraps: deleting an untracked file is the rarer action beside Stage file. */}
                    <button class="diff-tool-btn wt-danger" classList={{ 'tb-p3': wdEntry()!.status === 'Untracked' }} disabled={busy()} onClick={discardFile}>
                      {wdEntry()!.status === 'Untracked' ? 'Delete from disk…' : 'Discard'}
                    </button>
                    <button class="diff-tool-btn accent" disabled={busy()} onClick={stageFile}>Stage file</button>
                  </Show>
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
                  <Show when={selLines().size === 0}>
                    <button class="diff-tool-btn wt-danger" disabled={busy()} title="Discard staged and unstaged changes" onClick={discardFile}>Discard</button>
                    <button class="diff-tool-btn accent" disabled={busy()} onClick={unstageFile}>Unstage file</button>
                  </Show>
                </Show>
                <Show when={viewControls()}>
                <Show when={!narrowPane()}>
                <div class="diff-seg tb-p8" role="group" aria-label="Diff layout">
                  <button class="diff-seg-btn" classList={{ active: viewMode() === 'inline' }} aria-pressed={viewMode() === 'inline'} onClick={() => setDiffMode('inline')}>Inline</button>
                  {/* The pressed button is the layout shown; too narrow, Split is refused and the stored choice returns in a wider pane. */}
                  <button class="diff-seg-btn" classList={{ active: viewMode() === 'split' }} aria-pressed={viewMode() === 'split'}
                    aria-disabled={layout.splitAvailable() ? undefined : 'true'} title={layout.splitAvailable() ? undefined : SPLIT_FALLBACK_TITLE}
                    onClick={() => { if (layout.splitAvailable()) setDiffMode('split'); }}>Split</button>
                </div>
                </Show>
                <DiffViewControls />
                </Show>
                <Show when={isSvg()}>
                  <button class="diff-tool-btn tb-p1" classList={{ active: svgAsText() }} aria-pressed={svgAsText()} onClick={() => setSvgAsText(v => !v)}
                    title="Compare the SVG source instead of the rendered images">SVG source</button>
                </Show>
                <Show when={blameShown()}>
                  <button
                    class="diff-tool-btn tb-p6"
                    classList={{ active: blameOn() && viewMode() === 'inline' }}
                    aria-pressed={blameOn() && viewMode() === 'inline'}
                    disabled={viewMode() === 'split'}
                    onClick={() => setBlameOn(v => !v)}
                    title={viewMode() === 'split' ? 'Blame is only available in inline mode' : undefined}
                  >Inline blame</button>
                </Show>
                <OverflowMenu items={overflowItems()} />
              </div>
            </div>

            <Show when={mode() === 'workdir' && !precise() && wdEntry() && isPartiallyStaged(wdEntry()!.path)}>
              <div class="dv-notice">This file has staged and unstaged changes: showing the combined diff against HEAD. Hunk and line staging are disabled for it.</div>
            </Show>
            <Show when={mode() === 'workdir' && whitespaceIgnored() && (wdEntry()?.side === 'unstaged' || wdEntry()?.side === 'staged') && wdEntry()?.status !== 'Untracked'}>
              <div class="dv-notice dv-notice-action">
                <span>Whitespace changes are hidden: hunk and line staging are disabled.</span>
                <button class="staging-action-btn" onClick={() => setDiffPrefs({ ignoreWhitespace: false })}>Show whitespace changes</button>
              </div>
            </Show>
            <Show when={canPartial() && viewMode() === 'inline' && selLines().size === 0 && !lineHintSeen()}>
              <div class="dv-hint">Click changed lines (Shift for a range) to {canUnstagePartial() ? 'unstage' : 'stage'} only those lines.{fullFile() ? ' Hunk buttons are available in the Hunks view.' : ''}</div>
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
                onRetry={notifyRepoChanged}
                forceLarge={forceLarge()}
                onForceLarge={() => setForceLarge(true)}
                split={viewMode() === 'split'}
                canStageHunks={canPartial()}
                hunkLabel={canUnstagePartial() ? 'Unstage hunk' : 'Stage hunk'}
                busy={busy()}
                onStageHunk={(idx) => (canUnstagePartial() ? unstageHunk(idx) : stageHunk(idx))}
                onDiscardHunk={(idx) => void discardHunk(idx)}
                selected={selLines()}
                onLineClick={toggleLine}
                cursor={cursor()}
                onCursor={setCursor}
                onLineKey={toggleKey}
                onClearSelection={() => { setSelLines(new Set<string>()); lastClicked = null; }}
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
  // Names shared by several rows ("index.ts" × 60): those rows keep their folder visible even in a narrow list.
  const dupNames = createMemo(() => {
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const it of props.items) { const n = splitPath(it.path).name; if (seen.has(n)) dup.add(n); else seen.add(n); }
    return dup;
  });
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
                <span class="wt-folder-chevron" classList={{ collapsed: row.collapsed }} aria-hidden="true">{Icon.chev(10)}</span>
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
              classList={{ active: active(), 'is-dup': !props.tree && dupNames().has(parts.name) }}
              style={props.tree ? { 'padding-left': `${6 + (row.depth + 1) * 12}px` } : undefined}
              title={`${it.path}: ${statusTitle(it.status)}`}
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
      <div class="lfs-change-title"><span class="lfs-badge">LFS</span> Git LFS object: the content is not diffed</div>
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
  /** Reloads after an error (the error state then offers Retry). */
  onRetry?:      () => void;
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
  /** Keyboard line staging: the line holding the tab stop, and the moves and toggles made from the keyboard. */
  cursor?:       string | null;
  onCursor?:     (key: string) => void;
  onLineKey?:    (key: string, shift: boolean, from?: string) => void;
  onClearSelection?: () => void;
  blame:         Map<number, BlameLineDTO> | null;
  /** Stage / unstage hunk buttons (default: whenever lines can be staged). */
  hunkActions?:  boolean;
  highlight?:    (line: DiffLine) => Seg[] | null;
  wrap?:         boolean;
}

/** Loading placeholder of the diff and file views: the shared spinner and what is loading, faded in late so fast loads do not flash. */
export function LoadingState(props: { text: string }): JSX.Element {
  return <div class="dv-empty dv-loading" role="status"><span class="spinner" aria-hidden="true" /><span>{props.text}</span></div>;
}

export function DiffBody(props: DiffBodyProps): JSX.Element {
  const lineCount = () => (props.file ? diffLineCount(props.file) : 0);
  const firstKey = createMemo(() => {
    if (!props.canStageHunks || !props.file) return null;
    for (const h of props.file.hunks) for (const l of h.lines) { const k = lineKey(l); if (k) return k; }
    return null;
  });
  // The cursor line keeps the tab stop while it exists; once staged away, the first pickable line takes it.
  const tabKey = createMemo(() => {
    const c = props.cursor;
    return c && props.file?.hunks.some(h => h.lines.some(l => lineKey(l) === c)) ? c : firstKey();
  });
  // Line staging from the keyboard: arrows walk the selectable lines, Space toggles one, Shift extends, Escape clears.
  const onLinesKey = (e: KeyboardEvent) => {
    const row = (e.target as HTMLElement).closest?.<HTMLElement>('.dv-row.selectable');
    if (!row || (e.target as HTMLElement).closest('button, input, textarea, select')) return;
    const key = row.dataset.lineKey;
    if (!key) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.dv-row.selectable')];
      const next = rows[rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)];
      e.preventDefault();
      if (!next) return;
      next.focus();
      if (e.shiftKey && next.dataset.lineKey) props.onLineKey?.(next.dataset.lineKey, true, key);
    } else if (e.key === ' ') {
      e.preventDefault();
      props.onLineKey?.(key, e.shiftKey);
    } else if (e.key === 'Escape' && props.selected.size > 0) {
      // Handled here: the panel's own Escape (close) waits for the next press.
      e.preventDefault();
      props.onClearSelection?.();
    }
  };
  return (
    <Show when={!props.error} fallback={<div class="dv-empty"><LoadError title="Could not load the diff" error={props.error} fallback="Could not load the diff" onRetry={props.onRetry} /></div>}>
      <Show when={props.file} fallback={props.loading ? <LoadingState text="Loading diff…" /> : <div class="dv-empty">No changes to show for this file.</div>}>
        {(file) => (
          <Show when={!file().binary} fallback={
            <div class="dv-empty dv-state">
              <div class="dv-state-title">Binary file</div>
              <div class="dv-state-sub">{binaryNotice()}</div>
            </div>
          }>
            <Show when={file().truncated}>
              <div class="dv-notice dv-truncated" role="status">Diff truncated: this file is too large to display completely. Line staging is disabled for it.</div>
            </Show>
            <Show when={file().hunks.length > 0} fallback={<div class="dv-empty">No content changes (empty file or mode change only).</div>}>
              <Show
                when={props.forceLarge || lineCount() <= LARGE_DIFF_LINES}
                fallback={
                  <div class="dv-empty dv-state">
                    <div class="dv-state-title">Large diff</div>
                    <div class="dv-state-sub">{formatCount(lineCount())} changed lines, hidden for performance</div>
                    <button class="diff-tool-btn" onClick={props.onForceLarge}>Show anyway</button>
                  </div>
                }
              >
                {/* A new or deleted file has no numbers on one side: drop that empty gutter. */}
                <div class="dv-lines" classList={{ split: props.split, 'with-blame': !!props.blame, wrap: !!props.wrap, 'only-add': file().hunks.every(h => h.oldCount === 0), 'only-del': file().hunks.every(h => h.newCount === 0) }}
                  role={props.canStageHunks ? 'group' : undefined}
                  aria-label={props.canStageHunks ? 'Changed lines: Space selects a line for staging, Shift+arrows extend' : undefined}
                  onKeyDown={onLinesKey}>
                  <For each={file().hunks}>
                    {(hunk, hi) => (
                      <>
                        <div class="dv-hunk-header" classList={{ 'dv-hunk-first': hi() === 0 }}>
                          {/* A new file's only hunk says what it is instead of "@@ -0,0 +1,N @@". */}
                          <span class="dv-hunk-at">{hunk.oldStart === 0 && hunk.oldCount === 0
                            ? `New file · ${plural(hunk.newCount, 'line')}`
                            : `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`}</span>
                          <span class="dv-hunk-ctx">{hunk.section}</span>
                          {/* One scope at a time: while lines are picked, the toolbar's line actions are the ones offered. */}
                          <Show when={props.canStageHunks && props.hunkActions !== false && props.selected.size === 0}>
                            <span class="dv-hunk-actions">
                              <button class="diff-stage-hunk" disabled={props.busy} onClick={() => props.onStageHunk(hi())}>{props.hunkLabel ?? 'Stage hunk'}</button>
                              <Show when={props.onDiscardHunk}>
                                <button class="diff-stage-hunk wt-danger" disabled={props.busy} onClick={() => props.onDiscardHunk?.(hi())}>Discard hunk</button>
                              </Show>
                            </span>
                          </Show>
                        </div>
                        <Show when={props.split} fallback={<InlineHunk hunk={hunk} {...props} tabKey={tabKey()} />}>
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

function InlineHunk(props: DiffBodyProps & { hunk: DiffHunk; tabKey?: string | null }) {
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
            // A pickable line is a checkbox reached with the arrows: one tab stop for the whole list.
            data-line-key={selectable() ? key : undefined}
            role={selectable() ? 'checkbox' : undefined}
            aria-checked={selectable() ? props.selected.has(key!) : undefined}
            aria-label={selectable() ? `${line.kind === 'add' ? 'Added' : 'Removed'} line ${(line.kind === 'add' ? line.newNo : line.oldNo) ?? ''}: ${line.content}` : undefined}
            tabIndex={selectable() ? (key === props.tabKey ? 0 : -1) : undefined}
            onFocus={() => { if (selectable() && key) props.onCursor?.(key); }}
            // Shift extends a line range: without this the browser paints its own text selection over the rows.
            onMouseDown={e => { if (selectable() && e.shiftKey) e.preventDefault(); }}
            onClick={e => { if (selectable()) props.onLineClick(line, e.shiftKey); }}
          >
            <Show when={props.blame}>
              <span class="dv-blame" title={b() ? `${b()!.author} · ${exactDate(b()!.date)}\n${b()!.sha.slice(0, 7)} ${b()!.message}` : ''}>
                <Show when={startsBlameRun(prev(), b())}><span class="dv-blame-name">{blameName(b()!.author)}</span> <span class="dv-blame-date">{formatDate(b()!.date, 'short')}</span></Show>
              </span>
            </Show>
            {/* The gutter carries the line-selection tip: its banner is hidden in a short window (layout.css). */}
            <span class="dv-ln dv-ln-old" data-tip={selectable() ? LINE_PICK_TIP : undefined}>{line.oldNo ?? ''}</span>
            <span class="dv-ln dv-ln-new" data-tip={selectable() ? LINE_PICK_TIP : undefined}>{line.newNo ?? ''}</span>
            <span class="dv-sym" data-tip={selectable() ? LINE_PICK_TIP : undefined}>{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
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
