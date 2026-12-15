//! Commit graph data: the history walk from the visible refs (hide / solo), paged over a
//! cached walk order, full-history search, per-commit diff stats and the uncommitted
//! changes of the other worktrees.
use git2::{DiffOptions, Oid, Repository, Sort, Status, StatusOptions};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::engine::{commit_info, WIP_SHA};
use super::types::*;

/// Which refs start the history walk. Entries of `hidden` are full ref names
/// ("refs/heads/topic", "refs/tags/v1") or prefixes ending in '/' ("refs/remotes/origin/",
/// "refs/tags/"); "HEAD" hides a detached HEAD. With `solo` set, only those refs (and HEAD,
/// unless hidden) start the walk.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct GraphFilter {
    pub hidden: Vec<String>,
    pub solo: Vec<String>,
}

impl GraphFilter {
    fn hides(&self, name: &str) -> bool {
        self.hidden.iter().any(|h| h == name || (h.ends_with('/') && name.starts_with(h.as_str())))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitPage {
    /// Commits `skip..skip + limit` of the walk; the WIP pseudo-commit comes first on the
    /// first page when the working tree has changes and HEAD is visible.
    pub commits: Vec<CommitInfo>,
    /// Commits in the whole walk (WIP excluded).
    pub total: usize,
    /// Identifies the walk (repository, refs and HEAD): pages of different walks don't mix.
    pub walk_id: String,
    /// The caller's `known_walk` is still current: `commits` only holds the WIP row (when the
    /// working tree has changes) and the rows already loaded can be kept.
    pub unchanged: bool,
}

struct Walk {
    id: String,
    oids: Arc<Vec<Oid>>,
    head: Option<Oid>,
    head_visible: bool,
    /// Ref labels per commit, hidden refs left out.
    labels: HashMap<Oid, Vec<RefInfo>>,
}

const WALK_CACHE_SIZE: usize = 6;

/// Most recent walk orders by (repository, start points). A walk with topological sorting
/// visits the whole history before yielding anything, so paging re-uses the order instead of
/// walking again for every page; any ref move changes the start points and the key.
type WalkCache = Mutex<VecDeque<(String, Arc<Vec<Oid>>)>>;

fn walk_cache() -> &'static WalkCache {
    static CACHE: OnceLock<WalkCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn label_kind(name: &str) -> Option<(&'static str, &str)> {
    if let Some(s) = name.strip_prefix("refs/heads/") {
        Some(("branch", s))
    } else if let Some(s) = name.strip_prefix("refs/remotes/") {
        Some(("remote", s))
    } else {
        name.strip_prefix("refs/tags/").map(|s| ("tag", s))
    }
}

fn open_walk(repo_path: &str, filter: &GraphFilter) -> GitResult<(Repository, Walk)> {
    let repo = Repository::open(repo_path)?;
    let (head, head_name) = match repo.head() {
        Ok(h) => (h.target(), h.is_branch().then(|| h.name().map(str::to_string)).flatten()),
        Err(_) => (None, None),
    };
    let head_visible = head.is_some() && !filter.hides(head_name.as_deref().unwrap_or("HEAD"));

    let mut starts: Vec<Oid> = Vec::new();
    let mut labels: HashMap<Oid, Vec<RefInfo>> = HashMap::new();
    let solo: HashSet<&str> = filter.solo.iter().map(String::as_str).collect();
    for r in repo.references()?.flatten() {
        let Some(name) = r.name() else { continue };
        let Some((kind, short)) = label_kind(name) else { continue };
        // Symbolic remote refs like origin/HEAD are not branches.
        if kind == "remote" && (short.ends_with("/HEAD") || r.symbolic_target().is_some()) {
            continue;
        }
        if filter.hides(name) {
            continue;
        }
        let Ok(commit) = r.peel_to_commit() else { continue };
        let oid = commit.id();
        if solo.is_empty() || solo.contains(name) {
            starts.push(oid);
        }
        let is_head = kind == "branch" && head_name.as_deref() == Some(name);
        labels.entry(oid).or_default().push(RefInfo { name: short.to_string(), kind: kind.to_string(), is_head });
    }
    if head_visible {
        starts.extend(head);
    }
    starts.sort();
    starts.dedup();
    for refs in labels.values_mut() {
        refs.sort_by_key(|r| match (r.is_head, r.kind.as_str()) {
            (true, _) => 0,
            (_, "branch") => 1,
            (_, "remote") => 2,
            _ => 3,
        });
    }

    let mut hasher = DefaultHasher::new();
    crate::repo_manager::path_key(repo_path).hash(&mut hasher);
    starts.hash(&mut hasher);
    // A deepened shallow clone has more history behind the same start points.
    std::fs::metadata(repo.path().join("shallow")).and_then(|m| m.modified()).ok().hash(&mut hasher);
    let key = format!("{:016x}", hasher.finish());
    // The walk id also covers the labels and HEAD: a branch created on a commit that is
    // already a start point changes the rows without changing the order.
    let mut label_list: Vec<(&Oid, &Vec<RefInfo>)> = labels.iter().collect();
    label_list.sort_by_key(|(o, _)| **o);
    for (oid, refs) in label_list {
        oid.hash(&mut hasher);
        for r in refs {
            (&r.name, &r.kind, r.is_head).hash(&mut hasher);
        }
    }
    (head, head_visible).hash(&mut hasher);
    let id = format!("{:016x}", hasher.finish());

    let cached = {
        let cache = crate::util::lock(walk_cache());
        cache.iter().find(|(k, _)| *k == key).map(|(_, o)| o.clone())
    };
    let oids = match cached {
        Some(o) => o,
        None => {
            let mut revwalk = repo.revwalk()?;
            for oid in &starts {
                revwalk.push(*oid)?;
            }
            revwalk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)?;
            let oids = Arc::new(revwalk.collect::<Result<Vec<_>, _>>()?);
            let mut cache = crate::util::lock(walk_cache());
            cache.retain(|(k, _)| *k != key);
            cache.push_front((key, oids.clone()));
            cache.truncate(WALK_CACHE_SIZE);
            oids
        }
    };
    Ok((repo, Walk { id, oids, head, head_visible, labels }))
}

fn has_changes(repo: &Repository) -> bool {
    let mut opts = StatusOptions::new();
    opts.include_untracked(true).include_ignored(false);
    repo.statuses(Some(&mut opts)).map(|s| !s.is_empty()).unwrap_or(false)
}

/// A page of the graph history; `limit` None loads everything from `skip`.
#[cfg(test)]
pub fn graph_page(repo_path: &str, filter: &GraphFilter, skip: usize, limit: Option<usize>) -> GitResult<CommitPage> {
    graph_page_since(repo_path, filter, skip, limit, None)
}

/// `graph_page`; a first page whose walk is still `known_walk` comes back `unchanged`
/// without its commits (a refresh then costs a status check instead of the whole history).
pub fn graph_page_since(
    repo_path: &str,
    filter: &GraphFilter,
    skip: usize,
    limit: Option<usize>,
    known_walk: Option<&str>,
) -> GitResult<CommitPage> {
    let (repo, mut walk) = open_walk(repo_path, filter)?;
    let unchanged = skip == 0 && known_walk == Some(walk.id.as_str());
    let total = walk.oids.len();
    let start = skip.min(total);
    let end = limit.map_or(total, |l| start.saturating_add(l).min(total));
    let mut commits = Vec::with_capacity(end - start + 1);

    // An unborn branch has no HEAD commit but can still have changes (rootless WIP).
    let head_shown = walk.head_visible || (walk.head.is_none() && filter.solo.is_empty());
    if skip == 0 && head_shown && has_changes(&repo) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        commits.push(CommitInfo {
            sha: WIP_SHA.to_string(),
            parents: walk.head.map(|h| h.to_string()).into_iter().collect(),
            author: String::new(),
            author_email: String::new(),
            date: now,
            message: "WIP".to_string(),
            message_short: "WIP".to_string(),
            refs: vec![],
        });
    }
    if unchanged {
        return Ok(CommitPage { commits, total, walk_id: walk.id, unchanged });
    }
    for oid in &walk.oids[start..end] {
        let commit = repo.find_commit(*oid)?;
        let refs = walk.labels.remove(oid).unwrap_or_default();
        commits.push(commit_info(&commit, refs));
    }
    Ok(CommitPage { commits, total, walk_id: walk.id, unchanged })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Located {
    pub sha: String,
    /// Position in the graph walk (WIP excluded).
    pub index: usize,
}

/// Where `rev` (a SHA, a SHA prefix or a ref name) is in the graph walk; None when it is not
/// part of the visible history.
pub fn locate(repo_path: &str, filter: &GraphFilter, rev: &str) -> GitResult<Option<Located>> {
    let (repo, walk) = open_walk(repo_path, filter)?;
    let Ok(commit) = super::engine::resolve_commit(&repo, rev.trim()) else { return Ok(None) };
    let oid = commit.id();
    Ok(walk.oids.iter().position(|o| *o == oid).map(|index| Located { sha: oid.to_string(), index }))
}

// ── Search ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct SearchQuery {
    /// Free text plus `author:`, `message:`, `sha:` and `file:` (or `path:`) terms; values with
    /// spaces in double quotes.
    pub text: String,
    /// Author filter: e-mails (or names when there is no e-mail), any of them matches.
    pub authors: Vec<String>,
}

