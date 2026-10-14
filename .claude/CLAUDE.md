# Gitsu — Claude Code Configuration

## Project Overview
Gitsu is a fast, full-featured desktop Git client with optional AI assistance, built with Tauri (Rust) + SolidJS. Free and open source, with no account and no subscription.

**Key Tech Stack:**
- Backend: Rust + git2-rs + Tauri
- Frontend: SolidJS + plain CSS with design tokens (`src/styles/tokens.css`)
- Testing: Vitest (frontend), cargo test (backend)

**Repository**: github.com/jrmy-dev/gitsu  
**Lead Developer**: Jérémy (jrmy-dev)

---

## Feature Tracking (⚠️ IMPORTANT)

### Single Source of Truth: `FEATURES.md`

Every feature, bug fix, and change **must** be reflected in `./FEATURES.md`. This file is your contract with future you and the project maintainers.

### When to Update FEATURES.md

**On every commit that involves features:**

1. **Adding a New Feature**
   - Add entry under appropriate section
   - Mark status as `📋 Planned` or `🚧 In Development`
   - Include Pilier number if applicable
   - When complete, change to `✅ Complete` and add commit hash + date

2. **Modifying Existing Feature**
   - Update the entry with what changed
   - Add date and commit hash
   - If fixing a bug within a feature, move relevant line to "Bug Fixes & Stabilization"

3. **Removing a Feature**
   - Replace `[x]` with `[-]` and mark **DEPRECATED** 
   - Add deprecation date and reason
   - Keep in history for reference

4. **Fixing a Bug**
   - Add to "Bug Fixes & Stabilization" section
   - Include: date, commit hash, affected files, solution summary

### Pre-Commit Checklist (Do This Before `git commit`)

```bash
# 1. Verify FEATURES.md reflects your changes
rtk git diff FEATURES.md

# 2. If you've added/modified a feature, update it:
# - Edit FEATURES.md with your changes
# - Add commit date and hash
# - Stage it
rtk git add FEATURES.md

# 3. Then commit your actual changes
rtk git commit -m "feat: <description>" 

# 4. Verify FEATURES.md was included
rtk git show --name-only
```

### Example Commit Message Format

```
feat: Interactive Rebase UI full implementation

- Add RebaseEngine in rebase.rs with 7 git2-rs commands
- Implement InteractiveRebaseModal 4-step wizard in SolidJS
- Wire onInteractiveRebase handler to ActionToolbar
- Update FEATURES.md: Pilier 7 marked ✅ Complete
```

### FEATURES.md Structure Reference

| Status | Emoji | Usage |
|--------|-------|-------|
| Planned | 📋 | Not started, requirements still being defined |
| In Development | 🚧 | Active work, may be partially complete |
| Complete | ✅ | Shipped, tested, and merged to main |
| Deprecated | ❌ | Removed from codebase (keep for history) |

---

## Workflow Patterns

### Starting New Feature Work
```bash
# 1. Create feature branch
rtk git checkout -b feat/description

# 2. Create FEATURES.md entry (if not already exists)
# Add with status: 🚧 In Development

# 3. Work on implementation
# ... code ...

# 4. Before committing, update FEATURES.md
# Mark status ✅ Complete, add date/commit info

# 5. Commit with FEATURES.md included
rtk git add <files> FEATURES.md
rtk git commit -m "feat: ..."
```

### Fixing a Bug
```bash
# 1. Work on fix
# ... code ...

# 2. Update FEATURES.md "Bug Fixes & Stabilization" section
# Include: issue description, fix summary, commit hash

# 3. Commit with FEATURES.md update
rtk git add <files> FEATURES.md
rtk git commit -m "fix: <issue>"
```

### Code Review Handoff
When requesting code review, include in PR description:

```markdown
## Feature Updates
See `./FEATURES.md` for all features modified in this PR:
- [x] Feature A — Added May 12, commit xyz
- [x] Feature B — Bug fix applied
```

---

## Architecture Notes

### Pilier System
Features are organized by "Pilier" (pillar) for major milestones:

- **Pilier 1 (MVP)**: Core git operations (commit, push, branch, graph, diff)
- **Pilier 3 (UX Polish)**: Settings, auth, theme, title bar integration
- **Pilier 6 (Multi-Repo)**: Workspace architecture, repo manager, tabs
- **Pilier 7 (Advanced Git)**: Interactive rebase, worktrees, submodules
- **Pilier 8 (Stability)**: v1.0.0 release hardening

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
  - `error.rs` — Error handling

**Tests:**
- Rust tests live next to the code in `#[cfg(test)]` modules (`cargo test`)
- `src/__tests__/` — Vitest tests
- `e2e/` — End-to-end suite driving the real app (`pnpm e2e`, Windows)

---

## Common Tasks

### Running Tests
```bash
# Frontend (when tests exist)
rtk vitest

# Backend
rtk cargo test
```

### Building
```bash
# Dev mode (hot reload)
pnpm tauri dev

# Production build
pnpm tauri build
```

### Checking Code Quality
```bash
rtk cargo clippy   # Rust warnings
rtk tsc            # TypeScript errors
rtk prettier --check  # Formatting
```

---

## Known Patterns & Conventions

### Race Condition Guards (Stale State)
When async operations complete, guard against stale state:

```tsx
// In Diff.tsx pattern (see: c172a1c)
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

### Feature Flags via FEATURES.md
Don't use code feature flags. Instead:
1. List feature in FEATURES.md with status
2. If planned but not started, keep it as a planning reference
3. When implementing, change status to 🚧 In Development

---

## Links & Resources

- **Architecture**: ./docs/ARCHITECTURE.md
- **Development Guide**: ./docs/DEVELOPMENT.md
- **User Guide**: ./docs/USER_GUIDE.md
- **Contributing Guide**: ./docs/CONTRIBUTING.md
- **Feature Registry**: ./FEATURES.md (THIS IS YOUR SOURCE OF TRUTH)
- **Repository**: https://github.com/jrmy-dev/gitsu
- **Tauri Docs**: https://tauri.app
- **git2-rs**: https://docs.rs/git2/latest/git2/
- **SolidJS**: https://docs.solidjs.com

---

## Notes for Future Sessions

- **Token Optimization**: Use `rtk` prefix for all commands (see parent CLAUDE.md)
- **Stale State is a Gotcha**: When refactoring async effects, guard against stale props
- **FEATURES.md is Not Optional**: Update it on every feature commit
- **Merge Commits**: Prefer regular commits over merge commits for clarity
