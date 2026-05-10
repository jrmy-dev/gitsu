# Pilier 2 — Operations & Diff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add all Git write operations to Gitsu's Rust backend and implement a CodeMirror-based diff viewer + staging panel in SolidJS.

**Architecture:** `engine.rs` gains ~20 write methods; new `auth.rs` handles SSH/HTTPS credential callbacks; ~28 new Tauri commands wired in `commands/mod.rs`; frontend gets CodeMirror 6 diff viewer, staging panel with commit flow, and branch ops UI.

**Tech Stack:** Rust/git2 0.19, Tauri 2, SolidJS, CodeMirror 6, keyring 3, dirs 5

---

## File Map

| File | Action | Responsibility |
|------|--------|---------------|
| `src-tauri/Cargo.toml` | Modify | Add `keyring`, `dirs` deps |
| `src-tauri/src/git/types.rs` | Modify | Add FileStatus, StatusInfo, MergeResult, ConflictFile, RebaseResult, ReflogEntry, HunkInfo, ResetMode |
| `src-tauri/src/git/engine.rs` | Modify | Add ~20 write methods |
| `src-tauri/src/git/auth.rs` | Create | SSH/HTTPS RemoteCallbacks factory |
| `src-tauri/src/git/mod.rs` | Modify | Export auth module |
| `src-tauri/src/commands/mod.rs` | Modify | Add ~28 new async Tauri commands |
| `src-tauri/src/main.rs` | Modify | Register all new commands in generate_handler |
| `src/types.ts` | Modify | Mirror all new Rust types |
| `src/components/Diff.tsx` | Rewrite | CodeMirror 6 diff viewer, inline + side-by-side |
| `src/components/Staging.tsx` | Rewrite | Real status panel + commit UI |
| `src/components/BranchOps.tsx` | Create | Create/delete/rename/checkout branch modals |
| `src/components/Toast.tsx` | Create | Toast notification system |
| `src/App.tsx` | Modify | Wire selectedCommit → Diff, toasts, BranchOps |
| `package.json` | Modify | Add CodeMirror 6 packages |

---

## Task 1: Add new Rust types

**Files:**
- Modify: `src-tauri/src/git/types.rs`

- [ ] **Step 1: Read current types.rs**

```bash
cat src-tauri/src/git/types.rs
```

- [ ] **Step 2: Append new types**

