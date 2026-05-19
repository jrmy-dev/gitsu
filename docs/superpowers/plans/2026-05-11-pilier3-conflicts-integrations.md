# Gitsu Pilier 3 — Conflicts & Integrations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement 3-way conflict resolution with accept-ours/theirs/both UI, Git profile management (multi-identity), and GitHub/GitLab/Bitbucket integrations via Personal Access Tokens for PR listing, PR creation, CI status display, and issue link parsing.

**Architecture:** Conflict resolution extends `GitEngine` via `conflicts.rs` in the `git` module. Provider integrations live in a new `providers` module using `reqwest`. PAT tokens are stored in the OS keyring (already available via `keyring` crate). No OAuth redirect flow in v1 — users paste their PAT into ProviderSettings UI. Git profiles stored as JSON in `~/.gitsu/profiles.json`, applied via `git config --local`.

**Tech Stack:** Rust + git2 (conflicts), reqwest (REST APIs), keyring (token storage), std::process::Command (abort_merge/rebase), SolidJS (ConflictResolver, PRPanel, ProviderSettings, GitProfileManager, issueLinks util)

---

## File Map

### New Rust files
| File | Responsibility |
|------|---------------|
| `src-tauri/src/git/conflicts.rs` | `impl GitEngine` block: conflict detection, resolution, merge/rebase control |
| `src-tauri/src/git/profiles.rs` | `GitProfile` CRUD using `~/.gitsu/profiles.json` |
| `src-tauri/src/providers/mod.rs` | Module entry + keyring token helpers |
| `src-tauri/src/providers/types.rs` | `ProviderType`, `User`, `Repo`, `PR`, `CommitStatus`, etc. |
| `src-tauri/src/providers/github.rs` | GitHub REST API v3 (`get_user`, `list_prs`, `create_pr`, `get_commit_status`) |
| `src-tauri/src/providers/gitlab.rs` | GitLab REST API v4 |
| `src-tauri/src/providers/bitbucket.rs` | Bitbucket REST API 2.0 |

### Modified Rust files
| File | Changes |
|------|---------|
| `src-tauri/src/git/types.rs` | Add `ConflictDetails`, `ConflictStrategy` |
| `src-tauri/src/git/mod.rs` | `pub mod conflicts; pub mod profiles;` + re-exports |
| `src-tauri/src/commands/mod.rs` | Add 14 new commands (conflicts + profiles + providers) |
| `src-tauri/src/main.rs` | `mod providers;` + register all new commands |
| `src-tauri/Cargo.toml` | Add `reqwest` |

### New SolidJS files
| File | Responsibility |
|------|---------------|
| `src/components/ConflictResolver.tsx` | 3-way diff viewer + accept-ours/theirs/both buttons |
| `src/components/ProviderSettings.tsx` | PAT token input per provider + save/logout |
| `src/components/PRPanel.tsx` | PR list + detail panel |
| `src/components/GitProfileManager.tsx` | Profile list, create/edit, apply to current repo |
| `src/utils/issueLinks.ts` | `parseIssueLinks(message)` pure function |

### Modified SolidJS files
| File | Changes |
|------|---------|
| `src/types.ts` | Add `ConflictDetails`, `ConflictStrategy`, `GitProfile`, provider types |
| `src/components/modals/CommitDetails.tsx` | CI status badges + clickable issue links |
| `src/App.tsx` | Merge-state banner with ConflictResolver; sidebar tab for PRPanel |

---

## Tasks

### Task 1: Add Pillar 3 types to types.rs and types.ts

**Files:**
- Modify: `src-tauri/src/git/types.rs`
- Modify: `src/types.ts`

- [ ] **Step 1: Add ConflictDetails and ConflictStrategy to types.rs**

