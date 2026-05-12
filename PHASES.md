# Gitsu Development Roadmap

Strategic phases to build a complete Git client that surpasses GitKraken.

## Phase Progression

```
Phase 1: MVP Parity        Phase 2: AI Advantage       Phase 3: Power User Kit
(2-3 weeks, v1.0.0)        (1-2 weeks, v1.1.0)        (2-3 weeks, v1.2.0)
   ✅ Feature parity           ✅ AI superpowers          ✅ Terminal
   ✅ Conflict resolver        ✅ Semantic search         ✅ Blame inline
   ✅ Auth (HTTPS/SSH)         ✅ Commit gen + PR sum     ✅ Bisect UI
   ✅ Stash UI                 ⭐ Unique vs GitKraken    ✅ Worktrees
   ✅ GitHub OAuth                                       ✅ Submodules
```

---

## PHASE 1: MVP Parity with GitKraken

**Duration**: 2-3 weeks | **Release**: v1.0.0 | **Goal**: Feature-parity

Gitsu is ~70% feature-complete vs GitKraken. This phase closes the critical gaps.

### Effort 1: Merge Conflict Resolver (3-way diff)
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Complete merge conflict resolution with 3-way diff UI (Base / Ours / Theirs).

**Deliverables**:
- `src-tauri/src/git/conflict.rs` — ConflictEngine with git2-rs
  - `get_conflicts()` — List all conflicted files in merge
  - `get_conflict_content()` — Parse conflict markers (ours/theirs/base)
  - `resolve_conflict()` — Apply resolution strategy (ours/theirs/both/manual)
  - `abort_merge()` — Abort merge with git command
  - `complete_merge()` — Create merge commit after all conflicts resolved
  
- Tauri Commands:
  - `cmd_get_conflicts` → List of ConflictInfo
  - `cmd_get_conflict_content` → ConflictContent with 3-way content
  - `cmd_resolve_conflict` → Apply resolution
  - `cmd_abort_merge` → Abort
  - `cmd_complete_merge` → Finish merge

- `src/components/MergeConflictResolver.tsx` — SolidJS UI
  - Left panel: List of conflicted files
  - Right panel: 3-column diff (Base / Ours / Theirs)
  - Resolution buttons: Keep Ours / Keep Theirs / Keep Both
  - Complete Merge button (when all resolved)

**Integration**: Show modal automatically when repo is in merge state (check `.git/MERGE_HEAD`).

**Why**: Merge conflicts are the biggest blocker for daily Git use. GitKraken handles this perfectly. Without it, users fall back to CLI.

### Effort 2: Push/Pull/Fetch with Auth (HTTPS + SSH)
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Complete authentication for push/pull/fetch (HTTPS tokens + SSH keys).

**Deliverables**:
- `src-tauri/src/auth/credentials.rs` — Credential management
  - HTTPS: Token caching (from .git-credentials or keyring)
  - SSH: Key detection + passphrase handling
  - OS Keyring integration (macOS/Linux/Windows)
  
- Tauri Commands:
  - `cmd_push` — Push with auth handling
  - `cmd_pull` — Pull with auth handling
  - `cmd_fetch` — Fetch with auth handling
  - `cmd_store_credentials` — Save token/key
  - `cmd_get_credentials` — Retrieve from keyring

- UI Modal: Credential prompt when auth fails
  - Input for token/passphrase
  - Checkbox to remember

**Integration**: Hook into push/pull/fetch flow. Show credential modal on demand.

**Why**: Users can't use Gitsu for team work without this. Essential for daily workflow.

### Effort 3: Stash Management UI
**Duration**: 1-2 days | **Complexity**: LOW

**What**: Simple UI to stash/pop/drop uncommitted changes.

**Deliverables**:
- `src-tauri/src/git/stash.rs` — StashEngine
  - `list_stashes()` — Get all stashes
  - `create_stash(message)` — Create stash
  - `pop_stash(index)` — Pop stash
  - `drop_stash(index)` — Delete stash

- Tauri Commands: `cmd_*_stash`

- `src/components/StashManager.tsx` — SolidJS UI
  - List stashes (index, message, date)
  - Quick buttons: Pop / Drop
  - Create new stash input

**Integration**: Add "Stash" button to toolbar. Show stash list in sidebar panel.

### Effort 4: GitHub OAuth + PR List
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: GitHub OAuth integration + fetch + display pull requests.

**Deliverables**:
- OAuth flow (already have OpenRouter integration, extend to GitHub)
  - Redirect to GitHub auth
  - Store token in secure storage
  
