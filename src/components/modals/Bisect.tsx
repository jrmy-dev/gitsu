import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo, setBisect } from '../../stores/repoStore';

export function BisectModal() {
  const [good, setGood] = createSignal('');
  const [bad,  setBad]  = createSignal('');

  async function start() {
    const status = await invoke<{ currentSha: string; remainingCount: number; testedCount: number }>('cmd_start_bisect', { repoId: getActiveRepo()?.id, goodSha: good(), badSha: bad() });
    setBisect({
      active: true,
      good: good(),
      bad: bad(),
      current: status.currentSha,
      remaining: status.remainingCount,
      total: status.remainingCount + status.testedCount,
    });
    closeModal();
  }

  return (
    <ModalFrame
      title="Git Bisect"
      subtitle="Binary search your history for a regression"
      width={520}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!good() || !bad()} onClick={start}>Start bisect</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Known-good commit (SHA or ref)</label>
        <input class="form-input mono" placeholder="abc1234" value={good()} onInput={e => setGood(e.currentTarget.value)} />
        <label class="form-label" style="margin-top:12px">Known-bad commit (SHA or ref)</label>
        <input class="form-input mono" placeholder="def5678" value={bad()} onInput={e => setBad(e.currentTarget.value)} />
        <div class="bisect-tip">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M7 3v5M7 10v1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M7 1.5l5.5 9.5H1.5L7 1.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
          </svg>
          Git will checkout commits between good and bad. Mark each as good or bad until the regression commit is found.
        </div>
      </div>
    </ModalFrame>
  );
}
