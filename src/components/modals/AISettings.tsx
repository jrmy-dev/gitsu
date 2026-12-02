import { createEffect, createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { openExternal } from '../../utils/external';
import { AIStyleSettings } from '../ai/AIStyleSettings';
import { ModelCombobox } from '../ai/ModelCombobox';
import { AUTO_MODEL, defaultModel, type ModelList } from '../../utils/aiModels';
import { friendlyAiError } from '../../utils/settingsValidation';

const DEFAULT_BASE_URL: Partial<Record<string, string>> = {
  ollama: 'http://localhost:11434',
};

const PROVIDERS = [
  { id: 'openrouter', nm: 'OpenRouter',  desc: 'free & paid models · auto',   color: '#7a5cd9' },
  { id: 'anthropic',  nm: 'Anthropic',   desc: 'Claude models',                color: '#d97757' },
  { id: 'openai',     nm: 'OpenAI',      desc: 'GPT models',                   color: '#1a7f64' },
  { id: 'ollama',     nm: 'Ollama',      desc: 'local models · no key',        color: '#3b82f6' },
  { id: 'gemini',     nm: 'Google Gemini', desc: 'Gemini models',              color: '#4285f4' },
  { id: 'azure',      nm: 'Azure OpenAI', desc: 'your own deployment',         color: '#0078d4' },
] as const;

type ProviderId = typeof PROVIDERS[number]['id'];

const TOKEN_URLS: Record<ProviderId, string> = {
  openrouter: 'https://openrouter.ai/keys',
  anthropic:  'https://console.anthropic.com/settings/keys',
  openai:     'https://platform.openai.com/api-keys',
  ollama:     'https://ollama.ai',
  gemini:     'https://aistudio.google.com/apikey',
  azure:      'https://portal.azure.com/#view/Microsoft_Azure_ProjectOxford/CognitiveServicesHub/~/OpenAI',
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
  api_version?: string | null;
}

export function AISettings(props: { onClose?: () => void }) {
  // Saving over a config that could not be read would silently replace it: block Save then.
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [saved, { refetch }] = createResource<AISettingsData>(() =>
    invoke<AISettingsData>('cmd_get_ai_settings').then(
      (data) => { setLoadError(null); return data; },
      (e) => {
        setLoadError(errorMessage(e, 'Could not load AI settings'));
        return {
          provider: 'openrouter', model: AUTO_MODEL,
          base_url: null, template: 'conventional', has_key: false,
        };
      },
    )
  );

  const [provider, setProvider] = createSignal<ProviderId>('openrouter');
  const [model, setModel] = createSignal(AUTO_MODEL);
  const [apiKey, setApiKey] = createSignal('');
  const [template, setTemplate] = createSignal('conventional');
  const [saving, setSaving] = createSignal(false);
  const [testMsg, setTestMsg] = createSignal('');
  const [testOk, setTestOk] = createSignal<boolean | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [baseUrl, setBaseUrl] = createSignal('');
  const [apiVersion, setApiVersion] = createSignal('');
  // The base URL the model list was read from: follows the field once it is committed (blur / Enter).
  const [listBaseUrl, setListBaseUrl] = createSignal('');
  const [listRefresh, setListRefresh] = createSignal(0);
  let modelInput: HTMLInputElement | undefined;
  let saveStyles: (() => Promise<boolean>) | undefined;
  const [stylesDirty, setStylesDirty] = createSignal(false);

  // Populate from loaded config
  createResource(() => saved(), (data) => {
    if (!data) return;
    const p = (PROVIDERS.some(x => x.id === data.provider) ? data.provider : 'openrouter') as ProviderId;
    setProvider(p);
    setTemplate(data.template);
    setBaseUrl(data.base_url ?? '');
    setListBaseUrl(data.base_url ?? '');
    setApiVersion(data.api_version ?? '');
    setModel(data.model);
  });

  const freeCount = () => modelList()?.models.filter(m => m.free).length ?? 0;
  const currentProvider = () => PROVIDERS.find(p => p.id === provider())!;

  const effectiveBaseUrl = () => baseUrl().trim() || null;
  // The saved key belongs to the saved provider only.
  const keySaved = () => !!saved()?.has_key && saved()?.provider === provider();
  const needsKey = () => provider() !== 'ollama';
  const isAzure = () => provider() === 'azure';
  const savedModel = () => (saved()?.provider === provider() ? saved()?.model : undefined);

  // Live list of the selected provider's models. A refresh re-reads it and also tries an
  // unsaved key typed in the form (needed by providers whose list is not public).
  let refreshed = 0;
  const [models] = createResource(
    // Waits for the saved settings so the saved model can be checked against the list.
    () => !saved.loading && {
      provider: provider(), baseUrl: listBaseUrl().trim() || null, refresh: listRefresh(), current: savedModel() ?? null,
    },
    (src) => {
      // Only the click on "Refresh list" bypasses the cache, not later provider switches.
      const forced = src.refresh !== refreshed;
      refreshed = src.refresh;
      return invoke<ModelList>('cmd_ai_list_models', {
        provider: src.provider,
        baseUrl: src.baseUrl,
        apiKey: forced && needsKey() ? (apiKey().trim() || null) : null,
        refresh: forced,
        current: src.current,
      });
    },
  );
  const modelList = () => (models.loading || models.error ? undefined : models());

  // A provider without a default model takes the first one it lists.
  createEffect(() => {
    const first = modelList()?.models[0];
    if (!model().trim() && first) setModel(first.id);
  });

  // A saved id the provider no longer offers (retired or mistyped): kept, but flagged.
  const unknownSavedModel = () =>
    modelList()?.current_known === false && model() === savedModel() ? model() : null;

  // Tests what is typed in the form (unsaved key / model / URL), not only the stored config.
  const testConnection = async () => {
    if (isAzure() && !baseUrl().trim()) { setTestOk(false); setTestMsg('Resource endpoint required'); return; }
    if (!model().trim()) { setTestOk(false); setTestMsg(isAzure() ? 'Deployment name required' : 'Model name required'); return; }
    setTesting(true);
    setTestOk(null);
    setTestMsg('Testing…');
    const start = Date.now();
    try {
      await invoke('cmd_test_ai_connection', {
        provider: provider(),
        model: model().trim(),
        baseUrl: effectiveBaseUrl(),
        apiKey: needsKey() ? (apiKey().trim() || null) : null,
        apiVersion: isAzure() ? (apiVersion().trim() || null) : null,
      });
      setTestOk(true);
      setTestMsg(`✓ ${currentProvider().nm} reachable · ${Date.now() - start}ms`);
    } catch (e) {
      setTestOk(false);
      setTestMsg(`✗ ${friendlyAiError(errorMessage(e, 'Connection failed'))}`);
    } finally {
      setTesting(false);
    }
  };

  const saveBlock = () => {
    if (saving()) return 'Saving…';
    if (loadError()) return 'Settings could not be loaded — reopen this dialog to retry';
    if (isAzure() && !baseUrl().trim()) return 'Enter your Azure resource endpoint to save';
    if (needsKey() && !keySaved() && !apiKey().trim()) return `Enter your ${currentProvider().nm} API key to save`;
    return null;
  };

  const handleSave = async () => {
    const m = model().trim();
    if (!m) { showToast('Model name required', 'error'); return; }
    setSaving(true);
    try {
      if (stylesDirty() && saveStyles && !(await saveStyles())) return;
      await invoke('cmd_save_ai_settings', {
        provider: provider(),
        model: m,
        apiKey: needsKey() ? (apiKey().trim() || null) : null,
        baseUrl: effectiveBaseUrl(),
        template: template(),
        apiVersion: isAzure() ? (apiVersion().trim() || null) : null,
      });
      showToast('AI settings saved', 'success');
      setApiKey('');
      refetch();
    } catch (e: unknown) {
      toastError(e, 'Could not save AI settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalFrame
      title="AI settings"
      width={680}
      onClose={props.onClose}
      footer={
        <>
          <button class="btn-secondary" onClick={testConnection} disabled={testing()}>
            {testing() ? 'Testing…' : 'Test connection'}
          </button>
          <span class="ai-test-msg" role="status" classList={{ ok: testOk() === true, fail: testOk() === false }} title={testMsg()}>{testMsg()}</span>
          <button class="btn-secondary" onClick={() => { props.onClose?.(); closeModal(); }}>Cancel</button>
          <button
            class="btn-primary"
            onClick={handleSave}
            disabled={!!saveBlock()}
            title={saveBlock() ?? undefined}
          >
            {saving() ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div style="display:flex;flex-direction:column;gap:20px">
        <Show when={loadError()}>
          <div class="ai-load-error" role="alert">Could not load the saved AI settings: {loadError()}</div>
        </Show>

        {/* Provider */}
        <div class="modal-form">
          <label class="form-label">Provider</label>
          <div class="ai-provider-grid">
            <For each={[...PROVIDERS]}>{(p) => (
              <div
                class="ai-provider-card"
                classList={{ active: provider() === p.id }}
                role="radio"
                aria-checked={provider() === p.id}
                tabindex="0"
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }}
                onClick={() => {
                  const own = saved()?.provider === p.id;
                  setProvider(p.id);
                  setModel(own ? saved()!.model : defaultModel(p.id));
                  setBaseUrl(own ? saved()?.base_url ?? '' : '');
                  setListBaseUrl(own ? saved()?.base_url ?? '' : '');
                  setApiVersion(own ? saved()?.api_version ?? '' : '');
                  setTestMsg(''); setTestOk(null);
                }}
              >
                <span class="provider-card-dot" style={`background:${p.color}`} />
                <span class="provider-card-name">{p.nm}</span>
                <span class="provider-card-count">{p.desc}</span>
                <Show when={provider() === p.id}><span class="provider-card-check" aria-hidden="true">✓</span></Show>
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
                placeholder={keySaved() ? 'Paste a new key to replace the saved one' : 'Paste your API key'}
                value={apiKey()}
                onInput={e => setApiKey(e.currentTarget.value)}
                style="flex:1"
              />
              <button
                class="btn-secondary"
                onClick={() => openExternal(TOKEN_URLS[provider()])}
                title="Open token settings page"
              >
                Get key ↗
              </button>
            </div>
            <Show when={keySaved()}>
              <div class="ai-key-status ok">✓ A key is saved in the OS keychain. Leave the field empty to keep it.</div>
            </Show>
            <Show when={!keySaved()}>
              <div class="ai-key-status">Stored in the OS keychain, never logged.</div>
            </Show>
            <Show when={provider() === 'openrouter'}>
              <div class="ai-note model-key-note">
                Free models cost nothing, but every AI request still needs an OpenRouter key (creating one is free).
                Auto may pick paid models: without credits, choose a model marked “free”.
              </div>
            </Show>
          </div>
        </Show>

        {/* Base URL (self-hosted / proxies) */}
        <div class="modal-form">
          <label class="form-label">
            {isAzure() ? 'Resource endpoint' : `Base URL ${provider() === 'ollama' ? '' : '(optional)'}`}
          </label>
          <input
            class="form-input mono"
            placeholder={isAzure()
              ? 'https://my-resource.openai.azure.com'
              : DEFAULT_BASE_URL[provider()] ?? 'Empty for the default endpoint, or e.g. https://proxy.example.com/v1'}
            value={baseUrl()}
            onInput={e => setBaseUrl(e.currentTarget.value)}
            onChange={e => setListBaseUrl(e.currentTarget.value)}
          />
          <Show when={provider() === 'ollama'}>
            <div style="font-size:11px;color:var(--fg-4);margin-top:4px">Ollama runs locally and needs no API key.</div>
          </Show>
        </div>

        <Show when={isAzure()}>
          <div class="modal-form">
            <label class="form-label" for="ai-azure-api-version">API version (optional)</label>
            <input
              id="ai-azure-api-version"
              class="form-input mono"
              placeholder="2024-10-21"
              value={apiVersion()}
              onInput={e => setApiVersion(e.currentTarget.value)}
            />
            <div class="ai-note">Requests go to <code>{'{endpoint}'}/openai/deployments/{'{deployment}'}/chat/completions</code> with the key in an <code>api-key</code> header.</div>
          </div>
        </Show>

        {/* Model */}
        <div class="modal-form">
          <div class="model-label-row">
            <label class="form-label">{isAzure() ? 'Deployment name' : 'Model'}</label>
            <span class="model-list-status" aria-live="polite">
              {models.loading
                ? 'Loading models…'
                : modelList()?.source === 'fallback'
                  ? 'Built-in list'
                  : modelList()
                    ? `${modelList()!.models.length} models${freeCount() ? ` (${freeCount()} free)` : ''}`
                    : ''}
            </span>
            <button
              class="btn-secondary model-small-btn"
              onClick={() => setListRefresh(n => n + 1)}
              disabled={models.loading}
              title="Read the provider's model list again"
            >
              Refresh list
            </button>
          </div>
          <ModelCombobox
            provider={provider()}
            value={model()}
            models={modelList()?.models ?? []}
            onChange={setModel}
            ref={el => { modelInput = el; }}
          />
          <Show when={models.error}>
            <div class="ai-note" role="alert">Could not read the model list: {errorMessage(models.error, 'unknown error')}. Any model id can still be typed.</div>
          </Show>
          <Show when={modelList()?.source === 'fallback'}>
            <div class="ai-note" role="status">
              Live list unavailable{modelList()?.error ? `: ${modelList()!.error}` : ''}.{' '}
              {modelList()!.models.length
                ? 'Showing a short built-in list; any model id can still be typed.'
                : 'Type a model id, or enter the API key and press Refresh list.'}
            </div>
          </Show>
          <Show when={unknownSavedModel()}>
            <div class="model-warning" role="alert">
              <span>Model not found in the {currentProvider().nm} model list: <code>{unknownSavedModel()}</code>. Requests may fail.</span>
              <Show
                when={provider() === 'openrouter'}
                fallback={<button class="btn-secondary model-small-btn" onClick={() => modelInput?.focus()}>Choose a model</button>}
              >
                <button class="btn-secondary model-small-btn" onClick={() => setModel(AUTO_MODEL)}>Switch to Auto</button>
              </Show>
            </div>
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
                role="radio"
                aria-checked={template() === t.id}
                tabindex="0"
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }}
                onClick={() => setTemplate(t.id)}
                style="flex:1"
              >
                <span class="provider-card-name">{t.nm}</span>
                <span class="provider-card-count" style="font-family:'Geist Mono',monospace;font-size:10px">{t.ex}</span>
              </div>
            )}</For>
          </div>
        </div>

        <AIStyleSettings onReady={api => { saveStyles = api.save; }} onDirty={setStylesDirty} />
      </div>
    </ModalFrame>
  );
}