- `src-tauri/src/github/pr_client.rs` — GitHub API client
  - Fetch PRs for current repo
  - Filter by branch
  - Get PR details

- `src/components/PullRequestList.tsx` — SolidJS UI
  - List of PRs (title, author, status, comments)
  - Click to view details
  - Link to GitHub

**Integration**: Show in right sidebar panel (like graph/diff).

### Effort 5: Commit Context Menu + Search/Filter
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Right-click context menu on commits + ability to search/filter by author/date/branch.

**Deliverables**:
- Context Menu:
  - Copy SHA
  - Cherry-pick
  - Revert
  - Create branch from commit
  - Create tag

- `src/components/CommitSearch.tsx` — Filter UI
  - By author: Dropdown of authors
  - By date: Date range picker
  - By branch: Show commits on which branches
  - By keyword: Search commit message

**Integration**: Add to Graph.tsx (right-click) + Filter panel in left sidebar.

---

## PHASE 2: AI Powers & Semantic Features

**Duration**: 1-2 weeks | **Release**: v1.1.0 | **Goal**: Competitive advantage

This is what makes Gitsu different from GitKraken.

### Effort 1: AI Commit Message Generation (Polish & Complete)
**Duration**: 1-2 days | **Complexity**: MEDIUM

**Already Planned** (Pilier 4), now polish + complete.

**Features**:
- Smart template system: Conventional / Gitmoji / Angular / Freeform
- Context-aware: Recent commits for style matching, repo language, branch name
- Issue context: If branch is `#123-something`, extract issue info
- Auto-fill: Suggest message in commit input

**Deliverables**:
- `src-tauri/src/ai/commit_context.rs` — Build commit context
- `cmd_generate_commit_message(repo_id, template)` — Call AI
- UI: Template dropdown + Suggest button in Staging.tsx

### Effort 2: AI PR Summarization
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Generate PR descriptions, breaking changes, migration notes automatically.

**Deliverables**:
- `src-tauri/src/ai/pr_summary.rs` — PR summarization engine
- `cmd_generate_pr_summary(repo_id, base_branch, head_branch)` → PRSummary struct
  - title
  - description
  - breaking_changes: Vec<String>
  - migration_notes: Option<String>
  - testing_notes: Option<String>

- `src/components/PRSummaryGenerator.tsx` — UI
  - Show summary
  - Copy to clipboard
  - Push to GitHub

**Integration**: Available in PR panel (Effort 4 of Phase 1).

### Effort 3: Semantic Search (NEW - UNIQUE FEATURE)
**Duration**: 3-4 days | **Complexity**: HIGH

**What**: Search commits by **meaning**, not just keywords.

Example: "Find where we changed the authentication system" → AI finds all auth-related changes across commits.

**How**:
1. Generate embeddings for commit messages + files changed
2. Generate embedding for user query
3. Calculate cosine similarity
4. Rank by relevance

**Deliverables**:
- `src-tauri/src/ai/embeddings.rs` — Embedding service
  - Call embeddings API (OpenAI, Cohere, or local model)
  - Cache embeddings locally (SQLite)
  - Cosine similarity calculation

- `cmd_semantic_search(repo_id, query, limit)` → Vec<SemanticSearchResult>
  - commit info
  - similarity score (0-1)
  - reason: "Mentions 'auth', changed 'login.rs'"

- `src/components/SemanticSearch.tsx` — UI
  - Search input: "where we changed auth"
  - Results ranked by match %
  - Click to view commit

**Why This Wins**: GitKraken can't do semantic search. Users want to find "that commit about auth" without remembering the exact message. This is a killer differentiator.

---

## PHASE 3: Power User Features

**Duration**: 2-3 weeks | **Release**: v1.2.0 | **Goal**: Complete Git client

### Effort 1: Terminal Intégré (xterm.js + PTY)
**Duration**: 3-4 days | **Complexity**: MEDIUM

**What**: Full terminal inside Gitsu. Power users want CLI + GUI mixed.

**Tech**: 
- Backend: `portable-pty` crate (cross-platform)
- Frontend: `xterm.js` library

**Deliverables**:
- `src-tauri/src/terminal/pty_manager.rs` — PTY session management
  - Create PTY session
  - Write/read/resize
  - Close session

- Tauri Commands: `cmd_create_terminal`, `cmd_terminal_write`, `cmd_terminal_read`, `cmd_terminal_resize`

