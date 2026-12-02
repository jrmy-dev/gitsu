// Settings › Graph: commits loaded at first, lazy loading and worktree rows.
import type { JSX } from 'solid-js';
import { appSettings, GRAPH_INITIAL_MAX, GRAPH_INITIAL_MIN, updateAppSettings } from '../stores/appStore';

export function GraphSettings(): JSX.Element {
  const s = appSettings;

  const commitInitial = (v: string) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return;
    void updateAppSettings({ graph_initial_commits: Math.min(GRAPH_INITIAL_MAX, Math.max(GRAPH_INITIAL_MIN, n)) });
  };

  return (
    <div class="settings-section modal-form" style="padding-top:8px">
      <p class="settings-hint">Author avatars and dates follow Settings › Appearance.</p>
      <label class="form-label" for="settings-graph-initial" style="margin-top:12px">Commits loaded at first</label>
      <input
        id="settings-graph-initial"
        class="form-input"
        type="number"
        style="width:120px"
        min={GRAPH_INITIAL_MIN} max={GRAPH_INITIAL_MAX} step="500"
        value={s().graph_initial_commits}
        onChange={e => commitInitial(e.currentTarget.value)}
      />
      <p class="settings-hint">The rest of the history is loaded in pages of 1,000 commits, or all at once with “Show all commits” in the graph menu.</p>

      <label class="form-checkbox" style="margin-top:12px">
        <input
          type="checkbox"
          checked={s().graph_lazy_loading}
          onChange={e => void updateAppSettings({ graph_lazy_loading: e.currentTarget.checked })}
        />
        Load more commits while scrolling near the end of the graph
      </label>
      <p class="settings-hint">When off, a “Load more” button is shown below the last commit.</p>

      <label class="form-checkbox" style="margin-top:12px">
        <input
          type="checkbox"
          checked={s().graph_worktree_wip}
          onChange={e => void updateAppSettings({ graph_worktree_wip: e.currentTarget.checked })}
        />
        Show uncommitted changes of the other worktrees
      </label>
    </div>
  );
}
