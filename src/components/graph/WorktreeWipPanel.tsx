// Details of another worktree's WIP row: where it is, what changed, and a way to open it.
import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { openRepo, setSelectedCommitSha } from '../../stores/repoStore';
import { toastError } from '../../utils/errorHandler';
import { worktreeLabel, worktreeSummary, type WorktreeWip } from './graphModel';

export function WorktreeWipPanel(props: { wip: WorktreeWip }): JSX.Element {
  const open = async () => {
    try { await openRepo(props.wip.path); } catch (e) { toastError(e, 'Could not open the worktree'); }
  };
  return (
    <div class="diff-viewer dv wt-wip-panel">
      <div class="dv-head">
        <div class="dv-head-main">
          <div class="dv-subject">Uncommitted changes in {worktreeLabel(props.wip)}</div>
          <div class="wt-wip-path" title={props.wip.path}>{props.wip.path}</div>
        </div>
      </div>
      <div class="wt-wip-body">
        <p class="wt-wip-summary">{worktreeSummary(props.wip)}</p>
        <p class="settings-hint">
          This worktree has its own working tree and index: open it to see, stage and commit these changes.
        </p>
        <div class="wt-wip-actions">
          <button class="btn-primary" onClick={() => void open()}>Open worktree</button>
          <Show when={props.wip.head_sha}>
            <button class="btn-secondary" onClick={() => setSelectedCommitSha(props.wip.head_sha)}>Show its HEAD commit</button>
          </Show>
        </div>
      </div>
    </div>
  );
}
