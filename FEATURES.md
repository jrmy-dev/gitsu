# Gitsu Features Registry

**Last Updated**: 2026-05-19 | **Status**: All features wired + design conformance pass ✅

This document serves as the single source of truth for all features in Gitsu. Update this file whenever you add, modify, or remove a feature.

## Redesign — GitKraken-Parity Pass (2026-05)

### G4 Overlays
- ✅ G4 Overlays: ModalFrame, NewBranch, Stash, CommitDetails, RepoPicker, SemanticSearch, InteractiveRebase, AISettings, Bisect modal + Banner, PR slide-over, xterm.js terminal, ConflictResolver, SettingsPanel — 2026-05-18

### G3 Working Tree
- ✅ G3 Working tree: CodeMirror 6 diff viewer, per-hunk staging, staging panel DnD, commit composer (Conventional/Gitmoji/Freeform + AI streaming) — 2026-05-18

### G2 History
- ✅ G2 History: virtualized commit list, TypeBadge/RefChip, graph lane allocator, DnD engine, radial menu — 2026-05-18

### G1 Shell
- ✅ G1 Shell: 6-band layout, multi-repo tabs, toolbar w/tooltips, sidebar 7 sections w/collapse, statusbar — 2026-05-18
  - Files: App.tsx, App.css, Titlebar.tsx, ActionToolbar.tsx, Sidebar.tsx, StatusBar.tsx, stores/appStore.ts, styles/tokens.css
  - appStore.ts fully implemented: modal system, panel toggles, recentAction flash, AppSettings w/ theme/density/git identity
  - CommitFilter.tsx rewritten as store-driven zero-props component

## Core Features

### Repository Management
- [x] **Multi-Repo Tabs** — Open and switch between multiple repositories simultaneously
  - Pilier 8, Task 1-7 | Implemented May 11
  - Components: RepoManager.tsx, RepoTabs.tsx, AppState global state
  - Status: ✅ Complete with stale-state fixes

- [x] **Repository Browser** — Search and open repositories
  - Added May 10
  - Drag & Drop support for opening repos
  - Status: ✅ Complete

- [x] **Drag & Drop to Open Repo** — Drag folder into window to open repository
  - Implemented May 11 (2526)
  - Uses Tauri WebviewWindow API
  - Status: ✅ Complete

### Commit & History Features
- [x] **Commit Graph** — Visualize commit history as interactive graph
  - Status: ✅ Complete
  - Components: Graph.tsx
  - Features: Click to select, view details

- [x] **Diff Viewer** — View file changes between commits
  - Status: ✅ Complete with stale-SHA guards (May 12, c172a1c)
  - Components: Diff.tsx
  - Handles: Single/staged/unstaged diffs

- [x] **Commit Details** — View full commit metadata and message
  - Status: ✅ Complete

- [x] **Working Directory Status** — Show untracked, staged, and modified files
  - Status: ✅ Complete
  - Counts untracked files in "Changes" tally (fixed May 12, 2537)

- [x] **WIP (Work in Progress) Display** — Show uncommitted changes
  - Status: ✅ Complete
  - Shows content in Diff panel when WIP row is selected (May 11, 8930071)

- [x] **Commit & Push** — Create commits and push to remote
  - Pilier 1 (MVP)
  - Status: ✅ Complete

### Advanced Git Features
- [x] **Interactive Rebase** — Full rebase UI with drag-and-drop and action selection
  - Pilier 7 | Implemented May 11
  - Components: InteractiveRebaseModal.tsx, RebaseEngine (rebase.rs)
  - Actions: pick, reword, squash, fixup, drop, exec
  - Status: ✅ Complete with 4-step wizard

- [x] **Branch Management** — Create, delete, switch branches
  - Status: ✅ Complete (MVP)

- [x] **Merge Conflict Resolver** — Full 3-way diff UI with conflict resolution
  - Pilier 1 (v1.0.0) | Completed May 12
  - Backend: ✅ Complete (src-tauri/src/git/conflicts.rs + 7 Tauri commands)
  - Frontend: ✅ Complete (src/components/MergeConflictResolver.tsx)
  - Features: 3-way diff (Base/Ours/Theirs), resolve strategies (Keep Ours/Theirs/Both)
  - Status: ✅ Complete (integrated into main view)

