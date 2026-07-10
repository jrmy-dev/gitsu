use git2::{BranchType, DiffOptions, Repository, Sort, Status, StatusOptions};
use super::types::*;

pub struct GitEngine {
    repo: Repository,
    path: String,
}

impl GitEngine {
    pub fn open_repo(path: &str) -> GitResult<Self> {
        let repo = Repository::open(path)
            .map_err(|e| GitError::Git(format!("Cannot open repo at '{}': {}", path, e.message())))?;
        Ok(GitEngine { repo, path: path.to_string() })
    }

    pub fn get_repo_info(&self) -> GitResult<RepoInfo> {
        let name = std::path::Path::new(&self.path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown")
            .to_string();

        let branch = self.repo.head()
            .ok()
            .and_then(|h| h.shorthand().map(|s| s.to_string()))
            .unwrap_or_else(|| "HEAD".to_string());

        Ok(RepoInfo { path: self.path.clone(), name, branch })
    }

    pub fn list_branches(&self) -> GitResult<Vec<BranchInfo>> {
        let mut result = Vec::new();

        let head_target = self.repo.head().ok().and_then(|h| h.target());

        let branches = self.repo
            .branches(None)
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        for item in branches {
            let (branch, kind) = item.map_err(|e| GitError::Git(e.message().to_string()))?;

            let name = match branch.name() {
                Ok(Some(n)) => n.to_string(),
                _ => continue,
            };

            let is_local = kind == BranchType::Local;
            let target_oid = branch.get().target();
            let target_sha = target_oid.map(|o| o.to_string()).unwrap_or_default();
            let is_head = is_local && head_target == target_oid;

            result.push(BranchInfo { name, is_local, is_head, target_sha });
        }

        Ok(result)
    }

    pub fn list_tags(&self) -> GitResult<Vec<TagInfo>> {
        let mut result = Vec::new();

        self.repo
            .tag_foreach(|oid, name_bytes| {
                let raw = std::str::from_utf8(name_bytes).unwrap_or("");
                let name = raw.trim_start_matches("refs/tags/").to_string();
                result.push(TagInfo { name, sha: oid.to_string() });
                true
            })
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        Ok(result)
    }

    pub fn list_stashes(&mut self) -> GitResult<Vec<StashInfo>> {
        let mut raw: Vec<(usize, String, String)> = Vec::new();
        self.repo
            .stash_foreach(|index, message, oid| {
                raw.push((index, message.to_string(), oid.to_string()));
                true
            })
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        let mut result = Vec::new();
        for (index, message, sha) in raw {
            let parent_sha = git2::Oid::from_str(&sha)
                .ok()
                .and_then(|oid| self.repo.find_commit(oid).ok())
                .and_then(|c| c.parent(0).ok())
                .map(|p| p.id().to_string());
            result.push(StashInfo { index, message, sha, parent_sha });
        }
        Ok(result)
    }

    pub fn walk_commits(&self, limit: usize) -> GitResult<Vec<CommitInfo>> {
        // Build SHA → refs map from all branches and tags
        let mut ref_map: std::collections::HashMap<String, Vec<RefInfo>> =
            std::collections::HashMap::new();

        if let Ok(branches) = self.repo.branches(None) {
            for item in branches.flatten() {
                let (branch, branch_type) = item;
                if let Ok(commit) = branch.get().peel_to_commit() {
                    let sha = commit.id().to_string();
                    let name = branch.name().ok().flatten().unwrap_or("").to_string();
                    let kind = match branch_type {
                        BranchType::Local  => "branch",
                        BranchType::Remote => "remote",
                    };
                    let is_head = branch.is_head();
                    ref_map.entry(sha).or_default().push(RefInfo {
                        name,
                        kind: kind.to_string(),
                        is_head,
                    });
                }
            }
        }

        if let Ok(tags) = self.repo.references_glob("refs/tags/*") {
            for tag in tags.flatten() {
                if let Ok(commit) = tag.peel_to_commit() {
                    let sha = commit.id().to_string();
                    let name = tag.shorthand().unwrap_or("").to_string();
                    ref_map.entry(sha).or_default().push(RefInfo {
                        name,
                        kind: "tag".to_string(),
                        is_head: false,
                    });
                }
            }
        }

        // Sort refs per commit: HEAD first, then branches, then remotes, then tags
        for refs in ref_map.values_mut() {
            refs.sort_by_key(|r| {
                if r.is_head { 0 }
                else if r.kind == "branch" { 1 }
                else if r.kind == "remote" { 2 }
                else { 3 }
            });
        }

        let mut revwalk = self.repo
            .revwalk()
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        revwalk
            .push_glob("refs/heads/*")
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        let _ = revwalk.push_glob("refs/remotes/*");

        revwalk
            .set_sorting(Sort::TIME | Sort::TOPOLOGICAL)
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        // Prepend WIP pseudo-commit if repo has uncommitted changes
        let mut commits = Vec::with_capacity(limit.min(4096) + 1);
        let head_sha = self.repo.head().ok()
            .and_then(|h| h.target())
            .map(|id| id.to_string())
            .unwrap_or_default();

        let is_dirty = {
            let mut opts = git2::StatusOptions::new();
            opts.include_untracked(true).include_ignored(false);
            self.repo.statuses(Some(&mut opts))
                .map(|s| !s.is_empty())
                .unwrap_or(false)
        };

        if is_dirty {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            commits.push(CommitInfo {
                sha:           "WIP".to_string(),
                parents:       vec![head_sha],
                author:        String::new(),
                author_email:  String::new(),
                date:          now,
                message:       "WIP".to_string(),
                message_short: "WIP".to_string(),
                refs:          vec![],
            });
        }

        for oid_result in revwalk.take(limit) {
            let oid = oid_result.map_err(|e| GitError::Git(e.message().to_string()))?;
            let commit = self.repo
                .find_commit(oid)
                .map_err(|e| GitError::Git(e.message().to_string()))?;

            let parents = (0..commit.parent_count())
                .filter_map(|i| commit.parent_id(i).ok().map(|p| p.to_string()))
                .collect();

            let author = commit.author();
            let sha_str = oid.to_string();
            let refs = ref_map.remove(&sha_str).unwrap_or_default();

            commits.push(CommitInfo {
                sha:           sha_str,
                parents,
                author:        author.name().unwrap_or("Unknown").to_string(),
                author_email:  author.email().unwrap_or("").to_string(),
                date:          commit.time().seconds() as u64,
                message:       commit.message().unwrap_or("").to_string(),
                message_short: commit.summary().unwrap_or("").to_string(),
                refs,
            });
        }

        Ok(commits)
    }

    pub fn get_commit_details(&self, sha: &str) -> GitResult<CommitDetailsInfo> {
        let oid = git2::Oid::from_str(sha)
            .map_err(|e| GitError::Git(format!("Invalid SHA '{}': {}", sha, e.message())))?;

        let commit = self.repo
            .find_commit(oid)
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        let parents = (0..commit.parent_count())
            .filter_map(|i| commit.parent_id(i).ok().map(|p| p.to_string()))
            .collect();

        let author = commit.author();

        let tree = commit.tree().map_err(|e| GitError::Git(e.message().to_string()))?;
        let parent_tree = if commit.parent_count() > 0 {
            let parent = commit.parent(0).map_err(|e| GitError::Git(e.message().to_string()))?;
            Some(parent.tree().map_err(|e| GitError::Git(e.message().to_string()))?)
        } else {
            None
        };

        let diff = self.repo
            .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        // Collect per-file line stats
        let mut file_stats: std::collections::HashMap<String, (usize, usize)> = std::collections::HashMap::new();
        let _ = diff.foreach(
            &mut |_, _| true,
            None,
            None,
            Some(&mut |delta, _, line| {
                let path = delta
                    .new_file().path()
                    .or_else(|| delta.old_file().path())
                    .and_then(|p| p.to_str())
                    .unwrap_or("")
                    .to_string();
                let entry = file_stats.entry(path).or_insert((0, 0));
                match line.origin() {
                    '+' => entry.0 += 1,
                    '-' => entry.1 += 1,
                    _ => {}
                }
                true
            }),
        );

        let mut changed_files: Vec<FileChange> = Vec::new();

        for delta in diff.deltas() {
            let path = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .and_then(|p| p.to_str())
                .unwrap_or("")
                .to_string();

            let status = match delta.status() {
                git2::Delta::Added => FileStatus::Added,
                git2::Delta::Deleted => FileStatus::Deleted,
                git2::Delta::Modified => FileStatus::Modified,
                git2::Delta::Renamed => {
                    let new_path = delta.new_file().path()
                        .and_then(|p| p.to_str())
                        .unwrap_or("")
                        .to_string();
                    FileStatus::Renamed(new_path)
                }
                git2::Delta::Copied => {
                    let new_path = delta.new_file().path()
                        .and_then(|p| p.to_str())
                        .unwrap_or("")
                        .to_string();
                    FileStatus::Copied(new_path)
                }
                _ => FileStatus::Unknown,
            };

            let (additions, deletions) = file_stats.get(&path).copied().unwrap_or((0, 0));
            changed_files.push(FileChange { path, status, additions, deletions });
        }

        Ok(CommitDetailsInfo {
            sha: oid.to_string(),
            parents,
            author: author.name().unwrap_or("Unknown").to_string(),
            author_email: author.email().unwrap_or("").to_string(),
            date: commit.time().seconds() as u64,
            message: commit.message().unwrap_or("").to_string(),
            message_short: commit.summary().unwrap_or("").to_string(),
            changed_files,
        })
    }

    pub fn get_commit_hunks(&self, sha: &str, path: &str) -> GitResult<Vec<HunkJson>> {
        let oid = git2::Oid::from_str(sha)
            .map_err(|e| GitError::Git(format!("Invalid SHA '{}': {}", sha, e.message())))?;
        let commit = self.repo.find_commit(oid)
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        let tree = commit.tree().map_err(|e| GitError::Git(e.message().to_string()))?;
        let parent_tree = if commit.parent_count() > 0 {
            let parent = commit.parent(0).map_err(|e| GitError::Git(e.message().to_string()))?;
            Some(parent.tree().map_err(|e| GitError::Git(e.message().to_string()))?)
        } else {
            None
        };

        let mut opts = DiffOptions::new();
        opts.pathspec(path);

        let diff = self.repo
            .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), Some(&mut opts))
            .map_err(|e| GitError::Git(e.message().to_string()))?;

