# Gitsu Feature Registry

**Last updated**: 2026-10-03 · **Version line**: pre-1.0 (first automated release will be v0.1.0)

Single source of truth for what Gitsu can do. Every status below was checked against the code. "Backend only" means a Tauri command exists and is tested but no UI calls it yet.

| Status | Meaning |
|--------|---------|
| ✅ Complete | Works end to end from the UI |
| 🚧 Partial | Usable, with the limitation stated |
| 📋 Planned | Not implemented (or backend only, no UI) |
| ❌ Removed | Removed from the codebase; kept for history |

---

## Repository management

- [x] ✅ **Open repository** — Browse, paste a path, recent list (filter, remove), drop a folder on the window. Bare repositories are refused. — 407e83c, 2026-10-03
- [x] ✅ **Clone** — HTTPS/SSH with the standard auth chain into a chosen parent folder; half-cloned folders are removed on failure. No progress bar or cancel. — d088390 / 407e83c
- [x] ✅ **Welcome screen** — Shown when no repository is open: Open repository…, Clone repository…, up to six recent repositories, drop zone hint, shortcut list. Replaces the onboarding tour. — b3eef4a, 2026-10-03
- [x] ✅ **Multi-repository tabs** — Persisted across restarts (`open_repos.json`, the backend is the only source, so closed tabs stay closed), dirty indicator, branch, disambiguated names, middle-click or Delete to close, overflow list when tabs do not fit. — 407e83c / a2a14b5 / b3eef4a
- [x] ✅ **Missing repository folders** — A tab whose folder is gone shows "Folder not found" with Locate… (re-open from the new folder) and Remove; it recovers on its own when the folder returns. — 6bd33ae, 2026-10-03
- [x] ✅ **Automatic refresh** — On window focus, 5 s status poll while focused, after every operation (`repoVersion` contract). — 104df7d / 407e83c
- [x] ✅ **Auto-fetch** — Configurable interval (default 600 s, min 30 s, 0 disables); error reported once per repo. — 407e83c
- [ ] 📋 **Initialize a new repository** — No command. (The `default_branch` setting is now the "Default base branch" proposed for pull requests.)
- [ ] 📋 **Workspaces (repository groups, aggregated history)** — Backend only (`workspace/`, `cmd_*_workspace`, `cmd_get_aggregated_commits`, `cmd_get_workspace_stats`); the previous UI was removed.

## History graph

- [x] ✅ **Commit graph** — Pure lane allocator, HEAD first-parent chain pinned to lane 0, merges/octopus/criss-cross, WIP row, stashes, out-of-window parents faded; virtualized SVG rendering; up to 5,000 commits, 14 lanes visible. — 104df7d
- [x] ✅ **Ref pills** — Local + remote branches grouped when on the same commit, HEAD emphasized, tags, stashes, overflow menu; double-click to checkout. — 104df7d
- [x] ✅ **Scopes** — All / Local / Current. — 104df7d
- [x] ✅ **Search** — Substring on message, author, e-mail, ref names; SHA prefix; dims non-matches; match counter and Enter/Shift+Enter navigation. Limited to loaded commits. — 104df7d
- [x] ✅ **Keyboard navigation** — Arrows, Page Up/Down, Home/End, Enter (details), Esc. — 104df7d
- [x] ✅ **Commit context menu** — Details, copy SHA/message, create branch/tag, cherry-pick, revert, soft/mixed/hard reset. — 104df7d
- [x] ✅ **Commit details** — Message, author, date, parents, changed files (renames shown as one entry). — 02286d8 / ccd0d20
- [x] ✅ **CI status in commit details** — GitHub, GitLab or Bitbucket, from the `origin` remote (else the first remote) on the public host, when an account is connected for it. — 6bd33ae, 2026-10-03
- [x] ✅ **Blame** — Per-line blame of committed files in the diff panel (inline mode). — 02286d8
- [x] ✅ **View file at commit** — Read-only full file content from the commit diff panel, with copy. — 6bd33ae, 2026-10-03
- [x] ✅ **Drag and drop** — Commit → commit or current branch: Cherry-pick, Reset here / Reset branch (mixed). Branch → branch: Merge, Rebase, Compare (read-only diff between the two refs). The former "Reorder" entry is no longer offered. — 6bd33ae, 2026-10-03
- [x] ✅ **Search history** (formerly "Ask AI" / Semantic Search) — Local keyword scoring over the subjects of the last 300 commits, top 20, suggestions from the repository's own subjects; labelled as keyword search. No AI call, no date/author understanding. — b3eef4a, 2026-10-03

