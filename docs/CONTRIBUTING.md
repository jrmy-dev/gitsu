# Contributing to Gitsu

Thanks for helping. Gitsu is a small project: focused pull requests with tests are the fastest way to get a change merged.

## Before you start

- **Bugs**: search the [issues](https://github.com/jrmy-dev/gitsu/issues) first. A good report includes the OS, the Gitsu version (Settings › About), the steps to reproduce, what you expected, what happened, and the exact error message.
- **Features**: open an issue before writing a large feature, so the design can be agreed on first. Check [FEATURES.md](../FEATURES.md) — it may already be planned or partially there.
- **Security issues**: do not open a public issue; report them privately to the maintainer.

## Workflow

1. Fork the repository and clone your fork.
2. Set up the project as described in [DEVELOPMENT.md](./DEVELOPMENT.md).
3. Create a branch from `main` named after the change type:
   ```sh
   git checkout -b feat/stash-preview
   git checkout -b fix/push-upstream-detection
   ```
4. Make your change, with tests (see the checklist).
5. Update [FEATURES.md](../FEATURES.md).
6. Push your branch and open a pull request against `main`. CI must pass.

Keep pull requests to one topic. Refactors unrelated to the change go in their own PR.

## Commit messages

Gitsu uses [Conventional Commits](https://www.conventionalcommits.org/). They are not cosmetic: semantic-release computes the next version and the changelog from them.

```
<type>[optional scope]: <description>

[optional body: what and why]

[optional footer: BREAKING CHANGE: …, Refs #123]
```

| Type | Use for | Release |
|------|---------|---------|
| `feat` | A new user-visible feature | minor |
| `fix` | A bug fix | patch |
| `perf` | A performance improvement | patch |
| `refactor` | Code change without behavior change | none |
| `test` | Tests only | none |
| `docs` | Documentation only | none |
| `style` | Formatting only | none |
| `chore` | Tooling, dependencies, housekeeping | none |
| `ci` | CI configuration | none |
| `build` | Build system | none |

Rules:

- English, imperative mood, lower-case description, no trailing period: `fix: keep staged changes when amending`.
- Use a scope only when it is meaningful and already used in the history (e.g. `graph`, `staging`, `rebase`); do not invent new ones for a single commit.
- Explain *why* in the body when it is not obvious.
- Breaking changes: add `!` after the type or a `BREAKING CHANGE:` footer. This publishes a new major version, so discuss it first.
- No AI attribution or signature lines in commit messages.

Examples:

```
feat(staging): unstage selected lines from the diff viewer

The backend already supported cmd_unstage_lines; the staged side of
the diff now offers the same line selection as the unstaged side.
```

```
fix: refuse checkout when an untracked file would be overwritten

libgit2's safe checkout reported a conflict without the path, so the
error said nothing useful. Collect the paths from the notify callback.
```

```
docs: document SSH agent requirement for encrypted keys
```

## Pull request checklist

- [ ] The change is limited to one topic; no unrelated formatting or refactoring.
- [ ] **Tests**: new logic has tests — Vitest in `src/__tests__/` for frontend logic, `#[cfg(test)]` tests next to the Rust code for backend behavior. Bug fixes include a test that fails without the fix whenever practical.
- [ ] `pnpm exec tsc --noEmit -p .`, `pnpm test` and `pnpm build` pass.
- [ ] `cargo test` and `cargo clippy -- -D clippy::correctness` pass (in `src-tauri/`).
- [ ] For UI changes: tried in `pnpm tauri dev`, in dark and light themes; screenshots in the PR description. Run `pnpm e2e` on Windows if you touched a covered flow, and `pnpm screenshots` if the change is visible in the README images (`docs/assets/`).
- [ ] **FEATURES.md** updated: new feature entry or status change (📋 / 🚧 / ✅ / ❌), or a "Bug Fixes & Stabilization" entry for a fix.
- [ ] User-facing docs updated when behavior or labels change (README, `docs/USER_GUIDE.md`); `docs/ARCHITECTURE.md` updated when you add a module, a command family, a persisted file or a security-relevant behavior.
- [ ] Commit messages follow the convention above.

## Code style

**General**

- All code, identifiers, comments, log and error messages in English.
- Comments explain *why* (a constraint, a pitfall, a decision), not what the next line does.
- Match the style of the surrounding code; prefer the simplest solution that works.
- Never let an operation overwrite or discard uncommitted work silently: refuse with an explanation instead.

**Rust**

- `cargo fmt` formatting; no new `clippy::correctness` warnings.
- Commands return `Result<T, String>` with readable messages; convert git errors with `user_error`.
- Run git work through `blocking()`; mutations through `blocking_write(write_lock(&repo_path), …)`. Never hold the `RepoManager` lock during git or disk I/O.
- Use `util::lock` for mutexes and `settings_manager::write_atomic` for config files.
- Run the `git` CLI only through `util::run_git` / `git_command` (non-interactive, timeout, no console window).

**TypeScript / SolidJS**

- Strict TypeScript; no `any` unless unavoidable at an untyped boundary.
- Backend errors are strings: use `errorMessage(e)` / `toastError(e, title)`.
- Mutations go through `exclusive()` / `runRepoAction()` (`gitActions.ts`) so they are serialized per repository and end with `notifyRepoChanged()`.
- Async effects re-check their inputs after every `await` and drop stale results.
- Use the design tokens in `src/styles/` (`var(--fg)`, `var(--accent)`…) rather than hard-coded colors.
- Pure logic goes in `utils/` or model files so it can be unit-tested.
- New user actions are registered in the action registry (`src/actions/`), so they appear in the command palette and in Settings › Shortcuts; give a default key binding only when it does not clash with an existing one.
- No competitor product names in code, UI strings or docs: describe the behavior itself.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](../LICENSE).
