// Activity log panel (status bar / palette toggle): operations, Git commands and hook runs,
// newest first, filtered by repository, kind, text or failures; copy an entry, clear the log.
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { getActiveRepo } from '../stores/repoStore';
import {
  activity, activityTitle, clearActivity, entryText, filterActivity, formatDuration, setActivityOpen,
  type ActivityEntry, type ActivityKind,
} from '../stores/activityStore';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { Icon } from '../icons';

const KINDS: { kind: ActivityKind; label: string }[] = [
  { kind: 'operation', label: 'Operations' },
  { kind: 'git', label: 'Git commands' },
  { kind: 'hook', label: 'Hooks' },
];

const folderName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

/**
 * Git output as text: the record (\x1e) and NUL separators of machine formats become line breaks, the unit
 * separator (\x1f) a visible " · ", and other control bytes go. Used on screen and for Copy (NULs are useless on a clipboard).
 * Runs of line breaks collapse to one: a NUL-terminated record followed by a newline would read as a blank row.
 */
export function formatActivityOutput(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1e/g, '\n').replace(/\0/g, '\n').replace(/\x1f/g, ' · ').replace(/[\x01-\x08\x0b\x0c\x0e-\x1d\x7f]/g, '').replace(/\n{2,}/g, '\n');
}

/** The command without its leading "git ", which the badge already says. */
const commandText = (e: ActivityEntry) => (e.kind === 'git' ? e.command.replace(/^git /, '') : e.command);

export function ActivityPanel() {
  const [allRepos, setAllRepos] = createSignal(false);
  const [kinds, setKinds] = createSignal<ActivityKind[]>(['operation', 'git', 'hook']);
  const [text, setText] = createSignal('');
  const [failedOnly, setFailedOnly] = createSignal(false);
  const [expanded, setExpanded] = createSignal<number | null>(null);

  const shown = createMemo(() => filterActivity(activity(), {
    repoPath: allRepos() ? null : getActiveRepo()?.path ?? null,
    kinds: kinds(),
    text: text(),
    failedOnly: failedOnly(),
  }));

  const toggleKind = (k: ActivityKind) => setKinds(list => (list.includes(k) ? list.filter(x => x !== k) : [...list, k]));

  async function copy(e: ActivityEntry) {
    try { await navigator.clipboard.writeText(formatActivityOutput(entryText(e))); showToast('Entry copied', 'success'); }
    catch (err) { toastError(err, 'Copy failed'); }
  }

  const emptyText = () => {
    if (!activity().length) return 'No activity yet';
    const q = text().trim();
    return q ? `No activity matches “${q}”` : 'No activity for these filters';
  };

  async function clear() {
    try { await clearActivity(); } catch (err) { toastError(err, 'Could not clear the activity log'); }
  }

  return (
    <section class="activity-panel" classList={{ all: allRepos() }} aria-label="Activity log">
      <header class="activity-head">
        <span class="activity-title">Activity</span>
        <select class="form-input activity-scope" value={allRepos() ? 'all' : 'repo'} onChange={e => setAllRepos(e.currentTarget.value === 'all')} aria-label="Repositories">
          <option value="repo">This repository</option>
          <option value="all">All repositories</option>
        </select>
        <For each={KINDS}>{(k) => (
          <label class="activity-kind"><input type="checkbox" checked={kinds().includes(k.kind)} onChange={() => toggleKind(k.kind)} />{k.label}</label>
        )}</For>
        <label class="activity-kind"><input type="checkbox" checked={failedOnly()} onChange={e => setFailedOnly(e.currentTarget.checked)} />Failed only</label>
        <input class="form-input activity-search" placeholder="Filter…" value={text()} onInput={e => setText(e.currentTarget.value)} aria-label="Filter entries" />
        <div style="flex:1" />
        <button class="btn-secondary activity-clear" onClick={clear} title="Remove every entry">Clear</button>
        <button class="gr-multi-close" aria-label="Close activity log" title="Close" onClick={() => setActivityOpen(false)}>{Icon.cross(12)}</button>
      </header>
      <div class="activity-list">
        <Show when={shown().length} fallback={<div class="activity-empty">{emptyText()}</div>}>
          <For each={shown()}>{(e) => (
            <div class="activity-row" classList={{ failed: !e.success }}>
              {/* An entry without output has nothing to disclose: a plain row, not a toggle that opens on "No output". */}
              <Dynamic
                component={e.output ? 'button' : 'div'}
                class="activity-line"
                classList={{ static: !e.output }}
                onClick={e.output ? () => setExpanded(x => (x === e.id ? null : e.id)) : undefined}
                aria-expanded={e.output ? expanded() === e.id : undefined}
              >
                <span class="activity-time mono">{new Date(e.started).toLocaleTimeString()}</span>
                {/* The repository leads the entry it belongs to, in a fixed column so the names stay aligned. */}
                <Show when={allRepos()}><span class="activity-repo" title={e.repo_path || undefined}>{e.repo_path ? folderName(e.repo_path) : ''}</span></Show>
                {/* Operations are the default kind: only Git commands and hooks get a marker. */}
                <Show when={e.kind !== 'operation'}><span class={`activity-badge ${e.kind}`}>{e.kind}</span></Show>
                <span class="activity-name" classList={{ mono: !!e.command }} title={e.command || activityTitle(e)}>{e.command ? commandText(e) : activityTitle(e)}</span>
                {/* Success is the norm: only a failure earns a status, so it stands out in a long log. */}
                <Show when={!e.success}>
                  <span class="activity-status">{e.exit_code !== null ? `exit ${e.exit_code}` : 'failed'}</span>
                </Show>
                <span class="activity-duration mono">{formatDuration(e.duration_ms)}</span>
              </Dynamic>
              <Show when={expanded() === e.id && e.output}>
                <div class="activity-detail">
                  <pre class="activity-output">{formatActivityOutput(e.output)}</pre>
                  <button type="button" class="output-copy" aria-label="Copy output" data-tip="Copy output" onClick={() => void copy(e)}>{Icon.copy(14)}</button>
                </div>
              </Show>
            </div>
          )}</For>
        </Show>
      </div>
    </section>
  );
}
