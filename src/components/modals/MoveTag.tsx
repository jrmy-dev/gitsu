import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { runRepoAction } from '../../gitActions';
import { updateMovedTagOnRemotes } from '../../utils/refActions';
import { moveTagBlocker } from '../../utils/tagMove';
import { revisionLabel } from '../../utils/refNames';
import type { CommitDetailsInfo, TagInfo } from '../../types';
import { commitSubject } from '../../utils/dialogCopy';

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
  // A preset commit SHA reads as its short form; its subject is the hint under the field.
  const presetSha = props.target && /^[0-9a-f]{40}$/i.test(props.target) ? props.target : null;
  const [target, setTarget] = createSignal(presetSha?.slice(0, 7) ?? props.target ?? 'HEAD');
  const [presetSubject] = createResource(() => presetSha ?? undefined, async (sha) => {
    try { return commitSubject((await invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId: props.repoId, sha })).message); }
    catch { return null; }
  });
  const showSubject = () => !!presetSha && !!presetSubject() && target().trim() === presetSha.slice(0, 7);
  const [busy, setBusy] = createSignal(false);
  const blocker = () => moveTagBlocker(name(), target(), (tags() ?? []).map(t => t.name));
  const shownWhy = () => !!blocker() && !!(name().trim() || !props.name);

  async function save() {
    if (busy() || blocker()) return;
    setBusy(true);
    try {
      const tag = name().trim();
      const done = await runRepoAction(
        props.repoId,
        () => invoke('cmd_move_tag', { repoId: props.repoId, name: tag, target: target().trim() }),
        `Moved ${tag} to ${revisionLabel(target())}`,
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
      // A preset tag is named in the title, not in a read-only field that looked editable.
      title={props.name ? `Move tag “${props.name}”` : 'Move tag'}
      width={480}
      busy={busy()}
      onSubmit={save}
      footer={
        <>
          <Show when={shownWhy()}><span class="modal-why" id="movetag-why">{blocker()}</span></Show>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          {/* A disabled button leaves the Tab order: the reason is tied to it and to the fields that clear it. */}
          <button class="btn-primary" disabled={busy() || !!blocker()} aria-describedby={shownWhy() ? 'movetag-why' : undefined} onClick={save}>Move tag</button>
        </>
      }
    >
      <div class="modal-form">
        <Show when={!props.name}>
          <label class="form-label" for="move-tag-name">Tag</label>
          <input
            id="move-tag-name" class="form-input mono" autofocus list="move-tag-options" placeholder="Choose a tag"
            value={name()} onInput={e => setName(e.currentTarget.value)}
            aria-describedby={shownWhy() ? 'movetag-why' : undefined}
          />
          <datalist id="move-tag-options">
            <For each={tags() ?? []}>{(t) => <option value={t.name} />}</For>
          </datalist>
        </Show>
        <label class="form-label" for="move-tag-target">Move to</label>
        <input
          id="move-tag-target" class="form-input mono" autofocus={!!props.name} placeholder="Commit SHA, branch or HEAD"
          value={target()} onInput={e => setTarget(e.currentTarget.value)}
          aria-describedby={[shownWhy() && 'movetag-why', showSubject() && 'movetag-target-hint'].filter(Boolean).join(' ') || undefined}
        />
        <Show when={showSubject()}>
          <p class="modal-hint" id="movetag-target-hint">{presetSubject()}</p>
        </Show>
        <p class="modal-hint">
          An annotated tag keeps its message, with a new tagger and date. It is signed again if it was signed.
        </p>
        <p class="modal-hint">
          The old tag stays under <span class="mono">refs/gitsu-backup/tags/</span>. Remotes that have it are asked about next.
        </p>
      </div>
    </ModalFrame>
  );
}