Add after existing types in `src-tauri/src/git/types.rs`:

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum FileStatus {
    Added,
    Modified,
    Deleted,
    Renamed(String),
    Copied(String),
    Typechange,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChange {
    pub path: String,
    pub status: FileStatus,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusInfo {
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    pub untracked: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictFile {
    pub path: String,
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeResult {
    pub success: bool,
    pub conflicts: Vec<ConflictFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebaseResult {
    pub success: bool,
    pub conflicts: Vec<ConflictFile>,
    pub current_commit: Option<usize>,
    pub total_commits: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReflogEntry {
    pub sha: String,
    pub message: String,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HunkInfo {
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}
```

- [ ] **Step 3: Verify compile**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml 2>&1 | head -30
```

Expected: no errors on types.rs.

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/types.rs && rtk git commit -m "feat: add Pilier 2 Rust types"
```

---

## Task 2: Engine — get_status

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add imports to engine.rs**

At the top of `src-tauri/src/git/engine.rs`, ensure these imports exist (add any missing):

```rust
use git2::{BranchType, Repository, Sort, Status, StatusOptions, DiffOptions};
use std::path::Path;
use crate::git::types::*;
```

- [ ] **Step 2: Add get_status to GitEngine impl**

```rust
pub fn get_status(repo_path: &str) -> GitResult<StatusInfo> {
    let repo = Repository::open(repo_path)?;
    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_ignored(false);
    let statuses = repo.statuses(Some(&mut opts))?;

    let mut staged: Vec<FileChange> = Vec::new();
    let mut unstaged: Vec<FileChange> = Vec::new();
    let mut untracked: Vec<String> = Vec::new();

    for entry in statuses.iter() {
        let path = entry.path().unwrap_or("").to_string();
        let s = entry.status();

        if s.is_wt_new() && !s.intersects(
            Status::INDEX_NEW | Status::INDEX_MODIFIED | Status::INDEX_DELETED | Status::INDEX_RENAMED,
        ) {
            untracked.push(path);
            continue;
        }

        if s.intersects(
            Status::INDEX_NEW | Status::INDEX_MODIFIED | Status::INDEX_DELETED | Status::INDEX_RENAMED,
        ) {
            let file_status = if s.is_index_new() {
                FileStatus::Added
            } else if s.is_index_modified() {
                FileStatus::Modified
            } else if s.is_index_deleted() {
                FileStatus::Deleted
            } else {
                FileStatus::Modified
            };
            staged.push(FileChange { path: path.clone(), status: file_status, additions: 0, deletions: 0 });
        }

        if s.intersects(Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_RENAMED | Status::WT_NEW) {
            if s.is_wt_new() {
                untracked.push(path);
            } else {
                let file_status = if s.is_wt_deleted() {
                    FileStatus::Deleted
                } else {
                    FileStatus::Modified
                };
                unstaged.push(FileChange { path, status: file_status, additions: 0, deletions: 0 });
            }
        }
    }

    Ok(StatusInfo { staged, unstaged, untracked })
}
```

- [ ] **Step 3: Write unit test**

In the `#[cfg(test)]` block at the bottom of `engine.rs`:

```rust
#[test]
fn test_get_status_clean_repo() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    // initial commit so HEAD exists
    std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    let status = GitEngine::get_status(path).unwrap();
    assert!(status.staged.is_empty());
    assert!(status.unstaged.is_empty());
    assert!(status.untracked.is_empty());
}

#[test]
fn test_get_status_with_changes() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    // unstaged modification
    std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
    // new untracked file
    std::fs::write(format!("{}/b.txt", path), "new").unwrap();
    // staged new file
    std::fs::write(format!("{}/c.txt", path), "staged").unwrap();
    Command::new("git").args(["-C", path, "add", "c.txt"]).output().unwrap();

    let status = GitEngine::get_status(path).unwrap();
    assert_eq!(status.staged.len(), 1);
    assert_eq!(status.staged[0].path, "c.txt");
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.unstaged[0].path, "a.txt");
    assert_eq!(status.untracked.len(), 1);
    assert_eq!(status.untracked[0], "b.txt");
}
```

- [ ] **Step 4: Run tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_get_status 2>&1 | tail -20
```

Expected: 2 tests pass.

- [ ] **Step 5: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine get_status"
```

---

## Task 3: Engine — stage/unstage/discard

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add stage_file, unstage_file, discard_changes**

```rust
pub fn stage_file(repo_path: &str, path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut index = repo.index()?;
    index.add_path(Path::new(path))?;
    index.write()?;
    Ok(())
}

pub fn unstage_file(repo_path: &str, path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    // If no HEAD (empty repo), just remove from index
    if repo.head().is_err() {
        let mut index = repo.index()?;
        index.remove_path(Path::new(path))?;
        index.write()?;
        return Ok(());
    }
    let head = repo.head()?.peel_to_commit()?;
    repo.reset_default(Some(head.as_object()), [path])?;
    Ok(())
}

pub fn discard_changes(repo_path: &str, path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut opts = git2::build::CheckoutBuilder::new();
    opts.force().path(path).update_index(false);
    repo.checkout_index(None, Some(&mut opts))?;
    Ok(())
}
```

- [ ] **Step 2: Write tests**

```rust
#[test]
fn test_stage_unstage_file() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    std::fs::write(format!("{}/b.txt", path), "new file").unwrap();
    GitEngine::stage_file(path, "b.txt").unwrap();

    let status = GitEngine::get_status(path).unwrap();
    assert!(status.staged.iter().any(|f| f.path == "b.txt"));

    GitEngine::unstage_file(path, "b.txt").unwrap();
    let status2 = GitEngine::get_status(path).unwrap();
    assert!(!status2.staged.iter().any(|f| f.path == "b.txt"));
    assert!(status2.untracked.contains(&"b.txt".to_string()));
}

#[test]
fn test_discard_changes() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "original").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
    let status = GitEngine::get_status(path).unwrap();
    assert!(!status.unstaged.is_empty());

    GitEngine::discard_changes(path, "a.txt").unwrap();
    let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
    assert_eq!(content, "original");
}
```

- [ ] **Step 3: Run tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_stage 2>&1 | tail -10
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_discard 2>&1 | tail -10
```

Expected: all pass.

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine stage/unstage/discard"
```

---

## Task 4: Engine — stage_hunk and stage_lines

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add hunk extraction helper**

Add this private helper inside the `impl GitEngine` block (or as a free function in the same file):

```rust
fn extract_hunk_as_patch(full_patch: &str, hunk_idx: usize) -> GitResult<String> {
    let lines: Vec<&str> = full_patch.split('\n').collect();
    let mut header_lines: Vec<&str> = Vec::new();
    let mut hunk_ranges: Vec<(usize, usize)> = Vec::new();
    let mut in_header = true;

    for (i, line) in lines.iter().enumerate() {
        if line.starts_with("@@") {
            if in_header {
                in_header = false;
            }
            hunk_ranges.push((i, lines.len())); // end filled below
        } else if in_header {
            header_lines.push(line);
        }
    }
    // Fix end indices
    for i in 0..hunk_ranges.len().saturating_sub(1) {
        hunk_ranges[i].1 = hunk_ranges[i + 1].0;
    }

    if hunk_idx >= hunk_ranges.len() {
        return Err(git2::Error::from_str("Hunk index out of range"));
    }

    let (start, end) = hunk_ranges[hunk_idx];
    let mut result = header_lines.join("\n");
    result.push('\n');
    result.push_str(&lines[start..end].join("\n"));
    if !result.ends_with('\n') {
        result.push('\n');
    }
    Ok(result)
}
```

- [ ] **Step 2: Add stage_hunk**

```rust
pub fn stage_hunk(repo_path: &str, path: &str, hunk_idx: usize) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut opts = DiffOptions::new();
    opts.pathspec(path);
    let index = repo.index()?;
    let diff = repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?;

    if diff.num_deltas() == 0 {
        return Ok(());
    }

    let patch = git2::Patch::from_diff(&diff, 0)?
        .ok_or_else(|| git2::Error::from_str("No patch found for file"))?;

    let buf = patch.to_buf()?;
    let full = std::str::from_utf8(&buf)
        .map_err(|e| git2::Error::from_str(&e.to_string()))?;

    let partial = Self::extract_hunk_as_patch(full, hunk_idx)?;
    let filtered = git2::Diff::from_buffer(partial.as_bytes())?;
    repo.apply(&filtered, git2::ApplyLocation::Index, None)?;
    Ok(())
}
```

- [ ] **Step 3: Add stage_lines**

```rust
pub fn stage_lines(
    repo_path: &str,
    path: &str,
    line_ranges: Vec<(usize, usize)>,
) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut opts = DiffOptions::new();
    opts.pathspec(path);
    let index = repo.index()?;
    let diff = repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?;

    if diff.num_deltas() == 0 {
        return Ok(());
    }

    let patch = git2::Patch::from_diff(&diff, 0)?
        .ok_or_else(|| git2::Error::from_str("No patch found"))?;
    let buf = patch.to_buf()?;
    let full = std::str::from_utf8(&buf)
        .map_err(|e| git2::Error::from_str(&e.to_string()))?;

    // Build a set of selected new-file line numbers
    let selected: std::collections::HashSet<usize> = line_ranges
        .iter()
        .flat_map(|(a, b)| *a..=*b)
        .collect();

    let mut out_lines: Vec<String> = Vec::new();
    let mut new_line_num: usize = 0;
    let mut in_hunk = false;
    let mut hunk_header_idx: Option<usize> = None;

    for line in full.lines() {
        if line.starts_with("diff ") || line.starts_with("index ") || line.starts_with("--- ") || line.starts_with("+++ ") {
            out_lines.push(line.to_string());
        } else if line.starts_with("@@") {
            // Parse @@ -old_start,old_count +new_start,new_count @@
            in_hunk = true;
            hunk_header_idx = Some(out_lines.len());
            out_lines.push(line.to_string()); // placeholder, will fix counts
            // Extract new_start from header
            if let Some(plus) = line.find('+') {
                let rest = &line[plus + 1..];
                let comma_or_space = rest.find(|c: char| c == ',' || c == ' ').unwrap_or(rest.len());
                new_line_num = rest[..comma_or_space].parse().unwrap_or(1);
                if new_line_num > 0 { new_line_num -= 1; } // will be incremented on first context/add line
            }
        } else if in_hunk {
            if line.starts_with('+') {
                new_line_num += 1;
                if selected.contains(&new_line_num) {
                    out_lines.push(line.to_string());
                } else {
                    // Convert unselected addition to context (skip it from the patch entirely
                    // by converting to context — this means the old file already had this content)
                    // For simplicity: omit the line from patch (treat as not staged)
                    // Actually: a simpler approach — convert '+' to ' ' means we claim it was
                    // already there, which is wrong. Best: just omit the line entirely from patch.
                    // This produces a patch without that addition.
                }
            } else if line.starts_with('-') {
                out_lines.push(line.to_string());
            } else {
                new_line_num += 1;
                out_lines.push(line.to_string());
            }
        }
    }

    let partial = out_lines.join("\n") + "\n";
    if let Ok(filtered) = git2::Diff::from_buffer(partial.as_bytes()) {
        repo.apply(&filtered, git2::ApplyLocation::Index, None)?;
    }
    Ok(())
}
```

- [ ] **Step 4: Write hunk staging test**

```rust
#[test]
fn test_stage_hunk() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "line1\nline2\nline3\n").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    std::fs::write(format!("{}/a.txt", path), "line1\nMODIFIED\nline3\n").unwrap();
    // stage hunk 0
    GitEngine::stage_hunk(path, "a.txt", 0).unwrap();

    let status = GitEngine::get_status(path).unwrap();
    assert!(status.staged.iter().any(|f| f.path == "a.txt"),
        "a.txt should be staged after stage_hunk");
}
```

- [ ] **Step 5: Run test**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_stage_hunk 2>&1 | tail -10
```

Expected: passes.

- [ ] **Step 6: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine stage_hunk and stage_lines"
```

---

## Task 5: Engine — create_commit (with amend)

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add create_commit**

```rust
pub fn create_commit(
    repo_path: &str,
    message: &str,
    amend: bool,
    _sign: bool, // GPG/SSH signing not implemented in v1
) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let mut index = repo.index()?;
    let tree_id = index.write_tree()?;
    let tree = repo.find_tree(tree_id)?;
    let sig = repo.signature()?;

    if amend {
        let head = repo.head()?.peel_to_commit()?;
        let oid = head.amend(
            Some("HEAD"),
            Some(&sig),
            Some(&sig),
            None,
            Some(message),
            Some(&tree),
        )?;
        return Ok(oid.to_string());
    }

    let parent_commit = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
    let parents: Vec<&git2::Commit<'_>> = parent_commit.iter().collect();

    let oid = repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parents)?;
    Ok(oid.to_string())
}
```

- [ ] **Step 2: Write test**

```rust
#[test]
fn test_create_commit() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();

    std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
    GitEngine::stage_file(path, "a.txt").unwrap();
    let sha = GitEngine::create_commit(path, "first commit", false, false).unwrap();
    assert_eq!(sha.len(), 40);
}

#[test]
fn test_amend_commit() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();

    std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "original"]).output().unwrap();

    let sha = GitEngine::create_commit(path, "amended message", true, false).unwrap();
    assert_eq!(sha.len(), 40);

    let repo = Repository::open(path).unwrap();
    let msg = repo.head().unwrap().peel_to_commit().unwrap().message().unwrap().to_string();
    assert!(msg.contains("amended message"));
}
```

- [ ] **Step 3: Run tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_create_commit 2>&1 | tail -10
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_amend_commit 2>&1 | tail -10
```

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine create_commit with amend"
```

---

## Task 6: Engine — branch CRUD + checkout

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add branch operations**

```rust
pub fn create_branch(
    repo_path: &str,
    name: &str,
    from_sha: Option<&str>,
) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let commit = if let Some(sha) = from_sha {
        repo.find_commit(git2::Oid::from_str(sha)?)?
    } else {
        repo.head()?.peel_to_commit()?
    };
    repo.branch(name, &commit, false)?;
    Ok(())
}

pub fn delete_branch(repo_path: &str, name: &str, force: bool) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut branch = repo.find_branch(name, BranchType::Local)?;
    if force || !branch.is_head() {
        branch.delete()?;
        Ok(())
    } else {
        Err(git2::Error::from_str("Cannot delete the currently checked out branch"))
    }
}

pub fn rename_branch(repo_path: &str, old_name: &str, new_name: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut branch = repo.find_branch(old_name, BranchType::Local)?;
    branch.rename(new_name, false)?;
    Ok(())
}

pub fn checkout(repo_path: &str, ref_name: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let (object, reference) = repo.revparse_ext(ref_name)?;
    repo.checkout_tree(&object, None)?;
    match reference {
        Some(gref) => repo.set_head(gref.name().unwrap())?,
        None => repo.set_head_detached(object.id())?,
    }
    Ok(())
}
```

- [ ] **Step 2: Write tests**

```rust
#[test]
fn test_branch_crud() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "x").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    GitEngine::create_branch(path, "feature-x", None).unwrap();
    let repo = Repository::open(path).unwrap();
    assert!(repo.find_branch("feature-x", BranchType::Local).is_ok());

    GitEngine::rename_branch(path, "feature-x", "feature-y").unwrap();
    assert!(repo.find_branch("feature-y", BranchType::Local).is_ok());

    GitEngine::delete_branch(path, "feature-y", false).unwrap();
    assert!(repo.find_branch("feature-y", BranchType::Local).is_err());
}

#[test]
fn test_checkout_branch() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "x").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();
    Command::new("git").args(["-C", path, "branch", "other"]).output().unwrap();

    GitEngine::checkout(path, "other").unwrap();
    let repo = Repository::open(path).unwrap();
    assert_eq!(repo.head().unwrap().shorthand().unwrap(), "other");
}
```

- [ ] **Step 3: Run tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_branch_crud 2>&1 | tail -10
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_checkout_branch 2>&1 | tail -10
```

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine branch CRUD + checkout"
```

---

## Task 7: Engine — merge + rebase

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add merge helper and merge method**

```rust
fn collect_conflicts(repo: &Repository) -> GitResult<Vec<ConflictFile>> {
    let index = repo.index()?;
    let mut conflicts = Vec::new();
    for item in index.conflicts()? {
        let item = item?;
        let path = item
            .our
            .as_ref()
            .or(item.their.as_ref())
            .map(|e| String::from_utf8_lossy(&e.path).to_string())
            .unwrap_or_default();
        conflicts.push(ConflictFile { path, ours: String::new(), theirs: String::new(), base: None });
    }
    Ok(conflicts)
}

pub fn merge(
    repo_path: &str,
    from_branch: &str,
    commit_message: Option<&str>,
) -> GitResult<MergeResult> {
    let repo = Repository::open(repo_path)?;
    let branch = repo.find_branch(from_branch, BranchType::Local)?;
    let branch_commit = branch.get().peel_to_commit()?;
    let annotated = repo.reference_to_annotated_commit(branch.get())?;
    let (analysis, _) = repo.merge_analysis(&[&annotated])?;

    if analysis.is_up_to_date() {
        return Ok(MergeResult { success: true, conflicts: vec![] });
    }

    if analysis.is_fast_forward() {
        let refname = repo.head()?.name().unwrap().to_string();
        let mut reference = repo.find_reference(&refname)?;
        reference.set_target(branch_commit.id(), "Fast-forward")?;
        repo.set_head(&refname)?;
        repo.checkout_head(Some(git2::build::CheckoutBuilder::default().force()))?;
        return Ok(MergeResult { success: true, conflicts: vec![] });
    }

    repo.merge(&[&annotated], None, None)?;

    let conflicts = Self::collect_conflicts(&repo)?;
    if !conflicts.is_empty() {
        return Ok(MergeResult { success: false, conflicts });
    }

    let msg = commit_message
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Merge branch '{}'", from_branch));
    let mut index = repo.index()?;
    let tree_id = index.write_tree()?;
    let tree = repo.find_tree(tree_id)?;
    let sig = repo.signature()?;
    let head = repo.head()?.peel_to_commit()?;
    repo.commit(Some("HEAD"), &sig, &sig, &msg, &tree, &[&head, &branch_commit])?;
    repo.cleanup_state()?;

    Ok(MergeResult { success: true, conflicts: vec![] })
}

pub fn rebase(repo_path: &str, onto_branch: &str) -> GitResult<RebaseResult> {
    let repo = Repository::open(repo_path)?;
    let onto_ref = repo.find_branch(onto_branch, BranchType::Local)?;
    let onto_annotated = repo.reference_to_annotated_commit(onto_ref.get())?;
    let sig = repo.signature()?;

    let mut rebase = repo.rebase(None, None, Some(&onto_annotated), None)?;
    let total = rebase.len();
    let mut current = 0usize;

    loop {
        match rebase.next() {
            None => break,
            Some(Err(e)) => return Err(e),
            Some(Ok(_)) => {
                current += 1;
                let idx = repo.index()?;
                if idx.has_conflicts() {
                    let conflicts = Self::collect_conflicts(&repo)?;
                    return Ok(RebaseResult {
                        success: false,
                        conflicts,
                        current_commit: Some(current),
                        total_commits: Some(total),
                    });
                }
                rebase.commit(None, &sig, None)?;
            }
        }
    }

    rebase.finish(None)?;
    Ok(RebaseResult { success: true, conflicts: vec![], current_commit: None, total_commits: None })
}
```

- [ ] **Step 2: Write merge test**

```rust
#[test]
fn test_merge_simple() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "base").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    // Create and switch to feature branch
    Command::new("git").args(["-C", path, "checkout", "-b", "feature"]).output().unwrap();
    std::fs::write(format!("{}/b.txt", path), "feature file").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "feature"]).output().unwrap();

    // Back to main and merge
    Command::new("git").args(["-C", path, "checkout", "master"]).output()
        .or_else(|_| Command::new("git").args(["-C", path, "checkout", "main"]).output()).unwrap();
    let result = GitEngine::merge(path, "feature", None).unwrap();
    assert!(result.success);
    assert!(result.conflicts.is_empty());
}
```

- [ ] **Step 3: Run test**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_merge_simple 2>&1 | tail -15
```

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine merge + rebase"
```

---

## Task 8: Engine — cherry_pick, revert, reset

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add methods**

```rust
pub fn cherry_pick(repo_path: &str, commit_sha: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let oid = git2::Oid::from_str(commit_sha)?;
    let commit = repo.find_commit(oid)?;
    repo.cherrypick(&commit, None)?;

    if repo.index()?.has_conflicts() {
        return Err(git2::Error::from_str("Cherry-pick resulted in conflicts — resolve manually"));
    }

    let mut index = repo.index()?;
    let tree_id = index.write_tree()?;
    let tree = repo.find_tree(tree_id)?;
    let sig = repo.signature()?;
    let head = repo.head()?.peel_to_commit()?;
    let msg = commit.message().unwrap_or("Cherry-pick commit");
    repo.commit(Some("HEAD"), &sig, &sig, msg, &tree, &[&head])?;
    repo.cleanup_state()?;
    Ok(())
}

pub fn revert(repo_path: &str, commit_sha: &str) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let oid = git2::Oid::from_str(commit_sha)?;
    let commit = repo.find_commit(oid)?;
    repo.revert(&commit, None)?;

    if repo.index()?.has_conflicts() {
        return Err(git2::Error::from_str("Revert resulted in conflicts — resolve manually"));
    }

    let mut index = repo.index()?;
    let tree_id = index.write_tree()?;
    let tree = repo.find_tree(tree_id)?;
    let sig = repo.signature()?;
    let head = repo.head()?.peel_to_commit()?;
    let original_msg = commit.message().unwrap_or("unknown");
    let msg = format!("Revert \"{}\"", original_msg.lines().next().unwrap_or(""));
    let new_oid = repo.commit(Some("HEAD"), &sig, &sig, &msg, &tree, &[&head])?;
    repo.cleanup_state()?;
    Ok(new_oid.to_string())
}

pub fn reset(repo_path: &str, to_sha: &str, mode: ResetMode) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let oid = git2::Oid::from_str(to_sha)?;
    let commit = repo.find_commit(oid)?;
    let reset_type = match mode {
        ResetMode::Soft => git2::ResetType::Soft,
        ResetMode::Mixed => git2::ResetType::Mixed,
        ResetMode::Hard => git2::ResetType::Hard,
    };
    repo.reset(commit.as_object(), reset_type, None)?;
    Ok(())
}
```

- [ ] **Step 2: Write cherry-pick test**

```rust
#[test]
fn test_cherry_pick() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "base").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    // Create a commit on a side branch
    Command::new("git").args(["-C", path, "checkout", "-b", "side"]).output().unwrap();
    std::fs::write(format!("{}/side.txt", path), "side content").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    let out = Command::new("git").args(["-C", path, "commit", "-m", "side commit"]).output().unwrap();
    let sha_line = String::from_utf8_lossy(&out.stdout);
    // Get the SHA of the side commit
    let sha = std::process::Command::new("git")
        .args(["-C", path, "rev-parse", "HEAD"])
        .output().unwrap();
    let sha = String::from_utf8_lossy(&sha.stdout).trim().to_string();

    // Back to main and cherry-pick
    Command::new("git").args(["-C", path, "checkout", "-"]).output().unwrap();
    GitEngine::cherry_pick(path, &sha).unwrap();

    assert!(std::path::Path::new(&format!("{}/side.txt", path)).exists());
}
```

- [ ] **Step 3: Run tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_cherry_pick 2>&1 | tail -15
```

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine cherry_pick revert reset"
```

---

## Task 9: Engine — stash operations

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add stash methods (note: Repository must be mut)**

```rust
pub fn stash_create(
    repo_path: &str,
    message: Option<&str>,
    include_untracked: bool,
) -> GitResult<()> {
    let mut repo = Repository::open(repo_path)?;
    let sig = repo.signature()?;
    let msg = message.unwrap_or("WIP stash");
    let flags = if include_untracked {
        git2::StashFlags::INCLUDE_UNTRACKED
    } else {
        git2::StashFlags::DEFAULT
    };
    repo.stash_save(&sig, msg, Some(flags))?;
    Ok(())
}

pub fn stash_apply(repo_path: &str, index: usize) -> GitResult<()> {
    let mut repo = Repository::open(repo_path)?;
    repo.stash_apply(index, None)?;
    Ok(())
}

pub fn stash_pop(repo_path: &str, index: usize) -> GitResult<()> {
    let mut repo = Repository::open(repo_path)?;
    repo.stash_apply(index, None)?;
    repo.stash_drop(index)?;
    Ok(())
}

pub fn stash_drop(repo_path: &str, index: usize) -> GitResult<()> {
    let mut repo = Repository::open(repo_path)?;
    repo.stash_drop(index)?;
    Ok(())
}
```

- [ ] **Step 2: Write stash workflow test**

```rust
#[test]
fn test_stash_workflow() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "original").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    // Modify a file and stash
    std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
    GitEngine::stash_create(path, Some("my stash"), false).unwrap();

    // Workdir should be clean
    let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
    assert_eq!(content, "original");

    // Pop stash — modification comes back
    GitEngine::stash_pop(path, 0).unwrap();
    let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
    assert_eq!(content, "modified");
}
```

- [ ] **Step 3: Run test**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_stash_workflow 2>&1 | tail -15
```

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine stash create/apply/pop/drop"
```

---

## Task 10: Engine — tags, diff, file-at-commit, reflog, undo

**Files:**
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add tag methods**

```rust
pub fn create_tag(
    repo_path: &str,
    name: &str,
    sha: &str,
    message: Option<&str>,
) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let oid = git2::Oid::from_str(sha)?;
    let obj = repo.find_object(oid, None)?;
    if let Some(msg) = message {
        let sig = repo.signature()?;
        repo.tag(name, &obj, &sig, msg, false)?;
    } else {
        repo.tag_lightweight(name, &obj, false)?;
    }
    Ok(())
}

pub fn delete_tag(repo_path: &str, name: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    repo.tag_delete(name)?;
    Ok(())
}
```

- [ ] **Step 2: Add diff and file-at-commit**

```rust
pub fn get_diff(
    repo_path: &str,
    from_sha: &str,
    to_sha: &str,
    path: Option<&str>,
) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;

    let from_tree = if from_sha.is_empty() {
        None
    } else {
        match repo.revparse_single(from_sha) {
            Ok(obj) => Some(obj.peel_to_commit()?.tree()?),
            Err(_) => None, // initial commit with no parent
        }
    };

    let to_obj = repo.revparse_single(to_sha)?;
    let to_tree = to_obj.peel_to_commit()?.tree()?;

    let mut opts = DiffOptions::new();
    if let Some(p) = path {
        opts.pathspec(p);
    }

    let diff = repo.diff_tree_to_tree(
        from_tree.as_ref(),
        Some(&to_tree),
        Some(&mut opts),
    )?;

    let mut buf: Vec<u8> = Vec::new();
    diff.print(git2::DiffFormat::Patch, |_d, _h, line| {
        buf.extend_from_slice(line.content());
        true
    })?;

    Ok(String::from_utf8_lossy(&buf).to_string())
}

pub fn get_file_at_commit(repo_path: &str, sha: &str, path: &str) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let obj = repo.revparse_single(sha)?;
    let commit = obj.peel_to_commit()?;
    let tree = commit.tree()?;
    let entry = tree.get_path(std::path::Path::new(path))?;
    let blob = repo.find_blob(entry.id())?;
    Ok(String::from_utf8_lossy(blob.content()).to_string())
}
```

- [ ] **Step 3: Add reflog and undo**

```rust
pub fn get_reflog(repo_path: &str, limit: usize) -> GitResult<Vec<ReflogEntry>> {
    let repo = Repository::open(repo_path)?;
    let reflog = repo.reflog("HEAD")?;
    let entries = reflog
        .iter()
        .take(limit)
        .map(|e| ReflogEntry {
            sha: e.id_new().to_string(),
            message: e.message().unwrap_or("").to_string(),
            timestamp: e.committer().when().seconds() as u64,
        })
        .collect();
    Ok(entries)
}

pub fn undo_last_operation(repo_path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let reflog = repo.reflog("HEAD")?;
    let entry = reflog
        .iter()
        .next()
        .ok_or_else(|| git2::Error::from_str("No reflog entries — nothing to undo"))?;
    let prev_oid = entry.id_old();
    if prev_oid == git2::Oid::zero() {
        return Err(git2::Error::from_str("No previous state to restore"));
    }
    let commit = repo.find_commit(prev_oid)?;
    repo.reset(commit.as_object(), git2::ResetType::Mixed, None)?;
    Ok(())
}
```

- [ ] **Step 4: Write tag test**

```rust
#[test]
fn test_create_delete_tag() {
    use tempfile::TempDir;
    use std::process::Command;
    let dir = TempDir::new().unwrap();
    let path = dir.path().to_str().unwrap();
    Command::new("git").args(["init", path]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.email", "t@t.com"]).output().unwrap();
    Command::new("git").args(["-C", path, "config", "user.name", "T"]).output().unwrap();
    std::fs::write(format!("{}/a.txt", path), "x").unwrap();
    Command::new("git").args(["-C", path, "add", "."]).output().unwrap();
    Command::new("git").args(["-C", path, "commit", "-m", "init"]).output().unwrap();

    let sha_out = Command::new("git").args(["-C", path, "rev-parse", "HEAD"]).output().unwrap();
    let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

    GitEngine::create_tag(path, "v1.0.0", &sha, Some("Release 1.0")).unwrap();
    let repo = Repository::open(path).unwrap();
    assert!(repo.find_tag_by_name("v1.0.0").is_ok());

    GitEngine::delete_tag(path, "v1.0.0").unwrap();
    assert!(repo.find_tag_by_name("v1.0.0").is_err());
}
```

- [ ] **Step 5: Run test**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml test_create_delete_tag 2>&1 | tail -10
```

- [ ] **Step 6: Commit**

```bash
rtk git add src-tauri/src/git/engine.rs && rtk git commit -m "feat: engine tags diff reflog undo"
```

---

## Task 11: Auth module + Push/Pull/Fetch

**Files:**
- Modify: `src-tauri/Cargo.toml`
- Create: `src-tauri/src/git/auth.rs`
- Modify: `src-tauri/src/git/mod.rs`
- Modify: `src-tauri/src/git/engine.rs`

- [ ] **Step 1: Add deps to Cargo.toml**

In `src-tauri/Cargo.toml`, add to `[dependencies]`:

```toml
dirs = "5"
keyring = { version = "3", features = [] }
```

- [ ] **Step 2: Create auth.rs**

Create `src-tauri/src/git/auth.rs`:

```rust
use git2::{Cred, CredentialType, RemoteCallbacks};

pub fn make_callbacks<'a>() -> RemoteCallbacks<'a> {
    let mut callbacks = RemoteCallbacks::new();
    callbacks.credentials(|_url, username, allowed| {
        let user = username.unwrap_or("git");

        if allowed.contains(CredentialType::SSH_KEY) {
            if let Ok(cred) = Cred::ssh_key_from_agent(user) {
                return Ok(cred);
            }
            if let Some(home) = dirs::home_dir() {
                for key in &["id_ed25519", "id_rsa", "id_ecdsa"] {
                    let p = home.join(".ssh").join(key);
                    if p.exists() {
                        if let Ok(cred) = Cred::ssh_key(user, None, &p, None) {
                            return Ok(cred);
                        }
                    }
                }
            }
        }

        if allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            if let Ok(entry) = keyring::Entry::new("gitsu", user) {
                if let Ok(pw) = entry.get_password() {
                    return Cred::userpass_plaintext(user, &pw);
                }
            }
        }

        Err(git2::Error::from_str("No credentials available — configure SSH agent or keyring"))
    });
    callbacks
}
```

- [ ] **Step 3: Export in mod.rs**

In `src-tauri/src/git/mod.rs`, add:

```rust
pub mod auth;
```

- [ ] **Step 4: Add fetch/pull/push to engine.rs**

```rust
use crate::git::auth;
use git2::{FetchOptions, PushOptions};

pub fn fetch(repo_path: &str, remote: Option<&str>) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let remote_name = remote.unwrap_or("origin");
    let mut git_remote = repo.find_remote(remote_name)?;
    let mut fetch_opts = FetchOptions::new();
    fetch_opts.remote_callbacks(auth::make_callbacks());
    git_remote.fetch(&[] as &[&str], Some(&mut fetch_opts), None)?;
    Ok(())
}

pub fn pull(repo_path: &str, remote: Option<&str>, rebase: bool) -> GitResult<()> {
    Self::fetch(repo_path, remote)?;

    let repo = Repository::open(repo_path)?;
    let remote_name = remote.unwrap_or("origin");
    let head = repo.head()?;
    let branch_name = head.shorthand().unwrap_or("main").to_string();
    let tracking_ref = format!("refs/remotes/{}/{}", remote_name, branch_name);

    let remote_ref = repo.find_reference(&tracking_ref)?;
    let remote_annotated = repo.reference_to_annotated_commit(&remote_ref)?;
    let remote_commit_id = remote_annotated.id();

    let (analysis, _) = repo.merge_analysis(&[&remote_annotated])?;

    if analysis.is_up_to_date() {
        return Ok(());
    }

    if rebase {
        let sig = repo.signature()?;
        let mut rb = repo.rebase(None, Some(&remote_annotated), None, None)?;
        loop {
            match rb.next() {
                None => break,
                Some(Err(e)) => return Err(e),
                Some(Ok(_)) => { rb.commit(None, &sig, None)?; }
            }
        }
        rb.finish(None)?;
    } else if analysis.is_fast_forward() {
        let refname = head.name().unwrap().to_string();
        let mut reference = repo.find_reference(&refname)?;
        reference.set_target(remote_commit_id, "pull: Fast-forward")?;
        repo.set_head(&refname)?;
        repo.checkout_head(Some(git2::build::CheckoutBuilder::default().force()))?;
    } else {
        let msg = format!("Merge remote-tracking branch '{}/{}'", remote_name, branch_name);
        let remote_commit = repo.find_commit(remote_commit_id)?;
        repo.merge(&[&remote_annotated], None, None)?;
        if repo.index()?.has_conflicts() {
            return Err(git2::Error::from_str("Pull resulted in conflicts — resolve manually"));
        }
        let mut index = repo.index()?;
        let tree_id = index.write_tree()?;
        let tree = repo.find_tree(tree_id)?;
        let sig = repo.signature()?;
        let head_commit = repo.head()?.peel_to_commit()?;
        repo.commit(Some("HEAD"), &sig, &sig, &msg, &tree, &[&head_commit, &remote_commit])?;
        repo.cleanup_state()?;
    }

    Ok(())
}

pub fn push(
    repo_path: &str,
    remote: Option<&str>,
    branch: Option<&str>,
    force: bool,
) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let remote_name = remote.unwrap_or("origin");
    let mut git_remote = repo.find_remote(remote_name)?;
    let branch_name = branch
        .map(|s| s.to_string())
        .unwrap_or_else(|| repo.head().ok().and_then(|h| h.shorthand().map(|s| s.to_string())).unwrap_or_else(|| "main".to_string()));
    let prefix = if force { "+" } else { "" };
    let refspec = format!("{}refs/heads/{}:refs/heads/{}", prefix, branch_name, branch_name);
    let mut push_opts = PushOptions::new();
    push_opts.remote_callbacks(auth::make_callbacks());
    git_remote.push(&[refspec.as_str()], Some(&mut push_opts))?;
    Ok(())
}

pub fn push_tags(repo_path: &str, remote: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut git_remote = repo.find_remote(remote)?;
    let mut push_opts = PushOptions::new();
    push_opts.remote_callbacks(auth::make_callbacks());
    git_remote.push(&["refs/tags/*:refs/tags/*"], Some(&mut push_opts))?;
    Ok(())
}
```

- [ ] **Step 5: Compile check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml 2>&1 | grep -E "^error" | head -20
```

Expected: no errors.

- [ ] **Step 6: Commit**

```bash
rtk git add src-tauri/Cargo.toml src-tauri/src/git/auth.rs src-tauri/src/git/mod.rs src-tauri/src/git/engine.rs && rtk git commit -m "feat: auth module + fetch pull push"
```

---

## Task 12: Tauri commands — all 28 commands

**Files:**
- Modify: `src-tauri/src/commands/mod.rs`

- [ ] **Step 1: Read current commands/mod.rs to understand existing 7 commands structure**

```bash
cat src-tauri/src/commands/mod.rs
```

- [ ] **Step 2: Add all new commands**

Append to `src-tauri/src/commands/mod.rs` after the existing commands:

```rust
#[tauri::command]
pub async fn cmd_get_status(repo_path: String) -> Result<StatusInfo, String> {
    GitEngine::get_status(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_file(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::stage_file(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_unstage_file(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::unstage_file(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_discard_changes(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::discard_changes(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_hunk(repo_path: String, path: String, hunk_idx: usize) -> Result<(), String> {
    GitEngine::stage_hunk(&repo_path, &path, hunk_idx).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_lines(repo_path: String, path: String, line_ranges: Vec<(usize, usize)>) -> Result<(), String> {
    GitEngine::stage_lines(&repo_path, &path, line_ranges).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_commit(repo_path: String, message: String, amend: bool, sign: bool) -> Result<String, String> {
    GitEngine::create_commit(&repo_path, &message, amend, sign).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_fetch(repo_path: String, remote: Option<String>) -> Result<(), String> {
    GitEngine::fetch(&repo_path, remote.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_pull(repo_path: String, remote: Option<String>, rebase: bool) -> Result<(), String> {
    GitEngine::pull(&repo_path, remote.as_deref(), rebase).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_push(repo_path: String, remote: Option<String>, branch: Option<String>, force: bool) -> Result<(), String> {
    GitEngine::push(&repo_path, remote.as_deref(), branch.as_deref(), force).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_branch(repo_path: String, name: String, from_sha: Option<String>) -> Result<(), String> {
    GitEngine::create_branch(&repo_path, &name, from_sha.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_branch(repo_path: String, name: String, force: bool) -> Result<(), String> {
    GitEngine::delete_branch(&repo_path, &name, force).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rename_branch(repo_path: String, old_name: String, new_name: String) -> Result<(), String> {
    GitEngine::rename_branch(&repo_path, &old_name, &new_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_checkout(repo_path: String, ref_name: String) -> Result<(), String> {
    GitEngine::checkout(&repo_path, &ref_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_merge(repo_path: String, from_branch: String, commit_message: Option<String>) -> Result<MergeResult, String> {
    GitEngine::merge(&repo_path, &from_branch, commit_message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rebase(repo_path: String, onto_branch: String) -> Result<RebaseResult, String> {
    GitEngine::rebase(&repo_path, &onto_branch).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_cherry_pick(repo_path: String, commit_sha: String) -> Result<(), String> {
    GitEngine::cherry_pick(&repo_path, &commit_sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_revert(repo_path: String, commit_sha: String) -> Result<String, String> {
    GitEngine::revert(&repo_path, &commit_sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_reset(repo_path: String, to_sha: String, mode: String) -> Result<(), String> {
    let reset_mode = match mode.as_str() {
        "soft" => ResetMode::Soft,
        "hard" => ResetMode::Hard,
        _ => ResetMode::Mixed,
    };
    GitEngine::reset(&repo_path, &to_sha, reset_mode).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_create(repo_path: String, message: Option<String>, include_untracked: bool) -> Result<(), String> {
    GitEngine::stash_create(&repo_path, message.as_deref(), include_untracked).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_apply(repo_path: String, index: usize) -> Result<(), String> {
    GitEngine::stash_apply(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_pop(repo_path: String, index: usize) -> Result<(), String> {
    GitEngine::stash_pop(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_drop(repo_path: String, index: usize) -> Result<(), String> {
    GitEngine::stash_drop(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_tag(repo_path: String, name: String, sha: String, message: Option<String>) -> Result<(), String> {
    GitEngine::create_tag(&repo_path, &name, &sha, message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_tag(repo_path: String, name: String) -> Result<(), String> {
    GitEngine::delete_tag(&repo_path, &name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_push_tags(repo_path: String, remote: String) -> Result<(), String> {
    GitEngine::push_tags(&repo_path, &remote).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_diff(repo_path: String, from_sha: String, to_sha: String, path: Option<String>) -> Result<String, String> {
    GitEngine::get_diff(&repo_path, &from_sha, &to_sha, path.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_file_at_commit(repo_path: String, sha: String, path: String) -> Result<String, String> {
    GitEngine::get_file_at_commit(&repo_path, &sha, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_reflog(repo_path: String, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    GitEngine::get_reflog(&repo_path, limit).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_undo_last_operation(repo_path: String) -> Result<(), String> {
    GitEngine::undo_last_operation(&repo_path).map_err(|e| e.to_string())
}
```

- [ ] **Step 3: Compile check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml 2>&1 | grep -E "^error" | head -20
```

- [ ] **Step 4: Commit**

```bash
rtk git add src-tauri/src/commands/mod.rs && rtk git commit -m "feat: 28 new Tauri commands"
```

---

## Task 13: Register commands in main.rs

**Files:**
- Modify: `src-tauri/src/main.rs`

- [ ] **Step 1: Read current main.rs**

```bash
cat src-tauri/src/main.rs
```

- [ ] **Step 2: Add all new commands to generate_handler!**

Find the `tauri::generate_handler![...]` call and add all 28 new commands. The full handler list should be:

```rust
tauri::generate_handler![
    // Pilier 1
    cmd_open_repo,
    cmd_list_commits,
    cmd_get_commit_graph,
    cmd_list_branches,
    cmd_list_tags,
    cmd_list_stashes,
    cmd_get_commit_details,
    // Pilier 2 — Status & Staging
    cmd_get_status,
    cmd_stage_file,
    cmd_unstage_file,
    cmd_discard_changes,
    cmd_stage_hunk,
    cmd_stage_lines,
    // Pilier 2 — Commit
    cmd_create_commit,
    // Pilier 2 — Remotes
    cmd_fetch,
    cmd_pull,
    cmd_push,
    // Pilier 2 — Branches
    cmd_create_branch,
    cmd_delete_branch,
    cmd_rename_branch,
    cmd_checkout,
    cmd_merge,
    cmd_rebase,
    // Pilier 2 — Advanced ops
    cmd_cherry_pick,
    cmd_revert,
    cmd_reset,
    // Pilier 2 — Stash
    cmd_stash_create,
    cmd_stash_apply,
    cmd_stash_pop,
    cmd_stash_drop,
    // Pilier 2 — Tags
    cmd_create_tag,
    cmd_delete_tag,
    cmd_push_tags,
    // Pilier 2 — Diff & content
    cmd_get_diff,
    cmd_get_file_at_commit,
    // Pilier 2 — Reflog
    cmd_get_reflog,
    cmd_undo_last_operation,
]
```

- [ ] **Step 3: Full cargo build (not just check)**

```bash
~/.cargo/bin/cargo build --manifest-path src-tauri/Cargo.toml 2>&1 | grep -E "^error" | head -30
```

Expected: builds successfully (warnings OK, no errors).

- [ ] **Step 4: Run all Rust tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml 2>&1 | tail -30
```

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
rtk git add src-tauri/src/main.rs && rtk git commit -m "feat: register all 35 Tauri commands in main.rs"
```

---

## Task 14: Frontend deps + types.ts

**Files:**
- Modify: `package.json`
- Modify: `src/types.ts`

- [ ] **Step 1: Install CodeMirror 6 packages**

```bash
pnpm add @codemirror/state @codemirror/view @codemirror/language @codemirror/commands @codemirror/theme-one-dark
```

- [ ] **Step 2: Read current types.ts**

```bash
cat src/types.ts
```

- [ ] **Step 3: Add new TypeScript types to types.ts**

Append to `src/types.ts`:

```typescript
export type FileStatusKind =
  | 'Added'
  | 'Modified'
  | 'Deleted'
  | { Renamed: string }
  | { Copied: string }
  | 'Typechange'
  | 'Unknown';

export interface FileChange {
  path: string;
  status: FileStatusKind;
  additions: number;
  deletions: number;
}

export interface StatusInfo {
  staged: FileChange[];
  unstaged: FileChange[];
  untracked: string[];
}

export interface ConflictFile {
  path: string;
  ours: string;
  theirs: string;
  base: string | null;
}

export interface MergeResult {
  success: boolean;
  conflicts: ConflictFile[];
}

export interface RebaseResult {
  success: boolean;
  conflicts: ConflictFile[];
  current_commit: number | null;
  total_commits: number | null;
}

export interface ReflogEntry {
  sha: string;
  message: string;
  timestamp: number;
}

export interface HunkInfo {
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  lines: string[];
}

export type ResetMode = 'soft' | 'mixed' | 'hard';
```

- [ ] **Step 4: Commit**

```bash
rtk git add package.json pnpm-lock.yaml src/types.ts && rtk git commit -m "feat: CodeMirror 6 deps + frontend types"
```

---

## Task 15: Toast notification system

**Files:**
- Create: `src/components/Toast.tsx`

- [ ] **Step 1: Create Toast.tsx**

Create `src/components/Toast.tsx`:

```typescript
import { createSignal, For, Show } from 'solid-js';

export type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

const [toasts, setToasts] = createSignal<ToastItem[]>([]);
let nextId = 0;

export function showToast(message: string, kind: ToastKind = 'info') {
  const id = nextId++;
  setToasts((prev) => [...prev, { id, message, kind }]);
  setTimeout(() => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, 3500);
}

export function ToastContainer() {
  const kindClass = (kind: ToastKind) =>
    kind === 'success'
      ? 'bg-green-700 border-green-500'
      : kind === 'error'
      ? 'bg-red-800 border-red-500'
      : 'bg-gray-700 border-gray-500';

  return (
    <div class="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none">
      <For each={toasts()}>
        {(t) => (
          <div
            class={`px-4 py-2 rounded border text-sm text-white shadow-lg pointer-events-auto transition-all ${kindClass(t.kind)}`}
          >
            {t.message}
          </div>
        )}
      </For>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
rtk git add src/components/Toast.tsx && rtk git commit -m "feat: Toast notification system"
```

---

## Task 16: Diff.tsx with CodeMirror 6

**Files:**
- Rewrite: `src/components/Diff.tsx`

- [ ] **Step 1: Write Diff.tsx**

Replace the contents of `src/components/Diff.tsx` with:

```typescript
import { createSignal, Show, onMount, onCleanup, createEffect } from 'solid-js';
import { EditorState, Extension } from '@codemirror/state';
import {
  EditorView,
  lineNumbers,
  highlightActiveLine,
  Decoration,
  DecorationSet,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';
import { invoke } from '@tauri-apps/api/core';

// Decoration plugin: color diff lines
const diffDecorations = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.buildDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.buildDecorations(update.view);
      }
    }
    buildDecorations(view: EditorView): DecorationSet {
      const decorations: ReturnType<typeof Decoration.line>[] = [];
      for (const { from, to } of view.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = view.state.doc.lineAt(pos);
          const text = line.text;
          if (text.startsWith('+') && !text.startsWith('+++')) {
            decorations.push(
              Decoration.line({ class: 'cm-diff-add' }).range(line.from)
            );
          } else if (text.startsWith('-') && !text.startsWith('---')) {
            decorations.push(
              Decoration.line({ class: 'cm-diff-del' }).range(line.from)
            );
          } else if (text.startsWith('@@')) {
            decorations.push(
              Decoration.line({ class: 'cm-diff-hunk' }).range(line.from)
            );
          }
          pos = line.to + 1;
        }
      }
      return Decoration.set(decorations, true);
    }
  },
  { decorations: (v) => v.decorations }
);

const diffStyles = EditorView.theme({
  '.cm-diff-add': { backgroundColor: '#1a3a1a' },
  '.cm-diff-del': { backgroundColor: '#3a1a1a' },
  '.cm-diff-hunk': { backgroundColor: '#1a1a3a', color: '#7090c0' },
  '&': { height: '100%', fontSize: '12px', fontFamily: 'monospace' },
  '.cm-scroller': { overflow: 'auto' },
});

function makeEditorExtensions(): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLine(),
    syntaxHighlighting(defaultHighlightStyle),
    oneDark,
    diffDecorations,
    diffStyles,
    EditorView.editable.of(false),
    EditorView.lineWrapping,
  ];
}