#[derive(Debug, Default, PartialEq)]
pub struct ParsedQuery {
    pub free: String,
    pub author: Vec<String>,
    pub message: Vec<String>,
    pub sha: Vec<String>,
    pub file: Vec<String>,
    pub authors: HashSet<String>,
}

impl ParsedQuery {
    pub fn is_empty(&self) -> bool {
        self.free.is_empty()
            && self.author.is_empty()
            && self.message.is_empty()
            && self.sha.is_empty()
            && self.file.is_empty()
            && self.authors.is_empty()
    }
}

/// Splits `key:value` terms out of the query; the rest, lowercased, is one free phrase.
pub fn parse_query(q: &SearchQuery) -> ParsedQuery {
    let mut out = ParsedQuery {
        authors: q.authors.iter().map(|a| a.trim().to_lowercase()).filter(|a| !a.is_empty()).collect(),
        ..Default::default()
    };
    let mut free: Vec<String> = Vec::new();
    let text = q.text.trim();
    let mut rest = text;
    while !rest.is_empty() {
        let trimmed = rest.trim_start();
        if trimmed.is_empty() {
            break;
        }
        let word_end = trimmed.find(char::is_whitespace).unwrap_or(trimmed.len());
        let word = &trimmed[..word_end];
        let key = word.split_once(':').map(|(k, _)| k.to_lowercase());
        let target = match key.as_deref() {
            Some("author") | Some("committer") => Some(&mut out.author),
            Some("message") | Some("msg") => Some(&mut out.message),
            Some("sha") | Some("commit") => Some(&mut out.sha),
            Some("file") | Some("path") => Some(&mut out.file),
            _ => None,
        };
        match target {
            Some(list) => {
                let after = &trimmed[word.find(':').unwrap_or(0) + 1..];
                let (value, consumed) = if let Some(quoted) = after.strip_prefix('"') {
                    match quoted.find('"') {
                        Some(end) => (&quoted[..end], end + 2),
                        None => (quoted, after.len()),
                    }
                } else {
                    let end = after.find(char::is_whitespace).unwrap_or(after.len());
                    (&after[..end], end)
                };
                let value = value.trim().to_lowercase();
                if !value.is_empty() {
                    list.push(value);
                }
                rest = &after[consumed.min(after.len())..];
            }
            None => {
                free.push(word.to_string());
                rest = &trimmed[word_end..];
            }
        }
    }
    out.free = free.join(" ").to_lowercase();
    out
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchHit {
    pub sha: String,
    /// Position in the graph walk (row order without WIP and stashes).
    pub index: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchPage {
    pub hits: Vec<SearchHit>,
    /// Walk position to continue from.
    pub next: usize,
    pub done: bool,
    pub total: usize,
    pub walk_id: String,
}

/// Memory the changed-path cache may use (path bytes plus per-entry overhead).
const PATH_CACHE_BYTES: usize = 64 * 1024 * 1024;

type PathKey = (u64, Oid);

/// Changed paths per commit and repository, least recently used entries evicted first once
/// `limit` bytes are used. Entries are dropped when their repository is closed.
struct PathCache {
    limit: usize,
    bytes: usize,
    tick: u64,
    map: HashMap<PathKey, (Arc<Vec<String>>, u64)>,
    /// Use order: (key, tick); stale pairs (the entry was used again later) are skipped.
    order: VecDeque<(PathKey, u64)>,
}

fn entry_cost(paths: &[String]) -> usize {
    64 + paths.iter().map(|p| p.len() + 32).sum::<usize>()
}

impl PathCache {
    fn new(limit: usize) -> Self {
        PathCache { limit, bytes: 0, tick: 0, map: HashMap::new(), order: VecDeque::new() }
    }

    fn get(&mut self, key: PathKey) -> Option<Arc<Vec<String>>> {
        self.tick += 1;
        let tick = self.tick;
        let (paths, used) = self.map.get_mut(&key)?;
        *used = tick;
        let paths = paths.clone();
        self.order.push_back((key, tick));
        if self.order.len() > 4 * self.map.len() + 1024 {
            let mut live: Vec<(PathKey, u64)> = self.map.iter().map(|(k, (_, t))| (*k, *t)).collect();
            live.sort_by_key(|(_, t)| *t);
            self.order = live.into();
        }
        Some(paths)
    }

    fn insert(&mut self, key: PathKey, paths: Arc<Vec<String>>) {
        self.tick += 1;
        self.bytes += entry_cost(&paths);
        if let Some((old, _)) = self.map.insert(key, (paths, self.tick)) {
            self.bytes -= entry_cost(&old);
        }
        self.order.push_back((key, self.tick));
        while self.bytes > self.limit {
            let Some((k, t)) = self.order.pop_front() else { break };
            if self.map.get(&k).is_some_and(|(_, used)| *used == t) {
                if let Some((old, _)) = self.map.remove(&k) {
                    self.bytes -= entry_cost(&old);
                }
            }
        }
    }

    fn forget(&mut self, repo: u64) {
        self.map.retain(|(r, _), _| *r != repo);
        self.order.retain(|((r, _), _)| *r != repo);
        self.bytes = self.map.values().map(|(p, _)| entry_cost(p)).sum();
    }
}

fn path_cache() -> &'static Mutex<PathCache> {
    static CACHE: OnceLock<Mutex<PathCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(PathCache::new(PATH_CACHE_BYTES)))
}

