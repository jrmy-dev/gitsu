// Settings › Agents: the coding agent preselected for new agent sessions, a custom agent
// command, and the Claude Code hooks that report live status to Gitsu.
import { createResource, createSignal, For, Index, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, updateAppSettings } from '../stores/appStore';
import { agentsScanning, CUSTOM_AGENT, detectedAgents as agents, rescanAgents } from '../stores/agentStore';
import { errorMessage } from '../utils/errorHandler';
import { settled } from '../utils/resource';
import { LoadError } from './LoadError';
import { installBlockedReason, integrationName, integrationStatus, type AgentIntegration } from '../utils/agentIntegrations';

interface HooksState { installed: boolean; settings_path: string; backup_path: string | null; error: string | null }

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
    <div class="settings-section modal-form" style="padding-top:8px">
      <label class="form-label" for="settings-agent">Agent for new agent sessions</label>
      <div style="display:flex; gap:8px; align-items:center">
        <select id="settings-agent" class="form-input" style="width:280px" value={s().agent_default}
          onChange={e => void updateAppSettings({ agent_default: e.currentTarget.value })}>
          {/* The list arrives after `value` was applied, hence `selected`; Index keeps the option elements
              on rescan, so the selected one is not replaced. */}
          <Index each={agents() ?? []}>
            {(a) => <option value={a().id} selected={a().id === s().agent_default}>{a().name}{a().path ? '' : ' (not found)'}</option>}
          </Index>
          <option value={CUSTOM_AGENT}>Custom command</option>
        </select>
        <button class="btn-secondary" disabled={agentsScanning()} onClick={rescanAgents}>{agentsScanning() ? 'Scanning…' : 'Rescan'}</button>
      </div>
      <p class="settings-hint">
        Detected on PATH: <For each={(agents() ?? []).filter(a => a.path)} fallback={<span>none</span>}>
          {(a, i) => <><Show when={i() > 0}>, </Show><code>{a.program}</code></>}
        </For>. Use Rescan after installing an agent.
      </p>

      <div style="display:flex; gap:12px; margin-top:8px">
        <div style="flex:1">
          <label class="form-label" for="settings-agent-cmd">Custom command</label>
          <input id="settings-agent-cmd" class="form-input mono" placeholder="e.g. aider" value={s().agent_custom_command}
            onInput={e => void updateAppSettings({ agent_custom_command: e.currentTarget.value })} />
        </div>
        <div style="flex:1">
          <label class="form-label" for="settings-agent-args">Arguments</label>
          <input id="settings-agent-args" class="form-input mono" placeholder={'e.g. --model "my model"'} value={s().agent_custom_args}
            onInput={e => void updateAppSettings({ agent_custom_args: e.currentTarget.value })} />
        </div>
      </div>
      <p class="settings-hint">Each argument is quoted for the session's shell, so it is passed as written and never run as a command.</p>

      <label class="form-label" style="margin-top:18px">Claude Code live status</label>
      <p class="settings-hint">
        Adds hooks to your Claude Code user settings so agent cards show what a Claude Code session in a Gitsu terminal is
        doing (working, using a tool, waiting for input, needing permission). The hooks run a small script Gitsu writes in its
        settings folder; it only reports sessions started in Gitsu terminals, writes local files, uses no network and never
        blocks Claude. Your other hooks and settings are kept, and the file is backed up before each change.
      </p>
      <Show when={hooks.error}><LoadError error={hooks.error} fallback="Could not read the Claude Code settings" onRetry={() => void refetch()} /></Show>
      <Show when={settled(hooks)}>
        {(h) => (
          <>
            <p class="settings-hint">
              <code>{h().settings_path}</code> — {h().installed ? 'hooks installed' : 'hooks not installed'}
              <Show when={h().backup_path}>{(b) => <> · backup: <code>{b()}</code></>}</Show>
            </p>
            <Show when={h().error}>{(m) => <p class="ai-error" role="alert">{m()}</p>}</Show>
            <div style="display:flex; gap:8px">
              <button class="btn-secondary" disabled={busy() || !!h().error} onClick={() => void run('cmd_install_claude_hooks')}>
                {h().installed ? 'Reinstall Claude Code hooks' : 'Install Claude Code hooks'}
              </button>
              <Show when={h().installed}>
                <button class="btn-secondary" disabled={busy()} onClick={() => void run('cmd_uninstall_claude_hooks')}>Uninstall</button>
              </Show>
            </div>
          </>
        )}
      </Show>
      <Show when={error()}>{(m) => <p class="ai-error" role="alert">{m()}</p>}</Show>
      <label class="form-label" style="margin-top:18px">Live status for other agents</label>
      <p class="settings-hint">
        The same live status for Codex, GitHub Copilot CLI and OpenCode, through each agent's own hook or plugin mechanism. They
        report through the same local script and only for sessions started in Gitsu terminals. Agents without a mechanism show
        whether the session is running or stopped.
      </p>
      <ul class="agent-integrations" style="list-style:none; padding:0; margin:0; display:flex; flex-direction:column; gap:10px">
        <For each={integrations() ?? []}>{(i) => (
          <li>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
              <strong style="min-width:150px">{integrationName(i.agent)}</strong>
              <span class="settings-hint" style="margin:0">{integrationStatus(i)}</span>
              <Show when={i.supported}>
                <button class="btn-secondary" disabled={!!installBlockedReason(i, busy())} title={installBlockedReason(i, busy()) ?? undefined}
                  aria-label={`${i.installed ? 'Reinstall' : 'Install'} ${integrationName(i.agent)} live status`}
                  onClick={() => void runIntegration('cmd_install_agent_integration', i.agent)}>
                  {i.installed ? 'Reinstall' : 'Install'}
                </button>
                <Show when={i.installed}>
                  <button class="btn-secondary" disabled={busy()} aria-label={`Uninstall ${integrationName(i.agent)} live status`}
                    onClick={() => void runIntegration('cmd_uninstall_agent_integration', i.agent)}>Uninstall</button>
                </Show>
              </Show>
            </div>
            <p class="settings-hint" style="margin:2px 0 0">
              <Show when={i.path}>{(p) => <><code>{p()}</code> · </>}</Show>{i.note}
            </p>
            <Show when={i.error}>{(m) => <p class="ai-error" role="alert">{m()}</p>}</Show>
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