export function Diff(props: {
  repoPath: string;
  selectedCommit: string | null;
}) {
  let containerRef: HTMLDivElement | undefined;
  let view: EditorView | undefined;

  const [mode, setMode] = createSignal<'inline' | 'side-by-side'>('inline');
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  onMount(() => {
    if (!containerRef) return;
    view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: makeEditorExtensions(),
      }),
      parent: containerRef,
    });
  });

  onCleanup(() => view?.destroy());

  const updateDoc = (content: string) => {
    view?.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: content },
    });
  };

  createEffect(async () => {
    const commit = props.selectedCommit;
    const repoPath = props.repoPath;
    if (!commit || !repoPath) {
      updateDoc('');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const diff = await invoke<string>('cmd_get_diff', {
        repo_path: repoPath,
        from_sha: `${commit}^`,
        to_sha: commit,
      });
      updateDoc(diff || '(empty diff)');
    } catch (e: any) {
      const msg = typeof e === 'string' ? e : e?.message ?? String(e);
      // Initial commit has no parent — fetch full tree diff
      if (msg.includes('object not found') || msg.includes('revparse')) {
        try {
          const diff = await invoke<string>('cmd_get_diff', {
            repo_path: repoPath,
            from_sha: '',
            to_sha: commit,
          });
          updateDoc(diff || '(empty diff)');
        } catch {
          setError('Could not load diff');
          updateDoc('');
        }
      } else {
        setError(msg);
        updateDoc('');
      }
    } finally {
      setLoading(false);
    }
  });

  return (
    <div class="flex-1 flex flex-col bg-gray-900 overflow-hidden">
      {/* Toolbar */}
      <div class="h-9 flex-shrink-0 bg-gray-950 border-b border-gray-700 px-3 flex items-center gap-2">
        <button
          class={`px-2 py-0.5 text-xs rounded ${mode() === 'inline' ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'}`}
          onClick={() => setMode('inline')}
        >
          Inline
        </button>
        <button
          class={`px-2 py-0.5 text-xs rounded ${mode() === 'side-by-side' ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300 hover:bg-gray-600'}`}
          onClick={() => setMode('side-by-side')}
        >
          Split
        </button>
        <Show when={loading()}>
          <span class="ml-auto text-xs text-gray-500">Loading…</span>
        </Show>
        <Show when={error()}>
          <span class="ml-auto text-xs text-red-400">{error()}</span>
        </Show>
      </div>

      {/* Editor */}
      <Show
        when={props.selectedCommit}
        fallback={
          <div class="flex-1 flex items-center justify-center text-gray-600 text-sm">
            Select a commit to view diff
          </div>
        }
      >
        <div class="flex-1 overflow-hidden" ref={containerRef} />
      </Show>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
rtk git add src/components/Diff.tsx && rtk git commit -m "feat: Diff.tsx with CodeMirror 6 diff viewer"
```

---

## Task 17: Staging.tsx

**Files:**
- Rewrite: `src/components/Staging.tsx`

- [ ] **Step 1: Write Staging.tsx**

Replace the contents of `src/components/Staging.tsx` with:

```typescript
import { createSignal, For, Show, createEffect } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { StatusInfo, FileChange, FileStatusKind } from '../types';
import { showToast } from './Toast';

function statusLabel(s: FileStatusKind): string {
  if (s === 'Added') return 'A';
  if (s === 'Modified') return 'M';
  if (s === 'Deleted') return 'D';
  if (typeof s === 'object' && 'Renamed' in s) return 'R';
  if (typeof s === 'object' && 'Copied' in s) return 'C';
  return '?';
}

function statusColor(s: FileStatusKind): string {
  if (s === 'Added') return 'text-green-400';
  if (s === 'Deleted') return 'text-red-400';
  if (typeof s === 'object' && 'Renamed' in s) return 'text-yellow-400';
  return 'text-blue-400';
}

export function Staging(props: {
  repoPath: string;
  onCommit?: () => void;
}) {
  const [status, setStatus] = createSignal<StatusInfo | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [commitMessage, setCommitMessage] = createSignal('');
  const [amend, setAmend] = createSignal(false);
  const [committing, setCommitting] = createSignal(false);

  const refresh = async () => {
    if (!props.repoPath) return;
    setLoading(true);
    try {
      const s = await invoke<StatusInfo>('cmd_get_status', { repo_path: props.repoPath });
      setStatus(s);
    } catch (e: any) {
      showToast(typeof e === 'string' ? e : String(e), 'error');
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    if (props.repoPath) refresh();
  });

  const stageFile = async (path: string) => {
    try {
      await invoke('cmd_stage_file', { repo_path: props.repoPath, path });
      await refresh();
    } catch (e: any) {
      showToast(String(e), 'error');
    }
  };

  const unstageFile = async (path: string) => {
    try {
      await invoke('cmd_unstage_file', { repo_path: props.repoPath, path });
      await refresh();
    } catch (e: any) {
      showToast(String(e), 'error');
    }
  };

  const stageAll = async () => {
    const u = status()?.unstaged ?? [];
    const t = status()?.untracked ?? [];
    for (const f of u) await stageFile(f.path);
    for (const p of t) await stageFile(p);
  };

  const discardFile = async (path: string) => {
    if (!confirm(`Discard changes to "${path}"? This cannot be undone.`)) return;
    try {
      await invoke('cmd_discard_changes', { repo_path: props.repoPath, path });
      await refresh();
      showToast(`Discarded ${path}`, 'info');
    } catch (e: any) {
      showToast(String(e), 'error');
    }
  };

  const handleCommit = async () => {
    if (!commitMessage().trim()) {
      showToast('Commit message is required', 'error');
      return;
    }
    if (!status()?.staged.length) {
      showToast('Nothing staged to commit', 'error');
      return;
    }
    setCommitting(true);
    try {
      const sha = await invoke<string>('cmd_create_commit', {
        repo_path: props.repoPath,
        message: commitMessage(),
        amend: amend(),
        sign: false,
      });
      showToast(`Committed ${sha.slice(0, 7)}`, 'success');
      setCommitMessage('');
      setAmend(false);
      await refresh();
      props.onCommit?.();
    } catch (e: any) {
      showToast(String(e), 'error');
    } finally {
      setCommitting(false);
    }
  };

  const FileRow = (p: { file: FileChange; staged: boolean }) => (
    <div class="text-xs px-2 py-1 flex items-center gap-1 hover:bg-gray-800 rounded group">
      <span class={`w-4 flex-shrink-0 font-bold ${statusColor(p.file.status)}`}>
        {statusLabel(p.file.status)}
      </span>
      <span class="flex-1 text-gray-300 truncate" title={p.file.path}>
        {p.file.path}
      </span>
      <Show when={p.staged}>
        <button
          class="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-red-400 px-1"
          title="Unstage"
          onClick={() => unstageFile(p.file.path)}
        >
          −
        </button>
      </Show>
      <Show when={!p.staged}>
        <button
          class="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-green-400 px-1"
          title="Stage"
          onClick={() => stageFile(p.file.path)}
        >
          +
        </button>
        <button
          class="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-red-400 px-1"
          title="Discard"
          onClick={() => discardFile(p.file.path)}
        >
          ✕
        </button>
      </Show>
    </div>
  );

  return (
    <div class="w-64 flex-shrink-0 bg-gray-900 border-l border-gray-700 flex flex-col text-sm">
      {/* Staged */}
      <div class="flex-1 overflow-auto border-b border-gray-700 min-h-0">
        <div class="flex items-center justify-between px-3 py-1.5 bg-gray-950">
          <span class="text-xs text-gray-400 uppercase font-semibold">
            Staged ({status()?.staged.length ?? 0})
          </span>
        </div>
        <Show when={loading()}>
          <div class="px-3 py-2 text-xs text-gray-500">Loading…</div>
        </Show>
        <For each={status()?.staged ?? []}>
          {(f) => <FileRow file={f} staged={true} />}
        </For>
      </div>

      {/* Unstaged */}
      <div class="flex-1 overflow-auto border-b border-gray-700 min-h-0">
        <div class="flex items-center justify-between px-3 py-1.5 bg-gray-950">
          <span class="text-xs text-gray-400 uppercase font-semibold">
            Unstaged ({(status()?.unstaged.length ?? 0) + (status()?.untracked.length ?? 0)})
          </span>
          <button
            class="text-xs text-blue-400 hover:text-blue-300"
            onClick={stageAll}
          >
            Stage all
          </button>
        </div>
        <For each={status()?.unstaged ?? []}>
          {(f) => <FileRow file={f} staged={false} />}
        </For>
        <For each={status()?.untracked ?? []}>
          {(p) => (
            <FileRow
              file={{ path: p, status: 'Added', additions: 0, deletions: 0 }}
              staged={false}
            />
          )}
        </For>
      </div>

      {/* Commit section */}
      <div class="p-3 flex flex-col gap-2">
        <textarea
          value={commitMessage()}
          onInput={(e) => setCommitMessage(e.currentTarget.value)}
          placeholder="Commit message…"
          class="w-full h-20 bg-gray-800 border border-gray-700 rounded p-2 text-xs text-white resize-none focus:outline-none focus:border-blue-500"
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 'Enter') handleCommit();
          }}
        />
        <label class="flex items-center gap-2 text-xs text-gray-400 cursor-pointer">
          <input
            type="checkbox"
            checked={amend()}
            onChange={(e) => setAmend(e.currentTarget.checked)}
            class="accent-blue-500"
          />
          Amend last commit
        </label>
        <button
          onClick={handleCommit}
          disabled={committing() || !commitMessage().trim()}
          class="w-full py-1.5 bg-blue-600 hover:bg-blue-500 disabled:bg-gray-700 disabled:text-gray-500 text-white text-xs rounded transition-colors"
        >
          {committing() ? 'Committing…' : amend() ? 'Amend Commit' : 'Commit'}
        </button>
        <p class="text-center text-gray-600 text-xs">Ctrl+Enter to commit</p>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