fn repo_tag(repo_path: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    crate::repo_manager::path_key(repo_path).hash(&mut hasher);
    hasher.finish()
}

/// Drops the caches kept for a repository (its tab was closed).
pub fn forget_repo(repo_path: &str) {
    crate::util::lock(path_cache()).forget(repo_tag(repo_path));
    crate::util::lock(wip_scans()).clear();
}

/// Paths a commit changes, lowercased, like `git log -- <path>` sees them: against its
/// parent, and for a merge only the paths that differ from every parent (a merge that took a
/// file as is from one side did not change it).
fn changed_paths(repo: &Repository, tag: u64, commit: &git2::Commit<'_>) -> GitResult<Arc<Vec<String>>> {
    let key = (tag, commit.id());
    if let Some(p) = crate::util::lock(path_cache()).get(key) {
        return Ok(p);
    }
    let tree = commit.tree()?;
    let mut opts = DiffOptions::new();
    opts.ignore_submodules(true);
    let delta_paths = |parent_tree: Option<&git2::Tree<'_>>, opts: &mut DiffOptions| -> GitResult<Vec<String>> {
        let diff = repo.diff_tree_to_tree(parent_tree, Some(&tree), Some(opts))?;
        let mut paths: Vec<String> = Vec::new();
        for d in diff.deltas() {
            for f in [d.old_file(), d.new_file()] {
                if let Some(p) = f.path().and_then(|p| p.to_str()) {
                    let p = p.to_lowercase();
                    if !paths.contains(&p) {
                        paths.push(p);
                    }
                }
            }
        }
        Ok(paths)
    };
    let mut paths = match commit.parent(0) {
        Ok(p) => delta_paths(Some(&p.tree()?), &mut opts)?,
        Err(_) => delta_paths(None, &mut opts)?,
    };
    for parent in commit.parents().skip(1) {
        if paths.is_empty() {
            break;
        }
        let other = delta_paths(Some(&parent.tree()?), &mut opts)?;
        paths.retain(|p| other.contains(p));
    }
    let paths = Arc::new(paths);
    crate::util::lock(path_cache()).insert(key, paths.clone());
    Ok(paths)
}

fn sig_matches(sig: &git2::Signature<'_>, term: &str) -> bool {
    let has = |s: Option<&str>| s.is_some_and(|s| s.to_lowercase().contains(term));
    has(sig.name()) || has(sig.email())
}

