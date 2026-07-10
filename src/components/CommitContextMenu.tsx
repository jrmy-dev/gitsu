import { createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export interface CommitInfo {
  sha: string;
  message_short: string;
  author: string;
  date: number;
}

interface CommitContextMenuProps {
  commit: CommitInfo;
  repoId: string;
  x: number;
  y: number;
  onClose: () => void;
  onRefresh: () => void;
}

export function CommitContextMenu(props: CommitContextMenuProps) {
  const [loading, setLoading] = createSignal(false);

  const run = async (fn: () => Promise<void>) => {
    setLoading(true);
    try {
      await fn();
      props.onRefresh();
      props.onClose();
    } catch (e) {
      alert(String(e));
      setLoading(false);
    }
  };

  const copySha = async () => {
    await navigator.clipboard.writeText(props.commit.sha);
    props.onClose();
  };

  const copyMsg = async () => {
    await navigator.clipboard.writeText(props.commit.message_short);
    props.onClose();
  };

  const revert = () => run(() => invoke('cmd_revert', { repoId: props.repoId, commitSha: props.commit.sha }));

  const cherryPick = () => run(() => invoke('cmd_cherry_pick', { repoId: props.repoId, commitSha: props.commit.sha }));

  const resetSoft = () => {
    if (!confirm(`Soft reset to ${props.commit.sha.slice(0, 7)}? (keeps changes staged)`)) return Promise.resolve();
    return run(() => invoke('cmd_reset', { repoId: props.repoId, toSha: props.commit.sha, mode: 'soft' }));
  };

  const resetHard = () => {
    if (!confirm(`Hard reset to ${props.commit.sha.slice(0, 7)}? (DISCARDS all changes!)`)) return Promise.resolve();
    return run(() => invoke('cmd_reset', { repoId: props.repoId, toSha: props.commit.sha, mode: 'hard' }));
  };

  const createBranch = () => {
    const name = prompt('New branch name:');
    if (!name?.trim()) return Promise.resolve();
    return run(() => invoke('cmd_create_branch', { repoId: props.repoId, name: name.trim(), fromSha: props.commit.sha }));
  };

  const createTag = () => {
    const name = prompt('Tag name:');
    if (!name?.trim()) return Promise.resolve();
    return run(() => invoke('cmd_create_tag', { repoId: props.repoId, name: name.trim(), sha: props.commit.sha, message: null }));
  };

  // Adjust position to stay within viewport
  const adjustedX = () => Math.min(props.x, window.innerWidth - 210);
  const adjustedY = () => Math.min(props.y, window.innerHeight - 300);

  return (
    <>
      {/* Backdrop */}
      <div
        style={{ position: 'fixed', inset: '0', 'z-index': '99' }}
        onClick={props.onClose}
        onContextMenu={(e) => { e.preventDefault(); props.onClose(); }}
      />
      {/* Menu */}
      <div
        style={{
          position: 'fixed',
          left: `${adjustedX()}px`,
          top: `${adjustedY()}px`,
          'z-index': '100',
          background: '#111827',
          border: '1px solid #1f2937',
          'border-radius': '6px',
          'box-shadow': '0 8px 24px rgba(0,0,0,0.5)',
          'min-width': '200px',
          padding: '4px 0',
          'pointer-events': 'all',
        }}
      >
        {/* Commit info header */}
        <div style={{ padding: '8px 12px', 'border-bottom': '1px solid #1f2937', 'margin-bottom': '4px' }}>
          <div style={{ 'font-size': '11px', color: '#60a5fa', 'font-family': 'var(--font-mono)' }}>{props.commit.sha.slice(0, 8)}</div>
          <div style={{ 'font-size': '11px', color: '#9ca3af', 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis', 'max-width': '180px' }}>{props.commit.message_short}</div>
        </div>

        <MenuItem icon="📋" label="Copy SHA" onClick={copySha} disabled={loading()} />
        <MenuItem icon="📝" label="Copy Message" onClick={copyMsg} disabled={loading()} />

        <Divider />

        <MenuItem icon="🌿" label="Create Branch Here" onClick={createBranch} disabled={loading()} />
        <MenuItem icon="🏷️" label="Create Tag Here" onClick={createTag} disabled={loading()} />

        <Divider />

        <MenuItem icon="🍒" label="Cherry-pick" onClick={cherryPick} disabled={loading()} />
        <MenuItem icon="↩️" label="Revert Commit" onClick={revert} disabled={loading()} />

        <Divider />

        <MenuItem icon="⬆️" label="Soft Reset Here" onClick={resetSoft} disabled={loading()} />
        <MenuItem icon="⚡" label="Hard Reset Here" onClick={resetHard} disabled={loading()} danger />
      </div>
    </>
  );
}

function MenuItem(props: { icon: string; label: string; onClick: () => void | Promise<void>; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      style={{
        display: 'flex',
        'align-items': 'center',
        gap: '8px',
        width: '100%',
        padding: '6px 12px',
        background: 'none',
        border: 'none',
        cursor: props.disabled ? 'not-allowed' : 'pointer',
        color: props.danger ? '#f87171' : '#e2e8f0',
        'font-size': '12px',
        'text-align': 'left',
        opacity: props.disabled ? '0.5' : '1',
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = props.danger ? '#1a0a0a' : '#1f2937'; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = 'none'; }}
    >
      <span style={{ 'font-size': '12px' }}>{props.icon}</span>
      <span>{props.label}</span>
    </button>
  );
}

function Divider() {
  return <div style={{ height: '1px', background: '#1f2937', margin: '4px 0' }} />;
}
