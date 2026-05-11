import type { JSX } from 'solid-js';
import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon } from '../../icons';
import { showToast } from '../Toast';

const PROVIDERS = [
  { id: 'openrouter', nm: 'OpenRouter',  desc: '300+ models · BYO key' },
  { id: 'anthropic',  nm: 'Anthropic',   desc: 'Claude Sonnet · Haiku' },
  { id: 'openai',     nm: 'OpenAI',      desc: 'GPT-4o · GPT-4 Turbo' },
  { id: 'ollama',     nm: 'Ollama',      desc: 'local · llama3 · mistral' },
] as const;

type ProviderId = typeof PROVIDERS[number]['id'];

const MODELS: Record<ProviderId, string[]> = {
  openrouter: ['openai/gpt-4o-mini', 'openai/gpt-4o', 'anthropic/claude-haiku', 'anthropic/claude-sonnet', 'google/gemini-flash-1.5'],
  anthropic:  ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6', 'claude-opus-4-7'],
  openai:     ['gpt-4o-mini', 'gpt-4o'],
  ollama:     ['llama3:8b', 'mistral:7b', 'codellama:7b'],
};

const TOKEN_URLS: Record<ProviderId, string> = {
  openrouter: 'https://openrouter.ai/keys',
  anthropic:  'https://console.anthropic.com/settings/keys',
  openai:     'https://platform.openai.com/api-keys',
  ollama:     'https://ollama.ai',
};

const TEMPLATES = [
  { id: 'conventional', nm: 'Conventional', ex: 'feat(diff): virtualize hunks' },
  { id: 'gitmoji',      nm: 'Gitmoji',      ex: '✨ Virtualize diff hunks' },
  { id: 'freeform',     nm: 'Freeform',     ex: 'Make diffs blazing fast' },
];

interface AISettingsData {
  provider: string;
  model: string;
  base_url: string | null;
  template: string;
  has_key: boolean;
}

export function AISettings(props: { onClose: () => void }): JSX.Element {
  const [saved, { refetch }] = createResource<AISettingsData>(() =>
    invoke<AISettingsData>('cmd_get_ai_settings').catch(() => ({
      provider: 'openrouter', model: 'openai/gpt-4o-mini',
      base_url: null, template: 'conventional', has_key: false,
    }))
  );

  const [provider, setProvider] = createSignal<ProviderId>('openrouter');
  const [model, setModel] = createSignal('openai/gpt-4o-mini');
  const [customModel, setCustomModel] = createSignal('');
  const [apiKey, setApiKey] = createSignal('');
  const [template, setTemplate] = createSignal('conventional');
  const [saving, setSaving] = createSignal(false);

  // Populate from loaded config
  createResource(() => saved(), (data) => {
    if (!data) return;
    const p = data.provider as ProviderId;
    setProvider(p);
    setTemplate(data.template);
    if (MODELS[p]?.includes(data.model)) {
      setModel(data.model);
    } else {
      setModel('__custom__');
      setCustomModel(data.model);
    }
  });

  const effectiveModel = () => model() === '__custom__' ? customModel() : model();

  const handleSave = async () => {
    const m = effectiveModel().trim();
    if (!m) { showToast('Model name required', 'error'); return; }
    setSaving(true);
    try {
      await invoke('cmd_save_ai_settings', {
        provider: provider(),
        model: m,
        apiKey: apiKey().trim() || null,
        baseUrl: provider() === 'ollama' ? 'http://localhost:11434' : null,
        template: template(),
      });
      showToast('AI settings saved', 'success');
      setApiKey('');
      refetch();
    } catch (e: unknown) {
      showToast(String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: '680px', "max-height": '88vh' }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>Settings · AI</h2>
            <div class="sub">commit-message generation &amp; PR summaries</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>

        <div class="body" style={{ display: 'flex', "flex-direction": 'column', gap: '20px' }}>

          {/* Provider */}
          <div class="field">
            <label>Provider</label>
            <div class="provider-grid">
              <For each={[...PROVIDERS]}>{(p) => (
                <div
                  class={`provider-card${provider() === p.id ? ' active' : ''}`}
                  onClick={() => {
                    setProvider(p.id);
                    setModel(MODELS[p.id][0]);
                    setCustomModel('');
                  }}
                >
                  <div class="nm">{p.nm}</div>
                  <div class="desc">{p.desc}</div>
                </div>
              )}</For>
            </div>
          </div>

          {/* API key */}
          <Show when={provider() !== 'ollama'}>
            <div class="field">
              <label>API key</label>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  class="input mono"
                  type="password"
                  placeholder={saved()?.has_key ? '••••••••  (key saved — paste new to update)' : 'sk-…'}
                  value={apiKey()}
                  onInput={e => setApiKey(e.currentTarget.value)}
                  style={{ flex: 1 }}
                />
                <button
                  class="btn sm"
                  onClick={() => window.open(TOKEN_URLS[provider()], '_blank')}
                  title="Open token settings page"
                >
                  Get key ↗
                </button>
              </div>
              <Show when={saved()?.has_key}>
                <div class="hint" style={{ color: 'var(--ok)' }}>✓ Key saved in OS keychain</div>
              </Show>
              <Show when={!saved()?.has_key}>
                <div class="hint">Stored in OS keychain — never logged or transmitted.</div>
              </Show>
            </div>
          </Show>

          {/* Model */}
          <div class="field">
            <label>Model</label>
            <select
              class="select"
              value={model()}
              onChange={e => setModel(e.currentTarget.value)}
            >
              <For each={MODELS[provider()]}>{m => <option value={m}>{m}</option>}</For>
              <option value="__custom__">Custom…</option>
            </select>
            <Show when={model() === '__custom__'}>
              <input
                class="input mono"
                type="text"
                placeholder="e.g. openai/gpt-4o or llama3:70b"
                value={customModel()}
                onInput={e => setCustomModel(e.currentTarget.value)}
                style={{ "margin-top": '6px' }}
              />
            </Show>
          </div>

          {/* Template */}
          <div class="field">
            <label>Commit message template</label>
            <div class="template-grid">
              <For each={TEMPLATES}>{(t) => (
                <div
                  class={`template-card${template() === t.id ? ' active' : ''}`}
                  onClick={() => setTemplate(t.id)}
                >
                  <div class="nm">{t.nm}</div>
                  <div class="ex">{t.ex}</div>
                </div>
              )}</For>
            </div>
          </div>

        </div>

        <div class="foot">
          <div class="spacer"/>
          <button class="btn ghost" onClick={props.onClose}>Cancel</button>
          <button
            class="btn primary"
            onClick={handleSave}
            disabled={saving() || (provider() !== 'ollama' && !saved()?.has_key && !apiKey().trim())}
          >
            {saving() ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
