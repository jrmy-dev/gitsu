import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, sidebarSections, toggleSidebarSection } from '../stores/repoStore';
import { openModal, setPrPanelOpen } from '../stores/appStore';
import type { BranchInfo, TagInfo, StashInfo, WorktreeInfo } from '../types';
import type { SidebarSections } from '../stores/repoStore';
import { useDraggable, registerDropTarget } from '../dnd';

interface SidebarSectionProps {
  label: string;
  sectionKey: keyof SidebarSections;
  count?: number;
  action?: JSX.Element;
  children: JSX.Element;
}

function SidebarSection(props: SidebarSectionProps) {
  const open = () => sidebarSections()[props.sectionKey];

  return (
    <div class="sidebar-section">
      <div
        class="sidebar-section-header"
        onClick={() => toggleSidebarSection(props.sectionKey)}
      >
        <svg
          class="sidebar-chevron"
          classList={{ collapsed: !open() }}
          width="12" height="12" viewBox="0 0 12 12" fill="none"
        >
          <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="sidebar-section-label">{props.label}</span>
        <Show when={props.count !== undefined}>
          <span class="sidebar-section-count">{props.count}</span>
        </Show>
        <Show when={props.action}>
          <div class="sidebar-section-action" onClick={e => e.stopPropagation()}>
            {props.action}
          </div>
        </Show>
      </div>
      <div class="sidebar-section-body" classList={{ open: open() }}>
        <div class="sidebar-section-inner">
          {props.children}
        </div>
      </div>
    </div>
  );
}

