# PHASE 1 Implementation Guide

## Status: IN PROGRESS

**Start Date**: May 12, 2026 | **Target Release**: v1.0.0

---

## Effort 1: Merge Conflict Resolver ✅ IMPLEMENTATION COMPLETE

### Backend Status
- ✅ `src-tauri/src/git/conflicts.rs` — ConflictEngine fully implemented with:
  - `get_conflicts()` — List conflicted files in merge state
  - `get_conflict_details()` — Parse conflict markers (ours/theirs/base/current)
  - `resolve_conflict(strategy)` — Apply resolution (ours/theirs/both/manual)
  - `abort_merge()` — Abort merge via git
  - `complete_merge(message)` — Finalize merge with commit message
  - `is_in_merge_state()` — Check if repo is in merge state
  - `get_merge_head()` — Get the commit being merged
  
- ✅ **Tauri Commands** already registered in `src-tauri/src/commands/mod.rs`:
  - `cmd_get_conflicts` (line 546)
  - `cmd_get_conflict_details` (line 555)
  - `cmd_resolve_conflict` (line 564)
  - `cmd_complete_merge` (line 589)
  - `cmd_abort_merge` (line 598)
  - `cmd_is_in_merge_state` (line 625)
  - `cmd_get_merge_head` (line 634)

### Frontend Status
- ✅ `src/components/MergeConflictResolver.tsx` — Complete SolidJS UI component:
  - 3-column diff view (Base / Ours / Theirs)
  - Conflict file list with selection
  - Resolution buttons (Keep Ours / Keep Theirs / Keep Both)
  - Auto-reload after each resolution
  - Complete Merge button when all resolved
  - Abort Merge button with confirmation
  - Error handling and loading states

### Integration Checklist

**Required**:
- [ ] Import `MergeConflictResolver` in main App.tsx or Staging.tsx
- [ ] Add modal/panel trigger when `cmd_is_in_merge_state()` returns true
- [ ] Detect merge state on repo open and route to conflict resolver
- [ ] Update Diff.tsx to hide when merge is in progress (show conflict resolver instead)
- [ ] Wire up modal show/hide state
- [ ] Test with real merge conflict repo

**Optional**:
- [ ] Add animation/transition when showing resolver
- [ ] Add keyboard shortcuts (y = ours, n = theirs, b = both)
- [ ] Add "Mark as resolved manually" for 3-way merge edge cases

### Integration Example

```tsx
// In App.tsx or main view
import { MergeConflictResolver } from './components/MergeConflictResolver';

// Add to your app state
const [isInMerge, setIsInMerge] = createSignal(false);

// Check merge state on repo switch
createEffect(async () => {
  if (activeRepo()) {
    const inMerge = await invoke('cmd_is_in_merge_state', {
      repo_id: activeRepo().id,
    });
    setIsInMerge(inMerge);
  }
});

// In JSX:
<Show when={isInMerge()} fallback={<Diff ... />}>
  <MergeConflictResolver repoId={activeRepo().id} isOpen={isInMerge()} />
</Show>
```

---

## Effort 2: Push/Pull/Fetch with Auth

### Status: ⏳ TODO (2-3 days)

**Blockers**: Effort 1 integration must complete first

### Key Deliverables

**Backend**:
- [ ] `src-tauri/src/auth/credentials.rs` — Credential storage
  - HTTPS token caching (from `.git-credentials` or OS keyring)
  - SSH key detection and passphrase handling
  - Store credentials securely (OS Keyring integration)

- [ ] Tauri Commands (add to `src-tauri/src/commands/mod.rs`):
  - `cmd_push_with_auth(repo_id, remote, branch, force)` — Push with auth
  - `cmd_pull_with_auth(repo_id, remote, rebase)` — Pull with auth
  - `cmd_fetch_with_auth(repo_id, remote)` — Fetch with auth
  - `cmd_store_credentials(provider, token)` — Save credentials
  - `cmd_get_stored_credentials(provider)` — Retrieve credentials