## Working tree and staging

- [x] ✅ **Status lists** — Conflicted, staged, unstaged (tracked then untracked) with badges and line counts. — 02286d8
- [x] ✅ **Stage / unstage files** — Checkbox, drag between sections, context menu, Stage all / Unstage all (deletions handled). — 02286d8
- [x] ✅ **Stage hunk** — From the unstaged side, built on index blobs (CRLF-safe). — 02286d8
- [x] ✅ **Stage selected lines** — Click / Shift-click lines; refuses selections that cannot be applied exactly. — 02286d8
- [x] ✅ **Unstage hunk / lines** — From the staged side of the diff when the staged and unstaged hunks of the file are known separately; otherwise the file is shown against HEAD and only whole-file unstage is offered. — 6bd33ae, 2026-10-03
- [x] ✅ **Discard changes (tracked files)** — Unstaged side (keeps staged changes), staged side (back to HEAD, staged and unstaged), and "Discard all" for tracked files, each with confirmation. — 02286d8 / 6bd33ae
- [x] ✅ **Delete untracked files** — "Delete" / "Delete file…" with confirmation; "Discard all" keeps untracked files. — 6bd33ae, 2026-10-03
- [x] ✅ **Diff viewer** — Inline / split, real line numbers, CRLF and no-newline handling, binary detection, 3,000-line guard with "Show anyway", partially staged files shown against HEAD when per-side hunks are unavailable, renames detected. — 02286d8 / ccd0d20

## Commit

- [x] ✅ **Composer** — Conventional (type, scope, breaking `!`), Gitmoji, Freeform templates; 72-char ruler; body; Mod+Enter. — 02286d8
- [x] ✅ **Stage all & commit** — When nothing is staged. — 02286d8
- [x] ✅ **Amend** — Loads the previous message, keeps the original author. — 02286d8
- [x] ✅ **Push after commit** — Same flow as the toolbar Push (publish prompt without upstream). — 02286d8
- [x] ✅ **AI commit message** — From the staged diff with OpenRouter, Anthropic, OpenAI or Ollama; real errors surfaced; 1 h cache, 500 ms rate limit. — 02286d8
- [x] ✅ **Commit signing** — OpenPGP (gpg), X.509 (gpgsm), SSH (ssh-keygen) for every commit Gitsu creates when `commit.gpgsign = true`, and for composer commits when the "Sign commits with GPG" setting is on; honors `gpg.format`, `user.signingkey`, `gpg.program`. — d088390
- [x] ✅ **Identity fallback** — Git config first, then Settings › Git author. — d088390
- [x] ✅ **Git profiles** — Save name/e-mail/signing key; Apply writes them to the repository's local config (needs Git CLI). — 407e83c

## Branches, remotes and tags

- [x] ✅ **Branch switcher** — Toolbar branch pill opens a filterable list of local and remote branches (keyboard operable) with "New branch…". — b3eef4a, 2026-10-03
- [x] ✅ **Create branch** — Toolbar, branch switcher, sidebar, graph; from current branch or selected commit; optional checkout. — 0c3a416
- [x] ✅ **Checkout** — Local branch, remote branch (creates/reuses tracking branch), tag or commit (detached); never overwrites local changes. — d088390
- [x] ✅ **Rename / delete branch** — Delete refuses unmerged branches, then offers force delete. — d088390 / 407e83c
- [x] ✅ **Fetch / pull / push** — One operation per repository at a time, busy state, real server rejections, ahead/behind summary, first push offers "Push & set upstream". — 0c3a416
- [x] ✅ **Pull with rebase** — "Pull (rebase)" in the chevron menu next to Push; conflicts open the resolver. — 6bd33ae, 2026-10-03
- [x] ✅ **Force push** — "Force push…" in the same menu, after a confirmation; with lease (refused when the remote has unfetched commits). — 6bd33ae, 2026-10-03
- [x] ✅ **Cancel fetch / pull / push** — The chevron becomes "Cancel" while one runs. — 6bd33ae, 2026-10-03
- [x] ✅ **Delete remote branch** — Remote branch context menu, with confirmation. — 6bd33ae, 2026-10-03
- [ ] 📋 **Manage remotes** — Add / rename / remove remotes, edit URLs.
- [x] ✅ **Tags** — Lightweight and annotated, from any revision, push all tags, delete local tag, checkout detached, branch from tag. — 0c3a416 / 407e83c
- [x] ✅ **Push single tag / delete remote tag** — Tag context menu (default remote). — 6bd33ae, 2026-10-03

