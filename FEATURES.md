# Gitsu Features Registry

**Last Updated**: 2026-05-12 | **Status**: v1.0.0 RELEASED — All Core Features Complete ✅

This document serves as the single source of truth for all features in Gitsu. Update this file whenever you add, modify, or remove a feature.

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
