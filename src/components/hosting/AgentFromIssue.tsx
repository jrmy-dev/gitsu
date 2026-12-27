// "New agent session" from a Launchpad issue: the Agents panel's new-session form with the
// branch named like the issue's "Create branch…" (`<number>-<slug>`).
import { createResource, createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal } from '../../stores/appStore';
import { NewAgentSessionForm, type AgentFormActions } from '../AgentsPanel';

export interface AgentFromIssueProps { repoId: string; number: number; title: string }

export function AgentFromIssue(props: AgentFromIssueProps) {
  const [branch] = createResource(() => invoke<string>('cmd_issue_branch_name', { number: props.number, title: props.title }).catch(() => `${props.number}`));
  const [form, setForm] = createSignal<AgentFormActions | null>(null);
  return (
    <ModalFrame title="New agent session" subtitle={`From issue #${props.number}: ${props.title}`} width="560px" onClose={closeModal}
      // The submit button lives in the footer, outside the form: Enter in a field starts the session from here.
      onSubmit={() => { if (form()?.canStart()) form()!.submit(); }}
      footer={
        // The dialog's actions sit in its footer, the reason first on one line, as in every other dialog.
        <>
          <Show when={form()?.why()}>{(w) => <span class="modal-why agent-footer-why" id="agent-why" title={w()}>{w()}</span>}</Show>
          <button class="btn-secondary" disabled={!!form()?.busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!form()?.canStart()} aria-describedby={form()?.why() ? 'agent-why' : undefined}
            onClick={() => form()?.submit()}>{form()?.busy() ? 'Starting…' : 'Create worktree and start'}</button>
        </>
      }>
      <Show when={branch()} fallback={<div class="hx-empty"><span class="spinner" aria-hidden="true" /> Preparing…</div>}>
        {(name) => <NewAgentSessionForm repoId={props.repoId} initialBranch={name()} onDone={closeModal} onActions={setForm} />}
      </Show>
    </ModalFrame>
  );
}
