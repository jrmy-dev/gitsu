import { createSignal, createResource, createEffect, createMemo, on, onCleanup, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { commitDraft, setCommitDraft, openRepos, unreadableRepoId } from '../stores/repoStore';
import { openModal, activeModal, appSettings } from '../stores/appStore';
import { effectiveSettings } from '../stores/repoSettings';
import type { CommitDraft, CommitTemplate } from '../stores/repoStore';
import { exclusive, runPush } from '../gitActions';
import type { AISettingsInfo, CommitDetailsInfo, CommitTemplateInfo, ReflogEntry } from '../types';
import { appendCoAuthors, buildCommitMessage, parseCommitMessage, stripTemplateComments, subjectLimit, SUBJECT_LIMIT, templateToDraft } from '../utils/commitMessage';
import { toastError } from '../utils/errorHandler';
import { showToast } from './Toast';
import { ensureAiConsent } from '../actions/aiActions';
import { CoAuthorPicker } from './CoAuthorPicker';
import { commitButtonLabel, commitDisabledReason } from '../utils/composerState';

const CONVENTIONAL_TYPES = ['feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'style', 'perf', 'ci', 'build', 'revert'];

const GITMOJIS = ['✨','🐛','📝','♻️','⚡','✅','🔧','🚀','🎨','🔥'];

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

/** Previous HEAD message loaded for an amend, and the draft text it produced. */
interface AmendSource { repoId: string; message: string; built: string }

interface ComposerProps {
  repoId:       string | null;
  stagedCount:  number;
  /** Unstaged + untracked files, used to offer "Stage all & commit". */
  changesCount: number;
}

export function Composer(props: ComposerProps) {
  const [showBody,   setShowBody]   = createSignal(true);
  const [streaming,  setStreaming]  = createSignal(false);
  const [showEmojis, setShowEmojis] = createSignal(false);
  const [busy,       setBusy]       = createSignal(false);
  const [amend,      setAmend]      = createSignal(false);
  const [skipHooks,  setSkipHooks]  = createSignal(effectiveSettings(props.repoId).skip_hooks_by_default);
  let amendSource: AmendSource | null = null;
  let emojiWrap: HTMLDivElement | undefined;
  let emojiBtn: HTMLButtonElement | undefined;

  // The popover closes on Escape and outside clicks; Escape returns focus to its trigger.
  createEffect(() => {
    if (!showEmojis()) return;
    const onDown = (e: MouseEvent) => { if (!emojiWrap?.contains(e.target as Node)) setShowEmojis(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setShowEmojis(false);
      emojiBtn?.focus();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      document.removeEventListener('mousedown', onDown, true);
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

  const draft = commitDraft;
  const charCount = () => draft().subject.length;
  const limit = () => subjectLimit(charCount());
  const charColor = () =>
    limit().level === 'ok' ? 'var(--feat)' : limit().level === 'near' ? 'var(--fix)' : 'var(--removed)';

  const TABS: CommitTemplate[] = ['conventional', 'gitmoji', 'freeform'];
  const TAB_LABELS: Record<CommitTemplate, string> = {
    conventional: 'Conventional',
    gitmoji: 'Gitmoji',
    freeform: 'Freeform',
  };

  const willStageAll = () => !amend() && props.stagedCount === 0 && props.changesCount > 0;

  const disabledReason = (): string | null => commitDisabledReason({
    hasRepo: !!props.repoId, unreadable: !!props.repoId && unreadableRepoId() === props.repoId, busy: busy(), amend: amend(), subject: draft().subject,
    stagedCount: props.stagedCount, changesCount: props.changesCount,
  });

  const commitLabel = () => commitButtonLabel({
    amend: amend(), push: draft().push, stagedCount: props.stagedCount, changesCount: props.changesCount,
  });

  function applyMessage(message: string) {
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

  /**
   * The message to commit: the untouched previous message (byte for byte) when amending
   * without edits, otherwise the draft without the template's comment lines; then the
   * co-author trailers.
   */
  function finalMessage(id: string, isAmend: boolean): string {
    const d = draft();
    const built = buildCommitMessage(d);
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

  async function suggestWithAI() {
    const id = props.repoId;
    if (streaming() || !id) return;
    if (!(await ensureAiConsent(id, { feature: 'commit', template: draft().template }))) return;
    setStreaming(true);
    try {
      const msg = await invoke<string>('cmd_generate_commit_message', {
        repoId: id,
        template: draft().template,
      });
      if (props.repoId === id && msg.trim()) applyMessage(msg);
    } catch (e) {
      toastError(e, 'AI suggestion failed');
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
    if (!id || reason) {
      if (reason && !busy()) showToast(reason, 'info');
      return;
    }
    const isAmend = amend();
    const message = finalMessage(id, isAmend);
    if (!message) {
      showToast('The commit message is empty once comment lines are removed', 'info');
      return;
    }
    const push = draft().push;
    const stageAll = willStageAll();
    setBusy(true);
    let committed = false;
    try {
      await exclusive(id, isAmend ? 'amend' : 'commit', async () => {
        try {
          if (stageAll) await invoke('cmd_stage_all', { repoId: id });
          const sha = await invoke<string>('cmd_create_commit', {
            repoId: id, message, amend: isAmend, sign: effectiveSettings(id).gpg_sign_commits, skipHooks: skipHooks(),
          });
          committed = true;
          if (props.repoId === id) {
            setCommitDraft(d => ({ ...d, subject: '', body: '', scope: '', breaking: false, coAuthors: [] }));
            setAmend(false);
            amendSource = null;
            void prefillTemplate(id);
          } else {
            draftsByRepo.delete(id);
          }
          showToast(isAmend ? 'Commit amended' : 'Committed', 'success', `${String(sha).slice(0, 7)} ${message.split('\n')[0]}`);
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

  return (
    <div class="composer" data-toast-avoid onKeyDown={onKeyDown}>
      {/* Template tabs */}
      <div class="composer-tabs">
        <div class="composer-seg">
          <For each={TABS}>
            {(tab) => (
              <button
                class="composer-tab"
                classList={{ active: draft().template === tab }}
                onClick={() => setCommitDraft(d => ({ ...d, template: tab }))}
              >
                {TAB_LABELS[tab]}
              </button>
            )}
          </For>
        </div>
        <button
          class="composer-provider-chip"
          classList={{ 'is-unconfigured': !aiReady() }}
          onClick={() => openModal('ai-settings')}
          title={aiSettings()
            ? `AI: ${providerLabel()} · ${aiSettings()!.model}${aiReady() ? '' : ' (no API key)'}`
            : 'AI settings'}
        >
          <span class="provider-dot" />
          {providerLabel()}
        </button>
      </div>

      <Show when={amend()}>
        <div class="composer-amend-note">Amending the last commit: it will be replaced, not added to.</div>
      </Show>

      {/* Subject row */}
      <div class="composer-subject-row" classList={{ 'is-generating': streaming() }}>
        <Show when={draft().template === 'conventional'}>
          <div class="composer-prefix">
            <select
              class="composer-type-select"
              aria-label="Commit type"
              value={draft().type}
              title={draft().type ? 'Commit type' : 'No type prefix'}
              onChange={e => setCommitDraft(d => ({ ...d, type: e.currentTarget.value }))}
            >
              <option value="">—</option>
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
            <Show when={draft().breaking}>
              <span class="composer-breaking-note">breaking change</span>
            </Show>
          </div>
        </Show>

        <Show when={draft().template === 'gitmoji'}>
          <div style="position:relative" ref={emojiWrap}>
            <button
              class="composer-emoji-btn"
              ref={emojiBtn}
              aria-label="Choose an emoji"
              aria-haspopup="true"
              aria-expanded={showEmojis()}
              onClick={() => setShowEmojis(v => !v)}
            >{draft().emoji}</button>
            <Show when={showEmojis()}>
              <div class="emoji-picker">
                <For each={GITMOJIS}>
                  {(emoji) => (
                    <button
                      class="emoji-option"
                      aria-label={`Use ${emoji}`}
                      onClick={() => { setCommitDraft(d => ({ ...d, emoji })); setShowEmojis(false); }}
                    >{emoji}</button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <input
          class="composer-subject-input"
          aria-label="Commit summary"
          spellcheck={appSettings().commit_spellcheck}
          placeholder={amend() ? 'Amended commit message…' : 'Commit message…'}
          value={draft().subject}
          onInput={e => setCommitDraft(d => ({ ...d, subject: e.currentTarget.value }))}
          onBlur={e => { e.currentTarget.scrollLeft = 0; }}
        />
      </div>

      {/* Ruler */}
      <div class="composer-ruler">
        <span class="ruler-count" style={`color:${charColor()}`}>{charCount()}/{SUBJECT_LIMIT}</span>
        <div class="ruler-bar">
          <div
            class="ruler-fill"
            style={`width:${Math.min(charCount() / SUBJECT_LIMIT * 100, 100)}%;background:${charColor()}`}
          />
        </div>
        <button
          class="ruler-body-toggle"
          onClick={() => setShowBody(v => !v)}
          title="Toggle body"
          aria-label="Toggle description"
          aria-expanded={showBody()}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"
            style={`transform:rotate(${showBody()?'180deg':'0deg'});transition:transform 200ms`}>
            <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>

      <Show when={limit().message}>
        <div class="composer-limit-note" classList={{ 'is-over': limit().level === 'over' }} role="status">{limit().message}</div>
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

      <CoAuthorPicker
        repoId={props.repoId}
        value={draft().coAuthors ?? []}
        onChange={coAuthors => setCommitDraft(d => ({ ...d, coAuthors }))}
      />

      {/* AI row */}
      <div class="composer-ai-row">
        <button
          class="composer-ai-btn"
          classList={{ 'is-generating': streaming() }}
          disabled={streaming() || !props.repoId || unreadableRepoId() === props.repoId}
          onClick={suggestWithAI}
          title={unreadableRepoId() === props.repoId ? 'This repository cannot be read' : props.stagedCount === 0 ? 'AI suggestions are based on staged changes' : `Generate with ${providerLabel()}`}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M6 1l.9 2.7L9.5 4l-2.6.9L6 7.5l-.9-2.6L2.5 4l2.6-.9L6 1Z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
          </svg>
          {streaming() ? 'Generating…' : draft().subject ? '↻ Regenerate' : 'Suggest with AI'}
        </button>
        <div style="flex:1" />
        <label class="composer-push-toggle">
          <input
            type="checkbox"
            checked={draft().push}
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

      <div class="composer-footer">
        <Show when={disabledReason() && !busy() && props.repoId}>
          <div class="composer-hint">{disabledReason()}</div>
        </Show>
        <Show when={!disabledReason() && willStageAll()}>
          <div class="composer-hint">Nothing staged — all {props.changesCount} changed file{props.changesCount > 1 ? 's' : ''} will be staged.</div>
        </Show>
        <div class="composer-commit-row">
          <button
            class="composer-commit-btn"
            classList={{ disabled: !!disabledReason(), 'is-amend': amend() }}
            disabled={!!disabledReason()}
            onClick={doCommit}
            title={disabledReason() ?? `Commit${skipHooks() ? ' without running hooks' : ''} (Ctrl+Enter)`}
          >
            {busy() ? 'Committing…' : commitLabel()}
          </button>
          <button
            class="composer-amend-btn"
            classList={{ active: amend() }}
            title={amend() ? 'Cancel amend' : 'Amend last commit'}
            aria-pressed={amend()}
            onClick={toggleAmend}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M2 9l7-7M6 2l4 4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
