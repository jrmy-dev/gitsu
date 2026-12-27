import { For, Show, createMemo, createSignal, createUniqueId, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import { invoke } from '@tauri-apps/api/core';
import type { BranchInfo } from '../types';
import { getActiveRepo } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { checkoutWithStashOffer } from '../gitActions';
import { checkoutRemoteBranch } from '../utils/refActions';
import { errorMessage } from '../utils/errorHandler';
import { matchesFilter } from '../utils/shellUtils';
import { nextIndex } from '../utils/a11y';
import { branchLabel } from '../utils/refNames';
import { activeOperationLabel } from '../stores/operationState';
import { Icon } from '../icons';

type Entry =
  | { kind: 'new' }
  | { kind: 'branch'; branch: BranchInfo };

/** Builds the dropdown rows: "New branch…" first, then local branches, then remote ones. */
export function branchEntries(branches: BranchInfo[], query: string): Entry[] {
  const q = query.trim();
  const keep = (b: BranchInfo) => matchesFilter(b.name, q) && !b.name.endsWith('/HEAD');
  const local = branches.filter(b => b.is_local && keep(b));
  const remote = branches.filter(b => !b.is_local && keep(b));
  return [{ kind: 'new' }, ...local.map(b => ({ kind: 'branch' as const, branch: b })), ...remote.map(b => ({ kind: 'branch' as const, branch: b }))];
}

/**
 * Checks out `b`. A remote branch goes through its local counterpart; when they differ the
 * user chooses how to reconcile them.
 */
export async function checkoutBranch(repoId: string, b: BranchInfo, all: BranchInfo[]): Promise<boolean> {
  if (!b.is_local) return checkoutRemoteBranch(repoId, b.name, all.filter(x => x.is_local).map(x => x.name));
  return checkoutWithStashOffer(repoId, b.name);
}

/** Toolbar branch pill: a filterable checkout dropdown. */
export function BranchSwitcher() {
  const repo = () => getActiveRepo();
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [branches, setBranches] = createSignal<BranchInfo[]>([]);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [active, setActive] = createSignal(0);
  const [pos, setPos] = createSignal({ left: 0, top: 0 });
  const listId = createUniqueId();
  let pillEl!: HTMLButtonElement;
  let inputEl: HTMLInputElement | undefined;
  let listEl: HTMLDivElement | undefined;

  const entries = createMemo(() => branchEntries(branches(), query()));
  const optionId = (i: number) => `${listId}-${i}`;

  async function show() {
    const id = repo()?.id;
    if (!id) return;
    const r = pillEl.getBoundingClientRect();
    setPos({ left: r.left, top: r.bottom + 6 });
    setQuery('');
    setActive(0);
    setLoadError(null);
    setOpen(true);
    queueMicrotask(() => inputEl?.focus());
    try {
      const list = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: id });
      if (repo()?.id === id) setBranches(list);
    } catch (e) {
      setLoadError(errorMessage(e, 'Could not list branches'));
    }
  }

  function hide(restoreFocus = true) {
    setOpen(false);
    if (restoreFocus) pillEl?.focus({ preventScroll: true });
  }

  async function pick(entry: Entry | undefined) {
    if (!entry) return;
    // The typed filter becomes the new branch's name: a miss in the list is usually the branch to create.
    if (entry.kind === 'new') { hide(false); openModal('new-branch', { name: query().trim() || undefined }); return; }
    const b = entry.branch;
    if (b.is_head) { hide(); return; }
    const id = repo()?.id;
    if (!id) return;
    hide();
    await checkoutBranch(id, b, branches());
  }

  function scrollActiveIntoView() {
    listEl?.querySelector<HTMLElement>(`#${CSS.escape(optionId(active()))}`)?.scrollIntoView({ block: 'nearest' });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); return; }
    if (e.key === 'Tab') { hide(false); return; }
    if (e.key === 'Enter') { e.preventDefault(); void pick(entries()[active()]); return; }
    // Home/End stay with the text field.
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const idx = nextIndex(active(), entries().length, e.key);
    if (idx < 0) return;
    e.preventDefault();
    setActive(idx);
    scrollActiveIntoView();
  }

  // Close when the window loses focus or is resized (the popover is fixed-positioned).
  const onBlurWin = () => { if (open()) hide(false); };
  window.addEventListener('blur', onBlurWin);
  window.addEventListener('resize', onBlurWin);
  onCleanup(() => { window.removeEventListener('blur', onBlurWin); window.removeEventListener('resize', onBlurWin); });

  const firstRemote = () => entries().findIndex(en => en.kind === 'branch' && !en.branch.is_local);
  const firstLocal = () => entries().findIndex(en => en.kind === 'branch' && en.branch.is_local);

  // A missing folder has no branch to show or switch: the tab pill and the main view already say it.
  return (
    <Show when={!repo()?.missing}>
      <button
        ref={pillEl}
        class="branch-pill"
        disabled={!repo()}
        aria-haspopup="listbox"
        aria-expanded={open()}
        title="Switch branch"
        onClick={() => (open() ? hide() : void show())}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open()) { e.preventDefault(); void show(); } }}
      >
        <span class="branch-dot" />
        {Icon.branch(15)}
        <span class="branch-name">{branchLabel(repo()?.branch, activeOperationLabel())}</span>
        {Icon.chev(12)}
      </button>
      <Show when={open()}>
        <Portal>
          <div class="bsw-backdrop" onMouseDown={() => hide(false)} />
          <div class="bsw-pop" style={{ left: `${pos().left}px`, top: `${pos().top}px` }} onKeyDown={onKeyDown}>
            <div class="bsw-search">
              {Icon.search(12)}
              <input
                ref={inputEl}
                class="bsw-input"
                placeholder="Filter branches…"
                aria-label="Filter branches"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={optionId(active())}
                value={query()}
                onInput={(e) => { setQuery(e.currentTarget.value); setActive(entries().length > 1 ? 1 : 0); }}
              />
            </div>
            <div class="bsw-list" id={listId} role="listbox" aria-label="Branches" ref={listEl}>
              <For each={entries()}>
                {(entry, i) => (
                  <>
                    <Show when={i() === firstLocal()}><div class="bsw-group" role="presentation">Local</div></Show>
                    <Show when={i() === firstRemote()}><div class="bsw-group" role="presentation">Remote</div></Show>
                    <div
                      id={optionId(i())}
                      class="bsw-item"
                      role="option"
                      aria-selected={active() === i()}
                      aria-current={entry.kind === 'branch' && entry.branch.is_head ? 'true' : undefined}
                      classList={{ active: active() === i(), current: entry.kind === 'branch' && entry.branch.is_head, 'bsw-new': entry.kind === 'new' }}
                      onMouseMove={() => setActive(i())}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void pick(entry)}
                    >
                      <Show when={entry.kind === 'branch' ? entry.branch : null} fallback={
                        <>
                          <span class="bsw-ico">{Icon.plus(12)}</span>
                          <span class="bsw-name">{query().trim() ? <>Create branch <span class="mono">“{query().trim()}”</span>…</> : 'New branch…'}</span>
                        </>
                      }>
                        {(b) => (
                          <>
                            <span class="bsw-ico">{b().is_head ? Icon.check(12) : b().is_local ? Icon.branch(13) : Icon.cloud(13)}</span>
                            <span class="bsw-name mono">{b().name}</span>
                          </>
                        )}
                      </Show>
                    </div>
                  </>
                )}
              </For>
              <Show when={loadError()}>
                <div class="bsw-empty" role="alert">{loadError()}</div>
              </Show>
              <Show when={!loadError() && branches().length > 0 && entries().length === 1}>
                <div class="bsw-empty">No branch matches “{query()}”</div>
              </Show>
            </div>
          </div>
        </Portal>
      </Show>
    </Show>
  );
}
