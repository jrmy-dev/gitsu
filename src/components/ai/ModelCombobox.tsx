import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import { customCandidate, flatOptions, formatContext, groupModels, type ModelInfo } from '../../utils/aiModels';

interface ModelComboboxProps {
  provider: string;
  value: string;
  models: ModelInfo[];
  onChange: (id: string) => void;
  /** Id of the visible label, so the name matches it ("Deployment name" with Azure). */
  labelledBy?: string;
  ref?: (el: HTMLInputElement) => void;
}

let nextId = 0;

/** Searchable model picker: Auto / Free / All groups, and any typed id for unlisted models. */
export function ModelCombobox(props: ModelComboboxProps) {
  const listId = `model-list-${++nextId}`;
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [active, setActive] = createSignal(0);
  let listEl: HTMLDivElement | undefined;

  const groups = createMemo(() => groupModels(props.provider, props.models, query()));
  const options = createMemo(() => flatOptions(groups()));
  // Each option with its position in keyboard order.
  const view = createMemo(() => {
    let i = 0;
    return groups().map(g => ({ ...g, items: g.models.map(m => ({ m, i: i++ })) }));
  });
  const custom = () => customCandidate(query(), props.models);
  // The typed id comes last, after the listed matches.
  const count = () => options().length + (custom() ? 1 : 0);
  const optionId = (i: number) => `${listId}-${i}`;

  createEffect(on(query, () => setActive(0), { defer: true }));
  createEffect(on(active, (i) => {
    if (open()) listEl?.querySelector(`#${optionId(i)}`)?.scrollIntoView?.({ block: 'nearest' });
  }, { defer: true }));

  function show() {
    if (open()) return;
    setQuery('');
    const at = options().findIndex(m => m.id === props.value);
    setActive(Math.max(0, at));
    setOpen(true);
  }

  function choose(id: string) {
    props.onChange(id);
    setOpen(false);
    setQuery('');
  }

  function chooseActive() {
    const i = active();
    const listed = options()[i];
    if (listed) choose(listed.id);
    else if (custom()) choose(custom()!);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open()) { show(); return; }
      const n = count();
      if (n) setActive(i => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Home' && open()) {
      e.preventDefault(); setActive(0);
    } else if (e.key === 'End' && open()) {
      e.preventDefault(); setActive(Math.max(0, count() - 1));
    } else if (e.key === 'Enter' && open()) {
      e.preventDefault();
      chooseActive();
    } else if (e.key === 'Escape' && open()) {
      // Closes the list only, not the dialog around it.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setQuery('');
    }
  }

  return (
    <div class="model-combobox" onFocusOut={e => {
      if (open() && !e.currentTarget.contains(e.relatedTarget as Node | null)) { setOpen(false); setQuery(''); }
    }}>
      <input
        ref={el => props.ref?.(el)}
        class="form-input mono"
        role="combobox"
        aria-labelledby={props.labelledBy}
        aria-label={props.labelledBy ? undefined : 'Model'}
        aria-autocomplete="list"
        aria-expanded={open()}
        aria-controls={listId}
        aria-activedescendant={open() && count() ? optionId(active()) : undefined}
        placeholder={open() ? 'Search models or type a model id' : 'Choose a model'}
        value={open() ? query() : props.value}
        onFocus={show}
        onClick={show}
        onInput={e => { if (!open()) show(); setQuery(e.currentTarget.value); }}
        onKeyDown={onKeyDown}
        spellcheck={false}
        autocomplete="off"
      />
      <Show when={open()}>
        <div ref={listEl} id={listId} class="model-list" role="listbox" aria-label="Models">
          <For each={view()}>{(g) => (
            <div role="group" aria-labelledby={`${listId}-${g.id}`}>
              <div id={`${listId}-${g.id}`} class="model-group-label" role="presentation">{g.label}</div>
              <For each={g.items}>{({ m, i }) => {
                return (
                  <div
                    id={optionId(i)}
                    role="option"
                    class="model-option"
                    aria-selected={m.id === props.value}
                    classList={{ active: i === active(), current: m.id === props.value }}
                    onMouseDown={e => { e.preventDefault(); choose(m.id); }}
                    onMouseEnter={() => setActive(i)}
                  >
                    <span class="model-option-name">{g.id === 'auto' ? `Auto (${m.id})` : m.name}</span>
                    <Show when={g.id !== 'auto' && m.name !== m.id}>
                      <span class="model-option-id">{m.id}</span>
                    </Show>
                    <Show when={m.free}><span class="model-badge free">free</span></Show>
                    <Show when={formatContext(m.context_length)}>
                      <span class="model-badge" title={`${m.context_length?.toLocaleString()} tokens of context`}>{formatContext(m.context_length)}</span>
                    </Show>
                  </div>
                );
              }}</For>
            </div>
          )}</For>
          <Show when={custom()}>
            <div
              id={optionId(options().length)}
              role="option"
              class="model-option"
              aria-selected={false}
              classList={{ active: active() === options().length }}
              onMouseDown={e => { e.preventDefault(); choose(custom()!); }}
              onMouseEnter={() => setActive(options().length)}
            >
              <span class="model-option-name">Use custom id “{custom()}”</span>
            </div>
          </Show>
          <Show when={!count()}>
            <div class="model-empty">No model matches.</div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
