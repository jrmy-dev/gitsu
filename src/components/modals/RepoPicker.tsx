import { createSignal, For } from 'solid-js';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { openRepo, loadRecentRepos } from '../../stores/repoStore';
import { showToast } from '../Toast';

export function RepoPicker(props: { onClose?: () => void; onOpen?: (path: string) => void }) {
  const [filter, setFilter] = createSignal('');
  const [cloneUrl, setCloneUrl] = createSignal('');
  const [isDrop, setIsDrop] = createSignal(false);
  const recent = loadRecentRepos();

  async function browse() {
    try {
      const path = await dialogOpen({ directory: true });
      if (typeof path === 'string') {
        await openRepo(path);
        props.onOpen?.(path);
        closeModal();
      }
    } catch (e: any) {
      showToast(e?.message ?? 'Could not open repository', 'error');
    }
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault(); setIsDrop(false);
    const path = (e.dataTransfer?.files[0] as any)?.path;
    if (!path) return;
    try {
      await openRepo(path);
      closeModal();
    } catch (e: any) {
      showToast(e?.message ?? 'Could not open repository', 'error');
    }
  }

  const filtered = () => {
    return recent.filter((repo) =>
      repo.name.toLowerCase().includes(filter().toLowerCase()) ||
      repo.path.toLowerCase().includes(filter().toLowerCase())
    );
  };

  return (
    <ModalFrame title="Open Repository" width={620} onClose={props.onClose}>
      <div style="display:flex;flex-direction:column;gap:12px">
        <input
          class="form-input"
          autofocus
          placeholder="Filter recent repos…"
          value={filter()}
          onInput={e => setFilter(e.currentTarget.value)}
        />

        <div
          class="repo-picker-drop"
          classList={{ dropping: isDrop() }}
          onDragOver={e => { e.preventDefault(); setIsDrop(true); }}
          onDragLeave={() => setIsDrop(false)}
          onDrop={handleDrop}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M3 10v6a1 1 0 001 1h12a1 1 0 001-1v-6M10 3v10M7 6l3-3 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span>Drop a folder anywhere</span>
          <button class="btn-secondary" style="padding:4px 12px;font-size:12px" onClick={browse}>Browse…</button>
        </div>

        <div style="display:flex;gap:6px">
          <input
            class="form-input mono"
            placeholder="Clone from URL…"
            style="flex:1"
            value={cloneUrl()}
            onInput={e => setCloneUrl(e.currentTarget.value)}
          />
          <button
            class="btn-secondary"
            disabled={!cloneUrl()}
            onClick={async () => {
              try {
                const repo = await invoke<any>('cmd_clone', { url: cloneUrl() });
                if (repo?.path) { await openRepo(repo.path).catch(() => {}); }
                closeModal();
              } catch (e: any) {
                showToast(e?.message ?? 'Clone failed', 'error');
              }
            }}
          >Clone</button>
        </div>

        <For each={filtered()}>
          {(repo) => (
            <div
              class="recent-repo-row"
              onClick={async () => { try { await openRepo(repo.path); closeModal(); } catch (e: any) { showToast(e?.message ?? 'Could not open repository', 'error'); } }}
            >
              <div class="recent-repo-tile" />
              <div style="flex:1;min-width:0">
                <div class="recent-repo-name">{repo.name}</div>
                <div class="recent-repo-path">{repo.path}</div>
              </div>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
