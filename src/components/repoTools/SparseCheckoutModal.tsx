import { createResource, createSignal, createUniqueId, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal } from '../../stores/appStore';
import { exclusive } from '../../gitActions';
import { confirm } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { conePatternProblem, parsePatterns } from '../../utils/repoTools';

interface SparseStatus { enabled: boolean; cone: boolean; patterns: string[] }

export function SparseCheckoutModal(props: { repoId: string }) {
  // Pairs each visible label with its field, so the field is named by it (not by its placeholder).
  const fid = createUniqueId();
  const [text, setText] = createSignal('');
  const [cone, setCone] = createSignal(true);
  const [busy, setBusy] = createSignal(false);

  const [status, { refetch }] = createResource(() => props.repoId, async (repoId) => {
    try {
      const s = await invoke<SparseStatus>('cmd_sparse_status', { repoId });
      setText(s.patterns.join('\n'));
      setCone(s.enabled ? s.cone : true);
      return s;
    } catch (e) {
      toastError(e, 'Could not read the sparse checkout state');
      return null;
    }
  });

  const patterns = () => parsePatterns(text());
  const problem = () => (cone() ? patterns().map(conePatternProblem).find(Boolean) ?? null : null);

  async function run(label: string, fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await exclusive(props.repoId, label, async () => {
        try {
          await fn();
          showToast(success, 'success');
        } catch (e) {
          toastError(e, `${label[0].toUpperCase()}${label.slice(1)} failed`);
        }
      });
    } finally {
      setBusy(false);
      void refetch();
    }
  }

  const apply = () => {
    if (busy() || problem()) return;
    const list = patterns();
    void run('sparse checkout', () => invoke('cmd_sparse_set', { repoId: props.repoId, patterns: list, cone: cone() }),
      list.length ? `Working tree limited to ${list.length} pattern${list.length === 1 ? '' : 's'}` : 'Working tree limited to top-level files');
  };

  const disable = async () => {
    const ok = await confirm({ title: 'Disable sparse checkout?', message: 'Every file of the repository is checked out again. This can take a while on a large repository. Nothing is lost, and you can enable sparse checkout again.', confirmLabel: 'Disable sparse checkout' });
    if (ok) void run('disable sparse checkout', () => invoke('cmd_sparse_disable', { repoId: props.repoId }), 'Sparse checkout disabled');
  };

  return (
    <ModalFrame
      title="Sparse checkout"
      subtitle={status()?.enabled ? `On (${status()!.cone ? 'cone' : 'pattern'} mode)` : 'Off: every file is checked out'}
      width={560}
      busy={busy()}
      onSubmit={apply}
      footer={
        <>
          <Show when={status()?.enabled}>
            <button class="btn-secondary" disabled={busy()} onClick={disable}>Disable</button>
            <button class="btn-secondary" disabled={busy()} title="Apply the patterns again, after a merge or checkout brought back files outside them"
              onClick={() => void run('reapply sparse checkout', () => invoke('cmd_sparse_reapply', { repoId: props.repoId }), 'Sparse patterns reapplied')}>Reapply</button>
          </Show>
          <div style="flex:1" />
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Close</button>
          <button class="btn-primary" disabled={busy() || !!problem() || status.loading} onClick={apply}>
            {status()?.enabled ? 'Save patterns' : 'Enable'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <div class="wt-mode">
          <button class="conflict-chip" classList={{ active: cone() }} onClick={() => setCone(true)}>Folders (cone)</button>
          <button class="conflict-chip" classList={{ active: !cone() }} onClick={() => setCone(false)}>Patterns</button>
        </div>
        <label class="form-label" for={`${fid}-list`}>{cone() ? 'Folders to check out, one per line' : 'Patterns (.gitignore syntax), one per line'}</label>
        <textarea
          id={`${fid}-list`}
          class="form-input mono"
          rows={8}
          placeholder={cone() ? 'src/app\ndocs' : '/*\n!/*/\n/src/'}
          value={text()}
          onInput={e => setText(e.currentTarget.value)}
        />
        <Show when={problem()}><span class="form-error">{problem()}</span></Show>
        <p class="settings-hint">
          {cone()
            ? 'Cone mode is fast: files at the top level and directly inside the parent folders of each listed folder are always kept.'
            : 'Pattern mode matches any file name but is slower on large repositories.'}
          {' '}Files outside are removed from the working tree, not from the repository.
        </p>
      </div>
    </ModalFrame>
  );
}
