import { Show } from 'solid-js';
import { activeModal } from '../../stores/appStore';
import { activeRepoId } from '../../stores/repoStore';
import { AIExplainModal } from './AIExplainModal';
import { AIComposeModal } from './AIComposeModal';
import type { ComposeModalProps, ExplainModalProps } from '../../actions/aiActions';

/** Mounts the AI modals ('ai-explain', 'ai-compose'), one instance per opening and repository. */
export function AIHost() {
  const explainProps = () => (activeModal()?.name === 'ai-explain' ? (activeModal()?.props as ExplainModalProps) : null);
  const composeProps = () => (activeModal()?.name === 'ai-compose' ? (activeModal()?.props as ComposeModalProps) : null);
  return (
    <>
      <Show when={activeRepoId() ? explainProps() : null} keyed>
        {(p) => <AIExplainModal repoId={activeRepoId()!} target={p.target} title={p.title} />}
      </Show>
      <Show when={activeRepoId() ? composeProps() : null} keyed>
        {(p) => <AIComposeModal repoId={activeRepoId()!} source={p.source} />}
      </Show>
    </>
  );
}
