// "Start agent session" from a Launchpad issue: the Agents panel's new-session form with the
// branch named like the issue's "Create branch…" (`<number>-<slug>`).
import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal } from '../../stores/appStore';
import { NewAgentSessionForm } from '../AgentsPanel';

export interface AgentFromIssueProps { repoId: string; number: number; title: string }

export function AgentFromIssue(props: AgentFromIssueProps) {
  const [branch] = createResource(() => invoke<string>('cmd_issue_branch_name', { number: props.number, title: props.title }).catch(() => `${props.number}`));
  return (
    <ModalFrame title="Start agent session" subtitle={`Issue #${props.number}: ${props.title}`} width="560px" onClose={closeModal}>
      <Show when={branch()} fallback={<div class="hx-empty"><span class="spinner" /> Preparing…</div>}>
        {(name) => <NewAgentSessionForm repoId={props.repoId} initialBranch={name()} onDone={closeModal} onCancel={closeModal} />}
      </Show>
    </ModalFrame>
  );
}