        let hunks: std::cell::RefCell<Vec<HunkJson>> = std::cell::RefCell::new(Vec::new());
        let current_hunk: std::cell::RefCell<Option<HunkJson>> = std::cell::RefCell::new(None);

        diff.foreach(
            &mut |_, _| true,
            None,
            Some(&mut |_, hunk| {
                if let Some(h) = current_hunk.borrow_mut().take() {
                    hunks.borrow_mut().push(h);
                }
                let header = std::str::from_utf8(hunk.header())
                    .unwrap_or("")
                    .trim_end()
                    .to_string();
                *current_hunk.borrow_mut() = Some(HunkJson { header, lines: Vec::new(), staged: false });
                true
            }),
            Some(&mut |_, _, line| {
                let content = std::str::from_utf8(line.content())
                    .unwrap_or("")
                    .to_string();
                let kind = match line.origin() {
                    '+' => Some("add".to_string()),
                    '-' => Some("del".to_string()),
                    _ => None,
                };
                if let Some(ref mut h) = *current_hunk.borrow_mut() {
                    h.lines.push(LineJson { content, kind });
                }
                true
            }),
        ).map_err(|e| GitError::Git(e.message().to_string()))?;

        if let Some(h) = current_hunk.into_inner() {
            hunks.borrow_mut().push(h);
        }

