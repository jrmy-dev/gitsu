# Gitsu

[![CI](https://github.com/jrmy-dev/gitsu/actions/workflows/ci.yml/badge.svg)](https://github.com/jrmy-dev/gitsu/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/jrmy-dev/gitsu?sort=semver)](https://github.com/jrmy-dev/gitsu/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

Gitsu is a fast, full-featured desktop Git client for Windows, macOS and Linux. It is free and open source (MIT), with no account, no subscription and no telemetry.

Website: [gitsu.byjrmy.dev](https://gitsu.byjrmy.dev)

It pairs a lane-based commit graph that scales to large histories with a complete everyday workflow: staging down to single lines, a three-way merge tool, interactive rebase and history rewriting from the graph, stash, bisect, worktrees, submodules, Git LFS, signing, pull requests and issues for GitHub, GitLab and Bitbucket, an integrated terminal, and side-by-side coding-agent sessions. An optional AI assistant talks only to the provider you configure (a local Ollama server included) and only when you click.

Gitsu is built with Tauri 2, Rust (libgit2 plus the Git command line where Git's own behavior matters) and SolidJS.

## Screenshots

![Gitsu: commit graph, diff panel and changes panel, dark theme](docs/assets/graph-dark.png)

| Light theme | Conflict resolver |
|:-:|:-:|
| ![Commit graph, light theme](docs/assets/graph-light.png) | ![Conflict resolver during a merge](docs/assets/conflicts.png) |

The screenshots are captured from the real app on a generated fixture repository (`pnpm screenshots`, see [DEVELOPMENT.md](./docs/DEVELOPMENT.md#screenshots--pnpm-screenshots)).

## Highlights

**History**
- Commit graph with paged, unlimited history, the checked-out (or pinned) branch on the left lane, merge curves, branch / tag / stash pills and one WIP row per worktree
- Full-history search (`author:`, `message:`, `sha:`, `file:` terms), author filter, hide / show / solo refs, configurable columns, signature badges
- File history across renames, blame for any file, file view with syntax highlighting, image diff and Markdown preview, a built-in editor
- Drag a branch or commit onto another ref for a menu of the actions that apply: merge, rebase, fast-forward, push, reset, compare, cherry-pick, pull request

**Working tree and commits**
- Stage, unstage or discard whole files, hunks or selected lines; list or tree view; ignore, rename, delete to trash, restore files from any commit
- Commit composer with Conventional Commits / Gitmoji templates, amend, co-authors, `commit.template`, Git hooks run like the Git CLI, OpenPGP / X.509 / SSH signing
- Undo and redo of the last operation, an activity log of every operation and Git command

**Branches, remotes and rewriting**
- Branch switcher, fetch / pull (fast-forward, merge or rebase, autostash) / push with credential prompts and cancel, push to any or all remotes, upstream management, remote management, tags (signed, pushed or deleted per remote)
- Merge (including squash), rebase, interactive rebase, reword / edit / move / fixup / squash / drop from the graph, interactive cherry-pick, revert, reset, patches (`format-patch`, `am`, `apply`)
- Conflict resolver with a three-way merge tool, bulk Ours / Theirs, external merge tools, and a conflict prediction that warns before you merge or rebase

**Repositories**
- Tabs (renamable, worktree groups), a repository management view with favorites, project folders, workspaces and bulk fetch / pull, a welcome screen, a command-line launcher
- Stash (partial, rename, take one file), bisect (manual or with a test command), worktrees, submodules, GitFlow without the git-flow tool, sparse checkout, Git LFS, repository maintenance, Git config editor, per-repository settings

**Hosting**
- GitHub, GitLab and Bitbucket Cloud accounts, plus self-hosted GitHub Enterprise Server and GitLab: clone from your account, create the remote repository, fork, pull request view (review, comment, merge, check out), pull request and CI pills on branches, issues, a Launchpad across all accounts, web links

**Terminal and agents**
- Integrated terminal with several sessions per repository and Git autocomplete
- Agent sessions: run Claude Code, Codex, Gemini CLI, OpenCode, GitHub Copilot CLI, Cursor Agent or any command in its own worktree and terminal, with live status for Claude Code, Codex, GitHub Copilot CLI and OpenCode

**AI (optional)**
- Commit messages, commit composition (split working changes into atomic commits), explanations of commits, branches, stashes and changes, conflict resolution suggestions, pull request descriptions, release notes and stash messages, with OpenRouter, Anthropic, OpenAI, Google Gemini, Azure OpenAI or a local Ollama server

**Everyday comfort**
- Command palette with every action, rebindable shortcuts, Dark / Light / System themes, density, zoom, date formats, desktop notifications for long background operations, automatic update checks

The exact state of every feature, including the known limitations, is in [FEATURES.md](./FEATURES.md). The [User Guide](./docs/USER_GUIDE.md) explains each one.

## Install

Installers for every release are attached to [GitHub Releases](https://github.com/jrmy-dev/gitsu/releases):

| Platform | Files |
|----------|-------|
| Windows 10 / 11 (x64, ARM64) | `.msi` or `-setup.exe` |
| macOS (universal: Apple Silicon and Intel) | `.dmg` |
| Linux (x86_64, ARM64) | `.AppImage`, `.deb`, `.rpm` |

The installers are **not code-signed**:

- **Windows** — SmartScreen may show "Windows protected your PC". Click **More info**, then **Run anyway**. Gitsu needs the Microsoft Edge WebView2 runtime, which ships with Windows 11 and recent Windows 10 updates; the installer downloads it when it is missing.
- **macOS** — Gatekeeper blocks the first launch. Control-click Gitsu in Applications and choose **Open**, or allow it in **System Settings › Privacy & Security**. If macOS reports the app as "damaged", remove the quarantine flag: `xattr -dr com.apple.quarantine /Applications/Gitsu.app`.
- **Linux** — make the AppImage executable (`chmod +x Gitsu_*.AppImage`). The `.deb` / `.rpm` packages pull in WebKitGTK through your package manager.

**Git.** Gitsu embeds libgit2, so browsing, staging, committing, branching, merging and syncing work without Git installed. Install [Git](https://git-scm.com) (2.36 or later recommended) and keep it on your `PATH` for everything that runs the Git command line: hooks, interactive rebase and history rewriting, cherry-pick sequences, patches, file history, worktrees, submodules, sparse checkout, maintenance and Git profiles. Git LFS needs `git-lfs`; signing needs `gpg`, `gpgsm` or `ssh-keygen` depending on `gpg.format` (on Windows, the copies bundled with Git for Windows are used when they are not on `PATH`).

**Command line.** Running the Gitsu executable with a folder opens that repository, as a tab of the running window when Gitsu is already open. The installers do not add Gitsu to `PATH`; see the [User Guide](./docs/USER_GUIDE.md#opening-cloning-and-creating-repositories).

## Updates

Gitsu checks GitHub Releases shortly after startup and every 6 hours (turn it off, or check now, in **Settings › About**). When a newer version exists, a bar above the status bar offers **View release**, **Remind me later** and **Skip this version**. In builds signed for updates it also offers **Download and install**: the package is downloaded, its signature is verified against the public key built into the app, it is installed and **Restart now** finishes the update. After an update, **What's new** shows the release notes since the version you had.

## Build from source

Prerequisites (the versions CI uses):

- **Rust** stable via [rustup](https://rustup.rs) (the crate declares `rust-version = 1.77.2`)
- **Node.js** 22 and **pnpm** 11
- **Git** on `PATH` (the Rust tests use it)
- Platform dependencies:
  - **Windows** — Microsoft C++ Build Tools ("Desktop development with C++") and the WebView2 runtime
  - **macOS** — Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Debian / Ubuntu)**:
    ```sh
    sudo apt-get install -y build-essential curl wget file pkg-config libssl-dev libdbus-1-dev \
      libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev libxdo-dev patchelf
    ```
    See the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for other distributions.

```sh
git clone https://github.com/jrmy-dev/gitsu.git
cd gitsu
pnpm install
pnpm tauri dev     # development build with hot reload (Vite on http://localhost:1420)
pnpm tauri build   # release build; installers land in src-tauri/target/release/bundle/
```

Tests, quality gates, the end-to-end suite and the release process are described in [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md).

## Quick start

1. Launch Gitsu. The welcome screen offers **Open repository…** (Ctrl+O / ⌘O), **Clone repository…**, **New repository…** and your recent repositories; you can also drop a folder on the window.
2. The graph shows the history. Click a commit to see its files and diff; double-click (or Enter) for its details.
3. Edit files. Changes appear in the right panel: tick a file to stage it, or stage hunks and lines from the diff.
4. Write a message in the composer and press **Commit** (Ctrl+Enter / ⌘Enter); tick **push after** to push in the same step.
5. Press **Ctrl+P / ⌘P** for the command palette: every action is there with its shortcut.

## Keyboard shortcuts

`Mod` is **Ctrl** on Windows and Linux and **⌘** on macOS. The most used defaults:

| Action | Shortcut |
|--------|----------|
| Command palette | Mod+P |
| Open / switch repository | Mod+O / Mod+Shift+O |
| Fetch / Pull / Push | Mod+Shift+F / Mod+Shift+L / Mod+Shift+K |
| New branch | Mod+B |
| Stage all / unstage all | Mod+Shift+S / Mod+Shift+U |
| Stage all and commit | Mod+Shift+Enter |
| Commit (in the composer) | Mod+Enter |
| Undo / redo | Mod+Z / Mod+Y |
| Find in commit graph / search history | Mod+F / Mod+Alt+F |
| File history | Mod+Shift+H |
| Toggle terminal | Mod+` |
| Keyboard shortcuts overlay | Mod+/ |
| Settings | Mod+, |

Every binding can be changed in **Settings › Shortcuts**. The full list is in the [User Guide](./docs/USER_GUIDE.md).

## Privacy and AI

- **Local-first.** Git operations run on your machine. There is no telemetry, no analytics and no account.
- **Network access** happens only for your Git remotes (fetch, pull, push, clone, and auto-fetch every 10 minutes by default — 0 disables it), the hosting APIs of the accounts you connect, the update check against GitHub Releases (can be turned off), and your AI provider when you use an AI feature. Author avatars are generated locally; no e-mail hash is sent anywhere.
- **Secrets** — personal access tokens and AI keys are stored in the OS credential store (Windows Credential Manager, macOS Keychain, Secret Service / keyutils on Linux), never in Gitsu's configuration files. HTTPS passwords you choose to remember go to your Git credential helper.
- **AI only when you click.** No AI feature runs on its own. The first time you use each feature, Gitsu shows what it will send (provider, model, endpoint, number of files and size) and asks you to confirm. Files that look like secrets (`.env` files, private keys, certificates, keystores, credential files, anything containing a private key block) are never sent. Inputs are capped (8,000 tokens by default, configurable). **Search history** is a local keyword search and calls no AI. With Ollama, nothing leaves your machine.

Settings live in `%APPDATA%\gitsu` (Windows), `~/Library/Application Support/gitsu` (macOS) or `~/.config/gitsu` (Linux).

## Documentation

- [User Guide](./docs/USER_GUIDE.md) — every feature by task, shortcuts, troubleshooting
- [Architecture](./docs/ARCHITECTURE.md) — modules, data flows and security model
- [Development](./docs/DEVELOPMENT.md) — setup, tests, end-to-end suite, release process
- [Contributing](./docs/CONTRIBUTING.md) — workflow, commit convention, pull request checklist
- [Feature registry](./FEATURES.md) — status of every feature
- [Changelog](./CHANGELOG.md)

## Contributing

Bug reports, fixes and features are welcome. Read [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) first: Conventional Commits, tests for behavior changes, and an updated [FEATURES.md](./FEATURES.md).

## License

[MIT](./LICENSE)