- [x] **Stash Management** — Stash and pop working directory changes
  - Pilier 1 (v1.0.0) | Completed May 12
  - Backend: ✅ Complete (5 Tauri commands in commands/mod.rs)
  - Frontend: ✅ Complete (StashPanel.tsx created)
  - Status: ✅ Complete (integrated in Sidebar)

### UI & UX Features
- [x] **Light/Dark Theme** — Toggle between light and dark color schemes
  - Status: ✅ Complete with design tokens (May 11, 2623)
  - Tokens file: src/tokens.css
  - Classes: `.action-btn.active` added May 11

- [x] **Settings Panel** — Configure user preferences and Git settings
  - Pilier 3 (MVP) | Completed May 11
  - Redesigned with design tokens (May 11, S864)
  - Status: ✅ Complete

- [x] **Authentication Providers Tab** — Configure OAuth and Git authentication
  - Added May 12 (2622)
  - Components: ProviderSettings.tsx, GitProfileManager.tsx
  - Status: ✅ Complete (wired into SettingsPanel)

- [x] **Settings Backend** — Rust-based settings persistence
  - Pilier 3 (MVP) | Implemented May 12
  - Files: src-tauri/src/settings.rs, error.rs
  - Status: ✅ Complete (Task 1 of v1-Polish, 2576)

- [x] **Toolbar & Navigation** — Action buttons and navigation controls
  - Status: ✅ Complete
  - Components: ActionToolbar.tsx
  - Methods: onInteractiveRebase optional prop added (2449)

- [x] **Title Bar Integration** — Move controls to title bar
  - Pilier 3 (Polish) | Added May 11
  - Settings button moved to titlebar (2864)
  - Status: ✅ Complete

- [x] **Icon System** — SVG-based icon library with proper theming
  - Status: ✅ Complete
  - Fixed: settings icon changed from sun pattern to gear/slider (May 12, 2621)

- [x] **GitHub Pull Requests** — View and manage PRs from GitHub
  - Pilier 1 (v1.0.0) | Completed May 12
  - Backend: ✅ Complete (cmd_list_prs, cmd_create_pr in commands/mod.rs)
  - Frontend: ✅ Complete (PullRequestPanel.tsx created)
  - Status: ✅ Complete (integrated in right panel)

- [x] **Commit Search/Filter** — Filter commits by author, date, branch, keyword
  - Pilier 1 (v1.0.0) | Completed May 12
  - Backend: N/A (uses existing commit list)
  - Frontend: ✅ Complete (CommitFilter.tsx created)
  - Status: ✅ Complete (integrated in Graph.tsx)

### Advanced Features (Phase 3 - v1.0.0)
- [x] **Terminal Integration** — Built-in terminal for git commands
  - Completed: IntegratedTerminal.tsx with xterm.js
  - Pilier 3 | Status: ✅ Complete

- [x] **Worktrees** — Support git worktree management
  - Completed: WorktreeManager.tsx with create/remove/prune/lock/unlock
  - Pilier 3 | Status: ✅ Complete

- [x] **Submodules** — Handle git submodule management
  - Completed: SubmoduleManager.tsx with init/update/sync
  - Pilier 3 | Status: ✅ Complete

- [x] **Blame Gutter** — View commit blame information per line
  - Completed: BlameGutter.tsx integrated in Diff.tsx
  - Pilier 3 | Status: ✅ Complete

- [x] **Binary Search (Bisect)** — Find commits that introduced regressions
  - Completed: BisectUI.tsx with binary search flow
  - Pilier 3 | Status: ✅ Complete

- [x] **Semantic Search** — AI-powered commit search with embeddings
  - Completed: SemanticSearch.tsx in Sidebar
  - Pilier 2 | Status: ✅ Complete

- [ ] **Commit Highlighting** — Visual indicators for special commits
  - Planned
  - Status: 📋 Planned

### AI Features (Phase 2 - v1.0.0)
- [x] **Commit Generation** — AI-powered commit message generation
  - Completed: AIClient.tsx with multi-provider support (OpenAI, Anthropic, OpenRouter, Ollama)
  - Status: ✅ Complete