rtk git add src/components/Staging.tsx && rtk git commit -m "feat: Staging.tsx with full status + commit UI"
```

---

## Task 18: BranchOps.tsx

**Files:**
- Create: `src/components/BranchOps.tsx`

- [ ] **Step 1: Create BranchOps.tsx**

Create `src/components/BranchOps.tsx`:

```typescript
import { createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from './Toast';

type ModalKind = 'create' | 'delete' | 'rename' | 'checkout' | null;

export function BranchOps(props: {
  repoPath: string;
  currentBranch: string;
  onDone: () => void;
}) {
  const [modal, setModal] = createSignal<ModalKind>(null);
  const [input, setInput] = createSignal('');
  const [input2, setInput2] = createSignal(''); // for rename new name
  const [force, setForce] = createSignal(false);
  const [loading, setLoading] = createSignal(false);

  const close = () => {
    setModal(null);
    setInput('');
    setInput2('');
    setForce(false);
  };

  const run = async (cmd: string, args: Record<string, unknown>, successMsg: string) => {
    setLoading(true);
    try {
      await invoke(cmd, args);
      showToast(successMsg, 'success');
      props.onDone();
      close();
    } catch (e: any) {
      showToast(String(e), 'error');
    } finally {
      setLoading(false);
    }
  };

  const actions: Array<{ label: string; kind: ModalKind; color: string }> = [
    { label: 'New branch', kind: 'create', color: 'text-green-400' },
    { label: 'Checkout', kind: 'checkout', color: 'text-blue-400' },
    { label: 'Rename', kind: 'rename', color: 'text-yellow-400' },
    { label: 'Delete', kind: 'delete', color: 'text-red-400' },
  ];

  return (
    <>
      <div class="flex gap-1">
        {actions.map((a) => (
          <button
            class={`text-xs px-2 py-1 rounded bg-gray-800 hover:bg-gray-700 ${a.color}`}
            onClick={() => { setInput(props.currentBranch); setModal(a.kind); }}
          >
            {a.label}
          </button>
        ))}
      </div>

      <Show when={modal()}>
        <div class="fixed inset-0 bg-black/60 flex items-center justify-center z-40" onClick={close}>
          <div
            class="bg-gray-900 border border-gray-700 rounded-lg p-5 w-80 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 class="text-sm font-semibold text-white mb-4 capitalize">{modal()} branch</h3>

            <Show when={modal() === 'create'}>
              <input
                autofocus
                placeholder="New branch name"
                value={input()}
                onInput={(e) => setInput(e.currentTarget.value)}
                class="w-full bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm text-white mb-3 focus:outline-none focus:border-blue-500"
              />
              <button
                class="w-full py-1.5 bg-green-700 hover:bg-green-600 text-white text-sm rounded"
                disabled={loading() || !input().trim()}
                onClick={() => run('cmd_create_branch', { repo_path: props.repoPath, name: input(), from_sha: null }, `Created branch "${input()}"`)
                }
              >
                {loading() ? 'Creating…' : 'Create'}
              </button>
            </Show>

            <Show when={modal() === 'checkout'}>
              <input
                autofocus
                placeholder="Branch or commit ref"
                value={input()}
                onInput={(e) => setInput(e.currentTarget.value)}
                class="w-full bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm text-white mb-3 focus:outline-none focus:border-blue-500"
              />
              <button
                class="w-full py-1.5 bg-blue-700 hover:bg-blue-600 text-white text-sm rounded"
                disabled={loading() || !input().trim()}
                onClick={() => run('cmd_checkout', { repo_path: props.repoPath, ref_name: input() }, `Checked out "${input()}"`)
                }
              >
                {loading() ? 'Checking out…' : 'Checkout'}
              </button>
            </Show>

            <Show when={modal() === 'rename'}>
              <input
                placeholder="Current name"
                value={input()}
                onInput={(e) => setInput(e.currentTarget.value)}
                class="w-full bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm text-white mb-2 focus:outline-none focus:border-blue-500"
              />
              <input
                autofocus
                placeholder="New name"
                value={input2()}
                onInput={(e) => setInput2(e.currentTarget.value)}
                class="w-full bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm text-white mb-3 focus:outline-none focus:border-blue-500"
              />
              <button
                class="w-full py-1.5 bg-yellow-700 hover:bg-yellow-600 text-white text-sm rounded"
                disabled={loading() || !input().trim() || !input2().trim()}
                onClick={() => run('cmd_rename_branch', { repo_path: props.repoPath, old_name: input(), new_name: input2() }, `Renamed to "${input2()}"`)
                }
              >
                {loading() ? 'Renaming…' : 'Rename'}
              </button>
            </Show>

            <Show when={modal() === 'delete'}>
              <input
                autofocus
                placeholder="Branch to delete"
                value={input()}
                onInput={(e) => setInput(e.currentTarget.value)}
                class="w-full bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm text-white mb-2 focus:outline-none focus:border-blue-500"
              />
              <label class="flex items-center gap-2 text-xs text-gray-400 mb-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={force()}
                  onChange={(e) => setForce(e.currentTarget.checked)}
                  class="accent-red-500"
                />
                Force delete (unmerged branch)
              </label>
              <button
                class="w-full py-1.5 bg-red-700 hover:bg-red-600 text-white text-sm rounded"
                disabled={loading() || !input().trim()}
                onClick={() => run('cmd_delete_branch', { repo_path: props.repoPath, name: input(), force: force() }, `Deleted branch "${input()}"`)
                }
              >
                {loading() ? 'Deleting…' : 'Delete'}
              </button>
            </Show>

            <button
              class="mt-3 w-full py-1 text-xs text-gray-500 hover:text-gray-300"
              onClick={close}
            >
              Cancel
            </button>
          </div>
        </div>
      </Show>
    </>
  );
}
```

- [ ] **Step 2: Commit**

```bash
rtk git add src/components/BranchOps.tsx && rtk git commit -m "feat: BranchOps.tsx modal UI"
```

---

## Task 19: App.tsx integration

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: Read current App.tsx in full**

```bash
cat src/App.tsx
```

- [ ] **Step 2: Update App.tsx**

Rewrite `src/App.tsx` to wire all new components. The key changes:
1. Track `selectedCommit` from Graph click
2. Pass `selectedCommit` + `repoPath` to `Diff`
3. Add `Staging` panel on the right
4. Add `ToastContainer`
5. Add `BranchOps` in the top bar
6. Add fetch/pull/push buttons to toolbar

```typescript
import { createSignal, Show } from 'solid-js';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { RepoInfo } from './types';
import { Graph } from './components/Graph';
import { Sidebar } from './components/Sidebar';
import { CommitDetails } from './components/CommitDetails';
import { Diff } from './components/Diff';
import { Staging } from './components/Staging';
import { BranchOps } from './components/BranchOps';
import { ToastContainer, showToast } from './components/Toast';

export default function App() {
  const [repoPath, setRepoPath] = createSignal('');
  const [repoInfo, setRepoInfo] = createSignal<RepoInfo | null>(null);
  const [selectedCommit, setSelectedCommit] = createSignal<string | null>(null);
  const [error, setError] = createSignal('');
  const [activePanel, setActivePanel] = createSignal<'diff' | 'staging'>('diff');
  const [graphRefreshKey, setGraphRefreshKey] = createSignal(0);

  const openRepo = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (!selected || typeof selected !== 'string') return;
    setError('');
    try {
      const info = await invoke<RepoInfo>('cmd_open_repo', { path: selected });
      setRepoPath(selected);
      setRepoInfo(info);
      setSelectedCommit(null);
    } catch (e: any) {
      setError(typeof e === 'string' ? e : String(e));
    }
  };

  const refreshGraph = () => setGraphRefreshKey((k) => k + 1);

  const doFetch = async () => {
    if (!repoPath()) return;
    try {
      await invoke('cmd_fetch', { repo_path: repoPath(), remote: null });
      showToast('Fetch complete', 'success');
      refreshGraph();
    } catch (e: any) { showToast(String(e), 'error'); }
  };

  const doPull = async () => {
    if (!repoPath()) return;
    try {
      await invoke('cmd_pull', { repo_path: repoPath(), remote: null, rebase: false });
      showToast('Pull complete', 'success');
      refreshGraph();
    } catch (e: any) { showToast(String(e), 'error'); }
  };

  const doPush = async () => {
    if (!repoPath()) return;
    try {
      await invoke('cmd_push', { repo_path: repoPath(), remote: null, branch: null, force: false });
      showToast('Push complete', 'success');
    } catch (e: any) { showToast(String(e), 'error'); }
  };

  return (
    <div class="flex flex-col h-screen bg-gray-900 text-white select-none overflow-hidden">
      {/* Top bar */}
      <div class="h-11 flex-shrink-0 bg-gray-950 border-b border-gray-700 flex items-center gap-2 px-3">
        <button
          class="px-3 py-1 text-xs bg-gray-800 hover:bg-gray-700 rounded text-gray-200"
          onClick={openRepo}
        >
          Open Repo
        </button>

        <Show when={repoInfo()}>
          <span class="text-gray-400 text-xs truncate max-w-48">{repoPath()}</span>
          <span class="text-xs text-blue-400 ml-1">({repoInfo()?.head_branch ?? ''})</span>

          <div class="ml-2">
            <BranchOps
              repoPath={repoPath()}
              currentBranch={repoInfo()?.head_branch ?? ''}
              onDone={refreshGraph}
            />
          </div>

          <div class="ml-auto flex gap-1">
            <button class="text-xs px-2 py-1 rounded bg-gray-800 hover:bg-gray-700 text-gray-300" onClick={doFetch}>Fetch</button>
            <button class="text-xs px-2 py-1 rounded bg-gray-800 hover:bg-gray-700 text-gray-300" onClick={doPull}>Pull</button>
            <button class="text-xs px-2 py-1 rounded bg-blue-700 hover:bg-blue-600 text-white" onClick={doPush}>Push</button>
          </div>
        </Show>

        <Show when={error()}>
          <span class="text-red-400 text-xs ml-2">{error()}</span>
        </Show>
      </div>

      <Show
        when={repoInfo()}
        fallback={
          <div class="flex-1 flex items-center justify-center text-gray-600 text-sm">
            Open a Git repository to get started
          </div>
        }
      >
        <div class="flex flex-1 overflow-hidden">
          {/* Left: Sidebar */}
          <Sidebar repoPath={repoPath()} />

          {/* Center: Graph + bottom panels */}
          <div class="flex flex-col flex-1 overflow-hidden">
            {/* Graph */}
            <div class="flex-1 overflow-hidden">
              <Graph
                repoPath={repoPath()}
                refreshKey={graphRefreshKey()}
                onSelectCommit={(sha) => setSelectedCommit(sha)}
              />
            </div>

            {/* Bottom panel tabs */}
            <div class="h-8 flex-shrink-0 bg-gray-950 border-t border-gray-700 flex items-center px-3 gap-2">
              <button
                class={`text-xs px-3 py-1 rounded ${activePanel() === 'diff' ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-gray-200'}`}
                onClick={() => setActivePanel('diff')}
              >
                Diff
              </button>
              <button
                class={`text-xs px-3 py-1 rounded ${activePanel() === 'staging' ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-gray-200'}`}
                onClick={() => setActivePanel('staging')}
              >
                Staging
              </button>
            </div>

            {/* Bottom: Diff or Staging */}
            <div class="h-72 flex-shrink-0 border-t border-gray-700 overflow-hidden">
              <Show when={activePanel() === 'diff'}>
                <Diff repoPath={repoPath()} selectedCommit={selectedCommit()} />
              </Show>
              <Show when={activePanel() === 'staging'}>
                <Staging repoPath={repoPath()} onCommit={refreshGraph} />
              </Show>
            </div>
          </div>

          {/* Right: Commit details */}
          <CommitDetails repoPath={repoPath()} commitSha={selectedCommit()} />
        </div>
      </Show>

      <ToastContainer />
    </div>
  );
}
```

> **Note:** The `Graph` component must accept an `onSelectCommit` prop and a `refreshKey` prop. Check `src/components/Graph.tsx` and add these props if missing.

- [ ] **Step 3: Update Graph.tsx to accept onSelectCommit and refreshKey props**

Read `src/components/Graph.tsx`. Find the component signature and add:

```typescript
// In Graph.tsx props interface, add:
onSelectCommit?: (sha: string) => void;
refreshKey?: number; // changing this value triggers a reload