## Merge, rebase and history rewriting

- [x] ✅ **Merge** — Local or remote branch, fast-forward when possible, custom message, preview of incoming commits and fast-forward vs merge commit, conflicts open the resolver. — 0c3a416 / b3eef4a
- [x] ✅ **Rebase onto a branch** — Context menu or drag; conflicts → continue / abort; commits re-signed when `commit.gpgsign` is set. — d088390 / 407e83c
- [x] ✅ **Skip commit** — Banner button for a paused rebase, cherry-pick or revert. — 6bd33ae, 2026-10-03
- [ ] 🚧 **Interactive rebase** — Pick, reword, squash, fixup, drop, reorder (drag, buttons, Alt+↑/↓), keyboard actions, preview. Limitations: no `edit` action; a conflicting step cancels the whole rebase (repository left unchanged); merge commits are linearized. — 0c3a416
- [x] ✅ **Cherry-pick** — Toolbar (SHA/ref), context menu, quick action, drag; original author kept; conflicts resolvable. — 0c3a416
- [x] ✅ **Revert** — Conflicts resolvable. — 0c3a416
- [x] ✅ **Reset** — Soft / mixed / hard with confirmation. — 104df7d
- [x] ✅ **Undo last operation** — Reflog-based with a backend plan (`cmd_describe_undo`) shown in the button tooltip and before confirming: checkout → previous branch, commit → soft reset, others → mixed reset; refuses pushed commits; button disabled when nothing can be undone. No redo. — 0c3a416 / 6bd33ae
- [x] ✅ **Conflict resolver** — Per file Ours / Theirs / Both / Edit, three-pane view with ours/theirs labels, "Mark resolved (keep file)", binary-safe, finishes merge / cherry-pick / revert or continues a rebase, skip commit, abort. — 0c3a416 / 6bd33ae
- [x] ✅ **Operation banner** — Merge / rebase / cherry-pick / revert in progress with conflict count, Resolve / Commit / Continue, Abort. — 0c3a416

## Stash, bisect, worktrees, submodules

- [x] ✅ **Stash** — Create (message, keep index, include untracked), apply, pop (kept on conflict), drop, shown in graph and sidebar. — 0c3a416
- [x] ✅ **Bisect** — Good / Bad / Skip / Abort, midpoint checkout, own state file, survives restart, restores the original branch. — d088390 / 0c3a416
- [ ] 📋 **Automated bisect (`git bisect run`)**
- [x] ✅ **Worktrees** — List, add (new or existing branch), open in tab, remove (force prompt), prune. Requires Git CLI. — 0c3a416
- [ ] 📋 **Lock / unlock / repair worktrees**
- [ ] 🚧 **Submodules** — List with status, initialize/update one or all, sync URLs, open in tab. Add/remove not implemented. Requires Git CLI. — 407e83c

## Integrations

- [x] ✅ **Hosting accounts** — GitHub / GitLab / Bitbucket personal access tokens verified then stored in the OS keychain; also used for HTTPS auth on the exact host. — 407e83c
- [x] ✅ **Pull requests** — List open PRs/MRs, open in browser, create a PR; sidebar summary. github.com, gitlab.com, bitbucket.org only. — 407e83c
- [ ] 🚧 **Bitbucket token type** — API calls use `Bearer` auth and the "Get token" link now points to Bitbucket access tokens (cfb5697). App passwords (Basic auth) are not supported.
- [ ] 📋 **Self-hosted GitLab / GitHub Enterprise**
- [x] ✅ **AI PR description** — "Generate description" in the new pull request form (commit subjects + diffs of up to 5 commits between base and head). — 6bd33ae, 2026-10-03
- [x] ✅ **AI release notes** — "Release notes" in the New tag dialog fills the annotated tag message from the commits since the previous tag. — 6bd33ae, 2026-10-03
- [x] ✅ **AI provider settings** — OpenRouter, Anthropic, OpenAI, Ollama (no key); base URL (https or local http), model, template, test connection; keys in keychain. — d088390 / 407e83c

