# Gitsu

[![CI](https://github.com/jrmy-dev/gitsu/actions/workflows/ci.yml/badge.svg)](https://github.com/jrmy-dev/gitsu/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/jrmy-dev/gitsu?include_prereleases&sort=semver)](https://github.com/jrmy-dev/gitsu/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

Gitsu is a free, open-source (MIT) desktop Git client for Windows, macOS and Linux. It pairs a GitKraken-style commit graph with a complete working-tree and branch workflow — staging down to single lines, merge and rebase with a conflict resolver, interactive rebase, stash, bisect, worktrees — and an optional AI assistant that only talks to the provider you configure (including a local Ollama server). It is built with Tauri 2, Rust and libgit2 on the backend and SolidJS on the frontend.

> **Status: early, pre-1.0.** Gitsu is usable day to day but young. Expect rough edges and breaking changes between minor versions. Keep backups of work you cannot afford to lose, and please [report bugs](https://github.com/jrmy-dev/gitsu/issues). The exact state of every feature — including what is partial or missing — is tracked in [FEATURES.md](./FEATURES.md).

![Commit graph, dark theme](docs/assets/graph-dark.png)

<details>
<summary>More screenshots</summary>

![Commit graph, light theme](docs/assets/graph-light.png)
![Conflict resolver](docs/assets/conflicts.png)

</details>

## Features

**History graph**
- Lane-based commit graph with the checked-out branch pinned to the left, merge and fork curves, branch/tag/stash pills and a WIP row for uncommitted changes
- Scopes: All, Local (hides remote-only commits), Current (only what HEAD can reach)
- Search by message, author, e-mail, SHA prefix or ref name; non-matching rows are dimmed and Enter / Shift+Enter jump between matches
- Keyboard navigation, commit details, per-line blame on committed files

**Working tree and staging**
- Staged, unstaged, untracked and conflicted files with status badges
- Stage or unstage whole files (checkbox, drag and drop, Stage all / Unstage all)
- Stage a single hunk or a selection of lines from the diff viewer
- Discard changes with confirmation; inline and split diff views

**Commit composer**
- Conventional Commits, Gitmoji or free-form templates with a 72-character ruler
- Amend the last commit, "Stage all & commit" when nothing is staged, optional push after commit, Ctrl+Enter / ⌘Enter
- Optional AI-suggested message from the staged diff

**Branches, tags and remotes**
- Create, check out (remote branches get a local tracking branch), rename, delete (with a force prompt for unmerged branches), delete on the remote
- Fetch, pull, push; first push offers to publish the branch and set its upstream; periodic auto-fetch
- Lightweight and annotated tags; push one or all tags; delete locally or on the remote

**Merge, rebase and history rewriting**
- Merge local or remote branches (fast-forward when possible)
- Rebase the current branch onto another, with continue, skip and abort
- Interactive rebase: reorder, pick, reword, squash, fixup, drop
- Cherry-pick, revert, soft/mixed/hard reset, and Undo of the last operation based on the reflog
- Every operation refuses to overwrite uncommitted work and names the blocking files instead

**Conflict resolver** — per-file Ours / Theirs / Both / Edit with a three-pane view (ours, base, theirs); completes the merge, cherry-pick or revert, or continues the rebase. A banner stays visible while an operation is in progress.

**Stash** — create (with message, keep index, include untracked), apply, pop, drop; stashes are drawn in the graph.

**Bisect** — mark Good / Bad / Skip until the first bad commit is found; the session survives an app restart.

**Worktrees and submodules** — list, add, remove and prune worktrees; list submodules, initialize/update them and sync their URLs.

**Integrated terminal** — a real PTY shell that starts in the active repository and follows the app theme.

**Pull requests** — list open pull/merge requests and create new ones for GitHub, GitLab and Bitbucket remotes (github.com, gitlab.com and bitbucket.org only).

**AI assistant (optional)** — commit message suggestions with OpenRouter, Anthropic, OpenAI or a local Ollama server. Nothing is sent until you click.

**Multi-repository tabs** — open several repositories at once; tabs are restored on startup and show a dirty indicator.

**Themes and density** — Dark, Light or System theme; compact, regular or comfy row density.

**Keyboard shortcuts** — see below.

Not there yet (see [FEATURES.md](./FEATURES.md) for the full list): creating a new repository, adding/removing remotes, workspaces UI, self-hosted GitLab/GitHub Enterprise, the interactive rebase `edit` action, custom key bindings.

## Install

Installers for every release are attached to [GitHub Releases](https://github.com/jrmy-dev/gitsu/releases):

| Platform | Files |
|----------|-------|
| Windows (x64) | `.msi` or `-setup.exe` |
| macOS (universal: Apple Silicon and Intel) | `.dmg` |
| Linux (x86_64) | `.AppImage`, `.deb`, `.rpm` |

The builds are **not code-signed** yet:

- **Windows** — SmartScreen may show "Windows protected your PC". Click **More info**, then **Run anyway**. Gitsu needs the Microsoft Edge WebView2 runtime, which ships with Windows 10 (recent updates) and 11; the installer downloads it if it is missing.
- **macOS** — Gatekeeper blocks the first launch. Right-click (Control-click) Gitsu in Applications and choose **Open**, or allow it in **System Settings › Privacy & Security**. If macOS reports the app as "damaged", remove the quarantine flag: `xattr -dr com.apple.quarantine /Applications/Gitsu.app`.
- **Linux** — make the AppImage executable (`chmod +x Gitsu_*.AppImage`). The `.deb`/`.rpm` packages pull in WebKitGTK through your package manager.

Gitsu embeds libgit2, so most operations work without Git installed. The **Git command line must be on your `PATH`** for worktrees, submodule init/update, applying Git profiles, and continuing a multi-commit cherry-pick/revert started outside Gitsu. Commit signing needs `gpg`, `gpgsm` or `ssh-keygen` depending on your `gpg.format`.

## Build from source

Prerequisites (the versions CI uses):

- **Rust** stable (via [rustup](https://rustup.rs); the crate declares `rust-version = 1.77`)
- **Node.js** 22 and **pnpm** 11
- **Git** on `PATH` (also required by some Rust tests)
- Platform dependencies:
  - **Windows** — Microsoft C++ Build Tools ("Desktop development with C++") and the WebView2 runtime
  - **macOS** — Xcode Command Line Tools (`xcode-select --install`)
  - **Linux (Debian/Ubuntu)** — the packages installed by the release workflow plus the usual Tauri toolchain:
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

More in [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md).

## Quick start

1. Launch Gitsu and click **Open Repository…** (or press Ctrl+O / ⌘O). Browse to a folder, paste a path, pick a recent repository, switch to the **Clone** tab, or simply drop a folder on the window.
2. The graph shows the history. Click a commit to see its files and diff; double-click (or Enter) for details.
3. Edit files. Changes appear in the right panel: tick a file to stage it, or select it and stage individual hunks or lines from the diff.
4. Write a message in the composer and press **Commit** (Ctrl+Enter / ⌘Enter). Tick **push after** to push in the same step.
5. Use the toolbar for Fetch, Pull, Push, New branch, Merge, Interactive rebase, Cherry-pick, Stash, Tag, Bisect and the conflict resolver.

The [User Guide](./docs/USER_GUIDE.md) covers every feature.

## Keyboard shortcuts

`Mod` is **Ctrl** on Windows/Linux and **⌘** on macOS. Shortcuts follow the printed key on non-QWERTY layouts.

| Action | Windows / Linux | macOS | Works while typing in a field |
|--------|-----------------|-------|:-:|
| Fetch | Ctrl+Shift+F | ⌘⇧F | yes |
| Pull | Ctrl+Shift+L | ⌘⇧L | yes |
| Push | Ctrl+Shift+U | ⌘⇧U | yes |
| New branch | Ctrl+B | ⌘B | no |
| Undo last operation | Ctrl+Z | ⌘Z | no |
| Toggle terminal | Ctrl+` | ⌘` | yes |
| Open repository | Ctrl+O | ⌘O | yes |
| Search / Ask AI | Ctrl+P | ⌘P | yes |
| Settings | Ctrl+, | ⌘, | yes |
| Commit (in the composer) | Ctrl+Enter | ⌘Enter | — |
| Close dialog / panel | Esc | Esc | — |

While a dialog is open, only the terminal shortcut is active. In the commit graph: ↑/↓, Page Up/Page Down, Home/End move the selection, Enter opens commit details, Esc clears the selection. In the search box, Enter / Shift+Enter jump to the next / previous match. Key bindings cannot be customized yet.

## Configuration

**Config directory** — settings and app state live in one folder:

| OS | Path |
|----|------|
| Windows | `%APPDATA%\gitsu` |
| macOS | `~/Library/Application Support/gitsu` |
| Linux | `$XDG_CONFIG_HOME/gitsu` (usually `~/.config/gitsu`) |

It contains `settings.json` (theme, auto-fetch, identity fallback…), `open_repos.json` (open tabs), `ai_config.json` (AI provider, model, base URL — no keys), `profiles.json` (Git profiles) and `workspaces/`. Files are written atomically. Files from older versions under `~/.gitsu` are migrated automatically.

**Secrets** — API keys and personal access tokens are stored in the OS credential store (Windows Credential Manager, macOS Keychain, Secret Service/keyutils on Linux) through the `keyring` crate, never in the config files.

**AI providers** — Settings › AI › **Configure AI provider…**: choose OpenRouter, Anthropic, OpenAI or Ollama, a model, an optional base URL and the API key. Ollama runs locally and needs no key (default `http://localhost:11434`). Base URLs must use `https://`; plain `http://` is only accepted for `localhost` / loopback addresses. **Test connection** checks the settings before saving.

**Git identity** — commits use `user.name` / `user.email` from your Git configuration. If they are not set, Gitsu falls back to the author configured in Settings › Git. Git profiles (Settings › Accounts) write `user.name`, `user.email` and the signing settings into the active repository's local config.

**Commit signing** — Gitsu signs commits when `commit.gpgsign = true` in your Git config, honoring `gpg.format` (`openpgp`, `x509`, `ssh`), `user.signingkey` and `gpg.program` / `gpg.<format>.program`, like `git commit` does. This applies to every commit Gitsu creates: regular commits, amends, merges, cherry-picks, reverts and rebased commits. The **Sign commits with GPG** checkbox in Settings › Git additionally signs the commits you create from the commit composer, using the same Git configuration.

## Authentication

For fetch, pull, push and clone, Gitsu tries, in order and with a bounded number of attempts:

1. **SSH agent**
2. **SSH key files** without passphrase in `~/.ssh`: `id_ed25519`, `id_ecdsa`, `id_rsa`
3. **Git credential helper** configured in your Git config (Git Credential Manager, osxkeychain, libsecret…)
4. **Personal access token** saved in Settings › Accounts — only for HTTPS URLs whose host is exactly `github.com`, `gitlab.com` or `bitbucket.org`

Gitsu never prompts for passwords or passphrases: use an agent for encrypted keys and a credential helper (or a stored token) for HTTPS. Credentials embedded in remote URLs are stripped from every error message.

## Privacy

- **Local-first.** Git operations run on your machine. There is no telemetry, analytics or account.
- **Network access** happens only for Git remotes (fetch/pull/push/clone, auto-fetch every 10 minutes by default — set 0 to disable), the hosting provider APIs when you connect an account or open the pull request views, and your AI provider.
- **AI only when you click.** Gitsu calls the AI provider only when you press **Suggest with AI** (or Regenerate) in the composer. It sends the staged diff (truncated to about 6,000 bytes) and the subjects of the last 5 commits. "Ask AI" search runs locally and sends nothing. With Ollama nothing leaves your machine.
- Suggestions are cached in memory for an hour and requests are rate-limited.

## Documentation

- [User Guide](./docs/USER_GUIDE.md) — task-oriented guide and troubleshooting
- [Architecture](./docs/ARCHITECTURE.md) — how the frontend, IPC layer and Rust backend fit together
- [Development](./docs/DEVELOPMENT.md) — setup, tests, debugging, release process
- [Contributing](./docs/CONTRIBUTING.md) — workflow, commit convention, PR checklist
- [Feature registry](./FEATURES.md) — status of every feature
- [Changelog](./CHANGELOG.md)

## Contributing

Bug reports, fixes and features are welcome. Read [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) first: Conventional Commits, tests for behavior changes, and an updated [FEATURES.md](./FEATURES.md).

## License

[MIT](./LICENSE)
