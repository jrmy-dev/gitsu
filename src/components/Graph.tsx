import { createVirtualizer } from '@tanstack/solid-virtual';
import { createSignal, createEffect, createMemo, Index, Show, on, onCleanup, untrack } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  selectedCommitSha, setSelectedCommitSha, commitFilter, commitScope, setCommitCount,
  repoVersion, notifyRepoChanged, openRepos,
} from '../stores/repoStore';
import { openModal, appSettings } from '../stores/appStore';
import type { CommitInfo, CommitType, ReflogEntry, StashInfo } from '../types';
import { TypeBadge } from './primitives';
import { useDraggable, registerDropTarget } from '../dnd';
import { showToast } from './Toast';
import { confirm, promptText } from './ConfirmDialog';
import { errorMessage } from '../utils/errorHandler';
import { CommitContextMenu, type CommitMenuTarget } from './CommitContextMenu';
import { runRepoAction } from '../gitActions';
import { computeLaneLayout, type GraphLayout } from './graph/laneLayout';
import {
  buildGraphRows, filterByScope, findHeadSha, groupRefs, searchMatches, stepMatch,
  WIP_SHA, type GraphRow, type RefGroup,
} from './graph/graphModel';
import { GraphCanvas, DENSITY_GEOMETRY, laneVar } from './graph/GraphCanvas';
import { RefPills } from './graph/RefPills';
import { RefContextMenu, checkoutRef } from './graph/RefContextMenu';
import { setMatchInfo, registerMatchJump, setStashShas } from './graph/graphStore';
import { isContextMenuKey, menuPointFor } from '../utils/a11y';

const MAX_COMMITS = 5000;
const MAX_GRAPH_LANES = 14;   // deeper lanes fold onto the last one; keeps the message column readable
const REFS_W = 184;

interface GraphProps { repoId: string | null }

interface CommitMenuState { target: CommitMenuTarget; isHead: boolean; x: number; y: number }
interface RefMenuState    { sha: string; groups: RefGroup[]; group: RefGroup | null; x: number; y: number }

const EMPTY_LAYOUT: GraphLayout = { rows: [], laneCount: 0, danglingLanes: [] };