## Terminal

- [x] ✅ **Integrated terminal** — PTY shell in the active repository, follows theme, resize, exit handling, UTF-8 safe, configurable shell. Single session. — 407e83c

## Application shell and settings

- [x] ✅ **Toolbar, sidebar, status bar** — Toolbar captions on wide windows; sidebar filter, counts, collapsible sections, context menus, drag and drop; status bar with clickable ahead/behind (push/pull), counts, operation state, last fetch. — 407e83c / b3eef4a
- [x] ✅ **Resizable panels** — Sidebar, changes panel, graph/diff split and terminal; drag, double-click to reset, arrow keys / Home / End / Enter when focused; sizes persisted. — b3eef4a, 2026-10-03
- [x] ✅ **Keyboard accessibility** — Dialogs trap and restore focus; sidebar tree navigable with arrows; Shift+F10 / Menu key opens context menus (graph, sidebar, files). — b3eef4a, 2026-10-03
- [x] ✅ **Minimum window size** — 1024 × 640; layout holds down to it. — b3eef4a, 2026-10-03
- [x] ✅ **Themes** — Dark, Light, System (live). — 407e83c
- [x] ✅ **Density** — Compact, regular, comfy (graph rows follow). — 104df7d
- [x] ✅ **Keyboard shortcuts** — Fetch, pull, push, new branch, undo, terminal, open repo, search, settings; Ctrl/⌘ per platform; layout-aware; disabled while a dialog is open (except terminal). — 0c3a416
- [ ] 📋 **Custom key bindings**
- [x] ✅ **Settings** — Appearance, General (auto-fetch, confirmations, terminal shell), Git (identity, default base branch for pull requests, signing), AI, Accounts, Shortcuts, About; "Reset to defaults" (keeps accounts, AI keys, profiles); atomic persistence, legacy `~/.gitsu` migration. — 407e83c / 6bd33ae
- [x] ✅ **Error reporting** — Human-readable backend errors in toasts, credentials redacted. — d088390

## Packaging and release

- [x] ✅ **CI** — Type check, Vitest, Vite build, cargo test, clippy (correctness). — bbde24d
- [x] ✅ **Automated releases** — semantic-release on `main`, version sync across manifests, changelog. — bbde24d
- [x] ✅ **Installers** — Windows (MSI, NSIS), macOS universal (DMG), Linux (AppImage, deb, rpm) via tauri-action. — bbde24d
- [ ] 📋 **Code signing / notarization**
- [ ] 📋 **Auto-update**
- [x] ✅ **E2E suite** — `pnpm e2e`: 20 tests against the real app driven over WebView2 CDP, results checked with the Git CLI (Windows, not in CI). — cf156b7..0d61a5e, 2026-10-03
- [x] ✅ **Generated screenshots** — `pnpm screenshots` regenerates `docs/assets/graph-dark.png`, `graph-light.png` and `conflicts.png` from the real app on the e2e fixture (Windows). — cc9e194 / e2757bc, 2026-10-03

## Landing Page (web/)

- [x] ✅ **Marketing landing page** — Rebuilt 2026-10-03 in English (`web/`, Vite + React). Editorial "repository ledger" design: Fraunces / Geist / Geist Mono, warm paper and ink with the logo's persimmon as the only accent, real app screenshots (annotated graph close-up, conflict resolver), git-command ledger, AI data-sent table, honest limits section, installers read live from the latest GitHub release (loading and error states). No fabricated stats or testimonials; WCAG AA contrast; reduced-motion aware. Not part of the app build.

## Removed