- [ ] Update `GitEngine::push/pull/fetch` to use auth

**Frontend**:
- [ ] `src/components/AuthPrompt.tsx` — Credential input modal
  - Input for token/passphrase
  - "Remember" checkbox
  - Error feedback
  - Show when auth fails

- [ ] Integration in ActionToolbar.tsx:
  - Show auth prompt on push/pull failure
  - Handle credential caching

### Implementation Notes
- Use `keyring` crate for OS keyring (macOS Keychain, Windows Credential Manager, Linux Secret Service)
- SSH passphrase can be empty (unencrypted keys)
- HTTPS token usually from GitHub/GitLab settings
- Test with real GitHub/GitLab repos

---

## Effort 3: Stash Management UI

### Status: ⏳ TODO (1-2 days)

**Blockers**: None (can work in parallel with Effort 2)

### Key Deliverables

**Backend** (already exists in `commands/mod.rs`):
- ✅ `cmd_list_stashes` (line 238)
- ✅ `cmd_stash_create` (line 436)
- ✅ `cmd_stash_apply` (line 445)
- ✅ `cmd_stash_pop` (line 454)
- ✅ `cmd_stash_drop` (line 463)

**Frontend**:
- [ ] `src/components/StashManager.tsx` — Stash list and operations
  - List stashes (index, message, date)
  - Quick buttons: Pop / Drop / View diff
  - Create new stash modal
  - Show stash count in toolbar badge

- [ ] Add to Staging.tsx or sidebar:
  - Toggle stash panel
  - Show all stashes with quick actions

### Implementation Notes
- Stash format: `stash@{0}: message`
- Pop = apply + drop
- Apply = keep stash in list
- Add "View Diff" to see what's in stash

---

## Effort 4: GitHub OAuth + PR List

### Status: ⏳ TODO (2-3 days)

**Blockers**: None (can work in parallel)

### Key Deliverables

**Backend** (mostly exists):
- ✅ OAuth providers module exists in `src-tauri/src/providers/`
- ✅ GitHub API integration exists
- ✅ `cmd_list_prs` (line 721)
- ✅ `cmd_create_pr` (line 732)
- ✅ `cmd_set_provider_token` (line 675)

**Frontend**:
- [ ] `src/components/PullRequestList.tsx` — PR list view
  - List PRs for current repo
  - Filter by status (Open/Closed/Draft)
  - Show author, created date, comment count
  - Click to open in GitHub
  - Refresh button

- [ ] Add to right sidebar panel (next to Diff/Graph):
  - Toggle PR list visibility
  - Show PR count badge
  - Auto-fetch on repo open if authenticated

- [ ] Settings integration:
  - GitHub OAuth token input in Settings
  - "Connect to GitHub" button
  - "Disconnect" button

### Integration Notes
- Need to detect GitHub repo from `.git/config` remote URL
- Extract owner/repo from `github.com:owner/repo.git`
- Show PR list only if repo is GitHub

---

## Effort 5: Commit Context Menu + Search/Filter

### Status: ⏳ TODO (2-3 days)

**Blockers**: None (can work in parallel)

### Key Deliverables

**Backend**:
- [ ] No new backend needed (use existing `cmd_cherry_pick`, `cmd_revert`, `cmd_create_branch`, etc.)

**Frontend**:
- [ ] Right-click context menu in Graph.tsx:
  - Copy SHA (to clipboard)
  - Cherry-pick this commit
  - Revert this commit
  - Create branch from this commit
  - Create tag on this commit
  - View details (expand info panel)

- [ ] `src/components/CommitFilter.tsx` — Filter sidebar panel:
  - By author: Dropdown of all authors in graph
  - By date: Date range picker (from-to)
  - By keyword: Text search in message
  - By branch: Multiselect which branches to show
  - "Clear filters" button
  - Live filter (debounced)

- [ ] Integration in Graph.tsx:
  - Listen for context menu on commit nodes
  - Apply filters to graph rendering
  - Show active filter count badge

