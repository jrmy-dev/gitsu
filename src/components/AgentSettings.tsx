// Settings › Agents: the coding agent preselected for new agent sessions, a custom agent
// command, and the Claude Code hooks that report live status to Gitsu.
import { createResource, createSignal, For, Index, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, updateAppSettings } from '../stores/appStore';
import { agentsScanning, CUSTOM_AGENT, detectedAgents as agents, rescanAgents } from '../stores/agentStore';
import { errorMessage, stripOsErrorCode } from '../utils/errorHandler';
import { settled } from '../utils/resource';
import { LoadError } from './LoadError';
import { fileName, installBlockedReason, integrationName, integrationStatus, liveStatusLabel, type AgentIntegration } from '../utils/agentIntegrations';
import { Icon } from '../icons';
import '../styles/lifecycle.css';
import '../styles/signing.css';

interface HooksState { installed: boolean; settings_path: string; backup_path: string | null; error: string | null }

/** A backend note with `backticked` commands and file names: those parts render as code, the rest as prose. */
function NoteText(props: { text: string | null | undefined }): JSX.Element {
  return <For each={(props.text ?? '').split(/(`[^`]+`)/)}>{(part) => (/^`[^`]+`$/.test(part) ? <code>{part.slice(1, -1)}</code> : part)}</For>;
}

export function AgentSettings(): JSX.Element {
  const s = appSettings;
  rescanAgents();
  const [hooks, { mutate, refetch }] = createResource(() => invoke<HooksState>('cmd_claude_hooks_state'));
  const [integrations, { mutate: mutateIntegrations, refetch: refetchIntegrations }] = createResource(() =>
    invoke<AgentIntegration[]>('cmd_agent_integrations').catch(() => [] as AgentIntegration[]));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function run(cmd: 'cmd_install_claude_hooks' | 'cmd_uninstall_claude_hooks') {
    setBusy(true);
    setError(null);
    try {
      mutate(await invoke<HooksState>(cmd));
    } catch (e) {
      setError(errorMessage(e, 'Could not change the Claude Code settings'));
      void refetch();
    } finally {
      setBusy(false);
    }
  }

  async function runIntegration(cmd: 'cmd_install_agent_integration' | 'cmd_uninstall_agent_integration', agent: string) {
    setBusy(true);
    setError(null);
    try {
      const next = await invoke<AgentIntegration>(cmd, { agent });
      mutateIntegrations((list) => (list ?? []).map((i) => (i.agent === agent ? next : i)));
    } catch (e) {
      setError(errorMessage(e, `Could not change the ${integrationName(agent)} integration`));
      void refetchIntegrations();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="settings-section modal-form">
      {/* Rescan sits on the line it refreshes, at the 28px heading-row height, as on the Tools tab. */}
      <div class="lc-row">
        <p class="settings-hint lc-grow">
          Detected on PATH: <For each={(agents() ?? []).filter(a => a.path)} fallback={<span>none</span>}>
            {(a, i) => <><Show when={i() > 0}>, </Show><code>{a.program}</code></>}
          </For>. Use Rescan after installing an agent.
        </p>
        <button class="btn-secondary rm-btn" disabled={agentsScanning()} onClick={rescanAgents}>{agentsScanning() ? 'Scanning…' : 'Rescan'}</button>
      </div>
      <label class="form-label" for="settings-agent">Default agent</label>
      <div>
        <select id="settings-agent" class="form-input w-md" value={s().agent_default}
          onChange={e => void updateAppSettings({ agent_default: e.currentTarget.value })}>
          {/* The list arrives after `value` was applied, hence `selected`; Index keeps the option elements
              on rescan, so the selected one is not replaced. */}
          <Index each={agents() ?? []}>
            {(a) => <option value={a().id} selected={a().id === s().agent_default}>{a().name}{a().path ? '' : ' (not found on PATH)'}</option>}
          </Index>
          <option value={CUSTOM_AGENT}>Custom command</option>
        </select>
      </div>

      <div class="lc-grid2">
        <div>
          <label class="form-label" for="settings-agent-cmd">Custom command</label>
          <input id="settings-agent-cmd" class="form-input mono" placeholder="e.g. aider" value={s().agent_custom_command}
            onInput={e => void updateAppSettings({ agent_custom_command: e.currentTarget.value })} />
        </div>
        <div>
          <label class="form-label" for="settings-agent-args">Arguments</label>
          <input id="settings-agent-args" class="form-input mono" placeholder={'e.g. --model "my model"'} value={s().agent_custom_args}
            onInput={e => void updateAppSettings({ agent_custom_args: e.currentTarget.value })} />
        </div>
      </div>
      <p class="settings-hint">Each argument is quoted for the session's shell, so it is passed as written and never run as a command.</p>

      <h3 class="settings-section-title">Live status</h3>
      <p class="settings-hint">
        Shows on an agent's card what its session in a Gitsu terminal is doing: working, using a tool, waiting for input or
        needing permission, through each agent's own hook or plugin. Agents without one only show whether the session is
        running. Local only, no network.
      </p>
      <details class="lc-details">
        <summary>How it works</summary>
        <p class="settings-hint">
          For Claude Code, adds hooks to your Claude Code user settings. They run a small script Gitsu writes in its settings
          folder; it only reports sessions started in Gitsu terminals, writes local files and never blocks Claude. Your other
          hooks and settings are kept, and the file is backed up before each change.
        </p>
      </details>
      <Show when={hooks.error}><LoadError error={hooks.error} fallback="Could not read the Claude Code settings" onRetry={() => void refetch()} /></Show>
      <Show when={error()}>{(m) => <p class="settings-hint error" role="alert">{m()}</p>}</Show>
      {/* One list for every agent, Claude Code first: a separate block for one agent read as a second feature. */}
      <ul class="agent-integrations sg-keys">
        <Show when={settled(hooks)}>
          {(h) => (
            <li class="sg-key agent-integration">
              <div class="sg-key-main">
                <span class="sg-key-name">Claude Code</span>
                {/* The file by name, the full path in its tooltip; the backup is a file left by an earlier change. */}
                <span class="sg-key-meta">
                  <code title={h().settings_path}>{fileName(h().settings_path)}</code>
                  <Show when={h().backup_path}>{(b) => <> (backup: <code title={b()}>{fileName(b())}</code>)</>}</Show>
                </span>
                <Show when={h().installed}>
                  <span class="lc-dim agent-integration-status installed">
                    <span class="ai-status-icon" aria-hidden="true">{Icon.check(12)}</span>
                    <span>{liveStatusLabel(true)}</span>
                  </span>
                </Show>
                <Show when={h().error}>{(m) => <p class="settings-hint warn">{Icon.warning(12)}<span>{stripOsErrorCode(m())}</span></p>}</Show>
              </div>
              <span class="agent-integration-actions">
                <button class="btn-secondary" disabled={busy() || !!h().error} onClick={() => void run('cmd_install_claude_hooks')}
                  aria-label={`${h().installed ? 'Reinstall' : 'Install'} Claude Code live status`}>
                  {h().installed ? 'Reinstall' : 'Install'}
                </button>
                <Show when={h().installed}>
                  <button class="btn-secondary" disabled={busy()} onClick={() => void run('cmd_uninstall_claude_hooks')}>Uninstall</button>
                </Show>
              </span>
            </li>
          )}
        </Show>
        <For each={integrations() ?? []}>{(i) => (
          <li class="sg-key agent-integration">
            <div class="sg-key-main">
              <span class="sg-key-name">{integrationName(i.agent)}</span>
              {/* The instruction leads and the file follows by name, the full path in its tooltip: a leading full path
                  pushed the note out of view. Only non-empty parts are joined, so no separator dangles. */}
              <span class="sg-key-meta">
                <NoteText text={i.note} />{i.path && i.note ? ' · ' : ''}<Show when={i.path}>{(p) => <code title={p()}>{fileName(p())}</code>}</Show>
              </span>
              {/* A line under the note, not a column beside it: the column squeezed the notes. "Not installed" is left
                  out, the Install button already says it; no check beside an unreadable configuration. */}
              <Show when={i.error || !i.supported || i.installed}>
                <span class="lc-dim agent-integration-status" classList={{ installed: i.supported && i.installed && !i.error, unreadable: !!i.error }}>
                  <Show when={i.supported && i.installed && !i.error}><span class="ai-status-icon" aria-hidden="true">{Icon.check(12)}</span></Show>
                  <span>{i.error ? 'Configuration unreadable' : integrationStatus(i)}</span>
                </span>
              </Show>
              {/* The Settings warning line, not a boxed error inside a list row. No alert role: the line is there when the tab
                  opens, and the row status above already says the configuration is unreadable. */}
              <Show when={i.error}>{(m) => <p class="settings-hint warn">{Icon.warning(12)}<span>{stripOsErrorCode(m())}</span></p>}</Show>
            </div>
            {/* No empty action slot on an unsupported row: its note then uses the full width. */}
            <Show when={i.supported}>
              <span class="agent-integration-actions">
                <button class="btn-secondary" disabled={!!installBlockedReason(i, busy())} title={installBlockedReason(i, busy()) ?? undefined}
                  aria-label={`${i.installed ? 'Reinstall' : 'Install'} ${integrationName(i.agent)} live status`}
                  onClick={() => void runIntegration('cmd_install_agent_integration', i.agent)}>
                  {i.installed ? 'Reinstall' : 'Install'}
                </button>
                <Show when={i.installed}>
                  <button class="btn-secondary" disabled={busy()} aria-label={`Uninstall ${integrationName(i.agent)} live status`}
                    onClick={() => void runIntegration('cmd_uninstall_agent_integration', i.agent)}>Uninstall</button>
                </Show>
              </span>
            </Show>
          </li>
        )}</For>
      </ul>

      <p class="settings-hint">
        Permission requests are shown on the card; answer them in the session's terminal (allowing or denying from Gitsu is not
        available).
      </p>
    </div>
  );
}
