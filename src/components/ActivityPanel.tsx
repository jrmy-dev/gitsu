// Activity log panel (status bar / palette toggle): operations, Git commands and hook runs,
// newest first, filtered by repository, kind, text or failures; copy an entry, clear the log.
import { createMemo, createSignal, For, Show } from 'solid-js';
import { getActiveRepo } from '../stores/repoStore';
import {
  activity, activityTitle, clearActivity, entryText, filterActivity, formatDuration, setActivityOpen,
  type ActivityEntry, type ActivityKind,
} from '../stores/activityStore';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';

const KINDS: { kind: ActivityKind; label: string }[] = [
  { kind: 'operation', label: 'Operations' },
  { kind: 'git', label: 'Git commands' },
  { kind: 'hook', label: 'Hooks' },
];

const folderName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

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
    try { await navigator.clipboard.writeText(entryText(e)); showToast('Entry copied', 'success'); }
    catch (err) { toastError(err, 'Copy failed'); }
  }

  async function clear() {
    try { await clearActivity(); } catch (err) { toastError(err, 'Could not clear the activity log'); }
  }

  return (
    <section class="activity-panel" aria-label="Activity log">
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
        <button class="btn-secondary" onClick={clear} title="Remove every entry">Clear</button>
        <button class="gr-multi-close" aria-label="Close activity log" title="Close" onClick={() => setActivityOpen(false)}>×</button>
      </header>
      <div class="activity-list">
        <Show when={shown().length} fallback={<div class="activity-empty">No activity{activity().length ? ' matches the filters' : ' yet'}.</div>}>
          <For each={shown()}>{(e) => (
            <div class="activity-row" classList={{ failed: !e.success }}>
              <button class="activity-line" onClick={() => setExpanded(x => (x === e.id ? null : e.id))} aria-expanded={expanded() === e.id}>
                <span class="activity-time mono">{new Date(e.started).toLocaleTimeString()}</span>
                <span class={`activity-badge ${e.kind}`}>{e.kind === 'operation' ? 'op' : e.kind}</span>
                <span class="activity-name" title={e.command || activityTitle(e)}>{e.command || activityTitle(e)}</span>
                <Show when={allRepos() && e.repo_path}><span class="activity-repo">{folderName(e.repo_path)}</span></Show>
                <span class="activity-status">{e.success ? 'ok' : e.exit_code !== null ? `exit ${e.exit_code}` : 'failed'}</span>
                <span class="activity-duration mono">{formatDuration(e.duration_ms)}</span>
              </button>
              <Show when={expanded() === e.id}>
                <div class="activity-detail">
                  <pre class="activity-output">{e.output || '(no output)'}</pre>
                  <button class="btn-secondary" onClick={() => void copy(e)}>Copy</button>
                </div>
              </Show>
            </div>
          )}</For>
        </Show>
      </div>
    </section>
  );
}
