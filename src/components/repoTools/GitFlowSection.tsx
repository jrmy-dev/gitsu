// Sidebar section listing GitFlow branches by type, with start / finish and a paused finish.
import { For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId } from '../../stores/repoStore';
import { runRepoAction } from '../../gitActions';
import { Icon } from '../../icons';
import { matchesFilter } from '../../utils/shellUtils';
import { EmptyRow, SidebarSection, TreeRow, type MenuItem } from '../Sidebar';
import {
  abortFlow, continueFlow, gitflowStatus, requestGitflowFinish, requestGitflowInit, requestGitflowStart,
} from '../../repoTools/gitflow';
import { FLOW_KINDS, flowLabel, type FlowBranch, type FlowKind } from '../../utils/repoTools';

const PLURAL: Record<FlowKind, string> = { feature: 'Features', release: 'Releases', hotfix: 'Hotfixes', support: 'Support' };

export function GitFlowSection(props: { filter: string }) {
  const status = gitflowStatus;
  const branches = (kind: FlowKind) => (status()?.branches ?? []).filter(b => b.kind === kind && matchesFilter(b.branch, props.filter));
  const count = () => status()?.branches.length ?? 0;
  const filtering = () => props.filter.trim().length > 0;

  const checkout = (b: FlowBranch) => {
    const repoId = activeRepoId();
    if (repoId) void runRepoAction(repoId, () => invoke('cmd_checkout', { repoId, refName: b.branch }), `Checked out ${b.branch}`, 'Checkout failed');
  };

  const menu = (b: FlowBranch): MenuItem[] => [
    { label: `Checkout ${b.branch}`, onClick: () => checkout(b), disabled: status()?.current?.branch === b.branch },
    ...(b.kind === 'support' ? [] : [{ label: `Finish ${b.kind} ${b.name}…`, onClick: () => requestGitflowFinish(b.kind, b.name) }]),
    'sep',
    { label: `Start ${b.kind}…`, onClick: () => requestGitflowStart(b.kind) },
  ];

  return (
    <Show when={status()}>
      {(st) => (
        <SidebarSection
          label="GitFlow"
          sectionKey="gitflow"
          count={st().initialized ? count() : undefined}
          forceOpen={filtering() && count() > 0}
          action={
            <Show when={st().initialized}>
              <button class="sidebar-add-btn" onClick={() => requestGitflowStart()} title="Start a feature, release or hotfix" aria-label="Start a GitFlow branch">+</button>
            </Show>
          }
        >
          <Show
            when={st().initialized}
            fallback={
              <div class="sidebar-footer-action">
                <button class="sidebar-add-btn-text" onClick={requestGitflowInit}>Initialize GitFlow…</button>
              </div>
            }
          >
            <Show when={st().pending}>
              {(p) => (
                <div class="sidebar-lfs-row warn" role="status" title={`Stopped at: ${p().step}`}>
                  <span>Finish of {p().kind} {p().name} paused</span>
                  <button class="sidebar-lfs-btn" onClick={() => { const id = activeRepoId(); if (id) void continueFlow(id); }}>Continue</button>
                  <button class="sidebar-lfs-btn" onClick={() => { const id = activeRepoId(); if (id) void abortFlow(id); }}>Abort</button>
                </div>
              )}
            </Show>
            <For each={FLOW_KINDS}>
              {(kind) => (
                <Show when={branches(kind).length > 0}>
                  <div class="flow-group-label">{PLURAL[kind]}</div>
                  <For each={branches(kind)}>
                    {(b) => (
                      <TreeRow
                        class="sidebar-flow-row"
                        classList={{ current: st().current?.branch === b.branch }}
                        title={`${b.branch} — double-click to check out, right-click to finish`}
                        icon={Icon.branch(13)}
                        name={b.name}
                        mono
                        meta={<span class="sb-meta-mono">{flowLabel(b.kind)}</span>}
                        onActivate={() => checkout(b)}
                        menu={() => menu(b)}
                      />
                    )}
                  </For>
                </Show>
              )}
            </For>
            <Show when={count() === 0}>
              <EmptyRow text={filtering() ? 'No match' : 'No feature, release or hotfix branch'} />
            </Show>
            <div class="sidebar-footer-action flow-actions">
              <button class="sidebar-add-btn-text" onClick={() => requestGitflowStart('feature')}>+ Feature</button>
              <button class="sidebar-add-btn-text" onClick={() => requestGitflowStart('release')}>+ Release</button>
              <button class="sidebar-add-btn-text" onClick={() => requestGitflowStart('hotfix')}>+ Hotfix</button>
              <button class="sidebar-add-btn-text" onClick={requestGitflowInit} title="Branch names and prefixes">Settings…</button>
            </div>
          </Show>
        </SidebarSection>
      )}
    </Show>
  );
}
