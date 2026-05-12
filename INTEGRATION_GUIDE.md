# Phase 1 Integration Guide

**Status**: New components created, integration in progress  
**Target**: All Phase 1 features integrated and tested by May 26

---

## Component Status

| Component | File | Status | Integration |
|-----------|------|--------|-------------|
| ConflictResolver | src/components/ConflictResolver.tsx | ✅ Complete | ✅ In App.tsx (lines 219-227) |
| CommitContextMenu | src/components/CommitContextMenu.tsx | ✅ Complete | ✅ In Graph.tsx (lines 387-398) |
| StashPanel | src/components/StashPanel.tsx | ✅ Created | 🚧 Pending |
| PullRequestPanel | src/components/PullRequestPanel.tsx | ✅ Created | 🚧 Pending |
| CommitFilter | src/components/CommitFilter.tsx | ✅ Created | 🚧 Pending |

---

## Integration Tasks

### 1. StashPanel Integration

**Location**: Sidebar.tsx (or new sidebar section)

```tsx
// In Sidebar.tsx or main layout
import { StashPanel } from './components/StashPanel';

// Add state for stash visibility
const [showStash, setShowStash] = createSignal(false);

// In JSX, add tab or toggle
<Show when={showStash()}>
  <StashPanel repoId={activeRepoId()} refreshKey={refreshKey()} />
</Show>
```

**Props**:
- `repoId`: string | null — Current repository ID
- `refreshKey`: optional number — Increment to trigger refresh

---

### 2. PullRequestPanel Integration

**Location**: Sidebar.tsx or right panel (next to Diff/Graph)

```tsx
import { PullRequestPanel } from './components/PullRequestPanel';

// Parse GitHub repo from .git/config
const getGitHubInfo = async (repoPath: string) => {
  // Parse owner/repo from remote URL
  // Return { owner, name } or null if not a GitHub repo
};

// In JSX
<Show when={showPR() && gitHubInfo()}>
  <PullRequestPanel 
    repoId={activeRepoId()}
    repoOwner={gitHubInfo()?.owner}
    repoName={gitHubInfo()?.name}
  />
</Show>
```

**Props**:
- `repoId`: string | null — Repository ID
- `repoOwner`: string — GitHub owner (owner/repo)
- `repoName`: string — GitHub repo name

**Requirements**:
- Parse .git/config to extract GitHub owner/repo
- User must be authenticated with GitHub token (via Settings → Accounts)
- Show only for GitHub repositories

---

### 3. CommitFilter Integration

**Location**: Graph.tsx sidebar (left panel)

```tsx
import { CommitFilter } from './components/CommitFilter';

// In Graph component
const [filteredCommits, setFilteredCommits] = createSignal<CommitInfo[]>([]);

// Pass to CommitFilter
<CommitFilter
  commits={commits()}
  branches={props.branches}
  onFilter={setFilteredCommits}
/>

// Use filtered commits in rendering
const visibleCommits = () => {
  const filtered = filteredCommits();
  return filtered.length > 0 ? filtered : commits();
};
```

**Props**:
- `commits`: CommitInfo[] — Full list of commits
- `branches`: BranchInfo[] — Available branches
- `onFilter`: (filtered: CommitInfo[]) => void — Callback when filter changes

---

## Integration Order (Recommended)

### Step 1: StashPanel (Low Risk)
- Integrate into Sidebar
- No backend changes needed
- Simple add/pop/drop operations
- **Effort**: 30 minutes

### Step 2: CommitFilter (Low Risk)
- Integrate into Graph left panel (replace or extend current panel)
- Real-time filtering of commit list
- No backend changes needed
- **Effort**: 1 hour

### Step 3: PullRequestPanel (Medium Risk)
- Need to parse GitHub repo from .git/config
- Requires user authentication (already exists)
- **Effort**: 2 hours

---

## Testing Checklist