        Ok(hunks.into_inner())
    }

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

            // Untracked-only entries
            if s.is_wt_new()
                && !s.intersects(
                    Status::INDEX_NEW
                        | Status::INDEX_MODIFIED
                        | Status::INDEX_DELETED
                        | Status::INDEX_RENAMED,
                )
            {
                untracked.push(path);
                continue;
            }

            // Index (staged) changes
            if s.intersects(
                Status::INDEX_NEW
                    | Status::INDEX_MODIFIED
                    | Status::INDEX_DELETED
                    | Status::INDEX_RENAMED
                    | Status::INDEX_TYPECHANGE,
            ) {
                let file_status = if s.is_index_new() {
                    FileStatus::Added
                } else if s.is_index_deleted() {
                    FileStatus::Deleted
                } else if s.is_index_renamed() {
                    FileStatus::Modified // renamed files show as Modified in staged for simplicity
                } else {
                    FileStatus::Modified
                };
                staged.push(FileChange { path: path.clone(), status: file_status, additions: 0, deletions: 0 });
            }

            // Workdir (unstaged) changes
            if s.intersects(Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_RENAMED) {
                let file_status = if s.is_wt_deleted() {
                    FileStatus::Deleted
                } else if s.is_wt_renamed() {
                    FileStatus::Modified // workdir rename treated as Modified for MVP simplicity
                } else {
                    FileStatus::Modified
                };
                unstaged.push(FileChange { path, status: file_status, additions: 0, deletions: 0 });
            }
        }

        Ok(StatusInfo { staged, unstaged, untracked })
    }

    pub fn stage_file(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.add_path(std::path::Path::new(path))?;
        index.write()?;
        Ok(())
    }

    pub fn unstage_file(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        // For empty repo (no HEAD), just remove from index
        if repo.head().is_err() {
            let mut index = repo.index()?;
            index.remove_path(std::path::Path::new(path))?;
            index.write()?;
            return Ok(());
        }
        let head = repo.head()?.peel_to_commit()?;
        repo.reset_default(Some(head.as_object()), [path])?;
        Ok(())
    }

    pub fn stage_all(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.add_all(["*"].iter(), git2::IndexAddOption::DEFAULT, None)?;
        index.write()?;
        Ok(())
    }

    pub fn unstage_all(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        if repo.head().is_err() {
            let mut index = repo.index()?;
            index.clear()?;
            index.write()?;
            return Ok(());
        }
        let head = repo.head()?.peel_to_commit()?;
        repo.reset_default(Some(head.as_object()), std::iter::empty::<&str>())?;
        Ok(())
    }

    pub fn discard_changes(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut opts = git2::build::CheckoutBuilder::new();
        opts.force().path(path).update_index(false);
        repo.checkout_index(None, Some(&mut opts))?;
        Ok(())
    }

    pub fn stage_hunk(repo_path: &str, path: &str, hunk_idx: usize) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut diff_opts = DiffOptions::new();
        diff_opts.pathspec(path);
        let index = repo.index()?;
        let diff = repo.diff_index_to_workdir(Some(&index), Some(&mut diff_opts))?;

        if diff.deltas().count() == 0 {
            return Ok(());
        }

        let mut patch = git2::Patch::from_diff(&diff, 0)?
            .ok_or_else(|| GitError::Git("No patch found for file".to_string()))?;

        let buf = patch.to_buf()?;
        let full = std::str::from_utf8(&buf)
            .map_err(|e| GitError::Git(e.to_string()))?;

        let partial = extract_hunk_as_patch(full, hunk_idx)?;
        let filtered = git2::Diff::from_buffer(partial.as_bytes())?;
        repo.apply(&filtered, git2::ApplyLocation::Index, None)?;
        Ok(())
    }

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

        // Get parent commit (None if empty repo)
        let parent_commit = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        let parents: Vec<&git2::Commit<'_>> = parent_commit.iter().collect();

        let oid = repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parents)?;
        Ok(oid.to_string())
    }

    // ── Task 6: Branch CRUD + checkout ──────────────────────────────────────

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
            Err(GitError::Git("Cannot delete the currently checked out branch".to_string()))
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

    // ── Task 7: Merge + Rebase ───────────────────────────────────────────────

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
            conflicts.push(ConflictFile {
                path,
                ours: String::new(),
                theirs: String::new(),
                base: None,
            });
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
                Some(Err(e)) => return Err(e.into()),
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
        Ok(RebaseResult {
            success: true,
            conflicts: vec![],
            current_commit: None,
            total_commits: None,
        })
    }

    // ── Task 8: Cherry-pick, Revert, Reset ──────────────────────────────────

    pub fn cherry_pick(repo_path: &str, commit_sha: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let oid = git2::Oid::from_str(commit_sha)?;
        let commit = repo.find_commit(oid)?;
        repo.cherrypick(&commit, None)?;

        if repo.index()?.has_conflicts() {
            repo.cleanup_state()?;
            return Err(GitError::Git("Cherry-pick resulted in conflicts".to_string()));
        }

        let mut index = repo.index()?;
        let tree_id = index.write_tree()?;
        let tree = repo.find_tree(tree_id)?;
        let sig = repo.signature()?;
        let head = repo.head()?.peel_to_commit()?;
        let msg = commit.message().unwrap_or("Cherry-pick commit").to_string();
        repo.commit(Some("HEAD"), &sig, &sig, &msg, &tree, &[&head])?;
        repo.cleanup_state()?;
        Ok(())
    }

    pub fn revert(repo_path: &str, commit_sha: &str) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let oid = git2::Oid::from_str(commit_sha)?;
        let commit = repo.find_commit(oid)?;
        repo.revert(&commit, None)?;

        if repo.index()?.has_conflicts() {
            repo.cleanup_state()?;
            return Err(GitError::Git("Revert resulted in conflicts".to_string()));
        }

        let mut index = repo.index()?;
        let tree_id = index.write_tree()?;
        let tree = repo.find_tree(tree_id)?;
        let sig = repo.signature()?;
        let head = repo.head()?.peel_to_commit()?;
        let first_line = commit.message().unwrap_or("unknown").lines().next().unwrap_or("unknown");
        let msg = format!("Revert \"{}\"", first_line);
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

    // ── Task 9: Stash operations ─────────────────────────────────────────────

    pub fn stash_create(
        repo_path: &str,
        message: Option<&str>,
        include_untracked: bool,
        keep_index: bool,
    ) -> GitResult<()> {
        let mut repo = Repository::open(repo_path)?;
        let sig = repo.signature()?;
        let msg = message.unwrap_or("WIP stash");
        let mut flags = git2::StashFlags::DEFAULT;
        if include_untracked {
            flags |= git2::StashFlags::INCLUDE_UNTRACKED;
        }
        if keep_index {
            flags |= git2::StashFlags::KEEP_INDEX;
        }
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

    // ── Task 10: Tags, Diff, File-at-commit, Reflog, Undo ───────────────────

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

    #[allow(dead_code)]
    pub fn list_remotes(repo_path: &str) -> GitResult<Vec<(String, String)>> {
        let repo = Repository::open(repo_path)?;
        let remotes = repo.remotes()?;
        let mut result = vec![];

        for name in remotes.iter() {
            if let Some(name_str) = name {
                if let Ok(remote) = repo.find_remote(name_str) {
                    if let Some(url) = remote.url() {
                        result.push((name_str.to_string(), url.to_string()));
                    }
                }
            }
        }

        Ok(result)
    }

    pub fn push_tags(repo_path: &str, remote: &str) -> GitResult<()> {
        use crate::git::auth;
        let repo = Repository::open(repo_path)?;
        let mut git_remote = repo.find_remote(remote)?;
        let mut push_opts = git2::PushOptions::new();
        push_opts.remote_callbacks(auth::make_callbacks());
        git_remote.push(&["refs/tags/*:refs/tags/*"], Some(&mut push_opts))?;
        Ok(())
    }

    pub fn fetch(repo_path: &str, remote: Option<&str>) -> GitResult<()> {
        use crate::git::auth;
        let repo = Repository::open(repo_path)?;
        let remote_name = remote.unwrap_or("origin");
        let mut git_remote = repo.find_remote(remote_name)?;
        let mut fetch_opts = git2::FetchOptions::new();
        fetch_opts.remote_callbacks(auth::make_callbacks());
        git_remote.fetch(&[] as &[&str], Some(&mut fetch_opts), None)?;
        Ok(())
    }

    pub fn pull(repo_path: &str, remote: Option<&str>, rebase: bool) -> GitResult<()> {
        // Step 1: fetch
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
                    Some(Err(e)) => return Err(e.into()),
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
                return Err(GitError::Git("Pull resulted in merge conflicts".to_string()));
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
        use crate::git::auth;
        let repo = Repository::open(repo_path)?;
        let remote_name = remote.unwrap_or("origin");
        let mut git_remote = repo.find_remote(remote_name)?;
        let branch_name = branch
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                repo.head()
                    .ok()
                    .and_then(|h| h.shorthand().map(|s| s.to_string()))
                    .unwrap_or_else(|| "main".to_string())
            });
        let prefix = if force { "+" } else { "" };
        let refspec = format!("{}refs/heads/{}:refs/heads/{}", prefix, branch_name, branch_name);
        let mut push_opts = git2::PushOptions::new();
        push_opts.remote_callbacks(auth::make_callbacks());
        git_remote.push(&[refspec.as_str()], Some(&mut push_opts))?;
        Ok(())
    }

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
                Err(_) => None,
            }
        };

        let to_obj = repo.revparse_single(to_sha)?;
        let to_tree = to_obj.peel_to_commit()?.tree()?;

        let mut opts = DiffOptions::new();
        if let Some(p) = path {
            opts.pathspec(p);
        }

        let diff = repo.diff_tree_to_tree(from_tree.as_ref(), Some(&to_tree), Some(&mut opts))?;

        let mut buf: Vec<u8> = Vec::new();
        diff.print(git2::DiffFormat::Patch, |_d, _h, line| {
            let origin = line.origin();
            // Prefix content lines with their origin character (+/-/ )
            // Header lines (F, H, B, O) already have their own formatting
            match origin {
                '+' | '-' | ' ' => buf.push(origin as u8),
                _ => {}
            }
            buf.extend_from_slice(line.content());
            true
        })?;

        Ok(String::from_utf8_lossy(&buf).to_string())
    }

    pub fn get_workdir_diff(repo_path: &str) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let head_tree = match repo.head() {
            Ok(head) => Some(head.peel_to_commit()?.tree()?),
            Err(_) => None,
        };
        let mut opts = DiffOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .show_untracked_content(true)
            .ignore_submodules(true);
        let diff = repo.diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))?;
        let mut buf: Vec<u8> = Vec::new();
        diff.print(git2::DiffFormat::Patch, |_d, _h, line| {
            let origin = line.origin();
            match origin {
                '+' | '-' | ' ' => buf.push(origin as u8),
                _ => {}
            }
            buf.extend_from_slice(line.content());
            true
        })?;
        Ok(String::from_utf8_lossy(&buf).to_string())
    }

    pub fn get_staged_diff(repo_path: &str) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.read(false)?;

        let head_tree = match repo.head() {
            Ok(head) => Some(head.peel_to_commit()?.tree()?),
            Err(_) => None,
        };

        let diff = repo.diff_tree_to_index(head_tree.as_ref(), Some(&index), None)?;
        let mut buf: Vec<u8> = Vec::new();
        diff.print(git2::DiffFormat::Patch, |_d, _h, line| {
            match line.origin() {
                '+' | '-' | ' ' => buf.push(line.origin() as u8),
                _ => {}
            }
            buf.extend_from_slice(line.content());
            true
        })?;

        Ok(String::from_utf8_lossy(&buf).to_string())
    }

    pub fn walk_commits_range(repo_path: &str, base_sha: &str, head_sha: &str) -> GitResult<Vec<CommitInfo>> {
        let repo = Repository::open(repo_path)?;
        let mut revwalk = repo.revwalk()?;
        revwalk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)?;

        let head_oid = git2::Oid::from_str(head_sha)
            .map_err(|e| GitError::Git(format!("Invalid head SHA: {}", e.message())))?;
        revwalk.push(head_oid)?;

        let base_oid = git2::Oid::from_str(base_sha)
            .map_err(|e| GitError::Git(format!("Invalid base SHA: {}", e.message())))?;
        revwalk.hide(base_oid)?;

        let mut commits = Vec::new();
        for oid_result in revwalk {
            let oid = oid_result?;
            let commit = repo.find_commit(oid)?;
            let parents = (0..commit.parent_count())
                .filter_map(|i| commit.parent_id(i).ok().map(|p| p.to_string()))
                .collect();
            let author = commit.author();
            commits.push(CommitInfo {
                sha: oid.to_string(),
                parents,
                author: author.name().unwrap_or("Unknown").to_string(),
                author_email: author.email().unwrap_or("").to_string(),
                date: commit.time().seconds() as u64,
                message: commit.message().unwrap_or("").to_string(),
                message_short: commit.summary().unwrap_or("").to_string(),
                refs: vec![],
            });
        }
        Ok(commits)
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
            .ok_or_else(|| GitError::Git("No reflog entries — nothing to undo".to_string()))?;
        let prev_oid = entry.id_old();
        if prev_oid == git2::Oid::zero() {
            return Err(GitError::Git("No previous state to restore".to_string()));
        }
        let commit = repo.find_commit(prev_oid)?;
        repo.reset(commit.as_object(), git2::ResetType::Mixed, None)?;
        Ok(())
    }

    pub fn stage_lines(
        repo_path: &str,
        path: &str,
        line_ranges: Vec<(usize, usize)>,
    ) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut diff_opts = DiffOptions::new();
        diff_opts.pathspec(path);
        let index = repo.index()?;
        let diff = repo.diff_index_to_workdir(Some(&index), Some(&mut diff_opts))?;

        if diff.deltas().count() == 0 {
            return Ok(());
        }

        let mut patch = git2::Patch::from_diff(&diff, 0)?
            .ok_or_else(|| GitError::Git("No patch found".to_string()))?;
        let buf = patch.to_buf()?;
        let full = std::str::from_utf8(&buf)
            .map_err(|e| GitError::Git(e.to_string()))?;

        let selected: std::collections::HashSet<usize> = line_ranges
            .iter()
            .flat_map(|(a, b)| *a..=*b)
            .collect();

        let mut out_lines: Vec<String> = Vec::new();
        let mut new_line_num: usize = 0;

        for line in full.lines() {
            if line.starts_with("diff ")
                || line.starts_with("index ")
                || line.starts_with("--- ")
                || line.starts_with("+++ ")
            {
                out_lines.push(line.to_string());
            } else if line.starts_with("@@") {
                out_lines.push(line.to_string());
                // Parse new_start from @@ -old +new @@
                if let Some(plus_pos) = line.find('+') {
                    let rest = &line[plus_pos + 1..];
                    let end = rest.find(|c: char| c == ',' || c == ' ').unwrap_or(rest.len());
                    new_line_num = rest[..end].parse::<usize>().unwrap_or(1).saturating_sub(1);
                }
            } else if line.starts_with('+') && !line.starts_with("+++") {
                new_line_num += 1;
                if selected.contains(&new_line_num) {
                    out_lines.push(line.to_string());
                }
                // Unselected additions are omitted (not staged)
            } else if line.starts_with('-') && !line.starts_with("---") {
                out_lines.push(line.to_string());
            } else {
                new_line_num += 1;
                out_lines.push(line.to_string());
            }
        }

        let partial = out_lines.join("\n") + "\n";
        if let Ok(filtered) = git2::Diff::from_buffer(partial.as_bytes()) {
            repo.apply(&filtered, git2::ApplyLocation::Index, None)?;
        }
        Ok(())
    }
}

