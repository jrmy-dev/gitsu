import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo, setBisect, selectedCommitSha } from '../../stores/repoStore';
import { asCommitSha } from '../graph/graphStore';
import { toastError } from '../../utils/errorHandler';
import { applyBisectStatus, type BisectStatusDTO } from '../BisectBanner';
import { runBisectCommand } from '../../repoTools/bisectRun';

export function BisectModal() {
  // Typical flow: select an old commit known to work, current HEAD is broken.
  const [good, setGood] = createSignal(asCommitSha(selectedCommitSha()) ?? '');
  const [bad,  setBad]  = createSignal('HEAD');
  const [loading, setLoading] = createSignal(false);
  const [command, setCommand] = createSignal('');

  const canStart = () => !!good().trim() && !!bad().trim() && !loading();

  async function start() {
    const repo = getActiveRepo();
    if (!repo || !canStart()) return;
    setLoading(true);
    let started = false;
    try {
      await exclusive(repo.id, 'bisect', async () => {
        try {
          const goodSha = good().trim();
          const badSha = bad().trim();
          const status = await invoke<BisectStatusDTO>('cmd_start_bisect', { repoId: repo.id, goodSha, badSha });
          setBisect({ active: true, good: goodSha, bad: badSha, current: '', total: 0, remaining: 0, result: null });
          applyBisectStatus(status, true);
          closeModal();
          started = true;
        } catch (e) {
          toastError(e, 'Could not start bisect');
        }
      });
    } finally {
      setLoading(false);
    }
    if (started && command().trim()) void runBisectCommand(repo.id, command().trim());
  }

  return (
    <ModalFrame
      title="Git bisect"
      subtitle="Binary search your history for a regression"
      width={520}
      busy={loading()}
      onSubmit={start}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!canStart()} onClick={start}>
            {loading() ? 'Starting…' : 'Start bisect'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Known-good commit (SHA, branch or tag)</label>
        <input class="form-input mono" autofocus placeholder="abc1234" value={good()} onInput={e => setGood(e.currentTarget.value)} />
        <label class="form-label" style="margin-top:12px">Known-bad commit (SHA, branch or tag)</label>
        <input class="form-input mono" placeholder="HEAD" value={bad()} onInput={e => setBad(e.currentTarget.value)} />
        <label class="form-label" style="margin-top:12px">Test command (optional: run the bisect automatically)</label>
        <input class="form-input mono" placeholder="npm test" value={command()} onInput={e => setCommand(e.currentTarget.value)} />
        <p class="settings-hint">Run in the working tree on each commit: exit code 0 marks it good, 125 skips it, any other code from 1 to 127 marks it bad, and anything higher stops the run.</p>
        <div class="bisect-tip">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M7 3v5M7 10v1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M7 1.5l5.5 9.5H1.5L7 1.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
          </svg>
          Git checks out commits between good and bad. Mark each one Good, Bad or Skip until the first bad commit is found. Commit or stash your changes first.
        </div>
      </div>
    </ModalFrame>
  );
}
