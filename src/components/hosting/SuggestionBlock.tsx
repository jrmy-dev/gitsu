// A reviewer's ```suggestion block: the proposed replacement of the commented lines and the
// button writing it into the working tree file (only with the pull request checked out and the
// lines unchanged since the comment).
import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { notifyRepoChanged, openRepos, repoVersion } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { localBranchForPr, type PrDetail, type PrThread } from '../../utils/hosting';
import {
  applySuggestionText, contentBlocker, linesIn, suggestionBlocker, suggestionRange, type Suggestion,
} from '../../utils/suggestions';

interface FileContent {
  text: string | null;
  binary: boolean;
  too_large: boolean;
  lossy: boolean;
  encoding: string;
  bom: boolean;
  stamp: { mtime_ms: number; size: number } | null;
}

interface Check { blocker: string | null; current: string[]; file: FileContent | null }

export function SuggestionBlock(props: {
  repoId: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
  detail: PrDetail;
  thread: PrThread;
  suggestion: Suggestion;
}) {
  const [applied, setApplied] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const range = () => suggestionRange(props.provider, props.thread, props.suggestion);
  const prBranch = () => localBranchForPr(props.detail.pr.head_branch, props.detail.is_fork, props.detail.head_owner, props.detail.pr.number);
  const staticBlocker = () => suggestionBlocker({
    provider: props.provider,
    outdated: !!props.thread.outdated || (props.provider === 'gitlab' && !!props.thread.commit && !!props.detail.pr.head_sha && props.thread.commit !== props.detail.pr.head_sha),
    path: props.thread.path,
    range: range(),
    prBranch: prBranch(),
    currentBranch: openRepos().find(r => r.id === props.repoId)?.branch ?? null,
  });

  const [check] = createResource(
    () => (staticBlocker() || applied() ? null : { path: props.thread.path!, range: range()!, rev: props.detail.pr.head_sha, v: repoVersion() }),
    async (a): Promise<Check> => {
      try {
        const work = await invoke<FileContent>('cmd_read_file', { repoId: props.repoId, rev: 'WORKTREE', path: a.path, encoding: null });
        if (work.text === null || work.binary || work.too_large || work.lossy) {
          return { blocker: 'This file cannot be edited as text', current: [], file: null };
        }
        const mine = linesIn(work.text, a.range);
        let theirs: string[] | null = null;
        if (a.rev) {
          try {
            const at = await invoke<FileContent>('cmd_read_file', { repoId: props.repoId, rev: a.rev, path: a.path, encoding: null });
            theirs = at.text === null ? null : linesIn(at.text, a.range);
          } catch { /* commit not fetched yet */ }
        }
        return { blocker: contentBlocker(mine, theirs), current: mine ?? [], file: work };
      } catch (e) {
        return { blocker: errorMessage(e, 'Could not read the file'), current: [], file: null };
      }
    },
  );

  const blocker = () => staticBlocker() ?? (check.loading ? 'Checking the file…' : check()?.blocker ?? null);

  async function apply() {
    const c = check();
    const r = range();
    const path = props.thread.path;
    if (!c?.file || c.file.text === null || !r || !path || blocker() || busy()) return;
    const next = applySuggestionText(c.file.text, r, props.suggestion.lines);
    if (next === null) { setError('The file is shorter than the commented lines'); return; }
    setBusy(true);
    setError(null);
    try {
      await invoke('cmd_write_worktree_file', {
        repoId: props.repoId, path, content: next, encoding: c.file.encoding, bom: c.file.bom, expected: c.file.stamp,
      });
      setApplied(true);
      notifyRepoChanged();
      showToast('Suggestion applied', 'success', `${path}:${r.start}${r.end > r.start ? `-${r.end}` : ''}. Review and commit it from the working tree.`);
    } catch (e) {
      toastError(e, 'Could not apply the suggestion');
      setError(errorMessage(e, 'Could not apply the suggestion'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="hx-suggestion">
      <div class="hx-suggestion-head">
        <span>Suggested change</span>
        <Show when={range()}>{(r) => <span class="hx-dim">{r().end > r().start ? `lines ${r().start}–${r().end}` : `line ${r().start}`}</span>}</Show>
      </div>
      <pre class="hx-suggestion-diff">
        <For each={check()?.current ?? []}>{(l) => <div class="hx-sg-rem">{`- ${l}`}</div>}</For>
        <For each={props.suggestion.lines}>{(l) => <div class="hx-sg-add">{`+ ${l}`}</div>}</For>
        <Show when={props.suggestion.lines.length === 0}><div class="hx-sg-add">(removes the lines)</div></Show>
      </pre>
      <div class="hx-suggestion-actions">
        <button class="btn-secondary" disabled={!!blocker() || busy() || applied()} onClick={() => void apply()}>
          {applied() ? 'Applied' : busy() ? 'Applying…' : 'Apply suggestion'}
        </button>
        <Show when={!applied() && blocker()}>{(b) => <span class="hx-hint" role="status">{b()}</span>}</Show>
        <Show when={error()}>{(e) => <span class="hx-hint hx-warn" role="alert">{e()}</span>}</Show>
      </div>
    </div>
  );
}
