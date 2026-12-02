// Dialogs for branch, remote and tag actions, routed by `activeModal().name`.
import { Show } from 'solid-js';
import { activeModal } from '../../stores/appStore';
import { activeRepoId } from '../../stores/repoStore';
import { RemoteDialog, type RemoteDialogProps } from './RemoteDialog';
import { ForkDialog, type ForkDialogProps } from './ForkDialog';
import { UpstreamDialog, type UpstreamDialogProps } from './UpstreamDialog';
import { PushDialog, type PushDialogProps } from './PushDialog';
import { DivergedCheckout, type DivergedCheckoutProps } from './DivergedCheckout';
import { TagMessage, type TagMessageProps } from './TagMessage';
import { MoveTag, type MoveTagProps } from './MoveTag';

export function RefDialogs() {
  const props = <T,>() => activeModal()?.props as T;
  const is = (name: string) => activeModal()?.name === name && activeRepoId();
  return (
    <>
      <Show when={is('remote')} keyed>
        {(id) => <RemoteDialog repoId={id} {...props<RemoteDialogProps>()} />}
      </Show>
      <Show when={is('fork')} keyed>
        {(id) => <ForkDialog repoId={id} {...props<ForkDialogProps>()} />}
      </Show>
      <Show when={is('upstream')} keyed>
        {(id) => <UpstreamDialog repoId={id} {...props<UpstreamDialogProps>()} />}
      </Show>
      <Show when={is('push-to')} keyed>
        {(id) => <PushDialog repoId={id} {...props<PushDialogProps>()} />}
      </Show>
      <Show when={is('diverged-checkout')} keyed>
        {(id) => <DivergedCheckout repoId={id} {...props<DivergedCheckoutProps>()} />}
      </Show>
      <Show when={is('tag-message')} keyed>
        {(id) => <TagMessage repoId={id} {...props<TagMessageProps>()} />}
      </Show>
      <Show when={is('move-tag')} keyed>
        {(id) => <MoveTag repoId={id} {...props<MoveTagProps>()} />}
      </Show>
    </>
  );
}
