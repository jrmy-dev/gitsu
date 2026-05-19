import { Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { bisect, setBisect, getActiveRepo } from '../stores/repoStore';

export function BisectBanner() {
  return (
    <Show when={bisect().active}>
      <div class="bisect-banner" style="animation:gitsu-fadein .25s both">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--accent-2)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M2 3.5h12M4 7.5h8M6.5 11.5h3"/>
        </svg>
        <span class="bisect-title">Bisecting</span>
        <span class="bisect-meta">≈ {Math.ceil(Math.log2(Math.max(bisect().remaining, 1)))} steps left · testing <strong style="color:var(--fg)">{bisect().current?.slice(0, 7) ?? ''}</strong></span>
        <div class="bisect-progress">
          <div
            class="bisect-progress-fill"
            style={`width:${bisect().total ? (1 - bisect().remaining / bisect().total) * 100 : 0}%`}
          />
        </div>
        <button class="btn-feat" onClick={async () => {
          const s = await invoke<{ currentSha: string; remainingCount: number; testedCount: number; isComplete: boolean; resultSha?: string }>('cmd_bisect_good', { repoId: getActiveRepo()?.id });
          if (s.isComplete) { setBisect(b => ({ ...b, active: false, current: s.resultSha ?? '' })); }
          else { setBisect(b => ({ ...b, current: s.currentSha, remaining: s.remainingCount, total: s.remainingCount + s.testedCount })); }
        }}>Good</button>
        <button class="btn-bad"  onClick={async () => {
          const s = await invoke<{ currentSha: string; remainingCount: number; testedCount: number; isComplete: boolean; resultSha?: string }>('cmd_bisect_bad', { repoId: getActiveRepo()?.id });
          if (s.isComplete) { setBisect(b => ({ ...b, active: false, current: s.resultSha ?? '' })); }
          else { setBisect(b => ({ ...b, current: s.currentSha, remaining: s.remainingCount, total: s.remainingCount + s.testedCount })); }
        }}>Bad</button>
        <button class="btn-secondary" style="padding:5px 11px;font-size:11.5px;font-weight:500"
          onClick={async () => {
            const s = await invoke<{ currentSha: string; remainingCount: number; testedCount: number; isComplete: boolean }>('cmd_bisect_good', { repoId: getActiveRepo()?.id });
            if (!s.isComplete) setBisect(b => ({ ...b, current: s.currentSha, remaining: s.remainingCount, total: s.remainingCount + s.testedCount }));
          }}>Skip</button>
        <button class="btn-secondary" style="padding:4px 10px;font-size:11.5px;color:var(--fg-3)"
          onClick={async () => { await invoke('cmd_abort_bisect', { repoId: getActiveRepo()?.id }); setBisect(b => ({ ...b, active: false })); }}>
          Abort
        </button>
      </div>
    </Show>
  );
}
