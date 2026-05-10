import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, GitsuMark, Avatar } from '../icons';
import type { BranchInfo, TagInfo, StashInfo, RepoInfo } from '../types';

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
  repoPath: string | null;
  repoInfo: RepoInfo | null;
  onOpenRepo: () => void;
  onOpenSettings?: () => void;
}

export function Sidebar(props: SidebarProps): JSX.Element {
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [localBranches, setLocalBranches] = createSignal<BranchInfo[]>([]);
  const [remoteBranches, setRemoteBranches] = createSignal<BranchInfo[]>([]);
  const [tags, setTags] = createSignal<TagInfo[]>([]);
  const [stashes, setStashes] = createSignal<StashInfo[]>([]);

  const toggle = (k: string) => setCollapsed(c => ({ ...c, [k]: !c[k] }));

  createEffect(() => {
    const path = props.repoPath;
    if (!path) return;
    invoke<BranchInfo[]>('cmd_list_branches', { repoPath: path })
      .then(branches => {
        setLocalBranches(branches.filter(b => b.is_local));
        setRemoteBranches(branches.filter(b => !b.is_local));
      })
      .catch(() => {});
    invoke<TagInfo[]>('cmd_list_tags', { repoPath: path })
      .then(setTags)
      .catch(() => {});
    invoke<StashInfo[]>('cmd_list_stashes', { repoPath: path })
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

      <div class="sb-search">
        {Icon.search(11)}
        <input placeholder="Find anything…"/>
        <span class="kbd">⌘K</span>
      </div>

      <div class="sb-scroll">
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

        <Section
          label="Stashes"
          count={stashes().length}
          collapsed={!!collapsed().stash}
          onToggle={() => toggle('stash')}
        >
          <For each={stashes()}>{(s) => (
            <div class="sb-item">
              <span class="ico">{Icon.stash(10)}</span>
              <span class="name">{s.message}</span>
            </div>
          )}</For>
        </Section>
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