fn commit_matches(repo: &Repository, tag: u64, commit: &git2::Commit<'_>, q: &ParsedQuery) -> GitResult<bool> {
    let sha = commit.id().to_string();
    let author = commit.author();
    let committer = commit.committer();
    if !q.authors.is_empty() {
        let email = author.email().unwrap_or("").trim().to_lowercase();
        let name = author.name().unwrap_or("").trim().to_lowercase();
        let key = if email.is_empty() { name } else { email };
        if !q.authors.contains(&key) {
            return Ok(false);
        }
    }
    let message = || commit.message().unwrap_or("").to_lowercase();
    if !q.free.is_empty() {
        let hit = sha.starts_with(&q.free)
            || message().contains(&q.free)
            || sig_matches(&author, &q.free)
            || sig_matches(&committer, &q.free);
        if !hit {
            return Ok(false);
        }
    }
    if !q.sha.iter().all(|s| sha.starts_with(s.as_str())) {
        return Ok(false);
    }
    if !q.message.is_empty() {
        let m = message();
        if !q.message.iter().all(|t| m.contains(t.as_str())) {
            return Ok(false);
        }
    }
    if !q.author.iter().all(|t| sig_matches(&author, t) || sig_matches(&committer, t)) {
        return Ok(false);
    }
    if !q.file.is_empty() {
        let paths = changed_paths(repo, tag, commit)?;
        if !q.file.iter().all(|t| paths.iter().any(|p| p.contains(t.as_str()))) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Scans the graph walk from `from` until `max_hits` matches, the end of the history or the
/// time budget: the caller continues from `next` (or stops when the query changed).
pub fn search(
    repo_path: &str,
    filter: &GraphFilter,
    query: &SearchQuery,
    from: usize,
    max_hits: usize,
    budget: Duration,
) -> GitResult<SearchPage> {
    let (repo, walk) = open_walk(repo_path, filter)?;
    let q = parse_query(query);
    let total = walk.oids.len();
    let mut hits = Vec::new();
    if q.is_empty() {
        return Ok(SearchPage { hits, next: total, done: true, total, walk_id: walk.id });
    }
    let started = Instant::now();
    let tag = repo_tag(repo_path);
    let mut i = from.min(total);
    while i < total {
        let oid = walk.oids[i];
        let commit = repo.find_commit(oid)?;
        i += 1;
        if commit_matches(&repo, tag, &commit, &q)? {
            hits.push(SearchHit { sha: oid.to_string(), index: i - 1 });
            if hits.len() >= max_hits {
                break;
            }
        }
        if started.elapsed() >= budget {
            break;
        }
    }
    Ok(SearchPage { hits, next: i, done: i >= total, total, walk_id: walk.id })
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthorCount {
    pub name: String,
    pub email: String,
    pub commits: usize,
}

/// Distinct authors (by e-mail, case-insensitive) of the graph walk, most commits first.
pub fn authors(repo_path: &str, filter: &GraphFilter) -> GitResult<Vec<AuthorCount>> {
    let (repo, walk) = open_walk(repo_path, filter)?;
    let mut by_key: HashMap<String, AuthorCount> = HashMap::new();
    for oid in walk.oids.iter() {
        let Ok(commit) = repo.find_commit(*oid) else { continue };
        let a = commit.author();
        let name = a.name().unwrap_or("").trim().to_string();
        let email = a.email().unwrap_or("").trim().to_string();
        let key = if email.is_empty() { name.to_lowercase() } else { email.to_lowercase() };
        if key.is_empty() {
            continue;
        }
        by_key.entry(key).or_insert(AuthorCount { name, email, commits: 0 }).commits += 1;
    }
    let mut list: Vec<AuthorCount> = by_key.into_values().collect();
    list.sort_by(|a, b| b.commits.cmp(&a.commits).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(list)
}

// ── Diff stats ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct CommitStats {
    pub additions: usize,
    pub deletions: usize,
    pub files: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitStatsEntry {
    pub sha: String,
    pub stats: CommitStats,
}

const STATS_CACHE_MAX: usize = 100_000;

fn stats_cache() -> &'static Mutex<HashMap<Oid, CommitStats>> {
    static CACHE: OnceLock<Mutex<HashMap<Oid, CommitStats>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Lines added / removed and files changed against the first parent, per commit (unknown or
/// invalid SHAs are skipped).
pub fn commit_stats(repo_path: &str, shas: &[String]) -> GitResult<Vec<CommitStatsEntry>> {
    let repo = Repository::open(repo_path)?;
    let mut out = Vec::with_capacity(shas.len());
    for sha in shas {
        let Ok(oid) = Oid::from_str(sha) else { continue };
        if let Some(s) = crate::util::lock(stats_cache()).get(&oid).copied() {
            out.push(CommitStatsEntry { sha: sha.clone(), stats: s });
            continue;
        }
        let Ok(commit) = repo.find_commit(oid) else { continue };
        let tree = commit.tree()?;
        let parent_tree = match commit.parent(0) {
            Ok(p) => Some(p.tree()?),
            Err(_) => None,
        };
        let mut opts = DiffOptions::new();
        opts.ignore_submodules(true);
        let diff = repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), Some(&mut opts))?;
        let st = diff.stats()?;
        let stats = CommitStats { additions: st.insertions(), deletions: st.deletions(), files: st.files_changed() };
        let mut cache = crate::util::lock(stats_cache());
        if cache.len() >= STATS_CACHE_MAX {
            cache.clear();
        }
        cache.insert(oid, stats);
        out.push(CommitStatsEntry { sha: sha.clone(), stats });
    }
    Ok(out)
}

// ── Other worktrees ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeWip {
    pub path: String,
    /// Branch short name; empty when detached.
    pub branch: String,
    pub head_sha: String,
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicted: usize,
}

/// A worktree's last status scan, reused while its HEAD and index are unchanged and the scan
/// is recent: a full status (untracked files included) of every other worktree on each
/// refresh would block for seconds on large repositories.
struct WipScan {
    head: Option<Oid>,
    index_mtime: Option<std::time::SystemTime>,
    at: Instant,
    wip: Option<WorktreeWip>,
}

/// How long a scan of an unchanged worktree (same HEAD and index) is reused.
const WIP_SCAN_TTL: Duration = Duration::from_secs(30);
/// Fresh scans per call stop after this; the other worktrees keep their previous scan.
const WIP_SCAN_BUDGET: Duration = Duration::from_millis(1500);

fn wip_scans() -> &'static Mutex<HashMap<String, WipScan>> {
    static SCANS: OnceLock<Mutex<HashMap<String, WipScan>>> = OnceLock::new();
    SCANS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Uncommitted changes of every other worktree of the repository (worktrees without changes,
/// prunable or unreadable ones are left out). Scans are cached (see `WipScan`).
pub fn worktree_wips(repo_path: &str) -> Result<Vec<WorktreeWip>, String> {
    let started = Instant::now();
    let own = Repository::open(repo_path)
        .ok()
        .and_then(|r| r.workdir().map(|p| crate::repo_manager::path_key(&p.to_string_lossy())))
        .unwrap_or_else(|| crate::repo_manager::path_key(repo_path));
    let list = super::worktrees::WorktreeEngine::list_worktrees(repo_path)?;
    let mut out = Vec::new();
    for wt in list {
        if wt.is_prunable || crate::repo_manager::path_key(&wt.path) == own {
            continue;
        }
        let Ok(repo) = Repository::open(&wt.path) else { continue };
        if repo.is_bare() {
            continue;
        }
        let key = crate::repo_manager::path_key(&wt.path);
        let head = repo.head().ok().and_then(|h| h.target());
        let index_mtime = std::fs::metadata(repo.path().join("index")).and_then(|m| m.modified()).ok();
        {
            let scans = crate::util::lock(wip_scans());
            if let Some(scan) = scans.get(&key) {
                let same = scan.head == head && scan.index_mtime == index_mtime;
                let fresh = same && scan.at.elapsed() < WIP_SCAN_TTL;
                if fresh || started.elapsed() > WIP_SCAN_BUDGET {
                    out.extend(scan.wip.clone());
                    continue;
                }
            }
        }
        let wip = scan_worktree(&repo, wt.path.clone(), wt.head_sha.clone());
        crate::util::lock(wip_scans()).insert(key, WipScan { head, index_mtime, at: Instant::now(), wip: wip.clone() });
        out.extend(wip);
    }
    Ok(out)
}

fn scan_worktree(repo: &Repository, path: String, listed_head: String) -> Option<WorktreeWip> {
    let mut opts = StatusOptions::new();
    opts.include_untracked(true).include_ignored(false).exclude_submodules(true);
    let statuses = repo.statuses(Some(&mut opts)).ok()?;
    let (mut staged, mut unstaged, mut untracked, mut conflicted) = (0, 0, 0, 0);
    for e in statuses.iter() {
        let s = e.status();
        if s.contains(Status::CONFLICTED) {
            conflicted += 1;
            continue;
        }
        if s.intersects(Status::INDEX_NEW | Status::INDEX_MODIFIED | Status::INDEX_DELETED | Status::INDEX_RENAMED | Status::INDEX_TYPECHANGE) {
            staged += 1;
        }
        if s.intersects(Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_RENAMED | Status::WT_TYPECHANGE) {
            unstaged += 1;
        }
        if s.contains(Status::WT_NEW) {
            untracked += 1;
        }
    }
    if staged + unstaged + untracked + conflicted == 0 {
        return None;
    }
    let head_sha = repo.head().ok().and_then(|h| h.target()).map(|o| o.to_string()).unwrap_or(listed_head);
    let branch = repo
        .head()
        .ok()
        .filter(|h| h.is_branch())
        .and_then(|h| h.shorthand().map(str::to_string))
        .unwrap_or_default();
    Some(WorktreeWip { path, branch, head_sha, staged, unstaged, untracked, conflicted })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap().to_string();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "Tester"]);
        git(&p, &["config", "commit.gpgsign", "false"]);
        (dir, p)
    }

    fn commit(p: &str, file: &str, msg: &str) -> String {
        std::fs::write(std::path::Path::new(p).join(file), msg).unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-qm", msg]);
        git(p, &["rev-parse", "HEAD"])
    }

    fn shas(page: &CommitPage) -> Vec<String> {
        page.commits.iter().map(|c| c.sha.clone()).collect()
    }

    /// main: a - b ; topic: b - t1 (exclusive) ; tag v1 on a side commit s1 (exclusive).
    fn branched() -> (tempfile::TempDir, String, [String; 5]) {
        let (d, p) = repo();
        let a = commit(&p, "a.txt", "a");
        let b = commit(&p, "b.txt", "b");
        git(&p, &["checkout", "-qb", "topic"]);
        let t1 = commit(&p, "t.txt", "topic work");
        git(&p, &["checkout", "-q", "--detach", &a]);
        let s1 = commit(&p, "s.txt", "side");
        git(&p, &["tag", "v1"]);
        git(&p, &["checkout", "-q", "main"]);
        (d, p, [a, b, t1, s1, String::new()])
    }

    #[test]
    fn hidden_branch_drops_its_exclusive_commits_and_label() {
        let (_d, p, [a, b, t1, s1, _]) = branched();
        let all = graph_page(&p, &GraphFilter::default(), 0, None).unwrap();
        assert_eq!(all.total, 4);
        assert!(shas(&all).contains(&t1) && shas(&all).contains(&s1));

        let f = GraphFilter { hidden: vec!["refs/heads/topic".into()], solo: vec![] };
        let page = graph_page(&p, &f, 0, None).unwrap();
        let mut got = shas(&page);
        got.sort();
        let mut want = vec![a.clone(), b.clone(), s1.clone()];
        want.sort();
        assert_eq!(got, want);
        assert_eq!(page.total, 3);
        assert!(page.commits.iter().all(|c| c.refs.iter().all(|r| r.name != "topic")));
        assert_ne!(page.walk_id, all.walk_id);

        let no_tags = GraphFilter { hidden: vec!["refs/tags/".into()], solo: vec![] };
        let page = graph_page(&p, &no_tags, 0, None).unwrap();
        assert!(!shas(&page).contains(&s1));
        assert!(shas(&page).contains(&t1));
        assert!(page.commits.iter().all(|c| c.refs.iter().all(|r| r.kind != "tag")));
    }

    #[test]
    fn known_walk_comes_back_unchanged_until_refs_or_head_move() {
        let (_d, p, [a, ..]) = branched();
        let f = GraphFilter::default();
        let first = graph_page(&p, &f, 0, None).unwrap();
        assert!(!first.unchanged);
        let again = graph_page_since(&p, &f, 0, None, Some(&first.walk_id)).unwrap();
        assert!(again.unchanged && again.commits.is_empty(), "no rows sent for an unchanged walk");
        assert_eq!(again.total, first.total);

        // Local changes: only the WIP row comes back.
        std::fs::write(std::path::Path::new(&p).join("a.txt"), "edited").unwrap();
        let wip = graph_page_since(&p, &f, 0, None, Some(&first.walk_id)).unwrap();
        assert!(wip.unchanged);
        assert_eq!(shas(&wip), vec![WIP_SHA.to_string()]);
        git(&p, &["checkout", "-q", "--", "a.txt"]);

        // A branch on a commit that already starts the walk changes the labels, not the order.
        git(&p, &["branch", "extra", "main"]);
        let moved = graph_page_since(&p, &f, 0, None, Some(&first.walk_id)).unwrap();
        assert!(!moved.unchanged && moved.walk_id != first.walk_id);
        // Checking out another start point changes HEAD.
        git(&p, &["checkout", "-q", "topic"]);
        let head_moved = graph_page_since(&p, &f, 0, None, Some(&moved.walk_id)).unwrap();
        assert!(!head_moved.unchanged);
        // Later pages are always sent.
        let later = graph_page_since(&p, &f, 1, Some(2), Some(&head_moved.walk_id)).unwrap();
        assert!(!later.unchanged && later.commits.len() == 2);
        let _ = a;
    }

    #[test]
    fn solo_walks_only_the_soloed_refs_and_head() {
        let (_d, p, [a, b, t1, s1, _]) = branched();
        let f = GraphFilter { hidden: vec![], solo: vec!["refs/tags/v1".into()] };
        let page = graph_page(&p, &f, 0, None).unwrap();
        let got = shas(&page);
        // HEAD (main) stays visible unless hidden explicitly.
        assert!(got.contains(&s1) && got.contains(&b) && got.contains(&a));
        assert!(!got.contains(&t1));
        // Other labels on visible commits are still shown.
        assert!(page.commits.iter().any(|c| c.refs.iter().any(|r| r.name == "main" && r.is_head)));

        let f = GraphFilter { hidden: vec!["refs/heads/main".into()], solo: vec!["refs/heads/topic".into()] };
        let got = shas(&graph_page(&p, &f, 0, None).unwrap());
        assert_eq!(got, vec![t1, b, a]);
    }

    #[test]
    fn detached_head_hidden_only_explicitly() {
        let (_d, p, [_a, _b, _t1, s1, _]) = branched();
        git(&p, &["checkout", "-q", "--detach", "v1"]);
        std::fs::write(std::path::Path::new(&p).join("x.txt"), "dirty").unwrap();
        let f = GraphFilter { hidden: vec!["refs/tags/".into()], solo: vec![] };
        let page = graph_page(&p, &f, 0, None).unwrap();
        assert_eq!(page.commits[0].sha, WIP_SHA);
        assert_eq!(page.commits[0].parents, vec![s1.clone()]);
        assert!(shas(&page).contains(&s1));

        let f = GraphFilter { hidden: vec!["refs/tags/".into(), "HEAD".into()], solo: vec![] };
        let page = graph_page(&p, &f, 0, None).unwrap();
        assert!(!shas(&page).contains(&s1));
        assert_ne!(page.commits[0].sha, WIP_SHA);
    }

    #[test]
    fn pages_are_stable_slices_of_one_walk() {
        let (_d, p) = repo();
        for i in 0..25 {
            commit(&p, "f.txt", &format!("c{i}"));
            if i % 5 == 0 {
                git(&p, &["branch", &format!("b{i}")]);
            }
        }
        let f = GraphFilter::default();
        let all = graph_page(&p, &f, 0, None).unwrap();
        assert_eq!(all.total, 25);
        let mut paged = Vec::new();
        let mut skip = 0;
        while skip < all.total {
            let page = graph_page(&p, &f, skip, Some(7)).unwrap();
            assert_eq!(page.walk_id, all.walk_id);
            assert_eq!(page.total, 25);
            paged.extend(shas(&page));
            skip += 7;
        }
        assert_eq!(paged, shas(&all));
        assert!(graph_page(&p, &f, 100, Some(7)).unwrap().commits.is_empty());

        // Labels are reported on whichever page holds the commit.
        let page = graph_page(&p, &f, 20, Some(5)).unwrap();
        assert!(page.commits.iter().any(|c| c.refs.iter().any(|r| r.name == "b0")));

        // A new commit moves HEAD: new walk id.
        commit(&p, "f.txt", "later");
        assert_ne!(graph_page(&p, &f, 0, Some(1)).unwrap().walk_id, all.walk_id);
    }

    #[test]
    fn locates_revisions_in_the_walk() {
        let (_d, p, [a, _b, t1, _s1, _]) = branched();
        let f = GraphFilter::default();
        let all = shas(&graph_page(&p, &f, 0, None).unwrap());
        let at = locate(&p, &f, "refs/heads/topic").unwrap().unwrap();
        assert_eq!(at.sha, t1);
        assert_eq!(all[at.index], t1);
        assert_eq!(locate(&p, &f, &a[..8]).unwrap().unwrap().sha, a);
        assert!(locate(&p, &f, "no-such-ref").unwrap().is_none());
        let hidden = GraphFilter { hidden: vec!["refs/heads/topic".into()], solo: vec![] };
        assert!(locate(&p, &hidden, &t1).unwrap().is_none());
    }

    #[test]
    fn parses_prefixed_terms_and_free_text() {
        let q = parse_query(&SearchQuery { text: r#"Fix lane author:alice file:"src/a b.ts" sha:ABC1"#.into(), authors: vec!["Bob@x.com".into()] });
        assert_eq!(q.free, "fix lane");
        assert_eq!(q.author, vec!["alice"]);
        assert_eq!(q.file, vec!["src/a b.ts"]);
        assert_eq!(q.sha, vec!["abc1"]);
        assert!(q.authors.contains("bob@x.com"));
        assert!(parse_query(&SearchQuery::default()).is_empty());
        // Unknown keys stay free text ("http://..." too).
        assert_eq!(parse_query(&SearchQuery { text: "see: http://x".into(), authors: vec![] }).free, "see: http://x");
    }

    #[test]
    fn search_by_message_author_sha_and_path_with_paging() {
        let (_d, p) = repo();
        let mut made = Vec::new();
        for i in 0..30 {
            let file = if i % 3 == 0 { format!("src/lane{i}.ts") } else { format!("doc{i}.md") };
            std::fs::create_dir_all(std::path::Path::new(&p).join("src")).unwrap();
            if i % 10 == 0 {
                std::fs::write(std::path::Path::new(&p).join(&file), "x").unwrap();
                git(&p, &["add", "."]);
                git(&p, &["-c", "user.name=Alice", "-c", "user.email=alice@x.com", "commit", "-qm", &format!("Feature {i}")]);
                made.push(git(&p, &["rev-parse", "HEAD"]));
            } else {
                made.push(commit(&p, &file, &format!("chore {i}")));
            }
        }
        let f = GraphFilter::default();
        let all = |text: &str, authors: Vec<String>| {
            let q = SearchQuery { text: text.into(), authors };
            let mut hits = Vec::new();
            let mut from = 0;
            loop {
                let page = search(&p, &f, &q, from, 2, Duration::from_secs(5)).unwrap();
                hits.extend(page.hits.iter().map(|h| (h.sha.clone(), h.index)));
                if page.done {
                    break;
                }
                assert!(page.next > from);
                from = page.next;
            }
            hits
        };
        let feature = all("feature", vec![]);
        assert_eq!(feature.len(), 3);
        // Newest first, with walk indices.
        assert_eq!(feature[0], (made[20].clone(), 9));
        assert_eq!(all("ALICE", vec![]).len(), 3);
        assert_eq!(all("author:alice@x", vec![]).len(), 3);
        assert_eq!(all("", vec!["alice@x.com".into()]).len(), 3);
        assert_eq!(all("chore", vec!["alice@x.com".into()]).len(), 0);
        assert_eq!(all(&made[5][..8], vec![]), vec![(made[5].clone(), 24)]);
        assert_eq!(all(&format!("sha:{}", &made[5][..8]), vec![]).len(), 1);
        let lane = all("file:src/lane", vec![]);
        assert_eq!(lane.len(), 10);
        assert_eq!(all("path:lane21.ts", vec![]).len(), 1);
        assert_eq!(all("file:lane message:feature", vec![]), vec![(made[0].clone(), 29)]);
    }

    #[test]
    fn path_search_skips_merges_that_took_the_file_from_one_side() {
        let (_d, p) = repo();
        commit(&p, "base.txt", "base");
        git(&p, &["checkout", "-qb", "topic"]);
        let foo = commit(&p, "foo.txt", "foo");
        git(&p, &["checkout", "-q", "main"]);
        commit(&p, "other.txt", "other");
        git(&p, &["merge", "-q", "--no-ff", "topic", "-m", "merge topic"]);
        let q = SearchQuery { text: "file:foo.txt".into(), authors: vec![] };
        let page = search(&p, &GraphFilter::default(), &q, 0, 100, Duration::from_secs(5)).unwrap();
        let hits: Vec<String> = page.hits.iter().map(|h| h.sha.clone()).collect();
        assert_eq!(hits, vec![foo], "like `git log -- foo.txt`, the merge is not listed");

        // A merge whose result differs from both parents (an evil merge) is listed.
        git(&p, &["checkout", "-qb", "side", "HEAD~1"]);
        commit(&p, "foo.txt", "side foo");
        git(&p, &["checkout", "-q", "main"]);
        let _ = Command::new("git").args(["merge", "-q", "--no-ff", "side", "-m", "merge side"]).current_dir(&p).output();
        std::fs::write(std::path::Path::new(&p).join("foo.txt"), "resolved").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-qm", "merge side"]);
        let page = search(&p, &GraphFilter::default(), &q, 0, 100, Duration::from_secs(5)).unwrap();
        assert_eq!(page.hits.len(), 3, "{:?}", page.hits);
    }

    #[test]
    fn path_cache_is_bounded_and_forgets_closed_repositories() {
        let mut c = PathCache::new(entry_cost(&["x".repeat(100)]) * 3);
        let paths = |n: usize| Arc::new(vec![format!("{:0100}", n)]);
        let oid = |n: u8| Oid::from_bytes(&[n; 20]).unwrap();
        for n in 0..3u8 {
            c.insert((1, oid(n)), paths(n as usize));
        }
        // Using entry 0 makes entry 1 the least recently used one.
        assert!(c.get((1, oid(0))).is_some());
        c.insert((2, oid(9)), paths(9));
        assert!(c.get((1, oid(1))).is_none(), "evicted");
        assert!(c.get((1, oid(0))).is_some() && c.get((1, oid(2))).is_some());
        assert!(c.bytes <= c.limit);
        c.forget(1);
        assert!(c.get((1, oid(0))).is_none() && c.get((2, oid(9))).is_some());
        assert_eq!(c.bytes, entry_cost(&paths(9)));
    }

    #[test]
    fn search_respects_the_time_budget() {
        let (_d, p) = repo();
        for i in 0..5 {
            commit(&p, "f.txt", &format!("c{i}"));
        }
        let q = SearchQuery { text: "c".into(), authors: vec![] };
        let page = search(&p, &GraphFilter::default(), &q, 0, 100, Duration::ZERO).unwrap();
        assert_eq!(page.next, 1);
        assert!(!page.done);
        assert_eq!(page.hits.len(), 1);
    }

    #[test]
    fn authors_are_counted_over_the_walk() {
        let (_d, p) = repo();
        commit(&p, "a", "1");
        commit(&p, "b", "2");
        std::fs::write(std::path::Path::new(&p).join("c"), "c").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["-c", "user.name=Zed", "-c", "user.email=ZED@x.com", "commit", "-qm", "3"]);
        let list = authors(&p, &GraphFilter::default()).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].name.as_str(), list[0].commits), ("Tester", 2));
        assert_eq!((list[1].email.as_str(), list[1].commits), ("ZED@x.com", 1));
    }

    #[test]
    fn diff_stats_batch() {
        let (_d, p) = repo();
        let first = commit(&p, "a.txt", "one\ntwo\n");
        std::fs::write(std::path::Path::new(&p).join("a.txt"), "one\nTWO\nthree\n").unwrap();
        std::fs::write(std::path::Path::new(&p).join("b.txt"), "b\n").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-qm", "edit"]);
        let second = git(&p, &["rev-parse", "HEAD"]);
        let out = commit_stats(&p, &[second.clone(), "nope".into(), first.clone()]).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].sha, second);
        assert_eq!(out[0].stats, CommitStats { additions: 3, deletions: 1, files: 2 });
        assert_eq!(out[1].stats, CommitStats { additions: 2, deletions: 0, files: 1 });
        // Served from the cache the second time.
        assert_eq!(commit_stats(&p, &[second]).unwrap()[0].stats.files, 2);
    }

    #[test]
    fn diff_against_the_working_copy() {
        let (_d, p) = repo();
        let first = commit(&p, "a.txt", "one\n");
        commit(&p, "a.txt", "two\n");
        std::fs::write(std::path::Path::new(&p).join("a.txt"), "three\n").unwrap();
        std::fs::write(std::path::Path::new(&p).join("new.txt"), "n\n").unwrap();
        let patch = crate::git::GitEngine::get_diff_with(&p, &first, WIP_SHA, None, Default::default()).unwrap();
        assert!(patch.contains("-one") && patch.contains("+three"), "{patch}");
        assert!(patch.contains("new.txt"), "untracked files are part of the working copy: {patch}");
    }

    /// Timing on a synthetic history: `cargo test --release perf_on_large_history -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn perf_on_large_history() {
        let (_d, p) = repo();
        let n = 50_000;
        let mut script = String::new();
        for i in 0..n {
            let msg = format!("commit {i}");
            let d = format!("{i}\n");
            script.push_str(&format!(
                "commit refs/heads/main\nmark :{m}\ncommitter T <t@t.com> {t} +0000\ndata {l}\n{msg}\nM 644 inline src/f{f}.txt\ndata {dl}\n{d}\n\n",
                m = i + 1, t = 1_600_000_000 + i, l = msg.len(), msg = msg,
                f = i % 500, dl = d.len(), d = d,
            ));
            if i > 0 && i % 1000 == 0 { script.push_str(&format!("reset refs/heads/b{i}\nfrom :{}\n\n", i)); }
        }
        let mut child = Command::new("git").args(["fast-import", "--quiet"]).current_dir(&p)
            .stdin(std::process::Stdio::piped()).spawn().unwrap();
        use std::io::Write;
        child.stdin.take().unwrap().write_all(script.as_bytes()).unwrap();
        assert!(child.wait().unwrap().success());
        let f = GraphFilter::default();
        let t = Instant::now();
        let first = graph_page(&p, &f, 0, Some(2000)).unwrap();
        println!("first page (cold walk of {}): {:?}", first.total, t.elapsed());
        let t = Instant::now();
        graph_page(&p, &f, 2000, Some(1000)).unwrap();
        println!("next page (cached walk): {:?}", t.elapsed());
        let t = Instant::now();
        graph_page(&p, &f, 0, None).unwrap();
        println!("all {} commits: {:?}", n, t.elapsed());
        let t = Instant::now();
        let q = SearchQuery { text: "commit 4999".into(), authors: vec![] };
        let mut from = 0; let mut slices = 0;
        loop { let s = search(&p, &f, &q, from, 500, Duration::from_millis(150)).unwrap(); slices += 1; if s.done { break; } from = s.next; }
        println!("message search over the history: {:?} in {slices} slices", t.elapsed());
        let t = Instant::now();
        let q = SearchQuery { text: "file:f42.txt".into(), authors: vec![] };
        let mut from = 0; let mut slices = 0;
        loop { let s = search(&p, &f, &q, from, 5000, Duration::from_millis(150)).unwrap(); slices += 1; if s.done { break; } from = s.next; }
        println!("path search (cold): {:?} in {slices} slices", t.elapsed());
        let t = Instant::now();
        let mut from = 0;
        loop { let s = search(&p, &f, &q, from, 5000, Duration::from_millis(150)).unwrap(); if s.done { break; } from = s.next; }
        println!("path search (cached): {:?}", t.elapsed());
    }

    #[test]
    fn worktree_wip_counts() {
        let (d, p) = repo();
        commit(&p, "a.txt", "a");
        let wt_clean = d.path().join("wt-clean");
        let wt_dirty = d.path().join("wt-dirty");
        git(&p, &["worktree", "add", "-q", "-b", "clean", wt_clean.to_str().unwrap()]);
        git(&p, &["worktree", "add", "-q", "-b", "dirty", wt_dirty.to_str().unwrap()]);
        std::fs::write(wt_dirty.join("a.txt"), "changed").unwrap();
        std::fs::write(wt_dirty.join("new.txt"), "n").unwrap();
        std::fs::write(wt_dirty.join("staged.txt"), "s").unwrap();
        git(wt_dirty.to_str().unwrap(), &["add", "staged.txt"]);
        // Changes in the repository's own working tree are not listed here.
        std::fs::write(std::path::Path::new(&p).join("a.txt"), "own").unwrap();

        let list = worktree_wips(&p).unwrap();
        assert_eq!(list.len(), 1, "{list:?}");
        let w = &list[0];
        assert_eq!(w.branch, "dirty");
        assert_eq!((w.staged, w.unstaged, w.untracked, w.conflicted), (1, 1, 1, 0));
        assert_eq!(w.head_sha, git(&p, &["rev-parse", "HEAD"]));

        // From the dirty worktree, the main one shows up (it has changes too).
        let from_wt = worktree_wips(wt_dirty.to_str().unwrap()).unwrap();
        assert_eq!(from_wt.len(), 1);
        assert_eq!(from_wt[0].branch, "main");

        // An edit that touches neither HEAD nor the index reuses the recent scan…
        std::fs::write(wt_clean.join("later.txt"), "x").unwrap();
        assert_eq!(worktree_wips(&p).unwrap().len(), 1, "cached scan of the clean worktree");
        // …staging it (the index changes) scans again.
        git(wt_clean.to_str().unwrap(), &["add", "later.txt"]);
        let list = worktree_wips(&p).unwrap();
        assert_eq!(list.len(), 2, "{list:?}");
        assert!(list.iter().any(|w| w.branch == "clean" && w.staged == 1));
    }
}