Open `src-tauri/src/git/types.rs`. After the existing `ConflictFile` struct (around line 46), add:

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictDetails {
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
    pub current: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ConflictStrategy {
    Ours,
    Theirs,
    Both,
    Manual(String),
}
```

- [ ] **Step 2: Add provider and profile types to types.ts**

Append to `src/types.ts`:

```typescript
export interface ConflictDetails {
  ours: string;
  theirs: string;
  base: string | null;
  current: string;
}

export type ConflictStrategy = 'ours' | 'theirs' | 'both';

export interface GitProfile {
  id: string;
  name: string;
  email: string;
  sign_with_gpg: boolean;
  gpg_key_id: string | null;
}

export type ProviderKind = 'github' | 'gitlab' | 'bitbucket';

export interface ProviderUser {
  id: string;
  login: string;
  name: string | null;
  avatar_url: string | null;
  provider: ProviderKind;
}

export type PRState = 'Open' | 'Closed' | 'Merged' | 'Draft';

export interface PR {
  id: string;
  number: number;
  title: string;
  description: string | null;
  state: PRState;
  author: string;
  head_branch: string;
  base_branch: string;
  url: string;
  created_at: number;
  updated_at: number;
}

export interface CreatePRData {
  title: string;
  description: string | null;
  head: string;
  base: string;
}

export type StatusState = 'Success' | 'Failure' | 'Pending' | 'Unknown';

export interface StatusContext {
  context: string;
  state: StatusState;
  description: string | null;
  target_url: string | null;
}

export interface CommitStatus {
  state: StatusState;
  description: string | null;
  contexts: StatusContext[];
}

export interface IssueLink {
  type: 'github' | 'jira' | 'gitlab';
  id: string;
  raw: string;
}
```

- [ ] **Step 3: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: no errors (warnings OK)

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/git/types.rs src/types.ts
git commit -m "feat(pilier3): add ConflictDetails, ConflictStrategy, provider and profile types"
```

---

### Task 2: Conflict resolution engine

**Files:**
- Create: `src-tauri/src/git/conflicts.rs`
- Modify: `src-tauri/src/git/mod.rs`

- [ ] **Step 1: Create src-tauri/src/git/conflicts.rs**

```rust
use std::path::Path;
use git2::{IndexConflict, Repository};
use crate::git::types::{ConflictDetails, ConflictFile, ConflictStrategy, GitError, GitResult};
use crate::git::engine::GitEngine;

impl GitEngine {
    pub fn get_conflicts(repo_path: &str) -> GitResult<Vec<ConflictFile>> {
        let repo = Repository::open(repo_path)?;
        let index = repo.index()?;
        let mut conflicts = Vec::new();
        for conflict in index.conflicts()? {
            let conflict: IndexConflict = conflict?;
            let path = conflict
                .our.as_ref()
                .or(conflict.their.as_ref())
                .or(conflict.ancestor.as_ref())
                .map(|e| String::from_utf8_lossy(&e.path).into_owned())
                .unwrap_or_default();
            let ours = blob_content(&repo, conflict.our.as_ref())?.unwrap_or_default();
            let theirs = blob_content(&repo, conflict.their.as_ref())?.unwrap_or_default();
            let base = conflict.ancestor.as_ref()
                .map(|e| blob_content(&repo, Some(e)))
                .transpose()?
                .flatten();
            conflicts.push(ConflictFile { path, ours, theirs, base });
        }
        Ok(conflicts)
    }

    pub fn get_conflict_details(repo_path: &str, path: &str) -> GitResult<ConflictDetails> {
        let repo = Repository::open(repo_path)?;
        let index = repo.index()?;
        let mut ours = String::new();
        let mut theirs = String::new();
        let mut base = None;
        for conflict in index.conflicts()? {
            let conflict: IndexConflict = conflict?;
            let cpath = conflict
                .our.as_ref()
                .or(conflict.their.as_ref())
                .or(conflict.ancestor.as_ref())
                .map(|e| String::from_utf8_lossy(&e.path).into_owned())
                .unwrap_or_default();
            if cpath == path {
                ours = blob_content(&repo, conflict.our.as_ref())?.unwrap_or_default();
                theirs = blob_content(&repo, conflict.their.as_ref())?.unwrap_or_default();
                base = conflict.ancestor.as_ref()
                    .map(|e| blob_content(&repo, Some(e)))
                    .transpose()?
                    .flatten();
                break;
            }
        }
        let current = std::fs::read_to_string(Path::new(repo_path).join(path))
            .map_err(GitError::Io)?;
        Ok(ConflictDetails { ours, theirs, base, current })
    }

    pub fn is_in_merge_state(repo_path: &str) -> GitResult<bool> {
        let repo = Repository::open(repo_path)?;
        Ok(matches!(
            repo.state(),
            git2::RepositoryState::Merge
                | git2::RepositoryState::RebaseMerge
                | git2::RepositoryState::RebaseInteractive
        ))
    }

    pub fn get_merge_head(repo_path: &str) -> GitResult<Option<String>> {
        let merge_head = Path::new(repo_path).join(".git").join("MERGE_HEAD");
        if merge_head.exists() {
            let sha = std::fs::read_to_string(&merge_head)
                .map_err(GitError::Io)?
                .trim()
                .to_string();
            Ok(Some(sha))
        } else {
            Ok(None)
        }
    }

    pub fn resolve_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        let details = Self::get_conflict_details(repo_path, path)?;
        let content = match strategy {
            ConflictStrategy::Ours => details.ours,
            ConflictStrategy::Theirs => details.theirs,
            ConflictStrategy::Both => format!("{}\n{}", details.ours, details.theirs),
            ConflictStrategy::Manual(c) => c,
        };
        std::fs::write(Path::new(repo_path).join(path), &content)
            .map_err(GitError::Io)?;
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.add_path(Path::new(path))?;
        index.write()?;
        Ok(())
    }

    pub fn mark_resolved(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.add_path(Path::new(path))?;
        index.write()?;
        Ok(())
    }

    pub fn abort_merge(repo_path: &str) -> GitResult<()> {
        git_cmd(repo_path, &["merge", "--abort"])
    }

    pub fn complete_merge(repo_path: &str, message: Option<&str>) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        let tree_oid = index.write_tree()?;
        let tree = repo.find_tree(tree_oid)?;
        let sig = repo.signature()?;
        let head = repo.head()?.peel_to_commit()?;
        let merge_head_path = Path::new(repo_path).join(".git").join("MERGE_HEAD");
        let merge_sha = std::fs::read_to_string(&merge_head_path)
            .map_err(GitError::Io)?;
        let merge_oid = git2::Oid::from_str(merge_sha.trim())
            .map_err(|e| GitError::Git(e.message().to_string()))?;
        let merge_commit = repo.find_commit(merge_oid)?;
        let msg = message.unwrap_or("Merge branch");
        let oid = repo.commit(Some("HEAD"), &sig, &sig, msg, &tree, &[&head, &merge_commit])?;
        Ok(oid.to_string())
    }

    pub fn resolve_rebase_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        Self::resolve_conflict(repo_path, path, strategy)
    }

    pub fn continue_rebase(repo_path: &str) -> GitResult<()> {
        git_cmd(repo_path, &["rebase", "--continue"])
    }

    pub fn abort_rebase(repo_path: &str) -> GitResult<()> {
        git_cmd(repo_path, &["rebase", "--abort"])
    }
}

fn blob_content(repo: &Repository, entry: Option<&git2::IndexEntry>) -> GitResult<Option<String>> {
    match entry {
        None => Ok(None),
        Some(e) => {
            if e.id.is_zero() {
                return Ok(None);
            }
            let blob = repo.find_blob(e.id)?;
            Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
        }
    }
}

fn git_cmd(repo_path: &str, args: &[&str]) -> GitResult<()> {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(repo_path)
        .output()
        .map_err(GitError::Io)?;
    if !out.status.success() {
        return Err(GitError::Git(String::from_utf8_lossy(&out.stderr).into_owned()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tempfile::TempDir;

    fn setup_conflict_repo() -> TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap();
        Command::new("git").args(["init", "--initial-branch=main"]).current_dir(p).output().unwrap();
        Command::new("git").args(["config", "user.email", "test@test.com"]).current_dir(p).output().unwrap();
        Command::new("git").args(["config", "user.name", "Test"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/file.txt", p), "base\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "base"]).current_dir(p).output().unwrap();
        // branch-a: "ours content"
        Command::new("git").args(["checkout", "-b", "branch-a"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/file.txt", p), "ours content\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "branch-a"]).current_dir(p).output().unwrap();
        // main: "theirs content"
        Command::new("git").args(["checkout", "main"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/file.txt", p), "theirs content\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "main"]).current_dir(p).output().unwrap();
        // merge → conflict
        Command::new("git").args(["merge", "branch-a"]).current_dir(p).output().unwrap();
        dir
    }

    #[test]
    fn test_is_in_merge_state() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        assert!(GitEngine::is_in_merge_state(p).unwrap());
    }

    #[test]
    fn test_get_conflicts_lists_file() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let conflicts = GitEngine::get_conflicts(p).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].path, "file.txt");
    }

    #[test]
    fn test_get_conflict_details_has_content() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        assert!(!d.ours.is_empty());
        assert!(!d.theirs.is_empty());
        assert!(d.current.contains("<<<<<<<"), "conflict markers must be in current");
    }

    #[test]
    fn test_resolve_conflict_ours() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        let expected = d.ours.clone();
        GitEngine::resolve_conflict(p, "file.txt", ConflictStrategy::Ours).unwrap();
        let written = std::fs::read_to_string(format!("{}/file.txt", p)).unwrap();
        assert_eq!(written, expected);
    }

    #[test]
    fn test_resolve_conflict_theirs() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        let expected = d.theirs.clone();
        GitEngine::resolve_conflict(p, "file.txt", ConflictStrategy::Theirs).unwrap();
        let written = std::fs::read_to_string(format!("{}/file.txt", p)).unwrap();
        assert_eq!(written, expected);
    }

    #[test]
    fn test_abort_merge_clears_state() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        assert!(GitEngine::is_in_merge_state(p).unwrap());
        GitEngine::abort_merge(p).unwrap();
        assert!(!GitEngine::is_in_merge_state(p).unwrap());
    }
}
```

- [ ] **Step 2: Add pub mod conflicts to mod.rs**

Edit `src-tauri/src/git/mod.rs`:

```rust
pub mod auth;
pub mod cache;
pub mod conflicts;
pub mod engine;
pub mod layout;
pub mod types;

pub use engine::GitEngine;
pub use layout::layout_dag;
pub use types::*;
```

- [ ] **Step 3: Run tests**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml -- conflicts 2>&1
```

Expected: 6 tests pass (`test_is_in_merge_state`, `test_get_conflicts_lists_file`, `test_get_conflict_details_has_content`, `test_resolve_conflict_ours`, `test_resolve_conflict_theirs`, `test_abort_merge_clears_state`)

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/git/conflicts.rs src-tauri/src/git/mod.rs
git commit -m "feat(pilier3): conflict resolution engine with 6 passing tests"
```

---

### Task 3: Conflict Tauri commands

**Files:**
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/main.rs`

- [ ] **Step 1: Append conflict commands to commands/mod.rs**

Append to the bottom of `src-tauri/src/commands/mod.rs`:

```rust
// ── Pilier 3 — Conflicts ──────────────────────────────────

#[tauri::command]
pub async fn cmd_get_conflicts(repo_path: String) -> Result<Vec<ConflictFile>, String> {
    GitEngine::get_conflicts(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_conflict_details(repo_path: String, path: String) -> Result<ConflictDetails, String> {
    GitEngine::get_conflict_details(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_resolve_conflict(repo_path: String, path: String, strategy: String) -> Result<(), String> {
    use crate::git::ConflictStrategy;
    let s = match strategy.as_str() {
        "ours"   => ConflictStrategy::Ours,
        "theirs" => ConflictStrategy::Theirs,
        "both"   => ConflictStrategy::Both,
        manual   => ConflictStrategy::Manual(manual.to_string()),
    };
    GitEngine::resolve_conflict(&repo_path, &path, s).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_mark_conflict_resolved(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::mark_resolved(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_complete_merge(repo_path: String, message: Option<String>) -> Result<String, String> {
    GitEngine::complete_merge(&repo_path, message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_abort_merge(repo_path: String) -> Result<(), String> {
    GitEngine::abort_merge(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_continue_rebase(repo_path: String) -> Result<(), String> {
    GitEngine::continue_rebase(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_abort_rebase(repo_path: String) -> Result<(), String> {
    GitEngine::abort_rebase(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_is_in_merge_state(repo_path: String) -> Result<bool, String> {
    GitEngine::is_in_merge_state(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_merge_head(repo_path: String) -> Result<Option<String>, String> {
    GitEngine::get_merge_head(&repo_path).map_err(|e| e.to_string())
}
```

- [ ] **Step 2: Register conflict commands in main.rs**

In `src-tauri/src/main.rs`, add to the `generate_handler!` list after `cmd_undo_last_operation`:

```rust
            // Pilier 3 — Conflicts
            cmd_get_conflicts,
            cmd_get_conflict_details,
            cmd_resolve_conflict,
            cmd_mark_conflict_resolved,
            cmd_complete_merge,
            cmd_abort_merge,
            cmd_continue_rebase,
            cmd_abort_rebase,
            cmd_is_in_merge_state,
            cmd_get_merge_head,
```

- [ ] **Step 3: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: no errors

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/commands/mod.rs src-tauri/src/main.rs
git commit -m "feat(pilier3): register conflict resolution Tauri commands"
```

---

### Task 4: Git profiles module (Rust)

**Files:**
- Create: `src-tauri/src/git/profiles.rs`
- Modify: `src-tauri/src/git/mod.rs`

- [ ] **Step 1: Create src-tauri/src/git/profiles.rs**

```rust
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use crate::git::types::{GitError, GitResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitProfile {
    pub id: String,
    pub name: String,
    pub email: String,
    pub sign_with_gpg: bool,
    pub gpg_key_id: Option<String>,
}

fn profiles_path() -> PathBuf {
    let mut p = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    p.push(".gitsu");
    p.push("profiles.json");
    p
}

pub fn get_profiles() -> GitResult<Vec<GitProfile>> {
    let path = profiles_path();
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content = std::fs::read_to_string(&path).map_err(GitError::Io)?;
    serde_json::from_str(&content).map_err(|e| GitError::Git(e.to_string()))
}

pub fn save_profile(profile: GitProfile) -> GitResult<()> {
    let mut profiles = get_profiles()?;
    if let Some(existing) = profiles.iter_mut().find(|p| p.id == profile.id) {
        *existing = profile;
    } else {
        profiles.push(profile);
    }
    write_profiles(&profiles)
}

pub fn delete_profile(id: &str) -> GitResult<()> {
    let mut profiles = get_profiles()?;
    profiles.retain(|p| p.id != id);
    write_profiles(&profiles)
}

pub fn apply_profile(repo_path: &str, profile_id: &str) -> GitResult<()> {
    let profiles = get_profiles()?;
    let profile = profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| GitError::Git(format!("Profile '{}' not found", profile_id)))?;
    run_git_config(repo_path, "user.name", &profile.name)?;
    run_git_config(repo_path, "user.email", &profile.email)?;
    if profile.sign_with_gpg {
        run_git_config(repo_path, "commit.gpgsign", "true")?;
        if let Some(key) = &profile.gpg_key_id {
            run_git_config(repo_path, "user.signingkey", key)?;
        }
    } else {
        run_git_config(repo_path, "commit.gpgsign", "false")?;
    }
    Ok(())
}

fn run_git_config(repo_path: &str, key: &str, value: &str) -> GitResult<()> {
    let out = std::process::Command::new("git")
        .args(["config", "--local", key, value])
        .current_dir(repo_path)
        .output()
        .map_err(GitError::Io)?;
    if !out.status.success() {
        return Err(GitError::Git(
            String::from_utf8_lossy(&out.stderr).into_owned(),
        ));
    }
    Ok(())
}

fn write_profiles(profiles: &[GitProfile]) -> GitResult<()> {
    let path = profiles_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(GitError::Io)?;
    }
    let content = serde_json::to_string_pretty(profiles)
        .map_err(|e| GitError::Git(e.to_string()))?;
    std::fs::write(&path, content).map_err(GitError::Io)
}
```

- [ ] **Step 2: Export profiles from mod.rs**

Edit `src-tauri/src/git/mod.rs`:

```rust
pub mod auth;
pub mod cache;
pub mod conflicts;
pub mod engine;
pub mod layout;
pub mod profiles;
pub mod types;

pub use engine::GitEngine;
pub use layout::layout_dag;
pub use profiles::{apply_profile, delete_profile, get_profiles, save_profile, GitProfile};
pub use types::*;
```

- [ ] **Step 3: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: no errors

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/git/profiles.rs src-tauri/src/git/mod.rs
git commit -m "feat(pilier3): add GitProfile CRUD module"
```

---

### Task 5: Git profiles Tauri commands

**Files:**
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/main.rs`

- [ ] **Step 1: Append profile commands to commands/mod.rs**

```rust
// ── Pilier 3 — Git Profiles ───────────────────────────────
use crate::git::{GitProfile, get_profiles, save_profile, delete_profile, apply_profile};

#[tauri::command]
pub async fn cmd_get_profiles() -> Result<Vec<GitProfile>, String> {
    get_profiles().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_save_profile(profile: GitProfile) -> Result<(), String> {
    save_profile(profile).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_profile(id: String) -> Result<(), String> {
    delete_profile(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_apply_profile(repo_path: String, profile_id: String) -> Result<(), String> {
    apply_profile(&repo_path, &profile_id).map_err(|e| e.to_string())
}
```

- [ ] **Step 2: Register in main.rs**

Add to `generate_handler!` after the conflict commands:

```rust
            // Pilier 3 — Git Profiles
            cmd_get_profiles,
            cmd_save_profile,
            cmd_delete_profile,
            cmd_apply_profile,
```

- [ ] **Step 3: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/commands/mod.rs src-tauri/src/main.rs
git commit -m "feat(pilier3): add Git profile Tauri commands"
```

---

### Task 6: Provider types and reqwest dependency

**Files:**
- Modify: `src-tauri/Cargo.toml`
- Create: `src-tauri/src/providers/mod.rs`
- Create: `src-tauri/src/providers/types.rs`
- Modify: `src-tauri/src/main.rs`

- [ ] **Step 1: Add reqwest to Cargo.toml**

In `src-tauri/Cargo.toml`, add to `[dependencies]`:

```toml
reqwest = { version = "0.12", default-features = false, features = ["json", "rustls-tls"] }
```

- [ ] **Step 2: Create src-tauri/src/providers/types.rs**

```rust
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum ProviderType {
    GitHub,
    GitLab,
    Bitbucket,
}

impl ProviderType {
    pub fn keyring_service(&self) -> &str {
        match self {
            ProviderType::GitHub => "gitsu-github",
            ProviderType::GitLab => "gitsu-gitlab",
            ProviderType::Bitbucket => "gitsu-bitbucket",
        }
    }

    pub fn settings_page_url(&self) -> &str {
        match self {
            ProviderType::GitHub => "https://github.com/settings/tokens",
            ProviderType::GitLab => "https://gitlab.com/-/profile/personal_access_tokens",
            ProviderType::Bitbucket => "https://bitbucket.org/account/settings/app-passwords/new",
        }
    }
}

impl std::str::FromStr for ProviderType {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_lowercase().as_str() {
            "github" => Ok(ProviderType::GitHub),
            "gitlab" => Ok(ProviderType::GitLab),
            "bitbucket" => Ok(ProviderType::Bitbucket),
            other => Err(format!("Unknown provider: {}", other)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderUser {
    pub id: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub provider: ProviderType,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum PRState {
    Open,
    Closed,
    Merged,
    Draft,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PR {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub description: Option<String>,
    pub state: PRState,
    pub author: String,
    pub head_branch: String,
    pub base_branch: String,
    pub url: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreatePRData {
    pub title: String,
    pub description: Option<String>,
    pub head: String,
    pub base: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum StatusState {
    Success,
    Failure,
    Pending,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusContext {
    pub context: String,
    pub state: StatusState,
    pub description: Option<String>,
    pub target_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitStatus {
    pub state: StatusState,
    pub description: Option<String>,
    pub contexts: Vec<StatusContext>,
}
```

- [ ] **Step 3: Create src-tauri/src/providers/mod.rs**

```rust
pub mod bitbucket;
pub mod github;
pub mod gitlab;
pub mod types;

pub use types::*;

use keyring::Entry;

pub fn store_token(provider: &ProviderType, token: &str) -> Result<(), String> {
    let entry = Entry::new(provider.keyring_service(), "pat").map_err(|e| e.to_string())?;
    entry.set_password(token).map_err(|e| e.to_string())
}

pub fn get_token(provider: &ProviderType) -> Result<Option<String>, String> {
    let entry = Entry::new(provider.keyring_service(), "pat").map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn delete_token(provider: &ProviderType) -> Result<(), String> {
    let entry = Entry::new(provider.keyring_service(), "pat").map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
```

- [ ] **Step 4: Create stub files for provider submodules**

Create `src-tauri/src/providers/github.rs` (minimal stubs — full implementation in Task 7):

```rust
use crate::providers::types::*;
pub async fn get_user(_token: &str) -> Result<ProviderUser, String> { Err("not implemented".into()) }
pub async fn list_prs(_token: &str, _owner: &str, _repo: &str) -> Result<Vec<PR>, String> { Ok(vec![]) }
pub async fn create_pr(_token: &str, _owner: &str, _repo: &str, _data: &CreatePRData) -> Result<PR, String> { Err("not implemented".into()) }
pub async fn get_commit_status(_token: &str, _owner: &str, _repo: &str, _sha: &str) -> Result<CommitStatus, String> { Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] }) }
```

Create `src-tauri/src/providers/gitlab.rs`:

```rust
use crate::providers::types::*;
pub async fn get_user(_token: &str) -> Result<ProviderUser, String> { Err("not implemented".into()) }
pub async fn list_prs(_token: &str, _owner: &str, _repo: &str) -> Result<Vec<PR>, String> { Ok(vec![]) }
pub async fn create_pr(_token: &str, _owner: &str, _repo: &str, _data: &CreatePRData) -> Result<PR, String> { Err("not implemented".into()) }
pub async fn get_commit_status(_token: &str, _owner: &str, _repo: &str, _sha: &str) -> Result<CommitStatus, String> { Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] }) }
```

Create `src-tauri/src/providers/bitbucket.rs`:

```rust
use crate::providers::types::*;
pub async fn get_user(_token: &str) -> Result<ProviderUser, String> { Err("not implemented".into()) }
pub async fn list_prs(_token: &str, _owner: &str, _repo: &str) -> Result<Vec<PR>, String> { Ok(vec![]) }
pub async fn create_pr(_token: &str, _owner: &str, _repo: &str, _data: &CreatePRData) -> Result<PR, String> { Err("not implemented".into()) }
pub async fn get_commit_status(_token: &str, _owner: &str, _repo: &str, _sha: &str) -> Result<CommitStatus, String> { Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] }) }
```

- [ ] **Step 5: Add mod providers to main.rs**

Edit `src-tauri/src/main.rs` — add after `mod git;`:

```rust
mod providers;
```

- [ ] **Step 6: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: no errors (reqwest will be downloaded first time)

- [ ] **Step 7: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/src/providers/ src-tauri/src/main.rs
git commit -m "feat(pilier3): add providers module skeleton with reqwest"
```

---

### Task 7: GitHub provider implementation

**Files:**
- Modify: `src-tauri/src/providers/github.rs`

- [ ] **Step 1: Replace github.rs stub with full implementation**

```rust
use crate::providers::types::*;

pub async fn get_user(token: &str) -> Result<ProviderUser, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get("https://api.github.com/user")
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitHub: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(ProviderUser {
        id: d["id"].as_u64().unwrap_or(0).to_string(),
        login: d["login"].as_str().unwrap_or("").to_string(),
        name: d["name"].as_str().map(|s| s.to_string()),
        avatar_url: d["avatar_url"].as_str().map(|s| s.to_string()),
        provider: ProviderType::GitHub,
    })
}

pub async fn list_prs(token: &str, owner: &str, repo: &str) -> Result<Vec<PR>, String> {
    let client = reqwest::Client::new();
    let url = format!(
        "https://api.github.com/repos/{}/{}/pulls?state=open&per_page=50",
        owner, repo
    );
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitHub: {}", resp.status()));
    }
    let data: Vec<serde_json::Value> = resp.json().await.map_err(|e| e.to_string())?;
    Ok(data.iter().map(parse_pr).collect())
}

pub async fn create_pr(token: &str, owner: &str, repo: &str, data: &CreatePRData) -> Result<PR, String> {
    let client = reqwest::Client::new();
    let url = format!("https://api.github.com/repos/{}/{}/pulls", owner, repo);
    let body = serde_json::json!({
        "title": data.title,
        "body": data.description,
        "head": data.head,
        "base": data.base,
    });
    let resp = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let err: serde_json::Value = resp.json().await.unwrap_or_default();
        return Err(err["message"].as_str().unwrap_or("GitHub error").to_string());
    }
    let pr: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_pr(&pr))
}

pub async fn get_commit_status(token: &str, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let client = reqwest::Client::new();
    let url = format!(
        "https://api.github.com/repos/{}/{}/commits/{}/status",
        owner, repo, sha
    );
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] });
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let state = parse_gh_state(d["state"].as_str().unwrap_or(""));
    let contexts = d["statuses"]
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .map(|s| StatusContext {
            context: s["context"].as_str().unwrap_or("").to_string(),
            state: parse_gh_state(s["state"].as_str().unwrap_or("")),
            description: s["description"].as_str().map(|s| s.to_string()),
            target_url: s["target_url"].as_str().map(|s| s.to_string()),
        })
        .collect();
    Ok(CommitStatus {
        state,
        description: d["sha"].as_str().map(|_| format!("{} checks", contexts.len())),
        contexts,
    })
}

fn parse_gh_state(s: &str) -> StatusState {
    match s {
        "success" => StatusState::Success,
        "failure" | "error" => StatusState::Failure,
        "pending" => StatusState::Pending,
        _ => StatusState::Unknown,
    }
}

fn parse_pr(pr: &serde_json::Value) -> PR {
    let is_draft = pr["draft"].as_bool().unwrap_or(false);
    let state = if is_draft {
        PRState::Draft
    } else {
        match pr["state"].as_str().unwrap_or("open") {
            "open" => PRState::Open,
            "closed" => {
                if pr["merged_at"].is_string() { PRState::Merged } else { PRState::Closed }
            }
            _ => PRState::Closed,
        }
    };
    PR {
        id: pr["id"].as_u64().unwrap_or(0).to_string(),
        number: pr["number"].as_u64().unwrap_or(0) as u32,
        title: pr["title"].as_str().unwrap_or("").to_string(),
        description: pr["body"].as_str().map(|s| s.to_string()),
        state,
        author: pr["user"]["login"].as_str().unwrap_or("").to_string(),
        head_branch: pr["head"]["ref"].as_str().unwrap_or("").to_string(),
        base_branch: pr["base"]["ref"].as_str().unwrap_or("").to_string(),
        url: pr["html_url"].as_str().unwrap_or("").to_string(),
        created_at: 0,
        updated_at: 0,
    }
}
```

- [ ] **Step 2: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/providers/github.rs
git commit -m "feat(pilier3): implement GitHub REST API provider"
```

---

### Task 8: GitLab and Bitbucket provider implementations

**Files:**
- Modify: `src-tauri/src/providers/gitlab.rs`
- Modify: `src-tauri/src/providers/bitbucket.rs`

- [ ] **Step 1: Replace gitlab.rs stub with full implementation**

```rust
use crate::providers::types::*;

pub async fn get_user(token: &str) -> Result<ProviderUser, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get("https://gitlab.com/api/v4/user")
        .header("PRIVATE-TOKEN", token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(ProviderUser {
        id: d["id"].as_u64().unwrap_or(0).to_string(),
        login: d["username"].as_str().unwrap_or("").to_string(),
        name: d["name"].as_str().map(|s| s.to_string()),
        avatar_url: d["avatar_url"].as_str().map(|s| s.to_string()),
        provider: ProviderType::GitLab,
    })
}

pub async fn list_prs(token: &str, owner: &str, repo: &str) -> Result<Vec<PR>, String> {
    let encoded = format!("{}/{}", owner, repo).replace('/', "%2F");
    let url = format!(
        "https://gitlab.com/api/v4/projects/{}/merge_requests?state=opened&per_page=50",
        encoded
    );
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab: {}", resp.status()));
    }
    let data: Vec<serde_json::Value> = resp.json().await.map_err(|e| e.to_string())?;
    Ok(data.iter().map(parse_mr).collect())
}

pub async fn create_pr(token: &str, owner: &str, repo: &str, data: &CreatePRData) -> Result<PR, String> {
    let encoded = format!("{}/{}", owner, repo).replace('/', "%2F");
    let url = format!("https://gitlab.com/api/v4/projects/{}/merge_requests", encoded);
    let body = serde_json::json!({
        "title": data.title,
        "description": data.description,
        "source_branch": data.head,
        "target_branch": data.base,
    });
    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .header("PRIVATE-TOKEN", token)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab: {}", resp.status()));
    }
    let mr: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_mr(&mr))
}

pub async fn get_commit_status(token: &str, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let encoded = format!("{}/{}", owner, repo).replace('/', "%2F");
    let url = format!("https://gitlab.com/api/v4/projects/{}/statuses/{}", encoded, sha);
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] });
    }
    let data: Vec<serde_json::Value> = resp.json().await.map_err(|e| e.to_string())?;
    let overall = compute_overall_status(&data.iter().map(|s| s["status"].as_str().unwrap_or("")).collect::<Vec<_>>());
    let contexts = data.iter().map(|s| StatusContext {
        context: s["name"].as_str().unwrap_or("").to_string(),
        state: match s["status"].as_str().unwrap_or("") {
            "success" => StatusState::Success,
            "failed" => StatusState::Failure,
            "running" | "pending" => StatusState::Pending,
            _ => StatusState::Unknown,
        },
        description: s["description"].as_str().map(|s| s.to_string()),
        target_url: s["target_url"].as_str().map(|s| s.to_string()),
    }).collect();
    Ok(CommitStatus { state: overall, description: None, contexts })
}

fn compute_overall_status(statuses: &[&str]) -> StatusState {
    if statuses.iter().any(|s| *s == "failed") { StatusState::Failure }
    else if statuses.iter().any(|s| *s == "running" || *s == "pending") { StatusState::Pending }
    else if !statuses.is_empty() && statuses.iter().all(|s| *s == "success") { StatusState::Success }
    else { StatusState::Unknown }
}

fn parse_mr(mr: &serde_json::Value) -> PR {
    let state = match mr["state"].as_str().unwrap_or("opened") {
        "opened" => PRState::Open,
        "merged" => PRState::Merged,
        _ => PRState::Closed,
    };
    PR {
        id: mr["id"].as_u64().unwrap_or(0).to_string(),
        number: mr["iid"].as_u64().unwrap_or(0) as u32,
        title: mr["title"].as_str().unwrap_or("").to_string(),
        description: mr["description"].as_str().map(|s| s.to_string()),
        state,
        author: mr["author"]["username"].as_str().unwrap_or("").to_string(),
        head_branch: mr["source_branch"].as_str().unwrap_or("").to_string(),
        base_branch: mr["target_branch"].as_str().unwrap_or("").to_string(),
        url: mr["web_url"].as_str().unwrap_or("").to_string(),
        created_at: 0,
        updated_at: 0,
    }
}
```

- [ ] **Step 2: Replace bitbucket.rs stub with full implementation**

```rust
use crate::providers::types::*;

pub async fn get_user(token: &str) -> Result<ProviderUser, String> {
    let client = reqwest::Client::new();
    let resp = client
        .get("https://api.bitbucket.org/2.0/user")
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bitbucket: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(ProviderUser {
        id: d["account_id"].as_str().unwrap_or("").to_string(),
        login: d["username"].as_str().or(d["nickname"].as_str()).unwrap_or("").to_string(),
        name: d["display_name"].as_str().map(|s| s.to_string()),
        avatar_url: d["links"]["avatar"]["href"].as_str().map(|s| s.to_string()),
        provider: ProviderType::Bitbucket,
    })
}

pub async fn list_prs(token: &str, owner: &str, repo: &str) -> Result<Vec<PR>, String> {
    let url = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/{}/pullrequests?state=OPEN",
        owner, repo
    );
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bitbucket: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let values = d["values"].as_array().cloned().unwrap_or_default();
    Ok(values.iter().map(parse_pr).collect())
}

pub async fn create_pr(token: &str, owner: &str, repo: &str, data: &CreatePRData) -> Result<PR, String> {
    let url = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/{}/pullrequests",
        owner, repo
    );
    let body = serde_json::json!({
        "title": data.title,
        "description": data.description,
        "source": { "branch": { "name": data.head } },
        "destination": { "branch": { "name": data.base } },
    });
    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bitbucket: {}", resp.status()));
    }
    let pr: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_pr(&pr))
}

pub async fn get_commit_status(token: &str, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let url = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/{}/commit/{}/statuses",
        owner, repo, sha
    );
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] });
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let values = d["values"].as_array().cloned().unwrap_or_default();
    let overall = if values.iter().any(|s| s["state"].as_str() == Some("FAILED")) {
        StatusState::Failure
    } else if values.iter().any(|s| s["state"].as_str() == Some("INPROGRESS")) {
        StatusState::Pending
    } else if !values.is_empty() && values.iter().all(|s| s["state"].as_str() == Some("SUCCESSFUL")) {
        StatusState::Success
    } else {
        StatusState::Unknown
    };
    let contexts = values.iter().map(|s| StatusContext {
        context: s["name"].as_str().unwrap_or("").to_string(),
        state: match s["state"].as_str().unwrap_or("") {
            "SUCCESSFUL" => StatusState::Success,
            "FAILED" => StatusState::Failure,
            "INPROGRESS" => StatusState::Pending,
            _ => StatusState::Unknown,
        },
        description: s["description"].as_str().map(|s| s.to_string()),
        target_url: s["url"].as_str().map(|s| s.to_string()),
    }).collect();
    Ok(CommitStatus { state: overall, description: None, contexts })
}

fn parse_pr(pr: &serde_json::Value) -> PR {
    let state = match pr["state"].as_str().unwrap_or("OPEN") {
        "OPEN" => PRState::Open,
        "MERGED" => PRState::Merged,
        _ => PRState::Closed,
    };
    PR {
        id: pr["id"].as_u64().unwrap_or(0).to_string(),
        number: pr["id"].as_u64().unwrap_or(0) as u32,
        title: pr["title"].as_str().unwrap_or("").to_string(),
        description: pr["description"].as_str().map(|s| s.to_string()),
        state,
        author: pr["author"]["display_name"].as_str().unwrap_or("").to_string(),
        head_branch: pr["source"]["branch"]["name"].as_str().unwrap_or("").to_string(),
        base_branch: pr["destination"]["branch"]["name"].as_str().unwrap_or("").to_string(),
        url: pr["links"]["html"]["href"].as_str().unwrap_or("").to_string(),
        created_at: 0,
        updated_at: 0,
    }
}
```

- [ ] **Step 3: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: no errors

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/providers/gitlab.rs src-tauri/src/providers/bitbucket.rs
git commit -m "feat(pilier3): implement GitLab and Bitbucket providers"
```

---

### Task 9: Provider Tauri commands

**Files:**
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/main.rs`

- [ ] **Step 1: Append provider commands to commands/mod.rs**

```rust
// ── Pilier 3 — Providers ──────────────────────────────────
use std::str::FromStr;
use crate::providers::{self, ProviderType};
use crate::providers::types::{CommitStatus, CreatePRData, PR, ProviderUser};

#[tauri::command]
pub async fn cmd_set_provider_token(provider: String, token: String) -> Result<ProviderUser, String> {
    let p = ProviderType::from_str(&provider)?;
    // validate token by fetching user info
    let user = match p {
        ProviderType::GitHub => providers::github::get_user(&token).await?,
        ProviderType::GitLab => providers::gitlab::get_user(&token).await?,
        ProviderType::Bitbucket => providers::bitbucket::get_user(&token).await?,
    };
    providers::store_token(&p, &token)?;
    Ok(user)
}

#[tauri::command]
pub async fn cmd_get_provider_user(provider: String) -> Result<Option<ProviderUser>, String> {
    let p = ProviderType::from_str(&provider)?;
    match providers::get_token(&p)? {
        None => Ok(None),
        Some(token) => {
            let user = match p {
                ProviderType::GitHub => providers::github::get_user(&token).await?,
                ProviderType::GitLab => providers::gitlab::get_user(&token).await?,
                ProviderType::Bitbucket => providers::bitbucket::get_user(&token).await?,
            };
            Ok(Some(user))
        }
    }
}

#[tauri::command]
pub async fn cmd_is_provider_authenticated(provider: String) -> Result<bool, String> {
    let p = ProviderType::from_str(&provider)?;
    Ok(providers::get_token(&p)?.is_some())
}

#[tauri::command]
pub async fn cmd_provider_logout(provider: String) -> Result<(), String> {
    let p = ProviderType::from_str(&provider)?;
    providers::delete_token(&p)
}

#[tauri::command]
pub async fn cmd_get_provider_settings_url(provider: String) -> Result<String, String> {
    let p = ProviderType::from_str(&provider)?;
    Ok(p.settings_page_url().to_string())
}

#[tauri::command]
pub async fn cmd_list_prs(provider: String, repo_owner: String, repo_name: String) -> Result<Vec<PR>, String> {
    let p = ProviderType::from_str(&provider)?;
    let token = providers::get_token(&p)?.ok_or("Not authenticated")?;
    match p {
        ProviderType::GitHub => providers::github::list_prs(&token, &repo_owner, &repo_name).await,
        ProviderType::GitLab => providers::gitlab::list_prs(&token, &repo_owner, &repo_name).await,
        ProviderType::Bitbucket => providers::bitbucket::list_prs(&token, &repo_owner, &repo_name).await,
    }
}

#[tauri::command]
pub async fn cmd_create_pr(provider: String, repo_owner: String, repo_name: String, title: String, description: Option<String>, head: String, base: String) -> Result<PR, String> {
    let p = ProviderType::from_str(&provider)?;
    let token = providers::get_token(&p)?.ok_or("Not authenticated")?;
    let data = CreatePRData { title, description, head, base };
    match p {
        ProviderType::GitHub => providers::github::create_pr(&token, &repo_owner, &repo_name, &data).await,
        ProviderType::GitLab => providers::gitlab::create_pr(&token, &repo_owner, &repo_name, &data).await,
        ProviderType::Bitbucket => providers::bitbucket::create_pr(&token, &repo_owner, &repo_name, &data).await,
    }
}

#[tauri::command]
pub async fn cmd_get_commit_status(provider: String, repo_owner: String, repo_name: String, sha: String) -> Result<CommitStatus, String> {
    let p = ProviderType::from_str(&provider)?;
    let token = providers::get_token(&p)?.ok_or("Not authenticated")?;
    match p {
        ProviderType::GitHub => providers::github::get_commit_status(&token, &repo_owner, &repo_name, &sha).await,
        ProviderType::GitLab => providers::gitlab::get_commit_status(&token, &repo_owner, &repo_name, &sha).await,
        ProviderType::Bitbucket => providers::bitbucket::get_commit_status(&token, &repo_owner, &repo_name, &sha).await,
    }
}
```

- [ ] **Step 2: Register provider commands in main.rs**

Add to `generate_handler!` after the profile commands:

```rust
            // Pilier 3 — Providers
            cmd_set_provider_token,
            cmd_get_provider_user,
            cmd_is_provider_authenticated,
            cmd_provider_logout,
            cmd_get_provider_settings_url,
            cmd_list_prs,
            cmd_create_pr,
            cmd_get_commit_status,
```

- [ ] **Step 3: cargo check**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
```

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/commands/mod.rs src-tauri/src/main.rs
git commit -m "feat(pilier3): add provider and PR Tauri commands"
```

---

### Task 10: Issue link parser utility (TypeScript)

**Files:**
- Create: `src/utils/issueLinks.ts`

- [ ] **Step 1: Create src/utils/issueLinks.ts**

```typescript
import { IssueLink } from '../types';

export function parseIssueLinks(message: string): IssueLink[] {
  const links: IssueLink[] = [];
  const seen = new Set<string>();

  const add = (link: IssueLink) => {
    const key = `${link.type}:${link.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push(link);
    }
  };

  // GitHub/GitLab issues: #123
  for (const m of message.matchAll(/#(\d+)/g)) {
    add({ type: 'github', id: m[1], raw: m[0] });
  }

  // JIRA: JIRA-456 or ABC-123 (uppercase prefix, dash, digits)
  for (const m of message.matchAll(/\b([A-Z][A-Z0-9]+-\d+)\b/g)) {
    add({ type: 'jira', id: m[1], raw: m[0] });
  }

  // GitLab MRs: !123
  for (const m of message.matchAll(/!(\d+)/g)) {
    add({ type: 'gitlab', id: m[1], raw: m[0] });
  }

  return links;
}
```

- [ ] **Step 2: Write a quick manual test in console to verify (no test file needed — pure function, easy to eyeball)**

The function `parseIssueLinks("fix #123 and PROJ-456, closes !78")` must return 3 links: `github:#123`, `jira:PROJ-456`, `gitlab:!78`.

- [ ] **Step 3: Commit**

```bash
git add src/utils/issueLinks.ts
git commit -m "feat(pilier3): add issue link parser utility"
```

---

### Task 11: ConflictResolver UI component

**Files:**
- Create: `src/components/ConflictResolver.tsx`

- [ ] **Step 1: Create src/components/ConflictResolver.tsx**

```typescript
import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ConflictDetails, ConflictFile, ConflictStrategy } from '../types';

interface Props {
  repoPath: string;
  conflicts: ConflictFile[];
  onAllResolved: () => void;
}

export function ConflictResolver(props: Props) {
  const [selected, setSelected] = createSignal<string | null>(
    props.conflicts[0]?.path ?? null
  );
  const [details, setDetails] = createSignal<ConflictDetails | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [resolved, setResolved] = createSignal<Set<string>>(new Set());

  createEffect(async () => {
    const path = selected();
    if (!path) return;
    setLoading(true);
    try {
      const d = await invoke<ConflictDetails>('cmd_get_conflict_details', {
        repoPath: props.repoPath,
        path,
      });
      setDetails(d);
    } catch (e) {
      console.error('conflict details error', e);
    } finally {
      setLoading(false);
    }
  });

  const resolve = async (strategy: ConflictStrategy) => {
    const path = selected();
    if (!path) return;
    setLoading(true);
    try {
      await invoke('cmd_resolve_conflict', {
        repoPath: props.repoPath,
        path,
        strategy,
      });
      const next = new Set(resolved());
      next.add(path);
      setResolved(next);
      const remaining = props.conflicts.map((c) => c.path).filter((p) => !next.has(p));
      if (remaining.length === 0) {
        props.onAllResolved();
      } else {
        setSelected(remaining[0]);
      }
    } catch (e) {
      console.error('resolve error', e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div class="flex h-full bg-gray-900">
      {/* File list */}
      <div class="w-56 border-r border-gray-700 flex flex-col">
        <div class="p-3 border-b border-gray-700 text-yellow-400 font-semibold text-sm">
          Conflicts ({props.conflicts.length})
        </div>
        <For each={props.conflicts}>
          {(f) => (
            <button
              onClick={() => setSelected(f.path)}
              class={`text-left px-3 py-2 text-xs truncate border-b border-gray-800 ${
                selected() === f.path
                  ? 'bg-yellow-900 text-yellow-300'
                  : 'text-gray-300 hover:bg-gray-800'
              } ${resolved().has(f.path) ? 'line-through text-gray-500' : ''}`}
            >
              {f.path}
            </button>
          )}
        </For>
      </div>

      {/* Detail */}
      <div class="flex-1 flex flex-col min-w-0">
        <Show when={!loading() && details()}>
          {(d) => (
            <>
              {/* 3-way diff */}
              <div class={`grid gap-2 p-3 flex-1 overflow-auto ${d().base ? 'grid-cols-3' : 'grid-cols-2'}`}>
                <Show when={d().base}>
                  {(base) => (
                    <div class="flex flex-col min-h-0">
                      <div class="text-gray-400 text-xs uppercase mb-1 font-semibold">Base</div>
                      <pre class="flex-1 bg-gray-800 rounded p-2 text-xs text-gray-300 overflow-auto">{base()}</pre>
                    </div>
                  )}
                </Show>
                <div class="flex flex-col min-h-0">
                  <div class="text-blue-400 text-xs uppercase mb-1 font-semibold">Ours (HEAD)</div>
                  <pre class="flex-1 bg-blue-950 rounded p-2 text-xs text-gray-200 overflow-auto">{d().ours}</pre>
                </div>
                <div class="flex flex-col min-h-0">
                  <div class="text-red-400 text-xs uppercase mb-1 font-semibold">Theirs (incoming)</div>
                  <pre class="flex-1 bg-red-950 rounded p-2 text-xs text-gray-200 overflow-auto">{d().theirs}</pre>
                </div>
              </div>

              {/* Action buttons */}
              <div class="flex gap-2 p-3 border-t border-gray-700">
                <button
                  onClick={() => resolve('ours')}
                  disabled={loading()}
                  class="flex-1 py-2 bg-blue-700 hover:bg-blue-600 disabled:opacity-40 text-white text-sm rounded font-medium"
                >
                  Accept Ours
                </button>
                <button
                  onClick={() => resolve('theirs')}
                  disabled={loading()}
                  class="flex-1 py-2 bg-red-700 hover:bg-red-600 disabled:opacity-40 text-white text-sm rounded font-medium"
                >
                  Accept Theirs
                </button>
                <button
                  onClick={() => resolve('both')}
                  disabled={loading()}
                  class="flex-1 py-2 bg-purple-700 hover:bg-purple-600 disabled:opacity-40 text-white text-sm rounded font-medium"
                >
                  Keep Both
                </button>
              </div>
            </>
          )}
        </Show>
        <Show when={loading()}>
          <div class="flex-1 flex items-center justify-center text-gray-500 text-sm">Loading…</div>
        </Show>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/ConflictResolver.tsx
git commit -m "feat(pilier3): add ConflictResolver 3-way diff UI"
```

---

### Task 12: ProviderSettings UI component

**Files:**
- Create: `src/components/ProviderSettings.tsx`

- [ ] **Step 1: Create src/components/ProviderSettings.tsx**

```typescript
import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ProviderKind, ProviderUser } from '../types';

const PROVIDERS: { id: ProviderKind; label: string; color: string }[] = [
  { id: 'github', label: 'GitHub', color: 'bg-gray-700 hover:bg-gray-600' },
  { id: 'gitlab', label: 'GitLab', color: 'bg-orange-800 hover:bg-orange-700' },
  { id: 'bitbucket', label: 'Bitbucket', color: 'bg-blue-800 hover:bg-blue-700' },
];

function ProviderRow(props: { id: ProviderKind; label: string; color: string }) {
  const [token, setToken] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [user, { refetch }] = createResource<ProviderUser | null>(
    () => invoke<ProviderUser | null>('cmd_get_provider_user', { provider: props.id }).catch(() => null)
  );

  const save = async () => {
    const t = token().trim();
    if (!t) return;
    setSaving(true);
    setError(null);
    try {
      await invoke('cmd_set_provider_token', { provider: props.id, token: t });
      setToken('');
      refetch();
    } catch (e: unknown) {
      setError(typeof e === 'string' ? e : 'Invalid token');
    } finally {
      setSaving(false);
    }
  };

  const logout = async () => {
    await invoke('cmd_provider_logout', { provider: props.id });
    refetch();
  };

  const openSettings = async () => {
    const url = await invoke<string>('cmd_get_provider_settings_url', { provider: props.id });
    window.open(url, '_blank');
  };

  return (
    <div class="border border-gray-700 rounded p-4">
      <div class="flex items-center justify-between mb-3">
        <span class="font-semibold text-white">{props.label}</span>
        <Show when={user()}>
          {(u) => (
            <div class="flex items-center gap-2">
              <Show when={u().avatar_url}>
                {(av) => <img src={av()} class="w-6 h-6 rounded-full" />}
              </Show>
              <span class="text-green-400 text-sm">{u().login}</span>
              <button onClick={logout} class="text-xs text-red-400 hover:text-red-300">Logout</button>
            </div>
          )}
        </Show>
      </div>

      <Show when={!user()}>
        <div class="flex gap-2">
          <input
            type="password"
            placeholder="Paste Personal Access Token…"
            value={token()}
            onInput={(e) => setToken(e.currentTarget.value)}
            class="flex-1 bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
          />
          <button
            onClick={save}
            disabled={saving() || !token().trim()}
            class={`px-4 py-1.5 rounded text-sm font-medium text-white ${props.color} disabled:opacity-40`}
          >
            {saving() ? 'Saving…' : 'Connect'}
          </button>
          <button onClick={openSettings} class="px-3 py-1.5 rounded text-sm text-gray-400 hover:text-white border border-gray-600">
            Get token ↗
          </button>
        </div>
        <Show when={error()}>
          {(err) => <p class="text-red-400 text-xs mt-2">{err()}</p>}
        </Show>
      </Show>
    </div>
  );
}

export function ProviderSettings() {
  return (
    <div class="p-6 max-w-lg mx-auto space-y-4">
      <h2 class="text-white font-bold text-lg mb-4">Git Provider Connections</h2>
      <For each={PROVIDERS}>
        {(p) => <ProviderRow {...p} />}
      </For>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/ProviderSettings.tsx
git commit -m "feat(pilier3): add ProviderSettings PAT token UI"
```

---

### Task 13: PRPanel UI component

**Files:**
- Create: `src/components/PRPanel.tsx`

- [ ] **Step 1: Create src/components/PRPanel.tsx**

```typescript
import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { PR, PRState, ProviderKind } from '../types';

interface Props {
  repoOwner: string;
  repoName: string;
  provider: ProviderKind;
}

function stateColor(state: PRState): string {
  switch (state) {
    case 'Open':   return 'text-green-400 bg-green-900';
    case 'Merged': return 'text-purple-400 bg-purple-900';
    case 'Draft':  return 'text-gray-400 bg-gray-700';
    case 'Closed': return 'text-red-400 bg-red-900';
  }
}

export function PRPanel(props: Props) {
  const [selected, setSelected] = createSignal<PR | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [newTitle, setNewTitle] = createSignal('');
  const [newHead, setNewHead] = createSignal('');
  const [newBase, setNewBase] = createSignal('main');
  const [createError, setCreateError] = createSignal<string | null>(null);

  const [prs, { refetch }] = createResource<PR[]>(() =>
    invoke<PR[]>('cmd_list_prs', {
      provider: props.provider,
      repoOwner: props.repoOwner,
      repoName: props.repoName,
    }).catch(() => [])
  );

  const submitCreate = async () => {
    if (!newTitle().trim() || !newHead().trim()) return;
    setCreateError(null);
    try {
      await invoke('cmd_create_pr', {
        provider: props.provider,
        repoOwner: props.repoOwner,
        repoName: props.repoName,
        title: newTitle(),
        description: null,
        head: newHead(),
        base: newBase(),
      });
      setCreating(false);
      setNewTitle('');
      setNewHead('');
      refetch();
    } catch (e: unknown) {
      setCreateError(typeof e === 'string' ? e : 'Failed to create PR');
    }
  };

  return (
    <div class="flex flex-col h-full">
      <div class="flex items-center justify-between p-3 border-b border-gray-700">
        <span class="text-white font-semibold text-sm">Pull Requests</span>
        <button
          onClick={() => setCreating((v) => !v)}
          class="text-xs px-2 py-1 bg-green-700 hover:bg-green-600 text-white rounded"
        >
          {creating() ? 'Cancel' : '+ New PR'}
        </button>
      </div>

      <Show when={creating()}>
        <div class="p-3 border-b border-gray-700 space-y-2 bg-gray-850">
          <input
            placeholder="Title"
            value={newTitle()}
            onInput={(e) => setNewTitle(e.currentTarget.value)}
            class="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
          />
          <div class="flex gap-2">
            <input
              placeholder="head branch"
              value={newHead()}
              onInput={(e) => setNewHead(e.currentTarget.value)}
              class="flex-1 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white placeholder-gray-500"
            />
            <span class="text-gray-500 text-xs self-center">→</span>
            <input
              placeholder="base"
              value={newBase()}
              onInput={(e) => setNewBase(e.currentTarget.value)}
              class="flex-1 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white placeholder-gray-500"
            />
          </div>
          <Show when={createError()}>
            {(err) => <p class="text-red-400 text-xs">{err()}</p>}
          </Show>
          <button
            onClick={submitCreate}
            class="w-full py-1.5 bg-green-700 hover:bg-green-600 text-white text-sm rounded"
          >
            Create PR
          </button>
        </div>
      </Show>

      <div class="flex-1 overflow-auto">
        <Show when={prs.loading}>
          <div class="p-4 text-gray-500 text-sm">Loading…</div>
        </Show>
        <Show when={!prs.loading && prs()?.length === 0}>
          <div class="p-4 text-gray-500 text-sm">No open PRs</div>
        </Show>
        <For each={prs()}>
          {(pr) => (
            <button
              onClick={() => setSelected((s) => (s?.id === pr.id ? null : pr))}
              class={`w-full text-left p-3 border-b border-gray-700 hover:bg-gray-800 ${
                selected()?.id === pr.id ? 'bg-gray-800' : ''
              }`}
            >
              <div class="flex items-start gap-2">
                <span class={`text-xs font-bold px-1.5 py-0.5 rounded ${stateColor(pr.state)}`}>
                  {pr.state}
                </span>
                <div class="flex-1 min-w-0">
                  <p class="text-white text-sm font-medium truncate">{pr.title}</p>
                  <p class="text-gray-400 text-xs">#{pr.number} by {pr.author}</p>
                  <p class="text-gray-500 text-xs">{pr.head_branch} → {pr.base_branch}</p>
                </div>
              </div>
            </button>
          )}
        </For>
      </div>

      <Show when={selected()}>
        {(pr) => (
          <div class="p-3 border-t border-gray-700 bg-gray-800 text-sm">
            <Show when={pr().description}>
              {(desc) => <p class="text-gray-300 mb-2 text-xs">{desc()}</p>}
            </Show>
            <a
              href={pr().url}
              target="_blank"
              rel="noopener noreferrer"
              class="text-blue-400 hover:underline text-xs"
            >
              Open in {props.provider} ↗
            </a>
          </div>
        )}
      </Show>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/PRPanel.tsx
git commit -m "feat(pilier3): add PRPanel UI with list and create form"
```

---

### Task 14: GitProfileManager UI component

**Files:**
- Create: `src/components/GitProfileManager.tsx`

- [ ] **Step 1: Create src/components/GitProfileManager.tsx**

```typescript
import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { GitProfile } from '../types';

interface Props {
  repoPath: string;
}

function newProfile(): GitProfile {
  return {
    id: crypto.randomUUID(),
    name: '',
    email: '',
    sign_with_gpg: false,
    gpg_key_id: null,
  };
}

export function GitProfileManager(props: Props) {
  const [editing, setEditing] = createSignal<GitProfile | null>(null);
  const [applying, setApplying] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const [profiles, { refetch }] = createResource<GitProfile[]>(() =>
    invoke<GitProfile[]>('cmd_get_profiles').catch(() => [])
  );

  const save = async () => {
    const p = editing();
    if (!p || !p.name.trim() || !p.email.trim()) return;
    setError(null);
    try {
      await invoke('cmd_save_profile', { profile: p });
      setEditing(null);
      refetch();
    } catch (e: unknown) {
      setError(typeof e === 'string' ? e : 'Save failed');
    }
  };

  const remove = async (id: string) => {
    await invoke('cmd_delete_profile', { id });
    refetch();
  };

  const apply = async (id: string) => {
    setApplying(id);
    try {
      await invoke('cmd_apply_profile', { repoPath: props.repoPath, profileId: id });
    } finally {
      setApplying(null);
    }
  };

  return (
    <div class="p-4 space-y-3 max-w-md">
      <div class="flex items-center justify-between mb-2">
        <h3 class="text-white font-semibold">Git Profiles</h3>
        <button
          onClick={() => setEditing(newProfile())}
          class="text-xs px-2 py-1 bg-blue-700 hover:bg-blue-600 text-white rounded"
        >
          + New
        </button>
      </div>

      <Show when={editing()}>
        {(p) => (
          <div class="border border-blue-600 rounded p-3 space-y-2 bg-gray-800">
            <input
              placeholder="Profile name (e.g. Work)"
              value={p().name}
              onInput={(e) => setEditing({ ...p(), name: e.currentTarget.value })}
              class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
            />
            <input
              placeholder="Git user.name"
              value={p().name}
              onInput={(e) => setEditing({ ...p(), name: e.currentTarget.value })}
              class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
            />
            <input
              placeholder="Git user.email"
              value={p().email}
              onInput={(e) => setEditing({ ...p(), email: e.currentTarget.value })}
              class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
            />
            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={p().sign_with_gpg}
                onChange={(e) => setEditing({ ...p(), sign_with_gpg: e.currentTarget.checked })}
              />
              Sign commits with GPG
            </label>
            <Show when={p().sign_with_gpg}>
              <input
                placeholder="GPG key ID"
                value={p().gpg_key_id ?? ''}
                onInput={(e) => setEditing({ ...p(), gpg_key_id: e.currentTarget.value || null })}
                class="w-full bg-gray-700 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
              />
            </Show>
            <Show when={error()}>
              {(err) => <p class="text-red-400 text-xs">{err()}</p>}
            </Show>
            <div class="flex gap-2">
              <button onClick={save} class="flex-1 py-1.5 bg-blue-700 hover:bg-blue-600 text-white text-sm rounded">Save</button>
              <button onClick={() => setEditing(null)} class="flex-1 py-1.5 bg-gray-600 hover:bg-gray-500 text-white text-sm rounded">Cancel</button>
            </div>
          </div>
        )}
      </Show>

      <For each={profiles()}>
        {(p) => (
          <div class="border border-gray-700 rounded p-3 flex items-center justify-between">
            <div>
              <p class="text-white text-sm font-medium">{p.name}</p>
              <p class="text-gray-400 text-xs">{p.email}</p>
              <Show when={p.sign_with_gpg}>
                <p class="text-yellow-600 text-xs">GPG signed</p>
              </Show>
            </div>
            <div class="flex gap-2">
              <button
                onClick={() => apply(p.id)}
                disabled={applying() === p.id}
                class="text-xs px-2 py-1 bg-green-800 hover:bg-green-700 text-white rounded disabled:opacity-40"
              >
                {applying() === p.id ? 'Applying…' : 'Apply to repo'}
              </button>
              <button
                onClick={() => setEditing(p)}
                class="text-xs px-2 py-1 bg-gray-700 hover:bg-gray-600 text-white rounded"
              >
                Edit
              </button>
              <button
                onClick={() => remove(p.id)}
                class="text-xs px-2 py-1 bg-red-900 hover:bg-red-800 text-white rounded"
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </For>

      <Show when={!profiles.loading && profiles()?.length === 0 && !editing()}>
        <p class="text-gray-500 text-sm text-center py-4">No profiles yet. Create one to manage multiple Git identities.</p>
      </Show>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/GitProfileManager.tsx
git commit -m "feat(pilier3): add GitProfileManager UI"
```

---

### Task 15: CI status and issue links in CommitDetails

**Files:**
- Modify: `src/components/modals/CommitDetails.tsx`

- [ ] **Step 1: Read the current CommitDetails component**

Run: `cat src/components/modals/CommitDetails.tsx`

Identify: where the commit metadata (author, date, message) is displayed. The CI status badge and issue links will be injected after the commit message.

- [ ] **Step 2: Add imports and CI/issue-link logic to CommitDetails.tsx**

Add these imports at the top:

```typescript
import { createResource } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { CommitStatus, IssueLink, StatusState } from '../../types';
import { parseIssueLinks } from '../../utils/issueLinks';
```

Add a helper component inside the file (before the main export):

```typescript
function CIBadge(props: { state: StatusState }) {
  const colors: Record<StatusState, string> = {
    Success: 'bg-green-700 text-green-200',
    Failure: 'bg-red-700 text-red-200',
    Pending: 'bg-yellow-700 text-yellow-200',
    Unknown: 'bg-gray-700 text-gray-400',
  };
  const labels: Record<StatusState, string> = {
    Success: '✓ CI passing',
    Failure: '✗ CI failing',
    Pending: '◌ CI pending',
    Unknown: '? CI unknown',
  };
  return (
    <span class={`text-xs px-2 py-0.5 rounded font-medium ${colors[props.state]}`}>
      {labels[props.state]}
    </span>
  );
}
```

Inside the main component, after the commit SHA / author is rendered, add:

```typescript
  // --- CI status (only if provider is configured) ---
  // Pass repoOwner, repoName, provider as props or from context.
  // For now, use a best-effort fetch that gracefully falls back.
  const [ciStatus] = createResource<CommitStatus | null>(
    () => props.sha,
    (sha) =>
      invoke<CommitStatus>('cmd_get_commit_status', {
        provider: 'github',  // TODO: make dynamic from settings
        repoOwner: props.repoOwner ?? '',
        repoName: props.repoName ?? '',
        sha,
      }).catch(() => null)
  );

  const issueLinks = () => parseIssueLinks(props.commit?.message ?? '');
```

In the JSX, after the commit message, add:

```tsx
<Show when={ciStatus()?.state && ciStatus()?.state !== 'Unknown'}>
  {() => <CIBadge state={ciStatus()!.state} />}
</Show>

<Show when={issueLinks().length > 0}>
  <div class="flex flex-wrap gap-1 mt-1">
    <For each={issueLinks()}>
      {(link) => (
        <span class="text-blue-400 text-xs bg-blue-950 px-1.5 py-0.5 rounded">
          {link.raw}
        </span>
      )}
    </For>
  </div>
</Show>
```

**Note:** CommitDetails needs `repoOwner` and `repoName` props for CI status. If the current CommitDetails doesn't have them, add optional props `repoOwner?: string` and `repoName?: string` to its Props interface. The CI call will gracefully fail (catch → null) if these are not set.

- [ ] **Step 3: Commit**

```bash
git add src/components/modals/CommitDetails.tsx
git commit -m "feat(pilier3): add CI status badge and issue link display to CommitDetails"
```

---

### Task 16: App.tsx — merge state banner and settings panel

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: Read the current App.tsx**

Run: `cat src/App.tsx`

Identify: where the main repo view is rendered, and where to inject the conflict banner.

- [ ] **Step 2: Add merge state detection and conflict banner**

Add these imports to App.tsx:

```typescript
import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ConflictFile } from './types';
import { ConflictResolver } from './components/ConflictResolver';
import { ProviderSettings } from './components/ProviderSettings';
import { PRPanel } from './components/PRPanel';
```

Inside the App component, after `repoPath` is available, add:

```typescript
  const [conflicts, { refetch: refetchConflicts }] = createResource<ConflictFile[]>(
    () => repoPath(),
    (path) =>
      path
        ? invoke<boolean>('cmd_is_in_merge_state', { repoPath: path }).then((inMerge) =>
            inMerge ? invoke<ConflictFile[]>('cmd_get_conflicts', { repoPath: path }) : []
          )
        : Promise.resolve([])
  );
```

In the JSX, **above** the main graph area (or as an overlay), add the conflict banner:

```tsx
<Show when={conflicts() && conflicts()!.length > 0}>
  <div class="absolute inset-0 z-50 bg-gray-900 flex flex-col">
    <div class="flex items-center justify-between p-3 bg-yellow-900 border-b border-yellow-600">
      <span class="text-yellow-300 font-semibold">
        Merge conflict — {conflicts()!.length} file(s) need resolution
      </span>
      <div class="flex gap-2">
        <button
          onClick={() =>
            invoke('cmd_abort_merge', { repoPath: repoPath() }).then(refetchConflicts)
          }
          class="text-xs px-3 py-1 bg-red-800 hover:bg-red-700 text-white rounded"
        >
          Abort Merge
        </button>
      </div>
    </div>
    <div class="flex-1 min-h-0">
      <ConflictResolver
        repoPath={repoPath()!}
        conflicts={conflicts()!}
        onAllResolved={() => {
          invoke('cmd_complete_merge', { repoPath: repoPath(), message: null })
            .then(() => refetchConflicts())
            .catch(() => refetchConflicts());
        }}
      />
    </div>
  </div>
</Show>
```

- [ ] **Step 3: Add a Settings tab/button for ProviderSettings and GitProfileManager**

Find where the sidebar or toolbar already has tabs. Add a settings icon button that toggles a settings panel. The settings panel renders `<ProviderSettings />` and (below it) `<GitProfileManager repoPath={repoPath()} />`.

The exact wiring depends on App.tsx's current structure. Use whatever tab/panel pattern is already there. Keep changes minimal — just add the settings panel and its toggle.

- [ ] **Step 4: cargo check + pnpm tsc**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml
pnpm --prefix . tsc --noEmit
```

Expected: no errors

- [ ] **Step 5: Commit**

```bash
git add src/App.tsx
git commit -m "feat(pilier3): integrate conflict resolver, provider settings, PR panel in App"
```

---

### Task 17: Final build verification

**Files:** none (verification only)

- [ ] **Step 1: Full cargo test**

```bash
~/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml 2>&1
```

Expected: all tests pass (including the 6 conflict tests from Task 2)

- [ ] **Step 2: cargo check for warnings**

```bash
~/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml 2>&1
```

Expected: no errors. Warnings about unused imports in provider stubs are OK — fix dead_code warnings with `#[allow(dead_code)]` if needed.

- [ ] **Step 3: TypeScript check**

```bash
pnpm tsc --noEmit 2>&1
```

Expected: no type errors

- [ ] **Step 4: Final commit**

```bash
git add -A
git commit -m "feat: pilier 3 complete — conflicts, git profiles, GitHub/GitLab/Bitbucket providers, PR panel, CI status"
```

- [ ] **Step 5: Push**

```bash
git push
```

---

## Spec Coverage Check

| Requirement | Covered in |
|-------------|-----------|
| Conflict resolver 3-way (ours/theirs/base/result) | Tasks 2, 11 |
| Merge tool intégré | Task 11 (ConflictResolver UI) |
| Marqueurs cliquables (accept ours/theirs/both) | Task 11 |
| OAuth GitHub + GitLab + Bitbucket (PAT v1) | Tasks 6–9, 12 |
| Liste/création de PRs | Tasks 9, 13 |
| Affichage statuts CI sur les commits | Tasks 9, 15 |
| Liens issue ↔ commit (#123, JIRA-456) | Tasks 10, 15 |
| Profils Git multiples | Tasks 4, 5, 14 |
| Terminal intégré | Deferred to v1.1 per spec |
| Rust tests conflicts | Task 2 (6 tests inline) |
