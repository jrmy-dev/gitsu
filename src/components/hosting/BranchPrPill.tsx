// "#12" pill next to a branch name: its pull request (open, draft or merged) and CI state.
// Click opens the pull request view.
import { Show } from 'solid-js';
import { branchPr, pillRemote } from '../../stores/branchPrStore';
import { openPullRequest } from '../../hosting/pullRequests';
import { prRef, statusLabel } from '../../utils/hosting';
import { StatusDot } from './shared';

export function BranchPrPill(props: { branch: string | null | undefined }) {
  const pr = () => (props.branch ? branchPr(props.branch) : null);
  const open = (e: MouseEvent) => {
    e.stopPropagation();
    const p = pr();
    const src = pillRemote();
    if (p && src) openPullRequest({ repoId: src.repoId, remote: src.remote, number: p.number });
  };
  return (
    <Show when={pr()}>
      {(p) => (
        <span
          class={`hx-pr-pill hx-pr-pill-${p().state.toLowerCase()}`}
          role="button"
          tabIndex={-1}
          title={`${p().state} ${prRef(pillRemote()?.remote.provider ?? 'github', p().number)}: ${p().title}${p().checks ? ` — ${statusLabel(p().checks)}` : ''}`}
          onClick={open}
          onDblClick={e => e.stopPropagation()}
        >
          <Show when={p().checks}><StatusDot state={p().checks} /></Show>
          {prRef(pillRemote()?.remote.provider ?? 'github', p().number)}
        </span>
      )}
    </Show>
  );
}
