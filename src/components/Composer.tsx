import { createSignal, createResource, createEffect, createMemo, on, onCleanup, Show, For } from 'solid-js';
import { Portal } from 'solid-js/web';
import { invoke } from '@tauri-apps/api/core';
import { commitDraft, setCommitDraft, openRepos, unreadableRepoId } from '../stores/repoStore';
import { openModal, activeModal, appSettings } from '../stores/appStore';
import { effectiveSettings } from '../stores/repoSettings';
import { activeOperationLabel, rebaseStoppedForEdit } from '../stores/operationState';
import { noRemoteReason } from '../stores/remotesStore';
import { hasCommits } from '../stores/headStore';
import type { CommitDraft, CommitTemplate } from '../stores/repoStore';
import { exclusive, runPush } from '../gitActions';
import type { AISettingsInfo, CommitDetailsInfo, CommitTemplateInfo, ReflogEntry } from '../types';
import { appendCoAuthors, buildCommitMessage, parseCommitMessage, stripTemplateComments, subjectLimit, SUBJECT_LIMIT, templateToDraft } from '../utils/commitMessage';
import { errorMessage, toastError } from '../utils/errorHandler';
import { showToast } from './Toast';
import { ensureAiConsent } from '../actions/aiActions';
import { CoAuthorPicker } from './CoAuthorPicker';
import { aiButtonLabel, aiDisabledReason, aiErrorSummary, amendBlockedReason, commitButtonLabel, commitDisabledReason, composerFocusRequested, concludingDraft, concludingName, isConcluding, preparedMessageDraft, setComposerFocusRequested, usesPreparedMessage } from '../utils/composerState';
import { MenuItem, MenuShell } from './graph/GraphMenu';
import { filterGitmojis } from '../utils/gitmoji';
import { Icon } from '../icons';
import { formatShortcut } from '../keys';

