//! Composing commits: working changes (staged, or everything) or a range of unpushed commits
//! are split into units — whole files, or the hunks of a modified text file — and committed
//! as groups, one commit per group, through the normal commit path (hooks, signing).
//!
//! Every commit is built in the index from trees only (the base tree plus the units chosen
//! so far), so the working tree is never touched. A failure rolls back: the branch returns
//! to where it was and the index is restored, as if nothing had been attempted.

use git2::{Delta, DiffOptions, Oid, Patch, Repository, ResetType};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{Hash, Hasher};
use std::path::Path;

use super::engine::{ensure_clean_state, resolve_commit, GitEngine};
use super::types::*;
use crate::ai::secrets;

/// Commits a recompose may rewrite at most.
const MAX_RANGE: usize = 100;
/// Diff text kept per unit (for the preview and the prompt).
const MAX_UNIT_PATCH: usize = 8000;

fn err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChangeUnit {
    /// Short id shown to the model ("u1"…).
    pub id: String,
    pub path: String,
    /// Hunk number in the file's diff; None for a whole-file unit.
    pub hunk: Option<usize>,
    /// "modified", "added", "deleted", "renamed", "binary"…; hunks: their `@@` header.
    pub label: String,
    pub patch: String,
    pub added: usize,
    pub removed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ComposeSource {
    /// `scope`: "staged" or "all" (untracked files included).
    Working { scope: String },
    /// Unpushed commits after `base` (None: the first pushed commit or merge below HEAD).
    Range { base: Option<String> },
}

#[derive(Debug, Clone, Serialize)]
pub struct ComposeSnapshot {
    pub units: Vec<ChangeUnit>,
    /// Secret-looking files: never sent, never composed (they stay as they are).
    pub excluded: Vec<String>,
    pub fingerprint: String,
    /// Range only: the commit the new commits are built on, and the subjects being replaced (newest first).
    pub base: Option<String>,
    pub commits: Vec<String>,
    /// Range only: authors of the replaced commits other than the user ("Name <email>").
    /// A new commit keeps the author of the one commit its changes come from; mixed
    /// commits are authored by the user with the others as Co-authored-by.
    pub other_authors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct UnitRef {
    pub path: String,
    pub hunk: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupSpec {
    pub message: String,
    pub units: Vec<UnitRef>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComposeOutcome {
    /// New commits, oldest first.
    pub commits: Vec<String>,
    /// Recompose: ref keeping the original commits.
    pub backup_ref: Option<String>,
    /// Paths with changes left uncommitted (dropped groups, secret-looking files).
    pub left_over: Vec<String>,
}

fn diff_options(untracked: bool) -> DiffOptions {
    let mut o = DiffOptions::new();
    o.context_lines(3).interhunk_lines(0).ignore_submodules(true);
    if untracked {
        o.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true);
    }
    o
}

fn delta_label(status: Delta) -> &'static str {
    match status {
        Delta::Added | Delta::Untracked => "added",
        Delta::Deleted => "deleted",
        Delta::Modified => "modified",
        Delta::Renamed => "renamed",
        Delta::Copied => "copied",
        Delta::Typechange => "type changed",
        _ => "changed",
    }
}

fn lossy(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn cap(text: String) -> String {
    if text.len() <= MAX_UNIT_PATCH {
        return text;
    }
    format!("{}\n[… diff shortened …]\n", crate::util::truncate_str(&text, MAX_UNIT_PATCH))
}

fn hunk_text(patch: &Patch<'_>, h: usize) -> GitResult<(String, String, usize, usize)> {
    let (hunk, lines) = patch.hunk(h)?;
    let header = lossy(hunk.header()).trim_end().to_string();
    let mut text = format!("{header}\n");
    let (mut added, mut removed) = (0, 0);
    for l in 0..lines {
        let line = patch.line_in_hunk(h, l)?;
        match line.origin() {
            '+' => added += 1,
            '-' => removed += 1,
            _ => {}
        }
        if matches!(line.origin(), '+' | '-' | ' ') {
            text.push(line.origin());
        }
        text.push_str(&lossy(line.content()));
    }
    Ok((header, text, added, removed))
}

/// Units of a diff, secret-looking files excluded, and a fingerprint of the full content.
fn units_from_diff(repo: &Repository, diff: &git2::Diff<'_>) -> GitResult<(Vec<ChangeUnit>, Vec<String>, u64)> {
    let mut units = Vec::new();
    let mut excluded = Vec::new();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    for idx in 0..diff.deltas().len() {
        let Some(delta) = diff.get_delta(idx) else { continue };
        let Some(path) = delta.new_file().path().or(delta.old_file().path()) else { continue };
        let path = path.to_string_lossy().replace('\\', "/");
        let mut patch = Patch::from_diff(diff, idx)?;
        let full = match patch.as_mut() {
            Some(p) => lossy(p.to_buf()?.as_ref()),
            None => String::new(),
        };
        path.hash(&mut hasher);
        full.hash(&mut hasher);
        delta.new_file().id().hash(&mut hasher);
        if secrets::is_secret_path(&path) || secrets::contains_secret(&full) {
            excluded.push(path);
            continue;
        }
        let binary = delta.flags().is_binary() || patch.is_none();
        let mode_change = delta.old_file().mode() != delta.new_file().mode();
        let filtered = super::lfs::filter_driver(repo, &path).is_some();
        let hunks = patch.as_ref().map_or(0, |p| p.num_hunks());
        let next_id = |units: &Vec<ChangeUnit>| format!("u{}", units.len() + 1);
        if delta.status() == Delta::Modified && !binary && !mode_change && !filtered && hunks > 1 {
            let p = patch.as_ref().expect("checked above");
            for h in 0..hunks {
                let (header, text, added, removed) = hunk_text(p, h)?;
                units.push(ChangeUnit {
                    id: next_id(&units), path: path.clone(), hunk: Some(h), label: header, patch: cap(text), added, removed,
                });
            }
        } else {
            let (_, added, removed) = patch.as_ref().and_then(|p| p.line_stats().ok()).unwrap_or((0, 0, 0));
            let label = if binary { format!("{}, binary", delta_label(delta.status())) } else { delta_label(delta.status()).to_string() };
            // A filter driver (git-crypt…) may decrypt in the work tree: the content is never shown.
            let text = if binary {
                format!("Binary file {}\n", delta_label(delta.status()))
            } else if filtered {
                format!("File handled by a filter driver, {}: content not shown\n", delta_label(delta.status()))
            } else {
                full
            };
            units.push(ChangeUnit { id: next_id(&units), path, hunk: None, label, patch: cap(text), added, removed });
        }
    }
    Ok((units, excluded, hasher.finish()))
}

fn remote_tips(repo: &Repository) -> GitResult<Vec<Oid>> {
    let mut tips = Vec::new();
    for r in repo.references_glob("refs/remotes/*")? {
        if let Some(oid) = r?.target() {
            tips.push(oid);
        }
    }
    Ok(tips)
}

fn is_pushed(repo: &Repository, tips: &[Oid], c: Oid) -> bool {
    tips.iter().any(|t| *t == c || repo.graph_descendant_of(*t, c).unwrap_or(false))
}

/// The base of a recompose and the commits above it (newest first), checked to be
/// a straight line of unpushed, non-merge commits.
fn range_base<'r>(repo: &'r Repository, head: &git2::Commit<'r>, base: Option<&str>) -> GitResult<(git2::Commit<'r>, Vec<git2::Commit<'r>>)> {
    let tips = remote_tips(repo)?;
    let wanted = base.map(|b| resolve_commit(repo, b)).transpose()?;
    let mut commits = Vec::new();
    let mut cur = head.clone();
    loop {
        if wanted.as_ref().is_some_and(|w| w.id() == cur.id()) {
            break;
        }
        if wanted.is_none() && (cur.parent_count() != 1 || is_pushed(repo, &tips, cur.id())) {
            break;
        }
        if cur.parent_count() > 1 {
            return Err(err(format!("{} is a merge commit: only a straight line of commits can be recomposed", super::engine::short_sha(cur.id()))));
        }
        if is_pushed(repo, &tips, cur.id()) {
            return Err(err(format!("{} is already pushed: recompose only rewrites unpushed commits", super::engine::short_sha(cur.id()))));
        }
        let Ok(parent) = cur.parent(0) else {
            return Err(err("The base is not an ancestor of HEAD on its first-parent line"));
        };
        commits.push(cur);
        if commits.len() > MAX_RANGE {
            return Err(err(format!("Too many commits to recompose (more than {MAX_RANGE})")));
        }
        cur = parent;
    }
    if commits.is_empty() {
        return Err(err("No unpushed commits to recompose"));
    }
    Ok((cur, commits))
}

fn empty_tree(repo: &Repository) -> GitResult<Oid> {
    Ok(repo.treebuilder(None)?.write()?)
}

fn head_tree_id(repo: &Repository) -> GitResult<Oid> {
    match repo.head().ok().and_then(|h| h.peel_to_tree().ok()) {
        Some(t) => Ok(t.id()),
        None => empty_tree(repo),
    }
}

/// The changes `source` would compose. Refuses unfinished operations and conflicts.
pub fn snapshot(repo_path: &str, source: &ComposeSource) -> GitResult<ComposeSnapshot> {
    let repo = Repository::open(repo_path)?;
    ensure_clean_state(&repo, "compose commits")?;
    if repo.index()?.has_conflicts() {
        return Err(err("Resolve the conflicts first"));
    }
    let head = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
    let mut base_out = None;
    let mut subjects = Vec::new();
    let mut other_authors = Vec::new();
    let diff = match source {
        ComposeSource::Working { scope } => {
            let tree = head.as_ref().map(|c| c.tree()).transpose()?;
            match scope.as_str() {
                "staged" => repo.diff_tree_to_index(tree.as_ref(), None, Some(&mut diff_options(false)))?,
                "all" => repo.diff_tree_to_workdir_with_index(tree.as_ref(), Some(&mut diff_options(true)))?,
                other => return Err(err(format!("Unknown scope '{other}'"))),
            }
        }
        ComposeSource::Range { base } => {
            let head = head.as_ref().ok_or_else(|| err("The repository has no commits yet"))?;
            if repo.index()?.write_tree()? != head.tree_id() {
                return Err(err("Commit or unstage your staged changes first: recompose uses the index"));
            }
            let (base_commit, commits) = range_base(&repo, head, base.as_deref())?;
            subjects = commits.iter().map(|c| c.summary().unwrap_or("").to_string()).collect();
            let me = my_email(&repo);
            for c in &commits {
                let a = c.author();
                let who = format!("{} <{}>", a.name().unwrap_or(""), a.email().unwrap_or(""));
                if a.email().map(str::to_lowercase) != me && !other_authors.contains(&who) {
                    other_authors.push(who);
                }
            }
            base_out = Some(base_commit.id().to_string());
            repo.diff_tree_to_tree(Some(&base_commit.tree()?), Some(&head.tree()?), Some(&mut diff_options(false)))?
        }
    };
    let (units, excluded, hash) = units_from_diff(&repo, &diff)?;
    let head_id = head.as_ref().map(|c| c.id().to_string()).unwrap_or_default();
    Ok(ComposeSnapshot {
        units,
        excluded,
        fingerprint: format!("{hash:016x}:{head_id}"),
        base: base_out,
        commits: subjects,
        other_authors,
    })
}

fn split_lines(data: &[u8]) -> Vec<&[u8]> {
    data.split_inclusive(|b| *b == b'\n').collect()
}

/// `old` with the chosen hunks of the `old` → `new` diff applied (same options as the
/// snapshot, so hunk numbers match); `expected` is the snapshot's hunk count.
pub(crate) fn partial_content(old: &[u8], new: &[u8], chosen: &BTreeSet<usize>, expected: usize, path: &str) -> GitResult<Vec<u8>> {
    let patch = Patch::from_buffers(old, None, new, None, Some(&mut diff_options(false)))?;
    if patch.num_hunks() != expected {
        return Err(err(format!("'{path}' changed since the commits were proposed")));
    }
    let old_lines = split_lines(old);
    let new_lines = split_lines(new);
    let bad = || err(format!("Could not split the changes of '{path}'"));
    let mut out = Vec::with_capacity(new.len().max(old.len()));
    let mut pos = 0usize;
    for h in 0..patch.num_hunks() {
        let (hunk, _) = patch.hunk(h)?;
        let (old_count, new_count) = (hunk.old_lines() as usize, hunk.new_lines() as usize);
        // A range of zero lines starts after line N rather than at it.
        let old_begin = hunk.old_start() as usize - usize::from(old_count > 0);
        let new_begin = hunk.new_start() as usize - usize::from(new_count > 0);
        out.extend(old_lines.get(pos..old_begin).ok_or_else(bad)?.concat());
        let side = if chosen.contains(&h) {
            new_lines.get(new_begin..new_begin + new_count)
        } else {
            old_lines.get(old_begin..old_begin + old_count)
        };
        out.extend(side.ok_or_else(bad)?.concat());
        pos = old_begin + old_count;
    }
    out.extend(old_lines.get(pos..).ok_or_else(bad)?.concat());
    Ok(out)
}

fn entry_of(repo: &Repository, tree: Oid, path: &str) -> Option<(Oid, u32)> {
    let tree = repo.find_tree(tree).ok()?;
    let e = tree.get_path(Path::new(path)).ok()?;
    Some((e.id(), e.filemode() as u32))
}

fn index_entry(path: &str, mode: u32, id: Oid, size: usize) -> git2::IndexEntry {
    git2::IndexEntry {
        ctime: git2::IndexTime::new(0, 0),
        mtime: git2::IndexTime::new(0, 0),
        dev: 0,
        ino: 0,
        mode,
        uid: 0,
        gid: 0,
        file_size: size as u32,
        id,
        flags: 0,
        flags_extended: 0,
        path: path.as_bytes().to_vec(),
    }
}

fn set_entry(repo: &Repository, index: &mut git2::Index, path: &str, entry: Option<(Oid, u32)>) -> GitResult<()> {
    match entry {
        Some((oid, mode)) => {
            let size = repo.find_blob(oid).map(|b| b.size()).unwrap_or(0);
            index.add(&index_entry(path, mode, oid, size))?;
        }
        None => {
            if index.get_path(Path::new(path), 0).is_some() {
                index.remove_path(Path::new(path))?;
            }
        }
    }
    Ok(())
}

/// Paths of the deltas of a diff (both sides of a rename).
fn delta_paths(diff: &git2::Diff<'_>) -> BTreeSet<String> {
    let mut paths = BTreeSet::new();
    for d in diff.deltas() {
        for f in [d.old_file(), d.new_file()] {
            if let Some(p) = f.path() {
                paths.insert(p.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    paths
}

/// Submodules included: a staged submodule bump is a change like any other here.
fn all_entries_options() -> DiffOptions {
    let mut o = DiffOptions::new();
    o.ignore_submodules(false);
    o
}

/// Paths whose entry differs between two trees.
fn changed_paths(repo: &Repository, a: Oid, b: Oid) -> GitResult<BTreeSet<String>> {
    let (a, b) = (repo.find_tree(a)?, repo.find_tree(b)?);
    Ok(delta_paths(&repo.diff_tree_to_tree(Some(&a), Some(&b), Some(&mut all_entries_options()))?))
}

/// Makes the index match `tree` by rewriting only the entries that differ, so the other
/// entries keep their flags (skip-worktree of a sparse checkout, assume-unchanged) and stat data.
fn sync_index_to_tree(repo: &Repository, index: &mut git2::Index, tree: Oid) -> GitResult<()> {
    let paths = {
        let t = repo.find_tree(tree)?;
        delta_paths(&repo.diff_tree_to_index(Some(&t), Some(index), Some(&mut all_entries_options()))?)
    };
    for p in paths {
        set_entry(repo, index, &p, entry_of(repo, tree, &p))?;
    }
    Ok(())
}

/// The index entry each path should get after composing: the 3-way merge of the old base
/// (ancestor), the new HEAD and the index before composing, so what was staged and not
/// committed stays staged on top of what was. None for a path the merge deletes; a conflict
/// falls back to the new HEAD's version (the change stays in the work tree, unstaged).
fn restored_entries(repo: &Repository, base: Oid, new_head: Oid, original: Oid, paths: &BTreeSet<String>) -> GitResult<BTreeMap<String, Option<(Oid, u32)>>> {
    let (b, h, o) = (repo.find_tree(base)?, repo.find_tree(new_head)?, repo.find_tree(original)?);
    let mut opts = git2::MergeOptions::new();
    opts.find_renames(false);
    let merged = repo.merge_trees(&b, &h, &o, Some(&opts))?;
    let mut out = BTreeMap::new();
    for p in paths {
        let path = Path::new(p);
        let entry = match merged.get_path(path, 0) {
            Some(e) => Some((e.id, e.mode)),
            None if (1..=3).any(|stage| merged.get_path(path, stage).is_some()) => entry_of(repo, new_head, p),
            None => None,
        };
        out.insert(p.clone(), entry);
    }
    Ok(out)
}

struct Trees {
    base: Oid,
    target: Oid,
}

/// The content of `path` once the `chosen` units (of all its `units`) are applied on `base`.
fn path_entry(repo: &Repository, trees: &Trees, path: &str, units: &[Option<usize>], chosen: &BTreeSet<Option<usize>>) -> GitResult<Option<(Oid, u32)>> {
    if units.iter().all(|u| chosen.contains(u)) {
        return Ok(entry_of(repo, trees.target, path));
    }
    let missing = || err(format!("'{path}' changed since the commits were proposed"));
    let (old_id, _) = entry_of(repo, trees.base, path).ok_or_else(missing)?;
    let (new_id, mode) = entry_of(repo, trees.target, path).ok_or_else(missing)?;
    let hunks: BTreeSet<usize> = chosen.iter().filter_map(|h| *h).collect();
    let data = partial_content(repo.find_blob(old_id)?.content(), repo.find_blob(new_id)?.content(), &hunks, units.len(), path)?;
    Ok(Some((repo.blob(&data)?, mode)))
}

fn my_email(repo: &Repository) -> Option<String> {
    crate::settings::repo_signature(repo).ok().and_then(|s| s.email().map(str::to_lowercase))
}

/// The commits of a recompose range (newest first) with the paths each one changed.
fn range_origins(repo: &Repository, base: Oid, head: Oid) -> GitResult<Vec<(Oid, BTreeSet<String>)>> {
    let mut out = Vec::new();
    let mut cur = repo.find_commit(head)?;
    while cur.id() != base {
        let parent = cur.parent(0)?;
        let diff = repo.diff_tree_to_tree(Some(&parent.tree()?), Some(&cur.tree()?), Some(&mut all_entries_options()))?;
        out.push((cur.id(), delta_paths(&diff)));
        cur = parent;
    }
    Ok(out)
}

const CO_AUTHOR: &str = "Co-authored-by:";

fn co_author_lines(message: &str) -> impl Iterator<Item = &str> {
    message
        .lines()
        .map(str::trim)
        .filter(|l| l.len() > CO_AUTHOR.len() && l.is_char_boundary(CO_AUTHOR.len()) && l[..CO_AUTHOR.len()].eq_ignore_ascii_case(CO_AUTHOR))
}

fn is_trailer_line(line: &str) -> bool {
    line.split_once(": ").is_some_and(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_alphanumeric() || c == '-'))
}

/// `message` with the trailers it does not have yet appended (to its trailer block when it
/// ends with one).
pub(crate) fn with_trailers(message: &str, trailers: &[String]) -> String {
    let body = message.trim_end();
    let mut missing: Vec<&str> = Vec::new();
    for t in trailers.iter().map(|t| t.trim()) {
        let present = body.lines().any(|l| l.trim().eq_ignore_ascii_case(t)) || missing.iter().any(|m| m.eq_ignore_ascii_case(t));
        if !t.is_empty() && !present {
            missing.push(t);
        }
    }
    if missing.is_empty() {
        return message.to_string();
    }
    let ends_with_trailers = body.contains("\n\n") && body.rsplit("\n\n").next().is_some_and(|p| p.lines().all(is_trailer_line));
    let sep = if ends_with_trailers { "\n" } else { "\n\n" };
    format!("{body}{sep}{}\n", missing.join("\n"))
}

/// Author and trailers of a recomposed commit made of `paths`: the author of the original
/// commit when they all come from one; otherwise the user, with the other original authors
/// and the original Co-authored-by trailers carried over.
fn recompose_identity(repo: &Repository, origins: &[(Oid, BTreeSet<String>)], paths: &BTreeSet<String>) -> GitResult<(Option<git2::Signature<'static>>, Vec<String>)> {
    let mut sources = Vec::new();
    for (id, changed) in origins.iter().rev() {
        if !changed.is_disjoint(paths) {
            sources.push(repo.find_commit(*id)?);
        }
    }
    let mut trailers: Vec<String> = Vec::new();
    for c in &sources {
        trailers.extend(co_author_lines(c.message().unwrap_or("")).map(str::to_string));
    }
    if let [only] = sources.as_slice() {
        return Ok((Some(only.author().to_owned()), trailers));
    }
    let me = my_email(repo);
    for c in &sources {
        let a = c.author();
        if a.email().map(str::to_lowercase) != me {
            trailers.push(format!("{CO_AUTHOR} {} <{}>", a.name().unwrap_or(""), a.email().unwrap_or("")));
        }
    }
    Ok((None, trailers))
}

fn validate_groups(snap: &ComposeSnapshot, groups: &[GroupSpec]) -> GitResult<()> {
    if groups.is_empty() {
        return Err(err("No commit to create"));
    }
    let mut seen = BTreeSet::new();
    for (i, g) in groups.iter().enumerate() {
        if g.message.trim().is_empty() {
            return Err(err(format!("Commit {} has no message", i + 1)));
        }
        if g.units.is_empty() {
            return Err(err(format!("Commit {} has no changes", i + 1)));
        }
        for u in &g.units {
            if !snap.units.iter().any(|x| x.path == u.path && x.hunk == u.hunk) {
                return Err(err(format!("'{}' is not among the changes being composed: compose them again", u.path)));
            }
            if !seen.insert(u.clone()) {
                return Err(err(format!("A change of '{}' is in two commits", u.path)));
            }
        }
    }
    Ok(())
}

/// The error of a failed compose, saying what the rollback could not undo and where the
/// original commits are.
fn rollback_error(e: GitError, failures: Vec<String>, head_before: Option<Oid>, backup: &Option<String>) -> GitError {
    if failures.is_empty() {
        return err(format!("{e}. Nothing was committed; your changes are as they were."));
    }
    let mut msg = format!("{e}. Rolling back failed: {}.", failures.join("; "));
    let branch_failed = failures.iter().any(|f| f.starts_with("the branch"));
    match (head_before, backup) {
        (_, Some(name)) if branch_failed => msg.push_str(&format!(" The original commits are kept in {name}.")),
        (Some(oid), _) if branch_failed => msg.push_str(&format!(" The branch was at {oid} before composing.")),
        _ => {}
    }
    err(msg)
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Creates one commit per group (oldest first). `fingerprint` must match a fresh snapshot:
/// the changes cannot have moved since the plan was made.
pub fn apply(
    repo_path: &str,
    source: &ComposeSource,
    fingerprint: &str,
    groups: &[GroupSpec],
    sign: bool,
    skip_hooks: bool,
) -> GitResult<ComposeOutcome> {
    let snap = snapshot(repo_path, source)?;
    if snap.fingerprint != fingerprint {
        return Err(err("The changes were modified since the commits were proposed: compose them again"));
    }
    validate_groups(&snap, groups)?;

    let repo = Repository::open(repo_path)?;
    let mut index = repo.index()?;
    let original_index = index.write_tree()?;
    let head_before = repo.head().ok().and_then(|h| h.target());
    let head_ref = repo.find_reference("HEAD")?.symbolic_target().map(str::to_string);
    let mut backup_ref = None;
    let origins = match (source, &snap.base, head_before) {
        (ComposeSource::Range { .. }, Some(base), Some(head)) => range_origins(&repo, Oid::from_str(base)?, head)?,
        _ => Vec::new(),
    };

    let mut units_by_path: BTreeMap<String, Vec<Option<usize>>> = BTreeMap::new();
    for u in &snap.units {
        units_by_path.entry(u.path.clone()).or_default().push(u.hunk);
    }

    // Puts the branch and the index back; returns what could not be restored.
    let restore = |repo: &Repository, index: &mut git2::Index, backup: &Option<String>| -> Vec<String> {
        let mut failures = Vec::new();
        let head = match (&head_ref, head_before) {
            (Some(name), Some(oid)) => repo.reference(name, oid, true, "compose: restore after failure").map(|_| ()),
            (None, Some(oid)) => repo.set_head_detached(oid),
            (Some(name), None) => match repo.find_reference(name) {
                Ok(mut r) => r.delete(),
                Err(_) => Ok(()),
            },
            (None, None) => Ok(()),
        };
        let head_restored = head.is_ok();
        if let Err(e) = head {
            failures.push(format!("the branch could not be moved back ({})", e.message()));
        }
        let index_result = index.read(true).map_err(GitError::from).and_then(|_| sync_index_to_tree(repo, index, original_index)).and_then(|_| index.write().map_err(GitError::from));
        if let Err(e) = index_result {
            failures.push(format!("the index could not be restored ({e})"));
        }
        // The backup is the way back to the original commits: kept unless the branch is back.
        if let (Some(name), true) = (backup, head_restored) {
            if let Ok(mut r) = repo.find_reference(name) {
                if let Err(e) = r.delete() {
                    failures.push(format!("the backup ref {name} could not be deleted ({})", e.message()));
                }
            }
        }
        failures
    };

    let prepared: GitResult<Trees> = (|| match source {
        ComposeSource::Working { scope } if scope == "all" => {
            GitEngine::stage_all(repo_path)?;
            index.read(true)?;
            Ok(Trees { base: head_tree_id(&repo)?, target: index.write_tree()? })
        }
        ComposeSource::Working { .. } => Ok(Trees { base: head_tree_id(&repo)?, target: original_index }),
        ComposeSource::Range { .. } => {
            let base = repo.find_commit(Oid::from_str(snap.base.as_deref().unwrap_or_default())?)?;
            let head = head_before.ok_or_else(|| err("The repository has no commits yet"))?;
            let mut name = format!("refs/gitsu/backup/recompose-{}", unix_secs());
            let mut n = 1;
            while repo.find_reference(&name).is_ok() {
                n += 1;
                name = format!("refs/gitsu/backup/recompose-{}-{n}", unix_secs());
            }
            repo.reference(&name, head, false, "recompose: backup of the original commits")?;
            backup_ref = Some(name);
            repo.reset(base.as_object(), ResetType::Soft, None)?;
            Ok(Trees { base: base.tree_id(), target: original_index })
        }
    })();
    let trees = match prepared {
        Ok(t) => t,
        Err(e) => {
            let failures = restore(&repo, &mut index, &backup_ref);
            if failures.is_empty() {
                return Err(e);
            }
            return Err(rollback_error(e, failures, head_before, &backup_ref));
        }
    };

    let mut chosen: BTreeMap<String, BTreeSet<Option<usize>>> = BTreeMap::new();
    let mut commits = Vec::new();
    let total = groups.len();
    let run: GitResult<()> = (|| {
        for (k, g) in groups.iter().enumerate() {
            let mut paths = BTreeSet::new();
            for u in &g.units {
                chosen.entry(u.path.clone()).or_default().insert(u.hunk);
                paths.insert(u.path.clone());
            }
            index.read(true)?;
            sync_index_to_tree(&repo, &mut index, head_tree_id(&repo)?)?;
            for p in &paths {
                let entry = path_entry(&repo, &trees, p, &units_by_path[p], &chosen[p])?;
                set_entry(&repo, &mut index, p, entry)?;
            }
            index.write()?;
            let summary = g.message.lines().next().unwrap_or("").trim();
            let (author, trailers) = if origins.is_empty() { (None, Vec::new()) } else { recompose_identity(&repo, &origins, &paths)? };
            let message = with_trailers(&g.message, &trailers);
            let sha = GitEngine::create_commit_as(repo_path, &message, false, sign, skip_hooks, author.as_ref())
                .map_err(|e| err(format!("Commit {} of {} (\"{}\"): {}", k + 1, total, summary, e)))?;
            commits.push(sha);
        }
        Ok(())
    })();
    if let Err(e) = run {
        let failures = restore(&repo, &mut index, &backup_ref);
        return Err(rollback_error(e, failures, head_before, &backup_ref));
    }

    // What was not committed keeps the state it had in the index before, merged with what
    // the new commits took of the same files. Every path the index changed counts, not only
    // the composed ones (submodule bumps, changes staged then undone in the work tree).
    let mut left_over = Vec::new();
    let finish: GitResult<()> = (|| {
        let new_head = head_tree_id(&repo)?;
        index.read(true)?;
        sync_index_to_tree(&repo, &mut index, new_head)?;
        let is_done = |path: &str| match (units_by_path.get(path), chosen.get(path)) {
            (Some(all), Some(sel)) => all.iter().all(|u| sel.contains(u)),
            _ => false,
        };
        let staged: BTreeSet<String> = changed_paths(&repo, trees.base, original_index)?.into_iter().filter(|p| !is_done(p)).collect();
        for (path, entry) in restored_entries(&repo, trees.base, new_head, original_index, &staged)? {
            set_entry(&repo, &mut index, &path, entry)?;
        }
        index.write()?;
        let all_paths = units_by_path.keys().cloned().chain(snap.excluded.iter().cloned()).collect::<BTreeSet<_>>();
        left_over = all_paths.into_iter().filter(|p| !is_done(p)).collect();
        Ok(())
    })();
    if let Err(e) = finish {
        tracing::warn!(error = %e, "compose: could not restore the index of uncommitted changes");
    }
    Ok(ComposeOutcome { commits, backup_ref, left_over })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn git(path: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(path).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> (TempDir, String) {
        let dir = TempDir::new().unwrap();
        let path = dir.path().to_string_lossy().to_string();
        git(&path, &["init", "-q", "-b", "main"]);
        git(&path, &["config", "user.email", "t@t.t"]);
        git(&path, &["config", "user.name", "T"]);
        git(&path, &["config", "commit.gpgsign", "false"]);
        git(&path, &["config", "core.autocrlf", "false"]);
        (dir, path)
    }

    fn write(path: &str, file: &str, content: &str) {
        std::fs::write(format!("{path}/{file}"), content).unwrap();
    }

    fn numbered(n: usize, changed: &[usize]) -> String {
        (1..=n).map(|i| if changed.contains(&i) { format!("line {i} changed\n") } else { format!("line {i}\n") }).collect()
    }

    fn commit_all(path: &str, msg: &str) {
        git(path, &["add", "-A"]);
        git(path, &["commit", "-q", "-m", msg]);
    }

    /// a.txt changed in two distant places, b.txt added, .env added.
    fn repo_with_changes() -> (TempDir, String) {
        let (dir, path) = repo();
        write(&path, "a.txt", &numbered(30, &[]));
        commit_all(&path, "init");
        write(&path, "a.txt", &numbered(30, &[2, 28]));
        write(&path, "b.txt", "new\n");
        write(&path, ".env", "TOKEN=secret\n");
        (dir, path)
    }

    fn refs(snap: &ComposeSnapshot, ids: &[&str]) -> Vec<UnitRef> {
        ids.iter()
            .map(|id| {
                let u = snap.units.iter().find(|u| u.id == *id).unwrap();
                UnitRef { path: u.path.clone(), hunk: u.hunk }
            })
            .collect()
    }

    fn all() -> ComposeSource {
        ComposeSource::Working { scope: "all".into() }
    }

    #[test]
    fn snapshot_splits_hunks_and_excludes_secrets() {
        let (_d, path) = repo_with_changes();
        let snap = snapshot(&path, &all()).unwrap();
        let summary: Vec<(String, Option<usize>)> = snap.units.iter().map(|u| (u.path.clone(), u.hunk)).collect();
        assert_eq!(summary, vec![("a.txt".into(), Some(0)), ("a.txt".into(), Some(1)), ("b.txt".into(), None)]);
        assert_eq!(snap.excluded, vec![".env"]);
        assert!(snap.units[0].patch.contains("+line 2 changed"));
        assert!(snap.units[0].label.starts_with("@@"));
        assert_eq!(snap.units[2].label, "added");

        let staged = snapshot(&path, &ComposeSource::Working { scope: "staged".into() }).unwrap();
        assert!(staged.units.is_empty());
    }

    #[test]
    fn partial_content_applies_chosen_hunks_only() {
        let old = numbered(30, &[]);
        let new = numbered(30, &[2, 28]);
        let first = partial_content(old.as_bytes(), new.as_bytes(), &BTreeSet::from([0]), 2, "a").unwrap();
        assert_eq!(String::from_utf8(first).unwrap(), numbered(30, &[2]));
        let second = partial_content(old.as_bytes(), new.as_bytes(), &BTreeSet::from([1]), 2, "a").unwrap();
        assert_eq!(String::from_utf8(second).unwrap(), numbered(30, &[28]));
        let both = partial_content(old.as_bytes(), new.as_bytes(), &BTreeSet::from([0, 1]), 2, "a").unwrap();
        assert_eq!(both, new.as_bytes());
        assert!(partial_content(old.as_bytes(), new.as_bytes(), &BTreeSet::new(), 3, "a").is_err());
        // Without a final newline, and with pure insertions.
        let old = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj";
        let new = "a\nX\nb\nc\nd\ne\nf\ng\nh\ni\nj\nY";
        let p = partial_content(old.as_bytes(), new.as_bytes(), &BTreeSet::from([1]), 2, "a").unwrap();
        assert_eq!(String::from_utf8(p).unwrap(), "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nY");
    }

    #[test]
    fn apply_creates_commits_from_a_mocked_answer_and_keeps_the_work_tree() {
        let (_d, path) = repo_with_changes();
        let snap = snapshot(&path, &all()).unwrap();
        let ids: Vec<String> = snap.units.iter().map(|u| u.id.clone()).collect();
        // What a model would answer: the second hunk with the new file, then the first hunk.
        let answer = r#"```json
{"commits":[{"message":"feat: add b and change the end","changes":["u3","u2"]},{"message":"fix: change line 2","changes":["u1"]}]}
```"#;
        let proposed = crate::ai::compose::parse_compose_answer(answer, &ids).unwrap();
        let groups: Vec<GroupSpec> = proposed
            .iter()
            .map(|g| GroupSpec { message: g.message.clone(), units: refs(&snap, &g.changes.iter().map(String::as_str).collect::<Vec<_>>()) })
            .collect();
        let out = apply(&path, &all(), &snap.fingerprint, &groups, false, true).unwrap();
        assert_eq!(out.commits.len(), 2);
        assert_eq!(out.left_over, vec![".env"]);
        assert_eq!(git(&path, &["log", "--format=%s", "-3"]), "fix: change line 2\nfeat: add b and change the end\ninit");
        assert_eq!(git(&path, &["show", "HEAD~1:a.txt"]) + "\n", numbered(30, &[28]));
        assert_eq!(git(&path, &["show", "HEAD:a.txt"]) + "\n", numbered(30, &[2, 28]));
        assert_eq!(git(&path, &["show", "HEAD~1:b.txt"]), "new");
        // Work tree untouched; only the secret file is left, untracked.
        assert_eq!(std::fs::read_to_string(format!("{path}/a.txt")).unwrap(), numbered(30, &[2, 28]));
        assert_eq!(git(&path, &["status", "--porcelain"]), "?? .env");
    }

    #[test]
    fn dropped_units_stay_uncommitted_and_staged_scope_keeps_them_staged() {
        let (_d, path) = repo_with_changes();
        git(&path, &["add", "a.txt", "b.txt"]);
        let source = ComposeSource::Working { scope: "staged".into() };
        let snap = snapshot(&path, &source).unwrap();
        assert_eq!(snap.units.len(), 3);
        let groups = vec![GroupSpec { message: "add b".into(), units: refs(&snap, &["u3"]) }];
        let out = apply(&path, &source, &snap.fingerprint, &groups, false, true).unwrap();
        assert_eq!(out.left_over, vec!["a.txt"]);
        assert_eq!(git(&path, &["status", "--porcelain"]), "M  a.txt\n?? .env");
    }

    #[test]
    fn stale_fingerprint_and_bad_groups_are_refused() {
        let (_d, path) = repo_with_changes();
        let snap = snapshot(&path, &all()).unwrap();
        let groups = vec![GroupSpec { message: "x".into(), units: refs(&snap, &["u1"]) }];
        write(&path, "b.txt", "changed again\n");
        let e = apply(&path, &all(), &snap.fingerprint, &groups, false, true).unwrap_err().to_string();
        assert!(e.contains("modified since"), "{e}");

        let snap = snapshot(&path, &all()).unwrap();
        let dup = vec![
            GroupSpec { message: "x".into(), units: refs(&snap, &["u1"]) },
            GroupSpec { message: "y".into(), units: refs(&snap, &["u1"]) },
        ];
        assert!(apply(&path, &all(), &snap.fingerprint, &dup, false, true).unwrap_err().to_string().contains("two commits"));
        let empty = vec![GroupSpec { message: " ".into(), units: refs(&snap, &["u1"]) }];
        assert!(apply(&path, &all(), &snap.fingerprint, &empty, false, true).unwrap_err().to_string().contains("no message"));
        assert_eq!(git(&path, &["rev-list", "--count", "HEAD"]), "1");
    }

    #[test]
    fn a_failing_commit_rolls_everything_back() {
        let (_d, path) = repo_with_changes();
        git(&path, &["add", "a.txt"]);
        let status_before = git(&path, &["status", "--porcelain"]);
        let head_before = git(&path, &["rev-parse", "HEAD"]);
        let snap = snapshot(&path, &all()).unwrap();
        // A path the snapshot never had is refused before any commit.
        let groups = vec![
            GroupSpec { message: "one".into(), units: refs(&snap, &["u1"]) },
            GroupSpec { message: "two".into(), units: vec![UnitRef { path: "nope".into(), hunk: None }] },
        ];
        assert!(apply(&path, &all(), &snap.fingerprint, &groups, false, true).is_err());
        // A commit-msg hook rejects the second commit, after the first one was made.
        let groups = vec![
            GroupSpec { message: "one".into(), units: refs(&snap, &["u1"]) },
            GroupSpec { message: "two".into(), units: refs(&snap, &["u2", "u3"]) },
        ];
        let hook_dir = format!("{path}/.git/hooks");
        std::fs::create_dir_all(&hook_dir).unwrap();
        let hook = format!("{hook_dir}/commit-msg");
        std::fs::write(&hook, "#!/bin/sh\ngrep -q two \"$1\" && exit 1\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let e = apply(&path, &all(), &snap.fingerprint, &groups, false, false).unwrap_err().to_string();
        assert!(e.contains("Commit 2 of 2"), "{e}");
        assert!(e.contains("Nothing was committed"), "{e}");
        assert_eq!(git(&path, &["rev-parse", "HEAD"]), head_before);
        assert_eq!(git(&path, &["status", "--porcelain"]), status_before);
        assert_eq!(std::fs::read_to_string(format!("{path}/a.txt")).unwrap(), numbered(30, &[2, 28]));
    }

    #[test]
    fn recompose_rewrites_unpushed_commits_with_a_backup_ref() {
        let (_d, path) = repo();
        write(&path, "a.txt", &numbered(30, &[]));
        commit_all(&path, "base");
        let base = git(&path, &["rev-parse", "HEAD"]);
        git(&path, &["update-ref", "refs/remotes/origin/main", &base]);
        write(&path, "a.txt", &numbered(30, &[2]));
        commit_all(&path, "wip 1");
        write(&path, "a.txt", &numbered(30, &[2, 28]));
        write(&path, "b.txt", "b\n");
        commit_all(&path, "wip 2");
        let old_head = git(&path, &["rev-parse", "HEAD"]);
        let old_tree = git(&path, &["rev-parse", "HEAD^{tree}"]);

        let source = ComposeSource::Range { base: None };
        let snap = snapshot(&path, &source).unwrap();
        assert_eq!(snap.base.as_deref(), Some(base.as_str()));
        assert_eq!(snap.commits, vec!["wip 2", "wip 1"]);
        assert_eq!(snap.units.len(), 3);
        let groups = vec![
            GroupSpec { message: "feat: b and line 28".into(), units: refs(&snap, &["u2", "u3"]) },
            GroupSpec { message: "fix: line 2".into(), units: refs(&snap, &["u1"]) },
        ];
        let out = apply(&path, &source, &snap.fingerprint, &groups, false, true).unwrap();
        let backup = out.backup_ref.unwrap();
        assert!(backup.starts_with("refs/gitsu/backup/recompose-"));
        assert_eq!(git(&path, &["rev-parse", &backup]), old_head);
        assert_eq!(git(&path, &["rev-parse", "HEAD^{tree}"]), old_tree);
        assert_eq!(git(&path, &["log", "--format=%s", "-3"]), "fix: line 2\nfeat: b and line 28\nbase");
        assert_eq!(git(&path, &["status", "--porcelain"]), "");
    }

    #[test]
    fn recompose_refuses_pushed_or_empty_ranges_and_staged_changes() {
        let (_d, path) = repo();
        write(&path, "a.txt", "a\n");
        commit_all(&path, "one");
        write(&path, "a.txt", "b\n");
        commit_all(&path, "two");
        let head = git(&path, &["rev-parse", "HEAD"]);
        git(&path, &["update-ref", "refs/remotes/origin/main", &head]);
        let e = snapshot(&path, &ComposeSource::Range { base: None }).unwrap_err().to_string();
        assert!(e.contains("No unpushed commits"), "{e}");
        let e = snapshot(&path, &ComposeSource::Range { base: Some("HEAD~1".into()) }).unwrap_err().to_string();
        assert!(e.contains("already pushed"), "{e}");

        git(&path, &["update-ref", "-d", "refs/remotes/origin/main"]);
        write(&path, "a.txt", "c\n");
        git(&path, &["add", "a.txt"]);
        let e = snapshot(&path, &ComposeSource::Range { base: Some("HEAD~1".into()) }).unwrap_err().to_string();
        assert!(e.contains("staged changes"), "{e}");
    }

    #[test]
    fn all_scope_keeps_a_partly_staged_file_staged_on_top_of_the_new_commit() {
        let (_d, path) = repo();
        write(&path, "a.txt", &numbered(30, &[]));
        commit_all(&path, "init");
        // Index: line 2 changed; work tree: lines 2 and 28 changed.
        write(&path, "a.txt", &numbered(30, &[2]));
        git(&path, &["add", "a.txt"]);
        write(&path, "a.txt", &numbered(30, &[2, 28]));
        let snap = snapshot(&path, &all()).unwrap();
        let groups = vec![GroupSpec { message: "line 28".into(), units: refs(&snap, &["u2"]) }];
        apply(&path, &all(), &snap.fingerprint, &groups, false, true).unwrap();
        assert_eq!(git(&path, &["show", "HEAD:a.txt"]) + "\n", numbered(30, &[28]));
        // Committing the staged state next must not revert line 28.
        assert_eq!(git(&path, &["show", ":a.txt"]) + "\n", numbered(30, &[2, 28]));
        assert_eq!(git(&path, &["status", "--porcelain"]), "M  a.txt");
    }

    #[test]
    fn index_only_changes_and_submodule_bumps_survive_composing() {
        let (_d, path) = repo();
        write(&path, "a.txt", "a\n");
        write(&path, "b.txt", "b\n");
        commit_all(&path, "init");
        let head = git(&path, &["rev-parse", "HEAD"]);
        // b.txt: a change staged, then undone in the work tree (only the index has it).
        write(&path, "b.txt", "staged b\n");
        git(&path, &["add", "b.txt"]);
        write(&path, "b.txt", "b\n");
        // A staged submodule entry (gitlink), which the snapshot leaves out.
        git(&path, &["update-index", "--add", "--cacheinfo", &format!("160000,{head},sub")]);
        write(&path, "a.txt", "changed a\n");
        for source in [all(), ComposeSource::Working { scope: "staged".into() }] {
            if matches!(&source, ComposeSource::Working { scope } if scope == "staged") {
                write(&path, "a.txt", "changed again\n");
                git(&path, &["add", "a.txt"]);
            }
            let snap = snapshot(&path, &source).unwrap();
            let groups = vec![GroupSpec { message: "a".into(), units: refs(&snap, &["u1"]) }];
            assert_eq!(snap.units[0].path, "a.txt");
            apply(&path, &source, &snap.fingerprint, &groups, false, true).unwrap();
            assert_eq!(git(&path, &["show", ":b.txt"]), "staged b");
            assert!(git(&path, &["ls-files", "-s", "sub"]).starts_with("160000"));
        }
    }

    #[test]
    fn composing_keeps_skip_worktree_flags_of_other_files() {
        let (_d, path) = repo_with_changes();
        write(&path, "c.txt", "c\n");
        git(&path, &["add", "c.txt"]);
        git(&path, &["commit", "-q", "-m", "c"]);
        git(&path, &["update-index", "--skip-worktree", "c.txt"]);
        let snap = snapshot(&path, &all()).unwrap();
        let groups = vec![GroupSpec { message: "b".into(), units: refs(&snap, &["u3"]) }];
        apply(&path, &all(), &snap.fingerprint, &groups, false, true).unwrap();
        assert!(git(&path, &["ls-files", "-v", "c.txt"]).starts_with("S "), "skip-worktree flag lost");
    }

    #[test]
    fn rollback_errors_are_reported_with_the_way_back() {
        let ok = rollback_error(err("Commit 2 of 2: rejected"), vec![], None, &None).to_string();
        assert!(ok.contains("Nothing was committed"), "{ok}");
        let oid = Oid::from_str("0123456789012345678901234567890123456789").unwrap();
        let backup = Some("refs/gitsu/backup/recompose-1".to_string());
        let failed = rollback_error(err("x"), vec!["the branch could not be moved back (locked)".into()], Some(oid), &backup).to_string();
        assert!(!failed.contains("Nothing was committed"), "{failed}");
        assert!(failed.contains("Rolling back failed: the branch could not be moved back (locked)"), "{failed}");
        assert!(failed.contains("kept in refs/gitsu/backup/recompose-1"), "{failed}");
        let index_only = rollback_error(err("x"), vec!["the index could not be restored (io)".into()], Some(oid), &None).to_string();
        assert!(index_only.contains("index could not be restored") && !index_only.contains("branch was at"), "{index_only}");
        let detached = rollback_error(err("x"), vec!["the branch could not be moved back (y)".into()], Some(oid), &None).to_string();
        assert!(detached.contains("was at 0123456789"), "{detached}");
    }

    #[test]
    fn trailers_are_appended_once() {
        let t = vec!["Co-authored-by: A <a@a.a>".to_string(), "co-authored-by: a <A@a.a>".to_string()];
        assert_eq!(with_trailers("fix: x", &t), "fix: x\n\nCo-authored-by: A <a@a.a>\n");
        assert_eq!(with_trailers("fix: x\n\nbody\n\nSigned-off-by: Me <m@m.m>\n", &t), "fix: x\n\nbody\n\nSigned-off-by: Me <m@m.m>\nCo-authored-by: A <a@a.a>\n");
        assert_eq!(with_trailers("fix: x\n\nCo-authored-by: A <a@a.a>", &t), "fix: x\n\nCo-authored-by: A <a@a.a>");
        assert_eq!(with_trailers("fix: x", &[]), "fix: x");
    }

    #[test]
    fn recompose_keeps_authors_dates_and_co_authors() {
        let (_d, path) = repo();
        write(&path, "a.txt", "a\n");
        commit_all(&path, "base");
        let base = git(&path, &["rev-parse", "HEAD"]);
        git(&path, &["update-ref", "refs/remotes/origin/main", &base]);
        write(&path, "c.txt", "c\n");
        git(&path, &["add", "-A"]);
        git(&path, &["commit", "-q", "-m", "wip other", "--author", "Other <o@o.o>", "--date", "2020-01-02T03:04:05Z"]);
        write(&path, "a.txt", "a2\n");
        write(&path, "b.txt", "b\n");
        git(&path, &["add", "-A"]);
        git(&path, &["commit", "-q", "-m", "wip mine\n\nCo-authored-by: Pair <p@p.p>"]);

        let source = ComposeSource::Range { base: None };
        let snap = snapshot(&path, &source).unwrap();
        assert_eq!(snap.other_authors, vec!["Other <o@o.o>"]);
        let unit = |p: &str| snap.units.iter().find(|u| u.path == p).map(|u| UnitRef { path: u.path.clone(), hunk: u.hunk }).unwrap();
        let groups = vec![
            GroupSpec { message: "feat: c".into(), units: vec![unit("c.txt")] },
            GroupSpec { message: "feat: a and b".into(), units: vec![unit("a.txt"), unit("b.txt")] },
        ];
        apply(&path, &source, &snap.fingerprint, &groups, false, true).unwrap();
        assert_eq!(git(&path, &["log", "-1", "--format=%an <%ae> %aI", "HEAD~1"]), "Other <o@o.o> 2020-01-02T03:04:05Z");
        assert_eq!(git(&path, &["log", "-1", "--format=%cn", "HEAD~1"]), "T");
        assert_eq!(git(&path, &["log", "-1", "--format=%an", "HEAD"]), "T");
        assert_eq!(git(&path, &["log", "-1", "--format=%B", "HEAD"]), "feat: a and b\n\nCo-authored-by: Pair <p@p.p>");

        // A commit mixing both originals is the user's, with the other author credited.
        let (_d2, path) = repo();
        write(&path, "a.txt", "a\n");
        commit_all(&path, "base");
        let base = git(&path, &["rev-parse", "HEAD"]);
        git(&path, &["update-ref", "refs/remotes/origin/main", &base]);
        write(&path, "c.txt", "c\n");
        git(&path, &["add", "-A"]);
        git(&path, &["commit", "-q", "-m", "wip other", "--author", "Other <o@o.o>"]);
        write(&path, "a.txt", "a2\n");
        commit_all(&path, "wip mine");
        let snap = snapshot(&path, &source).unwrap();
        let all_units: Vec<UnitRef> = snap.units.iter().map(|u| UnitRef { path: u.path.clone(), hunk: u.hunk }).collect();
        apply(&path, &source, &snap.fingerprint, &[GroupSpec { message: "feat: all".into(), units: all_units }], false, true).unwrap();
        assert_eq!(git(&path, &["log", "-1", "--format=%an|%B", "HEAD"]), "T|feat: all\n\nCo-authored-by: Other <o@o.o>");
    }

    #[test]
    fn filtered_files_compose_without_showing_their_content() {
        let (_d, path) = repo();
        write(&path, ".gitattributes", "vault.txt filter=git-crypt\n");
        write(&path, "vault.txt", "old\n");
        commit_all(&path, "init");
        write(&path, "vault.txt", "decrypted plain text\n");
        write(&path, "ci.yml", "token: glpat-abcdefghij0123456789\n");
        let snap = snapshot(&path, &all()).unwrap();
        let unit = snap.units.iter().find(|u| u.path == "vault.txt").unwrap();
        assert!(!unit.patch.contains("decrypted"), "{}", unit.patch);
        assert!(unit.patch.contains("filter driver"));
        assert_eq!(snap.excluded, vec!["ci.yml"]);
    }
}
