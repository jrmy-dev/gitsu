//! GitFlow without the git-flow tool: configuration in the same `gitflow.*` keys, branches
//! started and finished with the Git CLI. A finish is a list of steps saved in
//! `<gitdir>/gitsu-gitflow.json`, so a merge or rebase stopped on conflicts can be resolved
//! in the conflict resolver and the finish continued from the step that stopped.

use git2::{BranchType, Repository, RepositoryState};
use serde::{Deserialize, Serialize};

use crate::util::run_git;

pub const STATE_FILE: &str = "gitsu-gitflow.json";

const KEY_MAIN: &str = "gitflow.branch.master";
const KEY_DEVELOP: &str = "gitflow.branch.develop";
const KEY_FEATURE: &str = "gitflow.prefix.feature";
const KEY_RELEASE: &str = "gitflow.prefix.release";
const KEY_HOTFIX: &str = "gitflow.prefix.hotfix";
const KEY_SUPPORT: &str = "gitflow.prefix.support";
const KEY_TAG: &str = "gitflow.prefix.versiontag";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GitFlowConfig {
    pub main_branch: String,
    pub develop_branch: String,
    pub feature_prefix: String,
    pub release_prefix: String,
    pub hotfix_prefix: String,
    pub support_prefix: String,
    pub version_tag_prefix: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlowKind {
    Feature,
    Release,
    Hotfix,
    Support,
}

impl FlowKind {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "feature" => Ok(Self::Feature),
            "release" => Ok(Self::Release),
            "hotfix" => Ok(Self::Hotfix),
            "support" => Ok(Self::Support),
            _ => Err(format!("Unknown GitFlow branch type '{}'", s)),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Feature => "feature",
            Self::Release => "release",
            Self::Hotfix => "hotfix",
            Self::Support => "support",
        }
    }

    fn prefix(self, cfg: &GitFlowConfig) -> &str {
        match self {
            Self::Feature => &cfg.feature_prefix,
            Self::Release => &cfg.release_prefix,
            Self::Hotfix => &cfg.hotfix_prefix,
            Self::Support => &cfg.support_prefix,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FlowBranch {
    pub kind: FlowKind,
    /// Name without the prefix (`login` for `feature/login`).
    pub name: String,
    pub branch: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitFlowStatus {
    pub initialized: bool,
    /// The saved configuration, or suggested defaults when not initialized.
    pub config: GitFlowConfig,
    pub branches: Vec<FlowBranch>,
    /// The checked-out branch when it is a GitFlow branch.
    pub current: Option<FlowBranch>,
    /// A finish stopped on conflicts, waiting to be continued.
    pub pending: Option<PendingFinish>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PendingFinish {
    pub kind: FlowKind,
    pub name: String,
    /// What the stopped step was doing ("Merge release/1.2 into main").
    pub step: String,
    /// The stopped merge or rebase was completed since: the finish can go on.
    pub completed: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct FinishOptions {
    /// Annotated tag message (release and hotfix); the default names the version.
    pub tag_message: Option<String>,
    pub delete_branch: bool,
    /// Rebase the feature on develop before merging it.
    #[serde(default)]
    pub rebase: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FinishResult {
    pub done: bool,
    /// "merge" or "rebase" when stopped on conflicts.
    pub paused: Option<String>,
    pub conflicts: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Step {
    Rebase { branch: String, onto: String },
    Merge { into: String, from: String },
    Tag { name: String, target: String, message: String },
    DeleteBranch { name: String },
    Checkout { branch: String },
}

impl Step {
    fn describe(&self) -> String {
        match self {
            Step::Rebase { branch, onto } => format!("Rebase {} on {}", branch, onto),
            Step::Merge { into, from } => format!("Merge {} into {}", from, into),
            Step::Tag { name, .. } => format!("Tag {}", name),
            Step::DeleteBranch { name } => format!("Delete {}", name),
            Step::Checkout { branch } => format!("Check out {}", branch),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FinishState {
    kind: FlowKind,
    name: String,
    steps: Vec<Step>,
    next: usize,
    /// Tip of the branch the stopped step was moving (`into` of a merge, the rebased branch),
    /// recorded before it ran: tells a completed merge / rebase from an aborted one.
    #[serde(default)]
    paused_at: Option<String>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn open(repo_path: &str) -> Result<Repository, String> {
    Repository::open(repo_path).map_err(crate::error::user_error)
}

fn branch_exists(repo: &Repository, name: &str) -> bool {
    repo.find_branch(name, BranchType::Local).is_ok()
}

fn suggested_config(repo: &Repository) -> GitFlowConfig {
    let main = ["main", "master"]
        .into_iter()
        .find(|b| branch_exists(repo, b))
        .map(str::to_string)
        .or_else(|| repo.head().ok().and_then(|h| h.shorthand().map(str::to_string)))
        .unwrap_or_else(|| "main".to_string());
    GitFlowConfig {
        main_branch: main,
        develop_branch: "develop".to_string(),
        feature_prefix: "feature/".to_string(),
        release_prefix: "release/".to_string(),
        hotfix_prefix: "hotfix/".to_string(),
        support_prefix: "support/".to_string(),
        version_tag_prefix: String::new(),
    }
}

/// The saved configuration, None when GitFlow was never initialized here.
fn read_config(repo: &Repository) -> Result<Option<GitFlowConfig>, String> {
    let cfg = repo.config().and_then(|mut c| c.snapshot()).map_err(err)?;
    let get = |k: &str| cfg.get_string(k).ok();
    let (Some(main), Some(develop)) = (get(KEY_MAIN), get(KEY_DEVELOP)) else { return Ok(None) };
    let d = suggested_config(repo);
    Ok(Some(GitFlowConfig {
        main_branch: main,
        develop_branch: develop,
        feature_prefix: get(KEY_FEATURE).unwrap_or(d.feature_prefix),
        release_prefix: get(KEY_RELEASE).unwrap_or(d.release_prefix),
        hotfix_prefix: get(KEY_HOTFIX).unwrap_or(d.hotfix_prefix),
        support_prefix: get(KEY_SUPPORT).unwrap_or(d.support_prefix),
        version_tag_prefix: get(KEY_TAG).unwrap_or_default(),
    }))
}

fn require_config(repo: &Repository) -> Result<GitFlowConfig, String> {
    read_config(repo)?.ok_or_else(|| "GitFlow is not initialized in this repository".to_string())
}

fn valid_branch(name: &str) -> bool {
    !name.starts_with('-') && git2::Reference::is_valid_name(&format!("refs/heads/{}", name))
}

fn validate(cfg: &GitFlowConfig) -> Result<(), String> {
    for (label, b) in [("main", &cfg.main_branch), ("develop", &cfg.develop_branch)] {
        if !valid_branch(b) {
            return Err(format!("'{}' is not a valid {} branch name", b, label));
        }
    }
    if cfg.main_branch == cfg.develop_branch {
        return Err("The main and develop branches must be different".to_string());
    }
    for (label, p) in [
        ("feature", &cfg.feature_prefix),
        ("release", &cfg.release_prefix),
        ("hotfix", &cfg.hotfix_prefix),
        ("support", &cfg.support_prefix),
    ] {
        if p.is_empty() || !valid_branch(&format!("{}x", p)) {
            return Err(format!("'{}' is not a valid {} prefix", p, label));
        }
    }
    if !cfg.version_tag_prefix.is_empty() && !git2::Reference::is_valid_name(&format!("refs/tags/{}1", cfg.version_tag_prefix)) {
        return Err(format!("'{}' is not a valid version tag prefix", cfg.version_tag_prefix));
    }
    Ok(())
}

fn classify(cfg: &GitFlowConfig, branch: &str) -> Option<FlowBranch> {
    [FlowKind::Feature, FlowKind::Release, FlowKind::Hotfix, FlowKind::Support]
        .into_iter()
        .find_map(|kind| {
            let name = branch.strip_prefix(kind.prefix(cfg))?;
            (!name.is_empty()).then(|| FlowBranch { kind, name: name.to_string(), branch: branch.to_string() })
        })
}

fn state_path(repo: &Repository) -> std::path::PathBuf {
    repo.path().join(STATE_FILE)
}

fn load_state(repo: &Repository) -> Option<FinishState> {
    let raw = std::fs::read_to_string(state_path(repo)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_state(repo: &Repository, state: &FinishState) -> Result<(), String> {
    std::fs::write(state_path(repo), serde_json::to_string_pretty(state).map_err(err)?).map_err(err)
}

fn clear_state(repo: &Repository) {
    let _ = std::fs::remove_file(state_path(repo));
}

pub fn status(repo_path: &str) -> Result<GitFlowStatus, String> {
    let repo = open(repo_path)?;
    let saved = read_config(&repo)?;
    let config = saved.clone().unwrap_or_else(|| suggested_config(&repo));
    let mut branches = Vec::new();
    if saved.is_some() {
        for b in repo.branches(Some(BranchType::Local)).map_err(err)? {
            let (b, _) = b.map_err(err)?;
            if let Some(name) = b.name().ok().flatten() {
                branches.extend(classify(&config, name));
            }
        }
        branches.sort_by(|a, b| a.branch.cmp(&b.branch));
    }
    let current = saved
        .as_ref()
        .and_then(|c| repo.head().ok().filter(|h| h.is_branch()).and_then(|h| h.shorthand().and_then(|n| classify(c, n))));
    let pending = load_state(&repo).map(|s| PendingFinish {
        kind: s.kind,
        name: s.name.clone(),
        step: s.steps.get(s.next).map(Step::describe).unwrap_or_default(),
        completed: paused_step_completed(&repo, &s),
    });
    Ok(GitFlowStatus { initialized: saved.is_some(), config, branches, current, pending })
}

/// Saves the configuration and creates the develop branch from main when it is missing.
pub fn init(repo_path: &str, cfg: &GitFlowConfig) -> Result<(), String> {
    validate(cfg)?;
    let repo = open(repo_path)?;
    let main = repo
        .find_branch(&cfg.main_branch, BranchType::Local)
        .map_err(|_| format!("Branch '{}' does not exist. Commit something first or pick another main branch.", cfg.main_branch))?;
    if !branch_exists(&repo, &cfg.develop_branch) {
        let commit = main.get().peel_to_commit().map_err(err)?;
        repo.branch(&cfg.develop_branch, &commit, false).map_err(err)?;
    }
    let mut local = crate::git::config_editor::local_config(&repo)?;
    for (k, v) in [
        (KEY_MAIN, &cfg.main_branch),
        (KEY_DEVELOP, &cfg.develop_branch),
        (KEY_FEATURE, &cfg.feature_prefix),
        (KEY_RELEASE, &cfg.release_prefix),
        (KEY_HOTFIX, &cfg.hotfix_prefix),
        (KEY_SUPPORT, &cfg.support_prefix),
        (KEY_TAG, &cfg.version_tag_prefix),
    ] {
        local.set_str(k, v).map_err(err)?;
    }
    Ok(())
}

/// Creates `<prefix><name>` from its base (develop for features and releases, main for
/// hotfixes and support branches, or `base`) and checks it out.
pub fn start(repo_path: &str, kind: FlowKind, name: &str, base: Option<&str>) -> Result<String, String> {
    let repo = open(repo_path)?;
    let cfg = require_config(&repo)?;
    let name = name.trim();
    if name.is_empty() {
        return Err(format!("Enter a {} name", kind.label()));
    }
    check_name(&cfg, kind, name)?;
    let branch = format!("{}{}", kind.prefix(&cfg), name);
    if !valid_branch(&branch) {
        return Err(format!("'{}' is not a valid branch name", branch));
    }
    if branch_exists(&repo, &branch) {
        return Err(format!("Branch '{}' already exists", branch));
    }
    if matches!(kind, FlowKind::Release | FlowKind::Hotfix) {
        let existing = status(repo_path)?.branches.into_iter().find(|b| b.kind == kind);
        if let Some(b) = existing {
            return Err(format!("Finish {} before starting another {}", b.branch, kind.label()));
        }
    }
    let default_base = match kind {
        FlowKind::Feature | FlowKind::Release => &cfg.develop_branch,
        FlowKind::Hotfix | FlowKind::Support => &cfg.main_branch,
    };
    let base = base.map(str::trim).filter(|b| !b.is_empty()).unwrap_or(default_base);
    if base.starts_with('-') {
        return Err(format!("Invalid base '{}'", base));
    }
    run_git(repo_path, &["checkout", "-b", &branch, base]).map_err(|e| format!("Could not start {}: {}", branch, e))?;
    Ok(branch)
}

/// A name that can never be read as an option (`-f`), and a valid tag for releases and hotfixes.
fn check_name(cfg: &GitFlowConfig, kind: FlowKind, name: &str) -> Result<(), String> {
    if name.starts_with('-') {
        return Err(format!("A {} name cannot start with '-'", kind.label()));
    }
    let tag = format!("{}{}", cfg.version_tag_prefix, name);
    let valid_tag = !tag.starts_with('-') && git2::Reference::is_valid_name(&format!("refs/tags/{}", tag));
    if matches!(kind, FlowKind::Release | FlowKind::Hotfix) && !valid_tag {
        return Err(format!("'{}' is not a valid tag name", tag));
    }
    Ok(())
}

/// The release branch open while a hotfix finishes: git-flow merges the hotfix into it
/// instead of develop (the release brings it to develop when it finishes).
fn open_release(repo: &Repository, cfg: &GitFlowConfig) -> Option<String> {
    let mut found: Vec<String> = repo
        .branches(Some(BranchType::Local))
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|(b, _)| b.name().ok().flatten().map(str::to_string))
        .filter(|n| n.strip_prefix(&cfg.release_prefix).is_some_and(|rest| !rest.is_empty()))
        .collect();
    found.sort();
    found.into_iter().next()
}

fn plan(cfg: &GitFlowConfig, kind: FlowKind, name: &str, opts: &FinishOptions, release: Option<&str>) -> Result<Vec<Step>, String> {
    let branch = format!("{}{}", kind.prefix(cfg), name);
    let develop = cfg.develop_branch.clone();
    let mut steps = Vec::new();
    match kind {
        FlowKind::Feature => {
            if opts.rebase {
                steps.push(Step::Rebase { branch: branch.clone(), onto: develop.clone() });
            }
            steps.push(Step::Merge { into: develop.clone(), from: branch.clone() });
        }
        FlowKind::Release | FlowKind::Hotfix => {
            let tag = format!("{}{}", cfg.version_tag_prefix, name);
            let message = opts
                .tag_message
                .as_deref()
                .map(str::trim)
                .filter(|m| !m.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{} {}", if kind == FlowKind::Release { "Release" } else { "Hotfix" }, name));
            steps.push(Step::Merge { into: cfg.main_branch.clone(), from: branch.clone() });
            steps.push(Step::Tag { name: tag, target: cfg.main_branch.clone(), message });
            let back_into = match (kind, release) {
                (FlowKind::Hotfix, Some(r)) => r.to_string(),
                _ => develop.clone(),
            };
            steps.push(Step::Merge { into: back_into, from: branch.clone() });
        }
        FlowKind::Support => return Err("Support branches are not finished".to_string()),
    }
    if opts.delete_branch {
        steps.push(Step::DeleteBranch { name: branch });
    }
    steps.push(Step::Checkout { branch: develop });
    Ok(steps)
}

fn conflicted_paths(repo: &Repository) -> Vec<String> {
    repo.index()
        .ok()
        .and_then(|i| {
            i.conflicts().ok().map(|c| {
                c.filter_map(Result::ok)
                    .filter_map(|c| c.our.or(c.their).or(c.ancestor))
                    .map(|e| String::from_utf8_lossy(&e.path).into_owned())
                    .collect()
            })
        })
        .unwrap_or_default()
}

fn ensure_ready(repo: &Repository) -> Result<(), String> {
    if repo.state() != RepositoryState::Clean {
        return Err("Finish or abort the operation in progress first (merge, rebase…)".to_string());
    }
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(false).include_ignored(false);
    let dirty = repo.statuses(Some(&mut opts)).map_err(err)?.iter().any(|s| s.status() != git2::Status::CURRENT);
    if dirty {
        return Err("Commit or stash your changes first".to_string());
    }
    Ok(())
}

/// Every step is safe to run again: a merge or rebase already done is "up to date", a tag
/// or deletion already done is skipped. That is how a stopped finish continues.
fn run_step(repo_path: &str, step: &Step) -> Result<Option<&'static str>, String> {
    let repo = open(repo_path)?;
    match step {
        Step::Rebase { branch, onto } => {
            if let Err(e) = run_git(repo_path, &["rebase", onto, branch]) {
                let repo = open(repo_path)?;
                if crate::git::rebase::cli_rebase_in_progress(&repo) || repo.state() != RepositoryState::Clean {
                    return Ok(Some("rebase"));
                }
                return Err(format!("Rebase of {} on {} failed: {}", branch, onto, e));
            }
        }
        Step::Merge { into, from } => {
            run_git(repo_path, &["checkout", into]).map_err(|e| format!("Could not check out {}: {}", into, e))?;
            if let Err(e) = run_git(repo_path, &["merge", "--no-ff", "--no-edit", from]) {
                let repo = open(repo_path)?;
                if repo.state() == RepositoryState::Merge {
                    return Ok(Some("merge"));
                }
                return Err(format!("Merge of {} into {} failed: {}", from, into, e));
            }
        }
        Step::Tag { name, target, message } => {
            // Run again after a pause, the tag made by the first run is fine; any other tag
            // of that name means the release was never tagged.
            if let Ok(existing) = repo.find_reference(&format!("refs/tags/{}", name)) {
                let tagged = existing.peel_to_commit().map(|c| c.id()).ok();
                let tip = repo.revparse_single(target).and_then(|o| o.peel_to_commit()).map(|c| c.id()).ok();
                if tagged.is_none() || tagged != tip {
                    return Err(format!("Tag {} already exists on another commit: the release is not tagged", name));
                }
            } else {
                if name.starts_with('-') || !git2::Reference::is_valid_name(&format!("refs/tags/{}", name)) {
                    return Err(format!("'{}' is not a valid tag name", name));
                }
                run_git(repo_path, &["tag", "-a", "-m", message, name, target]).map_err(|e| format!("Could not create tag {}: {}", name, e))?;
            }
        }
        Step::DeleteBranch { name } => {
            if branch_exists(&repo, name) {
                run_git(repo_path, &["branch", "-d", name]).map_err(|e| format!("Could not delete {}: {}", name, e))?;
            }
        }
        Step::Checkout { branch } => {
            run_git(repo_path, &["checkout", branch]).map_err(|e| format!("Could not check out {}: {}", branch, e))?;
        }
    }
    Ok(None)
}

/// The branch a merge or rebase step moves.
fn moved_branch(step: &Step) -> Option<&str> {
    match step {
        Step::Merge { into, .. } => Some(into),
        Step::Rebase { branch, .. } => Some(branch),
        _ => None,
    }
}

fn branch_tip(repo: &Repository, name: &str) -> Option<git2::Oid> {
    repo.find_branch(name, BranchType::Local).ok()?.get().peel_to_commit().ok().map(|c| c.id())
}

fn is_ancestor(repo: &Repository, ancestor: git2::Oid, of: git2::Oid) -> bool {
    ancestor == of || repo.graph_descendant_of(of, ancestor).unwrap_or(false)
}

/// Whether the merge or rebase the finish stopped on was completed (not aborted, not still
/// in progress) since the pause.
fn paused_step_completed(repo: &Repository, state: &FinishState) -> bool {
    let Some(step) = state.steps.get(state.next) else { return false };
    let Some(before) = state.paused_at.as_deref().and_then(|s| git2::Oid::from_str(s).ok()) else { return false };
    if repo.state() != RepositoryState::Clean || crate::git::rebase::cli_rebase_in_progress(repo) {
        return false;
    }
    match step {
        Step::Merge { into, from } => {
            let (Some(tip), Some(merged)) = (branch_tip(repo, into), branch_tip(repo, from)) else { return false };
            tip != before && is_ancestor(repo, before, tip) && is_ancestor(repo, merged, tip)
        }
        Step::Rebase { branch, onto } => {
            let (Some(tip), Some(base)) = (branch_tip(repo, branch), branch_tip(repo, onto)) else { return false };
            tip != before && is_ancestor(repo, base, tip)
        }
        _ => false,
    }
}

fn run(repo_path: &str, mut state: FinishState) -> Result<FinishResult, String> {
    let repo = open(repo_path)?;
    while state.next < state.steps.len() {
        let step = state.steps[state.next].clone();
        state.paused_at = moved_branch(&step).and_then(|b| branch_tip(&repo, b)).map(|o| o.to_string());
        save_state(&repo, &state)?;
        match run_step(repo_path, &step) {
            Ok(Some(kind)) => {
                let repo = open(repo_path)?;
                return Ok(FinishResult {
                    done: false,
                    paused: Some(kind.to_string()),
                    conflicts: conflicted_paths(&repo),
                    message: format!("{} stopped on conflicts. Resolve them, then the finish continues.", step.describe()),
                });
            }
            Ok(None) => state.next += 1,
            Err(e) => {
                // The steps before stay done; the user decides what to do with the rest.
                clear_state(&repo);
                return Err(e);
            }
        }
    }
    clear_state(&repo);
    Ok(FinishResult { done: true, paused: None, conflicts: vec![], message: format!("Finished {} {}", state.kind.label(), state.name) })
}

pub fn finish(repo_path: &str, kind: FlowKind, name: &str, opts: &FinishOptions) -> Result<FinishResult, String> {
    let repo = open(repo_path)?;
    let cfg = require_config(&repo)?;
    if load_state(&repo).is_some() {
        return Err("Another GitFlow finish is waiting to be continued. Continue or abort it first.".to_string());
    }
    let name = name.trim();
    let branch = format!("{}{}", kind.prefix(&cfg), name);
    if name.is_empty() || !branch_exists(&repo, &branch) {
        return Err(format!("Branch '{}' does not exist", branch));
    }
    check_name(&cfg, kind, name)?;
    if matches!(kind, FlowKind::Release | FlowKind::Hotfix) {
        let tag = format!("{}{}", cfg.version_tag_prefix, name);
        if repo.find_reference(&format!("refs/tags/{}", tag)).is_ok() {
            return Err(format!("Tag {} already exists. Delete it or finish under another name.", tag));
        }
    }
    for b in [&cfg.main_branch, &cfg.develop_branch] {
        if !branch_exists(&repo, b) {
            return Err(format!("Branch '{}' does not exist", b));
        }
    }
    ensure_ready(&repo)?;
    let release = if kind == FlowKind::Hotfix { open_release(&repo, &cfg) } else { None };
    let steps = plan(&cfg, kind, name, opts, release.as_deref())?;
    run(repo_path, FinishState { kind, name: name.to_string(), steps, next: 0, paused_at: None })
}

/// Runs the rest of a finish stopped on conflicts, once they are resolved and committed.
pub fn continue_finish(repo_path: &str) -> Result<FinishResult, String> {
    let repo = open(repo_path)?;
    let mut state = load_state(&repo).ok_or_else(|| "No GitFlow finish to continue".to_string())?;
    if repo.state() != RepositoryState::Clean || repo.index().map(|i| i.has_conflicts()).unwrap_or(false) {
        return Err("Resolve the conflicts and complete the merge or rebase first".to_string());
    }
    ensure_ready(&repo)?;
    let step = state.steps.get(state.next).cloned();
    if step.as_ref().and_then(moved_branch).is_some() {
        // Running the merge again after an abort would start it over and stop on the same
        // conflicts; only a completed merge / rebase moves the finish on.
        if !paused_step_completed(&repo, &state) {
            return Err(format!(
                "{} was not completed (aborted?). Abort the finish, then finish again.",
                step.map(|s| s.describe()).unwrap_or_default()
            ));
        }
        state.next += 1;
    }
    run(repo_path, state)
}

/// Forgets a stopped finish. Steps already done (merges, tag) stay.
pub fn abort_finish(repo_path: &str) -> Result<(), String> {
    clear_state(&open(repo_path)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn commit(dir: &str, file: &str, content: &str, msg: &str) {
        std::fs::write(format!("{}/{}", dir, file), content).unwrap();
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-m", msg]);
    }

    fn setup() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "commit.gpgsign", "false"]);
        git(&p, &["config", "tag.gpgsign", "false"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        commit(&p, "app.txt", "v0\n", "init");
        (dir, p)
    }

    fn init_default(p: &str) -> GitFlowConfig {
        let mut cfg = status(p).unwrap().config;
        cfg.version_tag_prefix = "v".to_string();
        init(p, &cfg).unwrap();
        cfg
    }

    #[test]
    fn init_writes_git_flow_keys_and_develop() {
        let (_d, p) = setup();
        let st = status(&p).unwrap();
        assert!(!st.initialized);
        assert_eq!(st.config.main_branch, "main");
        init_default(&p);
        assert_eq!(git(&p, &["config", "gitflow.branch.master"]), "main");
        assert_eq!(git(&p, &["config", "gitflow.branch.develop"]), "develop");
        assert_eq!(git(&p, &["config", "gitflow.prefix.feature"]), "feature/");
        assert_eq!(git(&p, &["config", "gitflow.prefix.versiontag"]), "v");
        assert!(status(&p).unwrap().initialized);
        assert_eq!(git(&p, &["rev-parse", "develop"]), git(&p, &["rev-parse", "main"]));

        let mut bad = status(&p).unwrap().config;
        bad.develop_branch = "main".to_string();
        assert!(init(&p, &bad).is_err());
    }

    #[test]
    fn feature_and_release_full_cycle() {
        let (_d, p) = setup();
        init_default(&p);
        assert_eq!(start(&p, FlowKind::Feature, "login", None).unwrap(), "feature/login");
        commit(&p, "login.txt", "login\n", "add login");
        let st = status(&p).unwrap();
        assert_eq!(st.current.as_ref().map(|c| c.name.as_str()), Some("login"));

        let r = finish(&p, FlowKind::Feature, "login", &FinishOptions { delete_branch: true, ..Default::default() }).unwrap();
        assert!(r.done, "{}", r.message);
        assert_eq!(git(&p, &["symbolic-ref", "--short", "HEAD"]), "develop");
        assert!(git(&p, &["branch", "--list", "feature/login"]).is_empty());
        // --no-ff: develop has a merge commit.
        assert_eq!(git(&p, &["rev-list", "--count", "--merges", "develop"]), "1");

        start(&p, FlowKind::Release, "1.0.0", None).unwrap();
        assert!(start(&p, FlowKind::Release, "1.1.0", None).is_err(), "one release at a time");
        git(&p, &["checkout", "release/1.0.0"]);
        commit(&p, "app.txt", "v1\n", "bump");
        let opts = FinishOptions { tag_message: Some("First release".to_string()), delete_branch: true, rebase: false };
        let r = finish(&p, FlowKind::Release, "1.0.0", &opts).unwrap();
        assert!(r.done, "{}", r.message);
        assert_eq!(git(&p, &["tag", "-l", "-n1", "v1.0.0"]).split_whitespace().skip(1).collect::<Vec<_>>().join(" "), "First release");
        assert_eq!(git(&p, &["rev-parse", "v1.0.0^{commit}"]), git(&p, &["rev-parse", "main"]));
        assert!(git(&p, &["branch", "--list", "release/1.0.0"]).is_empty());
        assert_eq!(std::fs::read_to_string(format!("{}/app.txt", p)).unwrap(), "v1\n", "develop got the release");
        assert!(status(&p).unwrap().pending.is_none());
    }

    #[test]
    fn hotfix_conflict_pauses_and_continues() {
        let (_d, p) = setup();
        init_default(&p);
        start(&p, FlowKind::Hotfix, "1.0.1", None).unwrap();
        commit(&p, "app.txt", "hotfix\n", "fix");
        // develop changed the same line: merging the hotfix into develop conflicts.
        git(&p, &["checkout", "develop"]);
        commit(&p, "app.txt", "develop\n", "dev work");

        let r = finish(&p, FlowKind::Hotfix, "1.0.1", &FinishOptions { delete_branch: true, ..Default::default() }).unwrap();
        assert!(!r.done);
        assert_eq!(r.paused.as_deref(), Some("merge"));
        assert_eq!(r.conflicts, vec!["app.txt".to_string()]);
        // main got the hotfix and its tag before the stop.
        assert_eq!(git(&p, &["rev-parse", "v1.0.1^{commit}"]), git(&p, &["rev-parse", "main"]));
        let pending = status(&p).unwrap().pending.unwrap();
        assert_eq!(pending.step, "Merge hotfix/1.0.1 into develop");
        assert!(!pending.completed);
        assert!(continue_finish(&p).is_err(), "conflicts still unresolved");
        assert!(finish(&p, FlowKind::Hotfix, "1.0.1", &FinishOptions::default()).is_err());

        std::fs::write(format!("{}/app.txt", p), "resolved\n").unwrap();
        git(&p, &["add", "app.txt"]);
        git(&p, &["commit", "--no-edit"]);
        assert!(status(&p).unwrap().pending.unwrap().completed);
        let r = continue_finish(&p).unwrap();
        assert!(r.done, "{}", r.message);
        assert!(git(&p, &["branch", "--list", "hotfix/1.0.1"]).is_empty());
        assert_eq!(git(&p, &["symbolic-ref", "--short", "HEAD"]), "develop");
        assert!(status(&p).unwrap().pending.is_none());
    }

    #[test]
    fn feature_rebase_on_develop() {
        let (_d, p) = setup();
        init_default(&p);
        start(&p, FlowKind::Feature, "a", None).unwrap();
        commit(&p, "a.txt", "a\n", "a");
        git(&p, &["checkout", "develop"]);
        commit(&p, "b.txt", "b\n", "b");
        let r = finish(&p, FlowKind::Feature, "a", &FinishOptions { rebase: true, delete_branch: false, tag_message: None }).unwrap();
        assert!(r.done, "{}", r.message);
        // Rebased: the feature now sits on top of develop's "b" commit.
        let base = git(&p, &["merge-base", "feature/a", "develop~1"]);
        assert_eq!(base, git(&p, &["rev-parse", "develop~1"]));
        assert_eq!(git(&p, &["log", "-1", "--format=%s", "feature/a~1"]), "b");
    }

    #[test]
    fn finish_refuses_dirty_tree() {
        let (_d, p) = setup();
        init_default(&p);
        start(&p, FlowKind::Feature, "x", None).unwrap();
        std::fs::write(format!("{}/app.txt", p), "dirty\n").unwrap();
        assert!(finish(&p, FlowKind::Feature, "x", &FinishOptions::default()).is_err());
        assert!(status(&p).unwrap().pending.is_none());
    }

    #[test]
    fn finish_refuses_an_existing_tag() {
        let (_d, p) = setup();
        init_default(&p);
        start(&p, FlowKind::Release, "2.0", None).unwrap();
        commit(&p, "app.txt", "v2\n", "bump");
        git(&p, &["tag", "v2.0", "develop"]);
        let err = finish(&p, FlowKind::Release, "2.0", &FinishOptions::default()).unwrap_err();
        assert!(err.contains("Tag v2.0 already exists"), "{err}");
        assert!(status(&p).unwrap().pending.is_none());
        assert_eq!(git(&p, &["rev-list", "--count", "--merges", "main"]), "0", "nothing merged");
    }

    #[test]
    fn tag_step_run_again_accepts_only_its_own_tag() {
        let (_d, p) = setup();
        init_default(&p);
        let step = Step::Tag { name: "v9".into(), target: "main".into(), message: "m".into() };
        assert!(run_step(&p, &step).unwrap().is_none());
        assert!(run_step(&p, &step).unwrap().is_none(), "same tag on main: already done");
        commit(&p, "app.txt", "moved\n", "main moves");
        let err = run_step(&p, &step).unwrap_err();
        assert!(err.contains("already exists on another commit"), "{err}");
    }

    #[test]
    fn aborted_merge_does_not_continue_the_finish() {
        let (_d, p) = setup();
        init_default(&p);
        start(&p, FlowKind::Hotfix, "1.0.2", None).unwrap();
        commit(&p, "app.txt", "hotfix\n", "fix");
        git(&p, &["checkout", "develop"]);
        commit(&p, "app.txt", "develop\n", "dev work");
        let r = finish(&p, FlowKind::Hotfix, "1.0.2", &FinishOptions::default()).unwrap();
        assert_eq!(r.paused.as_deref(), Some("merge"));

        git(&p, &["merge", "--abort"]);
        let pending = status(&p).unwrap().pending.unwrap();
        assert!(!pending.completed, "an aborted merge is not a completed one");
        let err = continue_finish(&p).unwrap_err();
        assert!(err.contains("was not completed"), "{err}");
        assert_eq!(git(&p, &["rev-list", "--count", "--merges", "develop"]), "0");
        assert!(status(&p).unwrap().pending.is_some(), "still waiting for the user to decide");
        abort_finish(&p).unwrap();
        assert!(status(&p).unwrap().pending.is_none());
    }

    #[test]
    fn hotfix_goes_into_the_open_release_instead_of_develop() {
        let (_d, p) = setup();
        init_default(&p);
        start(&p, FlowKind::Release, "1.1", None).unwrap();
        start(&p, FlowKind::Hotfix, "1.0.3", None).unwrap();
        commit(&p, "fix.txt", "fix\n", "fix");
        let r = finish(&p, FlowKind::Hotfix, "1.0.3", &FinishOptions::default()).unwrap();
        assert!(r.done, "{}", r.message);
        assert_eq!(git(&p, &["rev-list", "--count", "--merges", "release/1.1"]), "1");
        assert_eq!(git(&p, &["rev-list", "--count", "--merges", "develop"]), "0");
        assert_eq!(git(&p, &["rev-list", "--count", "--merges", "main"]), "1");
    }

    #[test]
    fn option_like_names_are_refused() {
        let (_d, p) = setup();
        let mut cfg = status(&p).unwrap().config;
        cfg.version_tag_prefix = String::new();
        init(&p, &cfg).unwrap();
        let err = start(&p, FlowKind::Release, "-f", None).unwrap_err();
        assert!(err.contains("cannot start with '-'"), "{err}");
        git(&p, &["branch", "release/-f", "develop"]);
        let err = finish(&p, FlowKind::Release, "-f", &FinishOptions::default()).unwrap_err();
        assert!(err.contains("cannot start with '-'"), "{err}");
        assert!(git(&p, &["tag", "-l"]).is_empty());
    }
}
