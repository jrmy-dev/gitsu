// Agents panel: the repository's worktrees as cards (branch, changes, ahead/behind, last
// commit, pull request, agent status) and "New agent session" (worktree + setup
// commands + coding agent in a terminal session).
import { createEffect, createResource, createSignal, For, Index, onCleanup, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import '../styles/terminal.css';
import { appSettings, openModal } from '../stores/appStore';
import { getActiveRepo, notifyRepoChanged, openRepo, repoVersion } from '../stores/repoStore';
import { createSession, terminalSessions, type TermSessionInfo } from '../stores/terminalStore';
import {
  agentStatuses, agentsScanning, CUSTOM_AGENT, detectedAgents as agents, preferredAgent, rescanAgents, revealSession,
  setAgentsPanelOpen, startAgentStatusFeed, startAgentSession,
} from '../stores/agentStore';
import { cardStatus, cardStatusLabel, cardStatusTone } from '../utils/agentStatus';
import { middleTruncatePath, pathKey } from '../utils/shellUtils';
import { displayPath } from '../actions/pickers';
import { defaultAgentBranch } from '../utils/agentBranch';
import { exactDate, formatDate } from '../utils/dateFormat';
import { errorMessage, toastError } from '../utils/errorHandler';
import { quietFocus, setupDialogFocus } from '../utils/a11y';
import { showToast } from './Toast';
import { BranchPrPill } from './hosting/BranchPrPill';
import { ErrorNotice } from './hosting/shared';
import { Icon } from '../icons';

interface WorktreeCard {
  path: string;
  branch: string;
  is_main: boolean;
  is_detached: boolean;
  is_locked: boolean;
  is_prunable: boolean;
  changed: number;
  ahead: number;
  behind: number;
  last_commit: { sha: string; summary: string; time: number } | null;
}

const LIST_FAILED = 'Could not list the worktrees';

export function AgentsPanel(props: { repoId: string | null }) {
  const [refresh, setRefresh] = createSignal(0);
  const [creating, setCreating] = createSignal(false);
  const [cards] = createResource(
    () => (props.repoId ? { id: props.repoId, v: repoVersion(), r: refresh() } : undefined),
    (k) => invoke<WorktreeCard[]>('cmd_agent_worktree_cards', { repoId: k.id }),
  );
  let panelEl!: HTMLDivElement;
  let formHeadingEl: HTMLHeadingElement | undefined;
  onMount(() => onCleanup(setupDialogFocus(panelEl)));
  void startAgentStatusFeed();

  const repoPath = () => getActiveRepo()?.path ?? '';
  const sessionsAt = (path: string): TermSessionInfo[] =>
    terminalSessions().filter(s => s.repoId === props.repoId && pathKey(s.cwd ?? repoPath()) === pathKey(path));

  const openTerminal = async (card: WorktreeCard) => {
    if (!props.repoId) return;
    const existing = sessionsAt(card.path).find(s => s.exitCode == null) ?? sessionsAt(card.path)[0];
    if (existing) { revealSession(props.repoId, existing.id); return; }
    const id = await createSession(props.repoId, { cwd: card.is_main ? null : card.path, title: card.branch || 'Terminal' });
    if (id) revealSession(props.repoId, id);
  };

  return (
    <>
      <div class="pr-backdrop" onClick={() => setAgentsPanelOpen(false)} />
      <div
        class="pr-slideover agents-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Agents"
        ref={panelEl}
        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); setAgentsPanelOpen(false); } }}
      >
        <div class="pr-header">
          <span class="pr-header-icon" aria-hidden="true">{Icon.agents(14)}</span>
          <span class="pr-header-title">Agents</span>
          {/* Hidden while its form is open, as New issue and New pull request are: the form has its own Cancel. */}
          <Show when={!creating()}>
            {/* The button unmounts on click: without moving focus into the form it falls to <body>, outside the panel's
                Escape handler. The heading is not a control, so it takes focus without a ring. */}
            {/* "+ New", as in the Pull requests and Issues headers; the accessible name keeps the full action. */}
            <button class="btn-secondary pr-header-btn" aria-label="New agent session" disabled={!props.repoId} onClick={() => { setCreating(true); if (formHeadingEl) { formHeadingEl.focus(); quietFocus(formHeadingEl); } }}>
              {Icon.plus(12)} New
            </button>
          </Show>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" onClick={() => setRefresh(n => n + 1)} disabled={cards.loading}>{Icon.refresh(14)}</button>
          <button class="modal-close-btn" aria-label="Close" onClick={() => setAgentsPanelOpen(false)}>{Icon.cross(14)}</button>
        </div>
        <div class="pr-body">
          <Show when={props.repoId} fallback={<p class="agents-empty">Open a repository to see its worktrees.</p>}>
            <Show when={creating()}>
              <h3 class="hx-issue-heading agents-form-heading" tabIndex={-1} ref={formHeadingEl}>New agent session</h3>
              <NewAgentSessionForm
                repoId={props.repoId!}
                onDone={() => { setCreating(false); setRefresh(n => n + 1); notifyRepoChanged(); }}
                onCancel={() => setCreating(false)}
              />
            </Show>
            <Show when={cards.error}>
              {/* One heading for every failure; the backend's own words follow as the detail, without the repeated prefix. */}
              <ErrorNotice
                heading={LIST_FAILED}
                message={errorMessage(cards.error, LIST_FAILED).replace(/^Could not list the worktrees:?\s*/i, '')}
                onRetry={() => setRefresh(n => n + 1)}
              />
            </Show>
            {/* Under the form, the list gets its own label: the first row ran into the form's bottom hairline. */}
            <Show when={creating() && !cards.error}><h4 class="hx-h agents-list-heading">Worktrees</h4></Show>
            <div class="agents-cards">
              {/* Reading an errored resource throws to the app error boundary: the error is shown above instead. */}
              <For each={cards.error ? [] : (cards() ?? [])}>
                {(card) => {
                  const agentSession = () => [...sessionsAt(card.path)].reverse().find(s => s.agent) ?? null;
                  const status = () => {
                    const s = agentSession();
                    return cardStatus(s, s ? agentStatuses()[s.id]?.status ?? null : null);
                  };
                  return (
                    <div class="agent-card" classList={{ prunable: card.is_prunable }}>
                      <div class="agent-card-head">
                        <span class="agent-card-branch" data-tip={card.branch || 'detached HEAD'}>{card.branch || 'detached HEAD'}</span>
                        <Show when={card.is_main}><span class="agent-badge" title="The repository's own working directory">Main worktree</span></Show>
                        <Show when={card.is_locked}><span class="agent-badge">Locked</span></Show>
                        {/* A caption, not a faded card: opacity took every line of a card that still has actions under 4.5:1. */}
                        <Show when={card.is_prunable}><span class="agent-card-prunable" title="The worktree folder is missing: git worktree prune removes the entry">Prunable · folder missing</span></Show>
                        <span class="agent-card-spacer" />
                        {/* An idle worktree shows no pill: "No agent running" on every card was noise. */}
                        <Show when={agentSession()}>
                          <span class={`agent-status tone-${cardStatusTone(status())}`} title={'message' in status() ? (status() as { message: string }).message : undefined}>
                            <span class="agent-status-dot" aria-hidden="true" />
                            {cardStatusLabel(status())}
                          </span>
                        </Show>
                      </div>
                      {/* Path and counts share one meta line: two grey lines under the branch read as one block anyway. */}
                      <div class="agent-card-meta">
                        <span class="agent-card-path" data-tip={displayPath(card.path)}>{middleTruncatePath(card.path, 48)}</span>
                        {/* Only the non-zero sides: "0 behind" next to "2 ahead" was noise. The card carries no upstream flag,
                            so a count implies an upstream; "Clean" keeps the row from rendering empty beside the PR pill.
                            Joined with " · ", as every other meta line of the area. */}
                        <span title={card.ahead || card.behind ? 'Ahead and behind are counted against its upstream' : undefined}>
                          {[card.changed && `${card.changed} changed`, card.ahead && `${card.ahead} ahead`, card.behind && `${card.behind} behind`].filter(Boolean).join(' · ') || 'Clean'}
                        </span>
                        <BranchPrPill branch={card.is_detached ? null : card.branch} />
                      </div>
                      <Show when={card.last_commit}>
                        {(c) => (
                          <div class="agent-card-commit" title={c().sha}>
                            <code>{c().sha.slice(0, 7)}</code> {c().summary} · <span title={exactDate(c().time)}>{formatDate(c().time)}</span>
                          </div>
                        )}
                      </Show>
                      <div class="agent-card-actions">
                        <button class="btn-secondary" disabled={card.is_prunable} onClick={() => void openTerminal(card)}>
                          {agentSession() ? 'Show agent terminal' : 'Open terminal'}
                        </button>
                        {/* The main worktree is the repository already open here: no button rather than a dead one. */}
                        <Show when={!card.is_main}>
                          {/* The same weight as Open terminal: a link beside a button read as a lesser, different kind of action. */}
                          <button
                            class="btn-secondary"
                            disabled={card.is_prunable}
                            data-tip={card.is_prunable ? 'The worktree folder is missing' : undefined}
                            onClick={() => openRepo(card.path).catch(e => toastError(e, 'Could not open the worktree'))}
                          >Open as tab</button>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
            {/* Under an error the hint explained a list that is not there. */}
            <Show when={!cards.error}>
              <p class="agents-hint">
                Live status needs each agent's hook or plugin (Claude Code, Codex, GitHub Copilot CLI, OpenCode); other agents show only whether they are running.{' '}
                <button class="hx-link" onClick={() => { setAgentsPanelOpen(false); openModal('settings', 'agents'); }}>Set up live status…</button>
              </p>
            </Show>
          </Show>
        </div>
      </div>
    </>
  );
}

/** Lets a dialog carry the form's actions in its own footer (the form then draws no action row). */
export interface AgentFormActions { why: () => string | null; busy: () => boolean; canStart: () => boolean; submit: () => void }

export function NewAgentSessionForm(props: { repoId: string; onDone: () => void; onCancel?: () => void; initialBranch?: string; onActions?: (api: AgentFormActions) => void }) {
  rescanAgents();
  const [branches] = createResource(() => props.repoId, (id) =>
    invoke<{ name: string; is_local: boolean; is_head: boolean }[]>('cmd_list_branches', { repoId: id }).catch(() => []));
  const [savedSetup] = createResource(() => props.repoId, (id) => invoke<string[]>('cmd_get_agent_setup', { repoId: id }).catch(() => []));

  const [agentId, setAgentId] = createSignal<string>('');
  const [customCommand, setCustomCommand] = createSignal(appSettings().agent_custom_command);
  const [customArgs, setCustomArgs] = createSignal(appSettings().agent_custom_args);
  const [base, setBase] = createSignal('');
  const [branch, setBranch] = createSignal(props.initialBranch ?? defaultAgentBranch());
  const [folder, setFolder] = createSignal('');
  const [setup, setSetup] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => { const a = agents(); if (a && !agentId()) setAgentId(preferredAgent(a)); });
  createEffect(() => {
    const list = branches();
    if (list && !base()) setBase(list.find(b => b.is_head)?.name ?? list.find(b => b.is_local)?.name ?? '');
  });
  createEffect(() => { const s = savedSetup(); if (s) setSetup(s.join('\n')); });

  const chosen = () => agents()?.find(a => a.id === agentId()) ?? null;
  // The reason Create is disabled, linked to the button and the branch field (a disabled button is not in the Tab order).
  const why = () => (busy() || (base() && branch().trim()) ? null
    : !base() ? (branches.loading ? 'Loading branches…' : branches()?.length ? 'Pick a branch to start from' : 'No branch of this repository could be listed')
    : 'Enter a name for the new branch');

  async function start(e?: Event) {
    e?.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      const lines = setup().split('\n').map(l => l.trim()).filter(Boolean);
      const before = (savedSetup() ?? []).join('\n');
      if (lines.join('\n') !== before) await invoke('cmd_set_agent_setup', { repoId: props.repoId, commands: lines });
      const agent = agentId() === CUSTOM_AGENT ? null : chosen();
      const res = await startAgentSession({
        repoId: props.repoId, base: base(), branch: branch(), path: folder(), agent,
        customCommand: customCommand(), customArgs: customArgs(), setup: lines,
      });
      showToast('Agent session started', 'success', res.path);
      props.onDone();
    } catch (err) {
      setError(errorMessage(err, 'Could not start the agent session'));
    } finally {
      setBusy(false);
    }
  }

  props.onActions?.({ why, busy, canStart: () => !busy() && !!branch().trim() && !!base(), submit: () => void start() });

  return (
    <form class="agent-new modal-form" onSubmit={start}>
      <label class="form-label" for="agent-pick">Agent</label>
      <div class="agent-row agent-row-center">
        {/* Index keeps the option elements when a rescan returns new objects: replacing the selected one
            would select another option, and the select's `value` binding does not run again. */}
        <select id="agent-pick" class="form-input" value={agentId()} onChange={e => setAgentId(e.currentTarget.value)}>
          <Index each={agents() ?? []}>
            {(a) => <option value={a().id} selected={a().id === agentId()}>{a().name}{a().path ? '' : ' (not found on PATH)'}</option>}
          </Index>
          <option value={CUSTOM_AGENT}>Custom command</option>
        </select>
        <button type="button" class="btn-secondary agent-rescan" disabled={agentsScanning()} onClick={rescanAgents}>
          {agentsScanning() ? 'Scanning…' : 'Rescan'}
        </button>
      </div>
      <Show when={agentId() === CUSTOM_AGENT}>
        {/* Visible labels: a placeholder alone disappears as soon as the field has a value. */}
        <div class="agent-row">
          <div>
            <label class="form-label" for="agent-custom-command">Custom command</label>
            <input id="agent-custom-command" class="form-input mono" placeholder="aider" value={customCommand()} onInput={e => setCustomCommand(e.currentTarget.value)} />
          </div>
          <div>
            <label class="form-label" for="agent-custom-args">Arguments</label>
            <input id="agent-custom-args" class="form-input mono" placeholder="--model sonnet" value={customArgs()} onInput={e => setCustomArgs(e.currentTarget.value)} />
          </div>
        </div>
      </Show>
      <Show when={chosen() && !chosen()!.path && agentId() !== CUSTOM_AGENT}>
        <p class="settings-hint">{chosen()!.program} was not found on Gitsu's PATH; it is started by name and works if your shell finds it.</p>
      </Show>

      <div class="agent-row agent-row-branches">
        <div>
          <label class="form-label" for="agent-base">From branch</label>
          <select id="agent-base" class="form-input" value={base()} onChange={e => setBase(e.currentTarget.value)} disabled={!branches()?.length}>
            {/* `selected` per option: the options arrive after the select's value was set, which left it blank.
                The empty list shows a dash: the reason beside Create already names the state, once. */}
            <For each={branches() ?? []} fallback={<option value="" disabled selected>—</option>}>
              {(b) => <option value={b.name} selected={b.name === base()}>{b.name}</option>}
            </For>
          </select>
        </div>
        <div>
          <label class="form-label" for="agent-branch">New branch</label>
          <input id="agent-branch" class="form-input mono" value={branch()} onInput={e => setBranch(e.currentTarget.value)} required
            aria-describedby={why() ? 'agent-why' : undefined} />
        </div>
      </div>
      <label class="form-label" for="agent-folder">Worktree folder</label>
      <input id="agent-folder" class="form-input mono" placeholder="Default location" value={folder()} onInput={e => setFolder(e.currentTarget.value)} aria-describedby="agent-folder-help" />
      <p class="settings-hint" id="agent-folder-help">Leave empty to create it next to the repository, named after it and the branch.</p>

      <label class="form-label" for="agent-setup">Setup commands (this repository, one per line)</label>
      <textarea id="agent-setup" class="form-input mono" rows={3} placeholder="pnpm install" value={setup()} onInput={e => setSetup(e.currentTarget.value)} />
      <p class="settings-hint">Typed into the session's shell before the agent, as you would type them; the agent starts only if they succeed.</p>

      <Show when={error()}>{(m) => <p class="ai-error" role="alert">{m()}</p>}</Show>
      <Show when={!props.onActions}>
      <div class="agent-actions">
        <Show when={why()}><span class="modal-why" id="agent-why">{why()}</span></Show>
        <Show when={props.onCancel}><button type="button" class="btn-secondary" disabled={busy()} onClick={props.onCancel}>Cancel</button></Show>
        <button type="submit" class="btn-primary" disabled={busy() || !branch().trim() || !base()} aria-describedby={why() ? 'agent-why' : undefined}>
          {busy() ? 'Starting…' : 'Create worktree and start'}
        </button>
      </div>
      </Show>
    </form>
  );
}
