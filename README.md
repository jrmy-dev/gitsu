# Gitsu — v1.0.0

**A blazing-fast, AI-augmented Git client. GitKraken parity with zero subscription.**

[![MIT License](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![Rust](https://img.shields.io/badge/rust-1.77+-orange)](https://rust-lang.org)
[![Status](https://img.shields.io/badge/status-v1.0.0%20stable-brightgreen)](https://github.com/jrmy-dev/gitsu/releases)

---

## ✨ What is Gitsu?

Gitsu is a modern Git desktop client that combines **blazing-fast performance**, **beautiful UI**, and **AI-powered features**. Built with Tauri + Rust + SolidJS, it's designed to be:

- **⚡ Ultra-fast** — 100k commits rendered in <1s
- **🤖 AI-powered** — Generate commits, summarize PRs
- **🎨 Beautiful** — Dark/light theme, native look & feel
- **🔒 Private** — Local-first, no cloud dependency
- **💰 Free** — MIT licensed, no subscription

---

## 🚀 v1.0.0 Features

### Core Git Operations
✅ **Multi-Repo Management** — Open and switch between repos instantly  
✅ **Commit Graph** — Interactive visualization with 100k+ commit support  
✅ **Diffs** — Inline/split view with syntax highlighting and blame gutter  
✅ **Push/Pull/Fetch** — Full support for SSH and HTTPS auth  
✅ **Branches** — Create, delete, switch, rename  
✅ **Stash** — Create, apply, pop, drop with messages  
✅ **Interactive Rebase** — Drag-and-drop UI with pick/squash/fixup/reword/drop  
✅ **Merge & Conflicts** — 3-way diff resolver  
✅ **Tags** — Create and manage git tags  

### Advanced Features
✅ **Semantic Search** — AI-powered commit search with embeddings  
✅ **Commit Filter** — Filter by author, date, branch, keyword  
✅ **GitHub Integration** — View/manage PRs, auto-detect repos  
✅ **Terminal** — Built-in terminal with proper PTY support  
✅ **Worktrees** — Create, remove, lock, manage  
✅ **Submodules** — Initialize, update, sync  
✅ **Binary Search (Bisect)** — Find regression-introducing commits  
✅ **Blame** — Per-line commit info in diffs  

### AI Features
✅ **Commit Generation** — Multi-provider AI (OpenAI, Anthropic, OpenRouter, Ollama)  
✅ **PR Summarization** — Auto-generate PR descriptions  
✅ **Settings** — Configure AI provider and API keys  

### UI/UX
✅ **Light/Dark Theme** — Toggle with design tokens  
✅ **Settings Panel** — Git config, auth, preferences  
✅ **Toast Notifications** — Real-time operation feedback  
✅ **Tab Navigation** — Multi-repo context switching  
✅ **Title Bar Controls** — Settings and workspace access  

---

## 📦 Installation

### macOS
```bash
# Intel
wget https://github.com/jrmy-dev/gitsu/releases/download/v1.0.0/gitsu_1.0.0_x64.dmg

# Apple Silicon
wget https://github.com/jrmy-dev/gitsu/releases/download/v1.0.0/gitsu_1.0.0_aarch64.dmg
```

### Windows
```bash
wget https://github.com/jrmy-dev/gitsu/releases/download/v1.0.0/gitsu_1.0.0_x64-setup.msi
```

### Linux
```bash
wget https://github.com/jrmy-dev/gitsu/releases/download/v1.0.0/gitsu_1.0.0_x64.AppImage
chmod +x gitsu_1.0.0_x64.AppImage
./gitsu_1.0.0_x64.AppImage
```

Or use your distro's package manager:
```bash
# Fedora/RHEL
sudo dnf install gitsu

# Ubuntu/Debian
sudo apt install gitsu

# Arch
sudo pacman -S gitsu
```

---

## 🛠️ Development Setup

### Prerequisites
- **Node.js** 20+ ([nodejs.org](https://nodejs.org))
- **pnpm** 8+ (`npm i -g pnpm`)
- **Rust** 1.77+ ([rustup.rs](https://rustup.rs))
- **Tauri prerequisites** ([tauri.app/start/prerequisites](https://tauri.app/start/prerequisites/))

### Clone & Install
```bash
git clone https://github.com/jrmy-dev/gitsu.git
cd gitsu
pnpm install
```

### Development Mode
```bash
pnpm tauri dev
```

Hot reload enabled. Edit `src/` or `src-tauri/src/` and changes appear instantly.

### Production Build
```bash
pnpm tauri build
```

Outputs to `src-tauri/target/release/bundle/`.

### Testing
```bash
# Frontend tests
pnpm test

# Backend tests
cd src-tauri && cargo test
```

---

## 🎯 Architecture

### Frontend
- **SolidJS** — Lightweight reactive framework with minimal overhead
- **Vite** — Sub-100ms HMR for snappy development
- **TailwindCSS** — Utility-first styling with design tokens
- **xterm.js** — Terminal emulation for built-in terminal

### Backend
- **Tauri 2** — Lightweight desktop framework with Rust bridge
- **git2-rs** — Native libgit2 bindings (vendored, no external git dependency)
- **tokio** — Async runtime for concurrent operations
- **keyring** — OS keyring integration for credential storage
- **portable-pty** — Cross-platform PTY for terminal support

### Key Design Decisions
- **No Electron** — Tauri is 10x smaller and faster
- **Vendored libgit2** — No external git dependency, works offline
- **Local-first** — All data stays on your machine
- **SolidJS over React** — 3x smaller bundle, reactivity without hooks

---

## 🔐 Security

### Credential Storage
- **SSH Keys** — Stored in `~/.ssh` (you control them)
- **GitHub Tokens** — Stored in OS keyring (Keychain/Secret Service/Credential Manager)
- **SSH Passphrases** — Optionally cached in OS keyring
- **No Cloud** — No telemetry, no home-phoning

### Encryption
- All credentials at rest use OS keyring encryption
- SSH agent support for passphrases
- HTTPS certificates validated like git does

---

## 📊 Performance

| Operation | Time | Notes |
|-----------|------|-------|
| Graph render (100k commits) | <1s | Virtualized rendering |
| Commit parsing (100k) | ~500ms | Parallel processing |
| Startup | <500ms | With cache |
| Memory (100k commits) | ~200MB | Optimized data structures |
| Diff render (10k LOC) | <200ms | Syntax highlighting included |

---

## 🤝 Contributing

We welcome contributions! See [CONTRIBUTING.md](./docs/CONTRIBUTING.md) for guidelines.

### Quick Start
1. Fork the repo
2. Create a feature branch (`git checkout -b feat/amazing-feature`)
3. Make changes and test locally
4. Submit a PR with description

### Areas to Contribute
- Bug fixes (always welcome!)
- Performance improvements
- New git features (cherry-pick UI, stash previews, etc.)
- Theme/icon improvements
- Documentation

---

## 📚 Documentation

- **[FEATURES.md](./FEATURES.md)** — Complete feature checklist and status
- **[CHANGELOG.md](./CHANGELOG.md)** — Release notes and version history
- **[MVP Spec](./docs/gitsu-mvp.md)** — Original v1.0.0 requirements
- **[Contributing Guide](./docs/CONTRIBUTING.md)** — Development standards

---

## 🗺️ Roadmap

### v1.1.0 (Q3 2026)
- Code Review UI with inline comments
- Annotations and commit markers
- Enhanced cherry-pick UI
- Commit signature verification
- Performance monitoring

### v1.2.0 (Q4 2026)
- GitFlow workflow templates
- Commit graph customization (filters, layouts)
- Workspace bookmarks
- Plugin system
- Dark mode improvements

### v2.0.0 (2027)
- Distributed collaboration features
- Code quality metrics
- Team notifications
- Cloud sync (opt-in)

---

## ❓ FAQ

**Q: How is Gitsu different from GitKraken?**  
A: Gitsu is open-source, free, privacy-focused, and faster. No subscription required.

**Q: Does Gitsu require internet?**  
A: No. All operations are local. Internet only needed for GitHub/GitLab PRs and AI features.

**Q: Can I use Gitsu offline?**  
A: Yes! All core git operations work offline. GitHub PR integration requires internet.

**Q: How do I report bugs?**  
A: Open an issue at [github.com/jrmy-dev/gitsu/issues](https://github.com/jrmy-dev/gitsu/issues).

**Q: Can I customize keybindings?**  
A: Not yet (v1.1 feature). Currently uses standard GitHub keybindings.

**Q: What about GPG signing?**  
A: Git's native signing support works. Manual signing UI coming in v1.1.

---

## 📄 License

MIT © 2026 Gitsu contributors

---

## 💖 Support

If Gitsu saves you time, consider:
- ⭐ Star this repo
- 📢 Tell friends/teammates about it
- 🐛 Report bugs and suggest features
- 💬 Contribute code

**Happy git-ing!** 🦑