- `src/components/Terminal.tsx` — xterm.js integration
  - Render terminal
  - Handle user input
  - Handle output from PTY
  - Auto-fit to container
  - Dark theme

**Features**:
- Auto-cd to repo on open
- Suggest git commands (history from repo)
- Copy/paste support
- Ctrl+C handling

**Integration**: Toggle terminal panel (like current Diff panel).

### Effort 2: Git Blame Inline (in diff view)
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Show commit info (author, date, message) on hover in Diff view.

**Deliverables**:
- `cmd_get_blame(repo_id, file_path, sha)` → Map<LineNumber, CommitInfo>
  - Uses `git blame --line-porcelain`
  - Cache results

- `src/components/Diff.tsx` enhancement:
  - Left gutter: Blame info (author initials + date)
  - Hover: Full commit message
  - Click: Jump to commit

### Effort 3: Bisect UI Assistant
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Visual binary search UI to find problematic commit.

**Deliverables**:
- `cmd_start_bisect(repo_id, bad_commit, good_commit)` — Start bisect
- `cmd_bisect_good(repo_id)` / `cmd_bisect_bad(repo_id)` — Mark commit
- `cmd_get_bisect_status(repo_id)` — Get current commit + remaining count

- `src/components/BisectUI.tsx`:
  - Show current commit
  - "Good" / "Bad" buttons
  - Progress bar (remaining commits)
  - Result when done

### Effort 4: Worktrees Management
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Manage git worktrees (multiple working directories).

**Deliverables**:
- `src-tauri/src/git/worktree.rs` — WorktreeEngine
  - `list_worktrees()`
  - `create_worktree(path, branch)`
  - `delete_worktree(path)`
  - `prune_dead_worktrees()`

- Tauri Commands

- UI: Worktree tab list (like multi-repo tabs)
  - Show all worktrees
  - Create new worktree modal
  - Delete with confirmation
  - Switch worktree = switch view

### Effort 5: Submodules Management
**Duration**: 2-3 days | **Complexity**: MEDIUM

**What**: Handle git submodules (nested repos).

**Deliverables**:
- `src-tauri/src/git/submodule.rs` — SubmoduleEngine
  - `list_submodules()`
  - `add_submodule(path, url)`
  - `update_submodule(path)`
  - `remove_submodule(path)`
  - `get_submodule_status()` — Show if submodule is on correct commit

- UI: Submodules panel
  - List submodules
  - Status (✓ on correct commit / ⚠️ wrong commit)
  - Update button
  - Add/remove modals

---

## Checklist by Phase

### Phase 1 (v1.0.0)
- [ ] Conflict Resolver 3-way diff
- [ ] Push/Pull/Fetch auth (HTTPS + SSH)
- [ ] Stash manager UI
- [ ] GitHub OAuth + PR list
- [ ] Commit context menu + search/filter
- [ ] Cross-platform testing
- [ ] Performance optimization
- [ ] Release v1.0.0

### Phase 2 (v1.1.0)
- [ ] Commit message generation
- [ ] PR summarization
- [ ] Semantic search
- [ ] Embeddings caching
- [ ] Tests & perf
- [ ] Release v1.1.0

### Phase 3 (v1.2.0)
- [ ] Terminal intégré
- [ ] Git blame inline
- [ ] Bisect UI
- [ ] Worktrees management
- [ ] Submodules management
- [ ] Cross-platform testing
- [ ] Release v1.2.0

---

## Notes

**Phase 1 Blockers**:
- Merge Conflict Resolver is CRITICAL. Without it, users can't resolve merges in the UI.
- Auth is CRITICAL. Users can't push/pull without credentials.

**Phase 2 Opportunities**:
- Semantic search is the unique value prop. This wins against GitKraken.
- All AI features require AI API integration (already have OpenRouter).

**Phase 3 Maturity**:
- Terminal + Blame + Bisect = complete power user toolkit.
- Not all users need these, but power users love them.
- Makes Gitsu feel like a "real" git client, not just a viewer.

**Timeline**:
- Phase 1: 2-3 weeks (critical features)
- Phase 2: 1-2 weeks (AI advantage)
- Phase 3: 2-3 weeks (polish + power features)
- **Total**: 5-8 weeks to v1.2.0

After Phase 3, Gitsu is **complete**. Can market as:
> "The Complete, AI-Powered Git Client"

---

## Next Steps

Start **Phase 1, Effort 1: Merge Conflict Resolver** immediately.

See: Task #4 in task list.