// In Graph.tsx, trigger reload when refreshKey changes:
createEffect(() => {
  if (props.refreshKey !== undefined) {
    // force reload graph data
    loadGraph();
  }
});

// When a commit is clicked on the canvas, call:
props.onSelectCommit?.(clickedSha);
```

- [ ] **Step 4: TypeScript check**

```bash
rtk pnpm tsc --noEmit 2>&1 | head -30
```

Fix any type errors before proceeding.

- [ ] **Step 5: Commit**

```bash
rtk git add src/App.tsx src/components/Graph.tsx && rtk git commit -m "feat: App.tsx integration — Diff, Staging, BranchOps, Toast wired"
```

---

## Task 20: Final build verification + full test run

- [ ] **Step 1: Run all Rust tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml 2>&1 | tail -30
```

Expected: all pass, no failures.

- [ ] **Step 2: TypeScript type check**

```bash
rtk pnpm tsc --noEmit 2>&1 | head -40
```

Expected: no errors.

- [ ] **Step 3: Dev build smoke test**

```bash
rtk pnpm tauri dev
```

Open a local git repository. Verify:
- Graph renders commits
- Clicking a commit loads the diff in the Diff panel
- Staging tab shows staged/unstaged files
- Branch ops buttons open modals
- Fetch/Pull/Push buttons appear in toolbar

