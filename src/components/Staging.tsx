import type { JSX } from 'solid-js';
import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, Avatar } from '../icons';
import { showToast } from './Toast';
import type { StatusInfo, FileChange, FileStatusKind } from '../types';

function statLabel(s: FileStatusKind): string {
  if (s === 'Added') return 'A';
  if (s === 'Deleted') return 'D';
  if (typeof s === 'object' && 'Renamed' in s) return 'R';
  return 'M';
}

function FileRow(props: {
  f: FileChange;
  staged: boolean;
  onToggle: () => void;
  selected: boolean;
  onSelect: () => void;
}): JSX.Element {
  const stat = () => statLabel(props.f.status);
  const parts = props.f.path.split('/');
  const fname = parts.pop() ?? props.f.path;
  const dir = parts.length ? parts.join('/') + '/' : '';
  return (
    <div class={`file-row${props.selected ? ' selected' : ''}`} onClick={props.onSelect}>
      <div
        class={`check${props.staged ? ' on' : ''}`}
        onClick={(e) => { e.stopPropagation(); props.onToggle(); }}
      >
        {props.staged && Icon.check(9)}
      </div>
      <div class={`stat ${stat()}`}>{stat()}</div>
      <div class="name">
        <span class="dir">{dir}</span>
        <span>{fname}</span>
      </div>
      <div class="lines">
        {(props.f.additions ?? 0) > 0 && <span class="add">+{props.f.additions}</span>}
        {(props.f.deletions ?? 0) > 0 && <span class="rem">−{props.f.deletions}</span>}
      </div>
    </div>
  );
}

export function Staging(props: { repoPath: string; onCommit?: () => void }): JSX.Element {
  const [status, setStatus] = createSignal<StatusInfo | null>(null);
  const [sel, setSel] = createSignal<string | null>(null);
  const [msg, setMsg] = createSignal('');
  const [amend, setAmend] = createSignal(false);
  const [committing, setCommitting] = createSignal(false);

  const refresh = async () => {
    if (!props.repoPath) return;
    try {
      const s = await invoke<StatusInfo>('cmd_get_status', { repoPath: props.repoPath });
      setStatus(s);
    } catch (e: unknown) { showToast(String(e), 'error'); }
  };

  createEffect(() => { if (props.repoPath) refresh(); });

  const stageFile = async (path: string) => {
    try { await invoke('cmd_stage_file', { repoPath: props.repoPath, path }); await refresh(); }
    catch (e: unknown) { showToast(String(e), 'error'); }
  };

  const unstageFile = async (path: string) => {
    try { await invoke('cmd_unstage_file', { repoPath: props.repoPath, path }); await refresh(); }
    catch (e: unknown) { showToast(String(e), 'error'); }
  };

  const stageAll = async () => {
    const st = status();
    if (!st) return;
    for (const f of st.unstaged) await stageFile(f.path);
    for (const p of st.untracked) await stageFile(p);
  };

  const unstageAll = async () => {
    const st = status();
    if (!st) return;
    for (const f of st.staged) await unstageFile(f.path);
  };

  const commit = async () => {
    if (!msg().trim()) return;
    setCommitting(true);
    try {
      await invoke('cmd_create_commit', { repoPath: props.repoPath, message: msg(), amend: amend(), sign: false });
      showToast('Commit created', 'success');
      setMsg('');
      await refresh();
      props.onCommit?.();
    } catch (e: unknown) { showToast(String(e), 'error'); }
    finally { setCommitting(false); }
  };

  const staged = () => status()?.staged ?? [];
  const unstaged = () => status()?.unstaged ?? [];

  return (
    <div class="right">
      {/* Staged */}
      <div class="stage-head">
        <span>Staged</span>
        <span class="count">{staged().length}</span>
        <div class="actions">
          <button onClick={unstageAll} disabled={staged().length === 0}>Unstage all</button>
        </div>
      </div>
      <div class="file-list" style={{ "max-height": "180px", "overflow-y": "auto" }}>
        <Show when={staged().length === 0}>
          <div style={{ padding: "12px 14px", "font-size": "11.5px", color: "var(--fg-3)", "font-style": "italic" }}>
            Nothing staged. Pick from changes below.
          </div>
        </Show>
        <For each={staged()}>{(f) => (
          <FileRow
            f={f} staged
            onToggle={() => unstageFile(f.path)}
            selected={sel() === f.path}
            onSelect={() => setSel(f.path)}
          />
        )}</For>
      </div>

      {/* Unstaged / Changes */}
      <div class="stage-head" style={{ "border-top": "1px solid var(--line)", "margin-top": "4px" }}>
        <span>Changes</span>
        <span class="count">{unstaged().length}</span>
        <div class="actions">
          <button onClick={stageAll} disabled={unstaged().length === 0}>Stage all</button>
          <button>Discard…</button>
        </div>
      </div>
      <div class="file-list" style={{ flex: "1", "overflow-y": "auto", "min-height": "0" }}>
        <For each={unstaged()}>{(f) => (
          <FileRow
            f={f} staged={false}
            onToggle={() => stageFile(f.path)}
            selected={sel() === f.path}
            onSelect={() => setSel(f.path)}
          />
        )}</For>
        <Show when={unstaged().length === 0 && staged().length === 0}>
          <div style={{ padding: "24px", "text-align": "center", color: "var(--fg-2)", "font-size": "12px" }}>
            All clean. Working tree matches HEAD.
          </div>
        </Show>
      </div>

      {/* Commit composer */}
      <div class="commit-box">
        <div class="author-row">
          <Avatar name="You" col={1} size={18}/>
          <span>You</span>
        </div>

        <textarea
          placeholder="feat(scope): a short, imperative summary…"
          value={msg()}
          onInput={e => setMsg(e.currentTarget.value)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit(); }}
          rows={3}
        />

        <div class="meta">
          <span class="pill">conventional</span>
          <span>·</span>
          <span>{msg().split('\n')[0].length}/72 subject</span>
          <span style={{ "margin-left": "auto" }}>{staged().length} staged</span>
        </div>

        <div class="ai-bar">
          <button class="btn sm" style={{ flex: "1", "justify-content": "center", gap: "6px" }} disabled>
            {Icon.spark(11)}
            <span>Suggest with AI</span>
          </button>
          <select>
            <option value="sonnet">Claude Sonnet</option>
            <option value="haiku">Claude Haiku</option>
            <option value="gpt4">GPT-4o</option>
          </select>
        </div>

        <div class="commit-actions">
          <div class="split">
            <button
              class="btn primary"
              onClick={commit}
              disabled={!msg().trim() || staged().length === 0 || committing()}
            >
              {committing() ? Icon.spinner(11) : null}
              <span>Commit</span>
            </button>
            <button class="btn primary chev">{Icon.chev(10)}</button>
          </div>
          <button class="btn" style={{ "padding-inline": "12px" }}>{Icon.push(13)}</button>
        </div>
      </div>
    </div>
  );
}
