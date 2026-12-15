# Gitsu — Claude Code Configuration

## Project Overview
Gitsu is a fast, full-featured desktop Git client with optional AI assistance, built with Tauri (Rust) + SolidJS. Free and open source, with no account and no subscription.

**Key Tech Stack:**
- Backend: Rust + git2-rs + Tauri 2
- Frontend: SolidJS + plain CSS with design tokens (`src/styles/tokens.css`)
- Landing page: `web/` (React + Vite), deployed by Vercel from `main`
- Testing: Vitest (frontend), cargo test (backend), e2e suite driving the real app

**Repository**: github.com/jrmy-dev/gitsu  
**Lead Developer**: Jérémy (jrmy-dev)

---

## Feature Tracking (⚠️ IMPORTANT)

### Single Source of Truth: `FEATURES.md`

Every feature, bug fix, and change **must** be reflected in `./FEATURES.md`. Every status in it is checked against the code: never mark something ✅ that the UI cannot do end to end.

### Structure

- Feature sections by area (Repository management, History graph, Commit, AI, …), one `- [x] ✅` / `- [ ] 🚧` / `- [ ] 📋` line per feature
- `## Not planned (cloud and team features)` and `## Removed`
- `## Bug Fixes & Stabilization`: one dated `### <topic> — YYYY-MM-DD` section per batch of fixes, newest first
- The landing page counts the ✅ and 🚧 lines above "Not planned" at build time (`web/vite.config.ts`), so keep that format

| Status | Meaning |
|--------|---------|
| ✅ Complete | Works end to end from the UI |
| 🚧 Partial | Usable, with the limitation stated |
| 📋 Planned | Not implemented (or backend only, no UI) |
| ❌ Removed | Removed from the codebase; kept for history |

### When to Update FEATURES.md

1. **New feature**: add a line in the right section, ✅ when it works from the UI, 🚧 with the limitation otherwise
2. **Changed feature**: update its line
3. **Removed feature**: move it to `## Removed` with ❌, the date and the reason
4. **Bug fix**: add it to the current dated section of "Bug Fixes & Stabilization" (create one if needed)
5. Bump **Last updated** at the top

Stage `FEATURES.md` with the change it describes, in the same commit.

---

## Git, Commits and Releases

