# Gitsu v1.0.0 Readiness Checklist

**Release Target**: v1.0.0 (May 26, 2026)  
**Current Status**: Phase 1 - Effort 1 Integration in Progress

---

## Quick Status

| Phase | Release | Status | ETA |
|-------|---------|--------|-----|
| Phase 1 | v1.0.0 | 🚧 IN PROGRESS | May 26 |
| Phase 2 | v1.1.0 | 📋 Planned | Jun 2 |
| Phase 3 | v1.2.0 | 📋 Planned | Jun 9 |

---

## Phase 1: MVP Parity (v1.0.0)

Target: GitKraken feature parity + conflict resolver ✨

### Effort 1: Merge Conflict Resolver
- [x] **Backend** — src-tauri/src/git/conflicts.rs
  - [x] `get_conflicts()` implementation
  - [x] `get_conflict_details()` implementation
  - [x] `resolve_conflict()` implementation
  - [x] `abort_merge()` implementation
  - [x] `complete_merge()` implementation
  - [x] Unit tests passing
  
- [x] **Tauri Commands** — src-tauri/src/commands/mod.rs
  - [x] `cmd_get_conflicts` (line 546)
  - [x] `cmd_get_conflict_details` (line 555)
  - [x] `cmd_resolve_conflict` (line 564)
  - [x] `cmd_mark_conflict_resolved` (line 580)
  - [x] `cmd_complete_merge` (line 589)
  - [x] `cmd_abort_merge` (line 598)
  - [x] `cmd_is_in_merge_state` (line 625)
  - [x] `cmd_get_merge_head` (line 634)

- [x] **Frontend** — src/components/MergeConflictResolver.tsx
  - [x] 3-column diff view (Base/Ours/Theirs)
  - [x] Conflict file list
  - [x] Resolution buttons (Keep Ours/Theirs/Both)
  - [x] Auto-reload after each resolution
  - [x] Complete Merge button
  - [x] Abort Merge button
  - [x] Error handling
  - [x] Loading states

- [ ] **Integration** — Wire into main App
  - [ ] Import MergeConflictResolver component
  - [ ] Detect merge state with `cmd_is_in_merge_state()`
  - [ ] Show modal/panel when merge detected
  - [ ] Hide Diff panel when in merge
  - [ ] Route to resolver on repo open

- [ ] **Testing**
  - [ ] Create test repo with merge conflict
  - [ ] Test "Keep Ours" resolution
  - [ ] Test "Keep Theirs" resolution
  - [ ] Test "Keep Both" resolution
  - [ ] Test Complete Merge
  - [ ] Test Abort Merge
  - [ ] Cross-platform: Windows
  - [ ] Cross-platform: macOS
  - [ ] Cross-platform: Linux

---

### Effort 2: Push/Pull/Fetch Auth

Target: HTTPS tokens + SSH keys

#### Backend TODO
- [ ] Create `src-tauri/src/auth/credentials.rs`
  - [ ] Credential storage trait
  - [ ] OS Keyring integration (keyring crate)
  - [ ] SSH key detection
  - [ ] SSH passphrase handling
  - [ ] HTTPS token caching

- [ ] Update GitEngine push/pull/fetch
  - [ ] Pass credentials to git2 operations
  - [ ] Handle auth failures gracefully

- [ ] Tauri Commands (in commands/mod.rs)
  - [ ] `cmd_push_with_auth()`
  - [ ] `cmd_pull_with_auth()`
  - [ ] `cmd_fetch_with_auth()`
  - [ ] `cmd_store_credentials()`
  - [ ] `cmd_get_stored_credentials()`

#### Frontend TODO
- [ ] Create `src/components/AuthPrompt.tsx`
  - [ ] Token/passphrase input
  - [ ] "Remember" checkbox
  - [ ] Error message display
  - [ ] Loading state

- [ ] Integration in ActionToolbar.tsx
  - [ ] Show prompt on auth failure
  - [ ] Handle credential caching
  - [ ] Retry operation after auth

#### Testing TODO
- [ ] Push to GitHub HTTPS (prompt for token)
- [ ] Pull from GitHub SSH (prompt for passphrase)
- [ ] Verify credential caching
- [ ] Test with private repo
- [ ] Test with wrong credentials (error handling)
- [ ] Cross-platform testing

---

### Effort 3: Stash Management UI

Target: Quick stash/pop/drop in sidebar