- [x] **PR Summarization** — AI-powered pull request summaries
  - Completed: PRSummaryGenerator.tsx with copy-to-clipboard
  - Status: ✅ Complete

## Landing Page (web/)

- [x] **Marketing Landing Page** — Single-page French-language landing site for Gitsu
  - Added May 13 | Stack: Vite 5 + React 18 + TypeScript strict
  - Fonts: Geist + Geist Mono via @fontsource (bundled, no Google)
  - Sections: Nav, Hero, HeroDag (animated commit graph), LogosStrip, Features (8 cards), AI, Showcase, Stats, Compare, FAQ, FinalCTA, Footer
  - Animations: DAG commit reveal loop, AI composer typing animation, scroll reveal, marquee
  - Status: ✅ Complete — `web/` directory, deploy-ready static build

## Bug Fixes & Stabilization (v1-Polish Branch)

### Full Audit — Backend Git Core & Infrastructure — 2026-10-03
- ✅ **No more lost work**: FF merge/pull, checkout and interactive rebase use safe checkouts and refuse with "Your local changes … would be overwritten" instead of force-overwriting
- ✅ **Push** reports server rejections (non-FF, protected branch) and sets upstream on first push
- ✅ **Auth**: SSH agent → key files (ed25519/ecdsa/rsa), HTTPS credential helper → stored provider PAT, bounded attempts; local/file remotes need none
- ✅ **Conflicts**: merge/cherry-pick/revert/pull keep a resolvable state; `status.conflicted`; `complete_merge`/commit honor MERGE_HEAD and cleanup state; abort works like `reset --merge`; rebase continue/abort via libgit2
- ✅ **Staging**: stage_all/stage_file handle deletions; hunk and line staging rebuilt on index blobs (CRLF-safe, errors surfaced)
- ✅ **Bisect** rewritten: checks out midpoints, good/bad/skip, own state file, restores original branch, accepts refs and short SHAs
- ✅ **Revisions**: short SHAs, refs and `HEAD` accepted everywhere (tag, branch, cherry-pick, revert, reset, bisect, rebase)
- ✅ **Checkout of remote branch** creates/reuses the local tracking branch; `is_head` correct; `origin/HEAD` hidden
- ✅ **Commit**: amend and cherry-pick keep original author; settings identity fallback; GPG/X.509/SSH signing when requested or `commit.gpgsign=true`
- ✅ **delete_branch** honors force (`git branch -d/-D` semantics)
- ✅ **Blame** honors the revision, returns 1-based lines; **undo** of a checkout returns to the previous branch
- ✅ **Concurrency**: all git work runs in `spawn_blocking`, repo lock never held during git operations, poison-tolerant locks
- ✅ **Open repos persisted** across restarts (stable ids, order, active tab); paths normalized/deduplicated; config consolidated in one app dir with migration and atomic writes
- ✅ **Clone** with auth callbacks into a chosen parent folder; terminal picks pwsh/powershell/COMSPEC, starts in repo, UTF-8 safe, exit event
- ✅ **AI**: Ollama needs no key, `base_url` honored, UTF-8-safe truncation, request timeouts
- ✅ **Errors** are clean human-readable strings; no console window flashes for `git` subprocesses

### Graph Lane Allocator Rewrite (GitKraken Parity) — 2026-07-10
- ✅ **Main branch stays straight**: commits now land on the SMALLEST lane waiting for them; side branches no longer steal the shared ancestor's lane (main used to jump lanes)
- ✅ **Multi-waiter model**: several lanes can wait on the same sha; branches run as parallel verticals until the ancestor's row, then curve into its dot (join edges)
- ✅ **No more interrupted lanes**: old "converge" arcs clipped pass-through lane verticals mid-row, leaving gaps and kinks — pass-through lanes are now always full height
- ✅ **Branch tips start at the dot** instead of hanging from the row top (incl. WIP/stash rows)
- ✅ Validated on synthetic branched history + full repo history via allocator simulation

