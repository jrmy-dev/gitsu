import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { authorInitials } from './graphModel';
import { avatarFill, avatarUrl } from './avatars';

/** The author's blobatar, or initials on a lane color (Settings › Appearance › Avatars). */
export function AuthorAvatar(props: { name: string; email: string; size: number }): JSX.Element {
  const url = () => avatarUrl(props.email, props.name);
  const style = () => `width:${props.size}px;height:${props.size}px;font-size:${Math.max(7, Math.round(props.size * 0.45))}px`;
  return (
    <Show
      when={url()}
      keyed
      fallback={
        <span class="gr-avatar" aria-hidden="true" style={`${style()};background:${avatarFill(props.name || props.email)}`}>
          {authorInitials(props.name || props.email || '?')}
        </span>
      }
    >
      {(u) => <img class="gr-avatar" src={u} alt="" style={style()} />}
    </Show>
  );
}