fn extract_hunk_as_patch(full_patch: &str, hunk_idx: usize) -> GitResult<String> {
    let lines: Vec<&str> = full_patch.split('\n').collect();
    let mut header_lines: Vec<&str> = Vec::new();
    let mut hunk_starts: Vec<usize> = Vec::new();
    let mut in_header = true;

    for (i, line) in lines.iter().enumerate() {
        if line.starts_with("@@") {
            in_header = false;
            hunk_starts.push(i);
        } else if in_header {
            header_lines.push(line);
        }
    }

    // Fix end indices: each hunk ends where the next one starts
    let hunk_ranges: Vec<(usize, usize)> = hunk_starts
        .iter()
        .enumerate()
        .map(|(i, &start)| {
            let end = if i + 1 < hunk_starts.len() {
                hunk_starts[i + 1]
            } else {
                lines.len()
            };
            (start, end)
        })
        .collect();

    if hunk_idx >= hunk_ranges.len() {
        return Err(GitError::Git(format!(
            "Hunk index {} out of range (file has {} hunks)",
            hunk_idx,
            hunk_ranges.len()
        )));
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn init_test_repo() -> (TempDir, String) {
        let dir = TempDir::new().unwrap();
        let path = dir.path().to_string_lossy().to_string();

        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(&path)
                .output()
                .unwrap();
        };

        run(&["init"]);
        run(&["config", "user.email", "test@test.com"]);
        run(&["config", "user.name", "Test"]);

        (dir, path)
    }

    fn make_commit(path: &str, filename: &str, content: &str) {
        let file = std::path::Path::new(path).join(filename);
        std::fs::write(&file, content).unwrap();
        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(path)
                .output()
                .unwrap();
        };
        run(&["add", "."]);
        run(&["commit", "-m", &format!("add {}", filename)]);
    }

    #[test]
    fn test_open_valid_repo() {
        let (_dir, path) = init_test_repo();
        assert!(GitEngine::open_repo(&path).is_ok());
    }

    #[test]
    fn test_open_invalid_path_fails() {
        assert!(GitEngine::open_repo("/nonexistent/path/to/repo").is_err());
    }

    #[test]
    fn test_walk_commits_empty_repo() {
        let (_dir, path) = init_test_repo();
        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(100).unwrap();
        assert_eq!(commits.len(), 0);
    }

    #[test]
    fn test_walk_commits_linear() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "a");
        make_commit(&path, "b.txt", "b");
        make_commit(&path, "c.txt", "c");

        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(100).unwrap();
        assert_eq!(commits.len(), 3);
        // Newest first
        assert!(commits[0].message_short.contains("c.txt"));
    }

    #[test]
    fn test_list_branches_empty_repo() {
        let (_dir, path) = init_test_repo();
        let engine = GitEngine::open_repo(&path).unwrap();
        let branches = engine.list_branches().unwrap();
        // No branches before first commit
        assert!(branches.is_empty());
    }

    #[test]
    fn test_list_branches_after_commit() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "a");

        let engine = GitEngine::open_repo(&path).unwrap();
        let branches = engine.list_branches().unwrap();
        assert!(!branches.is_empty());
        let head = branches.iter().find(|b| b.is_head);
        assert!(head.is_some());
    }

    #[test]
    fn test_list_tags_empty() {
        let (_dir, path) = init_test_repo();
        let engine = GitEngine::open_repo(&path).unwrap();
        let tags = engine.list_tags().unwrap();
        assert!(tags.is_empty());
    }

    #[test]
    fn test_list_stashes_empty() {
        let (_dir, path) = init_test_repo();
        let mut engine = GitEngine::open_repo(&path).unwrap();
        let stashes = engine.list_stashes().unwrap();
        assert!(stashes.is_empty());
    }

    #[test]
    fn test_get_commit_details() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "hello.txt", "hello");

        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(1).unwrap();
        assert_eq!(commits.len(), 1);

        let details = engine.get_commit_details(&commits[0].sha).unwrap();
        assert_eq!(details.sha, commits[0].sha);
        assert_eq!(details.changed_files.len(), 1);
        assert_eq!(details.changed_files[0].path, "hello.txt");
        assert!(matches!(details.changed_files[0].status, FileStatus::Added));
    }

    #[test]
    fn test_repo_info() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "x.txt", "x");

        let engine = GitEngine::open_repo(&path).unwrap();
        let info = engine.get_repo_info().unwrap();
        assert!(!info.name.is_empty());
        assert!(!info.branch.is_empty());
    }

    #[test]
    fn test_get_status_clean_repo() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.is_empty());
        assert!(status.unstaged.is_empty());
        assert!(status.untracked.is_empty());
    }

    #[test]
    fn test_get_status_with_changes() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");

        // unstaged modification
        std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
        // new untracked file
        std::fs::write(format!("{}/b.txt", path), "new").unwrap();
        // staged new file
        std::fs::write(format!("{}/c.txt", path), "staged").unwrap();
        std::process::Command::new("git")
            .args(["-C", &path, "add", "c.txt"])
            .output().unwrap();

        let status = GitEngine::get_status(&path).unwrap();
        assert_eq!(status.staged.len(), 1, "should have 1 staged file");
        assert_eq!(status.staged[0].path, "c.txt");
        assert!(matches!(status.staged[0].status, FileStatus::Added));
        assert_eq!(status.unstaged.len(), 1, "should have 1 unstaged file");
        assert_eq!(status.unstaged[0].path, "a.txt");
        assert!(status.untracked.contains(&"b.txt".to_string()));
    }

    #[test]
    fn test_stage_unstage_file() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");

        std::fs::write(format!("{}/b.txt", path), "new file").unwrap();
        GitEngine::stage_file(&path, "b.txt").unwrap();

        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "b.txt"), "b.txt should be staged");

        GitEngine::unstage_file(&path, "b.txt").unwrap();
        let status2 = GitEngine::get_status(&path).unwrap();
        assert!(!status2.staged.iter().any(|f| f.path == "b.txt"), "b.txt should not be staged");
        assert!(status2.untracked.contains(&"b.txt".to_string()), "b.txt should be untracked");
    }

    #[test]
    fn test_discard_changes() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "original");

        std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        assert!(!status.unstaged.is_empty(), "should have unstaged changes");

        GitEngine::discard_changes(&path, "a.txt").unwrap();
        let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
        assert_eq!(content, "original", "file should be restored to original content");
    }

    #[test]
    fn test_stage_hunk() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "line1\nline2\nline3\n");

        // Modify the file
        std::fs::write(format!("{}/a.txt", path), "line1\nMODIFIED\nline3\n").unwrap();

        // Stage hunk 0
        GitEngine::stage_hunk(&path, "a.txt", 0).unwrap();

        let status = GitEngine::get_status(&path).unwrap();
        assert!(
            status.staged.iter().any(|f| f.path == "a.txt"),
            "a.txt should be staged after stage_hunk"
        );
    }

    #[test]
    fn test_create_commit() {
        let (_dir, path) = init_test_repo();
        // Stage a file, then commit
        std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
        GitEngine::stage_file(&path, "a.txt").unwrap();
        let sha = GitEngine::create_commit(&path, "first commit", false, false).unwrap();
        assert_eq!(sha.len(), 40, "SHA should be 40 chars");

        let repo = git2::Repository::open(&path).unwrap();
        let msg = repo.head().unwrap().peel_to_commit().unwrap().message().unwrap().to_string();
        assert!(msg.contains("first commit"));
    }

    #[test]
    fn test_amend_commit() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");

        // Amend with new message
        let _sha = GitEngine::create_commit(&path, "amended message", true, false).unwrap();

        let repo = git2::Repository::open(&path).unwrap();
        let msg = repo.head().unwrap().peel_to_commit().unwrap().message().unwrap().to_string();
        assert!(msg.contains("amended message"), "commit message should be amended");
    }

    // ── Task 6 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_branch_crud() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");

        GitEngine::create_branch(&path, "feature-x", None).unwrap();
        let repo = git2::Repository::open(&path).unwrap();
        assert!(repo.find_branch("feature-x", git2::BranchType::Local).is_ok());

        GitEngine::rename_branch(&path, "feature-x", "feature-y").unwrap();
        assert!(repo.find_branch("feature-y", git2::BranchType::Local).is_ok());

        GitEngine::delete_branch(&path, "feature-y", false).unwrap();
        assert!(repo.find_branch("feature-y", git2::BranchType::Local).is_err());
    }

    #[test]
    fn test_checkout_branch() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");
        std::process::Command::new("git").args(["-C", &path, "branch", "other"]).output().unwrap();

        GitEngine::checkout(&path, "other").unwrap();
        let repo = git2::Repository::open(&path).unwrap();
        assert_eq!(repo.head().unwrap().shorthand().unwrap(), "other");
    }

    // ── Task 7 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_merge_simple() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "base");

        // Create feature branch with a new file
        std::process::Command::new("git").args(["-C", &path, "checkout", "-b", "feature"]).output().unwrap();
        make_commit(&path, "b.txt", "feature file");

        // Get back to main/master
        let main_branch = {
            let repo = git2::Repository::open(&path).unwrap();
            if repo.find_branch("main", git2::BranchType::Local).is_ok() { "main" } else { "master" }
        };
        std::process::Command::new("git").args(["-C", &path, "checkout", main_branch]).output().unwrap();

        let result = GitEngine::merge(&path, "feature", None).unwrap();
        assert!(result.success, "merge should succeed");
        assert!(result.conflicts.is_empty(), "should have no conflicts");
    }

    // ── Task 8 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_cherry_pick() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "base");

        // Create a side branch with a unique commit
        std::process::Command::new("git").args(["-C", &path, "checkout", "-b", "side"]).output().unwrap();
        make_commit(&path, "side.txt", "side content");
        let sha_out = std::process::Command::new("git")
            .args(["-C", &path, "rev-parse", "HEAD"])
            .output().unwrap();
        let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

        // Back to main/master
        std::process::Command::new("git").args(["-C", &path, "checkout", "-"]).output().unwrap();

        GitEngine::cherry_pick(&path, &sha).unwrap();
        assert!(std::path::Path::new(&format!("{}/side.txt", path)).exists(),
            "cherry-picked file should exist");
    }

    // ── Task 9 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_stash_workflow() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "original");

        // Modify file and stash
        std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
        GitEngine::stash_create(&path, Some("test stash"), false, false).unwrap();

        // Workdir should be clean (restored to original)
        let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
        assert_eq!(content, "original", "stash should restore working tree");

        // Pop stash — modification comes back
        GitEngine::stash_pop(&path, 0).unwrap();
        let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
        assert_eq!(content, "modified", "pop should restore modification");
    }

    // ── Task 10 tests ───────────────────────────────────────────────────────

    #[test]
    fn test_create_delete_tag() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");

        let sha_out = std::process::Command::new("git")
            .args(["-C", &path, "rev-parse", "HEAD"])
            .output().unwrap();
        let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

        GitEngine::create_tag(&path, "v1.0.0", &sha, Some("Release 1.0")).unwrap();
        let repo = git2::Repository::open(&path).unwrap();
        assert!(repo.find_reference("refs/tags/v1.0.0").is_ok(), "tag should exist");

        GitEngine::delete_tag(&path, "v1.0.0").unwrap();
        assert!(repo.find_reference("refs/tags/v1.0.0").is_err(), "tag should be deleted");
    }

    #[test]
    fn test_get_diff() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "line1\nline2\n");

        let sha_out = std::process::Command::new("git")
            .args(["-C", &path, "rev-parse", "HEAD"])
            .output().unwrap();
        let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

        // Diff of initial commit (from empty tree)
        let diff = GitEngine::get_diff(&path, "", &sha, None).unwrap();
        assert!(diff.contains("+line1"), "diff should contain added lines");
        assert!(diff.contains("+line2"), "diff should contain added lines");
    }

    #[test]
    fn test_get_reflog() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");
        make_commit(&path, "b.txt", "y");

        let entries = GitEngine::get_reflog(&path, 10).unwrap();
        assert!(!entries.is_empty(), "should have reflog entries");
        assert_eq!(entries[0].sha.len(), 40, "SHA should be 40 chars");
    }
}
