# Changelog

All notable changes to Gitsu are documented in this file.

## [1.0.0] - 2026-05-12

### 🎉 Initial Release — v1.0.0 MVP Complete

Gitsu v1.0.0 is a feature-rich Git desktop client built with Tauri + SolidJS, designed to be blazing-fast and intuitive. This release includes all core features needed for professional Git workflow management.

### ✨ Core Features

#### Repository Management
- **Multi-Repo Tabs** — Open and switch between multiple repositories simultaneously with instant context switching
- **Repository Browser** — Search and open repositories with fuzzy matching
- **Drag & Drop Support** — Drag folders directly into Gitsu to open repositories
- **Recent Repositories** — Quick access to recently used repositories

#### Commit & History Visualization
- **Interactive Commit Graph** — Visualize commit history with branch lanes and merge visualization
  - Supports 100k+ commits with sub-second rendering
  - Click to select commits and view details
  - Real-time updates on branch changes
- **Diff Viewer** — Side-by-side or inline diff with syntax highlighting
  - Blame gutter showing author and commit info per line
  - Split and inline diff modes
  - Handles binary files gracefully
- **Working Directory Status** — Real-time display of staged, unstaged, and untracked changes
- **WIP (Work in Progress) Display** — View uncommitted changes in the diff panel

#### Advanced Git Operations
- **Branch Management** — Create, delete, rename, and switch branches
- **Merge & Conflict Resolution** — Full 3-way diff merger with keep ours/theirs/both strategies
- **Interactive Rebase** — Drag-and-drop rebase UI with pick, squash, fixup, reword, drop, and exec actions
- **Stash Management** — Create, apply, pop, and drop stashes with message support
- **Push/Pull/Fetch** — Full support for SSH and HTTPS authentication with credential storage
- **Binary Search (Bisect)** — Find commits that introduced regressions with guided UI
- **Tag Management** — Create and manage git tags

#### GitHub Integration
- **Pull Requests Panel** — View GitHub PRs with filtering and status indicators
- **PR Auto-Detection** — Automatically detects GitHub/GitLab/Bitbucket repositories
- **OAuth Support** — GitHub authentication for seamless PR management

#### Commit Management
- **Search & Filter** — Filter commits by author, date, branch, and keyword
- **Semantic Search** — AI-powered commit search with keyword-based embeddings
- **Commit Details Modal** — View full commit metadata including diffs, parents, and author info

#### AI-Powered Features
- **AI Commit Messages** — Generate commit messages with multi-provider AI (OpenAI, Anthropic, OpenRouter, Ollama)
- **AI PR Summaries** — Auto-generate PR descriptions from commits

#### Power User Features
- **Integrated Terminal** — Built-in terminal with proper PTY support for git commands
- **Worktree Management** — Create, remove, lock, and manage git worktrees
- **Submodule Management** — Initialize, update, and sync git submodules
- **Settings Persistence** — Save preferences (theme, AI provider, auth tokens) locally

### 🎨 UI/UX Features
- **Light/Dark Theme** — Toggle between light and dark modes with design tokens
- **Settings Panel** — Comprehensive configuration for git, auth, and UI preferences
- **Tab Navigation** — Multi-repo tab switching with proper state management
- **Title Bar Integration** — Native title bar with settings access
- **Toast Notifications** — Real-time feedback for all git operations
- **Icon Library** — SVG-based icons with proper theming

### 🔧 Technical Highlights
- **Cross-Platform** — Native support for macOS, Linux, and Windows
- **Performance** — O(n) graph rendering with virtualization; 100k commits in <1s
- **Security** — SSH key and credential storage in OS keyrings; no plaintext passwords
- **Build System** — Vite + Tauri 2 with vendored libgit2
- **Memory Efficient** — Optimized for large repositories (~200MB for 100k commits)

### 🐛 Bug Fixes
- Fixed "revspec not found" errors on repository switching with stale-state guards
- Fixed "0 Changes" display not counting untracked files
- Fixed tab navigation bugs when closing repos
- Fixed WIP row click propagation to diff panel
- Fixed stale commit selection on tab switch

### 📊 Performance Benchmarks
- Graph rendering: 100k commits < 1s
- Commit parsing: ~500ms for 100k commits
- Memory usage: ~200MB for 100k-commit repository
- Startup time: <500ms with database cache

### 📝 Known Limitations
- Code Review UI not implemented (planned for v1.1)
- Annotations/Comments not yet supported
- Submodule diffs limited to status display
- No cherry-pick UI (command-line only)

### 🔄 Dependencies
- **Frontend**: SolidJS, Vite, TailwindCSS
- **Backend**: Rust 1.77+, git2-rs, Tauri 2, tokio
- **Terminal**: xterm.js + portable-pty
- **Auth**: System keyrings (macOS/Linux/Windows), SSH agent support
- **AI**: OpenAI, Anthropic, OpenRouter, Ollama API integrations

### 🚀 Installation
Pre-built installers available for:
- macOS (Intel & Apple Silicon) - `.dmg`
- Windows (x64) - `.msi` installer
- Linux (x64) - AppImage or system package manager

### 🙏 Acknowledgments
Built with Tauri 2, SolidJS, git2-rs, and many open-source libraries. Special thanks to the Tauri, git2, and SolidJS communities.

---

## Future Roadmap

### v1.1.0 (Planned)
- [ ] Code Review UI with inline comments
- [ ] Annotations and commit markers
- [ ] Enhanced cherry-pick UI
- [ ] Performance monitoring dashboard
- [ ] Plugin system for extensions

### v1.2.0 (Planned)
- [ ] GitFlow workflow support
- [ ] Commit graph customization
- [ ] Advanced filtering (regex, date ranges)
- [ ] Workspace bookmarks
- [ ] Performance profiling tools

---

**Questions or issues?** Visit [github.com/jrmy-dev/gitsu](https://github.com/jrmy-dev/gitsu) to report bugs or request features.
