import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { runRepoAction } from '../../gitActions';
import { updateMovedTagOnRemotes } from '../../utils/refActions';
import { moveTagBlocker } from '../../utils/tagMove';
import type { TagInfo } from '../../types';

export interface MoveTagProps {
  /** Tag to move; chosen in the dialog when absent. */
  name?: string;
  /** Revision to move it to (a commit SHA, a branch, `HEAD`…). */
  target?: string;
}

/** Re-points an existing tag at another commit, then offers to update it on the remotes that have it. */
export function MoveTag(props: { repoId: string } & MoveTagProps) {
  const [tags] = createResource(() => invoke<TagInfo[]>('cmd_list_tags', { repoId: props.repoId }).catch(() => [] as TagInfo[]));
  const [name, setName] = createSignal(props.name ?? '');
  const [target, setTarget] = createSignal(props.target ?? 'HEAD');
  const [busy, setBusy] = createSignal(false);
  const blocker = () => moveTagBlocker(name(), target(), (tags() ?? []).map(t => t.name));

  async function save() {
    if (busy() || blocker()) return;
    setBusy(true);
    try {
      const tag = name().trim();
      const done = await runRepoAction(
        props.repoId,
        () => invoke('cmd_move_tag', { repoId: props.repoId, name: tag, target: target().trim() }),
        `Moved ${tag} to ${target().trim().slice(0, 12)}`,
        'Could not move the tag',
      );
      if (!done) return;
      closeModal();
      void updateMovedTagOnRemotes(props.repoId, tag);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title="Move tag"
      subtitle="Point an existing tag at another commit"
      width={480}
      busy={busy()}
      onSubmit={save}
      footer={
        <>
          <Show when={blocker() && (name().trim() || !props.name)}><span class="modal-why">{blocker()}</span></Show>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || !!blocker()} onClick={save}>Move tag</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="move-tag-name">Tag</label>
        <input
          id="move-tag-name" class="form-input mono" autofocus={!props.name} list="move-tag-options" placeholder="v1.0.0"
          readOnly={!!props.name} value={name()} onInput={e => setName(e.currentTarget.value)}
        />
        <datalist id="move-tag-options">
          <For each={tags() ?? []}>{(t) => <option value={t.name} />}</For>
        </datalist>
        <label class="form-label" for="move-tag-target">Move to</label>
        <input
          id="move-tag-target" class="form-input mono" autofocus={!!props.name} placeholder="Commit SHA, branch or HEAD"
          value={target()} onInput={e => setTarget(e.currentTarget.value)}
        />
        <p class="modal-hint">
          An annotated tag keeps its message (new tagger and date; signed again if it was signed). The old tag stays reachable under
          <span class="mono"> refs/gitsu-backup/tags/</span>. Remotes that have the tag are asked about next.
        </p>
      </div>
    </ModalFrame>
  );
}