- [ ] **Step 4: Final commit**

```bash
rtk git add -A && rtk git commit -m "feat: Pilier 2 — Operations & Diff complete"
rtk git push
```

---

## Self-Review Checklist

**Spec coverage:**
- [x] Stage/unstage per file — Task 3
- [x] Stage per hunk — Task 4
- [x] Stage per line — Task 4
- [x] Commit (amend, sign stub) — Task 5
- [x] Push/pull/fetch with SSH/HTTPS auth — Tasks 11
- [x] Create/delete/rename branch — Task 6
- [x] Checkout — Task 6
- [x] Merge — Task 7
- [x] Rebase — Task 7
- [x] Cherry-pick — Task 8
- [x] Revert — Task 8
- [x] Reset soft/mixed/hard — Task 8
- [x] Stash create/apply/pop/drop — Task 9
- [x] Tag create/delete/push — Task 10
- [x] Diff viewer (CodeMirror 6) — Task 16
- [x] Reflog — Task 10
- [x] Undo last operation — Task 10
- [x] Error handling / toasts — Task 15
- [x] Confirmation dialogs for destructive ops — Task 17 (discard_changes in Staging)
- [ ] Submodules init/update/sync — **NOT IN PLAN** (deferred; not in core git2 ops, low priority for v1)
- [ ] Git LFS basic — **NOT IN PLAN** (deferred; requires separate tooling, out of scope for v1)
- [ ] Drag & drop branches on graph — **NOT IN PLAN** (deferred; complex canvas interaction for v1)
- [ ] Side-by-side diff mode — **PARTIAL** (mode button exists, full side-by-side requires two editors, deferred to Diff polish task)