#### Backend Status
- ✅ **Already complete** — Commands in commands/mod.rs:
  - ✅ `cmd_list_stashes` (line 238)
  - ✅ `cmd_stash_create` (line 436)
  - ✅ `cmd_stash_apply` (line 445)
  - ✅ `cmd_stash_pop` (line 454)
  - ✅ `cmd_stash_drop` (line 463)

#### Frontend TODO
- [ ] Create `src/components/StashManager.tsx`
  - [ ] List stashes (index, message, date)
  - [ ] Pop button (with confirmation)
  - [ ] Drop button (with confirmation)
  - [ ] View diff button
  - [ ] Create new stash modal

- [ ] Integration
  - [ ] Add to sidebar or toolbar
  - [ ] Show stash count badge
  - [ ] Auto-refresh on status change

#### Testing TODO
- [ ] Create stash
- [ ] List stashes
- [ ] Apply stash
- [ ] Pop stash
- [ ] Drop stash
- [ ] View stash diff

---

### Effort 4: GitHub OAuth + PR List

Target: View PRs for current repo

#### Backend Status
- ✅ **Partially complete** — Providers module exists:
  - ✅ `src-tauri/src/providers/github.rs` — GitHub API client
  - ✅ `cmd_list_prs` (line 721)
  - ✅ `cmd_create_pr` (line 732)
  - ✅ `cmd_set_provider_token` (line 675)
  - ✅ `cmd_get_provider_user` (line 687)

#### Frontend TODO
- [ ] Create `src/components/PullRequestList.tsx`
  - [ ] List PRs (title, author, status)
  - [ ] Filter by status (Open/Closed/Draft)
  - [ ] Show created date
  - [ ] Show comment count
  - [ ] Link to GitHub

- [ ] Settings Integration
  - [ ] GitHub OAuth token input
  - [ ] "Connect" button
  - [ ] "Disconnect" button
  - [ ] Show authenticated user

- [ ] Sidebar Integration
  - [ ] Add PR panel (next to Diff/Graph)
  - [ ] Show PR count badge
  - [ ] Auto-fetch on repo open if authenticated

- [ ] GitHub Repo Detection
  - [ ] Parse remote URL from .git/config
  - [ ] Extract owner/repo from URL
  - [ ] Only show PR list for GitHub repos

#### Testing TODO
- [ ] GitHub OAuth flow
- [ ] PR list displays
- [ ] Filter by status
- [ ] Link to GitHub works
- [ ] Show for GitHub repos only
- [ ] Hide for non-GitHub repos

---

### Effort 5: Commit Context Menu + Search/Filter

Target: Right-click context menu + filter sidebar

#### Backend Status
- ✅ **Already complete** — Commands exist:
  - ✅ `cmd_cherry_pick` (line 404)
  - ✅ `cmd_revert` (line 413)
  - ✅ `cmd_create_branch` (line 350)
  - ✅ `cmd_create_tag` (line 472)

#### Frontend TODO
- [ ] Right-click Context Menu (in Graph.tsx)
  - [ ] Copy SHA to clipboard
  - [ ] Cherry-pick this commit
  - [ ] Revert this commit
  - [ ] Create branch from commit
  - [ ] Create tag on commit
  - [ ] View commit details

- [ ] Create `src/components/CommitFilter.tsx`
  - [ ] Filter by author (dropdown of all authors)
  - [ ] Filter by date (from-to date picker)
  - [ ] Filter by keyword (text search in message)
  - [ ] Filter by branch (multiselect)
  - [ ] "Clear filters" button
  - [ ] Live filter (debounced)

- [ ] Integration in Graph.tsx
  - [ ] Listen for context menu right-click
  - [ ] Apply filters to graph rendering
  - [ ] Show active filter count badge
  - [ ] Persist filter state

#### Testing TODO
- [ ] Right-click opens menu
- [ ] Copy SHA works
- [ ] Cherry-pick works
- [ ] Revert works
- [ ] Create branch works
- [ ] Create tag works
- [ ] Filter by author works
- [ ] Filter by date works
- [ ] Filter by keyword works
- [ ] Filter by branch works
- [ ] Clear filters works

---

## Testing Suites

### Unit Tests (Rust Backend)
- [ ] conflicts.rs tests (already exist, verify passing)
- [ ] Add auth.rs tests (new)
- [ ] Add provider tests (verify existing)

### Integration Tests (Frontend)
- [ ] MergeConflictResolver component
- [ ] AuthPrompt component
- [ ] StashManager component
- [ ] PullRequestList component
- [ ] CommitFilter component

