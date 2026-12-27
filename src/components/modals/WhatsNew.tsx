import { createResource, For, Show } from 'solid-js';
import { getVersion } from '@tauri-apps/api/app';
import changelog from '../../../CHANGELOG.md?raw';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { Markdown } from '../Markdown';
import { changelogSections, sectionsBetween } from '../../utils/releaseNotes';
import { openExternal } from '../../utils/external';

export interface WhatsNewProps {
  /** Show the releases after this version (after an update); absent: every release. */
  since?: string | null;
}

const RELEASES_URL = 'https://github.com/jrmy-dev/gitsu/releases';

/** Release notes from the CHANGELOG.md bundled at build time. */
export function WhatsNew(props: WhatsNewProps) {
  const [version] = createResource(() => getVersion().catch(() => null));
  const sections = () => {
    const all = changelogSections(changelog);
    const picked = sectionsBetween(all, props.since ?? null, version() ?? null);
    return picked.length ? picked : sectionsBetween(all, null, version() ?? null);
  };

  return (
    <ModalFrame
      title={props.since ? `What's new since ${props.since}` : "What's new"}
      subtitle={version() ? `Gitsu ${version()}` : undefined}
      width={640}
      footer={
        <>
          <button class="btn-secondary" style="margin-right:auto" onClick={() => void openExternal(RELEASES_URL)}>All releases on GitHub</button>
          {/* Enter dismisses the notes instead of opening a browser. */}
          <button class="btn-secondary" autofocus onClick={closeModal}>Close</button>
        </>
      }
    >
      <div class="whats-new">
        <Show when={sections().length} fallback={<p class="settings-hint">No release notes are bundled with this build.</p>}>
          <For each={sections()}>{(s) => {
            // The date describes the version: a muted span after it, not part of the bold heading.
            const cut = s.markdown.indexOf('\n');
            const date = /\((\d{4}-\d{2}-\d{2})\)\s*$/.exec(s.markdown.slice(0, cut))?.[1];
            return (
              <div class="md whats-new-release">
                <h3>{s.version}<Show when={date}><span class="whats-new-date">{date}</span></Show></h3>
                <Markdown source={s.markdown.slice(cut + 1)} />
              </div>
            );
          }}</For>
        </Show>
      </div>
    </ModalFrame>
  );
}
