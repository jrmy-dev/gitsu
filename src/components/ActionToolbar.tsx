import { createSignal, Show, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, activeRepoId, refreshRepoStatus } from '../stores/repoStore';
import { openModal, terminalOpen, setTerminalOpen, prPanelOpen, setPrPanelOpen } from '../stores/appStore';
import { showToast } from './Toast';

interface ToolbarBtnProps {
  icon: JSX.Element;
  label: string;
  kbd?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

function ToolbarBtn(props: ToolbarBtnProps) {
  const [showTip, setShowTip] = createSignal(false);
  let timer: ReturnType<typeof setTimeout>;

  onCleanup(() => clearTimeout(timer));

  return (
    <div class="toolbar-btn-wrap" style="position:relative">
      <button
        class="toolbar-btn"
        classList={{ active: !!props.active, disabled: !!props.disabled }}
        data-active={props.active ? 'true' : undefined}
        disabled={props.disabled}
        onClick={props.onClick}
        onMouseEnter={() => { timer = setTimeout(() => setShowTip(true), 400); }}
        onMouseLeave={() => { clearTimeout(timer); setShowTip(false); }}
        aria-label={props.label}
      >
        {props.icon}
      </button>
      <Show when={showTip()}>
        <div class="toolbar-tooltip">
          <span>{props.label}</span>
          <Show when={props.kbd}>
            <span class="tooltip-kbd">{props.kbd}</span>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function ToolbarDivider() {
  return <div class="toolbar-divider" />;
}

export function ActionToolbar() {
  const branch = () => getActiveRepo()?.branch ?? 'main';

  return (
    <div class="toolbar">
      {/* Group 1: Branch pill */}
      <button class="branch-pill" onClick={() => openModal('new-branch')}>
        <span class="branch-dot" />
        {ico(<><circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/><path d="M4 5v6M4 9c0-3 8-2 8-4"/></>)}
        <span class="branch-name">{branch()}</span>
        {ico(<path d="m4 6 4 4 4-4"/>)}
      </button>

      <ToolbarDivider />

      {/* Group 2: History */}
      <ToolbarBtn icon={<IconUndo />}  label="Undo"  kbd="⌘Z" />
      <ToolbarBtn icon={<IconRedo />}  label="Redo"  kbd="⌘⇧Z" />

      <ToolbarDivider />

      {/* Group 3: Sync */}
      <ToolbarBtn icon={<IconFetch />} label="Fetch"  kbd="⌘⇧F" disabled={!getActiveRepo()} onClick={async () => {
        const id = activeRepoId();
        try { await invoke('cmd_fetch', { repoId: id }); if (id) await refreshRepoStatus(id); showToast('Fetched', 'success'); }
        catch (e: any) { showToast(e?.message ?? 'Fetch failed', 'error'); }
      }} />
      <ToolbarBtn icon={<IconPull />}  label="Pull"   kbd="⌘⇧P" disabled={!getActiveRepo()} onClick={async () => {
        const id = activeRepoId();
        try { await invoke('cmd_pull', { repoId: id }); if (id) await refreshRepoStatus(id); showToast('Pulled', 'success'); }
        catch (e: any) { showToast(e?.message ?? 'Pull failed', 'error'); }
      }} />
      <ToolbarBtn icon={<IconPush />}  label="Push"   kbd="⌘⇧U" disabled={!getActiveRepo()} onClick={async () => {
        const id = activeRepoId();
        try { await invoke('cmd_push', { repoId: id }); if (id) await refreshRepoStatus(id); showToast('Pushed', 'success'); }
        catch (e: any) { showToast(e?.message ?? 'Push failed', 'error'); }
      }} />

      <ToolbarDivider />

      {/* Group 4: Branch ops */}
      <ToolbarBtn icon={<IconBranch />}  label="New branch"         kbd="⌘B"  onClick={() => openModal('new-branch')} />
      <ToolbarBtn icon={<IconMerge />}   label="Merge"                         onClick={() => openModal('merge')} />
      <ToolbarBtn icon={<IconRebase />}  label="Interactive rebase"            onClick={() => openModal('rebase')} />
      <ToolbarBtn icon={<IconCherry />}  label="Cherry-pick"                   onClick={() => openModal('cherry-pick')} />

      <ToolbarDivider />

      {/* Group 5: Working tree */}
      <ToolbarBtn icon={<IconStash />}  label="Stash"  onClick={() => openModal('stash')} />
      <ToolbarBtn icon={<IconTag />}    label="Tag"    onClick={() => openModal('new-tag')} />
      <ToolbarBtn icon={<IconBisect />} label="Bisect" onClick={() => openModal('bisect')} />

      <ToolbarDivider />

      {/* Group 6: Conflicts */}
      <ToolbarBtn icon={<IconConflict />} label="Resolve conflicts" onClick={() => openModal('conflicts')} />

      {/* Spacer */}
      <div style="flex:1" />

      {/* Group 7: Right cluster */}
      <ToolbarBtn icon={<IconSparkle />}  label="Ask AI"        kbd="⌘P"  onClick={() => openModal('search')} />
      <ToolbarBtn icon={<IconGlobe />}    label="Pull Requests"            active={prPanelOpen()} onClick={() => setPrPanelOpen(v => !v)} />
      <ToolbarBtn icon={<IconTerminal />} label="Terminal"      kbd="⌘`"  active={terminalOpen()} onClick={() => setTerminalOpen(v => !v)} />
      <ToolbarBtn icon={<IconFolder />}   label="Open repo"     kbd="⌘O"  onClick={() => openModal('repo-picker')} />
    </div>
  );
}

// ── Icon helpers — exact paths from design handoff icons.jsx ──────────────
// All icons: 16×16 viewBox, stroke-width 1.6, round caps+joins

const ico = (paths: JSX.Element) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    {paths}
  </svg>
);

const IconUndo     = () => ico(<path d="M4 7h6.5a3 3 0 0 1 0 6H5M4 7l3-3M4 7l3 3"/>);
const IconRedo     = () => ico(<path d="M12 7H5.5a3 3 0 0 0 0 6H11M12 7 9 4M12 7 9 10"/>);
const IconFetch    = () => ico(<><circle cx="8" cy="8" r="5"/><path d="m6.5 7.5 1.5 1.5 1.5-1.5M8 5v4"/></>);
const IconPull     = () => ico(<><path d="M8 2v8M5 7l3 3 3-3M3 13h10"/></>);
const IconPush     = () => ico(<><path d="M8 14V6M5 9l3-3 3 3M3 3h10"/></>);
const IconBranch   = () => ico(<><circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/><path d="M4 5v6M4 9c0-3 8-2 8-4"/></>);
const IconMerge    = () => ico(<><circle cx="4" cy="3.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><path d="M4 5v6M4 7c0 3 5 1 7 4"/></>);
const IconRebase   = () => ico(<><circle cx="4" cy="3" r="1.3"/><circle cx="4" cy="8" r="1.3"/><circle cx="4" cy="13" r="1.3"/><circle cx="12" cy="8" r="1.3"/><path d="M4 4.3v2.4M4 9.3v2.4M5.3 8H10.7"/></>);
const IconCherry   = () => ico(<><circle cx="5.5" cy="11" r="2.5"/><circle cx="11.5" cy="11" r="2.5"/><path d="M5.5 8.5C5.5 5 8 4 10 2.5M11.5 8.5C11.5 5 9 4 7 2.5"/></>);
const IconStash    = () => ico(<><path d="M2 5h12M3 9h10M4.5 13h7"/></>);
const IconTag      = () => ico(<path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5l-5.5 5.5L2 8.5Z M6 6a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z"/>);
const IconBisect   = () => ico(<path d="M2 3.5h12M4 7.5h8M6.5 11.5h3"/>);
const IconConflict = () => ico(<><path d="M8 2 14 13H2L8 2Z"/><path d="M8 6.5v3M8 11.5v.1"/></>);
const IconSparkle  = () => ico(<><path d="M8 2 9.4 6 13 7.4 9.4 8.8 8 13 6.6 8.8 3 7.4 6.6 6 Z"/></>);
const IconGlobe    = () => ico(<><circle cx="8" cy="8" r="6"/><path d="M2.5 8h11M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/></>);
const IconTerminal = () => ico(<><rect x="2" y="3" width="12" height="10" rx="1" stroke="currentColor"/><path d="m5 7 2 1.5L5 10M9 10.5h2.5"/></>);
const IconFolder   = () => ico(<path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z"/>);
