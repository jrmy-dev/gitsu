import type { JSX } from 'solid-js';
import { createSignal, For } from 'solid-js';
import { GitsuMark, Icon } from '../icons';

interface Tab {
  name: string;
  branch: string;
}

const TABS: Tab[] = [
  { name: 'gitsu/core', branch: 'feat/diff-virtualized' },
];

export function Titlebar(): JSX.Element {
  const [active, setActive] = createSignal(0);
  return (
    <div class="titlebar">
      <div class="app-icon"><GitsuMark size={18}/></div>
      <div class="tabs">
        <For each={TABS}>{(t, i) => (
          <div
            class={`tab${active() === i() ? ' active' : ''}`}
            onClick={() => setActive(i())}
          >
            {active() === i() && <span class="ico-dot"/>}
            <span class="name">{t.name}</span>
            <span class="x">{Icon.cross(10)}</span>
          </div>
        )}</For>
        <button class="tab-add" title="New tab">{Icon.plus(13)}</button>
      </div>
      <div class="right-cluster">
        <button class="icon-btn" title="Notifications">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 12V8a5 5 0 0110 0v4l1 1.5H2L3 12zM6 14a2 2 0 004 0"/>
          </svg>
          <span class="badge"/>
        </button>
        <button class="icon-btn" title="Settings">{Icon.settings(14)}</button>
      </div>
    </div>
  );
}