- [-] ❌ **DEPRECATED: Workspace UI (WorkspaceManager, AggregatedGraph)** — Removed 2026-10-03 (407e83c): unused and incomplete. Backend kept; see Workspaces above.
- [-] ❌ **DEPRECATED: PR summary generator UI (PRSummaryGenerator)** — Removed 2026-10-03 (407e83c): not reachable from the app. Backend command kept.
- [-] ❌ **DEPRECATED: Legacy panels (StashPanel, PullRequestPanel, SubmoduleManager, RepoTabs, RepoManager, BisectUI, BlameGutter, CommitDetailsPanel, AIPanel, GraphToolbar)** — Removed 2026-10-03 (407e83c, 02286d8): replaced by the sidebar, modals, PR slide-over and diff panel.
- [-] ❌ **DEPRECATED: Interactive rebase `exec` action** — Listed previously but never implemented.
- [-] ❌ **DEPRECATED: Onboarding tour** — Removed 2026-10-03 (b3eef4a): replaced by the welcome screen.
- [-] ❌ **DEPRECATED: Session fallback for open tabs (localStorage)** — Removed 2026-10-03 (a2a14b5): it re-registered tabs the user had closed; the backend's `open_repos.json` is the only source.

---

## Bug Fixes & Stabilization

### Full audit and overhaul — 2026-10-03 (d088390, 104df7d, 02286d8, 0c3a416, 407e83c, bbde24d)

**Backend (d088390)**
- ✅ Safe checkouts for FF merge/pull, checkout and interactive rebase: never overwrite uncommitted work, report the blocking files
- ✅ Push surfaces server rejections and sets upstream on first push; force push with lease
- ✅ Auth: SSH agent → key files (ed25519/ecdsa/rsa) → credential helper → stored PAT (exact host match), bounded attempts
- ✅ Merge, cherry-pick, revert and pull keep a resolvable conflict state; `status.conflicted`; commit/complete_merge honor MERGE_HEAD; abort keeps unrelated edits
- ✅ Stage all/file handle deletions; hunk and line staging rebuilt on index blobs
- ✅ Bisect rewritten (midpoint checkout, skip, state file, restore branch)
- ✅ Short SHAs, refs and `HEAD` accepted wherever a revision is expected
- ✅ Remote branch checkout creates a tracking branch; delete honors force
- ✅ Amend and cherry-pick keep the original author; commit signing (OpenPGP, X.509, SSH)
- ✅ Blame honors the revision and returns 1-based lines
- ✅ All git work in `spawn_blocking`, per-repo write lock, repo manager lock never held during I/O, poison-tolerant locks
- ✅ Open repositories persisted; paths normalized; single config dir with migration and atomic writes
- ✅ Clone with auth; terminal shell selection and UTF-8-safe output; AI base_url honored, Ollama keyless
- ✅ Human-readable errors with credentials redacted; no console window for git subprocesses; network and subprocess timeouts

**Graph (104df7d)** — pure tested lane layout (HEAD chain on lane 0, merges, octopus, criss-cross, stashes, WIP, out-of-window parents); single SVG per virtual window; refs column; working scopes; dimming search with match navigation; keyboard navigation; rewritten context menus; shared error helper; global `repoVersion`.

**Working tree (02286d8)** — correct status badges for staged/unstaged/untracked/conflicted; discard with confirmation; working-tree diff on click; hunk and line staging; diff parser fixes (doubled newlines, CRLF, real line numbers, binary and large-diff guards); commit header with files and blame; composer templates, amend, Ctrl+Enter, stage-all-and-commit, push after commit, real AI errors.

**Git operations UI (0c3a416)** — fetch/pull/push busy state, real errors, upstream setup, undo; global shortcuts; merge local/remote branches; per-file conflict resolver for merge/cherry-pick/revert/rebase; operation banner; prefilled, validated dialogs; interactive rebase reorder with pointer events (WebView2).

**Shell (407e83c)** — tab restore, picker with browse/paste/recents/clone; focus and periodic refresh; auto-fetch; Escape closes overlays; sidebar filter, counts, menus, drag and drop; status bar; terminal lifecycle; settings tabs; PR panel; dead components removed.

**CI and release (bbde24d)** — CI checks, semantic-release from `v0.0.0`, version sync, installers on release.

