import { createSignal, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { commitDraft, setCommitDraft } from '../stores/repoStore';
import { openModal, appSettings } from '../stores/appStore';
import type { CommitTemplate } from '../stores/repoStore';

const CONVENTIONAL_TYPES = [
  { value: 'feat' },
  { value: 'fix' },
  { value: 'chore' },
  { value: 'docs' },
  { value: 'refactor' },
  { value: 'test' },
  { value: 'style' },
  { value: 'perf' },
];

const GITMOJIS = ['✨','🐛','📝','♻️','⚡','✅','🔧','🚀','🎨','🔥'];

interface ComposerProps {
  repoId:      string | null;
  stagedCount: number;
}

export function Composer(props: ComposerProps) {
  const [showBody,   setShowBody]   = createSignal(true);
  const [streaming,  setStreaming]  = createSignal(false);
  const [showEmojis, setShowEmojis] = createSignal(false);

  const draft = commitDraft;
  const charCount = () => draft().subject.length;
  const charColor = () =>
    charCount() < 60 ? 'var(--feat)' :
    charCount() < 72 ? '#a16207'      :
                       'var(--removed)';

  const TABS: CommitTemplate[] = ['conventional', 'gitmoji', 'freeform'];
  const TAB_LABELS: Record<CommitTemplate, string> = {
    conventional: 'Conventional',
    gitmoji: 'Gitmoji',
    freeform: 'Freeform',
  };

  async function suggestWithAI() {
    if (streaming()) return;
    setStreaming(true);
    setCommitDraft(d => ({ ...d, subject: '' }));
    try {
      const msg = await invoke<string>('cmd_generate_commit_message', {
        repoId: props.repoId,
        template: draft().template,
      });
      setCommitDraft(d => ({ ...d, subject: msg.split('\n')[0] ?? msg }));
    } catch {}
    setStreaming(false);
  }

  async function doCommit() {
    const d = draft();
    const message = d.template === 'conventional'
      ? `${d.type}${d.scope ? `(${d.scope})` : ''}: ${d.subject}${d.body ? `\n\n${d.body}` : ''}`
      : d.template === 'gitmoji'
      ? `${d.emoji} ${d.subject}${d.body ? `\n\n${d.body}` : ''}`
      : `${d.subject}${d.body ? `\n\n${d.body}` : ''}`;

    try {
      await invoke('cmd_create_commit', {
        repoId: props.repoId,
        message,
        amend: false,
        sign: false,
      });
      if (d.push) await invoke('cmd_push', { repoId: props.repoId }).catch(() => {});
      setCommitDraft(d => ({ ...d, subject: '', body: '', scope: '' }));
    } catch (e) {
      console.error('commit failed:', e);
    }
  }

  return (
    <div class="composer">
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
          onClick={() => openModal('ai-settings')}
          title="AI settings"
        >
          <span class="provider-dot" />
          {appSettings()?.ai_provider ?? 'anthropic'}
        </button>
      </div>

      {/* Subject row */}
      <div class="composer-subject-row">
        <Show when={draft().template === 'conventional'}>
          <select
            class="composer-type-select"
            value={draft().type}
            onChange={e => setCommitDraft(d => ({ ...d, type: e.currentTarget.value }))}
          >
            <For each={CONVENTIONAL_TYPES}>
              {(t) => <option value={t.value}>{t.value}</option>}
            </For>
          </select>
          <span class="composer-punct">(</span>
          <input
            class="composer-scope-input"
            placeholder="scope"
            value={draft().scope}
            onInput={e => setCommitDraft(d => ({ ...d, scope: e.currentTarget.value }))}
          />
          <span class="composer-punct">):</span>
        </Show>

        <Show when={draft().template === 'gitmoji'}>
          <div style="position:relative">
            <button
              class="composer-emoji-btn"
              onClick={() => setShowEmojis(v => !v)}
            >{draft().emoji}</button>
            <Show when={showEmojis()}>
              <div class="emoji-picker">
                <For each={GITMOJIS}>
                  {(emoji) => (
                    <button
                      class="emoji-option"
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
          placeholder="Commit message…"
          value={draft().subject}
          onInput={e => setCommitDraft(d => ({ ...d, subject: e.currentTarget.value }))}
        />
        <Show when={streaming()}>
          <div class="composer-stream-indicator" />
        </Show>
      </div>

      {/* Ruler */}
      <div class="composer-ruler">
        <span class="ruler-count" style={`color:${charColor()}`}>{charCount()}/72</span>
        <div class="ruler-bar">
          <div
            class="ruler-fill"
            style={`width:${Math.min(charCount()/72*100, 100)}%;background:${charColor()}`}
          />
        </div>
        <button
          class="ruler-body-toggle"
          onClick={() => setShowBody(v => !v)}
          title="Toggle body"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"
            style={`transform:rotate(${showBody()?'180deg':'0deg'});transition:transform 200ms`}>
            <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>

      {/* Body */}
      <Show when={showBody()}>
        <textarea
          class="composer-body"
          placeholder="Optional extended description…"
          value={draft().body}
          onInput={e => setCommitDraft(d => ({ ...d, body: e.currentTarget.value }))}
        />
      </Show>

      {/* AI row */}
      <div class="composer-ai-row">
        <button
          class="composer-ai-btn"
          disabled={streaming()}
          onClick={suggestWithAI}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M6 1l.9 2.7L9.5 4l-2.6.9L6 7.5l-.9-2.6L2.5 4l2.6-.9L6 1Z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
          </svg>
          {streaming() ? 'Generating…' : 'Suggest with AI'}
        </button>
        <Show when={!streaming() && draft().subject}>
          <button class="composer-regen-btn" onClick={suggestWithAI}>↻ Regen</button>
        </Show>
        <div style="flex:1" />
        <label class="composer-push-toggle">
          <input
            type="checkbox"
            checked={draft().push}
            onChange={e => setCommitDraft(d => ({ ...d, push: e.currentTarget.checked }))}
          />
          push after
        </label>
      </div>

      {/* Commit row */}
      <div class="composer-commit-row">
        <button
          class="composer-commit-btn"
          classList={{ disabled: !draft().subject }}
          disabled={!draft().subject}
          onClick={doCommit}
        >
          {draft().push ? 'Commit & push' : 'Commit'}
          <Show when={props.stagedCount > 0}>
            {` ${props.stagedCount}`}
          </Show>
        </button>
        <button class="composer-amend-btn" title="Amend last commit"
          onClick={() => invoke('cmd_create_commit', { repoId: props.repoId, message: draft().subject, amend: true, sign: false })}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M2 9l7-7M6 2l4 4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
