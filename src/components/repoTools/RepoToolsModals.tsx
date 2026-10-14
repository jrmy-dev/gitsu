// Dialogs of the worktree, submodule, GitFlow, sparse checkout and automated bisect tools.
import { createEffect, on, Show } from 'solid-js';
import { activeModal } from '../../stores/appStore';
import { activeRepoId } from '../../stores/repoStore';
import { resumeFlowAfterResolver } from '../../repoTools/gitflow';
import { WorktreeRemoveModal } from './WorktreeRemoveModal';
import { AddSubmoduleModal, EditSubmoduleModal, SubmoduleSettingsModal } from './SubmoduleDialogs';
import { GitFlowFinishModal, GitFlowInitModal, GitFlowStartModal } from './GitFlowDialogs';
import { SparseCheckoutModal } from './SparseCheckoutModal';
import { BisectRunModal } from './BisectRunModal';
import type { WorktreeInfo } from '../../types';
import '../../styles/repoTools.css';

export function RepoToolsModals() {
  const name = () => activeModal()?.name;
  const repoFor = (modal: string) => (name() === modal ? activeRepoId() : null);

  // A GitFlow finish paused on conflicts continues once the resolver closes on a completed merge.
  createEffect(on(name, (now, prev) => {
    if (prev === 'conflicts' && now !== 'conflicts') void resumeFlowAfterResolver();
  }));

  return (
    <>
      <Show when={name() === 'worktree-remove' ? (activeModal()?.props as { repoId: string; worktree: WorktreeInfo }) : null} keyed>
        {(p) => <WorktreeRemoveModal repoId={p.repoId} worktree={p.worktree} />}
      </Show>
      <Show when={repoFor('submodule-add')} keyed>{(id) => <AddSubmoduleModal repoId={id} />}</Show>
      <Show when={repoFor('submodule-edit')} keyed>{(id) => <EditSubmoduleModal repoId={id} />}</Show>
      <Show when={repoFor('submodule-settings')} keyed>{(id) => <SubmoduleSettingsModal repoId={id} />}</Show>
      <Show when={repoFor('gitflow-init')} keyed>{(id) => <GitFlowInitModal repoId={id} />}</Show>
      <Show when={repoFor('gitflow-start')} keyed>{(id) => <GitFlowStartModal repoId={id} />}</Show>
      <Show when={repoFor('gitflow-finish')} keyed>{(id) => <GitFlowFinishModal repoId={id} />}</Show>
      <Show when={repoFor('sparse-checkout')} keyed>{(id) => <SparseCheckoutModal repoId={id} />}</Show>
      <Show when={repoFor('bisect-run')} keyed>{(id) => <BisectRunModal repoId={id} />}</Show>
    </>
  );
}
