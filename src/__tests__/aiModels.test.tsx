import { describe, it, expect, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { AUTO_MODEL, customCandidate, defaultModel, flatOptions, formatContext, groupModels, type ModelInfo } from '../utils/aiModels';
import { ModelCombobox } from '../components/ai/ModelCombobox';

const m = (id: string, name: string, free = false, context_length: number | null = null): ModelInfo => ({ id, name, free, context_length });

const OPENROUTER: ModelInfo[] = [
  m('openrouter/auto', 'Auto Router', false, 2_000_000),
  m('qwen/qwen3-coder:free', 'Qwen: Qwen3 Coder (free)', true, 262_144),
  m('openai/gpt-5-mini', 'OpenAI: GPT-5 Mini', false, 400_000),
  m('google/gemma-4-31b-it:free', 'Google: Gemma 4 31B (free)', true, 262_144),
  m('openrouter/free', 'Free Models Router', true, 200_000),
];

describe('model groups', () => {
  it('puts Auto first, then free models by name, then every model in provider order', () => {
    const groups = groupModels('openrouter', OPENROUTER, '');
    expect(groups.map(g => g.id)).toEqual(['auto', 'free', 'all']);
    expect(groups[0].models.map(x => x.id)).toEqual([AUTO_MODEL]);
    expect(groups[1].models.map(x => x.name)).toEqual(['Free Models Router', 'Google: Gemma 4 31B (free)', 'Qwen: Qwen3 Coder (free)']);
    expect(groups[2].models.map(x => x.id)).toEqual(['qwen/qwen3-coder:free', 'openai/gpt-5-mini', 'google/gemma-4-31b-it:free', 'openrouter/free']);
  });

  it('always offers Auto on OpenRouter, even when the list is empty', () => {
    expect(groupModels('openrouter', [], '').map(g => g.id)).toEqual(['auto']);
    expect(groupModels('anthropic', [], '')).toEqual([]);
  });

  it('filters by every word of the query against id and name', () => {
    const groups = groupModels('openrouter', OPENROUTER, 'gemma free');
    expect(flatOptions(groups).map(x => x.id)).toEqual(['google/gemma-4-31b-it:free', 'google/gemma-4-31b-it:free']);
    expect(groupModels('openrouter', OPENROUTER, 'auto').map(g => g.id)).toEqual(['auto']);
    expect(groupModels('openrouter', OPENROUTER, 'GPT-5').map(g => g.id)).toEqual(['all']);
    expect(groupModels('openrouter', OPENROUTER, 'nothing-like-this')).toEqual([]);
  });

  it('has no Auto or Free group for providers without them', () => {
    const groups = groupModels('anthropic', [m('claude-sonnet-5-5', 'Claude Sonnet 5.5')], '');
    expect(groups.map(g => g.id)).toEqual(['all']);
  });

  it('offers a typed id that is not listed', () => {
    expect(customCandidate('vendor/new-model', OPENROUTER)).toBe('vendor/new-model');
    expect(customCandidate('openai/gpt-5-mini', OPENROUTER)).toBeNull();
    expect(customCandidate('two words', OPENROUTER)).toBeNull();
    expect(customCandidate('  ', OPENROUTER)).toBeNull();
  });

  it('defaults OpenRouter to the auto router', () => {
    expect(defaultModel('openrouter')).toBe('openrouter/auto');
    expect(defaultModel('ollama')).toBe('');
  });

  it('formats context lengths', () => {
    expect(formatContext(262_144)).toBe('262K');
    expect(formatContext(1_048_576)).toBe('1M');
    expect(formatContext(2_000_000)).toBe('2M');
    expect(formatContext(null)).toBe('');
  });
});

describe('ModelCombobox', () => {
  let dispose: (() => void) | undefined;
  afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; });

  function mount(initial = AUTO_MODEL) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const [value, setValue] = createSignal(initial);
    dispose = render(() => <ModelCombobox provider="openrouter" value={value()} models={OPENROUTER} onChange={setValue} />, host);
    const input = host.querySelector('input')!;
    const key = (k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const type = (text: string) => { input.value = text; input.dispatchEvent(new InputEvent('input', { bubbles: true })); };
    return { host, input, key, type, value };
  }

  it('opens with the groups and picks with the keyboard', () => {
    const { host, input, key, value } = mount();
    input.dispatchEvent(new FocusEvent('focus'));
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const labels = [...host.querySelectorAll('.model-group-label')].map(e => e.textContent);
    expect(labels).toEqual(['Auto', 'Free models', 'All models']);
    expect(host.querySelector('.model-option')!.textContent).toContain('Auto (openrouter/auto)');
    expect(host.querySelectorAll('.model-badge.free').length).toBeGreaterThan(0);
    key('ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toMatch(/-1$/);
    key('Enter');
    expect(value()).toBe('openrouter/free');
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('filters while typing and accepts an unlisted id', () => {
    const { host, input, key, type, value } = mount();
    input.dispatchEvent(new FocusEvent('focus'));
    type('qwen3');
    const options = [...host.querySelectorAll('[role="option"]')].map(e => e.textContent ?? '');
    expect(options.every(o => o.includes('Qwen3') || o.includes('qwen3'))).toBe(true);
    type('acme/brand-new');
    expect(host.querySelector('[role="option"]')!.textContent).toContain('Use custom id “acme/brand-new”');
    key('Enter');
    expect(value()).toBe('acme/brand-new');
  });

  it('closes on Escape without changing the model or the dialog', () => {
    const { input, key, value } = mount('openai/gpt-5-mini');
    input.dispatchEvent(new FocusEvent('focus'));
    // ModalFrame closes on a window-level Escape that nothing handled.
    let reachedDialog = false;
    const onKey = (e: KeyboardEvent) => { if (!e.defaultPrevented) reachedDialog = true; };
    window.addEventListener('keydown', onKey);
    key('Escape');
    window.removeEventListener('keydown', onKey);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(reachedDialog).toBe(false);
    expect(value()).toBe('openai/gpt-5-mini');
    expect(input.value).toBe('openai/gpt-5-mini');
  });
});