**Second audit pass — 2026-10-03 (80be2b1, cfb5697, 6bd33ae, ccd0d20, e2e: cf156b7..0d61a5e)**
- ✅ Keyring native backends enabled (Windows Credential Manager, macOS Keychain, Linux Secret Service/keyutils); before, keyring fell back to an in-memory mock and tokens/keys were lost on restart
- ✅ Content Security Policy enabled (was `null`); IPC-only `connect-src`
- ✅ Per-repository write lock in the backend; one mutating UI operation per repository ("Another operation is in progress")
- ✅ AI base URLs restricted to https (http only for loopback); a connection test never sends the saved key to a different endpoint
- ✅ Network operations: cancellation flag, relative local remote URLs resolved like `git`, remote-tracking refs updated after push
- ✅ Backend commands for unstage hunk/lines and discard including staged changes; UI for delete remote branch, push single tag, delete remote tag, skip commit, submodule sync
- ✅ "Sign commits with GPG" setting passed to commits; Conventional Commits breaking-change (`!`) toggle; lossless amend of unedited messages; per-repository commit drafts
- ✅ Undo confirmation shows the backend undo plan and the reason when nothing can be undone
- ✅ Global shortcuts ignored while a dialog is open (except the terminal toggle)
- ✅ E2E suite added (`pnpm e2e`): 20 scenarios against the real app, all passing
- ✅ Renames detected in commit details, working tree and full diffs (was add + delete)

**Closed tabs reopening — 2026-10-03 (a2a14b5)**
- ✅ The frontend kept its own copy of open tabs in `localStorage` and re-registered them whenever the backend reported none, resurrecting closed tabs (`src/stores/repoStore.ts`). The backend is now the single source of truth.

**Logging and Bitbucket tokens — 2026-10-03 (cfb5697)**
- ✅ `RUST_LOG` honored (tracing subscriber installed, default level `warn`); Bitbucket token link points to access tokens, which work with the `Bearer` auth the API calls use.

**UX/UI pass — 2026-10-03 (b3eef4a)**
- ✅ Welcome screen (open, clone, recent repositories, drop zone) replaces the emoji onboarding tour
- ✅ Resizable sidebar, right panel, graph/diff split and terminal (mouse and keyboard, persisted)
- ✅ Filterable branch switcher on the toolbar branch pill; toolbar labels on wide windows; distinct icons
- ✅ WCAG AA contrast in dark and light themes; neutral focus ring; consistent sentence-case labels
- ✅ Dialogs trap and restore focus; keyboard-operable sidebar and context menus (Shift+F10, arrows)
- ✅ Layout holds from 1024 px (window minimum 1024×640); tabs shrink with overflow menu
- ✅ "Search history" names the keyword search honestly (no AI involved)
- ✅ Merge dialog previews commits to bring in and fast-forward vs merge commit

### Earlier stabilization — 2026-05 to 2026-07 (condensed)

- **2026-07-10 (be136fa)** — Graph lane allocator rewrite (main branch straight, multi-waiter joins, no interrupted lanes); O(n²) graph render fixed with memos; column alignment and density-aware row height; frontend/backend argument mismatches fixed (stash, PR list, context menu, profile apply, new-branch checkout, stash keep-index); window control capabilities; clone flow opens the result; titlebar accessibility.
- **2026-05-19 (a9cdf33)** — Refined redesign: missing commands registered (bisect, blame, semantic search); merge, cherry-pick, tag, rebase and worktree dialogs wired; stash actions; drag and drop on commits, branches and files; PR panel placement; modal and banner styling to spec.
- **2026-05-18** — Foundation rewrite: design tokens, stores (`appStore`, `repoStore`, `dragStore`), DTO types, virtualized list dependency.
- **2026-05-11 to 2026-05-13** — Stale-SHA guards on repository switch (c172a1c); untracked files counted in change totals; WIP row opens its diff (8930071); selection reset on tab switch (0e60645); settings icon; search bar consolidation.

---

## How to Update This File

Update this file in the **same commit** as the change (see `.claude/CLAUDE.md` and [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md)).

**Adding a feature**

```markdown
- [ ] 🚧 **Feature name** — One-line description; what is missing so far
```

When it ships, switch to `- [x] ✅`, describe the final behavior and append `— <commit hash>, <YYYY-MM-DD>`.

**Partial features** — use 🚧 and always state the limitation ("Backend only", "GitHub only", …).

**Modifying a feature** — update its line (behavior, limitation, latest commit hash/date). A bug fix inside a feature goes to "Bug Fixes & Stabilization" instead.

**Removing a feature** — move it to "Removed" as `- [-] ❌ **DEPRECATED: Name** — Removed <date> (<hash>): <reason>`.

**Fixing a bug** — add a line under the current "Bug Fixes & Stabilization" heading: date, commit hash, affected area, what was wrong and how it was fixed.

Only mark ✅ what you verified from the UI. Never add numbers (performance, counts) that the code or a test does not back up.
