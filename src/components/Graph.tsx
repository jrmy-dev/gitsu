import { createVirtualizer } from '@tanstack/solid-virtual';
import { createSignal, createEffect, createMemo, createUniqueId, For, Index, Match, Show, Switch, on, onCleanup, untrack } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  selectedCommitSha, setSelectedCommitSha, commitFilter, commitScope, setCommitCount,
  repoVersion, notifyRepoChanged, openRepos, trackUnreadableRepo,
} from '../stores/repoStore';
import { openModal, appSettings } from '../stores/appStore';
import type { BranchInfo, CommitType, TagInfo } from '../types';
import { TypeBadge } from './primitives';
import { dragSubject, registerSubjectTarget } from './DropMenu';
import { dragging, dragSource } from '../stores/dragStore';
import { showToast } from './Toast';
import { promptText } from './ConfirmDialog';
import { errorMessage } from '../utils/errorHandler';
import { CommitContextMenu, type CommitMenuTarget } from './CommitContextMenu';
import { runRepoAction } from '../gitActions';
import { LaneAllocator, type GraphLayout } from './graph/laneLayout';
import {
  buildGraphRows, commitDescription, filterByScope, firstChildIndex, firstParentIndex, groupRefs, reachableRows, refSubject,
  termHits, WIP_SHA, changeSummary, worktreeLabel, worktreeSummary, type GraphRow, type RefGroup, type WorktreeWip,
} from './graph/graphModel';
import { GraphCanvas, DENSITY_GEOMETRY, laneVar } from './graph/GraphCanvas';
import { RefPills } from './graph/RefPills';
import { RefContextMenu, checkoutRef, type RefViewActions } from './graph/RefContextMenu';
import {
  setMatchInfo, registerMatchJump, registerGraphNav, registerCommitFocus, registerCommitReveal, setStashShas, authorFilter, setAuthorFilter,
  setSelectedWorktreeWip,
} from './graph/graphStore';
import { createHistorySearch, isEmptyQuery, mergeMatches, parseSearchQuery, stepMerged } from './graph/historySearch';
import { createGraphData, PAGE_SIZE, reloadCount } from './graph/graphData';
import { effectiveSettings } from '../stores/repoSettings';
import {
  ALL_TAGS, effectivePrefs, existingRefNames, filterKey, graphFilterOf, graphPrefsFor, hiddenCount, pruneMissingRefs, refDisplayName,
  refTipSha, showAllRefs, smartInactiveReason, updateGraphPrefs, withHidden, withSolo, type GraphRefPrefs,
} from './graph/graphPrefs';
import { GraphOptionsMenu, HiddenRefsMenu, type GraphOption } from './graph/GraphHeaderMenus';
import { MenuHeader, MenuItem, MenuShell } from './graph/GraphMenu';
import { ColumnMenu, GraphHeader } from './graph/GraphHeader';
import { columnLayout, fitColumns, gridTemplate, visibleColumns, type ColumnId } from './graph/columns';
import { AuthorAvatar } from './graph/AuthorAvatar';
import { commitStatsOf, requestCommitStats } from './graph/commitStats';
import { commitShasIn, SIGNATURE_SETTLE_MS } from './graph/signatureMarks';
import { requestSignatures, signatureGeneration } from '../stores/signatures';
import { SignatureMark } from './SignatureBadge';
import {
  clickSelect, compareTarget, consecutiveRange, EMPTY_SELECTION, extendSelection, multiSelected, newestFirst, oldestFirst, selection, setSelection, setSelectedRange,
  type Selection,
} from './graph/selection';
import { cherryPickMany, MultiCommitMenu, openCompare, revertMany } from './graph/MultiCommitMenu';
import { REWRITE_LABEL, rewriteAvailability, rewriteHistory, type RewriteKind } from './graph/rewrite';
import { exportChanges, SCOPE_LABEL } from '../patches';
import { highlightSegments } from '../utils/fuzzy';
import { conventionalSubject } from '../utils/dialogCopy';
import { OverflowMenu } from './OverflowMenu';
import { LoadError } from './LoadError';
import { Icon } from '../icons';
import { actionForKey, runAction } from '../actions/registry';
import { isContextMenuKey, menuPointFor } from '../utils/a11y';
import { exactDate, formatDate } from '../utils/dateFormat';

const MAX_GRAPH_LANES = 14;   // deeper lanes fold onto the last one; keeps the message column readable
const MIN_GRAPH_COL_W = 56;
const NO_ROWS = new Set<number>();
/** Rows from the end at which lazy loading asks for the next page. */
const LAZY_MARGIN = 150;


interface GraphProps { repoId: string | null }

interface CommitMenuState { target: CommitMenuTarget; isHead: boolean; x: number; y: number }
interface RefMenuState    { sha: string; groups: RefGroup[]; group: RefGroup | null; x: number; y: number; lane?: number }
interface ParentMenuState { sha: string; parents: string[]; x: number; y: number }
interface PointMenu       { x: number; y: number }
interface MultiMenuState  { x: number; y: number }

const EMPTY_LAYOUT: GraphLayout = { rows: [], laneCount: 0, danglingLanes: [] };

/** Subject widths (%) of the placeholder rows shown while history loads. */
const SKELETON_ROWS = [46, 38, 52, 30, 44, 36, 50, 28, 40, 34, 48, 32];