export function Sidebar() {
  const repoId = () => getActiveRepo()?.id;
  const [branches,  setBranches]  = createSignal<BranchInfo[]>([]);
  const [tags,      setTags]      = createSignal<TagInfo[]>([]);
  const [stashes,   setStashes]   = createSignal<StashInfo[]>([]);
  const [worktrees, setWorktrees] = createSignal<WorktreeInfo[]>([]);

  createEffect(async () => {
    const id = repoId();
    if (!id) { setBranches([]); setTags([]); setStashes([]); setWorktrees([]); return; }
    try {
      const [b, t, s, w] = await Promise.all([
        invoke<BranchInfo[]>  ('cmd_list_branches',  { repoId: id }),
        invoke<TagInfo[]>     ('cmd_list_tags',       { repoId: id }),
        invoke<StashInfo[]>   ('cmd_list_stashes',    { repoId: id }),
        invoke<WorktreeInfo[]>('cmd_list_worktrees',  { repoId: id }),
      ]);
      if (repoId() !== id) return;
      setBranches(b); setTags(t); setStashes(s); setWorktrees(w);
    } catch {}
  });

  const localBranches  = () => branches().filter(b => b.is_local);
  const remoteBranches = () => branches().filter(b => !b.is_local);

  return (
    <div class="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-logo">
          <div style="width:24px;height:24px;border-radius:7px;background:var(--accent);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 2c3 0 4.5 2 4.5 4.5v3c0 .5-.3.8-.8.8H4.3c-.5 0-.8-.3-.8-.8v-3C3.5 4 5 2 8 2Z"/>
              <path d="M5 10.5v3M6.5 11v3M8 11.5v3M9.5 11v3M11 10.5v3"/>
              <circle cx="6.5" cy="6" r="0.7" fill="white" stroke="none"/>
              <circle cx="9.5" cy="6" r="0.7" fill="white" stroke="none"/>
            </svg>
          </div>
        </div>
        <span class="sidebar-brand">gitsu</span>
        <span class="sidebar-version" style="font-family:'Geist Mono',monospace;font-size:10.5px;color:var(--fg-3);background:var(--bg-2);padding:2px 6px;border-radius:999px;margin-left:auto">0.5.0</span>
      </div>

      <div class="sidebar-scroll">
        <SidebarSection
          label="LOCAL"
          sectionKey="local"
          count={localBranches().length}
          action={
            <button class="sidebar-add-btn" onClick={() => openModal('new-branch')} title="New branch">+</button>
          }
        >
          <For each={localBranches()}>
            {(branch) => {
              const dnd = useDraggable({ kind: 'branch', id: branch.name, payload: branch, ghost: () => null as any });
              let rowEl!: HTMLDivElement;
              createEffect(() => {
                if (!rowEl) return;
                const clean = registerDropTarget(rowEl, { kind: 'branch', id: branch.name }, ['commit', 'branch'], () => {});
                onCleanup(clean);
              });
              return (
                <div
                  ref={el => rowEl = el}
                  class="sidebar-branch-row"
                  classList={{ head: branch.is_head }}
                  style="cursor:grab"
                  onMouseDown={dnd.onMouseDown}
                  onClick={() => invoke('cmd_checkout', { repoId: repoId(), refName: branch.name })}
                >
                  <span class="branch-lane-dot" style={`background:${branch.is_head ? 'var(--accent)' : 'var(--fg-4)'}`} />
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/>
                    <path d="M4 5v6M4 9c0-3 8-2 8-4"/>
                  </svg>
                  <span class="branch-row-name">{branch.name}</span>
                  <Show when={branch.is_head}>
                    <span class="head-pill">HEAD</span>
                  </Show>
                </div>
              );
            }}
          </For>
        </SidebarSection>

        <SidebarSection label="REMOTES" sectionKey="remotes" count={remoteBranches().length}>
          <For each={remoteBranches()}>
            {(branch) => (
              <div class="sidebar-remote-row">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="var(--fg-3)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="8" cy="8" r="6"/><path d="M2.5 8h11M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>
                </svg>
                <span class="branch-row-name">{branch.name}</span>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection label="PULL REQUESTS" sectionKey="prs">
          <div class="sidebar-pr-empty">
            <button class="sidebar-view-all" onClick={() => setPrPanelOpen(true)}>View all →</button>
          </div>
        </SidebarSection>

        <SidebarSection label="TAGS" sectionKey="tags" count={tags().length}>
          <For each={tags()}>
            {(tag) => (
              <div class="sidebar-tag-row">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="#a16207" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5l-5.5 5.5L2 8.5Z M6 6a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z"/>
                </svg>
                <span class="branch-row-name" style="color:var(--fg-3)">{tag.name}</span>
                <span class="tag-sha">{tag.sha?.slice(0, 7)}</span>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection label="STASHES" sectionKey="stash" count={stashes().length}>
          <For each={stashes()}>
            {(stash) => (
              <div class="sidebar-stash-row" onClick={() => openModal('stash-actions', stash)}>
                <span class="stash-index">stash@{stash.index ?? 0}</span>
                <span class="stash-msg">{stash.message}</span>
              </div>
            )}
          </For>
        </SidebarSection>

        <SidebarSection
          label="WORKTREES"
          sectionKey="worktrees"
          count={worktrees().filter(w => !w.is_main).length}
          action={<button class="sidebar-add-btn" onClick={() => openModal('add-worktree')} title="Add worktree">+</button>}
        >
          <For each={worktrees().filter(w => !w.is_main)}>
            {(wt) => (
              <div class="sidebar-stash-row">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="2" y="5" width="12" height="8" rx="1"/><path d="M5 5V4a3 3 0 0 1 6 0v1"/>
                </svg>
                <span class="stash-msg">{wt.branch.replace('refs/heads/', '')}</span>
                <span class="tag-sha">{wt.head_sha.slice(0, 7)}</span>
              </div>
            )}
          </For>
          <Show when={worktrees().filter(w => !w.is_main).length === 0}>
            <div class="sidebar-footer-action">
              <button class="sidebar-add-btn-text" onClick={() => openModal('add-worktree')}>+ Add worktree…</button>
            </div>
          </Show>
        </SidebarSection>

        <SidebarSection label="SUBMODULES" sectionKey="submodules">
          {/* populated by G4 */}
          <div />
        </SidebarSection>
      </div>

      <div class="sidebar-footer">
        <button class="sidebar-open-repo" onClick={() => openModal('repo-picker')}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z"/>
          </svg>
          Open Repo
        </button>
        <button class="sidebar-settings-btn" onClick={() => openModal('settings')}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="8" cy="8" r="2"/>
            <path d="M8 1.5v2M8 12.5v2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M1.5 8h2M12.5 8h2M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
