import { commitFilter, setCommitFilter, commitScope, setCommitScope } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import type { CommitScope } from '../stores/repoStore';

interface CommitFilterProps { count: number }

const SCOPES: CommitScope[] = ['all', 'local', 'current'];
const SCOPE_LABELS: Record<CommitScope, string> = { all: 'All', local: 'Local', current: 'Current' };

export function CommitFilter(props: CommitFilterProps) {
  return (
    <div class="filter-row">
      <div class="filter-search">
        <svg class="filter-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>
        </svg>
        <input
          class="filter-input"
          type="text"
          placeholder="Search commits…"
          value={commitFilter()}
          onInput={e => setCommitFilter(e.currentTarget.value)}
        />
        <button
          class="filter-ai-pill"
          onClick={() => openModal('search')}
          title="Semantic search (⌘P)"
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M8 2 9.4 6 13 7.4 9.4 8.8 8 13 6.6 8.8 3 7.4 6.6 6 Z"/>
          </svg>
          Ask AI
        </button>
      </div>

      <div class="filter-scope">
        {SCOPES.map(s => (
          <button
            class="scope-btn"
            classList={{ active: commitScope() === s }}
            onClick={() => setCommitScope(s)}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
      </div>

      <span class="filter-count">{props.count} commits</span>

      <button class="filter-funnel" title="Filter options">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M2 3.5h12M4 7.5h8M6.5 11.5h3"/>
        </svg>
      </button>
    </div>
  );
}
