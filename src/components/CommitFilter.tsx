import { createSignal, createEffect, For, Show } from 'solid-js';
import type { CommitInfo, BranchInfo } from '../types';

interface Props {
  commits: CommitInfo[];
  branches?: BranchInfo[];
  onFilter: (filtered: CommitInfo[]) => void;
}

export function CommitFilter(props: Props) {
  const [searchText, setSearchText] = createSignal('');
  const [selectedAuthor, setSelectedAuthor] = createSignal<string | null>(null);
  const [selectedBranches, setSelectedBranches] = createSignal<Set<string>>(new Set());
  const [dateFrom, setDateFrom] = createSignal<string>('');
  const [dateTo, setDateTo] = createSignal<string>('');

  // Extract unique authors
  const authors = () => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const c of props.commits) {
      if (!seen.has(c.author)) {
        seen.add(c.author);
        result.push(c.author);
      }
    }
    return result.sort();
  };

  const hasActiveFilters = () => {
    return (
      searchText().length > 0 ||
      selectedAuthor() !== null ||
      selectedBranches().size > 0 ||
      dateFrom().length > 0 ||
      dateTo().length > 0
    );
  };

  // Apply filters
  createEffect(() => {
    const search = searchText().toLowerCase();
    const author = selectedAuthor();
    const branches = selectedBranches();
    const from = dateFrom() ? new Date(dateFrom()).getTime() / 1000 : 0;
    const to = dateTo() ? new Date(dateTo()).getTime() / 1000 : Infinity;

    const filtered = props.commits.filter(c => {
      // Search filter
      if (search && !c.message.toLowerCase().includes(search) && !c.message_short.toLowerCase().includes(search)) {
        return false;
      }

      // Author filter
      if (author && c.author !== author) {
        return false;
      }

      // Date filter
      if (c.date < from || c.date > to) {
        return false;
      }

      // Branch filter - commits are on any branch if no branches selected
      if (branches.size > 0) {
        // This is simplified - in reality would need to check which branches contain each commit
        // For now, always include if branches are specified (would need backend support)
      }

      return true;
    });

    props.onFilter(filtered);
  });

  const toggleBranch = (name: string) => {
    const newSet = new Set(selectedBranches());
    if (newSet.has(name)) {
      newSet.delete(name);
    } else {
      newSet.add(name);
    }
    setSelectedBranches(newSet);
  };

  const clearFilters = () => {
    setSearchText('');
    setSelectedAuthor(null);
    setSelectedBranches(new Set<string>());
    setDateFrom('');
    setDateTo('');
  };

  return (
    <div class="flex flex-col h-full bg-gray-900 border-r border-gray-700 overflow-hidden">
      {/* Header */}
      <div class="flex items-center justify-between px-3 py-2 border-b border-gray-700 bg-gray-800">
        <span class="text-xs font-bold text-gray-300 uppercase tracking-wider">Filter Commits</span>
        <Show when={hasActiveFilters()}>
          <button
            onClick={clearFilters}
            class="px-2 py-1 text-xs bg-red-600 hover:bg-red-700 text-white rounded"
          >
            Clear
          </button>
        </Show>
      </div>

      {/* Filters */}
      <div class="flex-1 overflow-auto px-3 py-2 space-y-3">
        {/* Search */}
        <div>
          <label class="text-xs font-semibold text-gray-300 block mb-1">Search Message</label>
          <input
            type="text"
            value={searchText()}
            onInput={(e) => setSearchText(e.currentTarget.value)}
            placeholder="feat, fix, deploy..."
            class="w-full text-xs bg-gray-800 border border-gray-700 rounded px-2 py-1 text-white placeholder-gray-500"
          />
        </div>

        {/* Author */}
        <div>
          <label class="text-xs font-semibold text-gray-300 block mb-1">Author</label>
          <select
            value={selectedAuthor() ?? ''}
            onChange={(e) => setSelectedAuthor(e.currentTarget.value || null)}
            class="w-full text-xs bg-gray-800 border border-gray-700 rounded px-2 py-1 text-white"
          >
            <option value="">All authors</option>
            <For each={authors()}>
              {(author) => (
                <option value={author}>{author}</option>
              )}
            </For>
          </select>
        </div>

        {/* Date Range */}
        <div>
          <label class="text-xs font-semibold text-gray-300 block mb-1">Date From</label>
          <input
            type="date"
            value={dateFrom()}
            onChange={(e) => setDateFrom(e.currentTarget.value)}
            class="w-full text-xs bg-gray-800 border border-gray-700 rounded px-2 py-1 text-white"
          />
        </div>

        <div>
          <label class="text-xs font-semibold text-gray-300 block mb-1">Date To</label>
          <input
            type="date"
            value={dateTo()}
            onChange={(e) => setDateTo(e.currentTarget.value)}
            class="w-full text-xs bg-gray-800 border border-gray-700 rounded px-2 py-1 text-white"
          />
        </div>

        {/* Branches */}
        <Show when={(props.branches ?? []).length > 0}>
          <div>
            <label class="text-xs font-semibold text-gray-300 block mb-1">Branches</label>
            <div class="space-y-1 max-h-32 overflow-auto">
              <For each={props.branches ?? []}>
                {(branch) => (
                  <label class="flex items-center gap-2 text-xs text-gray-300 cursor-pointer hover:text-gray-200">
                    <input
                      type="checkbox"
                      checked={selectedBranches().has(branch.name)}
                      onChange={() => toggleBranch(branch.name)}
                      class="w-3 h-3"
                    />
                    <span class="truncate">
                      {branch.name}
                      {branch.is_head && <span class="text-green-400 ml-1">→</span>}
                    </span>
                  </label>
                )}
              </For>
            </div>
          </div>
        </Show>

        {/* Info */}
        <div class="text-xs text-gray-500 pt-2 border-t border-gray-800">
          💡 Filters apply in real-time to the commit graph above
        </div>
      </div>
    </div>
  );
}
