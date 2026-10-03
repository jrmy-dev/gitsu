# Developing Gitsu

This document covers the local setup, tests, debugging and the release pipeline. For the code structure, read [ARCHITECTURE.md](./ARCHITECTURE.md) first.

## Setup

Install the prerequisites listed in the [README](../README.md#build-from-source) (Rust stable, Node.js 22, pnpm 11, Git, and the platform dependencies), then:

```sh
git clone https://github.com/jrmy-dev/gitsu.git
cd gitsu
pnpm install
pnpm tauri dev
```

The first `tauri dev` compiles the whole Rust dependency tree (including a vendored libgit2), which takes several minutes. Later runs are incremental.

`pnpm tauri dev` starts Vite on `http://localhost:1420` (strict port — free it if something else uses it), then builds and launches the app. Frontend edits hot-reload; Rust edits trigger a rebuild and restart.

### Repository layout

| Path | Content |
|------|---------|
| `src/` | SolidJS frontend (components, stores, utils, tests in `src/__tests__/`) |
| `src-tauri/` | Rust backend (`src/`), `tauri.conf.json`, `capabilities/`, icons |
| `e2e/` | End-to-end suite and screenshot script driving the real app (Windows) |
| `scripts/set-version.mjs` | Version sync used by the release |
| `.github/workflows/` | `ci.yml` (checks) and `release.yml` (semantic-release + installers) |
| `web/` | Marketing landing page — a separate Vite + React project with its own `package.json`, not part of the app build |
| `docs/` | Documentation; `docs/assets/` holds the README screenshots (generated, see below); `docs/archive/` holds outdated specs kept for history |

## Scripts

| Command | What it does |
|---------|--------------|
| `pnpm dev` | Vite dev server only (used by `tauri dev`). Opening it in a normal browser shows the UI, but every backend call fails: there is no Tauri runtime. |
| `pnpm build` | Production build of the frontend into `dist/` |
| `pnpm preview` | Serves `dist/` |
| `pnpm tauri dev` | Runs the desktop app in development mode |
| `pnpm tauri build` | Release build and installers in `src-tauri/target/release/bundle/` |
| `pnpm test` | Vitest, single run |
| `pnpm test:watch` | Vitest in watch mode |
| `pnpm e2e` | End-to-end suite against the real app (Windows only, see below) |
| `pnpm screenshots` | Regenerates `docs/assets/*.png` from the real app (Windows only, see below) |
| `pnpm exec tsc --noEmit -p .` | Type check (what CI runs) |

Rust, from `src-tauri/`:

| Command | What it does |
|---------|--------------|
| `cargo test` | Backend unit and integration tests |
| `cargo clippy -- -D clippy::correctness` | Lints; CI fails on `clippy::correctness` |
| `cargo fmt` | Formatting |

## Tests

### Frontend — Vitest

Tests live in `src/__tests__/` and run in jsdom. Most target pure logic extracted from components:

- `laneLayout.test.ts` — graph allocator and graph model
- `workingTree.test.ts` — diff parser, hunk/line staging plans, commit messages, blame, status
- `diffParser.test.ts` — quoted paths, truncated diffs
- `commitMessage.test.ts` — commit message parse / rebuild round trip
- `gitOpsUi.test.ts` — shortcuts, ref name validation, git action helpers
- `shellUtils.test.ts` — remote URL parsing, clone helpers, status changes, tab names, recent paths
- `appSettings.test.ts` — settings mapping, theme
- `mergePreview.test.ts`, `searchTerms.test.ts` — merge dialog preview, search suggestions
- `uiFixes.test.tsx` — rendered components: context menu actions after close, confirm dialog keyboard handling, repository lock, shortcuts over an open modal

Keep logic that deserves a test out of components (in `utils/`, `graph/graphModel.ts`, stores) so it can be tested without Tauri.

### Backend — cargo test

Tests are `#[cfg(test)]` modules next to the code. Most build throwaway repositories with `tempfile`, including bare remotes for fetch/pull/push scenarios.

Requirements:

- **Git on `PATH`** and a **global Git identity** (`git config --global user.name` / `user.email`) — some tests shell out to `git` or create commits with the default signature. CI sets `CI <ci@example.com>`.
- **A `dist/` folder must exist**: `tauri::generate_context!()` checks `frontendDist` at compile time. Run `pnpm build` once, or just create an empty `dist/` directory.
- On Linux, the WebKitGTK development packages (the crate links Tauri even for tests). CI runs the backend job on Windows for that reason.
- Tests that need an OS credential store skip themselves when none is available.

### End-to-end — `pnpm e2e`

`e2e/app.e2e.mjs` runs 20 tests against the real application — UI, Rust backend and Git together — and checks the results with the Git CLI:

graph rendering, commit diff, staging and committing, branch creation from the toolbar, checkout from the sidebar, merge with conflict resolution, stash and pop, annotated tag, push to a bare remote, fetch, theme persistence, cherry-pick from the graph context menu, revert, soft reset then undo, discard, staging a single hunk, checking out a remote-only branch as a tracking branch, bisect, running `git` in the integrated terminal, and absence of uncaught page errors.

How it works:

- `e2e/fixture.mjs` builds a disposable repository in the system temp directory: a bare `origin.git`, a `demo` repository with branches, merges, lightweight and annotated tags, a stash, a branch that conflicts with `main`, and a dirty working tree (modified, untracked and staged files). Run `node e2e/fixture.mjs [dir]` to build one by hand (default `e2e/.fixture`).
- `e2e/harness.mjs` connects Playwright (`playwright-core`, no bundled browser) to the app over the Chrome DevTools Protocol that WebView2 exposes when `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>` is set. If an app is already listening on the port it is reused; otherwise the harness starts `pnpm tauri dev` with that variable and waits up to 15 minutes for the first compilation. Backend commands are called with `window.__TAURI_INTERNALS__.invoke`.

Options:

| Variable | Default | Meaning |
|----------|---------|---------|
| `GITSU_CDP_PORT` | `9222` | DevTools port |
| `E2E_VERBOSE` | unset | Set to show the app's console output |

To iterate faster, start the app once yourself and keep it running:

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
pnpm tauri dev
# in another terminal
pnpm e2e
```

Caveats:

- Windows only (WebView2). On macOS/Linux the harness can only attach to an app you exposed yourself, which WKWebView/WebKitGTK do not support this way.
- The suite uses your real config directory: the fixture repository is opened as a tab and closed again at the end, and the theme is set back to **Dark** by the theme scenario.
- Scenarios run in order and share state; run the whole file. Dialogs left open by a failed scenario are closed before the next one.

### Screenshots — `pnpm screenshots`

`e2e/screenshots.mjs` regenerates the README images in `docs/assets/` from the real app, so they never drift from what users see. It builds the same fixture repository, attaches to the app exactly like `pnpm e2e` (same requirements, Windows only, same `GITSU_CDP_PORT`), forces a 1600 × 900 viewport and writes:

| File | Content |
|------|---------|
| `graph-dark.png` | Graph with a selected commit and its diff, dark theme |
| `graph-light.png` | The same view, light theme |
| `conflicts.png` | The conflict resolver during a merge of the fixture's conflicting branch |

The fixture tab is closed at the end. Run it after a visible UI change and commit the updated PNGs with it.

## Debugging

- **Web inspector**: development builds enable the webview's developer tools. Right-click › **Inspect**, or Ctrl+Shift+I (Windows/Linux) / ⌘⌥I (macOS); F12 also works in WebView2. Release builds do not include them.
- **Calling commands by hand**: in the inspector console, `await window.__TAURI_INTERNALS__.invoke('cmd_get_status', { repoId: '<id>' })`. Get ids with `invoke('cmd_list_open_repos')`. Argument names are camelCase on the JS side (`repoId`), snake_case in Rust (`repo_id`).
- **Rust output**: `tracing` logs, `println!` / `eprintln!` / `dbg!` output appear in the terminal running `pnpm tauri dev`. Logging is quiet by default (level `warn`); set `RUST_LOG`, e.g. `RUST_LOG=gitsu_app=debug` (PowerShell: `$env:RUST_LOG = "gitsu_app=debug"`), before starting the app for more. Release builds on Windows have no console (`windows_subsystem = "windows"`).
- **Git subprocesses** (worktrees, submodules, profiles, sequencer) run non-interactively; reproduce a failure by running the same `git` command in the repository.
- **State**: settings and open tabs are in the config directory (`%APPDATA%\gitsu`, `~/Library/Application Support/gitsu`, `~/.config/gitsu`). Delete `open_repos.json` to start with no tabs (it is the only source of open tabs), `settings.json` to reset settings (or use **Reset to defaults** in Settings). UI preferences (density, panel sizes, sidebar sections, recent repositories, last clone folder) are in the webview's `localStorage` — clear it from the inspector (Application › Local Storage).
- **Stale data in the UI** usually means a mutation path did not call `notifyRepoChanged()`, or an async effect lacks a stale-response guard. See the refresh contract in [ARCHITECTURE.md](./ARCHITECTURE.md#refresh-contract-repoversion).

## Conventions

- **Commits**: [Conventional Commits](https://www.conventionalcommits.org/) — the release version is computed from them. Details and examples in [CONTRIBUTING.md](./CONTRIBUTING.md).
- **Language**: all code, identifiers, comments, logs and error messages in English.
- **Comments explain why**, not what the code does.
- **Errors** returned by commands are user-facing sentences (`Result<T, String>`); the frontend shows them with `toastError(e, title)`. Never swallow an error silently unless it is a known stale-state case.
- **Blocking work** in commands goes through `blocking()`; mutations through `blocking_write(write_lock(&repo_path), …)`.
- **Mutations in the UI** go through `exclusive()` / `runRepoAction()` from `gitActions.ts` and end with `notifyRepoChanged()`.
- **Async effects** must guard against stale props (repository switched, newer request started) before writing state.
- **Safety first**: an operation that could overwrite uncommitted work must refuse and explain, not force.
- **FEATURES.md**: every change that adds, modifies, fixes or removes a feature updates [FEATURES.md](../FEATURES.md) in the same commit — status emoji, date, and commit hash once known. Bug fixes go under "Bug Fixes & Stabilization".

## Continuous integration

`ci.yml` runs on every push to `main` and on every pull request:

- **frontend** (Ubuntu): `pnpm install --frozen-lockfile`, `tsc --noEmit`, `pnpm test`, `pnpm build`
- **backend** (Windows): Git identity setup, empty `dist/` stub, `cargo test --locked`, `cargo clippy --locked -- -D clippy::correctness`

The E2E suite is not run in CI.

## Release process

Releases are fully automated from `main`; do not tag or bump versions by hand.

1. A push to `main` runs CI. When CI succeeds, `release.yml` starts (`workflow_run`) on the same commit.
2. **semantic-release** (`.releaserc.json`) analyzes the commits since the last tag with the `conventionalcommits` preset:
   - `fix:` / `perf:` → patch, `feat:` → minor, `BREAKING CHANGE:` footer or `type!:` → major;
   - `docs:`, `chore:`, `refactor:`, `test:`, `ci:`, `style:`, `build:` → no release.
   The baseline tag is `v0.0.0`, so the first release will be `v0.1.0` (or `v0.0.1` if there are only fixes).
3. If a release is due, semantic-release:
   - prepends the release notes to `CHANGELOG.md`;
   - runs `node scripts/set-version.mjs <version>`, which writes the same version into `package.json`, `src-tauri/tauri.conf.json`, the `[package]` version of `src-tauri/Cargo.toml` and the `gitsu-app` entry of `src-tauri/Cargo.lock` (so the tag, the **About** version and installer names agree);
   - commits those files as `chore(release): <version> [skip ci]`, tags `v<version>` and creates the GitHub release.
4. The **installers** job then checks out the tag and runs `tauri-apps/tauri-action` on three runners, uploading the bundles to that release:
   - `windows-latest` — MSI and NSIS installers;
   - `macos-latest` with `--target universal-apple-darwin` — universal `.dmg` / `.app`;
   - `ubuntu-22.04` — AppImage, `.deb`, `.rpm` (after installing `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`).

Notes:

- Installers are **unsigned**: no Windows certificate or Apple Developer ID / notarization secrets are configured.
- semantic-release has no special 0.x handling: a breaking-change commit on `main` would release **1.0.0**. While Gitsu is pre-1.0, avoid `!` / `BREAKING CHANGE` unless 1.0.0 is intended.
- To test the version sync locally: `node scripts/set-version.mjs 0.1.0-test.1`, inspect `git diff`, then revert.
- `CHANGELOG.md` is generated; do not edit released sections by hand.