- [Conventional Commits](https://www.conventionalcommits.org/), in English, no invented scopes, no AI attribution or trailers
- **semantic-release** runs on every green CI push to `main` (`.github/workflows/release.yml`): `feat` → minor, `fix`/`perf` → patch, a `BREAKING CHANGE:` footer → major. It writes `CHANGELOG.md`, bumps versions (`scripts/set-version.mjs`), tags, and builds the installers (Windows x64/arm64, macOS universal, Linux x64/arm64)
- `docs`, `test`, `chore`, `refactor`, `style` commits do not release
- Work on a `feat/…` or `fix/…` branch, merge into `main` when the gates pass; prefer regular commits over merge commits on `main`
- Never commit `src-tauri/gen/schemas/*.json` changes made by a local build (`git checkout --` them)

---

## Architecture Notes

### File Organization

**Frontend:**
- `src/components/` — SolidJS components (`Graph.tsx`, `Diff.tsx`, `Staging.tsx`, …; subfolders `graph/`, `fileview/`, `mergetool/`, `modals/`, `hosting/`, `repoTools/`, `ai/`)
- `src/actions/` — Action registry (command palette + key bindings) and the action groups
- `src/stores/` — Global state (`repoStore.ts`, `appStore.ts`, `tabStore.ts`, …)
- `src/utils/` — Pure helpers (diff parsing, drop plans, Git config, …), most of them unit-tested
- `src/styles/` — CSS per area; `src/styles/tokens.css` holds the design tokens

**Backend:**
- `src-tauri/src/` — Rust source code
  - `main.rs` — Tauri setup and command registration
  - `commands/` — Tauri command handlers (thin wrappers over the modules below)
  - `git/` — Git operations (`engine.rs`, `rebase.rs`, `auth.rs`, `conflicts.rs`, …)
  - `providers/` — GitHub / GitLab / Bitbucket APIs
  - `ai/`, `agents/`, `terminal/`, `tools/`, `workspace/` — AI features, agent sessions, integrated terminal, external tools, workspaces
  - `settings.rs`, `settings_manager.rs` — Settings persistence
  - `updates.rs`, `deeplink.rs`, `watcher.rs` — Self-update, `gitsu://` links, file watching
  - `error.rs` — Error handling

**Tests:**
- Rust tests live next to the code in `#[cfg(test)]` modules (`cargo test`)
- `src/__tests__/` — Vitest tests
- `e2e/` — End-to-end suite driving the real app through WebView2's DevTools port (Windows only); `e2e/screenshots.mjs` writes the README and landing screenshots to `docs/assets/`

**Landing page (`web/`):**
- Vercel project root is `web/` with "Include files outside the root directory" on: the build reads `../docs/assets` (screenshots, via `scripts/sync-shots.mjs`) and `../FEATURES.md`
- `web/legal.html` is the privacy and legal page, served at `/legal`

---

## Common Tasks

### Quality Gates (all must pass before merging to `main`)
```bash
rtk tsc                    # TypeScript errors
rtk pnpm test              # Vitest
rtk cargo test             # in src-tauri/
rtk cargo clippy           # in src-tauri/
pnpm e2e                   # real app, Windows
```
CI runs the same checks on a Windows runner as the built-in Administrator, with 8.3 short temp paths: tests must not depend on the account or on the path spelling.

### Building
```bash
pnpm tauri dev             # dev mode (hot reload)
pnpm tauri build           # installers in src-tauri/target/release/bundle
pnpm screenshots           # regenerate docs/assets/*.png (shows the app's version)
```

`src-tauri/target` grows fast (tens of GB): delete it when a build is no longer needed.

---

## Known Patterns & Conventions

### Race Condition Guards (Stale State)
When async operations complete, guard against stale state:

```tsx
const [files, setFiles] = createSignal([]);

createEffect(async () => {
  const currentRepoId = props.repoId;
  const currentCommit = props.selectedCommit;

  const result = await invoke(...);

  // Guard: props may have changed during await
  if (props.repoId !== currentRepoId || props.selectedCommit !== currentCommit) {
    return; // Silent bail, don't update stale data
  }

  setFiles(result);
});
```

### Silent Error Handling
Some error patterns should fail silently:

```ts
// "revspec not found" / "Object not found" = stale SHA
// Always silent on these (don't show to user)
if (error.message.match(/revspec|not found|Object not found/)) {
  setFiles([]); // Clear, don't setError()
}
```

### No Feature Flags
Don't use code feature flags. A feature that is not ready stays 📋 or 🚧 in FEATURES.md.

---

## Links & Resources

- **Architecture**: ./docs/ARCHITECTURE.md
- **Development Guide**: ./docs/DEVELOPMENT.md
- **User Guide**: ./docs/USER_GUIDE.md
- **Contributing Guide**: ./docs/CONTRIBUTING.md
- **Feature Registry**: ./FEATURES.md (THIS IS YOUR SOURCE OF TRUTH)
- **Repository**: https://github.com/jrmy-dev/gitsu
- **Website**: https://gitsu.byjrmy.dev
- **Tauri Docs**: https://tauri.app
- **git2-rs**: https://docs.rs/git2/latest/git2/
- **SolidJS**: https://docs.solidjs.com

---

## Notes for Future Sessions

- **Token Optimization**: Use `rtk` prefix for all commands (see parent CLAUDE.md)
- **Stale State is a Gotcha**: When refactoring async effects, guard against stale props
- **FEATURES.md is Not Optional**: Update it on every feature or fix commit