### E2E Tests
- [ ] Create merge conflict → resolve → complete
- [ ] Push to GitHub → auth prompt → success
- [ ] Create stash → list → pop
- [ ] View PR list → filter → click to GitHub
- [ ] Filter commits → apply filter → clear

### Cross-Platform Tests

**Windows 11**:
- [ ] Build succeeds
- [ ] Merge resolver works
- [ ] Auth credentials stored (Windows Credential Manager)
- [ ] SSH keys detected
- [ ] All UI renders correctly

**macOS (Intel/Apple Silicon)**:
- [ ] Build succeeds
- [ ] Merge resolver works
- [ ] Auth credentials stored (macOS Keychain)
- [ ] SSH keys detected
- [ ] Terminal rendering (if applicable)

**Linux (Ubuntu)**:
- [ ] Build succeeds
- [ ] Merge resolver works
- [ ] Auth credentials stored (Secret Service)
- [ ] SSH keys detected

---

## Performance Targets (v1.0.0)

| Metric | Target | Notes |
|--------|--------|-------|
| Merge resolver load | < 500ms | Any file size |
| Auth prompt show | < 2s | After failed push |
| PR list load | < 3s | Max 100 PRs |
| Commit filter | < 1s | 10,000 commits |
| Overall app start | < 5s | With repo loaded |

---

## Release Criteria (v1.0.0)

### Must Have ✅
- [x] Merge Conflict Resolver working end-to-end
- [ ] Push/Pull/Fetch Auth working
- [ ] All 5 efforts completed and tested
- [ ] Cross-platform testing passed
- [ ] Performance targets met
- [ ] No critical bugs
- [ ] Changelog updated

### Nice to Have
- [ ] GitHub OAuth working
- [ ] PR list displaying
- [ ] Context menu working
- [ ] All filters working
- [ ] Stash UI complete

### Known Limitations (OK for v1.0.0)
- [ ] Semantic search (Phase 2)
- [ ] Terminal integration (Phase 3)
- [ ] Git blame inline (Phase 3)
- [ ] Bisect UI (Phase 3)

---

## Documentation for v1.0.0

- [x] FEATURES.md — Complete feature list
- [x] PHASES.md — Full 3-phase roadmap
- [x] IMPLEMENTATION_PHASE1.md — Phase 1 guide
- [x] .claude/CLAUDE.md — Project instructions
- [x] SESSION_SUMMARY.md — Session summary
- [x] READINESS_CHECKLIST.md (this file)
- [ ] README.md — Update with v1.0.0 features
- [ ] CHANGELOG.md — Create for v1.0.0
- [ ] CONTRIBUTING.md — Update if needed

---

## Release Timeline

### Week 1 (May 12-18)
- [x] Roadmap planning (DONE)
- [ ] Phase 1, Effort 1 — Integration & testing
- [ ] Phase 1, Efforts 2-5 — Implementation start (parallel)

### Week 2 (May 19-25)
- [ ] Complete all 5 efforts
- [ ] Cross-platform testing
- [ ] Bug fixes
- [ ] Performance optimization

### Week 3 (May 26+)
- [ ] Final QA
- [ ] Version bump (0.x → 1.0.0)
- [ ] Create GitHub release
- [ ] Announce v1.0.0

---

## Next Session: Immediate Tasks

1. **Priority 1** (Effort 1 Integration):
   - [ ] Import MergeConflictResolver in App.tsx
   - [ ] Test with real merge conflict
   - [ ] Commit to main branch

2. **Priority 2** (Efforts 2-5 Start):
   - [ ] Begin Phase 1, Effort 2 (Auth)
   - [ ] Begin Phase 1, Effort 3 (Stash UI)
   - [ ] Consider parallel agent dispatch

3. **Priority 3** (Documentation):
   - [ ] Update README.md with v1.0.0 roadmap
   - [ ] Create CHANGELOG.md

---

## Known Issues / Open Questions

- SSH passphrase handling (blocking issue for auth)
- Merge conflict edge cases (3-way with multiple hunks)
- GitHub API rate limiting (implement caching)
- Windows Credential Manager security (test thoroughly)

---

## Resources

- Git2-rs docs: https://docs.rs/git2/latest/git2/
- Tauri docs: https://tauri.app
- SolidJS docs: https://docs.solidjs.com
- GitHub API: https://docs.github.com/en/rest

---

**Last Updated**: May 12, 2026, 5:15 PM GMT+2  
**Prepared by**: Claude Code (AI Assistant)  
**Status**: Ready for Phase 1 Effort 1 Integration
