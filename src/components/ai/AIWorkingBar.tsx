import { Show } from 'solid-js';
import { composeCommits, explainWorking } from '../../actions/aiActions';
import '../../styles/ai.css';

/** AI actions on the working changes, shown above the staging lists. */
export function AIWorkingBar(props: { staged: number; changes: number; disabled?: boolean }) {
  const any = () => props.staged + props.changes > 0;
  return (
    <Show when={any()}>
      <div class="ai-working-bar">
        <span class="ai-working-label">AI</span>
        <button class="staging-action-btn" disabled={props.disabled} title="Explain the uncommitted changes" onClick={() => explainWorking('all')}>Explain</button>
        <button
          class="staging-action-btn"
          disabled={props.disabled}
          title="Split the working changes into atomic commits with messages, reviewed before anything is committed"
          onClick={() => composeCommits(props.changes > 0 ? 'all' : 'staged')}
        >
          Compose commits
        </button>
        <Show when={props.staged > 0 && props.changes > 0}>
          <button class="staging-action-btn" disabled={props.disabled} title="Compose only the staged changes" onClick={() => composeCommits('staged')}>
            Compose staged
          </button>
        </Show>
      </div>
    </Show>
  );
}
