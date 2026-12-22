// Dialogs of the hosting integrations (pull request view, issues, launchpad).
import { Show } from 'solid-js';
import { activeModal } from '../../stores/appStore';
import { PullRequestView } from './PullRequestView';
import type { PrViewProps } from '../../hosting/pullRequests';
import { IssuesView } from './IssuesView';
import type { IssuesViewProps } from '../../hosting/issues';
import { Launchpad } from './Launchpad';
import { PipelinesView } from './PipelinesView';
import type { PipelinesViewProps } from '../../hosting/pipelines';
import { AgentFromIssue, type AgentFromIssueProps } from './AgentFromIssue';
import '../../hosting/workspaceHostingColumns';

export function HostingModals() {
  const props = <T,>(name: string): T | null => (activeModal()?.name === name ? (activeModal()?.props as T) : null);
  return (
    <>
      <Show when={props<PrViewProps>('pr-view')} keyed>{(p) => <PullRequestView {...p} />}</Show>
      <Show when={props<IssuesViewProps>('issues')} keyed>{(p) => <IssuesView {...p} />}</Show>
      <Show when={props<PipelinesViewProps>('pipelines')} keyed>{(p) => <PipelinesView {...p} />}</Show>
      <Show when={activeModal()?.name === 'launchpad'}><Launchpad tab={(activeModal()?.props as { tab?: 'wip' } | undefined)?.tab} /></Show>
      <Show when={props<AgentFromIssueProps>('agent-from-issue')} keyed>{(p) => <AgentFromIssue {...p} />}</Show>
    </>
  );
}
