import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, GitsuMark, Avatar } from '../icons';
import type { BranchInfo, TagInfo, StashInfo, RepoInfo } from '../types';
import { workspaces, activeWorkspace, switchWorkspace } from '../stores/workspaceStore';
import { StashPanel } from './StashPanel';
import { CommitFilter } from './CommitFilter';
import { SemanticSearch } from './SemanticSearch';

const BRANCH_VARS = ['--br-0','--br-1','--br-2','--br-3','--br-4','--br-5'];

function colorFor(col: number): string {
  return `var(${BRANCH_VARS[col % 6]})`;
}

interface SectionProps {
  label: string;
  count?: number;
  collapsed: boolean;
  onToggle: () => void;
  children: JSX.Element;
}

function Section(props: SectionProps): JSX.Element {
  return (
    <div class={`sb-section${props.collapsed ? ' collapsed' : ''}`}>
      <div class="head" onClick={props.onToggle}>
        <span class="chev">{Icon.chev(10, 'down')}</span>
        <span>{props.label}</span>
        <Show when={props.count != null}>
          <span class="count">{props.count}</span>
        </Show>
      </div>
      <div class="body">{props.children}</div>
    </div>
  );
}

interface SidebarProps {
  repoId: string | null;
  repoInfo: RepoInfo | null;
  onOpenRepo: () => void;
  onOpenSettings?: () => void;
  onOpenWorkspace?: () => void;
  onManageWorkspaces?: () => void;
}

export function Sidebar(props: SidebarProps): JSX.Element {
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [localBranches, setLocalBranches] = createSignal<BranchInfo[]>([]);
  const [remoteBranches, setRemoteBranches] = createSignal<BranchInfo[]>([]);
  const [tags, setTags] = createSignal<TagInfo[]>([]);
  const [stashes, setStashes] = createSignal<StashInfo[]>([]);
  const [refreshKey, setRefreshKey] = createSignal(0);

  const toggle = (k: string) => setCollapsed(c => ({ ...c, [k]: !c[k] }));

  createEffect(() => {
    const id = props.repoId;
    if (!id) return;
    invoke<BranchInfo[]>('cmd_list_branches', { repoId: id })
      .then(branches => {
        setLocalBranches(branches.filter(b => b.is_local));
        setRemoteBranches(branches.filter(b => !b.is_local));
      })
      .catch(() => {});
    invoke<TagInfo[]>('cmd_list_tags', { repoId: id })
      .then(setTags)
      .catch(() => {});
    invoke<StashInfo[]>('cmd_list_stashes', { repoId: id })
      .then(setStashes)
      .catch(() => {});
  });

  return (
    <aside class="sidebar">
      <div class="brand">
        <GitsuMark size={22}/>
        <div class="name">gitsu<span class="dot">.</span></div>
        <div class="ver">0.5.0</div>
      </div>

      <Show when={workspaces().length > 0}>
        <div style={{ padding: '4px 8px', "border-bottom": '1px solid var(--line)', display: 'flex', "align-items": 'center', gap: '4px' }}>
          <select
            style={{ flex: 1, background: 'transparent', border: 'none', "font-size": '11px', color: 'var(--fg-1)', cursor: 'pointer', "min-width": 0, outline: 'none' }}
            value={activeWorkspace()?.id ?? ''}
            onChange={e => switchWorkspace(e.currentTarget.value)}
          >
            <For each={workspaces()}>{(ws) => (
              <option value={ws.id}>{ws.name}</option>
            )}</For>
          </select>
          <button
            class="icon-btn-sm"
            title="Workspace view"
            onClick={props.onOpenWorkspace}
            style={{ "flex-shrink": 0 }}
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/>
            </svg>
          </button>
          <button
            class="icon-btn-sm"
            title="Manage workspaces"
            onClick={props.onManageWorkspaces}
            style={{ "flex-shrink": 0 }}
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M11 2l3 3L5 14H2v-3L11 2z"/></svg>
          </button>
        </div>
      </Show>

      <div class="sb-search">
        {Icon.search(11)}
        <input placeholder="Find anything…"/>
        <span class="kbd">⌘K</span>
      </div>

      <div class="sb-scroll">
        {/* Semantic search */}
        <Show when={!!props.repoId}>
          <div style={{ padding: '8px', 'border-bottom': '1px solid var(--line)' }}>
            <SemanticSearch repoId={props.repoId ?? ''} />
          </div>
        </Show>

        <Section
          label="Local"
          count={localBranches().length}
          collapsed={!!collapsed().local}
          onToggle={() => toggle('local')}
        >
          <For each={localBranches()}>{(b) => {
            const colIdx = Math.abs(b.name.split('').reduce((h, c) => (h << 5) - h + c.charCodeAt(0), 0)) % 6;
            return (
              <div class={`sb-item${b.is_head ? ' head-branch' : ''}`}>
                <span class="ico" style={{ color: colorFor(colIdx) }}>
                  <svg width="8" height="8" viewBox="0 0 8 8">
                    <circle cx="4" cy="4" r="3.2" fill="currentColor"/>
                  </svg>
                </span>
                <span class="name">{b.name}</span>
                {b.is_head && <span class="head-tag">HEAD</span>}
              </div>
            );
          }}</For>
        </Section>

        <Section
          label="Remotes"
          count={remoteBranches().length}
          collapsed={!!collapsed().remote}
          onToggle={() => toggle('remote')}
        >
          <For each={remoteBranches()}>{(b) => (
            <div class="sb-item">
              <span class="ico">{Icon.remote(10)}</span>
              <span class="name">{b.name}</span>
            </div>
          )}</For>
        </Section>

        <Section
          label="Tags"
          count={tags().length}
          collapsed={!!collapsed().tags}
          onToggle={() => toggle('tags')}
        >
          <For each={tags()}>{(t) => (
            <div class="sb-item">
              <span class="ico">{Icon.tag(10)}</span>
              <span class="name">{t.name}</span>
            </div>
          )}</For>
        </Section>

        {/* Stash Panel - replaces simple list */}
        <div style={{ 'border-top': '1px solid var(--line)' }}>
          <StashPanel repoId={props.repoId} refreshKey={refreshKey()} />
        </div>
      </div>

      <div class="sb-actions">
        <button class="btn" onClick={props.onOpenRepo}>
          {Icon.folder(13)}
          <span>Open Repo</span>
        </button>
        <button class="btn icon" title="Settings" onClick={props.onOpenSettings}>
          {Icon.settings(14)}
        </button>
      </div>
    </aside>
  );
}
