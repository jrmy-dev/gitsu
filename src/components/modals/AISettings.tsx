import { createEffect, createSignal, createResource, For, onCleanup, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { openExternal } from '../../utils/external';
import { AIStyleSettings } from '../ai/AIStyleSettings';
import { ModelCombobox } from '../ai/ModelCombobox';
import { AUTO_MODEL, defaultModel, type ModelList } from '../../utils/aiModels';
import { friendlyAiError } from '../../utils/settingsValidation';
import { onRadioKey } from '../../utils/a11y';
import { Icon } from '../../icons';

const DEFAULT_BASE_URL: Partial<Record<string, string>> = {
  ollama: 'http://localhost:11434',
};

export const PROVIDERS = [
  { id: 'openrouter', nm: 'OpenRouter',  desc: 'Free and paid models, Auto routing' },
  { id: 'anthropic',  nm: 'Anthropic',   desc: 'Claude models' },
  { id: 'openai',     nm: 'OpenAI',      desc: 'GPT models' },
  { id: 'ollama',     nm: 'Ollama',      desc: 'Local models, no key' },
  { id: 'gemini',     nm: 'Google Gemini', desc: 'Gemini models' },
  { id: 'azure',      nm: 'Azure OpenAI', desc: 'Your own deployment' },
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
  { id: 'freeform',     nm: 'Freeform',     ex: 'Render diff hunks lazily' },
];

// Module-level so Settings can guard leaving the AI tab (tab switch, Done, close) while the form holds unsaved changes.
const [aiFormDirty, setAiFormDirty] = createSignal(false);
/** The tab's Save, drawn in the Settings footer so it stays in view; null while the form is not mounted. */
export interface AiFormActions { save: () => void; disabled: boolean; saving: boolean; why: string | null }
const [aiFormActions, setAiFormActions] = createSignal<AiFormActions | null>(null);
export { aiFormDirty, aiFormActions };

interface AISettingsData {
  provider: string;
  model: string;
  base_url: string | null;
  template: string;
  has_key: boolean;
  api_version?: string | null;
}

/** The AI provider form, inline in Settings › AI: provider, model, template, styles and limits, saved together. */
export function AISettingsForm() {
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
  const [keyError, setKeyError] = createSignal<string | null>(null);
  const [baseUrl, setBaseUrl] = createSignal('');
  const [apiVersion, setApiVersion] = createSignal('');
  // The base URL the model list was read from: follows the field once it is committed (blur / Enter).
  const [listBaseUrl, setListBaseUrl] = createSignal('');
  const [listRefresh, setListRefresh] = createSignal(0);
  let modelInput: HTMLInputElement | undefined;
  let keyInput: HTMLInputElement | undefined;
  let saveStyles: (() => Promise<boolean>) | undefined;
  const [stylesDirty, setStylesDirty] = createSignal(false);

  // Populate from loaded config
  createResource(() => saved(), (data) => {
    if (!data) return;
    const p = (PROVIDERS.some(x => x.id === data.provider) ? data.provider : 'openrouter') as ProviderId;
    setProvider(p);
    // A missing or unknown template left the radio group with no value; the save sends what is shown.
    setTemplate(TEMPLATES.some(t => t.id === data.template) ? data.template : 'conventional');
    setBaseUrl(data.base_url ?? '');
    setListBaseUrl(data.base_url ?? '');
    setApiVersion(data.api_version ?? '');
    setModel(data.model);
  });

  // Compared with the values the form was populated with (unknown provider / template normalised), so a fresh load is clean.
  const dirty = () => {
    const d = saved();
    if (!d || saved.loading) return false;
    const p = PROVIDERS.some(x => x.id === d.provider) ? d.provider : 'openrouter';
    const t = TEMPLATES.some(x => x.id === d.template) ? d.template : 'conventional';
    return provider() !== p || model() !== d.model || !!apiKey().trim() || baseUrl().trim() !== (d.base_url ?? '')
      || template() !== t || apiVersion().trim() !== (d.api_version ?? '') || stylesDirty();
  };
  createEffect(() => setAiFormDirty(dirty()));
  onCleanup(() => setAiFormDirty(false));

  const freeCount = () => modelList()?.models.filter(m => m.free).length ?? 0;
  const currentProvider = () => PROVIDERS.find(p => p.id === provider())!;

  const effectiveBaseUrl = () => baseUrl().trim() || null;
  // The saved key belongs to the saved provider only.
  const keySaved = () => !!saved()?.has_key && saved()?.provider === provider();
  const needsKey = () => provider() !== 'ollama';
  const isAzure = () => provider() === 'azure';
  // A link in the key's hint row: a bordered button beside the field weighed as much as the field itself.
  const keyLink = () => (
    <button class="link-btn" type="button" onClick={() => void openExternal(TOKEN_URLS[provider()])}>
      Create a key on {new URL(TOKEN_URLS[provider()]).host} {Icon.external(11)}
    </button>
  );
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

  let endpointInput: HTMLInputElement | undefined;
  const endpointMissing = () => isAzure() && testOk() === false && !baseUrl().trim();

  // A result describes the values that were tested: editing one of them makes it stale.
  const clearTest = () => { setTestMsg(''); setTestOk(null); };

  // Tests what is typed in the form (unsaved key / model / URL), not only the stored config.
  const testConnection = async () => {
    if (isAzure() && !baseUrl().trim()) {
      // The field shows its own error; repeating it in the footer said the same thing twice.
      setTestOk(false); setTestMsg('');
      // The footer message is far from the field at small sizes: bring the flagged field into view.
      endpointInput?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (!model().trim()) { setTestOk(false); setTestMsg(isAzure() ? 'Enter a deployment name' : 'Enter a model name'); return; }
    setTesting(true);
    setTestOk(null);
    setKeyError(null);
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
      setTestMsg(`${currentProvider().nm} reachable · ${Date.now() - start}ms`);
    } catch (e) {
      const raw = errorMessage(e, 'Connection failed');
      const msg = friendlyAiError(raw);
      setTestOk(false);
      // A rejected key is the key field's error: shown under it and marking it, not only in the footer.
      // The footer still says what happened, and the key field (possibly scrolled away under the sticky bar) comes into view.
      if (needsKey() && /\b40[13]\b/.test(raw)) {
        setKeyError(msg);
        setTestMsg('Key rejected');
        keyInput?.scrollIntoView({ block: 'nearest' });
      }
      else setTestMsg(msg);
    } finally {
      setTesting(false);
    }
  };

  const saveBlock = () => {
    if (saving()) return 'Saving…';
    if (loadError()) return 'Settings could not be loaded: reopen this tab to retry';
    if (isAzure() && !baseUrl().trim()) return 'Enter your Azure resource endpoint to save';
    if (needsKey() && !keySaved() && !apiKey().trim()) return `Enter your ${currentProvider().nm} API key to save`;
    return null;
  };
  // A disabled Save says why: blocked, or nothing to save. When it can save, the slot says there is something to save.
  // Not while the endpoint field shows its own error: the same sentence twice, a few lines apart.
  const saveWhy = () => (endpointMissing() ? null : saveBlock() ?? (dirty() ? 'Unsaved changes' : null));

  const handleSave = async () => {
    const m = model().trim();
    if (!m) { showToast(isAzure() ? 'Enter a deployment name' : 'Enter a model name', 'error'); return; }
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
      toastError(e, 'Could not save the AI settings');
    } finally {
      setSaving(false);
    }
  };
  createEffect(() => setAiFormActions({
    save: () => void handleSave(),
    disabled: !dirty() || !!saveBlock() || saving(),
    saving: saving(),
    why: saving() ? null : saveWhy(),
  }));
  onCleanup(() => setAiFormActions(null));

  return (
      <div class="settings-section ai-settings-body">
        <Show when={loadError()}>
          <div class="ai-load-error" role="alert">Could not load the saved AI settings: {loadError()}</div>
        </Show>

        <h3 class="settings-section-title" id="ai-provider-label">Provider</h3>
        <div class="modal-form">
          <div class="ai-provider-grid" role="radiogroup" aria-labelledby="ai-provider-label" onKeyDown={onRadioKey}>
            <For each={[...PROVIDERS]}>{(p, i) => (
              <div
                class="ai-provider-card"
                classList={{ active: provider() === p.id }}
                role="radio"
                aria-checked={provider() === p.id}
                tabindex={provider() === p.id || (i() === 0 && !PROVIDERS.some(x => x.id === provider())) ? 0 : -1}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }}
                onClick={() => {
                  const own = saved()?.provider === p.id;
                  setProvider(p.id);
                  setModel(own ? saved()!.model : defaultModel(p.id));
                  setBaseUrl(own ? saved()?.base_url ?? '' : '');
                  setListBaseUrl(own ? saved()?.base_url ?? '' : '');
                  setApiVersion(own ? saved()?.api_version ?? '' : '');
                  setTestMsg(''); setTestOk(null); setKeyError(null);
                }}
              >
                <span class="provider-card-name">{p.nm}</span>
                <span class="provider-card-count">{p.desc}</span>
                <Show when={provider() === p.id}><span class="provider-card-check" aria-hidden="true">{Icon.check(14)}</span></Show>
              </div>
            )}</For>
          </div>
        </div>

        {/* API key */}
        <Show when={provider() !== 'ollama'}>
          <div class="modal-form">
            <label class="form-label" for="ai-api-key">API key</label>
            <div class="lc-row">
              {/* No mono: the value shows as dots, and the placeholder is prose. */}
              <input
                id="ai-api-key"
                ref={keyInput}
                class="form-input lc-grow"
                classList={{ invalid: !!keyError() }}
                type="password"
                placeholder={keySaved() ? 'Paste a new key to replace the saved one' : 'Paste your API key'}
                aria-invalid={!!keyError()}
                aria-describedby={keyError() ? 'ai-key-error' : 'ai-key-status'}
                value={apiKey()}
                onInput={e => { setApiKey(e.currentTarget.value); setKeyError(null); clearTest(); }}
              />
            </div>
            <Show when={keyError()}>
              {(err) => <span class="form-error" id="ai-key-error" role="alert">{err()}</span>}
            </Show>
            {/* "A key is saved" only while nothing contradicts it: beside a rejected key it read as "your key is fine". */}
            <Show when={keySaved() && !keyError()}>
              <div class="ai-key-status ok" id="ai-key-status"><span class="ai-status-icon" aria-hidden="true">{Icon.check(12)}</span>A key is saved in the OS keychain. Leave the field empty to keep it.</div>
            </Show>
            <Show when={!keySaved()}>
              <div class="ai-key-status" id="ai-key-status">Stored in the OS keychain, never logged.</div>
            </Show>
            {/* Its own row: shown with a rejected key too, the moment a new one is needed. */}
            <div class="ai-key-status">{keyLink()}</div>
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
          <label class="form-label" for="ai-base-url">
            {isAzure() ? 'Resource endpoint' : 'Base URL'}
          </label>
          <input
            id="ai-base-url"
            ref={endpointInput}
            class="form-input mono"
            classList={{ invalid: endpointMissing() }}
            aria-invalid={endpointMissing()}
            aria-describedby={endpointMissing() ? 'ai-endpoint-error' : undefined}
            placeholder={isAzure()
              ? 'https://my-resource.openai.azure.com'
              : DEFAULT_BASE_URL[provider()] ?? 'Default endpoint'}
            value={baseUrl()}
            onInput={e => { setBaseUrl(e.currentTarget.value); clearTest(); }}
            onChange={e => setListBaseUrl(e.currentTarget.value)}
          />
          <Show when={endpointMissing()}>
            <span class="form-error" id="ai-endpoint-error" role="alert">Enter the resource endpoint of your Azure OpenAI deployment.</span>
          </Show>
          <Show when={!isAzure() && !DEFAULT_BASE_URL[provider()]}>
            <div class="ai-note">Optional: a proxy or self-hosted endpoint, such as https://proxy.example.com/v1.</div>
          </Show>
          <Show when={provider() === 'ollama'}>
            <div class="ai-note">Ollama runs locally and needs no API key.</div>
          </Show>
        </div>

        <Show when={isAzure()}>
          <div class="modal-form">
            <label class="form-label" for="ai-azure-api-version">API version</label>
            <input
              id="ai-azure-api-version"
              class="form-input mono"
              placeholder="Default version"
              value={apiVersion()}
              onInput={e => { setApiVersion(e.currentTarget.value); clearTest(); }}
            />
            <div class="ai-note">Optional, e.g. 2024-10-21. Requests go to <code>{'{endpoint}'}/openai/deployments/{'{deployment}'}/chat/completions</code> with the key in an <code>api-key</code> header.</div>
          </div>
        </Show>

        {/* Azure deployments are named by the user: there is no model list to count or refresh, and the name is one field like the endpoint. */}
        <Show when={!isAzure()}>
        <div class="lc-row model-label-row">
            <h3 class="settings-section-title" id="ai-model-label">Model</h3>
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
                data-tip="Read the provider's model list again"
              >
                Refresh list
              </button>
        </div>
        </Show>
        <div class="modal-form">
          <Show when={!isAzure()} fallback={<>
            <label class="form-label" for="ai-azure-deployment">Deployment name</label>
            <input id="ai-azure-deployment" class="form-input mono" placeholder="my-gpt-4o-deployment" value={model()}
              aria-describedby="ai-azure-deployment-hint" onInput={e => { setModel(e.currentTarget.value); clearTest(); }} />
            <div class="ai-note" id="ai-azure-deployment-hint">The name you gave the deployment in Azure.</div>
          </>}>
          <ModelCombobox
            provider={provider()}
            value={model()}
            models={modelList()?.models ?? []}
            onChange={(m) => { setModel(m); clearTest(); }}
            labelledBy="ai-model-label"
            ref={el => { modelInput = el; }}
          />
          </Show>
          <Show when={models.error && !isAzure()}>
            <div class="ai-note" role="alert">Could not read the model list: {errorMessage(models.error, 'unknown error')}. Any model id can still be typed.</div>
          </Show>
          <Show when={modelList()?.source === 'fallback' && !isAzure()}>
            <div class="ai-note" role="status">
              Live list unavailable{modelList()?.error ? `: ${modelList()!.error}` : ''}.{' '}
              {modelList()!.models.length
                ? 'Showing a short built-in list; any model id can still be typed.'
                : 'Type a model id, or enter the API key and press Refresh list.'}
            </div>
          </Show>
          <Show when={unknownSavedModel() && !isAzure()}>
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

        <h3 class="settings-section-title" id="ai-template-label">Commit message template</h3>
        <div class="modal-form">
          <div class="ai-template-grid" role="radiogroup" aria-labelledby="ai-template-label" onKeyDown={onRadioKey}>
            <For each={TEMPLATES}>{(t, i) => (
              <div
                class="ai-provider-card"
                classList={{ active: template() === t.id }}
                role="radio"
                aria-checked={template() === t.id}
                tabindex={template() === t.id || (i() === 0 && !TEMPLATES.some(x => x.id === template())) ? 0 : -1}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } }}
                onClick={() => setTemplate(t.id)}
              >
                <span class="provider-card-name">{t.nm}</span>
                <span class="provider-card-count mono">{t.ex}</span>
                <Show when={template() === t.id}><span class="provider-card-check" aria-hidden="true">{Icon.check(14)}</span></Show>
              </div>
            )}</For>
          </div>
        </div>

        <AIStyleSettings onReady={api => { saveStyles = api.save; }} onDirty={setStylesDirty} />

        {/* One Save for the whole tab, in the Settings footer: the styles are saved with the provider, so a second Save would split one form. */}
        <div class="lc-row ai-settings-actions">
          <button class="btn-secondary" onClick={testConnection} disabled={testing()}>
            {testing() ? 'Testing…' : 'Test connection'}
          </button>
          {/* Truncated to one line: the tooltip keeps a long provider error readable. */}
          <span class="ai-test-msg" role="status" data-tip={testMsg() || undefined} classList={{ ok: testOk() === true, fail: testOk() === false }}>
            <Show when={testMsg() && testOk() !== null}><span class="ai-status-icon" aria-hidden="true">{testOk() ? Icon.check(12) : Icon.cross(12)}</span></Show>
            {testMsg()}
          </span>
        </div>
      </div>
  );
}