### Implementation Notes
- Copy to clipboard: Use Tauri's clipboard API
- Context menu: Use native right-click with `onContextMenu`
- Filter should match both subject and full message
- Date range: Use native date inputs

---

## Testing Checklist (Before v1.0.0 Release)

- [ ] **Merge Conflict Resolver**
  - [ ] Create real merge conflict in test repo
  - [ ] Verify 3-way diff displays correctly
  - [ ] Test "Keep Ours" resolution
  - [ ] Test "Keep Theirs" resolution
  - [ ] Test "Keep Both" resolution
  - [ ] Test complete merge with message
  - [ ] Test abort merge
  - [ ] Cross-platform: Windows, macOS, Linux

- [ ] **Push/Pull/Fetch Auth**
  - [ ] Push to GitHub with HTTPS (should prompt for token)
  - [ ] Pull from GitHub with SSH (should prompt for passphrase)
  - [ ] Verify credentials are cached (don't ask twice)
  - [ ] Test with private repos
  - [ ] Test with wrong credentials (error handling)

- [ ] **Stash Management**
  - [ ] Create stash
  - [ ] List stashes
  - [ ] Pop stash
  - [ ] Apply stash
  - [ ] Drop stash

- [ ] **GitHub OAuth + PR List**
  - [ ] OAuth flow works
  - [ ] PR list displays
  - [ ] Filter by status works
  - [ ] Link to GitHub works

- [ ] **Context Menu + Filter**
  - [ ] Right-click opens menu
  - [ ] Cherry-pick works
  - [ ] Revert works
  - [ ] Create branch works
  - [ ] Filters work
  - [ ] Clear filters works

---

## Performance Targets (v1.0.0)

- Merge conflict resolver: < 500ms to load 3-way diff (any file size)
- Auth prompt: Show within 2s of failed push
- PR list: Load and display within 3s (max 100 PRs)
- Commit filter: Filter 10,000 commits in < 1s

---

## Notes & Risks

### High Risk
- **SSH passphrase handling**: Must not prompt in a blocking way
- **Merge conflict markers**: Complex files with many conflicts might be slow to parse
- **Token storage security**: Credentials must be stored securely (use OS keyring)

### Medium Risk
- **GitHub rate limiting**: PR list API calls are rate-limited, should cache
- **Auth token expiration**: Need to handle expired tokens gracefully
- **Merge auto-complete**: If user forgot to resolve a file, should error clearly

### Low Risk
- Context menu positioning (should work fine with native browser)
- Filter performance (10k commits is fine)

---

## Timeline

| Effort | Duration | Start | End |
|--------|----------|-------|-----|
| 1: Merge Resolver | 2-3 days | May 12 | May 14 |
| 2: Auth | 2-3 days | May 14 | May 16 |
| 3: Stash | 1-2 days | May 16 | May 17 |
| 4: GitHub OAuth | 2-3 days | May 17 | May 19 |
| 5: Context Menu | 2-3 days | May 19 | May 21 |
| **Testing + Polish** | 3-5 days | May 21 | May 26 |
| **Release v1.0.0** | — | — | **May 26, 2026** |

---

## Next Steps

1. ✅ Effort 1: Merge Conflict Resolver — Backend complete, component ready
   - **ACTION**: Integrate into main view, test with real merge conflict
   
2. ⏳ Effort 2: Push/Pull/Fetch Auth — Design credential storage
   - **ACTION**: Implement `src-tauri/src/auth/credentials.rs`

3. ⏳ Effort 3-5: Can work in parallel

**Estimated v1.0.0 Release**: May 26, 2026 (2 weeks from start)

---

## References

- Git Conflict Resolution: https://git-scm.com/docs/gitglossary#def_conflict
- Merge Head: https://git-scm.com/docs/git-merge
- git2-rs Conflicts: https://docs.rs/git2/latest/git2/struct.Index.html#method.conflicts
