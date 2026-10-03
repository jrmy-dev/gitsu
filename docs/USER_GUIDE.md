# Gitsu User Guide

This guide walks through every feature of Gitsu by task. Labels in **bold** are the exact texts shown in the app. `Mod` means **Ctrl** on Windows/Linux and **⌘** on macOS.

Gitsu is pre-1.0: where a feature is partial, this guide says so. The full status list is in [FEATURES.md](../FEATURES.md).

## Contents

- [The window at a glance](#the-window-at-a-glance)
- [Opening and cloning repositories](#opening-and-cloning-repositories)
- [Tabs](#tabs)
- [The commit graph](#the-commit-graph)
- [Staging changes](#staging-changes)
- [Committing](#committing)
- [Branches and remotes](#branches-and-remotes)
- [Merging and resolving conflicts](#merging-and-resolving-conflicts)
- [Rebasing](#rebasing)
- [Cherry-pick, revert, reset and undo](#cherry-pick-revert-reset-and-undo)
- [Stash](#stash)
- [Tags](#tags)
- [Bisect](#bisect)
- [Worktrees](#worktrees)
- [Submodules](#submodules)
- [Terminal](#terminal)
- [Pull requests](#pull-requests)
- [AI features](#ai-features)
- [Search history](#search-history)
- [Settings](#settings)
- [Troubleshooting](#troubleshooting)

## The window at a glance

| Area | What it holds |
|------|---------------|
| Title bar | One tab per open repository, a chevron listing all tabs when they do not fit, **+** to open another, the Settings gear |
| Toolbar | Branch pill (current branch; click it to switch branches), Undo, **Fetch**, **Pull**, **Push** and a chevron with more sync options, **New branch**, **Merge**, **Interactive rebase**, **Cherry-pick**, **Stash**, **New tag**, **Bisect**, the conflicts button (with a count badge), and on the right **Search history**, **Pull requests**, **Terminal**, **Open repository…**. Hover or focus a button for its name and shortcut; on wide windows Fetch, Pull, Push, Branch and Stash also show a caption. |
| Banner | Appears under the toolbar while a merge, rebase, cherry-pick, revert or bisect is in progress |
| Sidebar (left) | Filter box and collapsible sections: **Local**, **Remotes**, **Pull requests**, **Tags**, **Stashes**, **Worktrees**, **Submodules**; **Open repository…** and Settings at the bottom |
| Center | Search bar and scope buttons, the commit graph, and the diff panel when a commit or file is selected. Without an open repository: the welcome screen. |
| Right panel | **CONFLICTS** (when any), **STAGED**, **UNSTAGED**, and the commit composer |
| Status bar | Current branch, ↑ ahead / ↓ behind (click them to push / pull), staged / modified / untracked counts, operation in progress, last fetch time, sync state, **Terminal** toggle |

**Resizing** — drag the dividers between the sidebar, the center, the right panel, the graph and the diff panel, and above the terminal. Double-click a divider to restore its default size. With the keyboard, Tab to a divider, then use the arrow keys (Home / End for the minimum / maximum) and Enter to reset. Sizes are remembered. The window cannot be made smaller than 1024 × 640.

**Keyboard** — the sidebar is a single Tab stop: move with ↑ / ↓, ← to the section header, Enter to activate a row (checkout, open…). Shift+F10 or the Menu key opens the context menu of the focused sidebar row, selected commit or file. Dialogs keep the focus inside until closed, then give it back.

Gitsu refreshes its views after every action, when the window regains focus, and checks the active repository's status every 5 seconds while the window is focused, so changes made in another tool show up on their own.

## Opening and cloning repositories

**Welcome screen**

When no repository is open (first start, or after closing every tab), the center shows the welcome screen: **Open repository…**, **Clone repository…**, up to six **Recent** repositories (click one to open it), a reminder that you can drop a folder on the window, and a collapsible list of keyboard shortcuts.

**Open an existing repository**

1. Click **Open repository…** (welcome screen, sidebar footer or the folder button at the right of the toolbar), **+** in the tab bar, or press **Mod+O**. The **Open repository** dialog opens.
2. In the **Open** tab, either:
   - click **Browse…** and choose the repository folder,
   - type in the filter box to find a **Recent** repository and click it (or press Enter),
   - paste a folder path into the filter box and press **Enter**.

You can also drag a folder from your file manager and drop it anywhere on the window.

A recent entry that can no longer be opened shows an error with **Remove from recents**; the **×** on a recent row removes it too. Bare repositories are not supported.

**Clone**

1. Click **Clone repository…** on the welcome screen, or open the **Open repository** dialog and switch to the **Clone** tab.
2. Enter the **Repository URL** (`https://…` or `git@host:owner/repo.git`).
3. Under **Clone into folder**, choose the parent folder (**Browse…**). The hint shows the final path: `<parent>/<repository name>`. The destination must not exist or must be empty.
4. Click **Clone**. The new repository opens in a tab when done. Authentication follows the rules in [Troubleshooting › Authentication](#authentication-failures).

A clone shows a spinner while it runs; there is no progress bar or cancel button for a clone yet. Creating a new (empty) repository is not supported yet; use `git init` and open the folder.

## Tabs

- Each open repository has a tab showing its name, its current branch and a dot that is highlighted when the working tree has uncommitted changes. Hover a tab for its full path, branch and number of changed files.
- Click a tab to switch. Close a tab with its **×**, a middle-click, or **Delete** when the tab has keyboard focus.
- When the tabs do not fit, a chevron next to them lists every open repository.
- When two repositories have the same folder name, the tab shows a short hint to tell them apart.
- Open tabs and the active tab are restored at the next start; a tab you closed stays closed.
- A tab whose folder is gone (deleted, moved, unmounted drive) stays in place and shows **Folder not found** with **Locate…** (pick the folder's new location; the stale tab is replaced) and **Remove** (close the tab). It works again on its own once the folder is back.

## The commit graph

The graph lists up to the 5,000 most recent commits of the repository with these columns: **Branch / Tag**, **Graph**, **Commit message**, **Author**, **SHA**, **Date**.

- The checked-out branch's first-parent line is always the leftmost lane. Very wide histories are clipped after 14 lanes.
- A **// WIP** row at the top stands for uncommitted changes; stashes appear just above the commit they were created on.
- Conventional Commit types (`feat`, `fix`, …) are shown as colored badges.

**Navigate**

- Click a row to select it and open the diff panel. Double-click or press **Enter** for the commit details dialog.
- With the graph focused: **↑ / ↓**, **Page Up / Page Down**, **Home / End**; **Esc** clears the selection.
- In the diff panel, click a parent SHA to jump to it; **Esc** or the close button closes the panel.

**Scopes** (buttons next to the search box)

| Scope | Shows |
|-------|-------|
| **All** | All branches, remotes, tags and stashes |
| **Local** | Hides commits only reachable from remote branches |
| **Current** | Only commits reachable from HEAD |

**Search**

Type in **Search message, author, SHA or ref…**. Matching is a case-insensitive substring match on the full message, author name and e-mail, ref names, and a prefix match on the SHA. Non-matching rows are dimmed rather than hidden. The counter shows `position / count`; press **Enter** / **Shift+Enter** or the arrows to move between matches, **Esc** to clear. Search covers the commits loaded in the graph. The **Search history** button at the right of the box opens the keyword search described in [Search history](#search-history).

**Ref pills**

- Pills in the **Branch / Tag** column combine a local branch with its remote counterparts when they point at the same commit. The current branch is emphasized.
- Double-click a pill to check it out (a remote branch is checked out as a local tracking branch; a tag in detached HEAD).
- Right-click a pill for its menu: **Checkout …**, **Push …**, **Rename…**, **Copy branch name**, **Delete branch…**, **Force delete branch…** (local branches); **Copy tag name**, **Delete tag…** (tags); **Apply stash**, **Pop stash**, **Drop stash…** (stashes). When a commit carries more refs than fit, click the overflow pill to pick one.

**Commit actions**

Hover a row for quick buttons: **Pick** (cherry-pick onto the current branch) and **Branch** (create a branch here). Right-click a commit for:

- **View details**, **Copy SHA**, **Copy message**
- **Create branch here…**, **Create tag here…**
- **Cherry-pick commit**, **Revert commit…**
- **Reset current branch here (soft)…**, **(mixed)…**, **(hard)…**

With the graph focused, **Shift+F10** or the Menu key opens this menu for the selected commit.

**Commit details** shows the full message, author, date, parents and changed files (renamed files appear once, as a rename). When the `origin` remote (or the first remote when there is no `origin`) is on github.com, gitlab.com or bitbucket.org and an account is connected for that host, it also shows the commit's CI status.

**Blame** — when a committed file is shown in the diff panel, click **Blame** to annotate each line with its last commit (inline mode only).

**View file** — when a committed file is shown in the diff panel, **View file** opens the whole file as it is in that commit, read-only, with a **Copy** button.

**Drag and drop** — drag a commit onto another commit, or onto the current branch in the sidebar, to get a radial menu with **Cherry-pick** and **Reset here** / **Reset branch** (mixed reset). Drag a branch onto another branch in the sidebar for **Merge**, **Rebase** and **Compare**; **Compare** opens a read-only diff of what the dragged branch changes relative to the target.

## Staging changes

The right panel lists files in three sections:

- **CONFLICTS** — conflicted files during a merge, rebase, cherry-pick or revert; **Resolve…** opens the resolver.
- **STAGED** — what the next commit will contain.
- **UNSTAGED** — modified tracked files, then untracked files.

Each row shows a status badge (added, modified, deleted, renamed, untracked, conflicted) and, when available, the number of added and removed lines.

**Whole files**

- Tick a file's checkbox to stage or unstage it, or drag it between **STAGED** and **UNSTAGED**.
- **Stage all** and **Unstage all** act on every file.
- Right-click a file (or press Shift+F10 on it) for **Show diff**, **Stage file** / **Unstage file**, **Resolve conflicts…**, **Discard changes…** / **Delete file…** (unstaged) or **Discard all changes…** (staged), and **Copy path**.

**Hunks and lines**

1. Click a file to open its diff.
2. On the unstaged side, click **Stage hunk** in a hunk header to stage that hunk; on the staged side, the button is **Unstage hunk**.
3. Or click individual changed lines (Shift-click for a range) and press **Stage N lines** / **Unstage N lines**. **Clear** drops the selection.

Partial staging works on tracked text files; selecting lines needs the **Inline** layout. Untracked and binary files are staged as a whole. Unstaging hunks or lines needs Gitsu to know the staged and unstaged changes of the file separately; when it cannot, the diff shows the combined changes against HEAD with a notice, and hunk and line staging are disabled for that file. If a line selection cannot be applied exactly (an unselected line would be included), Gitsu warns you instead of staging something else.

**Diff viewer**

- **Inline** / **Split** switch the layout.
- A diff with more than 3,000 lines is hidden until you click **Show anyway**. Binary files show "Binary file — no text diff available."
- In the diff toolbar: **Discard** (or **Delete** for an untracked file) and **Stage file** on the unstaged side; **Discard** and **Unstage file** on the staged side.

**Discarding**

Every discard asks for confirmation and cannot be undone.

- On the unstaged side, **Discard** (diff toolbar), the trash button on a row and **Discard changes…** (context menu) drop the unstaged changes of a tracked file; its staged changes are kept.
- On the staged side, **Discard** and **Discard all changes…** put the file back to its last committed state, dropping both staged and unstaged changes.
- For an untracked file, **Delete** / **Delete file…** deletes it from disk.
- **Discard all** (UNSTAGED header) drops the unstaged changes of every tracked file; untracked files are kept.

## Committing

The composer sits under the file lists.

1. Choose a template: **Conventional** (type selector, where **—** means no prefix; optional scope; **!** marks a breaking change; subject), **Gitmoji** (emoji picker, subject) or **Freeform**.
2. Type the subject in **Commit message…**. The ruler turns amber past 60 characters and red past 72. Expand the body with the chevron to add **Optional extended description…**.
3. Click the commit button or press **Mod+Enter**. Its label tells you what will happen:
   - **Commit N files** — commits the staged files;
   - **Stage all & commit (N)** — nothing is staged, so all changed files (including untracked ones) are staged first;
   - **Amend last commit** — see below.
   Tick **push after** to push right after the commit (the first push of a branch sets its upstream); the label then ends with **& push**.

The draft message is kept per repository, so switching tabs does not lose it.

**Amend** — click the amend button next to the commit button. If the subject is empty, the last commit's message is loaded for editing. Staged changes are added to the amended commit; the original author is kept. Click again to cancel. Amending a commit you have already pushed means you will have to force-push it (**Force push…**, see [Branches and remotes](#branches-and-remotes)).

**AI suggestion** — **Suggest with AI** writes a message from the staged diff in the selected template; it becomes **↻ Regenerate** once a subject exists. The chip at the top right shows the configured provider; click it to open the AI settings. See [AI features](#ai-features).

**Author identity** — commits use `user.name` / `user.email` from your Git config, falling back to the author set in Settings › Git. If neither exists, the commit fails with a message telling you where to set it.

**Signing** — every commit Gitsu creates is signed when your Git config has `commit.gpgsign = true` (OpenPGP, X.509 or SSH per `gpg.format`, key from `user.signingkey`). **Sign commits with GPG** in Settings › Git also signs the commits made from the composer when `commit.gpgsign` is not set.

## Branches and remotes

**Switch branch**

Click the branch pill at the left of the toolbar (or focus it and press ↓). Type to filter, move with ↑ / ↓ and press **Enter**, or click a branch. Local branches come first, then remote ones; picking a remote branch checks out its local branch when one exists, otherwise creates a local tracking branch. **New branch…** at the top opens the new branch dialog.

**Create a branch**

- **New branch** in the toolbar, **New branch…** in the branch switcher, **+** next to **Local**, or **Mod+B**.
- Enter the **Branch name**, choose **Start from**: **Current branch** or **Selected commit** (when a commit is selected), and keep **Check out the new branch** ticked to switch to it. Click **Create & checkout** / **Create branch**.
- From the graph: **Branch** quick action or **Create branch here…**; from the sidebar: **Create branch from here…** on a branch or **Create branch from tag…** on a tag.

**Check out**

- Pick it in the branch switcher, double-click it in **Local** (or press Enter on it), or use **Checkout …** in its context menu.
- Double-click a remote branch (or **Checkout as local branch …**) to create a local branch tracking it; if the local branch already exists, it is checked out.
- Checking out a tag or a commit puts you in detached HEAD.
- Checkout never overwrites uncommitted changes: if a file would be overwritten, Gitsu refuses and lists the files (see [Troubleshooting](#your-local-changes-would-be-overwritten)).

**Rename and delete**

- **Rename…** in a branch's context menu.
- **Delete…** deletes a local branch (not the current one). If it has commits not merged anywhere, Gitsu asks again with **Force delete**. These confirmations can be turned off in Settings › General.
- To delete a branch on the remote, right-click it under **Remotes** and choose **Delete <branch> on <remote>…**, then **Delete on remote**. This removes it for everyone using that remote.

**Fetch, pull, push**

| Button | Shortcut | What it does |
|--------|----------|--------------|
| **Fetch** | Mod+Shift+F | Fetches the default remote (`origin`, or the only remote) |
| **Pull** | Mod+Shift+L | Fetches the current branch's upstream remote, then fast-forwards or merges the upstream branch |
| **Push** | Mod+Shift+U | Pushes the current branch to its upstream (or to `origin` under the same name) |

The chevron next to **Push** opens more options:

- **Pull (rebase)** — fetches, then replays your local commits on top of the upstream branch instead of creating a merge commit.
- **Force push…** — after a confirmation, overwrites the remote branch with your local history. It is a force push *with lease*: it is refused if the remote branch has commits you have not fetched.

Notes:

- Only one operation runs per repository at a time; the button shows a spinner meanwhile. While a fetch, pull or push runs, the chevron becomes **Cancel**, which stops it.
- After fetch/pull, a toast summarizes "N commits ahead · M behind" or "Up to date".
- If the branch has no upstream, **Push** asks **Publish branch?** — **Push & set upstream** pushes it and tracks the remote branch. **Push to … (set upstream)** in the sidebar context menu does the same.
- A pull that conflicts (merge or rebase) stops and opens the conflict resolver.
- Server rejections (non-fast-forward, protected branch…) are shown as errors.
- **Auto-fetch** runs every 600 seconds by default (Settings › General). A failure is reported once per repository, not at every interval.
- The status bar shows ↑ commits to push, ↓ commits to pull and the time of the last fetch. Click ↑ to push or ↓ to pull.

Adding, renaming or removing remotes is not available yet; use `git remote` in the terminal.

## Merging and resolving conflicts

**Merge**

1. Click **Merge** in the toolbar. The **Merge branch** dialog opens.
2. Pick **From branch** (local or remote); **Into** shows the current branch. The dialog previews the result, e.g. "3 commits to bring in · fast-forward (no merge commit)", "… · creates a merge commit", or that the branch is already merged. The preview is computed from the most recent commits and is left out for very long histories.
3. Optionally set **Commit message (optional)** (disabled for a fast-forward, which creates no commit) and click **Merge**. Gitsu fast-forwards when possible, otherwise creates a merge commit.

You can also right-click a branch and choose **Merge X into Y**, or drag a branch onto the current branch in the sidebar and choose **Merge**.

Gitsu refuses to start a merge that would touch files with uncommitted changes, and refuses any new operation while another one (merge, rebase, cherry-pick, revert, bisect) is unfinished.

**Resolve conflicts**

When a merge, pull, cherry-pick, revert, rebase or stash apply stops on conflicts, the resolver opens (also reachable via **Resolve conflicts** in the toolbar, the banner, or **Resolve…** in the staging panel).

1. Select a conflicted file on the left. The three panes show **Ours** (current branch, named in the pane header), **Base** (common ancestor) and **Theirs** (incoming).
2. Choose a resolution:
   - **Ours** — keep the current branch version;
   - **Theirs** — take the incoming version;
   - **Both** — ours followed by theirs in every conflict block;
   - **Edit** — edit the merged file by hand in the text area.
3. Click **Mark resolved**. If you edited the file and conflict markers remain, Gitsu asks for confirmation. If you fixed the file in your own editor, **Mark resolved (keep file)** stages it exactly as it is on disk.
4. When every file is resolved, finish the operation:
   - merge / cherry-pick / revert: **Commit merge** (or **Commit cherry-pick** / **Commit revert**), with an optional message — leave it empty for Git's default;
   - rebase: **Continue rebase** applies the remaining commits (it may stop again on the next conflict).

**Abort merge** / **Abort rebase** / … in the resolver, or **Abort** in the banner, restores the branch to its state before the operation. Unrelated local changes are kept. During a rebase, cherry-pick or revert, **Skip commit** drops the commit being applied and continues with the next one.

The banner under the toolbar reminds you of the unfinished operation ("Merge in progress · 2 conflicted files") with **Resolve conflicts** / **Commit** / **Continue**, **Skip commit** (rebase, cherry-pick, revert) and **Abort**.

## Rebasing

**Rebase the current branch onto another**

Right-click a branch (local or remote) and choose **Rebase <current> onto <branch>**, or drag the current branch onto the target branch in the sidebar and choose **Rebase**. Confirm with **Rebase**. On conflicts, resolve them as above and use **Continue rebase**, or **Abort**. **Skip commit** in the banner drops the commit being applied (its changes are discarded) and continues with the next one; it is also offered for a paused cherry-pick or revert.

**Interactive rebase**

1. Commit or stash your changes first — the dialog warns you (**Re-check** after cleaning up).
2. Click **Interactive rebase** in the toolbar and choose **Rebase onto** (a local or remote branch). The commits between that branch and HEAD are listed, oldest first. Merge commits are left out (the history is linearized, like `git rebase -i`).
3. Click **Next**, then edit the plan:
   - choose an action per commit: **Pick**, **Reword** (edit the message inline), **Squash** (meld into the previous commit, combining messages), **Fixup** (meld, keep the previous message), **Drop**;
   - reorder by dragging rows or with the move up / move down buttons;
   - keyboard: **↑ / ↓** move the focus, **Alt+↑ / Alt+↓** move the commit, **P R S F D** set the action.
   The first commit cannot be squashed or fixed up.
4. **Preview →** shows the resulting commits, dropped commits and squashed commits.
5. **Apply rebase** rewrites the branch. **Back** returns to the previous step.

Limitations:
- The `edit` action (stop to amend a commit) is not supported.
- If a step conflicts, the whole interactive rebase is cancelled and the repository is left unchanged. Resolve by rebasing in smaller steps or from the terminal.
- Rewritten commits keep their authors; the committer is you.

## Cherry-pick, revert, reset and undo

**Cherry-pick** — **Pick** on a graph row, **Cherry-pick commit** in the context menu, drag a commit onto the current branch, or **Cherry-pick** in the toolbar (enter a **Commit SHA**, a short SHA or a ref). The original author is kept. Conflicts open the resolver.

**Revert** — **Revert commit…** creates a new commit undoing the selected one ("Revert "…"" with the reverted SHA in the body).

**Reset** — **Reset current branch here (soft / mixed / hard)…**:

| Mode | Branch | Index | Working tree |
|------|--------|-------|--------------|
| soft | moved | kept | kept |
| mixed | moved | reset | kept |
| hard | moved | reset | **reset — uncommitted changes are lost** |

**Undo** — the Undo button (second in the toolbar) or **Mod+Z** outside text fields reverts the last HEAD movement recorded in the reflog. Hover the button to see what it would undo; it is disabled, with the reason in its tooltip, when nothing can be undone. A confirmation shows the operation, the plan and the target commit before anything changes:

- a checkout → switch back to the previous branch (or the previous commit, detached);
- a commit (including amend and merge commits) → soft reset, so its changes stay staged;
- anything else (merge, pull, reset…) → mixed reset, so file changes stay in the working tree.

Undo refuses when the commit to drop is already pushed (revert it instead), when HEAD moved outside Gitsu since, or while an operation is in progress. There is no redo.

## Stash

- **Create**: **Stash** in the toolbar or **+** next to **Stashes**. Optional **Message (optional)**, **Keep staged changes in index**, **Include untracked files**. Click **Stash**.
- **Apply / Pop / Drop**: click a stash in the sidebar to open its dialog (**Apply** keeps the stash, **Pop** removes it after applying, **Drop** deletes it). Double-click applies; right-click offers **Apply**, **Pop**, **Show stash commit**, **Drop…**.
- Stashes are also drawn in the graph; right-click their pill for the same actions.
- If applying conflicts with your changes, the stash is kept and Gitsu tells you to commit or stash your changes first. If the apply leaves conflicts, resolve them, then commit; a popped stash is kept in that case.

## Tags

- **Create**: **New tag** in the toolbar or **+** next to **Tags** opens the **New tag** dialog. Enter **Tag name** and **Commit (SHA, branch or HEAD)**. Tick **Annotated tag (with message)** to add a message. **Release notes** writes that message with AI from the commits since the previous tag (or since the first commit when there is none) and ticks **Annotated tag**; review the text before creating the tag (see [AI features](#ai-features)). Tick **Push tags to <remote>** to push right away (this pushes all local tags). **Create tag here…** on a commit creates a lightweight tag directly.
- **Push**: **Push <tag> to <remote>** in a tag's context menu pushes that tag; the **↑** button next to **Tags** or **Push all tags to <remote>** pushes every local tag.
- **Delete**: **Delete…** deletes the local tag only; it stays on remotes it was pushed to. **Delete on <remote>…** deletes the tag on the remote and keeps the local one.
- **Checkout <tag> (detached)**, **Create branch from tag…**, **Show commit**, **Copy tag name** are in the context menu.

Remote actions use `origin`, or the first remote when there is no `origin`.

## Bisect

Find the commit that introduced a bug by binary search.

1. Commit or stash your changes (bisect needs a clean working tree).
2. Click **Bisect** in the toolbar (dialog **Git bisect**). Enter a **Known-good commit** and a **Known-bad commit** (SHA, branch or tag; the bad one defaults to HEAD). The good commit must be an ancestor of the bad one. Click **Start bisect**.
3. Gitsu checks out a commit in the middle. Test it, then click **Good**, **Bad**, or **Skip** (cannot be tested) in the **Bisecting** banner. The banner shows progress and the commit being tested.
4. When the culprit is found, the banner shows **First bad commit** with **Show commit**; **Dismiss** hides it. If skipped commits leave several candidates, the bisect ends with a warning instead of a single culprit.
5. **Abort** ends the bisect and returns to the branch you were on.

A bisect survives an app restart. Running a test script automatically (`git bisect run`) is not supported.

## Worktrees

Requires the Git command line on `PATH`.

- **Add**: **+** next to **Worktrees** (or **+ Add worktree…** when there is none yet) opens the **Worktrees** dialog. Click **New worktree**, choose **New branch** (type a name) or **Existing branch** (pick one not checked out elsewhere), set the **Folder** (**Browse…**), then **Create worktree**.
- **Open**: double-click a worktree in the sidebar or **Open in new tab**.
- **Remove**: **Remove…** in the sidebar menu, or **Remove** in the dialog. The worktree folder is deleted; the branch is kept. If it has uncommitted or untracked files, Gitsu asks again before a **Force remove**. Locked worktrees cannot be removed from the sidebar.
- **Prune** removes administrative data for worktrees whose folder no longer exists.

Locking and unlocking worktrees is not available from the UI.

## Submodules

- The **Submodules** section lists each submodule with its path, commit and badges (**uninit**, **modified**).
- Right-click a submodule for **Update** (or **Initialize & update** when not initialized), **Open in new tab** (initialized only), **Sync URLs from .gitmodules** (recursive), **Copy URL**. Double-click opens it in a tab.
- **↻** in the section header updates all submodules recursively, initializing them when needed.

Init, update and sync use the Git command line. Adding and removing submodules are not available from the UI.

## Terminal

- Toggle with **Terminal** in the toolbar, **Terminal** in the status bar, or **Mod+`**. Resize it by dragging the divider above it.
- The shell starts in the active repository's folder. Switching tabs restarts it in the new repository.
- Default shell: PowerShell 7 (`pwsh`), then Windows PowerShell, then `%COMSPEC%` on Windows; `$SHELL`, then `bash`, then `/bin/sh` elsewhere. Choose another one in Settings › General › **Terminal shell** (applies to newly opened terminals).
- **Esc** goes to the shell while the terminal has focus.

## Pull requests

Works for repositories with a remote on `github.com`, `gitlab.com` or `bitbucket.org` (the `origin` remote is preferred). Self-hosted instances are not supported.

1. Connect your account: Settings › **Accounts**, paste a personal access token in the provider row and click **Connect**. **Get token ↗** opens the provider's token page. The token is verified, then stored in the OS credential store; **Logout** removes it. The same token is used for HTTPS fetch/push to that host.
2. Open the panel with **Pull requests** in the toolbar. It lists open pull/merge requests; click one to open it in your browser. **↻** refreshes.
3. **New** opens the form: **Title**, **From (head)** (defaults to the current branch), **Into (base)** (defaults to the branch `origin/HEAD` points to, else Settings › Git › **Default base branch**, else `main` or `master`), **Description**. **Generate description** writes a description with AI from the commits between base and head (and fills an empty title when the AI proposes one); see [AI features](#ai-features). Click **Create pull request**. Push the head branch first.

The sidebar **Pull requests** section shows the first open pull requests with **View all →**, or **Connect account…** when no token is stored.

Token notes: GitHub needs access to the repository (classic tokens: the `repo` scope for private repositories). GitLab uses the `PRIVATE-TOKEN` header (scope `api`). Bitbucket requests are sent with `Authorization: Bearer <token>`, which works with Bitbucket access tokens; app passwords use a different scheme and may be rejected.

## AI features

**Configure** — Settings › **AI** › **Configure AI provider…** (or the provider chip in the composer):

1. **Provider**: OpenRouter, Anthropic, OpenAI or Ollama.
2. **API key** — stored in the OS credential store (not needed for Ollama). Once saved, the field shows that a key exists; paste a new key to replace it.
3. **Base URL** — optional; leave empty for the provider's default. Must be `https://`, except `http://localhost` / `127.0.0.1` for local servers.
4. **Model** — pick one or choose **Custom…** and type the model id (for example `openai/gpt-4o` on OpenRouter or `llama3:70b` on Ollama).
5. **Commit message template** — the default template for suggestions.
6. **Test connection**, then **Save**.

Gitsu contacts the AI provider only when you click one of the buttons below. Identical requests within an hour are answered from an in-memory cache, and requests are rate-limited.

**Suggest a commit message** — stage your changes and click **Suggest with AI** in the composer. Gitsu sends the staged diff (truncated to about 6,000 bytes) and the subjects of the 5 most recent commits to the configured provider.

**Pull request description** — **Generate description** in the new pull request form sends the subjects of the commits between base and head and the diffs of up to 5 of those commits (truncated to about 4,000 bytes). A first `# Title` line in the answer fills the title if it is empty.

**Tag release notes** — **Release notes** in the **New tag** dialog sends the full messages of the commits since the previous tag (truncated to about 8,000 bytes) and puts the result in the annotated tag message.

## Search history

**Search history** (toolbar, the button in the graph search bar, or **Mod+P**) ranks the subjects of the 300 most recent commits by keyword overlap and returns up to 20 results with the matched keywords. It runs locally and does not call any AI provider. It does not understand dates or authors in the query. Suggested keywords are taken from the repository's own recent commit subjects. Click a result to select the commit in the graph.

## Settings

Open with the gear icon (title bar or sidebar footer) or **Mod+,**. Changes are saved immediately; **Done** closes the dialog. **Reset to defaults** (after a confirmation) restores theme, density, identity, auto-fetch, terminal and confirmation preferences; accounts, AI keys and Git profiles are kept.

| Tab | Settings |
|-----|----------|
| **Appearance** | Theme: **Dark**, **Light**, **System** (follows the OS live). Density: **compact**, **regular**, **comfy** |
| **General** | **Auto-fetch interval (seconds)** — minimum 30, 0 disables. **Ask for confirmation before destructive operations** (delete branch/tag, drop stash…). **Terminal shell** |
| **Git** | **Author name** / **Author email** — fallback identity when the repository's Git config has none. **Default base branch** — proposed as the pull request base when the remote does not advertise its default branch. **Sign commits with GPG** — sign commits made from the composer (uses your Git signing configuration) |
| **AI** | **Configure AI provider…** (used for commit messages, pull request descriptions and tag release notes) |
| **Accounts** | GitHub / GitLab / Bitbucket tokens; **Git profiles** (shown when a repository is open) — **+ New** saves a name, e-mail and optional signing key; **Apply** writes `user.name`, `user.email`, `commit.gpgsign` (and `user.signingkey`) to the active repository's local Git config (requires Git on `PATH`) |
| **Shortcuts** | Read-only list of keyboard shortcuts |
| **About** | Version |

## Troubleshooting

### Authentication failures

Error: *"Authentication failed for … Configure an SSH key or agent, a git credential helper, or add a personal access token in Settings."*

Gitsu cannot ask for a password or passphrase. It tries, in order: the SSH agent, the unencrypted keys `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa`, your Git credential helper, then a token stored in Settings › Accounts (HTTPS on `github.com`, `gitlab.com` or `bitbucket.org` only).

- **SSH**: load your key into an agent (`ssh-add ~/.ssh/id_ed25519`) — required for passphrase-protected keys. Check `ssh -T git@github.com` in a terminal.
- **HTTPS**: configure a credential helper (`git config --global credential.helper manager` on Windows with Git Credential Manager, `osxkeychain` on macOS, `libsecret` on Linux) and sign in once from the command line, or connect a token in Settings › Accounts.
- A custom `core.sshCommand` or `GIT_SSH_COMMAND` is respected by Git CLI operations (worktrees, submodules).
- Connections time out after 20 seconds; a stalled transfer after 2 minutes.

### Your local changes would be overwritten

Checkout, pull, merge, cherry-pick, revert and interactive rebase never overwrite uncommitted work. When they would, they stop and list the files: *"Your local changes to the following files would be overwritten by checkout: … Commit or stash them first."* Commit, stash (toolbar **Stash**) or discard those changes, then retry. Interactive rebase and bisect require a working tree without tracked changes.

### Cannot start: another operation is in progress

A previous merge, rebase, cherry-pick, revert or bisect is unfinished (possibly started from another tool). Use the banner under the toolbar to resolve and finish it, or **Abort** it.

### Windows SmartScreen blocks the installer

Builds are not code-signed yet. Click **More info** › **Run anyway**.

### WebView2 is missing (Windows)

Gitsu renders its UI with Microsoft Edge WebView2. If the app does not start or shows a blank window, install the **Evergreen WebView2 Runtime** from Microsoft's WebView2 download page and start Gitsu again. Corporate machines may block the automatic download.

### macOS says the app is damaged or from an unidentified developer

Right-click the app › **Open**, or run `xattr -dr com.apple.quarantine /Applications/Gitsu.app`.

### Git executable not found on PATH

Worktrees, submodule init/update, Git profiles and continuing a multi-commit cherry-pick/revert started by the Git CLI run the `git` command. Install Git from git-scm.com (or your package manager), make sure `git --version` works in a new terminal, and restart Gitsu so it picks up the new `PATH`.

### Commit signing fails

*"Cannot sign the commit: signing program 'gpg' was not found"* — install GnuPG (or `gpgsm` / `ssh-keygen` for X.509 / SSH), or set `gpg.program` in your Git config. For SSH signing, `user.signingkey` is required. Gitsu cannot show a passphrase prompt: use `gpg-agent` with a graphical pinentry or an SSH agent. To stop signing, set `commit.gpgsign` to `false`.

### No commit author configured

Set `user.name` and `user.email` (`git config --global user.name "…"`) or fill **Author name** / **Author email** in Settings › Git.

### AI suggestion fails

- *"AI not configured"* / *"No API key saved"* — open Settings › AI and save a provider and key.
- *"No staged changes"* — suggestions are based on staged changes only.
- *"No commits in range"* (pull request description, release notes) — base and head point to the same history; check the branches or the tag target.
- *"Plain http:// is only allowed for a local server"* — use `https://` for remote endpoints.
- *"Please wait …ms"* — requests are rate-limited to one every 500 ms.
- Ollama: make sure the server runs (`ollama serve`) and the model is pulled (`ollama pull <model>`).

### A tab shows a missing repository

The tab shows **Folder not found**: the folder was moved, deleted or is on an unplugged drive. Reconnect the drive (the tab works again on its own), click **Locate…** to pick the repository's new folder, or **Remove** to close the tab.

### Pull requests do not load

Check that the repository has a remote on `github.com`, `gitlab.com` or `bitbucket.org`, that an account is connected in Settings › Accounts, and that the token has access to the repository. Self-hosted GitLab and GitHub Enterprise are not supported yet.