### StashPanel Tests
- [ ] Create stash with message
- [ ] Create stash without message
- [ ] Create stash with untracked files
- [ ] Apply stash (keep in list)
- [ ] Pop stash (apply and delete)
- [ ] Drop stash
- [ ] List refreshes after operations

### CommitFilter Tests
- [ ] Filter by author
- [ ] Filter by date range
- [ ] Filter by keyword in message
- [ ] Filter by multiple branches
- [ ] Clear all filters
- [ ] Real-time update of graph

### PullRequestPanel Tests
- [ ] List PRs for GitHub repo
- [ ] Filter by status (open/closed/draft)
- [ ] Link to GitHub works
- [ ] Show for GitHub repos only
- [ ] Hide for non-GitHub repos
- [ ] Handle authentication errors

---

## Known Issues & Edge Cases

### StashPanel
- Stash message parsing (multi-line?)
- Stash with uncommitted changes
- Stash pop conflicts (should these be handled?)

### CommitFilter
- Filtering by branch requires commit->branch mapping (need backend support?)
- Large number of branches (10,000+) — needs pagination?
- Case sensitivity in search

### PullRequestPanel
- GitHub API rate limiting (need caching)
- Repository detection from .git/config
- User not authenticated (show message)
- Private repositories (need token)

---

## Code Patterns (Reference)

### Hook State with Refresh Key
```tsx
const [data] = createResource(
  () => ({ repoId: props.repoId, refreshKey: props.refreshKey }),
  async ({ repoId }) => {
    if (!repoId) return [];
    return await invoke('cmd_...');
  }
);
```

### Parse GitHub Repo from Remote URL
```tsx
// In repoStore or util function
const parseGitHubInfo = (remoteUrl: string) => {
  // git@github.com:owner/repo.git
  // https://github.com/owner/repo.git
  const match = remoteUrl.match(
    /github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?$/
  );
  return match ? { owner: match[1], name: match[2] } : null;
};
```

### Show Toast Feedback
```tsx
import { showToast } from './Toast';

try {
  await invoke('cmd_...');
  showToast('Success message', 'success');
} catch (e) {
  showToast(`Error: ${e}`, 'error');
}
```

---

## Files to Modify

1. **src/components/Sidebar.tsx** (or main layout)
   - Import StashPanel
   - Add stash tab/toggle
   - Wire up refreshKey prop

2. **src/components/Graph.tsx**
   - Import CommitFilter
   - Add sidebar panel
   - Wire up commit filtering

3. **src/stores/repoStore.ts**
   - Add function to parse GitHub info from .git/config
   - Export for use in components

4. **src/App.tsx**
   - If adding PR panel: Import PullRequestPanel
   - Add state for PR visibility
   - Wire up GitHub info detection

---

## Next Steps (After Integration)

1. **Cross-platform testing**
   - Windows: Keyring credential storage, file paths
   - macOS: Terminal, SSH keys
   - Linux: Secret Service, SSH keys

2. **Performance**
   - Large stash lists (100+ stashes?)
   - Large PR lists (rate limiting)
   - Filter performance (10,000 commits)

3. **Polish**
   - Error messages
   - Loading states
   - Empty states
   - Accessibility

4. **Documentation**
   - Update README with v1.0.0 features
   - Add user guide for new features

---

## Timeline

| Date | Task | Effort |
|------|------|--------|
| May 12-13 | StashPanel + CommitFilter integration | 2 days |
| May 14 | PullRequestPanel integration + testing | 1 day |
| May 15-18 | Cross-platform testing | 3 days |
| May 19-26 | Bug fixes, polish, release prep | 1 week |

**v1.0.0 Release Target**: May 26, 2026 ✅

---

## Resources

- Solid.js docs: https://docs.solidjs.com
- Tauri API: https://tauri.app/docs
- Git2-rs: https://docs.rs/git2/latest/git2/
- Toast component: src/components/Toast.tsx (reference)
- CommitContextMenu: src/components/CommitContextMenu.tsx (reference)

---

**Last Updated**: May 12, 2026, 5:30 PM GMT+2  
**Next Review**: After StashPanel integration
