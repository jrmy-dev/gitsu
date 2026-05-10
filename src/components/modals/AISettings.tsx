import type { JSX } from 'solid-js';
import { createSignal, For, Show } from 'solid-js';
import { Icon } from '../../icons';

const PROVIDERS = [
  { id: 'anthropic', nm: 'Anthropic',    desc: 'Claude Sonnet · Haiku' },
  { id: 'openai',    nm: 'OpenAI',       desc: 'GPT-4o · GPT-4 Turbo' },
  { id: 'openrouter',nm: 'OpenRouter',   desc: '300+ models · BYO key' },
  { id: 'ollama',    nm: 'Ollama',       desc: 'local · llama3 · mistral' },
] as const;

const MODELS: Record<string, string[]> = {
  anthropic:  ['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-4-7'],
  openai:     ['gpt-4o', 'gpt-4o-mini'],
  openrouter: ['anthropic/claude-sonnet', 'openai/gpt-4o'],
  ollama:     ['llama3:8b', 'mistral:7b'],
};

const TEMPLATES = [
  { id: 'conventional', nm: 'Conventional', ex: 'feat(diff): virtualize hunks' },
  { id: 'gitmoji',      nm: 'Gitmoji',      ex: 'Virtualize diff hunks' },
  { id: 'freeform',     nm: 'Freeform',     ex: 'Make diffs blazing fast' },
];

export function AISettings(props: { onClose: () => void }): JSX.Element {
  const [provider, setProvider] = createSignal<string>('anthropic');
  const [template, setTemplate] = createSignal<string>('conventional');

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: "720px", "max-height": "86vh" }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>Settings · AI</h2>
            <div class="sub">commit-message generation</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>
        <div class="body" style={{ display: "flex", "flex-direction": "column", gap: "18px" }}>
          <div class="field">
            <label>Provider</label>
            <div class="provider-grid">
              <For each={[...PROVIDERS]}>{(p) => (
                <div
                  class={`provider-card${provider() === p.id ? ' active' : ''}`}
                  onClick={() => setProvider(p.id)}
                >
                  <div class="nm">{p.nm}</div>
                  <div class="desc">{p.desc}</div>
                </div>
              )}</For>
            </div>
          </div>
          <Show when={provider() !== 'ollama'}>
            <div class="field">
              <label>API key</label>
              <div style={{ display: "flex", gap: "6px" }}>
                <input class="input mono" type="password" placeholder="sk-…" style={{ flex: "1" }}/>
                <button class="btn">Reveal</button>
              </div>
              <div class="hint">Stored in OS keychain — never logged.</div>
            </div>
          </Show>
          <div class="field">
            <label>Model</label>
            <select class="select">
              <For each={MODELS[provider()] ?? []}>{m => <option>{m}</option>}</For>
            </select>
          </div>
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
          <button class="btn primary" onClick={props.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
