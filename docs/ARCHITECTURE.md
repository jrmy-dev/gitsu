# Gitsu Architecture

Gitsu is a [Tauri 2](https://tauri.app) application: a SolidJS single-page UI rendered by the system webview (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux) and a Rust process that owns every repository, file and network operation. The two halves talk only through Tauri IPC commands and a few events.

## Overview

```mermaid
flowchart LR
  subgraph Webview["Webview — SolidJS (src/)"]
    UI["Components<br/>Graph · Staging · Diff · Sidebar · modals"]
    Stores["Stores<br/>repoStore · appStore · workdirStore"]
    Actions["gitActions.ts<br/>per-repo exclusive ops"]
    UI --> Stores
    UI --> Actions
  end

  subgraph Core["Rust process — src-tauri/src"]
    Cmds["commands/<br/>#[tauri::command] handlers"]
    Pool["spawn_blocking pool<br/>+ per-repo write lock"]
    Engine["git/<br/>engine · conflicts · rebase · bisect<br/>auth · network · signing"]
    RM["repo_manager<br/>open tabs"]
    Other["settings_manager · ai · providers<br/>terminal · workspace"]
    Cmds --> Pool --> Engine
    Cmds --> RM
    Cmds --> Other
  end

  Actions -- "invoke(cmd, args)" --> Cmds
  UI -- "invoke(cmd, args)" --> Cmds
  Cmds -- "Result<T, String>" --> UI
  Other -- "events: terminal-data-*, terminal-exit-*" --> UI

  Engine --> Git2["git2 / libgit2 (vendored)"]
  Engine --> CLI["git CLI<br/>worktrees · submodules · sequencer"]
  Engine --> Sign["gpg · gpgsm · ssh-keygen"]
  Other --> Keyring["OS credential store (keyring)"]
  Other --> HTTP["HTTPS: GitHub / GitLab / Bitbucket APIs,<br/>AI providers"]
  Other --> PTY["PTY shell (portable-pty)"]
  RM --> Disk["config dir<br/>settings.json · open_repos.json · …"]
```

A typical action, e.g. **Stage file**:

1. `Staging.tsx` calls `exclusive(repoId, 'staging', …)` from `gitActions.ts`, which refuses to start while another mutating operation runs on the same repository.
2. It calls `invoke('cmd_stage_file', { repoId, path })`.
3. `commands/mod.rs` resolves `repoId` to a path (holding the `RepoManager` lock only for the lookup), takes the repository's write lock and runs `GitEngine::stage_file` on the blocking thread pool.
4. The result (`Ok(())` or a cleaned error string) goes back to the webview.
5. `exclusive` calls `notifyRepoChanged()`, which bumps `repoVersion` and refreshes the tab status; every view keyed on `repoVersion` reloads its data.

## Backend — `src-tauri/src`

| Module | Responsibility |
|--------|----------------|
| `main.rs` | Builds the Tauri app: installs the `tracing` subscriber (`RUST_LOG`, default `warn`), registers every command in `invoke_handler`, manages `AppState` (`RepoManager` behind a mutex, `TerminalManager`), migrates legacy config, sets libgit2 network timeouts (20 s connect, 120 s server), re-validates restored tabs off the main thread, closes all shells on exit. |
| `commands/mod.rs` | Thin `#[tauri::command]` handlers for git, conflicts, profiles, providers, workspaces, AI, interactive rebase, blame, bisect, terminal, worktrees, submodules. Defines `write_lock` (one mutex per repository) and `blocking_write`. |
| `commands/repo.rs` | Tab lifecycle (`cmd_register_repo`, `cmd_close_repo`, `cmd_set_active_repo`, `cmd_refresh_repo_status`…), `cmd_clone`, and `blocking()` — the `spawn_blocking` wrapper that also cleans error strings. |
| `commands/settings.rs` | Load / save / reset `settings.json`. |
| `git/engine.rs` | `GitEngine`: history walk, branches, tags, stashes, status, staging and unstaging (file, hunk, line), discard, commit/amend, checkout, merge, rebase, cherry-pick, revert, reset, fetch/pull (merge or rebase)/push (optionally force with lease), remote branch and tag deletion, diffs with rename detection, file content at a commit, reflog and undo plan (`describe_undo` / `undo_last_operation`), operation state. Shared safety helpers: `safe_checkout`, `ensure_clean_state`, `ensure_no_tracked_changes`, `ensure_safe_to_integrate`, `resolve_commit`. |
| `git/conflicts.rs` | Conflict listing and details (base/ours/theirs), resolution strategies (ours, theirs, both, manual), completing or aborting merge / cherry-pick / revert, continue / skip / abort rebase. Path validation that refuses writes outside the working tree (including through symlinks). |
| `git/rebase.rs` | `RebaseEngine` for interactive rebase: builds the plan (commits in HEAD not in `onto`, oldest first, merges linearized), validates a plan returned by the UI, then replays it **in memory** and moves the branch only once every step succeeded. |
| `git/bisect.rs` | Bisect driven by libgit2 with its own state file `<gitdir>/gitsu-bisect.json` (the Git CLI's bisect files are never touched). |
| `git/auth.rs` | Credential callback state machine: SSH agent → `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa` → credential helper → stored provider token, bounded to 10 attempts. |
| `git/network.rs` | Remote helpers for fetch/pull/push: relative local remote URLs (resolved like `git` does), user cancellation flag checked by progress callbacks, remote-tracking bookkeeping. |
| `git/signing.rs` | Commit signing via `gpg` / `gpgsm` / `ssh-keygen -Y sign` following `commit.gpgsign`, `gpg.format`, `user.signingkey`, `gpg.program`. `commit_on_head` is the single entry point used for every commit Gitsu creates. |
| `git/worktrees.rs`, `git/submodules.rs` | Worktree list/add/remove/prune and submodule init/update/sync through the `git` CLI; submodule listing through libgit2. |
| `git/profiles.rs` | Git profiles (`profiles.json`) and applying them to a repository's local config. |
| `git/blame.rs` | Blame of a file at a revision, 1-based lines. |
| `git/types.rs` | Serializable DTOs shared with the frontend (`CommitInfo`, `StatusInfo`, `ConflictFile`, `RebasePlan`, `UndoPlan`…). |
| `git/layout.rs`, `git/cache.rs` | Legacy: a backend lane layout (`cmd_get_commit_graph`) and a stub cache, both unused by the current UI. |
| `repo_manager.rs` | Open tabs in display order, stable ids, active tab, `missing` flag; persisted to `open_repos.json` (see below). Path normalization (`normalize_path`, `path_key`) used for deduplication and lock keys. |
| `settings.rs`, `settings_manager.rs` | `Settings` struct with serde defaults (unknown fields ignored), commit identity fallback (`repo_signature`), the config directory, atomic writes, per-file locks, legacy `~/.gitsu` migration. |
| `ai/` | `config.rs` (provider, model, base URL in `ai_config.json`; keys in the keychain; base URL validation), `client.rs` (OpenAI-compatible, Anthropic and Ollama HTTP calls with timeouts), `prompts.rs` (commit message, PR description and release notes prompts with size caps), `cache.rs` (1 h in-memory cache and 500 ms rate limit), `embeddings.rs` (keyword scoring behind **Search history**, `cmd_semantic_search` — no model involved). |
| `providers/` | GitHub, GitLab and Bitbucket REST clients (user, list PRs, create PR, commit status) for the public hosts; tokens in the keychain. |
| `terminal/mod.rs` | PTY sessions (`portable-pty`): shell selection, a writer thread per session with a bounded input queue, UTF-8-safe output events, at most 16 sessions, session ids must be UUIDs. |
| `workspace/` | Multi-repository workspaces stored in `workspaces/*.json` with aggregated commits and stats. Backend only — no UI uses it yet. |
| `error.rs`, `util.rs` | Error cleaning and URL credential redaction; poison-tolerant `lock()`, UTF-8-safe truncation, non-interactive `git` subprocess runner with a 10-minute timeout. |

## Frontend — `src`

| Path | Responsibility |
|------|----------------|
| `App.tsx` | Layout (title bar, toolbar, banners, sidebar, graph + diff, staging panel, terminal, status bar) with resizable `Splitter`s, welcome screen or missing-folder panel in the center when relevant, modal routing via `activeModal`, focus refresh, 5 s status poll, auto-fetch timer, Escape handling, drag-and-drop of folders, a global `ErrorBoundary`. |
| `components/` | `Titlebar` (tabs, overflow list), `ActionToolbar`, `BranchSwitcher` (toolbar branch pill), `Sidebar`, `Graph`, `CommitFilter` (search + scopes), `CommitContextMenu`, `Diff` (commit and working-tree diffs, hunk/line staging and unstaging, blame), `Staging` + `Composer`, `ConflictResolver`, `RepoStateBanner` / `BisectBanner`, `InteractiveRebaseModal`, `WorktreeManager`, `PRPanel`, `SettingsPanel`, `ProviderSettings`, `GitProfileManager`, `IntegratedTerminal` (xterm.js), `StatusBar`, `WelcomeScreen`, `MissingRepo` (Locate / Remove), `Splitter`, `ConfirmDialog` (promise-based confirm/prompt), `RadialMenu`. |
| `components/modals/` | Repo picker, new branch, new tag (with AI release notes), stash, stash actions, merge (with preview), cherry-pick, bisect, commit details, file at commit, compare refs, AI settings, search history (`SemanticSearch.tsx`), shared `ModalFrame` (focus trap, Enter to submit). |
| `components/graph/` | `laneLayout.ts` (pure lane allocator), `graphModel.ts` (rows with WIP and stashes, scope filtering, ref grouping, search), `GraphCanvas.tsx` (one SVG per virtual window), `RefPills.tsx`, `RefContextMenu.tsx`, `GraphMenu.tsx`, `graphStore.ts` (search match state). |
| `stores/` | `repoStore` (open repos, active id, selection, filter/scope, the active commit draft (`Composer` keeps one per repository), bisect state, sidebar sections, recent repositories, `repoVersion`), `appStore` (modals, panels, settings), `workdirStore` (working-tree snapshot and selected file side), `layoutStore` (panel sizes), `dragStore`. |
| `gitActions.ts` | Fetch / pull (merge or rebase) / push (including force with lease) / cancel / undo flows and the per-repository `exclusive()` guard plus `runRepoAction()` used by menus. |
| `shortcuts.ts` | Shortcut table, cross-platform matching (`Mod`), the global key handler. |
| `dnd.ts` | Pointer-based drag and drop (HTML5 DnD is unreliable in WebView2) feeding the radial menu. |
| `utils/` | `errorHandler` (`errorMessage`, `toastError`), `diffParser`, `commitMessage`, `fileStatus`, `refNames` (ref name validation), `shellUtils`, `blame`, `issueLinks`, `external` (open URLs in the browser), `a11y` (focus trap, list and menu keyboard helpers), `mergePreview`, `searchTerms`, `gitUtils`. |
| `styles/`, `App.css` | Design tokens and theme variables (dark, light; density). |

## Key design decisions

### Blocking work off the async runtime, one writer per repository

libgit2 calls are synchronous and can be slow on large repositories or networks. Every command runs its git work inside `tauri::async_runtime::spawn_blocking` (`blocking()`), so IPC workers are never stalled and the UI stays responsive.

Commands that modify a repository use `blocking_write(write_lock(path), …)`: a mutex keyed by the normalized path serializes writers of the same index and refs (two quick **Stage** clicks cannot overwrite each other), while different repositories and read-only commands run concurrently. `cmd_cancel_operation` deliberately bypasses the lock, because the fetch/push it cancels holds it.

The `RepoManager` mutex is only held for bookkeeping — never during git or disk I/O. Probing a repository (`RepoManager::probe`, `check_repo`) happens before taking the lock; persisting `open_repos.json` (`PersistJob`) happens after releasing it, with a revision counter so a slow older snapshot never overwrites a newer one. All mutexes go through `util::lock`, which recovers from poisoning instead of crashing.

The frontend adds its own guard: `gitActions.exclusive(repoId, op, fn)` lets one mutating UI operation run per repository and tells the user "Another operation is in progress" otherwise, so a reset cannot be queued behind a pull and then run on a state the user never saw.

### Never lose uncommitted work

- `safe_checkout` uses libgit2's safe checkout strategy with conflict notifications. If any file with local changes would be overwritten, nothing is written and the error lists the files ("Your local changes to the following files would be overwritten by checkout: …"). Checkout, fast-forward merge/pull and interactive rebase all go through it.
- Merge, pull, cherry-pick and revert first run `ensure_safe_to_integrate`, which refuses when the operation would touch a file that has uncommitted changes.
- `ensure_clean_state` refuses to start an operation while another one is unfinished (merge, rebase, cherry-pick, revert, bisect — including ones started by the Git CLI).
- Interactive rebase and bisect require no tracked changes (`ensure_no_tracked_changes`).
- Abort restores only the paths the operation touched; unrelated local edits and untracked files are kept.
- Undo refuses to drop commits already present on a remote-tracking branch, and uses a soft reset for commits so changes stay staged.
- Force push uses a lease: it is refused when the remote branch has commits that were not fetched.

### Refresh contract: `repoVersion`

There is no file watcher. Views derive their data from a global signal:

- `repoVersion` (in `repoStore`) is bumped by `notifyRepoChanged()`, which also refreshes the active tab's status (branch, ahead/behind, counts).
- Every component that shows repository data (graph, sidebar, staging, diff, status bar, banners) uses `repoVersion` as a dependency of its `createResource` / effect, and guards against stale responses (repo switched or newer request started during the `await`).
- Callers must call `notifyRepoChanged()` after any mutation, success or failure — `exclusive()` and `runRepoAction()` do it in `finally`.
- External changes are picked up when the window regains focus (debounced 250 ms) and by a 5 s poll of `cmd_refresh_repo_status` while focused, which bumps `repoVersion` only if the status actually changed. Auto-fetch (default 600 s, minimum 30 s) also bumps it.

### Commit graph lane layout

The graph is computed in the frontend (`components/graph/laneLayout.ts`), as a pure function tested in `src/__tests__/laneLayout.test.ts`:

- Input rows are in display order (children before parents, as returned by the revwalk). Up to 5,000 commits are loaded; the WIP row and stashes are inserted by `graphModel.buildGraphRows`.
- Each lane remembers the commit it is "waiting" for. A commit lands on the smallest lane waiting for it; every other lane waiting for the same commit joins into it with a curve.
- The first parent continues on the node's lane; each additional parent (merge) either curves into a lane already waiting for it or opens the first free lane (a fork).
- Lane 0 is reserved for the first-parent chain of the main tip (WIP row, else HEAD), so the checked-out line is always a straight vertical on the left.
- Each row describes only its own band — `through` lanes, `joins` into the node, `forks` out of it, `top`/`bottom` — so virtualized rows render independently and still connect seamlessly.
- Parents outside the loaded window keep their lane open to the last row (`danglingLanes`), where the renderer fades the lines out instead of connecting unrelated commits.
- Rendering draws one SVG for the visible window; graphs wider than 14 lanes are clipped.

### Error handling contract

- Every command returns `Result<T, String>`. Errors are human-readable sentences meant for the user.
- `error::user_error` / `clean_error_message` strip libgit2's `; class=…; code=…` suffix and redundant prefixes, and `redact_url_credentials` removes `user:password@` from any URL in the message, so tokens embedded in remote URLs never reach the UI or logs.
- Tauri rejects the frontend promise with that raw string (not an `Error`), so the UI always goes through `errorMessage(e)` and shows failures with `toastError(e, title)`.
- Git subprocesses run with `GIT_TERMINAL_PROMPT=0`, stdin closed, `ssh -o BatchMode=yes` (unless the user configured their own SSH command), no console window on Windows, and a 10-minute timeout; a missing `git` binary yields an explicit "Git executable not found on PATH" message.

### Persistence

- One config directory from `dirs::config_dir()` + `gitsu` (`%APPDATA%\gitsu`, `~/Library/Application Support/gitsu`, `~/.config/gitsu`).
- `settings.json`, `open_repos.json`, `ai_config.json`, `profiles.json`, `workspaces/*.json`. Writes go through a uniquely named temp file, `fsync`, then rename (`write_atomic`); read-modify-write cycles hold a per-file lock.
- `open_repos.json` is the single source of truth for open tabs: the frontend lists them from the backend at startup and never re-registers tabs on its own, so a closed tab stays closed.
- The frontend keeps small UI preferences in `localStorage`: density, panel sizes, sidebar section state, recent repositories and the last clone folder.

### Security model

- **Content Security Policy** (`tauri.conf.json`): scripts only from the app itself, no objects/frames/forms, `connect-src` limited to Tauri IPC. All network access (Git remotes, provider APIs, AI) happens in Rust, never from the webview. `img-src` allows `https:` for provider avatars. The global Tauri object is not injected (`withGlobalTauri: false`); capabilities are limited to core window controls, dialogs and opening URLs.
- **Secrets** live in the OS credential store via `keyring` with native backends (service `gitsu-github` / `gitsu-gitlab` / `gitsu-bitbucket`, account `pat`; service `gitsu_ai`, account = provider). Config files never contain keys.
- **Token host matching**: a stored token is offered to Git only for `https://` URLs whose host is exactly `github.com`, `gitlab.com` or `bitbucket.org` on the default port — never to look-alike hosts, other ports, plain HTTP or SSH URLs (`auth::provider_for_url`, unit-tested).
- **AI endpoints**: base URLs must be `https://`, except `http://` to loopback for local servers. A connection test with a different base URL never reuses the saved key.
- **Filesystem**: paths coming from the UI are validated as relative paths inside the working tree (no absolute paths, drive prefixes, `..` or `.git` components); conflict resolution refuses writes through symlinked parent directories.
- **Terminal**: session ids must be UUIDs, sessions are capped, shells are killed on exit.

## Testing layers

- Rust unit and integration tests live next to the code (`#[cfg(test)]` modules), using temporary repositories and bare remotes.
- Vitest tests in `src/__tests__` cover pure frontend logic (lane layout, working-tree model, diff parser, commit messages, settings mapping, shortcuts and git-op helpers, merge preview) and a few rendered components (menus, confirm dialog, repository lock).
- The E2E suite in `e2e/` drives the real app through WebView2's DevTools protocol on Windows; `e2e/screenshots.mjs` reuses the same harness to regenerate the README screenshots.

See [DEVELOPMENT.md](./DEVELOPMENT.md) for how to run them.
