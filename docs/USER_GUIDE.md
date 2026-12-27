# Gitsu User Guide

This guide walks through every feature of Gitsu by task. Labels in **bold** are the exact texts shown in the app. `Mod` means **Ctrl** on Windows and Linux and **⌘** on macOS.

Where a feature has a known limitation, this guide says so. The status of every feature is tracked in [FEATURES.md](../FEATURES.md).

## Contents

- **Getting around**
  - [Installing and updating](#installing-and-updating)
  - [The window at a glance](#the-window-at-a-glance)
  - [Command palette](#command-palette)
- **Repositories**
  - [Opening, cloning and creating repositories](#opening-cloning-and-creating-repositories)
  - [Tabs](#tabs)
  - [Repository management and workspaces](#repository-management-and-workspaces)
  - [Repository settings](#repository-settings)
- **History**
  - [The commit graph](#the-commit-graph)
  - [Diffs, file history, blame and the editor](#diffs-file-history-blame-and-the-editor)
  - [Search history](#search-history)
- **Changes and commits**
  - [Staging changes](#staging-changes)
  - [Committing](#committing)
  - [Git hooks](#git-hooks)
- **Branches and collaboration**
  - [Branches and remotes](#branches-and-remotes)
  - [Merging and resolving conflicts](#merging-and-resolving-conflicts)
  - [Rebasing](#rebasing)
  - [Cherry-pick, revert, reset and undo](#cherry-pick-revert-reset-and-undo)
  - [Patches](#patches)
  - [Stash](#stash)
  - [Tags](#tags)
- **Repository tools**
  - [Bisect](#bisect)
  - [Worktrees](#worktrees)
  - [Submodules](#submodules)
  - [Git LFS](#git-lfs)
  - [GitFlow](#gitflow)
  - [Sparse checkout](#sparse-checkout)
  - [Activity log](#activity-log)
  - [Terminal](#terminal)
  - [Agent sessions](#agent-sessions)
- **Services**
  - [Pull requests, issues and Launchpad](#pull-requests-issues-and-launchpad)
  - [AI features](#ai-features)
  - [Signing and keys](#signing-and-keys)
  - [Authentication and trust prompts](#authentication-and-trust-prompts)
- **Reference**
  - [Settings](#settings)
  - [Keyboard shortcuts](#keyboard-shortcuts)
  - [Troubleshooting](#troubleshooting)

## Installing and updating

Installers for Windows, macOS and Linux are attached to every [GitHub release](https://github.com/jrmy-dev/gitsu/releases); the [README](../README.md#install) lists the files and the first-launch steps for each system.

**Updates** — Settings › **About** › **Check for updates automatically** (on by default) asks GitHub for the latest release shortly after startup and then every 6 hours; **Check for updates** checks now (also in the command palette). When a newer version exists, a bar above the status bar shows it with **View release**, **Remind me later** (asks again after 24 hours) and **Skip this version**. Builds signed for updates also offer **Download and install**, show the progress, then **Restart now**; other builds open the release page in your browser.

**What's new** — after an update, Gitsu shows the release notes of every version since the one you had. Settings › About › **What's new** (or **What's new** in the command palette) shows them again.

Gitsu embeds libgit2, so most operations work without Git installed. The **Git command line must be on your `PATH`** for worktrees, submodules, Git profiles, interactive rebase and interactive cherry-pick, patches, GitFlow, sparse checkout, Git LFS, hooks and repository maintenance. Commit signing needs `gpg`, `gpgsm` or `ssh-keygen` depending on your `gpg.format` (Git for Windows' bundled copies are used when they are not on `PATH`).

## The window at a glance

| Area | What it holds |
|------|---------------|
| Title bar | One tab per open repository (see [Tabs](#tabs)), a chevron listing the open and recently closed tabs, the **Repository management** button, **+** to open another repository, the Settings gear |
| Toolbar | Branch pill (current branch; click it to switch branches), **Undo**, **Redo**, **Fetch**, **Pull**, **Push** and a chevron with more sync options, **New branch**, **Merge**, **Interactive rebase**, **Cherry-pick**, **Stash**, **New tag**, **Bisect**, the conflicts button (with a count badge), and on the right **Search history**, **Pull requests**, **Agents**, **Terminal**, **Open repository…**. Hover or focus a button for its name and shortcut; Settings › Appearance › **Toolbar labels** shows captions under Fetch, Pull, Push, Branch and Stash |
| Banner | Appears under the toolbar while a merge, rebase, cherry-pick, revert, patch series or bisect is in progress |
| Sidebar (left) | Filter box, the **Repository settings** gear, and collapsible sections: **Local**, **Remotes**, **Pull requests**, **Tags**, **Stashes**, **Worktrees**, **Submodules**, **GitFlow**, **LFS** (when Git LFS is installed or the repository uses it); **Open repository…** and Settings at the bottom |
| Center | Search bar, scope buttons and the commit graph; below it the diff panel when a commit or file is selected, or the file view. Without an open repository: the welcome screen |
| Right panel | **CONFLICTS** (when any), **STAGED**, **UNSTAGED**, the AI bar (**Explain**, **Compose commits**) and the commit composer |
| Status bar | Working-tree dot, current branch, ↑ ahead / ↓ behind (click them to push / pull), changed and conflicted counts, operation in progress, the conflict prediction warning, running background tasks, last fetch time, sync state, the zoom level (when not 100 %), **Activity** and **Terminal** toggles |

**Resizing** — drag the dividers between the sidebar, the center, the right panel, the graph and the diff panel, and above the terminal. Double-click a divider to restore its default size. With the keyboard, Tab to a divider, then use the arrow keys (Home / End for the minimum / maximum) and Enter to reset. Sizes are remembered. **Mod+J** / **Mod+K** hide or show the sidebar and the right panel. The window cannot be made smaller than 1024 × 640.

**Zoom** — **Mod+=** / **Mod+-** / **Mod+0** zoom the whole interface from 50 % to 300 %, also while a dialog is open (remembered; the status bar shows the level, click it to reset). Numpad keys work too; on layouts where the digit row prints other characters (AZERTY), the digit row always switches tabs, so use the numpad or the physical minus key. **F11** toggles full screen. Settings › Appearance › **Interface size** sets a base size from 80 % to 150 %, multiplied with the zoom level; the setting shows the effective scale.

**Keyboard** — the sidebar is a single Tab stop: move with ↑ / ↓, ← to the section header, Enter to activate a row (checkout, open…). In the graph, **H** moves the focus to the sidebar and **L** to the file list on the right; **l** in the sidebar and **h** in the right panel come back to the graph. **Shift+F10** or the Menu key opens the context menu of the focused sidebar row, selected commit, file or tab. Dialogs keep the focus inside until closed, then give it back. All shortcuts are listed in [Keyboard shortcuts](#keyboard-shortcuts).

**Staying up to date** — Gitsu watches the folder of every open tab, so changes made in another tool (an editor, the command line) show up within a second. It also refreshes after every action and when the window regains focus, with a slow poll every minute as a safety net. Repositories that cannot be watched (inside WSL, or with more than 20,000 folders on Linux) are checked every 5 seconds while the window is focused.

**Notifications** — Settings › General › **Desktop notifications when a long operation ends in the background**: a fetch, pull, push, clone, rebase or Git LFS action that took 2 seconds or more and ends while another window is active shows a system notification. **Send a test notification** checks it; if nothing appears, allow Gitsu in the system's notification settings. Also in the command palette: **Toggle desktop notifications**. In-app messages (toasts) appear in the corner chosen in Settings › Appearance › **Notification position**.

## Command palette

**Mod+P** lists every action of the app with its shortcut. Type a few letters (fuzzy: "sac" finds **Stage all and commit**); recently used actions come first; unavailable actions are dimmed with the reason. ↑ / ↓ (or Page Up / Page Down) and Enter run, Esc closes.

Some entries open a list to pick from: **Checkout branch…**, **Checkout remote branch…**, **Switch repository…** (open tabs and recent repositories, also **Mod+Shift+O**), **View file at HEAD…**, **File history…** (**Mod+Shift+H**), **Blame file…**, **Go to commit…** (the 10,000 most recent commits), **Switch theme…**, **Open workspace…**, **Git LFS: Untrack pattern…**. Backspace in an empty list goes back to all actions.

The palette also holds actions that have no button of their own, for example **Fast-forward current branch to upstream**, **Set upstream of current branch…**, **Push tag…**, **Delete remote tag…**, **Edit tag message…**, **Squash merge branch into current…**, **Copy link to current commit**, **Open repository on the web**, **Repair worktrees**, **Sparse checkout…**, **Repository maintenance**, **Git config…**, **Signing settings…**, **Generate signing key…**, **UI preferences…**, **Customize key bindings…**, the **Diff:** toggles, **Graph: jump to HEAD** and **Graph: jump to pinned branch**, the **AI:** actions and the **GitFlow:**, **Git LFS:** and **Bisect:** actions.

**Mod+/** shows every shortcut by category.

## Opening, cloning and creating repositories

**Welcome screen**

When no repository is open (first start, or after closing every tab), the center shows the welcome screen: **Open repository…**, **Clone repository…**, **New repository…**, **Manage repositories…**, up to six **Recent** repositories (click one to open it), a reminder that you can drop a folder on the window, and a collapsible list of **Keyboard shortcuts**.

**Open an existing repository**

1. Click **Open repository…** (welcome screen, sidebar footer or the folder button at the right of the toolbar), **+** in the tab bar, or press **Mod+O**. The **Open repository** dialog opens.
2. In the **Open** tab, either:
   - click **Browse…** and choose the repository folder,
   - type in the filter box to find a **Recent** repository and click it (or press Enter),
   - paste a folder path into the filter box and press **Enter**.

You can also drag a folder from your file manager and drop it anywhere on the window, or use **Switch repository…** (**Mod+Shift+O**) to jump between open and recent repositories.

A recent entry that can no longer be opened shows an error with **Remove from recents**; the **×** on a recent row removes it too. Bare repositories are not supported.

A repository owned by another user (for example inside WSL, see below) asks **Trust this repository?** first: **Trust and open** adds that folder, and only that folder, to `safe.directory` in your global Git config.

**Clone**

1. Click **Clone repository…** on the welcome screen, or open the **Open repository** dialog and switch to the **Clone** tab.
2. Enter the **Repository URL** (`https://…` or `git@host:owner/repo.git`).
3. Under **Clone into folder**, choose the parent folder (**Browse…**). The hint shows the final path: `<parent>/<repository name>`. The destination must not exist or must be empty.
4. Optionally, expand **Browse repositories of a connected account** to pick one of your GitHub, GitLab or Bitbucket repositories (accounts are connected in Settings › Accounts): choose the account, filter, **Load more** for the next 100, and **HTTPS** or **SSH** for the URL that is filled in.
5. Optionally, expand **Options**:
   - **Depth**: only the last N commits (shallow clone), or **Or history since** a date.
   - **Branch** to check out, and **Only this branch** to fetch nothing else.
   - **Sparse checkout folders**: only these folders (one per line, like `src/app`) are checked out; files at the top level are always included.
   - **Initialize and update submodules (recursive)**.
6. Click **Clone**. A progress bar shows the objects received, the deltas resolved and the checkout; the status bar shows the same while the dialog is open. **Cancel clone** stops it and removes the partly cloned folder. The new repository opens in a tab when done. If the server asks for credentials, Gitsu asks you (see [Authentication and trust prompts](#authentication-and-trust-prompts)).

"History since", sparse checkout, **Only this branch** without a branch name, and a depth on a local repository are done by the Git CLI: such a clone cannot ask for a password (stored account tokens and your credential helper still work) and shows an indeterminate bar. Submodules are always fetched by the Git CLI.

**New repository**

1. Click **New repository…** on the welcome screen, in the **Open repository** dialog or in the command palette.
2. Choose the **Parent folder** and a **Name** (the hint shows the folder that will be created; an existing empty folder is reused). The **Default branch** comes from Git's `init.defaultBranch`, else the default branch setting, else `main`.
3. Optionally add a **Description**, pick **.gitignore templates** (type to filter; several can be combined, in the order you pick them), a **License** (the copyright holder and year are filled in for licenses that name one) and **Add a README.md**. **Create an initial commit with these files** is on by default.
4. Under **Remote repository**, choose a connected GitHub or GitLab account (Settings › Accounts) to create an empty repository there with the same name (**Private** or public), add it as `origin` with an **HTTPS** or **SSH** URL and push the initial commit.
5. Click **Create repository**. The repository opens in a new tab. If creating the remote or pushing fails, the local repository is kept and the error is shown.

**Open from the command line**

Run the Gitsu executable with a folder: `gitsu .` opens the repository of the current folder, `gitsu path/to/repo` (or any folder inside a repository) opens that one. When Gitsu is already running, the repository opens as a tab in the existing window, which comes to the front; an already open repository is simply activated. A folder that is not inside a Git repository shows an error in the app.

The installers do not add Gitsu to `PATH`: call the executable by its full path (in the install folder on Windows, inside `Gitsu.app/Contents/MacOS/` on macOS, the installed binary or the AppImage on Linux), or add its folder to `PATH` yourself. On macOS, `open -a Gitsu --args "$PWD"` works only when Gitsu is not running yet (`open` does not forward arguments to a running app).

**Repositories inside WSL (Windows)**

Repositories under `\\wsl$\<distro>\…` or `\\wsl.localhost\<distro>\…` belong to the Linux user, so opening one first asks to trust it (see above). Git commands that Gitsu runs for these repositories (hooks, worktrees, submodules, maintenance) run inside the distribution through `wsl.exe`, so Git must be installed there. WSL support is partial: such repositories are checked every 5 seconds instead of being watched, file access goes through the Windows file share (slower, no Linux file modes or symlinks), Git LFS actions and remembered HTTPS passwords use Windows' Git, and only a custom diff / merge command can be used as an external tool.

## Tabs

- Each open repository has a tab showing its name (or the alias you gave it), its current branch and a dot that is highlighted when the working tree has uncommitted changes. Hover a tab for its full path, branch and number of changed files. When two repositories have the same folder name, the tab shows a short hint to tell them apart.
- Click a tab to switch. Close a tab with its **×**, a middle click, **Delete** when the tab has keyboard focus, or **Mod+W**. Closing a tab while an operation runs in it asks first.
- **Mod+Shift+T** reopens the last closed tab (the ten most recent are kept, also listed under **Recently closed** in the tab chevron); a reopened tab is added at the end. **Ctrl+Tab** / **Ctrl+Shift+Tab** cycle, **Mod+1…8** jump to a tab and **Mod+9** to the last.
- Right-click a tab (or **Shift+F10** / Menu key when it has focus) for **Close**, **Close others**, **Close to the right**, **Rename…** (an alias shown instead of the folder name; **Reset name** undoes it), **Copy path**, **Reveal in recent list** and **Repository settings…**.
- **Worktree groups**: tabs of worktrees of the same repository are kept next to each other and underlined in a shared colour; hover shows the repository name. Turn it off with Settings › General › **Group worktree tabs**.
- Open tabs and the active tab are restored at the next start; a tab you closed stays closed.
- A tab whose folder is gone (deleted, moved, unmounted drive) stays in place and shows **Folder not found** with **Locate…** (pick the folder's new location; the stale tab is replaced) and **Remove** (close the tab). It works again on its own once the folder is back.

## Repository management and workspaces

Open the **Repositories** view with **Manage repositories…** on the welcome screen, the button left of **+** in the tab bar or **Repository management** in the command palette; **Close** or **Esc** returns to the repository.

- **Search repositories** filters every section by name or path; **Sort** orders them by name, path, or **Needs attention** (missing folders, then uncommitted changes, then behind, then ahead).
- Sections: **Favorites** (click ☆ on any row), **Open** (the tabs), **Recent**, **Project folders** and **Workspaces**.
- Each row shows the branch, the number of changed files (●), ahead/behind (↑ ↓) and the last fetch, filled in a few repositories at a time. Click a row to open it (or switch to its tab). **Fetch**, **Pull** (fast-forward only), **Reveal** (file manager) and, in Recent, **×** to remove it from the list.
- **Fetch all**, **Pull all** and **Open all** in a section header run on the repositories shown in that section, one after another. A panel lists each result; **Stop** ends the run after the current repository. **Pull all** only fast-forwards: a branch that diverged from its upstream, has no upstream, a detached HEAD or a merge/rebase in progress is listed as failed and left untouched. Bulk runs never ask for credentials — a repository that needs a password fails; fetch it from its row or tab instead.
- **Project folders**: **Add folder…** (for example your code folder). Gitsu lists the repositories it finds inside, up to 4 levels deep, skipping `node_modules`, build output, hidden and system folders. Results are kept until you click **Rescan**; a scan can be cancelled. **Remove** forgets a folder (nothing is deleted).
- **Workspaces** group repositories: **New workspace** (also **New workspace…** in the command palette; **Open workspace…** there opens every repository of the workspace you pick), then a name, a color, an icon and the repositories (from favorites, open, recent and scanned repositories, or **Add folder…**). Click a workspace to see its overview table (branch, status, ahead/behind, and the open **Pull requests** and **Issues** of each repository on its connected hosting account — `—` when none is connected) with **Fetch all** and **Pull all**; **Open all** opens every repository in tabs; **Edit** and **Delete** (repositories are never touched). A combined history of a workspace's repositories is not available yet.
- A repository hidden in its [repository settings](#repository-settings) no longer appears here; **Show hidden** in the header lists it again.

## Repository settings

**Repository settings…** (tab context menu, the gear next to the repository name at the top of the sidebar, or the command palette) overrides some settings for one repository. Each value is **Global setting** (follows Settings, shown in brackets), **On** or **Off**; a value set here always wins over Settings, which wins over the built-in default. They are kept in Gitsu's configuration folder, never in the repository. **Save** applies them.

- **Skip hooks by default** — the composer's **skip hooks** and the merges and pulls Gitsu commits.
- **Commit template** — a file (absolute, `~/…` or relative to the working tree) used instead of `commit.template` to prefill the composer.
- **Sign commits** / **Sign annotated tags** — the signing switches of Settings › Signing for this repository (keys and format stay in **Settings › Signing**).
- **Default pull mode** — fast-forward only, merge or rebase for Pull, its shortcut and the status bar.
- **Download Git LFS objects after a pull** (default on).
- **Update submodules after a checkout or pull** and **Fetch submodules when fetching** — only initialized submodules; the global values are in Settings › Git, and the **Submodule settings** dialog edits the same two values; a failure is shown as a warning.
- **Conflict prediction — Target branches** — the branches the current branch is compared with for this repository; empty follows Settings › Git › Target branches (else the remote's default branch).
- **Hide from the repository management view**.

**Use global settings** clears every override. GitFlow settings stay in the repository's Git config (see [GitFlow](#gitflow)).

## The commit graph

The graph shows the history of the repository with these columns: **Branch / Tag**, **Graph**, **Commit message**, **Author**, **Date**, **SHA** and **Changes** (lines added / removed and files changed).

- The checked-out branch's first-parent line is the leftmost lane (unless you [pin another branch](#hide-solo-and-pin-refs)). Up to 14 lanes are drawn; deeper lanes are folded onto the last one so the message column stays readable.
- A **// WIP** row at the top stands for uncommitted changes; stashes appear just above the commit they were created on.
- Conventional Commit types (`feat`, `fix`, …) are shown as colored badges.
- Authors are shown with a blobatar, a small figure drawn on your computer from their e-mail address (nothing is sent anywhere), in the graph, the Author column, the author filter, the commit details and the diff header. Settings › Appearance › **Avatars** switches to colored initials everywhere. Dates follow Settings › Appearance › **Dates**; hover a date for the exact time.
- Signed commits get a small mark after their subject; hover it for the signature status (see [Signing and keys](#signing-and-keys)).
- Hovering a branch or tag pill highlights the commits reachable from it and dims the others.

**Loading history**

There is no limit on the history. The first **Commits loaded at first** commits are loaded (Settings › Graph, 2,000 by default), then pages of 1,000 as you scroll near the end. With **Load more commits while scrolling near the end of the graph** off, **Load 1,000 more** and **Show all** buttons appear below the last row instead. The **Graph options** button (⋯) in the graph header also has **Show all commits** and **Load 1,000 more commits**. Searching, jumping to a commit, **Show in graph** from a file's history and similar actions load the rows they need.

**Columns**

Right-click the column header (or **Graph options** › **Columns…**) to show or hide columns (Graph and Commit message are always shown), show the **Commit description** (first line of the body) next to the subject, switch to a **Compact layout** (narrower columns, avatar without name) or **Reset columns to defaults**. Drag a header to reorder the columns and its right edge to resize it. The layout is the same for every repository.

**Navigate**

- Click a row to select it and open the diff panel. Double-click or press **Enter** for the commit details dialog.
- With the graph focused: **↑ / ↓** or **J / K**, **Page Up / Page Down**, **Home / End**; **Esc** clears the selection.
- **P** goes to the parent of the selected commit (for a merge, a menu lists its parents); **Shift+J** goes to the first parent and **Shift+K** to the first child.
- **Graph options** › **Jump to HEAD** (also **Graph: jump to HEAD** in the palette) selects the checked-out commit; **Go to commit…** in the palette picks any of the 10,000 most recent commits by message, SHA or author.
- In the diff panel, click a parent SHA to jump to it; **Esc** or the close button closes the panel.

**Select several commits**

**Mod+click** adds or removes a commit, **Shift+click** selects the range from the last clicked one, **Shift+↑ / Shift+↓** extend the selection; **Esc** clears it. A bar shows the count with **Compare** (two commits, or the WIP row and a commit), **Cherry-pick**, a **More actions** menu (**Interactive cherry-pick…**, **Revert…**) and **×**. Right-click the selection for **Compare …**, **Cherry-pick N commits** (oldest first), **Cherry-pick interactively…**, **Revert N commits…** (newest first), **Squash N commits…**, **Drop N commits…**, **Explain N commits with AI**, **Export as patch series…**, **Export as one patch file…**, **Copy SHAs** and **Clear selection**. Cherry-picking or reverting several commits stops at the first conflict (the resolver opens; the remaining commits are not applied).

**Scopes** (buttons next to the search box)

| Scope | Shows |
|-------|-------|
| **All** | All branches, remotes, tags and stashes |
| **Local** | Hides commits only reachable from remote branches |
| **Current** | Only commits reachable from HEAD |

**Search**

Type in **Search message, author, SHA, ref…**. Free text matches the message, the author and committer names and e-mails, ref names, and SHA prefixes, case-insensitively. Narrow it with terms: `author:jane`, `message:"fix crash"`, `sha:4f2a`, `file:src/app` (or `path:`; commits that changed that path). The search covers the whole history, not only the loaded rows: the counter shows `position / count` (`N+` while the scan is running) and **Enter** / **Shift+Enter** or the arrows move between matches, loading older history when needed. Non-matching rows are dimmed rather than hidden. **Esc** clears. The **Authors** button lists every author with their number of commits; tick some to dim the commits of the others. The **Search history** button at the right of the box opens the keyword search described in [Search history](#search-history).

**Ref pills**

- Pills in the **Branch / Tag** column combine a local branch with its remote counterparts when they point at the same commit. The current branch is emphasized. A local branch with a pull request also shows its `#number` (see [Pull requests](#pull-requests-issues-and-launchpad)).
- Double-click a pill to check it out (a remote branch is checked out as a local tracking branch; a tag in detached HEAD).
- Right-click a pill for its menu. Local branches: **Checkout …**, **Merge … into …**, **Rebase … onto …**, **Fast-forward to …**, **Push …**, **Push to…**, **Push to all remotes**, **Set upstream… / Change upstream…**, **Rename…**, **Copy branch name**, **Copy link to …**, **Open … on the web**, **Create worktree from branch…**, **Explain branch with AI**, **Delete branch…**, **Force delete branch…**, **Delete local and …**. Remote branches: checkout, merge, rebase, links, worktree, explain and **Delete … on …**. Tags: **Checkout … (detached)**, **Message…**, **Copy tag name**, links, push and delete per remote, **Delete tag…**. Stashes: **Apply stash**, **Pop stash**, **Explain with AI**, **Drop stash…**. Every pill menu also has the hide, solo and pin entries below. When a commit carries more refs than fit, click the overflow pill to pick one.

<a id="hide-solo-and-pin-refs"></a>**Hide, solo and pin refs**

- **Hide** a branch (with its remote branches), a tag, **Hide all tags**, **Hide all of <remote>** or **Hide stashes** from a pill menu, or with the eye buttons and **Hide in graph** in the sidebar. Commits that only hidden refs reach disappear from the graph. HEAD stays visible unless you hide its branch explicitly.
- **Solo** one or more refs (pill menu, or **Solo in graph** in the sidebar) to show only their history; **Remove from solo** undoes it.
- When refs are hidden, a **Hidden refs** button in the graph header lists them with **Show** for each and **Show all**; **Show all refs** in a pill menu or **Graph options** does the same.
- **Pin to the left** (pill menu, or **Pin to the left of the graph** in the sidebar) puts one branch's first-parent line in the leftmost lane instead of HEAD's. A pin button in the graph header (and **Graph: jump to pinned branch** in the palette) jumps to it; **Graph options** › **Unpin …** removes it.
- These choices are kept per repository folder on this computer.

**Commit actions**

Hover a row for quick buttons: **Pick** (cherry-pick onto the current branch) and **Branch** (create a branch here). Right-click a commit (or press **Shift+F10** / Menu key with the graph focused) for:

- **View details**, **Copy SHA**, **Copy message**, **Copy link to commit**, **Open commit on the web**, **Export as patch…**
- **Create branch here…**, **Create tag here…**, **Create worktree here…**
- **Cherry-pick commit**, **Revert commit…**
- **Explain with AI**, **Recompose later commits with AI…**
- On the checked-out branch: **Reword…**, **Edit commit (stop here)**, **Move up**, **Move down**, **Fixup into parent**, **Drop…** (see [Rewrite history from the graph](#rewrite-history-from-the-graph))
- **Reset current branch here (soft)…**, **(mixed)…**, **(hard)…**

Right-click the **// WIP** row to export the staged, unstaged or all working changes as a patch.

**Commit details** (double-click or Enter) shows the full message, author, date, parents, signature and changed files (renamed files appear once, as a rename), with **Copy SHA**, **Copy link**, **Open on the web**, **Explain with AI**, and **History** / **Blame** for each file. When the repository's remote is on a supported hosting service and an account is connected for it, it also shows the commit's CI status.

**Other worktrees** — when another worktree of the repository has uncommitted changes, a dashed WIP row labelled with its folder and branch appears above its HEAD commit. Selecting it shows a summary with **Open worktree** and **Show its HEAD commit**. Turn it off with Settings › Graph › **Show uncommitted changes of the other worktrees**.

**Drag and drop** — drag a branch pill of the graph, or a local or remote branch of the sidebar, onto another branch; drag a commit row onto the HEAD row or onto a local branch; drag the current branch onto a commit. While dragging, a chip shows what you carry, the places that accept it are outlined and the cursor refuses the others; **Esc** cancels. On release, a menu opens at the drop point with only the actions that apply, named after the refs. For example, with `main` checked out and `feature` dropped on it:

- **Merge feature into main** and **Rebase main onto feature** when the two branches diverged; **Fast-forward main to feature** when `main` has nothing of its own;
- **Interactive rebase main onto feature…** and **Reset main to feature (soft / mixed / hard)…**;
- **Compare feature and main** (a read-only diff of what `feature` changes relative to `main`) and, with a hosting account connected, **Start a pull request from feature to main…**.

A local branch dropped on a remote branch offers **Push feature to origin/feature** (**Force push … (with lease)…** when they diverged); a remote branch dropped on a local one that is behind offers the fast-forward. A commit dropped on the HEAD row or the current branch offers **Cherry-pick <sha> "<subject>"** (disabled when the commit is already there); on another local branch, **Checkout <branch> and cherry-pick …** (needs a clean working tree). The current branch dropped on a commit offers the three resets. A drop that means nothing (a commit on another commit, a branch on itself) opens no menu.

## Diffs, file history, blame and the editor

**Diff viewer**

Selecting a commit shows its files and the diff of the selected file below the graph; selecting a file in the staging lists shows its working-tree diff.

- **Inline** / **Split** switch the layout; **Hunks** / **Full file** show only the changed parts or the whole file with its changes; **Ignore whitespace** hides whitespace-only changes (hunk and line staging are disabled while it is on); **Wrap** wraps long lines. The arrows (also **Alt+↑ / Alt+↓**) go to the previous / next change. These choices are remembered.
- Code is syntax-highlighted (Settings › Editor › **Syntax highlighting**, or **Toggle syntax highlighting** in the palette; files over 1 MB are not highlighted).
- A diff with more than 3,000 lines is hidden until you click **Show anyway**. Binary files show "Binary file — no text diff available."
- **Images** (PNG, JPEG, GIF, WebP, BMP, ICO, SVG, up to 10 MB) are compared visually: **Side by side** with their dimensions and sizes, or **Overlay** with an opacity slider. For SVG files, **SVG source** shows the text diff instead.
- Git LFS files show the object id and size before and after instead of their content.
- In a commit's diff: **Blame** annotates each line with its last commit (inline layout only), **View file** opens the file as it is in that commit, **Restore…** restores files from the commit (see [Staging changes](#staging-changes)), **External diff** opens the change in your diff tool, and **History**, **Blame file** and **Edit** open the file view.

**File view**

The file view replaces the diff panel below the graph and has three tabs:

- **File** — the whole file at a commit or in the working tree (the **Working tree** button switches to the current version). Markdown files open in **Preview** (switch to **Code** for the source; scripts, forms and remote images are not loaded, links open in your browser). **Encoding** reads the file in another encoding (UTF-16, Windows-1252, ISO-8859-15, Shift_JIS, GBK, Big5, EUC-KR… — **Auto (UTF-8 / BOM)** by default); diffs, blame and history always read files as UTF-8. **Copy** copies the text; select lines, then **Copy link** / **Open on the web** to link to them on the hosting service. **Edit** opens the editor (working-tree files).
- **History** — every commit that changed the file, following renames (the older name is shown), 100 at a time with **Load more**, and the file's diff in the selected commit. For each commit: **Show in graph**, **Blame here**, **View file**, **Reset file to <sha>** and **Restore before**. Merge commits are listed only when Git's history simplification keeps them.
- **Blame** — the file in the working tree (uncommitted lines are marked **Not committed yet**) or at a commit, with the author, age and summary of the last commit of each block of lines and an age bar. Click a block to select its commit in the graph. The first 5,000 lines are shown; **Show all** shows the rest.

Open it with **File history…** (**Mod+Shift+H**), **Blame file…** or **View file at HEAD…** in the palette, **File history** / **Blame** / **Edit file** in a staging file's context menu, **History** / **Blame** in the commit details, or the buttons of the diff toolbar. **Esc** or the close button closes it.

**Editor**

**Edit** (diff toolbar, file view, **Edit file** in the staging menu) opens a working-tree file in Gitsu's editor, with the font, tab size, line numbers and wrapping of Settings › Editor. **Save** (**Mod+S**), **Save and stage**, **Close editor** (asks before dropping unsaved changes). The file keeps its encoding, byte order mark and line endings (a warning is shown when they are mixed). Binary files, Git LFS pointers, files over 2 MB and symbolic links cannot be edited; if the file changed on disk since you opened it, Gitsu asks before overwriting it.

## Search history

**Search history** (toolbar, the button in the graph search bar, or **Mod+Alt+F**) ranks the subjects of the 300 most recent commits by keyword overlap and returns up to 20 results with the matched keywords. It runs locally and does not call any AI provider. It does not understand dates or authors in the query (use the graph search terms for those). Suggested keywords are taken from the repository's own recent commit subjects. Click a result to select the commit in the graph.

## Staging changes

The right panel lists files in three sections:

- **CONFLICTS** — conflicted files during a merge, rebase, cherry-pick or revert; **Resolve…** opens the resolver.
- **STAGED** — what the next commit will contain.
- **UNSTAGED** — modified tracked files, then untracked files.

Each row shows a status badge (added, modified, deleted, renamed, untracked, conflicted), an **LFS** badge for Git LFS files and, when available, the number of added and removed lines.

The bar above the lists filters them (type part of a path; several words must all match; Esc clears), switches between **List** (full paths) and **Tree** (folders you can fold with a click or ← / →) and sorts by **Path**, **Name** or **Status**. The same bar sits above a commit's file list. List / Tree and the sort order are remembered for each of the two panels. In the tree, **+** / **−** on a folder stages or unstages everything in it, and right-clicking a folder offers **Stage folder** / **Unstage folder**, **Discard folder…**, **Stash folder…**, **Ignore folder**, **Ignore folder and stop tracking…**, **Open terminal here** and **Reveal in file manager**.

**Whole files**

- Tick a file's checkbox to stage or unstage it, or drag it between **STAGED** and **UNSTAGED**.
- **Stage all** and **Unstage all** act on every file (**Mod+Shift+S** / **Mod+Shift+U**).
- Right-click a file (or press Shift+F10 on it) for **Show diff**, **Stage file** / **Unstage file**, **Resolve conflicts…**, **Discard changes…** / **Delete file…** (unstaged) or **Discard all changes…** (staged), **File history**, **Blame**, **Edit file**, **Stash this file…**, **Track with LFS: …** and the actions below.

**Files: new, rename, delete, ignore**

- **+ File** (UNSTAGED header) or **New file…** in the command palette asks for a path relative to the repository, creates the empty file (and its folders) and opens it in your external editor (Settings › Tools) or, without one, in Gitsu's editor.
- Right-click a file: **Rename / move…** (a tracked file is moved in the index too, so the change shows as a rename), **Delete (to trash)…** (to the Recycle Bin / Trash; when that is not possible Gitsu asks before deleting permanently).
- **Ignore: This file**, **Ignore: All \*.ext files** and **Ignore: Folder x/** add a rule to the nearest `.gitignore` above the file (the repository's root one when there is none). Special characters are escaped, so the rule matches that name exactly. **Ignore locally (.git/info/exclude)** writes `.git/info/exclude` instead, which is never committed.
- For a tracked file, **Ignore and stop tracking: …** also removes the files the rule covers from the index, after listing them; they stay on disk and the commit records their removal.

**File modes**

A file whose executable bit changed shows **+x** or **−x**. **Stage mode change** / **Unstage mode change** (context menu) stage or unstage only that bit, not the content. On Windows, if many files show a mode change, `core.fileMode` is probably on: the banner's **Set core.fileMode=false** turns it off for this repository.

**Outside Gitsu**

Right-click a file for **Open in external editor**, **Open in diff tool** (**Open in merge tool** for a conflicted file), **Reveal in file manager**, **Open terminal here**, **Copy relative path** and **Copy absolute path**. The command palette opens the whole repository in your editor (**Open repository in external editor**, or **Open repository in <editor>** for each editor found), in a terminal (**Open repository in external terminal**) or in the file manager (**Reveal repository in file manager**). **Mod+D** (or **External diff** in the diff toolbar) opens the file shown in the diff panel in your diff tool. Choose the tools in Settings › Tools.

**Hunks and lines**

1. Click a file to open its diff.
2. On the unstaged side, click **Stage hunk** in a hunk header to stage that hunk; on the staged side, the button is **Unstage hunk**.
3. Or click individual changed lines (Shift-click for a range) and press **Stage N lines** / **Unstage N lines**. **Clear** drops the selection.

Partial staging works on tracked text files; selecting lines needs the **Inline** layout, and hunk buttons are hidden in **Full file** mode (line staging still works). Untracked, binary and Git LFS files are staged as a whole. Unstaging hunks or lines needs Gitsu to know the staged and unstaged changes of the file separately; when it cannot, the diff shows the combined changes against HEAD with a notice, and hunk and line staging are disabled for that file. If a line selection cannot be applied exactly (an unselected line would be included), Gitsu warns you instead of staging something else.

In the diff toolbar: **Discard** (or **Delete** for an untracked file) and **Stage file** on the unstaged side; **Discard** and **Unstage file** on the staged side.

**Discarding**

Every discard asks for confirmation (Settings › General › **Ask for confirmation before destructive operations**) and cannot be undone.

- On the unstaged side, **Discard** (diff toolbar), the trash button on a row and **Discard changes…** (context menu) drop the unstaged changes of a tracked file; its staged changes are kept.
- On the staged side, **Discard** and **Discard all changes…** put the file back to its last committed state, dropping both staged and unstaged changes.
- For an untracked file, **Delete** / **Delete file…** deletes it from disk.
- **Discard hunk** (next to **Stage hunk** / **Unstage hunk**) and **Discard N lines** (with a line selection) drop only part of a file. On the unstaged side the selected changes are reverted in the working file; on the staged side they are removed from the index and from the working file, which is refused while the file also has unstaged changes. Line endings and the lines you did not select are kept byte for byte (CRLF checkouts included); if the file changed since its diff was shown, nothing is written and Gitsu asks you to refresh. Not available for Git LFS files, binary files or with **Ignore whitespace** on.
- **Discard all** (UNSTAGED header) drops the unstaged changes of every tracked file; untracked files are kept.

**Restoring files from a commit**

- In a commit's diff, **Restore…** (file toolbar) or **restore…** (commit header) opens **Restore files**: check one or more files, then **Restore from <commit>** or **Restore before <commit>**. The files are written to the working tree and staged; a file that does not exist in that version is deleted.
- In the file's **History**, **Reset file to <commit>** and **Restore before** do the same for the file you are viewing (its older name is used when it was renamed since).
- Files with uncommitted changes are listed and only overwritten after you confirm.

## Committing

The composer sits under the file lists.

1. Choose a template: **Conventional** (type selector, where **—** means no prefix; optional scope; **!** marks a breaking change; subject), **Gitmoji** (emoji picker, subject) or **Freeform**.
2. Type the subject in **Commit message…**. The counter turns amber at 60 characters and red at 72. Expand the body with the chevron to add **Optional extended description…**.
3. Click the commit button or press **Mod+Enter**. Its label tells you what will happen:
   - **Commit N files** — commits the staged files;
   - **Stage all & commit (N)** — nothing is staged, so all changed files (including untracked ones) are staged first (also **Mod+Shift+Enter** from anywhere);
   - **Amend last commit** — see below.

   Tick **push after** to push right after the commit (the first push of a branch sets its upstream); the label then ends with **& push**. Tick **skip hooks** to commit without running the `pre-commit` and `commit-msg` hooks (see [Git hooks](#git-hooks)).

The draft message is kept per repository, so switching tabs does not lose it. **Mod+Shift+M** puts the cursor in the message box.

**Amend** — click the amend button next to the commit button. If the subject is empty, the last commit's message is loaded for editing. Staged changes are added to the amended commit; the original author is kept. Click again to cancel. Amending a commit you have already pushed means you will have to force-push it (**Force push…**, see [Branches and remotes](#branches-and-remotes)).

**Co-authors** — **+ Co-author** lists the authors of recent history (type to filter, or type `Name <email>`); each one picked becomes a chip and is added as a `Co-authored-by:` line at the end of the message. They are kept with the draft.

**Commit template** — when the repository's Git config sets `commit.template` (or its [repository settings](#repository-settings) name a template file), an empty draft is prefilled from it, again after each commit. Your draft is never overwritten. Before committing, the template's own comment lines (lines starting with `#`, or `core.commentChar`) that you left unchanged are removed (Settings › Git › **Strip comment lines from commit messages when the repository has a commit template**); comment-like lines you typed are kept.

**AI suggestion** — **Suggest with AI** writes a message from the staged diff in the selected template; it becomes **↻ Regenerate** once a subject exists. The chip at the top right shows the configured provider; click it to open the AI settings. See [AI features](#ai-features).

**Author identity** — commits use `user.name` / `user.email` from your Git config, falling back to the author set in Settings › Git. If neither exists, the commit fails with a message telling you where to set it. Git profiles (Settings › Accounts) switch identities per repository.

**Signing** — every commit Gitsu creates is signed when your Git config has `commit.gpgsign = true` (OpenPGP, X.509 or SSH per `gpg.format`, key from `user.signingkey`). **Sign commits made in Gitsu** in Settings › Signing also signs the commits made in Gitsu when `commit.gpgsign` is not set. See [Signing and keys](#signing-and-keys).

## Git hooks

Gitsu runs the repository's Git hooks like the Git command line does (it needs Git 2.36 or later on `PATH`). Hooks are looked up in `core.hooksPath` or in the repository's `hooks` folder (shared by its worktrees); `*.sample` files are ignored.

- **Commit and amend**: `pre-commit` (files it re-stages, for example with lint-staged, are committed), `prepare-commit-msg`, `commit-msg`, `post-commit`, and `post-rewrite` after an amend. The same runs when you commit a merge, cherry-pick or revert from the conflict resolver.
- **Merge and pull**: a merge commit runs `pre-merge-commit`, `prepare-commit-msg` and `commit-msg`; `post-merge` runs after merges and pulls that updated your files.
- **Push**: every push (branches, force push, tags, deleting remote branches and tags) runs `pre-push`. Pushes cannot skip it.
- **Checkout and clone**: `post-checkout`. **Rebase**: `post-rewrite` after a pull with rebase, a rebase and an interactive rebase.

A failing `pre-…` hook or `commit-msg` stops the operation with "The <hook> hook failed (exit code N)" and the end of its output (expand the message to read more). A failing `post-…` hook never undoes the operation; its output is shown as a warning. A hook is stopped after 10 minutes. Every hook run is listed in the [Activity log](#activity-log).

**skip hooks** in the composer (and in the conflict resolver) works like `git commit --no-verify`: it skips `pre-commit` and `commit-msg` (and `pre-merge-commit` for merges); `prepare-commit-msg`, `post-commit` and `post-rewrite` still run. Its initial state comes from Settings › Git › **Skip the pre-commit, commit-msg and pre-merge-commit hooks by default (--no-verify)**, or from the repository settings; merges and pulls follow the same setting.

Limitations: a rebase onto a branch (context menu or drop menu) and a pull with rebase only run `post-rewrite`; cherry-picks, reverts and stash operations run no hooks, except the commit hooks when you commit a conflicted cherry-pick or revert from the resolver.

## Branches and remotes

**Switch branch**

Click the branch pill at the left of the toolbar (or focus it and press ↓). Type to filter, move with ↑ / ↓ and press **Enter**, or click a branch. Local branches come first, then remote ones; picking a remote branch checks out its local branch when one exists, otherwise creates a local tracking branch. **New branch…** at the top opens the new branch dialog. **Checkout branch…** in the palette does the same from the keyboard.

**Create a branch**

- **New branch** in the toolbar, **New branch…** in the branch switcher, **+** next to **Local**, or **Mod+B**.
- Enter the **Branch name**, choose **Start from**: **Current branch** or **Selected commit** (when a commit is selected), and keep **Check out the new branch** ticked to switch to it. Click **Create & checkout** / **Create branch**.
- From the graph: **Branch** quick action or **Create branch here…**; from the sidebar: **Create branch from here…** on a branch or **Create branch from tag…** on a tag.

**Check out**

- Pick it in the branch switcher, double-click it in **Local** (or press Enter on it), or use **Checkout …** in its context menu.
- Double-click a remote branch (or **Checkout as local branch …**) to create a local branch tracking it; if the local branch already exists at the same commit, it is checked out. When the local branch points elsewhere, Gitsu asks what to do: **Reset <branch> to <remote>** (if the local branch has commits that are not on the remote, they are listed and you must tick **Remove N commits from <branch>**; Gitsu keeps them under `refs/gitsu-backup/branches/<branch>/<date>` and tells you so — `git log refs/gitsu-backup/branches/...` shows them, `git branch <name> refs/gitsu-backup/branches/...` restores them), **Check out <branch> as it is**, or **Create a new local branch** from the remote branch.
- Checking out a tag or a commit puts you in detached HEAD.
- Checkout never overwrites uncommitted changes: if a file would be overwritten, Gitsu refuses and lists the files (see [Troubleshooting](#your-local-changes-would-be-overwritten)).

**Rename and delete**

- **Rename…** in a branch's context menu.
- **Delete…** deletes a local branch (not the current one). If it has commits not merged anywhere, Gitsu asks again with **Force delete**. These confirmations can be turned off in Settings › General.
- **Delete local and origin/…** deletes the branch and its upstream branch on the remote, after a confirmation.
- To delete several branches, Mod-click or Shift-click them under **Local**, then right-click one: **Delete N branches…** or **Delete N branches and their remote branches…**. The confirmation lists them and marks those whose commits would be lost (when the remote branch goes too, any branch not merged into the current one); a second question offers to force delete those — **Cancel** keeps them and deletes the others. The current branch and branches checked out in another worktree are skipped, with the reason (remove the worktree or switch it to another branch first).
- To delete a branch on the remote, right-click it under **Remotes** and choose **Delete <branch> on <remote>…**, then **Delete on remote**. This removes it for everyone using that remote.

**Fast-forward and upstream**

- **Fast-forward to origin/…** in a local branch's context menu (sidebar or graph pill) moves the branch to its upstream when it is only behind (no commits of its own). The branch does not need to be checked out: only the branch moves, your working files are untouched. On the current branch it updates the files like a pull, and never overwrites local changes. A branch checked out in another worktree must be fast-forwarded there. Fetch first to get the latest remote commits.
- **Set upstream… / Change upstream…** chooses the remote branch a local branch tracks (pull, push and the ↑ ↓ counts use it). Type `<remote>/<name>` for a branch you have not pushed yet. **Unset upstream** removes it.

**Links to the hosting service**

For remotes on GitHub, GitLab or Bitbucket, **Copy link to …** and **Open … on the web** are in the context menu of local branches (their upstream branch), remote branches and tags, in the sidebar and on graph pills; **Open on the web** on a remote opens the repository page. The commit details dialog and the graph's commit menu have links for the commit, and the file view for the file at that commit — select lines first to link to them; the command palette has **Copy link to current commit**, **Open current branch on the web** and **Open repository on the web**. Self-hosted servers connected in Settings › Accounts › **Self-hosted servers** get links automatically; add other hosts (Bitbucket Server / Data Center, or a GitHub / GitLab server without a token) under **Web links for other servers**.

**Fetch, pull, push**

| Button | Shortcut | What it does |
|--------|----------|--------------|
| **Fetch** | Mod+Shift+F | Fetches the default remote (`origin`, or the only remote) |
| **Pull** | Mod+Shift+L | Fetches the current branch's upstream remote, then integrates the upstream branch with the default pull mode |
| **Push** | Mod+Shift+K | Pushes the current branch to its upstream (or to `origin` under the same name) |

The chevron next to **Push** opens more options:

- **Pull (fast-forward only)**, **Pull (merge)**, **Pull (rebase)** — pull with that mode once; the one marked *default* is what **Pull** does (Settings › General › **Default pull mode**, merge unless you change it). Fast-forward only refuses to pull when your branch and the upstream have diverged; rebase replays your local commits on top of the upstream branch instead of creating a merge commit.
- **Fetch all remotes** — fetches every remote of the repository.
- **Push to…** — choose the remote and the branch name on it; tick **Track … as upstream** to make it the branch's upstream (pull and push then use it). Also in a local branch's context menu.
- **Push to all remotes** — pushes the current branch to every remote (under its upstream's name on the upstream remote, its own name elsewhere). A remote that fails does not stop the others; the message lists each failure. The upstream is not changed.
- **Force push…** — after a confirmation, overwrites the remote branch with your local history. It is a force push *with lease*: it is refused if the remote branch has commits you have not fetched.

Notes:

- Only one operation runs per repository at a time; the button shows a spinner meanwhile. While a fetch, pull or push runs, the chevron becomes **Cancel**, which stops it.
- After fetch/pull, a message summarizes "N commits ahead · M behind" or "Up to date".
- If the branch has no upstream, **Push** asks **Publish branch?** — **Push & set upstream** pushes it and tracks the remote branch. **Push to … (set upstream)** in the sidebar context menu does the same.
- A pull that conflicts (merge or rebase) stops and opens the conflict resolver.
- Server rejections (non-fast-forward, protected branch…) are shown as errors. When the server asks for credentials, see [Authentication and trust prompts](#authentication-and-trust-prompts).
- Settings › General also has **Stash local changes before pulling and restore them after (autostash)** (if restoring them conflicts, or the pull stops on conflicts, your changes stay in the stash "gitsu autostash before pull" — apply it from **Stashes** once done), **Fetch all remotes (Fetch, Pull and auto-fetch)** and **Prune on fetch** (remove remote branches deleted on the server: **Follow Git (fetch.prune)**, **Always** or **Never**).
- **Auto-fetch** runs every 600 seconds by default (Settings › General; 0 disables it). It never asks for credentials, and a failure is reported once per repository, not at every interval.
- The status bar shows ↑ commits to push, ↓ commits to pull and the time of the last fetch. Click ↑ to push or ↓ to pull.

**Remotes**

- **+** next to **Remotes** in the sidebar (or **Add remote…** in the palette) opens **Add remote**: enter a **Name** and a **URL**, or open **Browse repositories of a connected account** and pick one (HTTPS or SSH URL; the owner is suggested as the name). Tick **Use a different URL for push** to push somewhere else than you fetch from.
- Right-click a remote (or press the context-menu key on it): **Fetch …**, **Fetch … and prune** (removes remote branches deleted on the server), **Edit remote…** (rename — its remote branches and the upstream of local branches follow — and change URLs), **Copy URL**, **Open on the web**, **Remove remote…**. Removing a remote deletes its remote branches from this repository and unsets the upstream of branches that tracked it; nothing changes on the server. Double-click a remote to fetch it.
- A remote that was never fetched shows **not fetched**.
- **Fork on GitHub…** / **Fork on GitLab…** (remotes on those services, with the account connected in Settings › Accounts) creates your fork, waits until the service has finished copying it, then **Add as remote** adds it under your account name (editable), with an SSH or HTTPS URL like the original remote.
- URLs that run commands (`ext::`, `fd::`) are refused.

## Merging and resolving conflicts

**Merge**

1. Click **Merge** in the toolbar. The **Merge branch** dialog opens.
2. Pick **From branch** (local or remote); **Into** shows the current branch. The dialog previews the result, e.g. "3 commits to bring in · fast-forward (no merge commit)", "… · creates a merge commit", or that the branch is already merged, and whether conflicts are expected. The preview is computed from the most recent commits and is left out for very long histories.
3. Optionally set **Commit message (optional)** (disabled for a fast-forward, which creates no commit) and click **Merge**. Gitsu fast-forwards when possible, otherwise creates a merge commit.

**Squash merge**: tick **Squash** in the Merge dialog (or use **Squash merge branch into current…** in the palette) and click **Squash and stage**. All the changes of the branch are staged as one change, without a merge commit; the commit message is prepared (`Squash commit of '<branch>'` and the list of its commits) in the commit panel when it is empty. Review it and click **Commit**. Conflicts open the resolver; once resolved, commit as usual. The branch itself is not marked as merged (its commits are not part of the history), so delete it with **Force delete** if you no longer need it.

You can also right-click a branch and choose **Merge X into Y**, or drag a branch onto the current branch and choose **Merge X into Y** in the drop menu.

Gitsu refuses to start a merge that would touch files with uncommitted changes, and refuses any new operation while another one (merge, rebase, cherry-pick, revert, bisect) is unfinished.

**Resolve conflicts**

When a merge, pull, cherry-pick, revert, rebase, patch or stash apply stops on conflicts, the resolver opens (also reachable via the conflicts button in the toolbar, the banner, **Resolve…** in the staging panel or **Resolve conflicts…** in the palette).

1. Select a conflicted file on the left. A text file opens in the built-in **Merge** tool (below); binary, Git LFS and deleted-on-one-side files show three panes, **Ours** (current branch, named in the pane header), **Base** (common ancestor) and **Theirs** (incoming), with whole-file choices.
2. Choose a resolution:
   - **Ours** — keep the current branch version;
   - **Theirs** — take the incoming version;
   - **Both** — ours followed by theirs in every conflict block;
   - **Edit** — edit the merged file by hand in the text area.

   Git LFS files offer **Ours** and **Theirs** only.
3. Or click **Merge tool** to resolve the file in the merge tool chosen in Settings › Tools. Gitsu stays usable while it is open; when you close it, a file the tool staged is reported resolved, and a file without conflict markers left is offered **Mark resolved**.
4. Click **Mark resolved**. If you edited the file and conflict markers remain, Gitsu asks for confirmation. If you fixed the file in your own editor, **Mark resolved (keep file)** stages it exactly as it is on disk.
5. When every file is resolved, finish the operation:
   - merge / cherry-pick / revert: the resolver closes and the commit panel takes over, focused and prefilled with Git's prepared message; edit it if you like and commit (the banner's **Commit merge** / **Commit cherry-pick** / **Commit revert** button brings you back to it);
   - rebase: **Continue rebase** applies the remaining commits (it may stop again on the next conflict).

**Built-in merge tool** (the **Merge** choice of a text file):

- **A** (ours) and **B** (theirs) are shown side by side, **Base** adds the common ancestor. The merge is recomputed from the three versions Git recorded (diff3): changes made on one side only, or identically on both, are merged automatically (tinted green, "merged automatically"); changes of both sides that overlap or touch are the conflicts.
- **Conflict X of Y** — move with the arrows, **F7** / **Shift+F7** or **Alt+↓** / **Alt+↑**; the dots show each conflict's state (red: unresolved, green: resolved).
- For the current conflict: **Take A**, **Take B**, **A then B**, **B then A** or **None**. Or click lines in A or B to include just those lines (a ✓ marks them; A's lines come first). **All A** / **All B** resolve every conflict at once.
- **Output** is the merged file, editable, with syntax highlighting. Unresolved conflicts keep their `<<<<<<<` / `=======` / `>>>>>>>` markers and the counter shows how many are left; a take replaces only that conflict's text, your edits elsewhere are kept.
- **Ignore whitespace** recomputes the merge treating lines that differ only in whitespace or line endings as equal (A's spacing is kept for unchanged lines). **Reset** starts the file over. **External tool** opens the merge tool chosen in Settings › Tools.
- **Save and mark resolved** (**Mod+S**) writes the output (with the working file's line endings) and stages it; if markers remain, Gitsu asks first. Switching to another file keeps your work on this one until the resolver is closed.
- The tool starts from Git's three versions: edits you made to the file on disk before opening it are not loaded (use **Edit** or **Mark resolved (keep file)** for those). Very large files can be slow, and changes inside a line are not highlighted word by word.

**Conflict prediction**: Gitsu checks, without touching your files, whether the current branch would conflict with its upstream and with a target branch (the remote's default branch, else main / master / develop; choose others in Settings › Git › **Target branches**, or per repository in its [repository settings](#repository-settings)). When it would, the status bar shows a warning such as "2 conflicts with main"; click it for the files and the lines of your version involved, then **Merge…**, **Rebase…**, or **Ignore** (until either branch gets a new commit). The Merge dialog and the sidebar's Merge / Rebase confirmations also say whether conflicts are expected. A rebase is estimated from the branch tips, so a commit-by-commit rebase can differ. Turn it off in Settings › Git › **Predict conflicts with the upstream and target branches**.

**Several files at once**: in the staging panel's **CONFLICTS** section, tick the files (or **Select all**), then **Ours**, **Theirs** or **Mark resolved**. Ours / Theirs replace each file with that side and stage it. A file resolved by mistake can be put back: right-click it in **STAGED** and choose **Mark as conflicted again** (available until the merge, rebase, cherry-pick or revert is committed or aborted); its current content is kept and the resolver shows its three versions again.

**Abort merge** / **Abort rebase** / … in the resolver, or **Abort** in the banner, restores the branch to its state before the operation. Unrelated local changes are kept. During a rebase, cherry-pick or revert, **Skip commit** drops the commit being applied and continues with the next one.

The banner under the toolbar reminds you of the unfinished operation ("Merge in progress · 2 conflicted files") with **Resolve conflicts** / **Commit** / **Continue**, **Skip commit** (rebase, cherry-pick, revert, patch series) and **Abort**.

## Rebasing

**Rebase the current branch onto another**

Right-click a branch (local or remote) and choose **Rebase <current> onto <branch>**, or drag the current branch onto the target branch and choose **Rebase <current> onto <branch>** in the drop menu. Confirm with **Rebase**. On conflicts, resolve them as above and use **Continue rebase**, or **Abort**. **Skip commit** in the banner drops the commit being applied (its changes are discarded) and continues with the next one.

**Interactive rebase**

1. Click **Interactive rebase** in the toolbar and choose **Rebase onto** (a local or remote branch). The commits between that branch and HEAD are listed, oldest first. Merge commits are not listed: they are flattened, or recreated with **Keep merges**.
2. Click **Next**, then edit the plan:
   - choose an action per commit: **Pick**, **Reword** (edit the message inline), **Edit** (stop after this commit to amend or split it), **Squash** (meld into the previous commit, combining messages), **Fixup** (meld, keep the previous message), **Drop**;
   - reorder by dragging rows or with the move up / move down buttons;
   - keyboard: **↑ / ↓** move the focus, **Alt+↑ / Alt+↓** move the commit, **P R E S F D** set the action.

   The first commit cannot be squashed or fixed up.
3. **Preview →** shows the resulting commits, dropped commits and squashed commits, and two options: **Autostash local changes** (on by default: uncommitted changes are stashed before the rebase and restored when it ends, like `rebase.autoStash`; turn it off to require a clean working tree) and **Keep merges** (`--rebase-merges`: merge commits are recreated; commits then keep Git's order and reordering is ignored).
4. **Apply rebase** runs the rebase with Git (`git rebase -i`). **Back** returns to the previous step.

The rebase can stop:

- on an **Edit** commit — the banner says "stopped to edit". Amend the commit from the commit panel (amend), or split it (reset the commit softly or mixed, then commit the parts), then press **Continue** in the banner;
- on a conflict — the resolver opens; resolve the files and press **Continue rebase**, or **Skip commit**, or **Abort** (the branch and your stashed changes come back as they were).

Rewritten commits keep their authors; the committer is you. Hooks run as with Git (`pre-rebase`, `post-rewrite`, `post-checkout`), and rewritten commits are signed when signing is on in Settings or `commit.gpgsign` is set. A reworded or squashed message is applied with `git commit --amend --no-verify`, so `commit-msg` does not run on it.

<a id="rewrite-history-from-the-graph"></a>**Rewrite history from the graph**

Right-click a commit of the checked-out branch: **Reword…** (edit the whole message), **Edit commit (stop here)** (starts a rebase that stops after this commit so you can amend or split it, then **Continue** in the banner), **Move up** / **Move down** (also **Alt+↑ / Alt+↓** on the selected row of the graph), **Fixup into parent** (melds the commit into its parent, keeping the parent's message) and **Drop…**. With several commits selected, the selection menu offers **Squash N commits…** (the combined message is prefilled with every message, oldest first; the commits are melded into the oldest one) and **Drop N commits…**. Each action runs an interactive rebase (with autostash) without opening the rebase dialog. When the commits are already on a remote-tracking branch, Gitsu asks first: you will have to force push. Items are disabled, with the reason in their tooltip, for commits of other branches, merge commits, and commits below a merge on the branch (use **Interactive rebase** with **Keep merges** there). **Undo** restores the branch as it was.

## Cherry-pick, revert, reset and undo

**Cherry-pick** — **Pick** on a graph row, **Cherry-pick commit** in the context menu, drag a commit onto the current branch, or **Cherry-pick** in the toolbar (enter a **Commit SHA**, a short SHA or a ref). The original author is kept. Conflicts open the resolver.

**Interactive cherry-pick** — select several commits in the graph and choose **Interactive cherry-pick…** in the selection bar's **More actions** menu (or in the selection menu), or run **Interactive cherry-pick…** from the command palette. In the panel, **Add commits from a branch…** adds that branch's commits that are not on yours. Uncheck a commit (or press **Space**) to leave it out, reorder with the arrow buttons or **Alt+↑ / Alt+↓**, then **Cherry-pick N commits** applies them top to bottom. On a conflict the sequence pauses: resolve the files and **Commit cherry-pick** (the remaining commits are then applied), or **Skip commit**, or **Abort** (the branch comes back as it was). A commit that becomes empty also pauses the sequence; **Skip commit** goes on.

**Revert** — **Revert commit…** creates a new commit undoing the selected one ("Revert "…"" with the reverted SHA in the body).

**Reset** — **Reset current branch here (soft / mixed / hard)…**:

| Mode | Branch | Index | Working tree |
|------|--------|-------|--------------|
| soft | moved | kept | kept |
| mixed | moved | reset | kept |
| hard | moved | reset | **reset — uncommitted changes are lost** |

**Undo** — the Undo button (next to the branch pill) or **Mod+Z** outside text fields reverts the last HEAD movement recorded in the reflog. Hover the button to see what it would undo; it is disabled, with the reason in its tooltip, when nothing can be undone. A confirmation shows the operation, the plan and the target commit before anything changes:

- a checkout → switch back to the previous branch (or the previous commit, detached);
- a commit (including amend and merge commits) → soft reset, so its changes stay staged;
- a finished rebase (interactive rebase, rewrite from the graph, drop, reword, squash) → the branch goes back to its tip before the rebase with those files checked out; local changes are kept (Undo refuses if they would be overwritten);
- anything else (merge, pull, reset…) → mixed reset, so file changes stay in the working tree.

Undo refuses when the commit to drop is already pushed (revert it instead), when HEAD moved outside Gitsu since, or while an operation is in progress.

**Redo** — after an Undo, the Redo button (next to Undo), **Mod+Y** or **Mod+Shift+Z** restores the state before the Undo (switches back to the branch, or moves the branch forward again; your working tree is kept). It is offered only while HEAD and the branch are still what the Undo left (a new commit or checkout in between disables it, with the reason in the tooltip), and only for the last Undo of the session.

## Patches

**Export** — right-click a commit and choose **Export as patch…** to save it as a `.patch` file (`git format-patch`). With several commits selected, the selection menu offers **Export as patch series…** (numbered files, one per commit, in a folder you choose) and **Export as one patch file…** (an mbox with every commit, oldest first). Right-click the WIP row of the graph to export the **staged**, **unstaged** or **all working changes** (untracked and binary files included), or a stash from its menu in the sidebar (**Export as patch…**). The command palette has the working-change exports too. Merge commits cannot be exported.

**Apply** — **Apply patch…** in the command palette asks for the file, then shows the files it touches and, for a file made by `git format-patch`, its commits. **Apply as commits** (`git am --3way`, the default when the file has commits) creates one commit per patch with its author and message; on a conflict it pauses: resolve, then **Continue** in the banner, or **Skip commit** / **Abort**. **Apply to the working tree** (`git apply --3way`) changes and stages the files without committing; conflicted files open the resolver.

## Stash

- **Create**: **Stash** in the toolbar, **+** next to **Stashes** or **Stash changes…** in the palette. Optional **Message (optional)** (**✨ Generate** writes one with AI), **Keep staged changes in index**, **Include untracked files**. Click **Stash**.
- **Only some files**: in the **Stash changes** dialog tick **Only the selected files** and check them, or right-click a file in the staging panel and choose **Stash this file…** (or a folder in the tree view: **Stash folder…**).
- **Apply / Pop / Drop**: click a stash in the sidebar to open its dialog (**Apply** keeps the stash, **Pop** removes it after applying, **Drop** deletes it). Double-click applies; right-click offers **Apply**, **Pop**, **Files…**, **Rename…**, **Show stash commit**, **Explain with AI**, **Export as patch…** and **Drop…**. **Pop latest stash** is in the palette.
- Stashes are also drawn in the graph; right-click their pill for the same actions.
- **Rename**: **Rename…** in the stash's sidebar menu or its dialog. The stash keeps its place in the list.
- **Take one file**: the stash dialog (click the stash, or **Files…** in its menu) lists the stash's files; **Take** writes that file from the stash to your working tree and keeps the stash.
- **Applying onto uncommitted changes**: Gitsu asks first. When your changes and the stash touch different files you can **Apply anyway**; in every case **Stash mine first** saves your changes as a new stash, then applies the one you picked.
- If applying conflicts with your changes, the stash is kept and Gitsu tells you to commit or stash your changes first. If the apply leaves conflicts, resolve them, then commit; a popped stash is kept in that case.

## Tags

- **Create**: **New tag** in the toolbar or **+** next to **Tags** opens the **New tag** dialog. Enter **Tag name** and **Commit (SHA, branch or HEAD)**. Tick **Annotated tag (with message)** to add a message. **Release notes** writes that message with AI from the commits since the previous tag (or since the first commit when there is none) and ticks **Annotated tag**; review the text before creating the tag (see [AI features](#ai-features)). **Sign the tag** signs an annotated tag like `git tag -s` (OpenPGP, X.509 or SSH, per your signing configuration); it starts ticked when **Sign annotated tags made in Gitsu** is on or `tag.gpgSign` is `true`, and unticking it skips signing for this tag. A lightweight tag has no tag object to carry a signature, so the option is disabled until **Annotated tag** is ticked. Tick **Push tags to <remote>** to push right away (this pushes all local tags). **Create tag here…** on a commit creates a lightweight tag directly.
- **Push**: **Push <tag> to <remote>** in a tag's context menu pushes that tag (one entry per remote, and **Push <tag> to all remotes** when there are several); the **↑** button next to **Tags** or **Push all tags to <remote>** pushes every local tag.
- **Delete**: **Delete…** deletes the local tag only; it stays on remotes it was pushed to. **Delete on <remote>…** / **Delete on all remotes…** deletes the tag on the remotes and keeps the local one. When one remote fails, the others are still done and the message lists the failure.
- **Message…** shows an annotated tag's message, tagger and date. **Edit message…** replaces the tag with a new one on the same commit, with your message (tick **Sign the tag** to sign it); the old tag object is kept under `refs/gitsu-backup/tags/<tag>/<date>`; remotes keep the old tag until you push the new one with force, or delete it there and push again. Editing asks to confirm; **Add message…** on a lightweight tag does not, as the form already says it becomes an annotated tag.
- The **◉** button on the **Tags** header hides the tags of this repository in the sidebar (**◌** or the "tags hidden — show" line shows them again); typing in the filter still finds them. The graph is not affected (use the eye button or **Hide all tags** for that).
- **Checkout <tag> (detached)**, **Create branch from tag…**, **Show commit**, **Copy tag name** and the hosting links are in the context menu.

**Push all tags** and the **↑** button use `origin`, or the first remote when there is no `origin`; the other tag actions list each remote.

## Bisect

Find the commit that introduced a bug by binary search.

1. Commit or stash your changes (bisect needs a clean working tree).
2. Click **Bisect** in the toolbar (dialog **Git bisect**). Enter a **Known-good commit** and a **Known-bad commit** (SHA, branch or tag; the bad one defaults to HEAD). The good commit must be an ancestor of the bad one. Click **Start bisect**.
3. Gitsu checks out a commit in the middle. Test it, then click **Good**, **Bad**, or **Skip** (cannot be tested) in the **Bisecting** banner. The banner shows progress and the commit being tested.
4. When the culprit is found, the banner shows **First bad commit** with **Show commit**; **Dismiss** hides it. If skipped commits leave several candidates, the bisect ends with a warning instead of a single culprit.
5. **Abort** ends the bisect and returns to the branch you were on.

A bisect survives an app restart.

**Automated bisect** (like `git bisect run`): fill **Test command** in the **Git bisect** dialog, or click **Run…** in the **Bisecting** banner of a bisect in progress (palette: **Bisect: Run a test command automatically…**). Gitsu runs the command in the working tree on each commit it checks out (through `cmd` on Windows, `sh` on macOS / Linux and inside WSL) and marks the commit from the exit code: **0** good, **125** skip, **1–127** bad; **128 and above** (or a crash) stops the run and leaves the bisect in progress. The banner shows the command and how many commits were tested (hover it for the log); **Cancel run** stops the command and the run. **Run…** also takes an optional time limit per commit, in seconds: a command still running after it is stopped, and the run stops with it (like an exit code of 128). The command must not leave tracked files modified, or checking out the next commit fails.

## Worktrees

A worktree is a second working folder of the same repository with its own checked-out branch (requires the Git command line).

- **Add**: **+** next to **Worktrees** (or **Add worktree…** in the palette) opens the **Worktrees** dialog. Click **New worktree**, choose **New branch** (a name and a **Starting from** commit, tag or branch, HEAD by default), **Existing branch** (one not checked out elsewhere) or **Detached commit**. The **Folder** defaults to a sibling of the repository named after the branch (**Browse…** to change it). **Open it in a new tab** is on by default.
- **From a branch or commit**: **Create worktree from branch…** in the branch menus of the sidebar and the graph, **Create worktree here…** in the commit menu of the graph, or **Create worktree from selected commit…** in the command palette.
- **Open**: double-click a worktree in the sidebar, **Open in new tab**, or **Open** in the dialog. Locked worktrees open like any other. Worktree tabs are [grouped](#tabs) with the main repository.
- **Lock / Unlock**: **Lock…** (optional reason, shown on hover of the **locked** badge) keeps a worktree on a removable drive or a share from being pruned; a locked worktree cannot be removed until **Unlock**.
- **Remove**: **Remove…** in the sidebar menu or the dialog asks whether to also delete the worktree's branch and, when it exists on the remote, the remote branch. If the worktree has uncommitted or untracked files, Gitsu asks again before a **Force remove**. Removing the worktree of the active tab switches to the main worktree first and closes the removed worktree's tab.
- **Repair** (dialog footer, or **Repair worktrees** in the palette) reconnects worktrees and the repository after a folder was moved by hand (`git worktree repair`). **Prune** removes administrative data for worktrees whose folder no longer exists.

The graph shows the uncommitted changes of the other worktrees as extra WIP rows (see [The commit graph](#the-commit-graph)), and [Agent sessions](#agent-sessions) create one worktree per agent.

## Submodules

- The **Submodules** section lists each submodule with its path, commit and badges (**uninit**, **modified**). Double-click opens it in a tab.
- **+** in the section header (or **Add submodule…** in the palette) clones a repository into a path of this one, optionally following a branch, and stages it with `.gitmodules`; commit to record it.
- Right-click a submodule for **Update** (or **Initialize & update**), **Open in new tab** (initialized only), **Edit URL or branch…** (saved in `.gitmodules`, staged, and copied to the local configuration), **Sync URLs from .gitmodules** (recursive), **Copy URL**, **Submodule settings…** and **Remove…** (deinitializes it, removes it from the index and `.gitmodules` and deletes its repository under `.git/modules` after a confirmation; commit to finish). When the submodule holds work that exists nowhere else — uncommitted changes, commits no remote has, stashes — the confirmation lists it and the button becomes **Remove anyway**.
- **↻** in the section header (or **Update all submodules** in the palette) updates all submodules recursively, initializing them when needed.
- **Submodule settings**: **Update submodules after checkout and pull** and **Fetch submodules when fetching** are global switches (Settings › Git, off by default); each repository can use the global setting or turn them on or off for itself (the same values as in its [repository settings](#repository-settings)). Only initialized submodules are updated or fetched; a failure is shown as a warning without failing the checkout, pull or fetch.

Submodule commands use the Git command line and cannot ask for credentials (your credential helper and stored account tokens still work).

## Git LFS

Gitsu works with Git LFS when the `git-lfs` program is installed. Files that Git LFS (or any other filter) tracks are staged through Git, so the index holds pointers, and checkout, merge, pull, rebase, cherry-pick, reset, stash, discard, undo and conflict resolution replace the pointer files with their content afterwards. After a pull or a clone, the LFS objects are downloaded (per repository: **Download Git LFS objects after a pull**).

- **LFS section** of the sidebar (shown when git-lfs is installed or the repository uses LFS): **Initialize LFS on this repository** when needed, the tracked patterns (with **Untrack** and **Copy pattern** in their menu; **+** tracks a new pattern), the buttons **Pull**, **Push**, **Fetch**, **Prune**, **Checkout** (and **Cancel** while a transfer runs), and "N LFS files not downloaded" with **Pull LFS**.
- **Track a file**: right-click a file in the staging panel › **Track with LFS: This file**, **All \*.ext files** or **Folder …/**. The rule is written to `.gitattributes`; stage it with your files.
- Diffs of LFS files show the object id and size before and after; rows carry an **LFS** badge. Hunk and line staging and partial discards are not available for them; in a conflict, choose **Ours** or **Theirs**.
- Pushing uploads the LFS objects through the `pre-push` hook that git-lfs installs.
- The same actions are in the command palette as **Git LFS: …** (including **Track pattern…** and **Untrack pattern…**).

Limitations: transfers show a busy state, not a percentage; file locking (`git lfs lock`) is not supported; a file staged with its raw content before being tracked must be re-added with `git add --renormalize`.

## GitFlow

The **GitFlow** section of the sidebar works without the git-flow tool.

- **Initialize GitFlow…** asks for the production and development branches (`main` / `develop` by default), the feature, release, hotfix and support prefixes and an optional version tag prefix (`v`). They are stored in the repository's Git config under the same `gitflow.*` keys as git-flow, so both tools share them. The development branch is created from the production branch when missing. **Settings…** edits them later.
- **Start**: **+ Feature**, **+ Release**, **+ Hotfix** (or **+** in the header, or **GitFlow: Start …** in the palette) create `<prefix><name>` from the development branch (features, releases) or the production branch (hotfixes, support), or from the branch you enter, and check it out. Only one release and one hotfix can be in progress.
- The section lists the branches by type; the checked-out one is highlighted. Double-click checks one out.
- **Finish** (right-click a branch, or **GitFlow: Finish current branch…**) shows the steps before running them: a feature is merged into the development branch (optionally rebased on it first); a release or hotfix is merged into the production branch, tagged (`<tag prefix><version>`, with your message), then merged into the development branch — or, for a hotfix while a release branch is open, into that release branch. The finish is refused when the version tag already exists. Merges never fast-forward. **Delete the branch once merged** is on by default. The working tree must be clean.
- **Conflicts**: when a merge or rebase stops on conflicts, the conflict resolver opens and the section shows **Finish of … paused** with **Continue** and **Abort**. Once the conflicts are resolved and the merge committed (or the rebase continued), closing the resolver continues the finish on its own. If you aborted that merge or rebase instead, the finish stays paused: **Abort** it, then finish again. **Abort** forgets the remaining steps; steps already done (a merge, the tag) are kept.

## Sparse checkout

**Sparse checkout…** in the command palette keeps only part of a large repository in the working tree (Git 2.26 or later).

- **Folders (cone)**: list folders, one per line. Files at the top level and directly inside the parents of each listed folder are always kept. Fast; wildcards are refused.
- **Patterns**: `.gitignore`-style patterns, one per line (slower on large repositories).
- **Enable** / **Save patterns** applies the list (an empty list keeps only the top-level files); **Reapply** applies it again after a merge or checkout brought back other files; **Disable** checks every file out again.

Files outside the patterns are removed from the working tree, not from the repository.

## Activity log

**Activity** in the status bar (or **Toggle activity log** in the command palette) opens a panel listing what Gitsu ran, newest first: every operation on a repository (stage, commit, checkout, rebase…, with its duration and error), every Git command (the command line with credentials hidden, its exit code and the end of its output) and every hook run. Filter by **This repository** / **All repositories**, by kind (**Operations**, **Git commands**, **Hooks**), **Failed only**, or by text. Click an entry to see its output and **Copy** it; **Clear** empties the log. The log is kept in memory (the last 500 entries) until Gitsu closes; the read-only Git commands run on every refresh (`git status`, `git worktree list`…) are not listed.

## Terminal

- Toggle with **Terminal** in the toolbar, **Terminal** in the status bar, or **Mod+`**. Resize it by dragging the divider above it.
- **Sessions** — each repository tab has its own terminal sessions, shown as tabs in the terminal header. The first session (the tab's default) starts in the repository's folder when the panel shows a repository without one. **+** starts another session; double-click (or **F2** on) a session tab to rename it; **×** or a middle click closes it (its shell is killed). Switching repository tabs shows that repository's sessions; sessions keep running while another tab is active or the panel is hidden, and end when their repository tab is closed or Gitsu quits. At most 16 shells run at once.
- **Header buttons** — **Clear** (the screen and scrollback), **Kill process** (the session's tab stays with its output, marked as ended), **Open in external terminal** (Windows Terminal when installed, else a console window with your shell; Terminal on macOS; the first terminal application found on Linux), **Minimize** (only the header stays; click a session to restore), **Maximize** (the terminal replaces the main area; double-clicking the empty part of the header toggles it), **Hide**.
- **Right-click** in a session: **Copy**, **Paste**, **Select all**, **Clear**, **Kill process**.
- **Drag and drop** files from the file manager, or file rows from the staging lists, onto the terminal: their paths are typed at the prompt, quoted for the session's shell (PowerShell, cmd or POSIX quoting), never run.
- Default shell: PowerShell 7 (`pwsh`), then Windows PowerShell, then `%COMSPEC%` on Windows; `$SHELL`, then `bash`, then `/bin/sh` elsewhere. Choose another one in Settings › General › **Terminal shell** (applies to newly opened terminals).
- **Keyboard** — **Esc** goes to the shell while the terminal has focus. On Windows and Linux, Ctrl+letter, Ctrl+/, Ctrl+-, Ctrl+, … go to the shell; only Ctrl+`, Ctrl+Tab, Ctrl+digit, F-keys and Ctrl+Shift+letter reach Gitsu. On macOS every ⌘ combination reaches Gitsu.
- **Git autocomplete** — typing a command that starts with `git ` opens a list of completions at the cursor: subcommands, options of the subcommand, branches and tags, remotes, changed files (for `add`, `restore`, `rm` and after `--`). **Tab** accepts (paths with spaces are quoted for your shell), **↑** / **↓** choose, **Esc** hides the list for that line. It follows what you type: after the arrow keys, history, the shell's own Tab completion or Ctrl+R it stays hidden until the next Enter or Ctrl+C, and it is off in full-screen programs (vim, less…). Turn it off in Settings › Terminal.
- Settings › **Terminal**: font, font size, line height, cursor (block, underline, bar), scrollback lines, dimming of the terminal when it does not have keyboard focus. Changes apply to open sessions.

## Agent sessions

Run coding agents (Claude Code, Codex, Gemini CLI, OpenCode, GitHub Copilot CLI, Cursor Agent, or any command) side by side, each in its own worktree and terminal session.

- Open the **Agents** panel from the toolbar (or **Toggle agents panel** in the command palette). Each worktree of the repository is a card: branch, number of changed files, ahead / behind its upstream, last commit, the pull request of its branch (state and CI; click to open it, when the repository's hosting account is connected) and the agent status. **Open terminal** / **Show agent terminal** brings up that worktree's session (one is started in the worktree's folder when there is none); **Open as tab** opens the worktree as a repository tab.
- **New agent session**: choose the agent (those found on Gitsu's PATH are marked; a custom command takes its own arguments), the branch to start from and the new branch's name, optionally the worktree folder (default: next to the repository, `<repo>-<branch>`), and the repository's setup commands (one per line, e.g. `pnpm install`; remembered for the repository and its worktrees). Gitsu creates the worktree on the new branch, opens a terminal session in it and types the setup commands followed by the agent into your shell, so they run as if you had typed them, the agent only if the setup succeeded. The agent's arguments are quoted for your shell (PowerShell, cmd or POSIX quoting) and never run as commands; with cmd.exe, arguments containing `%`, `!` or `"` are refused.
- **Status**: a card shows *Agent running* while its session lives, *Stopped* after it exits normally, or the exit code when it fails. For Claude Code, install the hooks in Settings › **Agents** › **Install Claude Code hooks** to see live status: *Working*, *Using <tool>*, *Waiting for input*, *Needs permission*, *Idle — waiting for a prompt*. Installing adds Gitsu's hooks to your Claude Code user settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`) next to your own hooks, after copying the file to `settings.json.gitsu-backup`; an invalid file is left alone; **Uninstall** removes only Gitsu's hooks. The hooks run in the background (Claude Code does not wait for them) and do nothing unless the session runs in a Gitsu terminal: only then they start a small script Gitsu writes in its settings folder (`agent-status/`), which keeps only the event name, session id, folder, tool name and notification text (never your prompts or the tools' input and output) in local files that Gitsu reads and deletes. No network, no output, and they never fail, even after Gitsu is uninstalled.
- Permission requests are shown on the card; answer them in the agent's terminal (allowing or denying from Gitsu is not available). Other agents only report running / stopped. After installing an agent, click **Rescan** next to the agent list (in the new session form or Settings › **Agents**); on Windows the current user and system `Path` are read again too, so an installer's change is seen without restarting Gitsu.

## Pull requests, issues and Launchpad

Works for repositories with a remote on `github.com`, `gitlab.com`, `bitbucket.org` or a connected self-hosted GitHub Enterprise Server or GitLab server (the `origin` remote is preferred).

**Connect an account**: Settings › **Accounts**, paste a personal access token in the provider row and click **Connect**. **Get token ↗** opens the provider's token page. The token is verified, then stored in the OS credential store; **Logout** removes it. The same token is used for HTTPS fetch and push to that exact host.

**Self-hosted servers** (GitHub Enterprise Server, GitLab self-managed): Settings › **Accounts** › **Self-hosted servers**, choose the type, enter the server address (`https://git.example.com` — HTTPS only, no path; a port is allowed), paste a personal access token and click **Add server**. Gitsu calls `https://<server>/api/v3` (GitHub Enterprise) or `https://<server>/api/v4` (GitLab), verifies the token, stores it in the OS credential store and remembers the server. Remotes on that host then get pull requests, CI status and token authentication for HTTPS fetch / push — only for that exact host and port. Bitbucket Server / Data Center is supported for web links only.

Token notes: GitHub needs access to the repository (classic tokens: the `repo` scope for private repositories). GitLab uses the `PRIVATE-TOKEN` header (scope `api`). Bitbucket requests are sent with `Authorization: Bearer <token>`, which works with Bitbucket access tokens; app passwords are not supported.

**Pull requests panel** — **Pull requests** in the toolbar lists the open pull/merge requests; click one to open it in Gitsu (**↗** opens it in the browser). **↻** refreshes. Filters: the search box (title, branch, author, labels, `#number`), the state (**Open**, **Merged**, **Closed**, **All**) and **Mine** / **Review requested** / **Assigned** (compared with the connected account). The sidebar **Pull requests** section shows the first open pull requests with **View all →**, or **Connect account…** when no token is stored.

**Pills on branches**: a local branch with a pull request shows `#12` next to its name in the sidebar (and next to its pill in the graph): green while open, dashed for a draft, purple once merged, with a dot for the checks of open pull requests (green passed, red failed, yellow running). Click it to open the pull request. Pills are refreshed after each fetch. **Open the current branch's pull request** is in the palette.

**Pull request view** (also from a pull request in the sidebar, double-click or Enter):

- **Overview**: the description, who wants to merge which branch into which, the check status, the conversation (comments, review summaries and line comments grouped in threads — **Reply** under a thread, **Comment** at the bottom; **Mod+Enter** sends) and, on the right, **Review** (**Approve**, **Request changes**, **Comment**; a comment is required except to approve), **Merge** (the methods the repository allows, **Delete <branch> after merging** — not offered for a fork), **Close** / **Reopen**, **Ready for review** for drafts, reviewers with their latest review, checks with links, assignees, labels, milestone.
- **Files changed**: the changes in the diff viewer.
- Footer: **Open in browser**, **View in graph** (selects the head commit — fetch or check out the pull request first), **Compare** (base and head locally), **Open in worktree** (a new worktree next to the repository, opened in a tab) and **Check out**. A pull request from a fork adds the fork as a remote named after its owner and checks out `<owner>-<branch>`; otherwise the branch is fetched from the repository's remote. The head is fetched from the pull request itself (also when the fork was deleted: the branch is then `pr-<number>-<branch>`). An existing local branch is reused only when it tracks the same remote branch; it is fast-forwarded to the pull request, kept when you have commits on top, and refused when it diverged.
- GitLab has no "request changes" in its API: Gitsu withdraws your approval and posts the comment. Bitbucket: view, comments, approve / request changes, merge, decline and mark a draft ready (no reopen). The first 100 comments and files are shown.

**Create a pull request** — **New** in the panel (or **Start a pull request from … to …** when dropping a branch on another) opens the form: **Title**, **From (head)** (defaults to the current branch), **Into (base)** (defaults to the branch `origin/HEAD` points to, else Settings › Git › **Default base branch**, else `main` or `master`), **Description**. **Generate description** writes a description with AI from the commits between base and head (and fills an empty title when the AI proposes one); see [AI features](#ai-features). **Template…** lists the description templates of the working tree (`pull_request_template.md` at the root, in `.github/` or `docs/`, the files of `PULL_REQUEST_TEMPLATE/`, GitLab's `.gitlab/merge_request_templates/`); a single template fills the empty description. **Create as draft**, **Reviewers**, **Assignees**, **Labels** and **Milestone** (GitHub and GitLab; Bitbucket: draft only) are optional. Click **Create pull request**. Push the head branch first.

**Issues** — palette **Issues…** (or **Issues** in the pull request panel) opens the issues of the repository's hosted remote; **New issue…** opens the form directly.

- Left: search, **Show** (All, Assigned to me, Created by me, Mentioning me — GitHub only), state (Open, Closed, All), labels (comma separated; not on Bitbucket), **New issue**.
- Right: the selected issue — state, author, assignees, labels, milestone, description, comments, **Comment** (**Mod+Enter**), **Close issue** / **Reopen**, **Open in browser**.
- **Create branch…** proposes `<number>-<slug of the title>` (for example `42-fix-crash-on-start`) from the default base branch; pick another base if needed, and tick **Open it in a new worktree** to create the branch in a worktree next to the repository (opened in a tab) instead of checking it out.
- **New issue**: title, description (Markdown), labels and assignees (Bitbucket: title and description). Bitbucket issues need the repository's issue tracker enabled. Lists show 50 issues at a time (**Load more** under the list fetches the next page) and 100 comments.

**Launchpad** — palette **Launchpad…** (or **Launchpad** in the pull request panel) gathers, for every connected account, the open pull requests that need your review, are assigned to you or that you opened, and the open issues assigned to you or opened by you, across all their repositories.

- **Pull requests** / **Issues**, **Show** (All, Needs my review, Assigned to me, Opened by me), a text filter (repository, title, author, label, branch) and **My repositories** (only repositories open in a tab or in a workspace).
- Each row shows the CI dot, the review decision (GitHub), why it is listed, labels and age. Click a row to open it in Gitsu when you have the repository (it opens a workspace repository if needed), otherwise in the browser; **↗** always opens the browser.
- **Pin** keeps an item at the top; **Snooze 1d** / **1w** hides it until then (**Snoozed** shows them again, **Unsnooze** brings one back). Pins and snoozes are stored on this computer only. **↻** refreshes.
- Each search returns up to 30 items. GitLab: CI comes from the head pipeline of the first 10 merge requests. Bitbucket: only the pull requests you opened.

## AI features

All AI features are optional and off until you configure a provider.

**Configure** — Settings › **AI** (or the provider chip in the composer, or **AI provider settings…** in the palette):

1. **Provider**: OpenRouter, Anthropic, OpenAI or Ollama.
2. **API key** — stored in the OS credential store (not needed for Ollama). Once saved, the field shows that a key exists; paste a new key to replace it.
3. **Base URL** — optional; leave empty for the provider's default. Must be `https://`, except `http://localhost` / `127.0.0.1` for local servers.
4. **Model** — a searchable list read live from the provider (OpenRouter's list is public; Anthropic and OpenAI need the key; Ollama lists the models pulled on this machine). Type to filter, use ↑/↓ and Enter to pick, Esc to close. On OpenRouter the list starts with **Auto (`openrouter/auto`)** — the default, which picks a model per request — then **Free models** (badge *free*, sorted by name) and **All models**; badges also show the context length. Any id the list does not show can still be typed and used (**Use custom id …**). The list is cached for an hour: **Refresh list** reads it again (and tries a key typed but not yet saved). If the provider cannot be reached, a short built-in list is shown with the reason. A saved model the provider no longer lists is kept but flagged *Model not found in the … model list*, with **Switch to Auto** on OpenRouter.
5. **Commit message template** — the default template for suggestions.
6. **Test connection**, then **Save** in the Settings footer (**Discard** drops the unsaved changes; **Reset all settings…** does not touch AI, so the AI tab shows these two in its place).
7. **Styles and instructions** (same tab, also **AI: Message styles and instructions…** in the palette) — per feature (commit message, compose commits, explain, pull request description, stash message, conflict resolution): combine presets (*Imperative mood*, *50-character summary*, *Summary only*, *Concise*, *Include issue number* — taken from the branch name such as `feat/123-login` or `PROJ-42-fix` — and *Respond in language*) and add free-text instructions; the message format itself comes from the commit-format template. **Max input tokens** (default 8,000, about 4 characters per token) caps how much of the diffs is sent; longer inputs are shortened.

**Privacy** — Gitsu contacts the AI provider only when you click one of the buttons below. The first time each feature is used, Gitsu shows what it will send — the provider, model and endpoint, the number of files and the size — and asks to continue; it does not ask again for that feature. Files that look like secrets (`.env` files, private keys and certificates such as `*.pem` / `*.key` / `id_rsa`, keystores, `.npmrc`, credential files, or any file containing a private key block) are never sent: they are listed as left out. Identical requests within an hour are answered from an in-memory cache, and requests are rate-limited. With Ollama nothing leaves your computer.

**Suggest a commit message** — stage your changes and click **Suggest with AI** in the composer. Gitsu sends the staged diff (up to the maximum input size) and the subjects of the 5 most recent commits to the configured provider.

**Pull request description** — **Generate description** in the new pull request form sends the subjects of the commits between base and head and the diffs of up to 5 of those commits (up to the maximum input size). A first `# Title` line in the answer fills the title if it is empty.

**Explain** — a Markdown explanation that appears as the model writes it, with **Copy** and **Regenerate**. Available for a commit (**Explain with AI** in the commit details or the graph's commit menu), several commits (select them in the graph, then **Explain N commits with AI** in the selection menu or **AI: Explain selected commits** in the command palette), a stash (stash menu in the sidebar or on its graph pill), the working changes (**Explain** in the AI bar above the composer, or **AI: Explain working changes** / **AI: Explain staged changes**) and a branch (**Explain branch with AI** in the branch menus of the sidebar and the graph, or **AI: Explain current branch**). A branch is compared with the repository's main branch (`origin/HEAD`, the default branch from Settings, `main`, `master`…) or, when it has no commits of its own there, with its upstream.

**Compose commits** — **Compose commits** in the AI bar (or **AI: Compose commits from working changes…** / **AI: Compose commits from staged changes…** in the palette) sends the changes split into units — whole files, or each hunk of a modified text file — and the model proposes atomic commits with messages. Nothing is committed until you review the proposal: edit the messages, move a file or a single hunk to another commit (or a new one), reorder commits, or drop a commit to leave its changes uncommitted. **Create N commits** then commits each group in order through the normal commit path (hooks unless **skip hooks** is ticked, signing as configured). The working tree is never modified; if a commit fails (a hook rejects it, for example) every commit already made is undone and the index is restored, so nothing changes. If the changes are modified after the proposal, Gitsu asks you to compose again.

**Recompose unpushed commits** — **AI: Recompose unpushed commits…** takes the commits of the current branch that are not on any remote branch (stopping at the first pushed commit or merge), proposes a new split of their combined changes (**Recompose later commits with AI…** in the graph's commit menu takes only the commits after that one), and after confirmation replaces them with the reviewed commits. The final content is identical; a backup ref `refs/gitsu/backup/recompose-<time>` keeps the original commits (restore with `git reset --hard <ref>`). Staged changes must be committed or unstaged first; unstaged changes are left alone. A new commit whose files all come from one original commit keeps that commit's author and date; the authors of other original commits mixed into it are credited as co-authors, and the confirmation names them.

**Conflict resolution** — in the conflict resolver, **Suggest resolution with AI** sends the conflict blocks of the selected text file (with a few lines of context, and the base when the file has diff3 markers). For each conflict the model proposes the replacing text with an explanation and a confidence (high, medium, low), shown next to *Ours* and *Theirs*. **Accept** puts a suggestion into the editor text or, when the file is open in the built-in merge tool, into that conflict of the merge tool's output (if the merge tool splits the conflict differently, or you already edited it there, resolve it by hand); nothing is written until you save or mark the file resolved. Git LFS files are not supported.

**Stash message** — **✨ Generate** in the stash dialog describes the working changes in one line.

**Tag release notes** — **Release notes** in the **New tag** dialog sends the full messages of the commits since the previous tag (truncated to about 8,000 bytes) and puts the result in the annotated tag message.

## Signing and keys

Settings › **Signing** (also **Signing settings…** in the palette) gathers everything about signed commits and tags.

- **Sign commits made in Gitsu** / **Sign annotated tags made in Gitsu**: Gitsu-only switches, on top of the Git config (and overridable per repository).
- **Git config** (scope **Repository** or **Global**, like Settings › Git config): **gpg.format** (`openpgp` with gpg, `x509` with gpgsm, `ssh` with ssh-keygen), **user.signingkey** (a GPG key id or fingerprint; for SSH a key file or `key::<public key>`), **gpg.program**, **gpg.ssh.program**, **gpg.ssh.allowedSignersFile**, **commit.gpgsign**, **tag.gpgSign**. When gpg or ssh-keygen is not on `PATH`, Gitsu uses the copies bundled with Git for Windows.
- **Sign a test message** signs a short text with the configuration in effect and shows the result or the error.
- **Available keys** lists your GnuPG and gpgsm secret keys, the public keys in `~/.ssh` and the SSH agent's keys. **Use** sets `gpg.format` and `user.signingkey` in the chosen scope; **Copy public key** copies the armored GPG key or the `.pub` line.
- **Create a key** (also **Generate signing key…** in the palette): **GPG key…** runs `gpg --quick-gen-key "<name> <e-mail>" ed25519 sign <expiry>` (expiry `never`, `2y`, `6m`, `90d` or a date); the passphrase is asked by GnuPG's own dialog, typed in Gitsu (handed to gpg only), or left empty. **SSH key…** creates an ed25519 key (OpenSSH format, the same as `ssh-keygen -t ed25519`) at the path you choose and never overwrites an existing file; the optional passphrase encrypts it and never leaves Gitsu. Gitsu never stores a passphrase or reads an existing private key. After creating a key, Gitsu offers to use it for signing.
- **Add a key to your account**: pick a connected GitHub or GitLab account and a key. SSH keys can be added for **Authentication** and/or **Signing** (GitHub `user/keys` and `user/ssh_signing_keys`, GitLab with a usage type), GPG keys to the GPG keys. Uses the key already has on the account are skipped. When the token lacks the permission, the error names it: GitHub `admin:public_key`, `admin:ssh_signing_key` or `admin:gpg_key` (classic tokens: `write:public_key`, `write:ssh_signing_key`, `write:gpg_key`; fine-grained tokens: the matching account permissions), GitLab `api`.

Signing programs run without a terminal: use `gpg-agent` with a graphical pinentry, or an SSH agent, for keys protected by a passphrase. A signing program that does not answer within 3 minutes is stopped.

**Signature status**: signed commits get a small mark after their subject in the graph (hover it for the details), and the commit header above the diff and the commit details dialog show **Verified**, **Unverified**, **Bad signature**, **Expired**, **Unknown key** or **Not signed**; hover for the signer, key id and fingerprint, click for the details. OpenPGP and X.509 signatures are checked with `gpg --verify` / `gpgsm --verify`: a good signature from a key you have not certified in your keyring is Unverified, a key missing from your keyring is Unknown key. SSH signatures are Verified when the key is listed in `gpg.ssh.allowedSignersFile` (lines of `<e-mail> <public key>`); without that file they are Unverified with the reason. Like Git, the key must be valid at the commit date (`valid-after` / `valid-before`) and keys listed in `gpg.ssh.revocationFile` are never verified. Results are cached per repository and commit; changing a signing setting or **Refresh** in Available keys clears the cache.

Signatures are checked automatically whenever a commit is shown, so Gitsu runs the gpg / gpgsm / ssh-keygen programs of your global Git config, not ones a repository sets in its own `.git/config` (an archive you extracted could point them at any program). When the open repository sets such programs, Settings › Signing lists them under **Programs set by this repository**; tick **Use this repository's programs to verify signatures** only if you trust that configuration.

## Authentication and trust prompts

For fetch, pull, push, clone and the remote branch and tag actions, Gitsu tries the automatic sources first, then asks you.

**SSH remotes** — in order: the key set in Settings › **SSH** › **SSH private key** (if any), the SSH agent (**Use the local SSH agent (OpenSSH agent, Pageant, ssh-agent)**, on by default), then `~/.ssh/id_ed25519`, `id_ecdsa` and `id_rsa`. A key protected by a passphrase asks **Unlock SSH key**; the passphrase is kept in memory until Gitsu quits, then wiped. While it is kept, Gitsu asks the system not to write that copy to swap or the page file; if it cannot be locked, it is kept in ordinary memory. This covers the kept copy only, not the text typed in the dialog, hibernation or crash dumps.

**HTTPS remotes** — in order: your Git credential helper (**Use the Git credential helper for HTTPS remotes**, on by default: Git Credential Manager, osxkeychain, libsecret…), then a token from Settings › Accounts (only for the exact host of a connected account), then **Sign in to <host>**: a username and a password or access token. **Remember (stored by the Git credential helper)** saves them through your credential helper, like the Git command line. You get three tries; a refused saved credential is removed from the helper. **Use Windows integrated authentication (NTLM/Kerberos)** (off by default) signs in with your Windows account on servers that ask for it, as on a corporate network.

**Unknown SSH host** — the first connection to an SSH server shows its key fingerprint. Compare it with the one published by the server's administrator, then **Trust and add to known_hosts** (written to `~/.ssh/known_hosts`) or **Cancel**.

**SSH host key has changed** — when a server's key differs from the one in `known_hosts`, the connection is refused and the dialog shows both fingerprints and the command that removes the old entry (`ssh-keygen -R <host>`). This may be an attack; only remove the entry if you know the server's key really changed. Gitsu offers no way to override it.

**Untrusted certificate** — an HTTPS server whose certificate your system does not trust (self-signed, private authority) shows its subject, issuer and SHA-256 fingerprint. **Proceed and trust this certificate for <host>** pins that certificate for that host and port; a different certificate later asks again.

Trust dialogs start with **Cancel** focused, so pressing Enter by reflex never trusts a server. **Cancel** stops the operation with "Authentication cancelled"; an unanswered prompt expires after 5 minutes or when the operation is cancelled. Auto-fetch and bulk fetch / pull never ask. Commands run by the Git command line (worktrees, submodules, Git LFS, CLI clones) cannot ask either: they only use your credential helper and stored tokens.

Credentials embedded in remote URLs are hidden in every error message and in the Activity log.

## Settings

Open with the gear icon (title bar or sidebar footer) or **Mod+,**. Changes are saved immediately; **Done** closes the dialog. **Reset to defaults** (after a confirmation) restores theme, density, editor, interface preferences, identity, auto-fetch, terminal, tab grouping, key bindings and confirmation preferences; accounts, AI keys and Git profiles are kept. Some settings can be overridden for one repository in its [repository settings](#repository-settings).

| Tab | Settings |
|-----|----------|
| **Appearance** | Theme: **Dark**, **Light**, **System** (follows the OS live). Density: **compact**, **regular**, **comfy**. **Dates**: relative (`3h ago`), date, date and time (your system's locale), ISO (`2026-10-13 14:05`) or a custom pattern (`YYYY`, `MM`, `MMM`, `DD`, `ddd`, `HH`, `hh`, `mm`, `ss`, `A`, `[literal text]`) for commit, tag, blame and pull request dates; hovering a date shows the exact time (the "last fetch" indicators, the activity log and the file history and blame views keep their own format). **Avatars**: **Blobatar** (a figure drawn on this computer from the author's e-mail address, nothing is sent) or **Initials**. **Toolbar labels**: auto (windows at least 1280 px wide), always, never. **Notification position**: any corner. **Interface size**: 80–150 %. **Check spelling in commit and tag messages**. **Motion**: **System** (follows the OS reduced-motion preference live), **On** (keeps animations even when the OS asks for less) or **Off** (no animations or transitions). Also **UI preferences…** in the palette |
| **Editor** | Code **Font** (Geist Mono by default, a monospace font from the list, or **Custom…**), **Font size**, **Tab size**, **Line endings for new files** (automatic — CRLF on Windows —, LF, CRLF), **Show line numbers**, **Wrap long lines by default**, **Syntax highlighting**. Applies to diffs, file history, blame, file views and the editor |
| **Graph** | **Commits loaded at first** (2,000 by default), **Load more commits while scrolling near the end of the graph**, **Show uncommitted changes of the other worktrees** |
| **Terminal** | Font, size, line height, cursor (Block, Underline, Bar), scrollback lines, **Dim the terminal when it does not have keyboard focus**, Git autocomplete, **Shell** |
| **Agents** | **Agent for new agent sessions**, custom agent command and arguments, **Claude Code live status** (install / uninstall the hooks, settings file and backup shown) |
| **General** | **Ask for confirmation before destructive operations** (deleting a branch or a tag, dropping a stash…). **Desktop notifications when a long operation ends in the background** (with **Send a test notification**). **Group worktree tabs** |
| **Git** | **Fetch and pull**: **Auto-fetch interval (seconds)** — minimum 30, 0 disables. **Default pull mode** (fast-forward only, merge, rebase). **Stash local changes before pulling and restore them after (autostash)**. **Fetch all remotes (Fetch, Pull and auto-fetch)**. **Prune on fetch** (follow Git, always, never). **Author name** / **Author email** — fallback identity when the repository's Git config has none. **Default base branch** — proposed as the pull request base when the remote does not advertise its default branch. **Skip the pre-commit, commit-msg and pre-merge-commit hooks by default (--no-verify)**. **Strip comment lines from commit messages when the repository has a commit template**. **Predict conflicts with the upstream and target branches** and **Target branches**. **Update submodules after checkout and pull**, **Fetch submodules when fetching** |
| **Git config** | Edits the main Git settings without a terminal: `user.name`, `user.email`, `core.autocrlf`, `core.longpaths`, `init.defaultBranch`, `pull.rebase`, `fetch.prune`, `commit.gpgsign`. Choose **Repository** (this repository's `.git/config`, which wins over the global value) or **Global** (`~/.gitconfig`). Each row shows the value that is in effect and where it comes from; **Save** writes it, **Unset** removes it from the chosen scope. **Run maintenance** (also **Repository maintenance** in the palette) packs the repository's loose objects and removes unreachable ones (`git maintenance run --task=gc`) and shows the size of the object database before and after; **Cancel** stops it, and it stops on its own after 10 minutes. **Git config…** in the palette opens this tab |
| **Signing** | Signing switches, signing Git config, keys, test, key creation, adding keys to accounts — see [Signing and keys](#signing-and-keys) |
| **Tools** | **External editor**, **External terminal**, **Diff tool (Ctrl/⌘+D)** and **Merge tool**: tools found on this computer are listed by name (**Scan again** after installing one). Diff and merge tools can also be **Use Git config** (your `diff.tool` / `merge.tool`). **Custom command…** takes a command line with placeholders — `$REPO`, `$FILE`, `$LINE` for the editor, `$REPO` for the terminal, `$LOCAL`, `$REMOTE`, `$BASE`, `$MERGED` for diff and merge tools; quote arguments with spaces; it runs without a shell. Terminal-based tools (vimdiff) are not offered |
| **Authentication** | **SSH private key** (tried first), **Use the local SSH agent**, **Use the Git credential helper for HTTPS remotes**, **Use Windows integrated authentication (NTLM/Kerberos)** — see [Authentication and trust prompts](#authentication-and-trust-prompts) |
| **AI** | Provider, base URL, model, API key, commit message style and the other AI options, in the tab itself — see [AI features](#ai-features) |
| **Accounts** | GitHub / GitLab / Bitbucket tokens (**Get token ↗**, **Connect**, **Logout**); **Self-hosted servers**; **Web links for other servers**; **Git profiles** (shown when a repository is open) — **+ New** saves a name, e-mail and optional signing key; **Apply** writes `user.name`, `user.email`, `commit.gpgsign` (and `user.signingkey`) to the active repository's local Git config (requires Git on `PATH`) |
| **Shortcuts** | Every action and its key binding, by category, with a filter. **Change** records a new combination (Esc cancels); a combination already used by another action is refused with that action's name, and **Use it here and unbind the other** moves it. **Remove** unbinds, **Reset** restores the default, **Reset all** restores every default. Global actions need Ctrl / ⌘ / Alt (or an F-key); single keys are allowed for graph navigation only. Changes apply immediately. Also **Customize key bindings…** in the palette |
| **About** | Version; **What's new**; **Check for updates** and **Check for updates automatically** — see [Installing and updating](#installing-and-updating) |

**Where settings are stored** — settings and app state live in Gitsu's configuration folder: `%APPDATA%\gitsu` on Windows, `~/Library/Application Support/gitsu` on macOS, `$XDG_CONFIG_HOME/gitsu` (usually `~/.config/gitsu`) on Linux. API keys and access tokens are kept in the OS credential store, never in these files.

## Keyboard shortcuts

These are the default bindings. Every one of them can be changed or removed in Settings › **Shortcuts**, and **Mod+/** shows the bindings in effect. Shortcuts follow the printed key on non-QWERTY layouts (digits use the physical digit row). "In fields" marks the shortcuts that also work while typing in a text field.

**Application**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Command palette | Ctrl+P | ⌘P | yes |
| Settings | Ctrl+, | ⌘, | yes |
| Keyboard shortcuts | Ctrl+/ | ⌘/ | yes |

**View**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Zoom in / out / reset | Ctrl+= / Ctrl+- / Ctrl+0 | ⌘= / ⌘- / ⌘0 | yes |
| Toggle full screen | F11 | F11 | yes |
| Toggle sidebar | Ctrl+J | ⌘J | yes |
| Toggle details / staging panel | Ctrl+K | ⌘K | yes |
| Toggle terminal | Ctrl+` | ⌘` | yes |
| Next change / previous change (diff) | Alt+↓ / Alt+↑ | ⌥↓ / ⌥↑ | no |

**Tabs**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Close tab | Ctrl+W | ⌘W | yes |
| Reopen closed tab | Ctrl+Shift+T | ⌘⇧T | yes |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab | ⌃⇥ / ⌃⇧⇥ | yes |
| Go to tab 1…8 | Ctrl+1…8 | ⌘1…8 | yes |
| Go to last tab | Ctrl+9 | ⌘9 | yes |

**Repository**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Open repository… | Ctrl+O | ⌘O | yes |
| Switch repository… | Ctrl+Shift+O | ⌘⇧O | yes |
| File history… | Ctrl+Shift+H | ⌘⇧H | yes |

**Remote**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Fetch | Ctrl+Shift+F | ⌘⇧F | yes |
| Pull | Ctrl+Shift+L | ⌘⇧L | yes |
| Push | Ctrl+Shift+K | ⌘⇧K | yes |

**Branch**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| New branch… | Ctrl+B | ⌘B | no |

**Working tree**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Stage all changes | Ctrl+Shift+S | ⌘⇧S | yes |
| Unstage all changes | Ctrl+Shift+U | ⌘⇧U | yes |
| Open file in external diff tool | Ctrl+D | ⌘D | no |
| Undo last operation | Ctrl+Z | ⌘Z | no |
| Redo (undo the last Undo) | Ctrl+Y or Ctrl+Shift+Z | ⌘Y or ⌘⇧Z | no |

**Commit**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Focus commit message | Ctrl+Shift+M | ⌘⇧M | yes |
| Stage all and commit | Ctrl+Shift+Enter | ⌘⇧↩ | yes |

**History**

| Action | Windows / Linux | macOS | In fields |
|--------|-----------------|-------|:-:|
| Find in commit graph | Ctrl+F | ⌘F | yes |
| Search history… | Ctrl+Alt+F | ⌘⌥F | yes |

**Graph** (while the commit graph has focus; single keys, the same on every system)

| Action | Key |
|--------|-----|
| Next / previous commit | J / K (or ↓ / ↑) |
| Go to first parent / first child | Shift+J / Shift+K |
| Go to parent (choose for merges) | P |
| Move focus to the sidebar / the file list on the right | H / L |
| Page, first, last commit | Page Up / Page Down, Home / End |
| Commit details | Enter |
| Extend the selection | Shift+↑ / Shift+↓ |
| Move the selected commit (rewrite) | Alt+↑ / Alt+↓ |
| Clear the selection | Esc |

**In context** (not rebindable)

| Where | Keys |
|-------|------|
| Composer | Mod+Enter commits |
| Graph search box | Enter / Shift+Enter next / previous match, Esc clears |
| Sidebar | ↑ / ↓ move, ← section header, Enter activates, **l** back to the graph |
| Staging lists | ↑ / ↓ move, ← / → fold folders in the tree view, **h** back to the graph |
| Any list, row, file or tab | Shift+F10 or the Menu key opens its context menu |
| Panel divider (focused) | Arrow keys resize, Home / End minimum / maximum, Enter resets |
| Command palette | ↑ / ↓, Page Up / Page Down, Enter runs, Backspace (empty) goes back, Esc closes |
| Interactive rebase | ↑ / ↓ focus, Alt+↑ / Alt+↓ move, P R E S F D set the action |
| Interactive cherry-pick | Space includes / excludes, Alt+↑ / Alt+↓ move |
| Built-in merge tool | F7 / Shift+F7 or Alt+↓ / Alt+↑ next / previous conflict, Mod+S saves and marks resolved |
| Editor | Mod+S saves |
| Comments (pull requests, issues) | Mod+Enter sends |
| Terminal | Esc goes to the shell, F2 renames the session tab; Tab / ↑ / ↓ / Esc in the Git autocomplete list |
| Focused tab | Delete closes it |
| Dialogs | Esc closes |

While a dialog is open, only zoom, full screen and the terminal shortcut are active. A shortcut for an action that is not available right now shows the reason instead.

## Troubleshooting

### Authentication failures

Error: *"Authentication failed for … Configure an SSH key or agent, a git credential helper, or add a personal access token in Settings."*

Gitsu tried every source it has (see [Authentication and trust prompts](#authentication-and-trust-prompts)) and the server refused them, or the operation could not ask you (auto-fetch, bulk fetch / pull, Git CLI commands).

- **SSH**: load your key into an agent (`ssh-add ~/.ssh/id_ed25519`), or set the key in Settings › SSH. Check `ssh -T git@github.com` in a terminal.
- **HTTPS**: run the operation yourself (Fetch, Pull, Push) to get the sign-in prompt and tick **Remember**, configure a credential helper (`git config --global credential.helper manager` on Windows with Git Credential Manager, `osxkeychain` on macOS, `libsecret` on Linux), or connect a token in Settings › Accounts.
- A custom `core.sshCommand` or `GIT_SSH_COMMAND` is respected by Git CLI operations (worktrees, submodules).
- Connections time out after 20 seconds; a stalled transfer after 2 minutes.

### Your local changes would be overwritten

Checkout, pull, merge, cherry-pick, revert and interactive rebase never overwrite uncommitted work. When they would, they stop and list the files: *"Your local changes to the following files would be overwritten by checkout: … Commit or stash them first."* Commit, stash (toolbar **Stash**) or discard those changes, then retry. Bisect, and interactive rebase without **Autostash**, require a working tree without tracked changes.

### Cannot start: another operation is in progress

A previous merge, rebase, cherry-pick, revert or bisect is unfinished (possibly started from another tool). Use the banner under the toolbar to resolve and finish it, or **Abort** it.

### Windows SmartScreen blocks the installer

Builds are not code-signed yet. Click **More info** › **Run anyway**.

### WebView2 is missing (Windows)

Gitsu renders its UI with Microsoft Edge WebView2. If the app does not start or shows a blank window, install the **Evergreen WebView2 Runtime** from Microsoft's WebView2 download page and start Gitsu again. Corporate machines may block the automatic download.

### macOS says the app is damaged or from an unidentified developer

Right-click the app › **Open**, or run `xattr -dr com.apple.quarantine /Applications/Gitsu.app`.

### Git executable not found on PATH

Worktrees, submodules, Git profiles, hooks, interactive rebase, patches, Git LFS and maintenance run the `git` command. Install Git from git-scm.com (or your package manager), make sure `git --version` works in a new terminal, and restart Gitsu so it picks up the new `PATH`. Hooks need Git 2.36 or later.

### A hook fails

*"The pre-commit hook failed (exit code 1)"* — the hook rejected the operation; expand the message (or open the Activity log) for its output. Fix what it reports, or tick **skip hooks** in the composer to commit without `pre-commit` and `commit-msg`. *"… is too old to run hooks (Git 2.36 or later is required)"* — update Git, or skip hooks. On macOS and Linux a hook file must be executable; on Windows it needs a `#!` first line (or be an `.exe`), as with Git for Windows.

### Commit signing fails

*"Signing program 'gpg' was not found"* — install GnuPG (or `gpgsm` / `ssh-keygen` for X.509 / SSH), or set `gpg.program` in your Git config. For SSH signing, `user.signingkey` is required. Gitsu cannot show a passphrase prompt of its own for signing: use `gpg-agent` with a graphical pinentry or an SSH agent. To stop signing, set `commit.gpgsign` to `false` and turn off **Sign commits made in Gitsu**. **Sign a test message** in Settings › Signing shows the exact error.

### No commit author configured

Set `user.name` and `user.email` (`git config --global user.name "…"`, or Settings › Git config) or fill **Author name** / **Author email** in Settings › Git.

### AI suggestion fails

- *"AI not configured"* / *"No API key saved"* — open Settings › AI and save a provider and key.
- *"No staged changes"* — suggestions are based on staged changes only.
- *"Only secret-looking files …"* — every changed file looks like a secret: nothing is sent.
- *"The AI answer was not usable twice in a row"* (compose, conflicts) — the model did not return the expected JSON, even after being asked again; try again or pick a larger model.
- *"… changed since the commits were proposed"* — the working changes moved after the proposal; click **Propose again**.
- *"… too large for the AI input limit"* — raise **Max input tokens** in the AI settings.
- *"No commits in range"* (pull request description, release notes) — base and head point to the same history; check the branches or the tag target.
- *"Plain http:// is only allowed for a local server"* — use `https://` for remote endpoints.
- *"Please wait …ms"* — requests are rate-limited to one every 500 ms.
- **Trying AI for free** — choose OpenRouter, create a key at openrouter.ai/keys (**Get key ↗**; no credits needed), pick a model from **Free models** (or `openrouter/free`), then **Test connection**. Free models still need the key and have low rate limits. **Auto** may route to paid models: without credits it fails with *"this model needs credits (402)"*.
- *"rejected the API key (401)"* — the key is wrong or revoked; paste a new one. *"rate limited (429)"* — wait a moment (free models allow few requests per minute).
- Ollama: make sure the server runs (`ollama serve`) and the model is pulled (`ollama pull <model>`).

### Opening a WSL repository asks to trust it

Repositories inside a WSL distribution (`\\wsl$\Ubuntu\home\…` or `\\wsl.localhost\…`) belong to the Linux user, so Git refuses them until you trust them. **Trust and open** adds the folder to `safe.directory` in your global Git config (only that folder). See [Repositories inside WSL](#opening-cloning-and-creating-repositories) for what works there.

### A tab shows a missing repository

The tab shows **Folder not found**: the folder was moved, deleted or is on an unplugged drive. Reconnect the drive (the tab works again on its own), click **Locate…** to pick the repository's new folder, or **Remove** to close the tab.

### Pull requests do not load

Check that the repository has a remote on `github.com`, `gitlab.com` or `bitbucket.org`, that an account is connected in Settings › Accounts, and that the token has access to the repository (see the token notes in [Pull requests](#pull-requests-issues-and-launchpad)). For a self-hosted GitLab or GitHub Enterprise, add the server in Settings › Accounts › **Self-hosted servers**; its address must be the same host (and port) as the remote's HTTPS URL. Bitbucket app passwords are not supported: use an access token.

### Updates are not offered

Check that Settings › About › **Check for updates automatically** is on, or click **Check for updates**. A version you chose to skip is not offered again; a newer one is. Builds that are not signed for updates only link to the release page: download the installer there.
