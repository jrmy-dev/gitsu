import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo, repoVersion } from '../../stores/repoStore';
import { fetchWorkdirStatus } from '../../stores/workdirStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { ensureAiConsent } from '../../actions/aiActions';
import { statusClass, statusCode } from '../../utils/fileStatus';
import { Icon } from '../../icons';
import { refuseStash } from '../../stashActions';

export function Stash() {
  const [msg, setMsg] = createSignal('');
  const [keepIndex, setKeepIndex] = createSignal(false);
  const [includeUntracked, setIncludeUntracked] = createSignal(true);
  const [loading, setLoading] = createSignal(false);
  const [generating, setGenerating] = createSignal(false);

  async function generate() {
    const repo = getActiveRepo();
    if (!repo || generating()) return;
    if (!(await ensureAiConsent(repo.id, { feature: 'stash' }))) return;
    setGenerating(true);
    try {
      const text = await invoke<string>('cmd_ai_stash_message', { repoId: repo.id });
      if (text.trim()) setMsg(text.trim());
    } catch (e) {
      toastError(e, 'AI suggestion failed');
    } finally {
      setGenerating(false);
    }
  }

  const [onlySome, setOnlySome] = createSignal(false);
  const [picked, setPicked] = createSignal(new Set<string>());
  const whyShown = () => onlySome() && !picked().size && !loading();

  const [changed] = createResource(
    () => { const r = getActiveRepo(); return r ? { id: r.id, v: repoVersion() } : null; },
    async ({ id, v }) => {
      try {
        const s = await fetchWorkdirStatus(id, v);
        const seen = new Set<string>();
        return [...s.staged, ...s.unstaged].filter(e => !seen.has(e.path) && !!seen.add(e.path));
      } catch {
        return [];
      }
    },
  );
  const toggle = (p: string, on: boolean) => {
    const next = new Set(picked());
    if (on) next.add(p); else next.delete(p);
    setPicked(next);
  };

  async function doStash() {
    const repo = getActiveRepo();
    if (!repo || loading()) return;
    const paths = onlySome() ? [...picked()] : null;
    if (paths && !paths.length) { showToast('Select the files to stash', 'info'); return; }
    // The dialog can stay open while a merge starts waiting for its commit: the backend would stash its resolved files away.
    if (refuseStash()) return;
    setLoading(true);
    try {
      await exclusive(repo.id, 'stash', async () => {
        try {
          if (paths) {
            await invoke('cmd_stash_paths', { repoId: repo.id, paths, message: msg().trim() || null, keepIndex: keepIndex() });
          } else {
            await invoke('cmd_stash_create', {
              repoId: repo.id,
              message: msg().trim() || null,
              keepIndex: keepIndex(),
              includeUntracked: includeUntracked(),
            });
          }
          showToast(paths ? `Stashed ${paths.length} file${paths.length > 1 ? 's' : ''}` : 'Changes stashed', 'success', msg().trim() || undefined);
          closeModal();
        } catch (e) {
          toastError(e, 'Could not stash changes');
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Stash changes"
      width={460}
      busy={loading()}
      onSubmit={doStash}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <Show when={whyShown()}><span class="modal-why" id="stash-why">Select at least one file</span></Show>
          {/* A disabled button leaves the Tab order: the reason is tied to it and to the list that clears it. */}
          <button class="btn-primary" disabled={loading() || (onlySome() && !picked().size)} aria-busy={loading() ? 'true' : undefined} aria-describedby={whyShown() ? 'stash-why' : undefined} onClick={doStash}>{loading() ? 'Stashing…' : 'Stash'}</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="stash-message">Message (optional)</label>
        <div style="display:flex;gap:6px">
          <input id="stash-message" class="form-input" style="flex:1" autofocus placeholder="Work in progress…" value={msg()} onInput={e => setMsg(e.currentTarget.value)} />
          <button class="btn-secondary stash-ai-btn" disabled={generating() || loading()} title="Describe the changes with your AI provider" onClick={() => void generate()}>
            {Icon.spark(12)}{generating() ? 'Suggesting…' : 'Suggest with AI'}
          </button>
        </div>
        <label class="form-checkbox form-option">
          <input type="checkbox" checked={keepIndex()} onChange={e => setKeepIndex(e.currentTarget.checked)} />
          Keep staged changes staged
        </label>
        <Show when={!onlySome()}>
          <label class="form-checkbox">
            <input type="checkbox" checked={includeUntracked()} onChange={e => setIncludeUntracked(e.currentTarget.checked)} />
            Include untracked files
          </label>
        </Show>
        <label class="form-checkbox">
          <input type="checkbox" checked={onlySome()} onChange={e => setOnlySome(e.currentTarget.checked)} />
          Only the selected files
        </label>
        <Show when={onlySome()}>
          <div class="restore-files-list stash-pick-list" role="group" aria-label="Files to stash" aria-describedby={whyShown() ? 'stash-why' : undefined}>
            <For each={changed() ?? []} fallback={<div class="dv-files-empty">No changes</div>}>
              {(e) => (
                <label class="form-checkbox restore-files-row" title={e.path}>
                  <input type="checkbox" checked={picked().has(e.path)} onChange={ev => toggle(e.path, ev.currentTarget.checked)} />
                  <span class={`file-status-badge wt-stat-${statusClass(e.status)}`}>{statusCode(e.status)}</span>
                  <span class="restore-files-path">{e.path}</span>
                </label>
              )}
            </For>
          </div>
        </Show>
      </div>
    </ModalFrame>
  );
}