export function Graph(props: GraphProps) {
  const [allRows,  setAllRows]  = createSignal<GraphRow[]>([]);
  const [headSha,  setHeadSha]  = createSignal<string | null>(null);
  const [loading,  setLoading]  = createSignal(false);
  const [loadErr,  setLoadErr]  = createSignal<string | null>(null);
  const [loadedId, setLoadedId] = createSignal<string | null>(null);
  const [commitMenu, setCommitMenu] = createSignal<CommitMenuState | null>(null);
  const [refMenu,    setRefMenu]    = createSignal<RefMenuState | null>(null);
  let scrollEl!: HTMLDivElement;

  const geo = () => DENSITY_GEOMETRY[appSettings().density] ?? DENSITY_GEOMETRY.regular;

  // ── Data loading ────────────────────────────────────────────────────────────
  let loadSeq = 0;
  createEffect(on([() => props.repoId, repoVersion], ([id]) => { void load(id); }));

  async function load(id: string | null) {
    const seq = ++loadSeq;
    if (!id) { setAllRows([]); setHeadSha(null); setLoadedId(null); setStashShas(new Set<string>()); return; }
    const switching = untrack(loadedId) !== id;
    if (switching) { setLoading(true); setAllRows([]); }
    try {
      const [commits, stashes] = await Promise.all([
        invoke<CommitInfo[]>('cmd_list_commits', { repoId: id, maxCount: MAX_COMMITS }),
        invoke<StashInfo[]>('cmd_list_stashes', { repoId: id }).catch(() => [] as StashInfo[]),
      ]);
      let head = findHeadSha(commits);
      if (!head && commits.length) {
        // Detached HEAD without local changes: the reflog's newest entry is HEAD.
        const reflog = await invoke<ReflogEntry[]>('cmd_get_reflog', { repoId: id, limit: 1 }).catch(() => [] as ReflogEntry[]);
        head = reflog[0]?.sha ?? null;
      }
      if (seq !== loadSeq || props.repoId !== id) return; // repo switched or newer load started

      const rows = buildGraphRows(commits, stashes);
      setAllRows(rows);
      setStashShas(new Set(stashes.map(s => s.sha)));
      setHeadSha(head);
      setLoadErr(null);
      setLoadedId(id);
      if (switching && scrollEl) scrollEl.scrollTop = 0;

      // Drop a selection that no longer exists (amended / reset away / WIP committed).
      const sel = untrack(selectedCommitSha);
      if (sel && !rows.some(r => r.sha === sel)) setSelectedCommitSha(null);
    } catch (e) {
      if (seq !== loadSeq || props.repoId !== id) return;
      setLoadErr(errorMessage(e, 'Could not load history'));
      if (switching) setAllRows([]);
    } finally {
      if (seq === loadSeq) setLoading(false);
    }
  }

  // ── Derived model ───────────────────────────────────────────────────────────
  const rows = createMemo(() => filterByScope(allRows(), commitScope(), headSha()));
  const layout = createMemo(() => {
    const r = rows();
    if (!r.length) return EMPTY_LAYOUT;
    const mainTip = r[0].kind === 'wip' ? WIP_SHA : headSha();
    return computeLaneLayout(r, { mainTip });
  });
  const indexBySha = createMemo(() => {
    const m = new Map<string, number>();
    rows().forEach((r, i) => m.set(r.sha, i));
    return m;
  });
  const matches = createMemo(() => searchMatches(rows(), commitFilter()));
  const matchSet = createMemo(() => { const m = matches(); return m ? new Set(m) : null; });
  const selectedIndex = () => { const s = selectedCommitSha(); return s ? indexBySha().get(s) ?? -1 : -1; };

  createEffect(() => setCommitCount(rows().reduce((n, r) => n + (r.kind === 'commit' ? 1 : 0), 0)));
  createEffect(() => {
    const m = matches();
    if (!m) { setMatchInfo(null); return; }
    const pos = m.indexOf(selectedIndex());
    setMatchInfo({ count: m.length, position: pos + 1 });
  });

  const laneCount = () => Math.max(1, layout().laneCount);
  const graphW = () => {
    const g = geo();
    return g.pad * 2 + Math.min(laneCount(), MAX_GRAPH_LANES) * g.laneW;
  };

  // ── Virtualization ──────────────────────────────────────────────────────────
  const virtualizer = createVirtualizer({
    get count() { return rows().length; },
    getScrollElement: () => scrollEl,
    estimateSize: () => geo().rowH,
    overscan: 10,
  });
  createEffect(on(() => geo().rowH, () => virtualizer.measure(), { defer: true }));

  const items = () => virtualizer.getVirtualItems();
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
      if (r?.kind !== 'commit' || !el) return;
      e.preventDefault();
      const p = menuPointFor(el);
      setCommitMenu({ target: { sha: r.sha, message_short: r.commit.message_short, author: r.commit.author, date: r.commit.date }, isHead: r.sha === headSha(), x: p.x, y: p.y });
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

  // Search: Enter / Shift+Enter in the filter box jump between matches.
  registerMatchJump((dir) => {
    const m = matches();
    if (!m) return;
    const next = stepMatch(m, selectedIndex(), dir);
    if (next !== null) selectIndex(next, 'center');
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

  async function quickCreateBranch(sha: string) {
    const id = props.repoId;
    if (!id) return;
    const name = await promptText({
      title: 'Create branch', message: `New branch at ${sha.slice(0, 7)}`, label: 'Branch name',
      placeholder: 'feature/my-branch', confirmLabel: 'Create branch',
      validate: v => /\s/.test(v) ? 'Branch names cannot contain spaces' : null,
    });
    if (!name) return;
    await runRepoAction(id, () => invoke('cmd_create_branch', { repoId: id, name, fromSha: sha }), `Branch "${name}" created`, 'Create branch failed');
  }

  async function onDropOnCommit(targetSha: string, action: string, sourceSha: string) {
    const id = props.repoId;
    if (!id) return;
    if (action === 'cherry-pick') {
      await runRepoAction(id, () => invoke('cmd_cherry_pick', { repoId: id, commitSha: sourceSha }), `Cherry-picked ${sourceSha.slice(0, 7)}`, 'Cherry-pick failed');
    } else if (action === 'reset') {
      const ok = await confirm({
        title: 'Mixed reset', message: 'Move the current branch to this commit? Later changes stay in the working tree.',
        detail: targetSha.slice(0, 7), confirmLabel: 'Reset (mixed)',
      });
      if (ok) await runRepoAction(id, () => invoke('cmd_reset', { repoId: id, toSha: targetSha, mode: 'mixed' }), `Reset to ${targetSha.slice(0, 7)}`, 'Reset failed');
    } else {
      showToast('Not supported yet', 'info', `Drag action "${action}"`);
    }
  }

  const wipSummary = () => {
    const repo = openRepos().find(r => r.id === props.repoId);
    if (!repo) return '';
    const parts: string[] = [];
    if (repo.staged_count) parts.push(`${repo.staged_count} staged`);
    if (repo.unstaged_count) parts.push(`${repo.unstaged_count} changed`);
    if (repo.untracked_count) parts.push(`${repo.untracked_count} untracked`);
    if (repo.conflicted_count) parts.push(`${repo.conflicted_count} conflicted`);
    return parts.join(' · ');
  };

  return (
    <div class="graph-wrap-outer gr" style={`--graph-w:${graphW()}px;--refs-w:${REFS_W}px;--gr-row-h:${geo().rowH}px`}>
      <div class="gr-header">
        <div>Branch / Tag</div>
        <div>Graph</div>
        <div>Commit message</div>
        <div>Author</div>
        <div>SHA</div>
        <div class="gr-h-time">Date</div>
      </div>

      <div
        class="graph-container gr-scroll"
        ref={el => (scrollEl = el)}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        <Show when={loadErr() && !rows().length}>
          <div class="gr-empty">
            <div class="gr-empty-title">Could not load history</div>
            <div class="gr-empty-sub">{loadErr()}</div>
            <button class="btn-secondary" onClick={() => notifyRepoChanged()}>Retry</button>
          </div>
        </Show>
        <Show when={!loadErr() && !loading() && loadedId() && !allRows().length}>
          <div class="gr-empty">
            <div class="gr-empty-title">No commits yet</div>
            <div class="gr-empty-sub">Stage some files and create the first commit.</div>
          </div>
        </Show>
        <Show when={loading() && !allRows().length}>
          <div class="gr-empty"><div class="gr-empty-sub">Loading history…</div></div>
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
              const isSelected = () => selectedCommitSha() === sha() && !!sha();
              const isHead = () => !!sha() && sha() === headSha();
              const groups = createMemo(() => groupRefs(row()?.commit.refs ?? []));
              const dimmed = () => { const m = matchSet(); return !!m && !m.has(idx()); };
              const isMatch = () => { const m = matchSet(); return !!m && m.has(idx()); };
              let rowEl!: HTMLDivElement;

              createEffect(() => {
                const s = sha();
                if (!rowEl || !s || !isCommit()) return;
                const clean = registerDropTarget(rowEl, { kind: 'commit', id: s }, ['commit'], (info) => {
                  void onDropOnCommit(s, info.action, info.sourceId);
                });
                onCleanup(clean);
              });

              const onMouseDown = (e: MouseEvent) => {
                const r = row();
                if (!r || r.kind !== 'commit') return;
                useDraggable({ kind: 'commit', id: r.sha, payload: r.commit, ghost: () => null as any }).onMouseDown(e);
              };

              const onContextMenu = (e: MouseEvent) => {
                e.preventDefault();
                const r = row();
                if (!r) return;
                setSelectedCommitSha(r.sha);
                if (r.kind === 'commit') {
                  setCommitMenu({ target: { sha: r.sha, message_short: r.commit.message_short, author: r.commit.author, date: r.commit.date }, isHead: isHead(), x: e.clientX, y: e.clientY });
                } else if (r.kind === 'stash' && groups().length) {
                  setRefMenu({ sha: r.sha, groups: groups(), group: groups()[0], x: e.clientX, y: e.clientY });
                }
              };

              const subject = () => {
                const c = row()?.commit;
                if (!c) return { type: null as CommitType, scope: '', text: '' };
                const m = /^(\w+)(?:\(([^)]*)\))?!?:\s*(.*)$/.exec(c.message_short);
                const type = m ? commitType(m[1]) : null;
                return type && m ? { type, scope: m[2] ?? '', text: m[3] } : { type: null as CommitType, scope: '', text: c.message_short };
              };

              return (
                <div
                  ref={el => (rowEl = el)}
                  class="gr-row"
                  classList={{
                    selected: isSelected(), wip: kind() === 'wip', stash: kind() === 'stash',
                    head: isHead(), dimmed: dimmed(), match: isMatch(),
                  }}
                  style={`top:${item().start}px;height:${geo().rowH}px;--lc:${laneVar(lay()?.lane ?? 0)}`}
                  onMouseDown={onMouseDown}
                  onClick={() => sha() && setSelectedCommitSha(sha())}
                  onDblClick={() => openDetails(row())}
                  onContextMenu={onContextMenu}
                >
                  <div class="gr-refs">
                    <Show when={groups().length}>
                      <RefPills
                        groups={groups()}
                        lane={lay()?.lane ?? 0}
                        onMenu={(g, x, y) => { setSelectedCommitSha(sha()); setRefMenu({ sha: sha(), groups: groups(), group: g, x, y }); }}
                        onOverflow={(x, y) => setRefMenu({ sha: sha(), groups: groups(), group: null, x, y })}
                        onActivate={(g) => { if (props.repoId && g.kind !== 'stash') void checkoutRef(props.repoId, g); }}
                      />
                    </Show>
                  </div>
                  <div class="gr-graph" />
                  <div class="gr-msg">
                    <Show when={kind() === 'wip'}>
                      <span class="gr-wip-label">// WIP</span>
                      <span class="gr-subject gr-subject-muted">{wipSummary() || 'Uncommitted changes'}</span>
                    </Show>
                    <Show when={kind() === 'stash'}>
                      <span class="gr-subject gr-subject-stash">{row()?.commit.message_short}</span>
                    </Show>
                    <Show when={isCommit()}>
                      {/* TypeBadge only checks for null once at creation; rows are reused while scrolling. */}
                      <Show when={subject().type}>{(t) => <TypeBadge type={t()} />}</Show>
                      <Show when={subject().scope}><span class="gr-scope">{subject().scope}</span></Show>
                      <span class="gr-subject" title={row()?.commit.message}>{subject().text}</span>
                    </Show>
                  </div>
                  <div class="gr-author" title={row()?.commit.author_email}>{isCommit() ? row()?.commit.author : ''}</div>
                  <div class="gr-sha">{isCommit() ? sha().slice(0, 7) : ''}</div>
                  <div class="gr-time" title={isCommit() ? formatAbsTime(row()?.commit.date ?? 0) : ''}>
                    {isCommit() ? formatRelTime(row()?.commit.date ?? 0) : ''}
                  </div>

                  <Show when={isCommit()}>
                    <div class="gr-actions" onMouseDown={e => e.stopPropagation()}>
                      <Show when={!isHead()}>
                        <button class="gr-action" title="Cherry-pick onto the current branch" onClick={(e) => { e.stopPropagation(); void quickCherryPick(sha()); }}>
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                            <circle cx="5" cy="11.5" r="2.5" /><circle cx="11.5" cy="12" r="2.5" /><path d="M5 9c0-4 3-6.5 6-7M11.5 9.5C11 6 9.5 3.5 11 2" />
                          </svg>
                          Pick
                        </button>
                      </Show>
                      <button class="gr-action" title="Create a branch at this commit" onClick={(e) => { e.stopPropagation(); void quickCreateBranch(sha()); }}>
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                          <circle cx="4" cy="3.5" r="1.5" /><circle cx="4" cy="12.5" r="1.5" /><circle cx="12" cy="3.5" r="1.5" />
                          <path d="M4 5v6M4 9c0-3 8-2 8-4" />
                        </svg>
                        Branch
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
              selected={selectedIndex()}
              matches={matchSet()}
              headSha={headSha()}
              refRows={refRows()}
              dangling={layout().danglingLanes.length > 0}
              maxLanes={MAX_GRAPH_LANES}
            />
          </Show>
        </div>
      </div>

      {/* Keyed: menu actions run after onClose(), so they must hold values, not <Show> accessors. */}
      <Show when={commitMenu()} keyed>
        {(m) => (
          <CommitContextMenu
            commit={m.target}
            isHead={m.isHead}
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
            groups={m.groups}
            group={m.group}
            x={m.x}
            y={m.y}
            onPick={(g) => setRefMenu({ ...m, group: g })}
            onClose={() => setRefMenu(null)}
          />
        )}
      </Show>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const COMMIT_TYPES = new Set(['feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'style', 'perf', 'ci', 'build', 'revert']);

function commitType(prefix: string): CommitType {
  const p = prefix.toLowerCase();
  return COMMIT_TYPES.has(p) ? (p as CommitType) : null;
}

function formatRelTime(unix: number): string {
  if (!unix) return '';
  const diff = Math.floor(Date.now() / 1000 - unix);
  if (diff < 0) return formatAbsTime(unix).split(' ')[0];
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))}mo ago`;
  return `${Math.floor(diff / (86400 * 365))}y ago`;
}

function formatAbsTime(unix: number): string {
  if (!unix) return '';
  const d = new Date(unix * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

