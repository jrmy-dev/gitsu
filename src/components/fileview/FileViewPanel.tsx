// File history, blame and file content (with the editor), shown in place of the diff
// panel below the graph. One tab bar, one file.
import { Match, onCleanup, Show, Switch } from 'solid-js';
import type { JSX } from 'solid-js';
import { activeModal } from '../../stores/appStore';
import { closeFileView, showFileViewTab, WORKTREE, type FileViewState, type FileViewTab } from '../../stores/fileViewStore';
import { isEditableTarget } from '../../keys';
import { splitPath } from '../../utils/diffParser';
import { FileHistoryView } from './FileHistoryView';
import { BlameView } from './BlameView';
import { FileContentView } from './FileContentView';

const TABS: { id: FileViewTab; label: string }[] = [
  { id: 'history', label: 'History' },
  { id: 'blame', label: 'Blame' },
  { id: 'file', label: 'File' },
];

export function revLabel(rev: string): string {
  if (rev === WORKTREE) return 'Working tree';
  if (rev === 'HEAD') return 'HEAD';
  return rev.slice(0, 7);
}

export function FileViewPanel(props: { view: FileViewState }): JSX.Element {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || activeModal() || isEditableTarget(e.target)) return;
    if ((e.target as HTMLElement | null)?.closest?.('.terminal-panel')) return;
    void closeFileView();
  };
  document.addEventListener('keydown', onKey);
  onCleanup(() => document.removeEventListener('keydown', onKey));

  const parts = () => splitPath(props.view.path);
  // History has no revision; blame / file show theirs.
  const showsRev = () => props.view.tab !== 'history';

  return (
    <div class="diff-viewer dv fv" data-tab={props.view.tab}>
      <div class="dv-head fv-head">
        <div class="dv-head-main">
          <div class="dv-subject fv-path" title={props.view.path}>
            <span class="wt-dir">{parts().dir}</span>{parts().name}
          </div>
          <div class="fv-tabs" role="tablist" aria-label="File view">
            {TABS.map(t => (
              <button
                role="tab"
                class="fv-tab"
                classList={{ active: props.view.tab === t.id }}
                aria-selected={props.view.tab === t.id}
                onClick={() => void showFileViewTab(t.id)}
              >{t.label}</button>
            ))}
            <Show when={showsRev()}>
              <span class="fv-rev" title={props.view.rev}>{revLabel(props.view.rev)}</span>
              <Show when={props.view.rev !== WORKTREE}>
                <button class="fv-rev-reset" title="Show the working-tree version" onClick={() => void showFileViewTab(props.view.tab, WORKTREE)}>
                  Show working tree
                </button>
              </Show>
            </Show>
          </div>
        </div>
        <button class="dv-close" title="Close (Esc)" aria-label="Close file view" onClick={() => void closeFileView()}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
      </div>
      <Switch>
        <Match when={props.view.tab === 'history'}>
          <FileHistoryView repoId={props.view.repoId} path={props.view.path} />
        </Match>
        <Match when={props.view.tab === 'blame'}>
          <BlameView repoId={props.view.repoId} path={props.view.path} rev={props.view.rev} />
        </Match>
        <Match when={props.view.tab === 'file'}>
          {/* Keyed: another file or revision gets a fresh view, never the previous editor state. */}
          <Show when={[props.view.repoId, props.view.path, props.view.rev].join('\n')} keyed>
            <FileContentView repoId={props.view.repoId} path={props.view.path} rev={props.view.rev} edit={!!props.view.edit} />
          </Show>
        </Match>
      </Switch>
    </div>
  );
}
