// Settings › Agents: the coding agent preselected for new agent sessions, a custom agent
// command, and the Claude Code hooks that report live status to Gitsu.
import { createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, updateAppSettings } from '../stores/appStore';
import { CUSTOM_AGENT, type AgentCli } from '../stores/agentStore';
import { errorMessage } from '../utils/errorHandler';

interface HooksState { installed: boolean; settings_path: string; backup_path: string | null; error: string | null }

export function AgentSettings(): JSX.Element {
  const s = appSettings;
  const [agents] = createResource(() => invoke<AgentCli[]>('cmd_detect_agents').catch(() => [] as AgentCli[]));
  const [hooks, { mutate, refetch }] = createResource(() => invoke<HooksState>('cmd_claude_hooks_state'));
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

  return (
    <div class="settings-section modal-form" style="padding-top:8px">
      <label class="form-label" for="settings-agent">Agent for new agent sessions</label>
      <select id="settings-agent" class="form-input" style="width:280px" value={s().agent_default}
        onChange={e => void updateAppSettings({ agent_default: e.currentTarget.value })}>
        <For each={agents() ?? []}>{(a) => <option value={a.id}>{a.name}{a.path ? '' : ' (not found)'}</option>}</For>
        <option value={CUSTOM_AGENT}>Custom command</option>
      </select>
      <p class="settings-hint">
        Detected on Gitsu's PATH: <For each={(agents() ?? []).filter(a => a.path)} fallback={<span>none</span>}>
          {(a, i) => <><Show when={i() > 0}>, </Show><code>{a.program}</code></>}
        </For>. Agents installed after Gitsu started are found after a restart.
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
      <Show when={hooks()}>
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
      <p class="settings-hint">
        Permission requests are shown on the card; answer them in the session's terminal (allowing or denying from Gitsu is not
        available).
      </p>
    </div>
  );
}
