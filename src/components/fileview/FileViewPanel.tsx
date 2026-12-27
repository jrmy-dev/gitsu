// File history, blame and file content (with the editor), shown in place of the diff
// panel below the graph. One tab bar, one file.
import { createEffect, createSignal, Match, on, onCleanup, Show, Switch } from 'solid-js';
import type { JSX } from 'solid-js';
import { activeModal } from '../../stores/appStore';
import { closeFileView, showFileViewTab, WORKTREE, type FileViewState, type FileViewTab } from '../../stores/fileViewStore';
import { isEditableTarget } from '../../keys';
import { splitPath } from '../../utils/diffParser';
import { isImagePath } from '../../utils/textFile';
import { FileHistoryView } from './FileHistoryView';
import { BlameView } from './BlameView';
import { FileContentView } from './FileContentView';

const TABS: { id: FileViewTab; label: string }[] = [
  { id: 'history', label: 'History' },
  { id: 'blame', label: 'Blame' },
  { id: 'file', label: 'File' },
];

const FULL_SHA = /^[0-9a-f]{40}$/i;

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
  // The backend refuses to blame binary files: an image is known to be one from its path, other files once the File tab has read them.
  const [binary, setBinary] = createSignal(false);
  createEffect(on(() => props.view.path, () => setBinary(false), { defer: true }));
  // The commit last shown for this file: back on the working tree, its segment switches to it again. None yet: no control.
  const [lastRev, setLastRev] = createSignal<string | null>(null);
  createEffect(on(() => [props.view.path, props.view.rev] as const, ([path, rev], prev) => {
    if (rev !== WORKTREE) setLastRev(rev);
    else if (prev && prev[0] !== path) setLastRev(null);
  }));
  const tabDisabled = (id: FileViewTab) => {
    if (id !== 'blame') return null;
    if (isImagePath(props.view.path)) return 'Images have no line history';
    return binary() ? 'Binary file' : null;
  };

  return (
    <div class="diff-viewer dv fv" data-tab={props.view.tab}>
      <div class="dv-head fv-head">
        <div class="dv-head-main">
          <div class="dv-subject fv-path" title={props.view.path}>
            <span class="wt-dir">{parts().dir}</span>{parts().name}
          </div>
          {/* Content-sized tab track, then the revision group, then ×: one row, nothing stretched. */}
          <div class="fv-tabs-row">
            <div class="fv-tabs" role="tablist" aria-label="File view">
              {TABS.map(t => (
                <button
                  role="tab"
                  class="fv-tab"
                  classList={{ active: props.view.tab === t.id }}
                  aria-selected={props.view.tab === t.id}
                  disabled={!!tabDisabled(t.id) && props.view.tab !== t.id}
                  title={tabDisabled(t.id) ?? undefined}
                  onClick={() => void showFileViewTab(t.id)}
                >{t.label}</button>
              ))}
            </div>
            {/* The same segmented control as Inline | Split: the pressed segment is the revision shown, the other one switches to it. */}
            <Show when={showsRev() && (props.view.rev !== WORKTREE ? props.view.rev : lastRev())}>
              {(commitRev) => (
                <div class="diff-seg fv-rev-group" role="group" aria-label="Revision">
                  <button class="diff-seg-btn" classList={{ active: props.view.rev !== WORKTREE }} aria-pressed={props.view.rev !== WORKTREE}
                    data-tip={FULL_SHA.test(commitRev()) ? commitRev() : undefined}
                    onClick={() => { if (props.view.rev === WORKTREE) void showFileViewTab(props.view.tab, commitRev()); }}>{revLabel(commitRev())}</button>
                  <button class="diff-seg-btn fv-rev-reset" classList={{ active: props.view.rev === WORKTREE }} aria-pressed={props.view.rev === WORKTREE}
                    onClick={() => { if (props.view.rev !== WORKTREE) void showFileViewTab(props.view.tab, WORKTREE); }}>Working tree</button>
                </div>
              )}
            </Show>
            <button class="dv-close" title="Close (Esc)" aria-label="Close file view" onClick={() => void closeFileView()}>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
            </button>
          </div>
        </div>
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
            <FileContentView repoId={props.view.repoId} path={props.view.path} rev={props.view.rev} edit={!!props.view.edit} onBinary={setBinary} />
          </Show>
        </Match>
      </Switch>
    </div>
  );
}