const CONVENTIONAL_TYPES = ['feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'style', 'perf', 'ci', 'build', 'revert'];

const PROVIDER_LABELS: Record<string, string> = {
  openrouter: 'OpenRouter',
  anthropic:  'Anthropic',
  openai:     'OpenAI',
  ollama:     'Ollama',
  gemini:     'Google Gemini',
  azure:      'Azure OpenAI',
};

// Unsent drafts per repository, so switching tabs neither loses nor leaks a message.
const draftsByRepo = new Map<string, CommitDraft>();
// Last `commit.template` read per repository, and the draft text it was prefilled as.
const templatesByRepo = new Map<string, CommitTemplateInfo>();
const prefilledByRepo = new Map<string, string>();
// Git's prepared message (MERGE_MSG) as it was prefilled per repository: cleared once the operation ends untouched.
const preparedByRepo = new Map<string, string>();

/** Previous HEAD message loaded for an amend, and the draft text it produced. */
interface AmendSource { repoId: string; message: string; built: string }

interface ComposerProps {
  repoId:       string | null;
  stagedCount:  number;
  /** Unstaged + untracked files, used to offer "Stage all and commit". */
  changesCount: number;
  conflictedCount?: number;
  /** Working tree status read state: while loading or failed, empty counts are not a clean tree. */
  status?: 'loading' | 'error' | 'ready';
}

export function Composer(props: ComposerProps) {
  const [showBody,   setShowBody]   = createSignal(true);
  const [streaming,  setStreaming]  = createSignal(false);
  // The last AI failure, shown under the AI row (where the user is looking) with a retry.
  const [aiError,    setAiError]    = createSignal<string | null>(null);
  const [showEmojis, setShowEmojis] = createSignal(false);
  const [emojiQuery, setEmojiQuery] = createSignal('');
  const [emojiPos, setEmojiPos] = createSignal<{ left: number; top?: number; bottom?: number; maxHeight: number }>({ left: 0, maxHeight: 280 });
  // True while the subject is the untouched AI suggestion; any edit by hand clears it.
  const [fromAi, setFromAi] = createSignal(false);
  const [busy,       setBusy]       = createSignal(false);
  const [amend,      setAmend]      = createSignal(false);
  const [skipHooks,  setSkipHooks]  = createSignal(effectiveSettings(props.repoId).skip_hooks_by_default);
  // The short-window "Commit options" menu (layout.css shows its button only when the option row is folded away).
  const [optionsMenu, setOptionsMenu] = createSignal<{ x: number; y: number } | null>(null);
  let amendSource: AmendSource | null = null;
  let emojiWrap: HTMLDivElement | undefined;
  let composerEl: HTMLDivElement | undefined;
  let emojiBtn: HTMLButtonElement | undefined;
  let emojiPopover: HTMLDivElement | undefined;

  // Fixed placement: the composer scrolls and clips, and at the minimum height the popover must open upward.
  function toggleEmojis() {
    if (showEmojis()) { setShowEmojis(false); return; }
    const r = emojiBtn!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 220 && above > below;
    const maxHeight = Math.max(140, Math.min(300, up ? above : below));
    setEmojiPos({
      // 320px wide, aligned with the subject box rather than the small emoji button.
      left: Math.max(8, Math.min(emojiBtn!.closest('.composer-subject-row')?.getBoundingClientRect().left ?? r.left, window.innerWidth - 328)),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      maxHeight,
    });
    setEmojiQuery('');
    setShowEmojis(true);
  }

  // The popover closes on Escape and outside clicks; Escape returns focus to its trigger.
  createEffect(() => {
    if (!showEmojis()) return;
    const onDown = (e: MouseEvent) => { const t = e.target as Node; if (!emojiWrap?.contains(t) && !emojiPopover?.contains(t)) setShowEmojis(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setShowEmojis(false);
      emojiBtn?.focus();
    };
    // The popover is placed once, from the button's position: any scroll or resize outside it makes that stale.
    const onMove = (e: Event) => { if (!(e.target instanceof Node && emojiPopover?.contains(e.target))) setShowEmojis(false); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    document.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
      document.removeEventListener('keydown', onKey, true);
    });
  });

  // Follows the setting (repository's, else global; also once it has loaded); the toggle then
  // overrides it until that setting changes. The memo keeps saving any other setting from
  // resetting the toggle.
  const skipHooksDefault = createMemo(() => effectiveSettings(props.repoId).skip_hooks_by_default);
  createEffect(on(skipHooksDefault, v => setSkipHooks(v), { defer: true }));

  // The panel is not re-created on repo switch: park this repo's draft and drop the amend
  // state, or an amend would rewrite the new repo's HEAD with the old repo's message.
  createEffect(on(() => props.repoId, (id, prev) => {
    if (prev) draftsByRepo.set(prev, commitDraft());
    setAmend(false);
    setFromAi(false);
    setAiError(null);
    // A focus request belongs to the repository it was made in.
    setComposerFocusRequested(false);
    amendSource = null;
    const saved = id ? draftsByRepo.get(id) : undefined;
    setCommitDraft(d => saved ?? { ...d, subject: '', body: '', scope: '', breaking: false, coAuthors: [] });
  }, { defer: true }));

  createEffect(on(() => props.repoId, (id) => { if (id) void prefillTemplate(id); }));

  // Refetch whenever a modal opens/closes so the chip reflects changes saved in AI settings.
  const [aiSettings] = createResource(
    () => activeModal()?.name ?? 'none',
    () => invoke<AISettingsInfo>('cmd_get_ai_settings').catch(() => null),
  );
  const providerLabel = () => {
    const p = aiSettings()?.provider;
    return p ? (PROVIDER_LABELS[p] ?? p) : 'AI';
  };
  const aiReady = () => {
    const s = aiSettings();
    return !!s && (s.has_key || s.provider === 'ollama');
  };
  // Once the settings are read and no provider can answer, the AI button leads to its setup instead.
  // A failed read (null) is not "unconfigured": the button keeps its normal label then.
  const needsAiSetup = () => aiSettings() != null && !aiReady();

  const draft = commitDraft;
  const charCount = () => draft().subject.length;
  const limit = () => subjectLimit(charCount());
  // Over the limit is a warning (the commit stays allowed), never the removed-lines red.
  const charColor = () =>
    limit().level === 'ok' ? 'var(--fg-4)' : limit().level === 'near' ? 'var(--fix)' : 'var(--warn)';

  const TABS: CommitTemplate[] = ['conventional', 'gitmoji', 'freeform'];
  const TAB_LABELS: Record<CommitTemplate, string> = {
    conventional: 'Conventional',
    gitmoji: 'Gitmoji',
    freeform: 'Freeform',
  };

  // Merge, cherry-pick and revert end with a commit: once nothing conflicts, an empty message means Git's own.
  const concluding = () => isConcluding({
    operation: activeOperationLabel(), amend: amend(), conflictedCount: props.conflictedCount ?? 0,
    stagedCount: props.stagedCount, changesCount: props.changesCount,
  });

  const willStageAll = () => !amend() && props.stagedCount === 0 && props.changesCount > 0;
  const stageAllHint = () => props.changesCount === 1
    ? 'Nothing staged: the changed file will be staged.'
    : `Nothing staged: all ${props.changesCount} changed files will be staged.`;

  // Unknown progress does not block: the backend still refuses, with its own message.
  const rebasing = () => activeOperationLabel() === 'rebasing' && rebaseStoppedForEdit() === false;
  const amendBlocked = () => (!!props.repoId && unreadableRepoId() === props.repoId
    ? 'This repository cannot be read'
    : amendBlockedReason(activeOperationLabel(), rebasing(), hasCommits()));
  createEffect(() => { if (amendBlocked() && amend()) setAmend(false); });

  const disabledReason = (): string | null => commitDisabledReason({
    hasRepo: !!props.repoId, unreadable: !!props.repoId && unreadableRepoId() === props.repoId, busy: busy(), amend: amend(), subject: draft().subject,
    stagedCount: props.stagedCount, changesCount: props.changesCount, concluding: concluding(),
    conflictedCount: props.conflictedCount ?? 0, rebasing: rebasing(), status: props.status, operation: activeOperationLabel(),
  });

  // The status is still loading and nothing is known to commit: Commit waits, the staging panel says why (once).
  const awaitingStatus = () => !disabledReason() && props.status === 'loading' && !amend() && !concluding()
    && props.stagedCount === 0 && props.changesCount === 0;

  // While files conflict nothing here can be used: one line says what comes first, instead of a dead form.
  const conflicted = () => (props.conflictedCount ?? 0) > 0;

  // A clean tree has nothing for the form to act on: the composer folds to one status line (the draft is kept).
  const nothingToCommit = () => !amend() && !concluding() && props.stagedCount === 0 && props.changesCount === 0 && props.status !== 'loading';

  const aiBlockedReason = () => aiDisabledReason({ amend: amend(), stagedCount: props.stagedCount, changesCount: props.changesCount });

  // Derived, not written back: the draft follows the user across repositories, and the next one may have a remote.
  const pushAfter = () => draft().push && !noRemoteReason();

  const commitLabel = () => commitButtonLabel({
    amend: amend(), push: pushAfter(), stagedCount: props.stagedCount, changesCount: props.changesCount,
    concluding: concluding() ? concludingName(activeOperationLabel()) : null,
  });

  function applyMessage(message: string) {
    // Only the AI path sets this back to true, after the message is applied.
    setFromAi(false);
    const d = draft();
    const parsed = parseCommitMessage(message, d.template, CONVENTIONAL_TYPES);
    setCommitDraft(prev => ({ ...prev, ...parsed }));
    if (parsed.body) setShowBody(true);
  }

  /** True while the draft is still the commit template as it was prefilled. */
  const untouchedTemplate = (id: string) => prefilledByRepo.get(id) === buildCommitMessage(draft());

  /** Prefills an empty draft with the repository's `commit.template`; never replaces a draft. */
  async function prefillTemplate(id: string) {
    const info = await invoke<CommitTemplateInfo>('cmd_get_commit_template', { repoId: id }).catch(() => null);
    if (!info) return;
    templatesByRepo.set(id, info);
    const d = draft();
    // A concluding commit starts from Git's prepared message, not from the template.
    if (concluding()) return;
    if (!info.template || props.repoId !== id || amend() || d.subject.trim() || d.body.trim()) return;
    const t = templateToDraft(info.template, info.comment_char);
    if (t.subject) {
      applyMessage(t.body ? `${t.subject}\n\n${t.body}` : t.subject);
    } else if (t.body) {
      setCommitDraft(prev => ({ ...prev, body: t.body }));
      setShowBody(true);
    }
    prefilledByRepo.set(id, buildCommitMessage(draft()));
  }

  /** Prefills an empty draft with the message Git prepared for the merge, cherry-pick or revert; never replaces typed text. */
  async function prefillPrepared(id: string) {
    // An untouched commit template counts as empty: it may have landed while the operation state was still loading.
    const isEmpty = () => untouchedTemplate(id) || (!draft().subject.trim() && !draft().body.trim());
    if (!isEmpty()) return;
    const msg = await invoke<string | null>('cmd_prepared_commit_message', { repoId: id }).catch(() => null);
    if (!msg || props.repoId !== id || !concluding() || !isEmpty()) return;
    const { subject, body } = preparedMessageDraft(msg);
    if (!subject && !body) return;
    setFromAi(false);
    setCommitDraft(d => ({ ...d, subject, body }));
    if (body) setShowBody(true);
    preparedByRepo.set(id, buildCommitMessage(concludingDraft(draft(), true)));
  }

  // On the way in the composer offers Git's message; on the way out (committed or aborted) an untouched prefill is
  // dropped, so a merge message never leaks into the next commit or, as the draft follows the user, another repository.
  createEffect(on(() => [props.repoId, concluding()] as const, ([id, isConcluding], prev) => {
    if (!id) return;
    if (isConcluding) { if (!prev || prev[0] !== id || !prev[1]) void prefillPrepared(id); return; }
    const prepared = preparedByRepo.get(id);
    preparedByRepo.delete(id);
    if (prepared !== undefined && buildCommitMessage(concludingDraft(draft(), true)) === prepared) {
      setCommitDraft(d => ({ ...d, subject: '', body: '' }));
    }
    // The commit's own template refill ran while the operation was still on (and skipped): offer the template now.
    if (prepared !== undefined || (prev && prev[0] === id && prev[1])) void prefillTemplate(id);
  }));

  // Another view handed the commit over (the resolver closed, the banner's "Commit merge"): focus the subject once it exists.
  createEffect(() => {
    // nothingToCommit() is tracked too: the subject input only exists once the form is back.
    if (!composerFocusRequested() || conflicted() || nothingToCommit()) return;
    requestAnimationFrame(() => {
      const input = composerEl?.querySelector<HTMLInputElement>('.composer-subject-input');
      if (!input) return;
      setComposerFocusRequested(false);
      input.focus();
    });
  });

  /**
   * The message to commit: the untouched previous message (byte for byte) when amending
   * without edits, otherwise the draft without the template's comment lines; then the
   * co-author trailers.
   */
  function finalMessage(id: string, isAmend: boolean): string {
    const d = draft();
    // The template rows are hidden while concluding: neither a type nor a gitmoji picked earlier reaches Git's merge line.
    const built = buildCommitMessage(concludingDraft(d, concluding()));
    if (!built) return '';
    let message = built;
    if (isAmend && amendSource && amendSource.repoId === id && amendSource.built === built) {
      message = amendSource.message;
    } else {
      const template = templatesByRepo.get(id);
      if (template?.template != null && appSettings().strip_comment_lines) {
        message = stripTemplateComments(built, template.template, template.comment_char);
      }
    }
    return message ? appendCoAuthors(message, d.coAuthors ?? []) : '';
  }

  function pickEmoji(emoji: string) {
    setCommitDraft(d => ({ ...d, emoji }));
    setShowEmojis(false);
    emojiBtn?.focus();
  }

  async function suggestWithAI() {
    const id = props.repoId;
    if (streaming() || !id) return;
    if (!(await ensureAiConsent(id, { feature: 'commit', template: draft().template }))) return;
    setStreaming(true);
    setAiError(null);
    try {
      const msg = await invoke<string>('cmd_generate_commit_message', {
        repoId: id,
        template: draft().template,
      });
      if (props.repoId === id && msg.trim()) { applyMessage(msg); setFromAi(true); }
    } catch (e) {
      if (props.repoId === id) setAiError(errorMessage(e, 'AI suggestion failed'));
    } finally {
      setStreaming(false);
    }
  }

  async function headMessage(repoId: string): Promise<string | null> {
    try {
      return (await invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId, sha: 'HEAD' })).message;
    } catch {
      // Older backends only accept full SHAs: resolve HEAD through the reflog.
      const log = await invoke<ReflogEntry[]>('cmd_get_reflog', { repoId, limit: 1 }).catch(() => []);
      if (!log[0]) return null;
      return invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId, sha: log[0].sha })
        .then(d => d.message, () => null);
    }
  }

  async function toggleAmend() {
    const next = !amend();
    setAmend(next);
    const id = props.repoId;
    if (!next || !id || (draft().subject.trim() && !untouchedTemplate(id))) return;
    const msg = await headMessage(id);
    if (msg && amend() && props.repoId === id && (!draft().subject.trim() || untouchedTemplate(id))) {
      applyMessage(msg);
      amendSource = { repoId: id, message: msg, built: buildCommitMessage(draft()) };
    }
  }

  async function doCommit() {
    const id = props.repoId;
    const reason = disabledReason();
    if (!id || reason || awaitingStatus()) {
      if (reason && !busy()) showToast(reason, 'info');
      return;
    }
    const isAmend = amend();
    const message = finalMessage(id, isAmend);
    // A body left by the untouched commit template does not count as typed text.
    const typedBody = untouchedTemplate(id) ? '' : draft().body;
    const useStoredMessage = !message && usesPreparedMessage(concluding(), draft().subject, typedBody);
    if (!message && concluding() && !draft().subject.trim() && typedBody.trim()) {
      showToast('Add a subject line, or clear the body to use the message Git prepared', 'info');
      return;
    }
    if (!message && !useStoredMessage) {
      showToast('The commit message is empty once comment lines are removed', 'info');
      return;
    }
    const push = pushAfter();
    const stageAll = willStageAll();
    setBusy(true);
    let committed = false;
    try {
      await exclusive(id, isAmend ? 'amend' : 'commit', async () => {
        try {
          if (stageAll) await invoke('cmd_stage_all', { repoId: id });
          const sha = useStoredMessage
            ? await invoke<string>('cmd_complete_merge', { repoId: id, message: null, skipHooks: skipHooks(), sign: effectiveSettings(id).gpg_sign_commits })
            : await invoke<string>('cmd_create_commit', {
              repoId: id, message, amend: isAmend, sign: effectiveSettings(id).gpg_sign_commits, skipHooks: skipHooks(),
            });
          committed = true;
          if (props.repoId === id) {
            setCommitDraft(d => ({ ...d, subject: '', body: '', scope: '', breaking: false, coAuthors: [] }));
            setAmend(false);
            setFromAi(false);
            amendSource = null;
            void prefillTemplate(id);
          } else {
            draftsByRepo.delete(id);
          }
          showToast(isAmend ? 'Commit amended' : 'Committed', 'success', `${String(sha).slice(0, 7)} ${message.split('\n')[0]}`.trim());
        } catch (e) {
          toastError(e, isAmend ? 'Amend failed' : 'Commit failed');
        }
      });
    } finally {
      setBusy(false);
    }
    // Same flow as the toolbar Push (repository lock, "publish branch?" without upstream).
    if (committed && push) {
      const repo = openRepos().find(r => r.id === id) ?? null;
      if (repo) await runPush(repo);
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    // Ctrl/⌘+Shift+Enter is the global "Stage all and commit".
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault();
      doCommit();
    }
  };

  // The length count and the description toggle ride on an existing row (the prefix row, else the
  // subject row) instead of a row of their own: at the minimum size that row hid the AI controls.
  const ruler = () => (
    <>
      <span class="ruler-count" style={`color:${charColor()}`}>{charCount()}/{SUBJECT_LIMIT}</span>
      <button
        class="ruler-body-toggle"
        onClick={() => setShowBody(v => !v)}
        title={showBody() ? 'Hide description' : 'Show description'}
        aria-label={showBody() ? 'Hide description' : 'Show description'}
        aria-expanded={showBody()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none"
          style={`transform:rotate(${showBody()?'180deg':'0deg'})`}>
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
        </svg>
      </button>
    </>
  );

  const aiLabel = () => aiButtonLabel({ streaming: streaming(), fromAi: fromAi(), subject: draft().subject });

  const amendButton = () => (
    <button
      class="composer-amend-btn"
      classList={{ active: amend() }}
      disabled={!!amendBlocked()}
      data-tip={amendBlocked() ?? (amend() ? 'Cancel amend' : 'Amend last commit')}
      aria-pressed={amend()}
      onClick={toggleAmend}
    ><Show when={amend()}>{Icon.check(10)}</Show>Amend</button>
  );

  return (
    <div class="composer" ref={composerEl} classList={{ 'is-collapsed': conflicted() || nothingToCommit() }} data-toast-avoid onKeyDown={onKeyDown}>
      <Show when={!conflicted()} fallback={
        <div class="composer-hint" role="status" title={disabledReason() ?? undefined}>{disabledReason()}</div>
      }>
      <Show when={!nothingToCommit()} fallback={
        <div class="composer-commit-row composer-collapsed-row">
          <div class="composer-hint" role="status">{disabledReason() ?? 'Nothing to commit'}</div>
          {/* Without a readable status there is nothing known to amend onto either. */}
          <Show when={!amendBlocked() && props.status !== 'error'}>{amendButton()}</Show>
        </div>
      }>
      {/* Template tabs: a concluding commit is Git's merge line, written freeform. */}
      <Show when={!concluding()}>
      <div class="composer-tabs">
        <div class="composer-seg" role="group" aria-label="Commit message template">
          <For each={TABS}>
            {(tab) => (
              <button
                class="composer-tab"
                classList={{ active: draft().template === tab }}
                aria-pressed={draft().template === tab}
                onClick={() => setCommitDraft(d => ({ ...d, template: tab }))}
              >
                {TAB_LABELS[tab]}
              </button>
            )}
          </For>
        </div>
      </div>
      </Show>

      <Show when={amend()}>
        <div class="composer-amend-note">Amending the last commit: it is replaced, not added to.</div>
      </Show>

      {/* Subject row */}
      <div class="composer-subject-row" classList={{ 'is-generating': streaming() }}>
        {/* A concluding commit uses the typed subject verbatim: no type prefix is added to Git's merge line. */}
        <Show when={draft().template === 'conventional' && !concluding()}>
          <div class="composer-prefix">
            <select
              class="composer-type-select"
              aria-label="Commit type"
              value={draft().type}
              title={draft().type ? 'Commit type' : 'No type prefix'}
              onChange={e => setCommitDraft(d => ({ ...d, type: e.currentTarget.value }))}
            >
              <option value="">No type</option>
              <For each={CONVENTIONAL_TYPES}>
                {(t) => <option value={t}>{t}</option>}
              </For>
            </select>
            <span class="composer-punct">(</span>
            <input
              class="composer-scope-input"
              placeholder="scope"
              aria-label="Scope"
              value={draft().scope}
              onInput={e => setCommitDraft(d => ({ ...d, scope: e.currentTarget.value }))}
            />
            <span class="composer-punct">)</span>
            <button
              class="composer-breaking-btn"
              classList={{ active: !!draft().breaking }}
              aria-pressed={!!draft().breaking}
              title="Breaking change: adds ! after the scope (feat(api)!: …)"
              onClick={() => setCommitDraft(d => ({ ...d, breaking: !d.breaking }))}
              aria-label="Breaking change"
            >!</button>
            <span class="composer-punct">:</span>
            {ruler()}
          </div>
        </Show>

        <Show when={draft().template === 'gitmoji' && !concluding()}>
          <div style="position:relative" ref={emojiWrap}>
            <button
              class="composer-emoji-btn"
              ref={emojiBtn}
              aria-label="Choose an emoji"
              aria-haspopup="true"
              aria-expanded={showEmojis()}
              onClick={toggleEmojis}
            >{draft().emoji}</button>
            <Show when={showEmojis()}>
              <Portal>
              <div
                ref={emojiPopover}
                class="emoji-picker"
                role="dialog"
                aria-label="Gitmoji"
                style={{ left: `${emojiPos().left}px`, top: emojiPos().top !== undefined ? `${emojiPos().top}px` : 'auto', bottom: emojiPos().bottom !== undefined ? `${emojiPos().bottom}px` : 'auto', 'max-height': `${emojiPos().maxHeight}px` }}
              >
                <input
                  class="emoji-search"
                  type="search"
                  aria-label="Search gitmojis"
                  placeholder="Search emoji or name…"
                  ref={el => queueMicrotask(() => el.focus())}
                  value={emojiQuery()}
                  onInput={e => setEmojiQuery(e.currentTarget.value)}
                  onKeyDown={e => {
                    const first = filterGitmojis(emojiQuery())[0];
                    if (e.key === 'Enter' && first) { e.preventDefault(); pickEmoji(first.emoji); }
                  }}
                />
                <div class="emoji-list">
                  <For each={filterGitmojis(emojiQuery())} fallback={<div class="emoji-empty">No match</div>}>
                    {(g) => (
                      <button class="emoji-option" onClick={() => pickEmoji(g.emoji)}>
                        <span class="emoji-glyph" aria-hidden="true">{g.emoji}</span>
                        <span class="emoji-code">{g.code}</span>
                        <span class="emoji-name">{g.name}</span>
                      </button>
                    )}
                  </For>
                </div>
              </div>
              </Portal>
            </Show>
          </div>
        </Show>

        <input
          class="composer-subject-input"
          aria-label="Commit summary"
          spellcheck={appSettings().commit_spellcheck}
          placeholder={amend() ? 'Amended commit message…' : concluding() ? "Leave empty to use Git's prepared message…" : 'Commit message…'}
          value={draft().subject}
          onInput={e => { setFromAi(false); setCommitDraft(d => ({ ...d, subject: e.currentTarget.value })); }}
          onBlur={e => { e.currentTarget.scrollLeft = 0; }}
        />
        <Show when={draft().template !== 'conventional' || concluding()}>{ruler()}</Show>
      </div>

      <Show when={limit().message}>
        {/* Over the limit the counter already shows by how much: the note keeps to one line and the advice. */}
        <div class="composer-limit-note" classList={{ 'is-over': limit().level === 'over' }} role="status">
          {limit().level === 'over' ? `Over ${SUBJECT_LIMIT} characters: move the rest to the description` : limit().message}
        </div>
      </Show>

      {/* Body */}
      <Show when={showBody()}>
        <textarea
          class="composer-body"
          aria-label="Commit description"
          spellcheck={appSettings().commit_spellcheck}
          placeholder="Optional extended description…"
          value={draft().body}
          onInput={e => setCommitDraft(d => ({ ...d, body: e.currentTarget.value }))}
        />
      </Show>

      {/* AI row */}
      <div class="composer-ai-row">
        <Show when={!needsAiSetup()} fallback={
          <button class="composer-ai-btn" onClick={() => openModal('ai-settings')} title="Choose an AI provider and add its API key">
            {Icon.spark(12)}
            Set up AI…
          </button>
        }>
          <button
            class="composer-ai-btn"
            aria-label={aiLabel()}
            classList={{ 'is-generating': streaming() }}
            disabled={streaming() || !props.repoId || unreadableRepoId() === props.repoId || !!aiBlockedReason()}
            onClick={suggestWithAI}
            title={unreadableRepoId() === props.repoId ? 'This repository cannot be read' : aiBlockedReason() ?? (props.stagedCount === 0 ? `AI suggestions are based on staged changes (${providerLabel()} · ${aiSettings()?.model ?? ''})` : `Generate with ${providerLabel()} · ${aiSettings()?.model ?? ''}`)}
          >
            {streaming() ? Icon.spinner(12) : Icon.spark(12)}
            {/* A narrow composer shows the short label (layout.css); the aria-label keeps the full name. */}
            <span class="lbl-full">{aiLabel()}</span>
            <span class="lbl-short" aria-hidden="true">{aiLabel() === 'Suggest with AI' ? 'Suggest' : aiLabel()}</span>
          </button>
        </Show>
        <CoAuthorPicker
          repoId={props.repoId}
          value={draft().coAuthors ?? []}
          onChange={coAuthors => setCommitDraft(d => ({ ...d, coAuthors }))}
        />
        {/* One unit: the two toggles wrap together instead of leaving "Skip hooks" alone on a line. */}
        <div class="composer-options">
          <label class="composer-push-toggle" classList={{ 'is-disabled': !!noRemoteReason() }} title={noRemoteReason() ?? undefined}>
            <input
              type="checkbox"
              checked={pushAfter()}
              disabled={!!noRemoteReason()}
              onChange={e => setCommitDraft(d => ({ ...d, push: e.currentTarget.checked }))}
            />
            Push after
          </label>
          <label class="composer-push-toggle" title="Commit without running the pre-commit and commit-msg hooks (like git commit --no-verify)">
            <input
              type="checkbox"
              checked={skipHooks()}
              onChange={e => setSkipHooks(e.currentTarget.checked)}
            />
            Skip hooks
          </label>
        </div>
      </div>

      {/* In the sticky footer: below the AI row it could scroll behind the commit row. */}
      <div class="composer-footer">
        <Show when={aiError()}>
          <div class="composer-ai-error" role="alert">
            <span class="composer-ai-error-icon" aria-hidden="true">{Icon.warning(12)}</span>
            <span class="composer-ai-error-text" title={aiError()!}>{aiErrorSummary(aiError()!, providerLabel())}</span>
            <button class="staging-action-btn" disabled={streaming()} onClick={() => void suggestWithAI()}>Try again</button>
            <button class="staging-action-btn composer-ai-error-close" aria-label="Dismiss the AI error" title="Dismiss" onClick={() => setAiError(null)}>{Icon.cross(10)}</button>
          </div>
        </Show>
        {/* One line each (ellipsis at the minimum size): the full sentence stays in the title. */}
        <Show when={disabledReason() && !busy() && props.repoId}>
          <div class="composer-hint" title={disabledReason()!}>{disabledReason()}</div>
        </Show>
        <Show when={!disabledReason() && usesPreparedMessage(concluding(), draft().subject, draft().body)}>
          <div class="composer-hint" title="No message typed: Git's prepared message is used.">Uses Git's prepared message</div>
        </Show>
        <Show when={!disabledReason() && willStageAll()}>
          <div class="composer-hint" title={stageAllHint()}>{stageAllHint()}</div>
        </Show>
        <div class="composer-commit-row">
          <button
            class="composer-commit-btn"
            classList={{ disabled: (!!disabledReason() || awaitingStatus()) && !busy(), 'is-busy': busy() }}
            disabled={!!disabledReason() || awaitingStatus()}
            aria-busy={busy()}
            onClick={doCommit}
            data-tip={busy() ? 'Committing…' : disabledReason() ?? (awaitingStatus() ? 'Reading the working tree…' : `Commit${skipHooks() ? ' without running hooks' : ''}`)}
            data-tip-kbd={!busy() && !disabledReason() ? formatShortcut('Mod+Enter') : undefined}
          >
            {/* Busy keeps the primary fill: a greyed button would read as refused, not working. */}
            <Show when={busy()}>{Icon.spinner(12)}</Show>
            {busy() ? 'Committing…' : commitLabel()}
          </button>
          {/* Hidden while concluding: the backend refuses to amend then, and a disabled button gave no visible reason. */}
          <Show when={!concluding()}>{amendButton()}</Show>
          <button
            class="composer-options-btn"
            aria-label="Commit options"
            aria-haspopup="menu"
            aria-expanded={optionsMenu() !== null}
            data-tip="Commit options"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOptionsMenu(optionsMenu() ? null : { x: r.left, y: r.bottom + 4 }); }}
          >
            {Icon.settings(14)}
            {/* The folded options still show that one of them is on. */}
            <Show when={pushAfter() || skipHooks()}><span class="composer-options-dot" aria-hidden="true" /></Show>
          </button>
        </div>
      </div>
      <Show when={optionsMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} label="Commit options" onClose={() => setOptionsMenu(null)}>
            <MenuItem
              label="Push after commit"
              checked={pushAfter()}
              disabled={!!noRemoteReason()}
              title={noRemoteReason() ?? undefined}
              onClick={() => setCommitDraft(d => ({ ...d, push: !pushAfter() }))}
            />
            <MenuItem
              label="Skip hooks"
              checked={skipHooks()}
              title="Commit without running the pre-commit and commit-msg hooks (like git commit --no-verify)"
              onClick={() => setSkipHooks(v => !v)}
            />
          </MenuShell>
        )}
      </Show>
      </Show>
      </Show>
    </div>
  );
}
