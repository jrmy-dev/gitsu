import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '../Toast';
import { errorMessage } from '../../utils/errorHandler';
import { acceptConflictSuggestion, confidenceLabel } from '../../utils/aiCompose';
import { ensureAiConsent } from '../../actions/aiActions';
import { Icon } from '../../icons';
import '../../styles/ai.css';

export interface ConflictHunk { index: number; ours: string; base: string | null; theirs: string; block: string; before: string; after: string }
interface HunkSuggestion { index: number; resolution: string; explanation: string; confidence: 'high' | 'medium' | 'low' }
interface ConflictSuggestions { hunks: ConflictHunk[]; suggestions: HunkSuggestion[] }

const HINT = 'Suggestions only: accepted blocks go into the editor or the merge tool output, nothing is saved until you save or mark the file resolved.';

/**
 * AI suggestions for the conflict blocks of one file, side by side with both versions.
 * Nothing is written: "Accept" puts a suggestion into the resolver's editor text, or into
 * the merge tool's output through `apply`, which the user still reviews and saves.
 */
export function AIConflictAssist(props: {
  repoId: string;
  path: string;
  /** The resolver's current text for the file (with conflict markers). */
  text: () => string;
  onAccept: (text: string) => void;
  /** Merge tool open: applies one block there instead (true, or why not). */
  apply?: (hunk: ConflictHunk, resolution: string) => true | string;
  /** Names of the two sides, as the rest of the resolver spells them. */
  roles?: { current: string; incoming: string };
}) {
  const roles = () => props.roles ?? { current: 'Current', incoming: 'Incoming' };
  // Closed by default in short windows, where the cards would push the editor out of view.
  const [open, setOpen] = createSignal(typeof window === 'undefined' || !window.matchMedia('(max-height: 760px)').matches);
  const [result, setResult] = createSignal<ConflictSuggestions | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [accepted, setAccepted] = createSignal<number[]>([]);
  let forPath = '';

  async function suggest() {
    if (loading()) return;
    const path = props.path;
    const content = props.text() || null;
    if (!(await ensureAiConsent(props.repoId, { feature: 'conflict', path, content }))) return;
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<ConflictSuggestions>('cmd_ai_conflict_suggest', { repoId: props.repoId, path, content });
      if (props.path !== path) return;
      forPath = path;
      setResult(res);
      setOpen(true);
      setAccepted([]);
    } catch (e) {
      if (props.path === path) setError(errorMessage(e, 'AI suggestion failed'));
    } finally {
      setLoading(false);
    }
  }

  const current = () => (result() && forPath === props.path ? result() : null);
  const suggestionFor = (i: number) => current()?.suggestions.find(s => s.index === i) ?? null;

  function accept(h: ConflictHunk, s: HunkSuggestion) {
    if (props.apply) {
      const done = props.apply(h, s.resolution);
      if (done !== true) { showToast(done, 'info'); return; }
      setAccepted(a => [...a, h.index]);
      return;
    }
    const next = acceptConflictSuggestion(props.text(), h, s.resolution, accepted(), current()?.hunks.length);
    if (next === null) {
      showToast('This conflict was already changed in the editor', 'info', 'Ask for suggestions again to get fresh ones.');
      return;
    }
    props.onAccept(next);
    setAccepted(a => [...a, h.index]);
  }

  return (
    <div class="ai-conflict">
      <div class="ai-conflict-bar">
        <button class="btn-secondary ai-conflict-suggest" disabled={loading()} title={HINT} onClick={() => void suggest()}>
          <Show when={!loading()}>{Icon.spark(12)}</Show>
          {loading() ? 'Asking the model…' : current() ? 'Suggest again with AI' : 'Suggest resolution with AI'}
        </button>
        <Show when={current()}>
          <button class="btn-secondary ai-conflict-toggle" aria-expanded={open()} onClick={() => setOpen(v => !v)}>
            {open() ? 'Hide suggestions' : `Show suggestions (${current()!.hunks.length})`}
          </button>
        </Show>
      </div>
      <Show when={error()}>{(msg) => <div class="ai-error" role="alert">{msg()}</div>}</Show>
      <Show when={open() ? current() : null}>
        {(res) => (
          <For each={res().hunks}>
            {(h) => (
              <div class="ai-conflict-hunk">
                <div class="ai-conflict-head">
                  <span>Conflict {h.index + 1}</span>
                  <Show when={suggestionFor(h.index)} fallback={<span class="ai-badge">no suggestion</span>}>
                    {(s) => (
                      <>
                        <span class={`ai-confidence ai-confidence-${s().confidence}`}>{confidenceLabel(s().confidence)}</span>
                        {/* Secondary: the view keeps one primary (save and mark resolved). */}
                        <button
                          class="btn-secondary ai-accept"
                          disabled={accepted().includes(h.index)}
                          onClick={() => accept(h, s())}
                        >
                          {accepted().includes(h.index) ? 'Accepted' : 'Accept'}
                        </button>
                      </>
                    )}
                  </Show>
                </div>
                <div class="ai-conflict-sides">
                  <div class="ai-side"><div class="ai-side-title conflict-ours">{roles().current}</div><pre>{h.ours}</pre></div>
                  <div class="ai-side"><div class="ai-side-title conflict-theirs">{roles().incoming}</div><pre>{h.theirs}</pre></div>
                  <div class="ai-side ai-side-suggestion">
                    <div class="ai-side-title">Suggestion</div>
                    <pre>{suggestionFor(h.index)?.resolution ?? ''}</pre>
                  </div>
                </div>
                <Show when={suggestionFor(h.index)?.explanation}>
                  <div class="ai-explanation">{suggestionFor(h.index)!.explanation}</div>
                </Show>
              </div>
            )}
          </For>
        )}
      </Show>
    </div>
  );
}