export function Graph(props: GraphProps) {
  const data = createGraphData();
  const headSha = data.headSha;
  const loading = data.loading;
  const loadErr = data.loadErr;
  const loadedId = data.loadedId;
  const [commitMenu, setCommitMenu] = createSignal<CommitMenuState | null>(null);
  const [refMenu,    setRefMenu]    = createSignal<RefMenuState | null>(null);
  const [parentMenu, setParentMenu] = createSignal<ParentMenuState | null>(null);
  const [hiddenMenu, setHiddenMenu] = createSignal<PointMenu | null>(null);
  const [optionsMenu, setOptionsMenu] = createSignal<PointMenu | null>(null);
  const [columnsMenu, setColumnsMenu] = createSignal<PointMenu | null>(null);
  const [multiMenu,  setMultiMenu]  = createSignal<MultiMenuState | null>(null);
  const [wipMenu,    setWipMenu]    = createSignal<PointMenu | null>(null);
  const [hoverSha,   setHoverSha]   = createSignal<string | null>(null);
  let scrollEl!: HTMLDivElement;
  let headerEl: HTMLDivElement | undefined;

  const geo = () => DENSITY_GEOMETRY[appSettings().density] ?? DENSITY_GEOMETRY.regular;

  // ── View preferences (hidden / soloed refs, pinned branch) ─────────────────
  const repoPath = () => openRepos().find(r => r.id === props.repoId)?.path ?? null;
  const prefs = createMemo(() => graphPrefsFor(repoPath()));
  const setPrefs = (fn: (p: GraphRefPrefs) => GraphRefPrefs) => {
    const path = repoPath();
    if (path) updateGraphPrefs(path, fn);
  };
  const viewActions = (): RefViewActions => ({
    pinned: prefs().pinned,
    solo: prefs().solo,
    anyHidden: hiddenCount(prefs()) > 0,
    hide: (names) => setPrefs(p => names.reduce((acc, n) => withHidden(acc, n, true), p)),
    setSolo: (names, on) => setPrefs(p => names.reduce((acc, n) => withSolo(acc, n, on), p)),
    pin: (name) => { setPrefs(p => ({ ...p, pinned: name })); if (name) queueMicrotask(() => void jumpToRef(name)); },
    hideStashes: () => setPrefs(p => ({ ...p, hideStashes: true })),
    showAll: () => setPrefs(showAllRefs),
  });

  // Hidden / soloed / pinned refs that were deleted or renamed are forgotten.
  createEffect(on([() => props.repoId, repoVersion], ([id]) => {
    const p = untrack(prefs);
    if (!id || (!p.hidden.length && !p.solo.length && !p.pinned)) return;
    void Promise.all([
      invoke<BranchInfo[]>('cmd_list_branches', { repoId: id }),
      invoke<TagInfo[]>('cmd_list_tags', { repoId: id }),
    ]).then(([branches, tags]) => {
      if (props.repoId !== id) return;
      const { prefs: next, vanishedSolo } = pruneMissingRefs(untrack(prefs), existingRefNames(branches, tags));
      if (next === untrack(prefs)) return;
      setPrefs(() => next);
      if (vanishedSolo.length) {
        const what = vanishedSolo.map(refDisplayName).join(', ');
        const rest = next.solo.length ? 'It was removed from the soloed refs.' : 'The graph shows all refs again.';
        showToast('Soloed ref no longer exists', 'info', `${what}: ${rest}`);
      }
    }, () => {});
  }));

  // Smart branch visibility: the refs of the current branch, its upstream and its targets,
  // recomputed whenever the repository changes (a checkout moves the current branch).
  const [smartRefs, setSmartRefs] = createSignal<string[] | null>(null);
  const [smartLoaded, setSmartLoaded] = createSignal(false);
  const [smartFailed, setSmartFailed] = createSignal(false);
  let smartSeq = 0;
  createEffect(on(() => props.repoId, () => { setSmartRefs(null); setSmartLoaded(false); setSmartFailed(false); }, { defer: true }));
  createEffect(on([() => props.repoId, repoVersion, () => prefs().smart, () => effectiveSettings(props.repoId).conflict_targets.join(',')], ([id, , smart]) => {
    const seq = ++smartSeq;
    if (!id || !smart) { setSmartRefs(null); setSmartLoaded(false); setSmartFailed(false); return; }
    // The previous refs belong to the previous repository state: the graph waits for the new set.
    setSmartLoaded(false);
    const current = () => seq === smartSeq && props.repoId === id && untrack(prefs).smart;
    invoke<string[]>('cmd_smart_branch_refs', { repoId: id, targets: effectiveSettings(id).conflict_targets }).then(
      list => { if (current()) { setSmartRefs(list); setSmartFailed(false); setSmartLoaded(true); } },
      () => { if (current()) { setSmartRefs(null); setSmartFailed(true); setSmartLoaded(true); } },
    );
  }));
  const filterPrefs = createMemo(() => effectivePrefs(prefs(), smartRefs()));
  const smartNote = createMemo(() => smartInactiveReason(prefs(), smartRefs(), smartLoaded(), smartFailed()));

  // ── Data loading ────────────────────────────────────────────────────────────
  const visibleFilter = createMemo(() => filterKey(filterPrefs()));
  createEffect(on([() => props.repoId, repoVersion, visibleFilter, () => prefs().hideStashes, smartLoaded], ([id], prev) => {
    if (!id) { data.clear(); return; }
    // The first load waits for the smart set so the graph does not flash every branch.
    if (untrack(prefs).smart && !untrack(smartLoaded)) return;
    const switching = untrack(loadedId) !== id || prev?.[0] !== id;
    const p = untrack(filterPrefs);
    const count = switching
      ? appSettings().graph_initial_commits
      : reloadCount(appSettings().graph_initial_commits, untrack(data.loaded), untrack(data.showAll));
    void data.reload({ repoId: id, filter: graphFilterOf(p), count, withStashes: !p.hideStashes }, { switching }).then(() => {
      if (props.repoId === id && switching && scrollEl) scrollEl.scrollTop = 0;
    });
  }));

  // Other worktrees with uncommitted changes: one WIP row each, above their HEAD commit.
  const [worktreeWips, setWorktreeWips] = createSignal<WorktreeWip[]>([]);
  let wipSeq = 0;
  createEffect(on([() => props.repoId, repoVersion, () => appSettings().graph_worktree_wip], ([id], prev) => {
    const seq = ++wipSeq;
    if (prev?.[0] !== id) setWorktreeWips([]);
    if (!id || !appSettings().graph_worktree_wip) { setWorktreeWips([]); return; }
    invoke<WorktreeWip[]>('cmd_worktree_wips', { repoId: id }).then(
      list => { if (seq === wipSeq && props.repoId === id) setWorktreeWips(list ?? []); },
      () => { if (seq === wipSeq) setWorktreeWips([]); },
    );
  }));

  const allRows = createMemo(() => buildGraphRows(data.commits(), data.stashes(), worktreeWips(), !data.hasMore()));
  createEffect(() => setStashShas(new Set(data.stashes().map(s => s.sha))));
  // Drop a selection that no longer exists (amended / reset away / WIP committed).
  // A commit selected outside the loaded rows (sidebar, search) is kept.
  createEffect(on(allRows, (r, prev) => {
    const sel = untrack(selectedCommitSha);
    if (!sel || untrack(loadedId) !== props.repoId || r.some(x => x.sha === sel)) return;
    if (prev?.some(x => x.sha === sel)) setSelectedCommitSha(null);
  }, { defer: true }));

  // ── Derived model ───────────────────────────────────────────────────────────
  const rows = createMemo(() => filterByScope(allRows(), commitScope(), headSha()));
  const pinnedSha = createMemo(() => {
    const pin = prefs().pinned;
    return pin ? refTipSha(rows(), pin) : null;
  });
  // Pages appended to the same rows continue the previous allocation instead of starting over.
  let allocator: LaneAllocator | null = null;
  const layout = createMemo(() => {
    const r = rows();
    if (!r.length) { allocator = null; return EMPTY_LAYOUT; }
    const wanted = pinnedSha() ?? (r[0].kind === 'wip' ? WIP_SHA : headSha());
    // A tip outside the loaded rows (HEAD hidden or further down) reserves nothing yet.
    const mainTip = wanted && r.some(x => x.sha === wanted) ? wanted : null;
    if (!allocator || allocator.mainTip !== mainTip || allocator.tipPending || !allocator.extends(r)) {
      allocator = new LaneAllocator(mainTip);
      allocator.append(r);
    } else if (r.length > allocator.shas.length) {
      allocator.append(r.slice(allocator.shas.length));
    }
    return allocator.layout();
  });
  const indexBySha = createMemo(() => {
    const m = new Map<string, number>();
    rows().forEach((r, i) => m.set(r.sha, i));
    return m;
  });
  // ── Search (loaded rows at once, the whole history in the background) ─────────
  const search = createHistorySearch();
  const parsedQuery = createMemo(() => parseSearchQuery(commitFilter()));
  const searchActive = createMemo(() => !isEmptyQuery(parsedQuery(), authorFilter()));
  createEffect(on(() => props.repoId, () => setAuthorFilter([]), { defer: true }));
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => { clearTimeout(searchTimer); search.cancel(); });
  createEffect(on([() => props.repoId, commitFilter, authorFilter, visibleFilter, repoVersion], ([id, text, authors]) => {
    clearTimeout(searchTimer);
    // Hits of the previous query must not be merged with the new one during the debounce.
    search.reset();
    if (!id || !untrack(searchActive)) { search.run(id ?? '', null, '', []); return; }
    const filter = graphFilterOf(untrack(filterPrefs));
    // Debounced: each keystroke would restart the scan.
    searchTimer = setTimeout(() => { void search.run(id, filter, text, authors); }, 250);
  }));
  const merged = createMemo(() => (searchActive() ? mergeMatches(rows(), indexBySha(), parsedQuery(), authorFilter(), search.hits()) : null));
  const matches = () => merged()?.loaded ?? null;
  const matchSet = createMemo(() => { const m = matches(); return m ? new Set(m) : null; });
  const selectedIndex = () => { const s = selectedCommitSha(); return s ? indexBySha().get(s) ?? -1 : -1; };

  // ── Multi-selection ─────────────────────────────────────────────────────────
  /** Rows a range selection walks over (stash entries are not commits of the history). */
  const selectable = createMemo(() => rows().filter(r => r.kind === 'commit' || r.kind === 'wip').map(r => r.sha));
  createEffect(() => {
    const i = selectedIndex();
    setSelectedWorktreeWip(i >= 0 ? rows()[i]?.worktree ?? null : null);
  });
  onCleanup(() => setSelectedWorktreeWip(null));
  const currentSelection = (): Selection => {
    const s = selection();
    const cur = selectedCommitSha();
    return s.cursor === cur ? s : { anchor: cur, cursor: cur, shas: cur ? [cur] : [] };
  };
  function applySelection(next: Selection, align: 'auto' | 'center' | null = null) {
    setSelection(next);
    setSelectedCommitSha(next.cursor);
    const idx = next.cursor ? indexBySha().get(next.cursor) : undefined;
    if (align && idx !== undefined) virtualizer.scrollToIndex(idx, { align });
  }
  // Any other way of selecting (arrows, sidebar, search, repository switch) ends a multi-selection.
  createEffect(on(selectedCommitSha, (s) => {
    if (selection().cursor === s) return;
    setSelection(s ? { anchor: s, cursor: s, shas: [s] } : EMPTY_SELECTION);
  }));
  const selectedSet = createMemo(() => {
    const out = new Set<number>();
    const m = indexBySha();
    for (const s of multiSelected()) { const i = m.get(s); if (i !== undefined) out.add(i); }
    const cur = selectedIndex();
    if (cur >= 0) out.add(cur);
    return out;
  });
  const multi = createMemo(() => {
    const shas = multiSelected();
    if (!shas.length) return null;
    const order = selectable();
    return { shas, compare: compareTarget(shas, order), oldestFirst: oldestFirst(shas, order), newestFirst: newestFirst(shas, order) };
  });
  createEffect(() => {
    const shas = multiSelected();
    const parents = new Map(rows().map(r => [r.sha, r.parents] as const));
    setSelectedRange(shas.length > 1 ? consecutiveRange(shas, selectable(), sha => parents.get(sha)) : null);
  });
  onCleanup(() => setSelectedRange(null));
  const commitName = (sha: string) => {
    const subject = rows()[indexBySha().get(sha) ?? -1]?.commit.message_short;
    return subject ? `${sha.slice(0, 7)} ${subject}` : sha.slice(0, 7);
  };
  const clearMulti = () => { const c = selectedCommitSha(); setSelection(c ? { anchor: c, cursor: c, shas: [c] } : EMPTY_SELECTION); };

  // ── History rewriting (reword, drop, move, squash, fixup, edit) ─────────────
  const rewriteCan = (kind: RewriteKind, shas: string[]) => rewriteAvailability(kind, shas, rows(), headSha());
  function startRewrite(kind: RewriteKind, shas: string[]) {
    const id = props.repoId;
    if (!id) return;
    const ordered = shas.length > 1 ? oldestFirst(shas, selectable()) : shas;
    const messages = ordered.map(s => rows()[indexBySha().get(s) ?? -1]?.commit.message ?? '');
    void rewriteHistory(id, kind, ordered, messages);
  }
  /** Interactive cherry-pick panel with the selected commits, oldest first. */
  function pickInteractive(shas: string[]) {
    const commits = shas.map(s => rows()[indexBySha().get(s) ?? -1]?.commit).filter(c => !!c)
      .map(c => ({ sha: c.sha, message_short: c.message_short, author: c.author }));
    openModal('cherry-pick-sequence', { commits });
  }

  // ── Ref hover highlight ─────────────────────────────────────────────────────
  // Rows reachable from the hovered pill's commit, exact for the rendered window.
  const highlight = createMemo(() => {
    const s = hoverSha();
    if (!s) return null;
    const i = indexBySha().get(s);
    return i === undefined ? null : reachableRows(rows(), indexBySha(), i, range().end);
  });
  // Loaded rows the current branch already contains: cherry-picking them would apply nothing.
  const headReach = createMemo(() => {
    const sha = headSha();
    const h = sha ? indexBySha().get(sha) : undefined;
    return h === undefined ? null : reachableRows(rows(), indexBySha(), h, rows().length - 1).all;
  });
  const notOnHead = (shas: string[]) => { const reach = headReach(); return reach ? shas.filter(s => !reach.has(indexBySha().get(s) ?? -1)) : shas; };
  const currentBranch = () => openRepos().find(r => r.id === props.repoId)?.branch ?? null;
  const pickBlocked = (shas: string[]) => (shas.length && !notOnHead(shas).length ? `${currentBranch() ?? 'The current branch'} already contains these commits` : undefined);

  // Nothing to arrange or filter: an empty repository (no filter on) or a history that failed to load shows its state
  // alone, without the column header and the filter row (layout.css hides both from this class).
  const noFilter = () => !commitFilter().trim() && !authorFilter().length && commitScope() === 'all';
  const blank = () => (!!loadErr() && !rows().length) || (!loadErr() && !loading() && !!loadedId() && !allRows().length && noFilter());
  // Message and free-text terms of the search, marked in the subject of each matching row.
  const hitTerms = createMemo(() => { const q = parsedQuery(); return [q.free, ...q.message].filter(Boolean); });

  // null while the history is not there yet: "0 commits" would be wrong.
  trackUnreadableRepo(() => props.repoId, data.initialFailed);
  createEffect(() => setCommitCount(!rows().length && (loading() || loadErr()) ? null : rows().reduce((n, r) => n + (r.kind === 'commit' ? 1 : 0), 0)));
  createEffect(() => {
    const m = merged();
    if (!m) { setMatchInfo(null); return; }
    const pos = m.loaded.indexOf(selectedIndex());
    setMatchInfo({
      count: m.loaded.length + m.unloaded.length,
      position: pos + 1,
      partial: !search.complete(),
      searching: search.searching(),
    });
  });

  const laneCount = () => Math.max(1, layout().laneCount);
  const graphW = () => {
    const g = geo();
    // Never narrower than the column header's label, also while no lanes are drawn (loading, error).
    return Math.max(MIN_GRAPH_COL_W, g.pad * 2 + Math.min(laneCount(), MAX_GRAPH_LANES) * g.laneW);
  };

  // ── Columns ─────────────────────────────────────────────────────────────────
  // Ids only: resizing (new widths) must not rebuild every row's cells.
  const [graphPx, setGraphPx] = createSignal(0);
  const shownLayout = createMemo(() => fitColumns(columnLayout(), graphPx(), graphW()));
  const narrow = () => graphPx() > 0 && graphPx() < 640;
  const colIds = createMemo<ColumnId[]>(() => visibleColumns(shownLayout()).map(c => c.id), [], { equals: (a, b) => a.join() === b.join() });
  /** The ref connector line only makes sense when the refs column touches the graph. */
  const refsBeforeGraph = () => { const ids = colIds(); const i = ids.indexOf('graph'); return i > 0 && ids[i - 1] === 'refs'; };
  // The SVG is positioned over the graph column, wherever the column order puts it.
  const [graphX, setGraphX] = createSignal(0);
  const measureGraphX = () => {
    const cell = headerEl?.querySelector<HTMLElement>('[data-col="graph"]');
    if (cell) setGraphX(cell.offsetLeft);
  };
  createEffect(on([colIds, shownLayout, graphW], () => requestAnimationFrame(measureGraphX)));
  createEffect(() => {
    if (!headerEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { setGraphPx(headerEl!.clientWidth); measureGraphX(); });
    ro.observe(headerEl);
    setGraphPx(headerEl.clientWidth);
    onCleanup(() => ro.disconnect());
  });

  // ── Virtualization ──────────────────────────────────────────────────────────
  const virtualizer = createVirtualizer({
    get count() { return rows().length; },
    getScrollElement: () => scrollEl,
    estimateSize: () => geo().rowH,
    overscan: 10,
  });
  createEffect(on(() => geo().rowH, () => virtualizer.measure(), { defer: true }));

  const items = () => virtualizer.getVirtualItems();
  // Listbox semantics: the container owns focus and points at the selected row while it is rendered.
  const optPrefix = createUniqueId();
  const activeOption = () => {
    const i = selectedIndex();
    return i >= 0 && items().some(it => it.index === i) ? `${optPrefix}-${i}` : undefined;
  };
  // The detail panel shrinks the graph when it opens: bring the selected row back out from under it.
  createEffect(() => {
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;
    let lastH = scrollEl.clientHeight;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      const shrank = scrollEl.clientHeight < lastH;
      lastH = scrollEl.clientHeight;
      if (!shrank) return;
      // The observer fires mid-layout, before the virtualizer reacts to the new height: measure after the frame settles.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const idx = untrack(selectedIndex);
        if (!scrollEl || idx < 0) return;
        const h = scrollEl.clientHeight;
        const rowH = untrack(geo).rowH;
        const top = idx * rowH;
        if (top < scrollEl.scrollTop || top + rowH > scrollEl.scrollTop + h) virtualizer.scrollToIndex(idx, { align: 'auto' });
      });
    });
    ro.observe(scrollEl);
    onCleanup(() => { cancelAnimationFrame(frame); ro.disconnect(); });
  });
  const range = createMemo(() => {
    const it = items();
    return it.length ? { start: it[0].index, end: it[it.length - 1].index } : { start: 0, end: -1 };
  });
  const refRows = createMemo(() => {
    const s = new Set<number>();
    const { start, end } = range();
    const r = rows();
    for (let i = start; i <= end && i < r.length; i++) {
      if (groupRefs(r[i].commit.refs ?? []).length) s.add(i);
    }
    return s;
  });

  // Diff stats of the visible commits, for the Changes column.
  createEffect(on([range, rows, colIds], ([{ start, end }, r, ids]) => {
    const id = props.repoId;
    if (!id || !ids.includes('changes')) return;
    const shas: string[] = [];
    for (let i = start; i <= end && i < r.length; i++) if (r[i].kind === 'commit') shas.push(r[i].sha);
    if (shas.length) requestCommitStats(id, shas);
  }));

  // Signature marks of the visible commits: one request once the scrolling settles.
  createEffect(on([range, rows, () => props.repoId, signatureGeneration], ([{ start, end }, r, id]) => {
    if (!id) return;
    const shas = commitShasIn(r, start, end);
    if (!shas.length) return;
    const timer = setTimeout(() => {
      if (props.repoId === id) void requestSignatures(id, shas);
    }, SIGNATURE_SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  }));

  // ── Paging ──────────────────────────────────────────────────────────────────
  createEffect(on(range, ({ end }) => {
    if (!appSettings().graph_lazy_loading || !data.hasMore() || data.loadingMore()) return;
    if (end >= rows().length - 1 - LAZY_MARGIN) void data.loadMore(PAGE_SIZE);
  }));

  /**
   * Row index of `rev` (SHA or ref name), loading the history down to it when it is below the
   * loaded rows; -1 when it is not part of the visible history.
   */
  async function findOrLoad(rev: string): Promise<number> {
    const known = indexBySha().get(rev);
    if (known !== undefined) return known;
    const repoId = props.repoId;
    if (!repoId) return -1;
    try {
      const hit = await invoke<{ sha: string; index: number } | null>('cmd_graph_locate', { repoId, filter: graphFilterOf(filterPrefs()), rev });
      if (!hit || props.repoId !== repoId) return -1;
      await data.ensureLoaded(hit.index);
      return props.repoId === repoId ? indexBySha().get(hit.sha) ?? -1 : -1;
    } catch {
      return -1;
    }
  }

  async function revealSha(rev: string, what: string) {
    const idx = await findOrLoad(rev);
    if (idx >= 0) { selectIndex(idx, 'center'); return; }
    showToast(`${what} is not shown in the graph`, 'info', 'It may be hidden by the current scope or hidden refs.');
  }

  async function jumpToRef(full: string) {
    const tip = refTipSha(rows(), full);
    await revealSha(tip ?? full, refDisplayName(full));
  }

  function jumpHead() {
    const h = headSha();
    if (h) void revealSha(h, 'HEAD'); else showToast('HEAD is not shown in the graph', 'info');
  }

  function goToParent(chooseForMerge: boolean) {
    const cur = selectedIndex();
    const row = rows()[cur];
    if (!row) { selectIndex(0); return; }
    const parents = row.parents;
    if (!parents.length) { showToast('This commit has no parent', 'info'); return; }
    if (parents.length > 1 && chooseForMerge) {
      const el = scrollEl?.querySelector('.gr-row.selected');
      const pt = el ? menuPointFor(el) : { x: 200, y: 200 };
      setParentMenu({ sha: row.sha, parents, x: pt.x, y: pt.y });
      return;
    }
    void revealSha(parents[0], 'The parent commit');
  }

  // ── Selection & keyboard ────────────────────────────────────────────────────
  function selectIndex(i: number, align: 'auto' | 'center' = 'auto') {
    const r = rows();
    if (!r.length) return;
    const idx = Math.max(0, Math.min(r.length - 1, i));
    setSelectedCommitSha(r[idx].sha);
    virtualizer.scrollToIndex(idx, { align });
  }

  const pageSize = () => Math.max(1, Math.floor((scrollEl?.clientHeight ?? 300) / geo().rowH) - 1);

  function openDetails(row: GraphRow | undefined) {
    if (row?.kind === 'commit') openModal('commit-details', row.sha);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.target !== scrollEl && (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
    const cur = selectedIndex();
    const last = rows().length - 1;
    if (isContextMenuKey(e)) {
      const r = rows()[cur];
      const el = scrollEl?.querySelector('.gr-row.selected');
      if (!el) return;
      if (multiSelected().length) { e.preventDefault(); const p = menuPointFor(el); setMultiMenu({ x: p.x, y: p.y }); return; }
      if (r?.kind !== 'commit') return;
      e.preventDefault();
      const p = menuPointFor(el);
      setCommitMenu({ target: { sha: r.sha, message_short: r.commit.message_short, author: r.commit.author, date: r.commit.date }, isHead: r.sha === headSha(), x: p.x, y: p.y });
      return;
    }
    // Alt + ↑ / ↓ moves the selected commit (a rewrite of the branch), over the diff navigation.
    if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const r = rows()[cur];
      if (r?.kind !== 'commit' || multiSelected().length) return;
      e.preventDefault();
      e.stopPropagation();
      const kind: RewriteKind = e.key === 'ArrowUp' ? 'move-up' : 'move-down';
      const can = rewriteCan(kind, [r.sha]);
      if (can !== true) { showToast(can, 'info', REWRITE_LABEL[kind]); return; }
      startRewrite(kind, [r.sha]);
      return;
    }
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      applySelection(extendSelection(currentSelection(), e.key === 'ArrowDown' ? 1 : -1, selectable()), 'auto');
      return;
    }
    if (e.key === 'Escape' && multiSelected().length) { e.preventDefault(); clearMulti(); return; }
    // j / k / first parent / first child: rebindable graph actions.
    const hit = actionForKey(e, 'graph');
    if (hit) {
      e.preventDefault();
      runAction(hit.action);
      return;
    }
    switch (e.key) {
      case 'ArrowDown': selectIndex(cur < 0 ? 0 : cur + 1); break;
      case 'ArrowUp':   selectIndex(cur < 0 ? 0 : cur - 1); break;
      case 'PageDown':  selectIndex((cur < 0 ? 0 : cur) + pageSize()); break;
      case 'PageUp':    selectIndex((cur < 0 ? 0 : cur) - pageSize()); break;
      case 'Home':      selectIndex(0); break;
      case 'End':       selectIndex(last); break;
      case 'Enter':     openDetails(rows()[cur]); break;
      case 'Escape':    if (!selectedCommitSha()) return; setSelectedCommitSha(null); break;
      default: return;
    }
    e.preventDefault();
  }

  registerGraphNav((move) => {
    const cur = selectedIndex();
    if (move === 'next') { selectIndex(cur < 0 ? 0 : cur + 1); return; }
    if (move === 'prev') { selectIndex(cur < 0 ? 0 : cur - 1); return; }
    if (move === 'head') { jumpHead(); return; }
    if (move === 'pinned') {
      const pin = prefs().pinned;
      if (pin) void jumpToRef(pin); else showToast('No branch is pinned', 'info', 'Right-click a branch › Pin to the left of the graph.');
      return;
    }
    if (cur < 0) { selectIndex(0); return; }
    if (move === 'parent') { goToParent(true); return; }
    if (move === 'firstParent') {
      const target = firstParentIndex(rows(), cur);
      if (target >= 0) selectIndex(target); else goToParent(false);
      return;
    }
    const target = firstChildIndex(rows(), cur);
    if (target >= 0) selectIndex(target);
  });
  onCleanup(() => registerGraphNav(null));

  registerCommitFocus((sha) => {
    const idx = indexBySha().get(sha) ?? [...indexBySha().entries()].find(([k]) => k.startsWith(sha))?.[1];
    if (idx === undefined) return false;
    selectIndex(idx, 'center');
    return true;
  });
  onCleanup(() => registerCommitFocus(null));

  registerCommitReveal(async (rev) => {
    const idx = await findOrLoad(rev);
    if (idx < 0) return false;
    selectIndex(idx, 'center');
    return true;
  });
  onCleanup(() => registerCommitReveal(null));

  // Search: Enter / Shift+Enter in the filter box jump between matches, loading the
  // history down to a match found beyond the loaded rows.
  registerMatchJump((dir) => {
    const m = merged();
    if (!m) return;
    const next = stepMerged(m, selectedIndex(), dir);
    if (!next) return;
    if (next.kind === 'row') { selectIndex(next.index, 'center'); return; }
    const sha = next.hit.sha;
    void data.ensureLoaded(next.hit.index).then(() => {
      const idx = indexBySha().get(sha);
      if (idx !== undefined) selectIndex(idx, 'center');
      else showToast('This match is not shown in the graph', 'info', 'It may be hidden by the current scope.');
    });
  });
  onCleanup(() => { registerMatchJump(null); setMatchInfo(null); });

  // Typing a query brings the first match into view without changing selection.
  createEffect(on(matches, (m) => {
    if (!m?.length) return;
    const sel = untrack(selectedIndex);
    if (sel >= 0 && m.includes(sel)) return;
    virtualizer.scrollToIndex(m[0], { align: 'center' });
  }, { defer: true }));

  // ── Quick actions ───────────────────────────────────────────────────────────
  async function quickCherryPick(sha: string) {
    const id = props.repoId;
    if (!id) return;
    await runRepoAction(id, () => invoke('cmd_cherry_pick', { repoId: id, commitSha: sha }), `Cherry-picked ${sha.slice(0, 7)}`, 'Cherry-pick failed');
  }

  function quickCreateBranch(sha: string) {
    openModal('new-branch', { sha });
  }

  const wipSummary = () => {
    const repo = openRepos().find(r => r.id === props.repoId);
    if (!repo) return '';
    return changeSummary({
      staged: repo.staged_count, unstaged: repo.unstaged_count, untracked: repo.untracked_count, conflicted: repo.conflicted_count,
    });
  };

  const pointBelow = (e: MouseEvent): PointMenu => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: r.left, y: r.bottom + 2 };
  };

  const graphOptions = (): GraphOption[][] => {
    // Read now: the menu clears its position before an item runs.
    const at = optionsMenu();
    const p = prefs();
    const pinned = p.pinned;
    const tagsHidden = p.hidden.includes(ALL_TAGS);
    return [
      // Everything loaded: one line says so, instead of two dead rows that both read "All loaded".
      data.hasMore() ? [
        { label: 'Show all commits', hint: `${data.total().toLocaleString('en')} in total`,
          title: data.loadingMore() ? 'Loading…' : undefined,
          disabled: data.loadingMore(), run: () => void data.loadAll() },
        { label: `Load ${PAGE_SIZE.toLocaleString('en')} more commits`,
          title: data.loadingMore() ? 'Loading…' : undefined,
          disabled: data.loadingMore(), run: () => void data.loadMore(PAGE_SIZE) },
      ] : [
        { label: `All ${data.total().toLocaleString('en')} commits loaded`, note: true, run: () => {} },
      ],
      [
        { label: 'Jump to HEAD', run: jumpHead },
        ...(pinned ? [
          { label: `Jump to ${refDisplayName(pinned)}`, hint: 'pinned', run: () => void jumpToRef(pinned) },
          { label: `Unpin ${refDisplayName(pinned)}`, run: () => setPrefs(x => ({ ...x, pinned: null })) },
        ] : []),
      ],
      [
        { label: 'Columns…', run: () => setColumnsMenu(at ?? { x: 200, y: 120 }) },
      ],
      [
        { label: 'Hide all tags', checked: tagsHidden, run: () => setPrefs(x => withHidden(x, ALL_TAGS, !tagsHidden)) },
        { label: 'Hide stashes', checked: p.hideStashes, run: () => setPrefs(x => ({ ...x, hideStashes: !x.hideStashes })) },
        // Nothing hidden is a state, not a dead row.
        ...(hiddenCount(p) > 0 || p.smart ? [{ label: 'Show all refs', run: () => setPrefs(showAllRefs) }] : []),
      ],
      [
        { label: 'Smart view', checked: p.smart, title: 'Show only the current, upstream and target branches',
          run: () => setPrefs(x => ({ ...x, smart: !x.smart })) },
      ],
    ];
  };

  return (
    <div
      class="graph-wrap-outer gr"
      classList={{ 'gr-no-connector': !refsBeforeGraph(), 'gr-compact': columnLayout().compact, 'gr-narrow': narrow(), 'gr-blank': blank() }}
      style={`--graph-w:${graphW()}px;--graph-x:${graphX()}px;--gr-cols:${gridTemplate(shownLayout(), graphW())};--gr-row-h:${geo().rowH}px`}
    >
      <GraphHeader
        ref={el => (headerEl = el)}
        layout={shownLayout}
        refsTools={
          <span class="gr-h-tools">
            <Show when={hiddenCount(prefs()) > 0}>
              <button class="gr-h-btn" title="Hidden refs" aria-label={`${hiddenCount(prefs())} hidden ref${hiddenCount(prefs()) === 1 ? '' : 's'}`} onClick={(e) => setHiddenMenu(pointBelow(e))}>
                {Icon.eyeOff(12)}<span>{hiddenCount(prefs())}</span>
              </button>
            </Show>
            <Show when={prefs().smart}>
              <button class="gr-h-btn gr-smart-chip" classList={{ pending: !!smartNote() }} aria-label="Smart branch visibility is on: show all branches"
                title={smartNote() ?? 'Smart branch visibility: only the current branch, its upstream and its target branches are shown. Click to show all branches.'}
                onClick={() => setPrefs(x => ({ ...x, smart: false }))}>
                {Icon.eyeOff(12)}<span>Smart view</span><span aria-hidden="true">{Icon.cross(10)}</span>
              </button>
            </Show>
            <Show when={prefs().pinned}>
              {(pin) => (
                <button class="gr-h-btn" title={`Jump to the pinned branch ${refDisplayName(pin())}`} aria-label="Jump to the pinned branch" onClick={() => void jumpToRef(pin())}>
                  {Icon.pin(12)}
                </button>
              )}
            </Show>
            <button class="gr-h-btn" title="Graph options" aria-label="Graph options" onClick={(e) => setOptionsMenu(pointBelow(e))}>
              {Icon.more(12)}
            </button>
          </span>
        }
      />

      <div
        class="graph-container gr-scroll"
        ref={el => (scrollEl = el)}
        tabIndex={0}
        role={rows().length ? 'listbox' : undefined}
        aria-label="Commit history"
        aria-multiselectable={rows().length ? 'true' : undefined}
        aria-activedescendant={activeOption()}
        onKeyDown={onKeyDown}
        // Tabbing in must show where the selection is; a pointer focus must not scroll away from the click.
        onFocus={(e) => {
          if (e.target !== scrollEl || !scrollEl.matches(':focus-visible')) return;
          const i = selectedIndex();
          if (i >= 0) virtualizer.scrollToIndex(i, { align: 'auto' });
        }}
        onScroll={() => { if (hoverSha()) setHoverSha(null); }}
      >
        <Show when={loadErr() && !rows().length}>
          <div class="gr-empty">
            {/* One component owns the look of a failed pane. Any load error lands here (timeout, corrupt object…): only an
                access error gets the access hint. */}
            <LoadError
              title="Could not load history"
              error={(loadErr() ?? '').replace(/^could not load history:?\s*/i, '')}
              fallback="Could not load history"
              hint={<>
                Gitsu could not load the history of <strong>{openRepos().find(r => r.id === props.repoId)?.name ?? 'this repository'}</strong>
                <Show when={repoPath()}> (<span class="gr-empty-path">{repoPath()}</span>)</Show>.{' '}
                {/permission|access is denied|EACCES/i.test(loadErr() ?? '') ? 'Check that you have read access to its .git folder, then retry.' : 'The technical details below say why.'}
              </>}
              onRetry={() => notifyRepoChanged()}
            />
          </div>
        </Show>
        <Show when={!loadErr() && !loading() && loadedId() && !allRows().length}>
          <div class="gr-empty">
            <div class="gr-empty-title">No commits yet</div>
            {/* A clean tree has nothing to commit: the composer button would lead to a disabled Commit. */}
            <Show when={openRepos().find(r => r.id === props.repoId)?.is_dirty} fallback={
              <div class="gr-empty-sub">Add files to this folder, then stage and commit them.</div>
            }>
              <div class="gr-empty-sub">Stage some files and create the first commit.</div>
              <button class="btn-primary" onClick={() => document.querySelector<HTMLInputElement>('.composer-subject-input')?.focus()}>Write the first commit</button>
            </Show>
          </div>
        </Show>
        <Show when={loading() && !allRows().length}>
          {/* The placeholder follows the real column grid and fills the pane, so the history lands in place. */}
          <div class="gr-skeleton" role="status">
            <span class="sr-only">Loading commits…</span>
            <For each={Array.from({ length: Math.max(12, Math.ceil((scrollEl?.clientHeight || 520) / geo().rowH)) }, (_, i) => i)}>
              {(i) => (
                <div class="gr-sk-row gr-sk-grid" style={{ height: `${geo().rowH}px` }} aria-hidden="true">
                  <For each={colIds()}>
                    {(id) => (
                      <span class="gr-sk-cell">
                        <Switch>
                          <Match when={id === 'refs'}><Show when={i === 0 || i === 4}><span class="sk" style={{ width: '60%' }} /></Show></Match>
                          <Match when={id === 'graph'}><span class="sk sk-dot" /></Match>
                          <Match when={id === 'message'}><span class="sk" style={{ width: `${SKELETON_ROWS[i % SKELETON_ROWS.length]}%` }} /></Match>
                          <Match when={id === 'author'}><span class="sk" style={{ width: '70%' }} /></Match>
                          <Match when={id === 'date'}><span class="sk" style={{ width: '40%' }} /></Match>
                          <Match when={true}><span class="sk" style={{ width: '50%' }} /></Match>
                        </Switch>
                      </span>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
        </Show>

        <div class="gr-body" style={`height:${virtualizer.getTotalSize()}px`}>
          <Index each={items()}>
            {(item) => {
              const idx = () => item().index;
              const row = () => rows()[idx()] as GraphRow | undefined;
              const lay = () => layout().rows[idx()];
              const sha = () => row()?.sha ?? '';
              const kind = () => row()?.kind ?? 'commit';
              const isCommit = () => kind() === 'commit';
              const isSelected = () => selectedSet().has(idx());
              const isHead = () => !!sha() && sha() === headSha();
              const groups = createMemo(() => groupRefs(row()?.commit.refs ?? []));
              const dimmed = () => { const m = matchSet(); return !!m && !m.has(idx()); };
              const isMatch = () => { const m = matchSet(); return !!m && m.has(idx()); };
              let rowEl!: HTMLDivElement;

              createEffect(() => {
                const s = sha();
                if (!rowEl || !s || !isCommit()) return;
                onCleanup(registerSubjectTarget(rowEl, { kind: 'commit', sha: s, subject: row()?.commit.message_short ?? '', isHead: isHead() }));
              });

              const onMouseDown = dragSubject(() => {
                const r = row();
                return r && r.kind === 'commit' ? { kind: 'commit', sha: r.sha, subject: r.commit.message_short } : null;
              }).onMouseDown;

              const onContextMenu = (e: MouseEvent) => {
                e.preventDefault();
                const r = row();
                if (!r) return;
                if (multiSelected().length > 1 && multiSelected().includes(r.sha)) {
                  setMultiMenu({ x: e.clientX, y: e.clientY });
                  return;
                }
                setSelectedCommitSha(r.sha);
                if (r.kind === 'commit') {
                  setCommitMenu({ target: { sha: r.sha, message_short: r.commit.message_short, author: r.commit.author, date: r.commit.date }, isHead: isHead(), x: e.clientX, y: e.clientY });
                } else if (r.kind === 'wip') {
                  setWipMenu({ x: e.clientX, y: e.clientY });
                } else if (r.kind === 'stash' && groups().length) {
                  setRefMenu({ sha: r.sha, groups: groups(), group: groups()[0], x: e.clientX, y: e.clientY });
                }
              };

              const subject = () => {
                const c = row()?.commit;
                if (!c) return { type: null as CommitType, scope: '', text: '', breaking: false };
                return conventionalSubject(c.message_short);
              };
              const description = () => commitDescription(row()?.commit.message ?? '');

              return (
                <div
                  ref={el => (rowEl = el)}
                  id={`${optPrefix}-${idx()}`}
                  role="option"
                  aria-selected={isSelected()}
                  aria-setsize={rows().length}
                  aria-posinset={idx() + 1}
                  class="gr-row"
                  classList={{
                    selected: isSelected(), wip: kind() === 'wip' || kind() === 'worktree', stash: kind() === 'stash',
                    head: isHead(), dimmed: dimmed(), match: isMatch(),
                    'hl-on': !!highlight()?.all.has(idx()), 'hl-fp': !!highlight()?.firstParent.has(idx()),
                    'hl-off': !!highlight() && !highlight()!.all.has(idx()),
                    'drag-source': dragging() && dragSource()?.kind === 'commit' && (dragSource()!.payload as { sha?: string } | null)?.sha === sha(),
                  }}
                  style={`top:${item().start}px;height:${geo().rowH}px;--lc:${laneVar(lay()?.lane ?? 0)}`}
                  onMouseDown={onMouseDown}
                  onClick={(e) => {
                    const s = sha();
                    if (!s) return;
                    applySelection(clickSelect(currentSelection(), s, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey }, selectable()));
                  }}
                  onDblClick={() => openDetails(row())}
                  onContextMenu={onContextMenu}
                >
                  <Index each={colIds()}>
                    {(col) => (
                      <Switch>
                        <Match when={col() === 'refs'}>
                          <div class="gr-refs">
                            <Show when={groups().length}>
                              <RefPills
                                groups={groups()}
                                lane={lay()?.lane ?? 0}
                                onMenu={(g, x, y) => { setSelectedCommitSha(sha()); setRefMenu({ sha: sha(), groups: groups(), group: g, x, y }); }}
                                onOverflow={(x, y) => setRefMenu({ sha: sha(), groups: groups(), group: null, x, y, lane: lay()?.lane ?? 0 })}
                                pinned={!!sha() && sha() === pinnedSha()}
                                onActivate={(g) => { if (props.repoId && g.kind !== 'stash') void checkoutRef(props.repoId, g); }}
                                onHover={(g) => setHoverSha(g && !dragging() ? sha() : null)}
                                dragRef={(g) => refSubject(g, sha())}
                              />
                            </Show>
                          </div>
                        </Match>
                        <Match when={col() === 'graph'}><div class="gr-graph" /></Match>
                        <Match when={col() === 'message'}>
                          <div class="gr-msg">
                            <Show when={kind() === 'wip'}>
                              <span class="gr-wip-label">WIP</span>
                              <span class="gr-subject gr-subject-muted" title={wipSummary() || undefined}>{wipSummary() || 'Uncommitted changes'}</span>
                            </Show>
                            <Show when={kind() === 'stash'}>
                              <span class="gr-subject gr-subject-stash">{row()?.commit.message_short}</span>
                            </Show>
                            <Show when={kind() === 'worktree' && row()?.worktree}>
                              {(w) => (
                                <>
                                  <span class="gr-wip-label" title={w().path}>WIP · {worktreeLabel(w())}</span>
                                  <span class="gr-subject gr-subject-muted" title={worktreeSummary(w())}>{worktreeSummary(w())}</span>
                                </>
                              )}
                            </Show>
                            <Show when={isCommit()}>
                              {/* TypeBadge only checks for null once at creation; rows are reused while scrolling. */}
                              <Show when={subject().type}>{(t) => <TypeBadge type={t()} />}</Show>
                              <Show when={subject().breaking}><span class="gr-breaking" title="Breaking change">!</span></Show>
                              <Show when={subject().scope}><span class="gr-scope">{subject().scope}</span></Show>
                              {/* The tooltip only adds something when the subject is cut. */}
                              <span class="gr-subject" title={row()?.commit.message} data-tip-truncated>
                                <Show when={isMatch() && hitTerms().length} fallback={subject().text}>
                                  <For each={highlightSegments(subject().text, termHits(subject().text, hitTerms()))}>
                                    {(seg) => (seg.hit ? <mark class="gr-hit">{seg.text}</mark> : seg.text)}
                                  </For>
                                </Show>
                              </span>
                              <Show when={props.repoId}>{(id) => <SignatureMark repoId={id()} sha={sha()} />}</Show>
                              <Show when={columnLayout().description && description()}>
                                <span class="gr-desc">{description()}</span>
                              </Show>
                            </Show>
                          </div>
                        </Match>
                        <Match when={col() === 'author'}>
                          <div class="gr-author" title={isCommit() ? `${row()?.commit.author} <${row()?.commit.author_email}>` : undefined}>
                            <Show when={isCommit() && row()}>
                              {(r) => (
                                <>
                                  <AuthorAvatar name={r().commit.author} email={r().commit.author_email} size={16} />
                                  <Show when={!columnLayout().compact}><span class="gr-author-name">{r().commit.author}</span></Show>
                                </>
                              )}
                            </Show>
                          </div>
                        </Match>
                        <Match when={col() === 'date'}>
                          <div class="gr-time" title={isCommit() ? exactDate(row()?.commit.date ?? 0) : ''}>
                            {isCommit() ? formatDate(row()?.commit.date ?? 0, 'short') : ''}
                          </div>
                        </Match>
                        <Match when={col() === 'sha'}>
                          <div class="gr-sha">{isCommit() ? sha().slice(0, 7) : ''}</div>
                        </Match>
                        <Match when={col() === 'changes'}>
                          <div class="gr-changes">
                            <Show when={isCommit() && commitStatsOf(sha())}>
                              {(st) => (
                                <span title={`${st().additions} lines added, ${st().deletions} removed, ${st().files} file${st().files === 1 ? '' : 's'} changed`}>
                                  <span class="gr-chg-add">+{st().additions}</span>
                                  <span class="gr-chg-del">−{st().deletions}</span>
                                  <span class="gr-chg-files">{st().files} file{st().files === 1 ? '' : 's'}</span>
                                </span>
                              )}
                            </Show>
                          </div>
                        </Match>
                      </Switch>
                    )}
                  </Index>

                  <Show when={isCommit()}>
                    <div class="gr-actions" onMouseDown={e => e.stopPropagation()}>
                      <Show when={!isHead() && !headReach()?.has(idx())}>
                        <button class="gr-action" title="Cherry-pick onto the current branch" onClick={(e) => { e.stopPropagation(); void quickCherryPick(sha()); }}>
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                            <circle cx="5" cy="11.5" r="2.5" /><circle cx="11.5" cy="12" r="2.5" /><path d="M5 9c0-4 3-6.5 6-7M11.5 9.5C11 6 9.5 3.5 11 2" />
                          </svg>
                          <span class="gr-action-label">Cherry-pick</span>
                        </button>
                      </Show>
                      <button class="gr-action" title="Create a branch at this commit" onClick={(e) => { e.stopPropagation(); void quickCreateBranch(sha()); }}>
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                          <circle cx="4" cy="3.5" r="1.5" /><circle cx="4" cy="12.5" r="1.5" /><circle cx="12" cy="3.5" r="1.5" />
                          <path d="M4 5v6M4 9c0-3 8-2 8-4" />
                        </svg>
                        <span class="gr-action-label">Branch</span>
                      </button>
                    </div>
                  </Show>
                </div>
              );
            }}
          </Index>

          <Show when={range().end >= range().start}>
            <GraphCanvas
              rows={rows()}
              layout={layout().rows}
              start={range().start}
              end={range().end}
              geo={geo()}
              width={graphW()}
              selected={selectedSet()}
              matches={matchSet()}
              highlight={highlight()?.all ?? null}
              headSha={headSha()}
              refRows={refsBeforeGraph() ? refRows() : NO_ROWS}
              dangling={layout().danglingLanes.length > 0}
              maxLanes={MAX_GRAPH_LANES}
            />
          </Show>
        </div>
        <Show when={data.hasMore() && rows().length > 0}>
          <div class="gr-more">
            <span>{data.loaded().toLocaleString('en')} of {data.total().toLocaleString('en')} commits loaded</span>
            <Show when={!data.loadingMore()} fallback={<span class="gr-more-busy">Loading…</span>}>
              <button class="btn-secondary gr-more-btn" onClick={() => void data.loadMore(PAGE_SIZE)}>Load {PAGE_SIZE.toLocaleString('en')} more</button>
              <button class="btn-secondary gr-more-btn" onClick={() => void data.loadAll()}>Show all</button>
            </Show>
          </div>
        </Show>
      </div>

      <Show when={hiddenMenu()} keyed>
        {(m) => (
          <HiddenRefsMenu
            prefs={prefs()}
            x={m.x}
            y={m.y}
            onShow={(entry) => setPrefs(p => withHidden(p, entry, false))}
            onStopSolo={() => setPrefs(p => ({ ...p, solo: [] }))}
            onShowStashes={() => setPrefs(p => ({ ...p, hideStashes: false }))}
            onShowAll={() => setPrefs(showAllRefs)}
            onClose={() => setHiddenMenu(null)}
          />
        )}
      </Show>

      <Show when={optionsMenu()} keyed>
        {(m) => <GraphOptionsMenu groups={graphOptions()} x={m.x} y={m.y} onClose={() => setOptionsMenu(null)} />}
      </Show>

      <Show when={multiMenu() && multi()} keyed>
        {(m) => (
          <MultiCommitMenu
            repoId={props.repoId ?? ''}
            count={m.shas.length}
            compare={m.compare}
            oldestFirst={m.oldestFirst}
            newestFirst={m.newestFirst}
            rewrite={(kind) => rewriteCan(kind, m.oldestFirst)}
            commitName={commitName}
            onRewrite={(kind) => startRewrite(kind, m.oldestFirst)}
            onPickInteractive={() => pickInteractive(notOnHead(m.oldestFirst))}
            picks={notOnHead(m.oldestFirst)}
            current={currentBranch()}
            x={multiMenu()!.x}
            y={multiMenu()!.y}
            onClear={clearMulti}
            onClose={() => setMultiMenu(null)}
          />
        )}
      </Show>

      <Show when={multi()}>
        {(m) => (
          <div class="gr-multi-bar" role="group" aria-label="Selected commits">
            <span class="gr-multi-count">{m().oldestFirst.length} commit{m().oldestFirst.length === 1 ? '' : 's'} selected</span>
            {/* Buttons that cannot run are hidden; their shared reason is said once, after the count. */}
            <Show when={!notOnHead(m().oldestFirst).length}>
              <span class="gr-multi-reason" title={pickBlocked(m().oldestFirst)}>· Already on {currentBranch() ?? 'the current branch'}</span>
            </Show>
            <Show when={m().compare}>
              {(c) => <button class="btn-secondary gr-multi-btn" onClick={() => openCompare(c())}>Compare</button>}
            </Show>
            <Show when={notOnHead(m().oldestFirst).length}>
              <button class="btn-secondary gr-multi-btn"
                onClick={() => props.repoId && void cherryPickMany(props.repoId, notOnHead(m().oldestFirst), commitName)}>Cherry-pick</button>
            </Show>
            {/* The less frequent actions fold into one button, so the bar stays one line at 1024px. */}
            <OverflowMenu label="More actions for the selection" items={[
              ...(notOnHead(m().oldestFirst).length ? [{ label: 'Interactive cherry-pick…', title: 'Choose, reorder and drop commits before cherry-picking them', onClick: () => pickInteractive(notOnHead(m().oldestFirst)) }] : []),
              ...(m().newestFirst.length ? [{ label: 'Revert…', onClick: () => { if (props.repoId) void revertMany(props.repoId, m().newestFirst, commitName); } }] : []),
            ]} />
            <button class="gr-multi-close" title="Clear selection (Esc)" aria-label="Clear selection" onClick={clearMulti}>{Icon.cross(12)}</button>
          </div>
        )}
      </Show>

      <Show when={wipMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} onClose={() => setWipMenu(null)}>
            <MenuHeader title="Uncommitted changes" />
            <For each={['staged', 'unstaged', 'all'] as const}>
              {(scope) => (
                <MenuItem label={`Export ${SCOPE_LABEL[scope]} as patch…`}
                  onClick={() => { setWipMenu(null); const id = props.repoId; if (id) void exportChanges(id, { scope }); }} />
              )}
            </For>
          </MenuShell>
        )}
      </Show>

      <Show when={columnsMenu()} keyed>
        {(m) => <ColumnMenu x={m.x} y={m.y} onClose={() => setColumnsMenu(null)} />}
      </Show>

      <Show when={parentMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} onClose={() => setParentMenu(null)}>
            <MenuHeader title="Go to parent" sub={`Merge commit ${m.sha.slice(0, 7)}`} />
            <For each={m.parents}>
              {(p, i) => {
                const row = rows()[indexBySha().get(p) ?? -1];
                return (
                  <MenuItem
                    label={row?.commit.message_short || `Commit ${p.slice(0, 7)}`}
                    hint={`Parent ${i() + 1} · ${p.slice(0, 7)}`}
                    onClick={() => { setParentMenu(null); void revealSha(p, 'The parent commit'); }}
                  />
                );
              }}
            </For>
          </MenuShell>
        )}
      </Show>

      {/* Keyed: menu actions run after onClose(), so they must hold values, not <Show> accessors. */}
      <Show when={commitMenu()} keyed>
        {(m) => (
          <CommitContextMenu
            commit={m.target}
            isHead={m.isHead}
            rewrite={(kind) => rewriteCan(kind, [m.target.sha])}
            onRewrite={(kind) => startRewrite(kind, [m.target.sha])}
            repoId={props.repoId ?? ''}
            x={m.x}
            y={m.y}
            onClose={() => setCommitMenu(null)}
          />
        )}
      </Show>

      <Show when={refMenu()} keyed>
        {(m) => (
          <RefContextMenu
            repoId={props.repoId ?? ''}
            sha={m.sha}
            subject={rows()[indexBySha().get(m.sha) ?? -1]?.commit.message_short}
            groups={m.groups}
            group={m.group}
            lane={m.lane}
            x={m.x}
            y={m.y}
            onPick={(g) => setRefMenu({ ...m, group: g })}
            onClose={() => setRefMenu(null)}
            view={viewActions()}
          />
        )}
      </Show>
    </div>
  );
}