### Graph Fluidity & Visual Polish — 2026-07-10
- ✅ **O(n²) render fixed**: `displayCommits`/`laidOutMap`/`totalLanes` were plain functions re-filtering and rebuilding a Map on every virtual-row render — now `createMemo`
- ✅ **Hover repaint cost removed**: `filter: brightness + drop-shadow` on the SVG rail forced per-row repaints while scrolling — dropped (selection ring already drawn in GraphRail)
- ✅ **Column alignment**: author/SHA/time were `auto`-sized per row (each row is its own grid) so columns drifted — fixed widths `140px 76px 64px` on header + rows, author name ellipsized
- ✅ **Filter-mode header**: header grid kept the graph column while the element was hidden — columns shifted one track; `.filtered` variant added
- ✅ **Density setting respected**: graph hardcoded 32px rows, ignoring compact/regular/comfy (`--row-h`) — row height now reactive, virtualizer re-measures on change
- ✅ **Rail legibility**: lane lines and merge arcs 1.5px → 2px (GitKraken parity)
- ✅ **WIP ring spin**: dashed ring rotated around SVG origin instead of the dot — `transform-origin` fixed

### Frontend/Backend Command Signature Audit — 2026-07-10
- ✅ **StashPanel** fully broken (snake_case args): `repo_id`/`include_untracked` → `repoId`/`includeUntracked` on list/create/pop/apply/drop
- ✅ **PullRequestPanel** PR list broken: `repo_owner`/`repo_name` → `repoOwner`/`repoName`
- ✅ **CommitContextMenu** revert/cherry-pick/reset/create-branch broken: `sha` → `commitSha`/`toSha`, `startPoint` → `fromSha`
- ✅ **GitProfileManager** apply-profile broken: passed `repoPath`, backend wants `repoId` (prop + SettingsPanel call site updated)
- ✅ **NewBranch modal** checkout checkbox was inert — now chains `cmd_checkout` after branch creation
- ✅ **Stash modal** keepIndex checkbox was inert — backend `cmd_stash_create` now accepts `keep_index` (git2 `StashFlags::KEEP_INDEX`)
- ✅ **tsconfig.json** scoped to `src/` — `tsc` no longer chokes on the separate `web/` landing page
- ✅ **cargo test compile fix**: `layout.rs` test helper missed the `refs` field added to `CommitInfo` on 2026-05-19 — suite (52 tests) green again
- ✅ **Window controls**: `core:window:allow-minimize/toggle-maximize/close` capabilities added — titlebar buttons work again
- ✅ **Clone flow**: RepoPicker now opens the cloned repo and surfaces errors as toasts (was fire-and-forget)
- ✅ **Titlebar a11y**: tab close was a `<button>` nested inside a `<button>` (invalid HTML) — now a keyboard-accessible `<span role="button">`

### Design Conformance + Feature Wiring Pass — 2026-05-19
- ✅ **6 missing backend commands registered** in invoke_handler: `cmd_start_bisect`, `cmd_bisect_good`, `cmd_bisect_bad`, `cmd_abort_bisect`, `cmd_get_blame`, `cmd_semantic_search`
- ✅ **5 modals wired** in App.tsx: `merge`, `cherry-pick`, `new-tag`, `rebase`, `add-worktree`
- ✅ **3 new modal components** created: `MergeModal.tsx`, `CherryPickModal.tsx`, `NewTag.tsx`
- ✅ **StashActions modal** created and wired — stash pop/apply/drop from sidebar
- ✅ **SemanticSearch** field mismatch fixed: `subject` → `message`
- ✅ **BisectModal** now reads returned `BisectStatus` (currentSha, remainingCount, testedCount)
- ✅ **BisectBanner** Good/Bad/Skip buttons update state from returned status; fixed icon
- ✅ **DnD wired** on commit rows (Graph.tsx), branch rows (Sidebar.tsx), file rows (Staging.tsx)
- ✅ **PR panel** moved inside `app-main` with `position:absolute` — no longer covers titlebar+toolbar
- ✅ **Terminal tab strip** redesigned: `0 4px` padding, `11.5px` font, active tab `margin-top:-1px`, terminal icon, close chevron
- ✅ **Modal card** background corrected to `var(--bg)` (was `var(--bg-2)`)
- ✅ **Modal close button** resized to `28×28` (was `24×24`)
- ✅ **Modal footer** gap corrected to `10px` (was `8px`)
- ✅ **Bisect banner** gap `12px`, progress bar background matches design, button sizes/weights corrected
- ✅ **Bisect meta** color corrected to `var(--fg-2)` (was `var(--fg-3)`)

