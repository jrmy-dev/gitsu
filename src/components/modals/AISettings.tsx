import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { showToast } from '../Toast';

const PROVIDERS = [
  { id: 'openrouter', nm: 'OpenRouter',  desc: '300+ models · BYO key',       color: '#7a5cd9' },
  { id: 'anthropic',  nm: 'Anthropic',   desc: 'Claude Sonnet · Haiku',        color: '#d97757' },
  { id: 'openai',     nm: 'OpenAI',      desc: 'GPT-4o · GPT-4 Turbo',        color: '#1a7f64' },
  { id: 'ollama',     nm: 'Ollama',      desc: 'local · llama3 · mistral',     color: '#3b82f6' },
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

export function AISettings(props: { onClose?: () => void }) {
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
  const [testMsg, setTestMsg] = createSignal('');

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
  const currentProvider = () => PROVIDERS.find(p => p.id === provider())!;

  const testConnection = async () => {
    setTestMsg('Testing…');
    const start = Date.now();
    try {
      await invoke('cmd_test_ai_connection', { provider: provider(), model: effectiveModel() });
      setTestMsg(`✓ ${currentProvider().nm} reachable · ${Date.now() - start}ms`);
    } catch {
      setTestMsg('✗ Connection failed');
    }
  };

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
    <ModalFrame
      title="AI Settings"
      width={680}
      onClose={props.onClose}
      footer={
        <>
          <button class="btn-secondary" style="margin-right:auto" onClick={testConnection}>
            Test connection
          </button>
          <span style="font-size:12px;color:var(--fg-3)">{testMsg()}</span>
          <button class="btn-secondary" onClick={() => { props.onClose?.(); closeModal(); }}>Cancel</button>
          <button
            class="btn-primary"
            onClick={handleSave}
            disabled={saving() || (provider() !== 'ollama' && !saved()?.has_key && !apiKey().trim())}
          >
            {saving() ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div style="display:flex;flex-direction:column;gap:20px">

        {/* Provider */}
        <div class="modal-form">
          <label class="form-label">Provider</label>
          <div class="ai-provider-grid">
            <For each={[...PROVIDERS]}>{(p) => (
              <div
                class="ai-provider-card"
                classList={{ active: provider() === p.id }}
                style={provider() === p.id ? `border-color:${p.color};background:${p.color}1a` : ''}
                onClick={() => {
                  setProvider(p.id);
                  setModel(MODELS[p.id][0]);
                  setCustomModel('');
                }}
              >
                <span class="provider-card-dot" style={`background:${p.color}`} />
                <span class="provider-card-name">{p.nm}</span>
                <span class="provider-card-count">{p.desc}</span>
              </div>
            )}</For>
          </div>
        </div>

        {/* API key */}
        <Show when={provider() !== 'ollama'}>
          <div class="modal-form">
            <label class="form-label">API key</label>
            <div style="display:flex;gap:6px">
              <input
                class="form-input mono"
                type="password"
                placeholder={saved()?.has_key ? '••••••••  (key saved — paste new to update)' : 'sk-…'}
                value={apiKey()}
                onInput={e => setApiKey(e.currentTarget.value)}
                style="flex:1"
              />
              <button
                class="btn-secondary"
                onClick={() => window.open(TOKEN_URLS[provider()], '_blank')}
                title="Open token settings page"
              >
                Get key ↗
              </button>
            </div>
            <Show when={saved()?.has_key}>
              <div style="font-size:11px;color:var(--feat);margin-top:4px">✓ Key saved in OS keychain</div>
            </Show>
            <Show when={!saved()?.has_key}>
              <div style="font-size:11px;color:var(--fg-4);margin-top:4px">Stored in OS keychain — never logged or transmitted.</div>
            </Show>
          </div>
        </Show>

        {/* Model */}
        <div class="modal-form">
          <label class="form-label">Model</label>
          <select
            class="form-input"
            value={model()}
            onChange={e => setModel(e.currentTarget.value)}
          >
            <For each={MODELS[provider()]}>{m => <option value={m}>{m}</option>}</For>
            <option value="__custom__">Custom…</option>
          </select>
          <Show when={model() === '__custom__'}>
            <input
              class="form-input mono"
              type="text"
              placeholder="e.g. openai/gpt-4o or llama3:70b"
              value={customModel()}
              onInput={e => setCustomModel(e.currentTarget.value)}
              style="margin-top:6px"
            />
          </Show>
        </div>

        {/* Template */}
        <div class="modal-form">
          <label class="form-label">Commit message template</label>
          <div style="display:flex;gap:8px">
            <For each={TEMPLATES}>{(t) => (
              <div
                class="ai-provider-card"
                classList={{ active: template() === t.id }}
                onClick={() => setTemplate(t.id)}
                style="flex:1"
              >
                <span class="provider-card-name">{t.nm}</span>
                <span class="provider-card-count" style="font-family:'Geist Mono',monospace;font-size:10px">{t.ex}</span>
              </div>
            )}</For>
          </div>
        </div>

      </div>
    </ModalFrame>
  );
}
