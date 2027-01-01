# Gitsu

[![CI](https://github.com/jrmy-dev/gitsu/actions/workflows/ci.yml/badge.svg)](https://github.com/jrmy-dev/gitsu/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/jrmy-dev/gitsu?sort=semver)](https://github.com/jrmy-dev/gitsu/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

Gitsu is a fast, full-featured desktop Git client for Windows, macOS and Linux. It is free and open source (MIT), with no account, no subscription and no telemetry.

Website: [gitsu.byjrmy.dev](https://gitsu.byjrmy.dev)

<p align="center"><img src="docs/assets/demo.gif" alt="Gitsu: scrolling the commit graph, staging a single line, then resolving a merge conflict in the three-way merge tool" width="960" /></p>

It pairs a lane-based commit graph that scales to large histories with a complete everyday workflow: staging down to single lines, a three-way merge tool, interactive rebase and history rewriting from the graph, stash, bisect, worktrees, submodules, Git LFS, signing, pull requests and issues for GitHub, GitLab and Bitbucket, an integrated terminal, and side-by-side coding-agent sessions. An optional AI assistant talks only to the provider you configure (a local Ollama server included) and only when you click.

Gitsu is built with Tauri 2, Rust (libgit2 plus the Git command line where Git's own behavior matters) and SolidJS.

## Why Gitsu?

Gitsu is free and MIT-licensed, runs on Windows, macOS and Linux, needs no account and sends no telemetry. On top of that it covers the parts of Git that often send people back to the command line: interactive rebase from the commit graph, a built-in three-way merge tool, and pull requests and issues for GitHub, GitLab and Bitbucket. The AI assistant is optional. It talks only to the provider you configure, which can be a local Ollama server, and it only runs when you click.

How it compares, as of December 2026, based on each vendor's official website, documentation and release notes (the sources are listed in a comment at the end of this section in the README source). Products change: if a cell is wrong or out of date, please [open an issue](https://github.com/jrmy-dev/gitsu/issues).

| | Gitsu | GitKraken Desktop | Fork | Sourcetree | GitHub Desktop | GitButler |
|---|---|---|---|---|---|---|
| Price | Free | Free for local and public repos; paid plans for private repos | $59.99 one-time, free evaluation | Free | Free | Free |
| Open source | Yes (MIT) | No | No | No | Yes (MIT) | Fair source (FSL-1.1-MIT)¹ |
| Account required | No | For integrations, pull requests, issues and paid plans² | No account mentioned (licence key) | Registration at setup³ | No (connecting a GitHub account is optional) | No (optional account for its hosted AI) |
| Windows / macOS / Linux | Yes / Yes / Yes | Yes / Yes / Yes | Yes / Yes / No | Yes / Yes / No | Yes / Yes / No | Yes / Yes / Yes |
| AI assistant | Optional, free: your own key (OpenRouter, Anthropic, OpenAI, Gemini, Azure OpenAI) or a local Ollama server | Paid plans; your own key or Ollama possible⁴ | Claude Code for commit messages and reviews; on Mac also Codex and Cursor⁵ | Not listed | Copilot: commit messages, grouping changes into commits, conflict resolution; needs Copilot access⁶ | Optional: GitButler's hosted AI, your own OpenAI or Anthropic key, Ollama or LM Studio |
| Interactive rebase from the history | Yes (reorder, reword, edit, squash, fixup, drop) | Yes (reorder, reword, squash, drop) | Yes (edit, reorder, squash) | Yes | Partial (reorder, squash; amend or reword the last commit only) | Drag and drop in its branch lanes (reorder, squash, reword, edit, split)⁷ |
| Built-in three-way merge tool | Yes | Yes (output editor on paid plans) | Yes (built-in conflict resolver) | External merge tool⁸ | No; Copilot can suggest a resolution, otherwise your editor or another tool | Edit mode with conflict markers⁷ |
| Pull requests in the app | GitHub, GitLab, Bitbucket: view, comment, review, merge, create⁹ | GitHub, GitLab, Bitbucket, Azure DevOps: view, create, merge; review on GitKraken.dev¹⁰ | GitHub, GitLab, Bitbucket, Azure DevOps: create | Create, per its release notes | GitHub and GitHub Enterprise only: list, check out, checks; create, comment, review and merge on GitHub | GitHub, GitLab, Bitbucket: open and update |
| Issues in the app | GitHub, GitLab, Bitbucket⁹ | GitHub, GitLab, Jira, Trello¹¹ | Issues tab on Windows¹² | Not listed | No (opens GitHub in the browser) | Not documented |

1. GitButler's code is under the Functional Source License (FSL-1.1-MIT): source available, with competing commercial uses restricted, and each release becomes MIT two years after it is published.
2. GitKraken's help center says GitHub, GitLab, Bitbucket, Azure DevOps, Jira and Trello connect through a GitKraken account, and that Launchpad's Pull Requests and Issues tabs need one. Paid plans are tied to the account. Since version 12.3 you can sign out of the app.
3. Atlassian's install guide (last updated February 2018) says "You need an Atlassian account to use Sourcetree". The Sourcetree for Windows 3.0.7 release notes (October 2018) remove the Atlassian account as a registration option and keep Bitbucket Cloud and Bitbucket Server. No newer official statement was found.
4. GitKraken's help center says its AI features "are available on paid plans". You can bring your own key (OpenAI, Azure, Anthropic, Google Gemini or a custom URL), and release 11.4.0 added Ollama. With your own key, built-in features still use a smaller amount of GitKraken credits.
5. Per Fork's release notes: Fork for Windows added a Claude Code integration for branch reviews and commit messages (2.14); Fork for Mac added Claude (2.59), Codex (2.64) and Cursor for commit messages (2.70).
6. Conflict resolution with Copilot arrived in 3.6.0 and grouping changes into commits in 4.0.0. Custom providers (OpenAI or OpenAI-compatible such as Ollama, Azure OpenAI, Anthropic) also need access to Copilot in GitHub Desktop.
7. GitButler shows each branch as a lane (parallel and stacked branches) rather than a classic commit graph, and edits commits there by drag and drop. Conflicted commits are marked and resolved in an "edit mode" that checks the commit out with its conflict markers.
8. Sourcetree's site lists no built-in merge tool; its release notes describe launching the external merge tool you configure.
9. Partial in [FEATURES.md](./FEATURES.md): covered by unit tests but not yet exercised against every live service (Bitbucket and self-hosted GitLab / GitHub Enterprise especially); lists stop at 50 to 100 items; on Bitbucket, pull request creation sets title, description and draft only.
10. GitKraken's pull request help page lists create, view and merge for all four hosts, with the pull request view and in-app merge options for GitHub only. Code review opens on GitKraken.dev for GitHub, GitLab and Azure DevOps. On the free plan, pull requests work with public repositories only.
11. View, create and edit, per GitKraken's integration help pages. On the free plan, issues are limited to public repositories or read-only.
12. The Fork for Windows 1.62 release notes (May 2021) mention Pull Requests and Issues tabs with search and filters. Fork does not document which hosts are covered, and the Mac release notes have no matching entry.

Gitsu has limits of its own. The installers are not code-signed yet, so Windows SmartScreen and macOS Gatekeeper warn on first launch. It is a single-user app with no team or cloud features, and it has no Jira, Trello or Azure DevOps integration. [FEATURES.md](./FEATURES.md) lists the state of every feature, including the partial ones.

<!--
Comparison checked on 2026-12-16 against official sources only (vendor sites, docs, help centers, release notes, licences).
GitKraken Desktop:
- Pricing, free plan limits: https://www.gitkraken.com/pricing
- Platforms: https://www.gitkraken.com/download, https://help.gitkraken.com/gitkraken-desktop/faq/
- Licence: https://www.gitkraken.com/eula
- Account: https://help.gitkraken.com/gitkraken-desktop/integrations/, https://help.gitkraken.com/gitkraken-desktop/gitkraken-launchpad/, https://help.gitkraken.com/gitkraken-desktop/gitkraken-account/
- AI (paid plans, BYOK, credits): https://help.gitkraken.com/gitkraken-desktop/gitkraken-ai/; Ollama in 11.4.0: https://help.gitkraken.com/gitkraken-desktop/11x/
- Interactive rebase: https://help.gitkraken.com/gitkraken-desktop/interactive-rebase/
- Merge tool (output editor needs a paid licence): https://help.gitkraken.com/gitkraken-desktop/branching-and-merging/, https://www.gitkraken.com/features/merge-conflict-resolution-tool
- Pull requests: https://help.gitkraken.com/gitkraken-desktop/pull-requests/, https://help.gitkraken.com/gitkraken-desktop/github-gitkraken-desktop/
- Issues: https://help.gitkraken.com/gitkraken-desktop/github-issues/, https://help.gitkraken.com/gitkraken-desktop/gitlab-issues/, https://help.gitkraken.com/gitkraken-desktop/jira/, https://help.gitkraken.com/gitkraken-desktop/trello/
Fork:
- Price, platforms, interactive rebase, conflict resolver: https://git-fork.com/, https://fork.dev/buy
- Licence (licence key, not open source): https://git-fork.com/license
- AI, pull requests, issues: https://fork.dev/releasenotes (Mac 2.72), https://fork.dev/releasenoteswin (Windows 2.24)
Sourcetree:
- Price, platforms, interactive rebase: https://www.sourcetreeapp.com/
- Account: https://confluence.atlassian.com/get-started-with-sourcetree/install-sourcetree-847359094.html and Windows 3.0.7 release notes
- Merge tool, pull requests, no AI: https://product-downloads.atlassian.com/software/sourcetree/windows/ga/ReleaseNotes_3.4.30.html
GitHub Desktop:
- Licence: https://github.com/desktop/desktop
- Platforms and optional account: https://docs.github.com/en/desktop/installing-and-authenticating-to-github-desktop/installing-github-desktop
- Copilot and custom providers: https://docs.github.com/en/desktop/configuring-and-customizing-github-desktop/configuring-copilot-in-github-desktop, https://blog.github.com/changelog/2026-06-26-github-desktop-3-6-worktrees-and-deeper-copilot-integration/, desktop/desktop release 4.0.0
- Commit management: https://docs.github.com/en/desktop/managing-commits/options-for-managing-commits-in-github-desktop
- Pull requests: https://docs.github.com/en/desktop/working-with-your-remote-repository-on-github-or-github-enterprise/viewing-a-pull-request-in-github-desktop
- Issues: https://docs.github.com/en/desktop/working-with-your-remote-repository-on-github-or-github-enterprise/creating-an-issue-or-pull-request-from-github-desktop
GitButler:
- Licence: https://github.com/gitbutlerapp/gitbutler/blob/master/LICENSE.md
- Price, platforms: https://gitbutler.com/, https://docs.gitbutler.com/community/supporters
- Optional account, AI providers: https://docs.gitbutler.com/features/branch-management/ai-assistance and the desktop tutorial
- Commit editing: https://docs.gitbutler.com/ (Commit Editing); conflicts: https://docs.gitbutler.com/features/branch-management/merging
- Pull requests: https://github.com/gitbutlerapp/gitbutler (README), https://docs.gitbutler.com/features/forge-integration/github-integration
- Parallel branches (0.23.0): https://github.com/gitbutlerapp/gitbutler/releases
Gitsu cells checked against the code: LICENSE; .github/workflows/release.yml; src-tauri/src/ai/config.rs; src/components/graph/rewrite.ts,
InteractiveRebaseModal.tsx; src/components/mergetool/MergeTool.tsx; src-tauri/src/providers/pull_detail.rs, pulls.rs, issues.rs;
no telemetry or analytics SDK in src/ or src-tauri/src.
-->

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

On Windows, Gitsu is also a winget package: `winget install jrmy-dev.Gitsu`. A new version reaches winget once its moderators approve it, usually a day or more after the release.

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

- **Rust** stable via [rustup](https://rustup.rs) (the crate declares `rust-version = 1.85`)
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