### Foundation Rewrite — 2026-05-18
- ✅ Design tokens renamed to match handoff (`--bg`, `--fg`, `--accent-soft`, etc.)
- ✅ New semantic tokens: `--feat`, `--fix`, `--chore`, `--added`, `--removed`, `--row-h`, `--radius-*`, `--shadow-*`
- ✅ New keyframe animations: `gitsu-fadein`, `gitsu-slideover`, `gitsu-pulse`, `gitsu-spin`, `gitsu-shimmer`, `gitsu-dashflow`
- ✅ `appStore.ts`: merged settings + workspace globals + modal/toast state
- ✅ `repoStore.ts`: rewritten with per-tab UI state (diffMode, blameOn, bisect, commitDraft, sidebarSections)
- ✅ `dragStore.ts`: new DnD state store
- ✅ `types.ts`: new DTO types (CommitDTO, BranchDTO, FileChangeDTO, PRDTO, HunkDTO, BlameLineDTO)
- ✅ `@tanstack/solid-virtual` added to dependencies
- ⚠️ WorkspaceManager operations (create/rename/delete workspace) temporarily stubbed — will be reimplemented in future task

- [x] **UI Polish — Search bars consolidation + design token restyling** — May 13
  - Removed 2 dead search bars (Sidebar "Find anything…" + ActionToolbar global search)
  - SemanticSearch moved into collapsible "AI Search" Section in sidebar
  - Fixed stash error on repo open: `cmd_list_stashes` was called with wrong param `repoId` instead of `repo_id`, duplicate call removed (StashPanel handles it)
  - StashPanel, GitProfileManager, CommitFilter fully restyled with design tokens (removed Tailwind classes)
  - Kept: GraphToolbar filter (works), SemanticSearch (works, now collapsible)

- [x] **Settings Icon Fix** — Changed sun pattern to proper gear icon
  - Fixed May 12 (2621)
  - File: src/assets/Icon.settings.tsx

- [x] **Stale SHA on Repo Switch** — Fix "revspec not found" errors
  - Fixed May 12, commit c172a1c
  - File: src/components/Diff.tsx
  - Solution: Stale-SHA guards after async invoke + silent clear on revspec errors

- [x] **0 Changes / 0 Staged Bug** — Untracked files not counted
  - Fixed May 12 (2537)
  - Issue: "0 Changes" display ignored untracked files in count

- [x] **Tab Navigation Bugs** — Close tab shows empty state, open from recent shows empty state
  - Identified May 11 (2518, 2509)
  - Status: 🚧 In Progress

- [x] **WIP Row Click Propagation** — Click on WIP row now opens Diff
  - Fixed May 11, commit 8930071
  - File: src/components/FileList.tsx

- [x] **Selected Commit Reset on Tab Switch** — Clear stale selection state
  - Fixed May 11, commit 0e60645
  - File: src/store/repoStore.ts

---

## How to Update This File

**When adding a feature:**
```markdown
- [ ] **Feature Name** — Brief description
  - Issue: (link to issue if applicable)
  - Files: (modified/created files)
  - Status: 📋 Planned / 🚧 In Development / ✅ Complete
```

**When marking complete:**
1. Change `[ ]` to `[x]`
2. Add completion date and commit hash
3. Add relevant files/components modified

**When fixing a bug:**
1. Add to "Bug Fixes & Stabilization" section
2. Include commit hash and date
3. Reference the affected files

**Template for new features:**
```markdown
- [ ] **Feature Name** — One-line description
  - Pilier (if applicable) | Timeline
  - Components: List.tsx, Engine.rs
  - Status: 📋 Planned / 🚧 In Development
```

See `.claude/CLAUDE.md` for automated tracking instructions.
