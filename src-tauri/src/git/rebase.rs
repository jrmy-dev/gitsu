//! Interactive rebase. The plan is built and validated here, then run by the Git CLI
//! sequencer (`git rebase -i` with a prepared todo list), so a rebase can stop on an `edit`
//! step or a conflict and be continued, skipped or aborted later with `git rebase
//! --continue|--skip|--abort` (see `conflicts.rs`). Hooks, signing and `--autostash` behave
//! exactly as with the Git CLI.

use git2::{Oid, Repository, RepositoryState, Sort};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Output;
use super::types::*;
use crate::util::truncate_str;
use super::engine::{commit_label, ensure_clean_state, ensure_no_tracked_changes, resolve_commit, GitEngine};

pub struct RebaseEngine;

impl RebaseEngine {
    pub fn prepare_rebase(repo_path: &str, onto_ref: String) -> GitResult<RebasePlan> {
        let repo = Repository::open(repo_path)?;

        let onto_obj = repo
            .revparse_single(&onto_ref)
            .map_err(|e| GitError::Git(format!("Cannot find ref '{}': {}", onto_ref, e.message())))?;
        let onto_commit = onto_obj.peel_to_commit()?;
        let onto_sha = onto_commit.id().to_string();

        let head = repo.head()?;
        let head_oid = head
            .target()
            .ok_or_else(|| GitError::Git("HEAD has no target".to_string()))?;
        let head_ref = if head.is_branch() { head.name().map(str::to_string) } else { None };

        let commits = plan_commits(&repo, &rebasable_commits(&repo, head_oid, Some(onto_commit.id()))?)?;
        Ok(RebasePlan {
            onto_sha,
            onto_branch: onto_ref,
            commits,
            current_idx: None,
            head_sha: Some(head_oid.to_string()),
            head_ref,
        })
    }

    pub fn generate_preview(plan: &RebasePlan) -> RebasePreview {
        let mut estimated_result_commits = 0usize;
        let mut squashed_into: HashMap<String, Vec<String>> = HashMap::new();
        let mut removed_commits: Vec<String> = Vec::new();
        let mut last_pick_sha: Option<String> = None;

        for commit in &plan.commits {
            match commit.action {
                RebaseAction::Pick | RebaseAction::Reword | RebaseAction::Edit => {
                    estimated_result_commits += 1;
                    last_pick_sha = Some(commit.sha.clone());
                }
                RebaseAction::Squash | RebaseAction::Fixup => {
                    if let Some(ref key) = last_pick_sha {
                        squashed_into
                            .entry(key.clone())
                            .or_default()
                            .push(commit.sha.clone());
                    } else {
                        // First commit is squash — treat as pick
                        estimated_result_commits += 1;
                        last_pick_sha = Some(commit.sha.clone());
                    }
                }
                // Like a `drop` line in git's todo: a later squash still joins the commit before it.
                RebaseAction::Drop => removed_commits.push(commit.sha.clone()),
            }
        }

        RebasePreview {
            plan: plan.clone(),
            estimated_result_commits,
            squashed_into,
            removed_commits,
        }
    }

    /// Runs `plan` with the Git CLI sequencer. Returns `success: false` (and the conflicts, if
    /// any) when the rebase stopped on an `edit` step, a conflict or a failing step; the
    /// repository is then in the rebase state, continued or aborted from the banner.
    pub fn apply_rebase(repo_path: &str, plan: &RebasePlan, opts: &RebaseRunOptions) -> GitResult<RebaseResult> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "rebase")?;
        if !opts.autostash {
            ensure_no_tracked_changes(&repo, "rebase")?;
        }
        let head = repo.head()?;
        let head_ref = if head.is_branch() { head.name().map(str::to_string) } else { None };
        let onto = plan_onto(&repo, plan)?;
        validate_plan(&repo, plan, head_ref.as_deref(), onto)?;

        let commits = plan
            .commits
            .iter()
            .map(|c| {
                let commit = resolve_commit(&repo, &c.sha)?;
                Ok(TodoCommit {
                    sha: commit.id().to_string(),
                    action: c.action.clone(),
                    subject: c.message.clone(),
                    new_message: c.new_message.clone(),
                    original: commit.message().unwrap_or("").to_string(),
                })
            })
            .collect::<GitResult<Vec<_>>>()?;

        let mut args: Vec<String> = vec!["rebase".into(), "-i".into(), "--empty=drop".into()];
        args.push(if opts.autostash { "--autostash" } else { "--no-autostash" }.into());
        if opts.rebase_merges {
            args.push("--rebase-merges".into());
        }
        if opts.skip_hooks {
            args.push("--no-verify".into());
        }
        args.push(onto.map(|o| o.to_string()).unwrap_or_else(|| "--root".into()));

        let dir = reset_state_dir(&repo)?;
        let items = if opts.rebase_merges {
            let generated = generated_todo(&repo, &dir, &args, opts.sign)?;
            let items = items_from_generated(&generated, &commits);
            if let Some(c) = squash_after_merge_structure(&items) {
                clear_state_dir_if_done(&repo);
                return Err(GitError::Git(format!(
                    "With Keep merges, {} cannot be squashed or fixed up: it comes right after a merge or a branch point. Pick it, or rebase without Keep merges.",
                    commit_label(&repo, resolve_commit(&repo, &c.sha)?.id())
                )));
            }
            items
        } else {
            commits.iter().map(TodoItem::Commit).collect()
        };
        let cwd = workdir_str(&repo)?;
        let (todo, messages) = render_todo(&items, &|file, i| quoted_for(&cwd, &file.path(&dir, i)), !opts.skip_hooks);
        for (i, m) in messages.iter().enumerate() {
            std::fs::write(message_path(&dir, i), m)?;
        }
        let todo_path = dir.join("todo");
        std::fs::write(&todo_path, todo)?;
        if opts.sign {
            std::fs::write(dir.join(SIGN_FILE), "")?;
        }

        let editor = format!(
            "f() {{ while IFS= read -r l || [ -n \"$l\" ]; do printf '%s\\n' \"$l\"; done < {} > \"$1\"; }}; f",
            quoted_for(&cwd, &todo_path)
        );
        let mut cmd = sequencer_command(&repo, opts.sign)?;
        cmd.args(&args).env("GIT_SEQUENCE_EDITOR", editor);
        let out = crate::util::command_output(cmd, None).map_err(GitError::Git)?;
        sequencer_outcome(repo_path, &out)
    }
}

/// Interactive cherry-pick: applies `shas` in this order onto HEAD with `git cherry-pick`
/// (original authors kept). On a conflict the sequence pauses (`success: false`); the banner
/// then continues, skips or aborts it with `git cherry-pick --continue|--skip|--abort`.
pub fn cherry_pick_sequence(repo_path: &str, shas: &[String], sign: bool) -> GitResult<RebaseResult> {
    let repo = Repository::open(repo_path)?;
    ensure_clean_state(&repo, "cherry-pick")?;
    if shas.is_empty() {
        return Err(GitError::Git("No commit to cherry-pick".to_string()));
    }
    repo.head()
        .and_then(|h| h.peel_to_commit())
        .map_err(|_| GitError::Git("Cannot cherry-pick into a repository without commits".to_string()))?;
    let mut oids = Vec::with_capacity(shas.len());
    for s in shas {
        let commit = resolve_commit(&repo, s)?;
        if commit.parent_count() > 1 {
            return Err(GitError::Git(format!(
                "{} is a merge commit: cherry-pick it on its own (it is applied against its first parent)",
                commit_label(&repo, commit.id())
            )));
        }
        oids.push(commit.id().to_string());
    }
    let dir = reset_state_dir(&repo)?;
    if sign {
        std::fs::write(dir.join(SIGN_FILE), "")?;
    }
    let mut cmd = sequencer_command(&repo, sign)?;
    cmd.arg("cherry-pick").args(&oids);
    let out = crate::util::command_output(cmd, None).map_err(GitError::Git)?;
    sequencer_outcome(repo_path, &out)
}

/// Plan entries for `oids` (oldest first), all picked.
pub(crate) fn plan_commits(repo: &Repository, oids: &[Oid]) -> GitResult<Vec<RebaseCommitPlan>> {
    oids.iter()
        .enumerate()
        .map(|(order, oid)| {
            let commit = repo.find_commit(*oid)?;
            let author = commit.author().name().unwrap_or("Unknown").to_string();
            Ok(RebaseCommitPlan {
                sha: oid.to_string(),
                message: commit.summary().unwrap_or("").to_string(),
                author,
                action: RebaseAction::Pick,
                order,
                new_message: None,
            })
        })
        .collect()
}

/// The plan's base: None for a rebase of the whole history (`--root`, empty `onto_sha`).
fn plan_onto(repo: &Repository, plan: &RebasePlan) -> GitResult<Option<Oid>> {
    if plan.onto_sha.is_empty() {
        return Ok(None);
    }
    Ok(Some(resolve_commit(repo, &plan.onto_sha)?.id()))
}

/// Commits `git rebase -i` would offer: in HEAD but not in `onto` (all of them without
/// `onto`), oldest first, merge commits left out (they are linearized, or recreated by
/// `--rebase-merges`).
pub(crate) fn rebasable_commits(repo: &Repository, head: Oid, onto: Option<Oid>) -> GitResult<Vec<Oid>> {
    let mut revwalk = repo.revwalk()?;
    revwalk.push(head)?;
    if let Some(onto) = onto {
        revwalk.hide(onto)?;
    }
    revwalk.set_sorting(Sort::TOPOLOGICAL | Sort::REVERSE)?;
    let mut out = Vec::new();
    for oid in revwalk {
        let oid = oid?;
        if repo.find_commit(oid)?.parent_count() <= 1 {
            out.push(oid);
        }
    }
    Ok(out)
}

/// The plan comes back from the UI: make sure it still describes this branch exactly,
/// so a stale or edited plan can neither drop commits silently nor import foreign ones.
fn validate_plan(repo: &Repository, plan: &RebasePlan, head_ref: Option<&str>, onto: Option<Oid>) -> GitResult<()> {
    let stale = || {
        GitError::Git("The branch has changed since this rebase was prepared. Reopen the interactive rebase.".to_string())
    };
    let head = repo.head()?.peel_to_commit()?.id();
    if let Some(expected) = &plan.head_sha {
        if Oid::from_str(expected).ok() != Some(head) {
            return Err(stale());
        }
    }
    if plan.head_ref.is_some() && plan.head_ref.as_deref() != head_ref {
        return Err(stale());
    }
    let range: HashSet<Oid> = rebasable_commits(repo, head, onto)?.into_iter().collect();
    let mut planned = HashSet::new();
    for c in &plan.commits {
        let oid = resolve_commit(repo, &c.sha)?.id();
        if !range.contains(&oid) {
            return Err(GitError::Git(format!(
                "Commit {} is not part of the commits being rebased",
                truncate_str(&c.sha, 7)
            )));
        }
        if !planned.insert(oid) {
            return Err(GitError::Git(format!("Commit {} appears twice in the plan", truncate_str(&c.sha, 7))));
        }
    }
    if planned.len() != range.len() {
        return Err(stale());
    }
    Ok(())
}

/// The plan carries only the subject line: a reword that keeps a single line
/// replaces the subject and preserves the original body.
fn reworded_message(original: &str, new_msg: &str) -> String {
    let new_msg = new_msg.trim_end();
    if new_msg.contains('\n') {
        return format!("{}\n", new_msg);
    }
    let body = original
        .split_once('\n')
        .map(|(_, rest)| rest.trim())
        .unwrap_or("");
    if body.is_empty() {
        format!("{}\n", new_msg)
    } else {
        format!("{}\n\n{}\n", new_msg, body)
    }
}

// ── Todo list ────────────────────────────────────────────────────────────────

/// A plan entry with what the todo needs: the full SHA and the original message.
#[derive(Debug, Clone)]
pub(crate) struct TodoCommit {
    pub sha: String,
    pub action: RebaseAction,
    /// The plan's `message` (a reword without `new_message` replaces the subject with it).
    pub subject: String,
    pub new_message: Option<String>,
    pub original: String,
}

pub(crate) enum TodoItem<'a> {
    Commit(&'a TodoCommit),
    /// A line kept from git's own todo (`label`, `reset`, `merge` with `--rebase-merges`).
    Raw(String),
}

/// The commit a todo line starts, with the message it must end up with.
struct Group {
    /// Index of its first line in the todo (where the base is recorded when it is rewritten).
    head_line: usize,
    message: String,
    /// The message differs from what `pick` + `fixup` leave (the head's original message).
    rewrite: bool,
    /// Given by the user (`new_message`): final, squashed messages are not appended.
    custom: bool,
    /// An `edit` step: its message is the one the user leaves at the stop, never a prepared one.
    edit: bool,
}

const AMEND_COMMAND: &str = "git commit --amend --only --allow-empty";

/// Files a rewritten group's `exec` lines use, in Gitsu's rebase state folder.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum TodoFile {
    /// The prepared commit message.
    Message,
    /// HEAD before the group's first commit was applied.
    Base,
}

impl TodoFile {
    fn path(self, dir: &Path, i: usize) -> PathBuf {
        match self {
            TodoFile::Message => message_path(dir, i),
            TodoFile::Base => dir.join(format!("base-{}", i)),
        }
    }
}

/// `exec` line recording HEAD before a rewritten group (empty on an unborn HEAD).
fn record_base_line(base: &str) -> String {
    format!("exec git rev-parse -q --verify HEAD > {} || true", base)
}

/// `exec` line giving the group's commit its message. The amend only runs when the group made
/// a new commit on top of the recorded base: when its first commit was skipped or dropped as
/// empty, HEAD is still the base (or a commit before it was fixed up) and must not be renamed.
fn amend_line(base: &str, message: &str, verify: bool) -> String {
    let no_verify = if verify { "" } else { " --no-verify" };
    format!(
        "exec b=$(cat {base}); h=$(git rev-parse -q --verify HEAD); p=$(git rev-parse -q --verify HEAD^); \
         if [ \"$h\" != \"$b\" ] && {{ [ \"$p\" = \"$b\" ] || [ -z \"$p\" ]; }}; then {AMEND_COMMAND}{no_verify} -F {message}; fi"
    )
}

/// Renders the todo list and the commit messages it sets. A message change (reword, custom
/// squash message, or the messages of squashed commits) becomes `pick` + `fixup`… followed by
/// a guarded `git commit --amend -F <file>` (see `amend_line`), so git never needs an editor;
/// `file_ref(file, i)` is the shell-quoted path of group `i`'s file.
pub(crate) fn render_todo(
    items: &[TodoItem<'_>],
    file_ref: &dyn Fn(TodoFile, usize) -> String,
    verify: bool,
) -> (String, Vec<String>) {
    let mut lines: Vec<String> = Vec::new();
    let mut messages: Vec<String> = Vec::new();
    let mut group: Option<Group> = None;
    let flush = |group: &mut Option<Group>, lines: &mut Vec<String>, messages: &mut Vec<String>| {
        if let Some(g) = group.take().filter(|g| g.rewrite) {
            let i = messages.len();
            let base = file_ref(TodoFile::Base, i);
            lines.insert(g.head_line, record_base_line(&base));
            lines.push(amend_line(&base, &file_ref(TodoFile::Message, i), verify));
            messages.push(g.message);
        }
    };
    for item in items {
        let c = match item {
            TodoItem::Raw(line) => {
                let line = line.trim();
                if !line.is_empty() && !line.starts_with('#') {
                    flush(&mut group, &mut lines, &mut messages);
                    lines.push(line.to_string());
                }
                continue;
            }
            TodoItem::Commit(c) => c,
        };
        match (&c.action, group.as_mut()) {
            (RebaseAction::Drop, _) => lines.push(format!("drop {}", c.sha)),
            // Git appends a squashed message to the one amended (or split off) at the stop.
            (RebaseAction::Squash | RebaseAction::Fixup, Some(g)) if g.edit => {
                let verb = if c.action == RebaseAction::Squash { "squash" } else { "fixup" };
                lines.push(format!("{} {}", verb, c.sha));
            }
            (RebaseAction::Squash | RebaseAction::Fixup, Some(g)) => {
                lines.push(format!("fixup {}", c.sha));
                if c.action == RebaseAction::Squash && !g.custom {
                    g.message = format!("{}\n\n{}", g.message.trim_end(), c.original.trim_end());
                    g.rewrite = true;
                }
            }
            _ => {
                flush(&mut group, &mut lines, &mut messages);
                let verb = if c.action == RebaseAction::Edit { "edit" } else { "pick" };
                let head_line = lines.len();
                lines.push(format!("{} {}", verb, c.sha));
                let edit = c.action == RebaseAction::Edit;
                let (message, rewrite) = match (&c.new_message, &c.action) {
                    (_, RebaseAction::Edit) => (c.original.clone(), false),
                    (Some(m), _) => (m.clone(), true),
                    (None, RebaseAction::Reword) => {
                        let m = reworded_message(&c.original, &c.subject);
                        let changed = m.trim_end() != c.original.trim_end();
                        (m, changed)
                    }
                    (None, _) => (c.original.clone(), false),
                };
                group = Some(Group { head_line, message, rewrite, custom: c.new_message.is_some() && !edit, edit });
            }
        }
    }
    flush(&mut group, &mut lines, &mut messages);
    let mut todo = lines.join("\n");
    todo.push('\n');
    (todo, messages)
}

/// Maps git's own todo (`--rebase-merges`) onto the plan: its `pick` lines take the plan's
/// actions and messages, `label` / `reset` / `merge` lines are kept in git's order.
pub(crate) fn items_from_generated<'a>(generated: &str, commits: &'a [TodoCommit]) -> Vec<TodoItem<'a>> {
    let mut items = Vec::new();
    for line in generated.lines() {
        let t = line.trim();
        // Commands start with a letter; anything else is a comment (`core.commentChar` may
        // not be `#`).
        if !t.starts_with(|ch: char| ch.is_ascii_alphabetic()) {
            continue;
        }
        let mut parts = t.split_whitespace();
        let verb = parts.next().unwrap_or("");
        let id = parts.next().unwrap_or("");
        let planned = matches!(verb, "pick" | "p")
            .then(|| commits.iter().find(|c| id.len() >= 4 && c.sha.starts_with(id)))
            .flatten();
        match planned {
            Some(c) => items.push(TodoItem::Commit(c)),
            None => items.push(TodoItem::Raw(t.to_string())),
        }
    }
    items
}

/// A squash or fixup that `--rebase-merges` structure (`label`, `reset`, `merge`) separates from
/// the commit it would meld into: `render_todo` would silently turn it into a pick.
fn squash_after_merge_structure<'a>(items: &[TodoItem<'a>]) -> Option<&'a TodoCommit> {
    let mut after_structure = false;
    for item in items {
        match item {
            TodoItem::Raw(_) => after_structure = true,
            TodoItem::Commit(c) => match c.action {
                RebaseAction::Drop => {}
                RebaseAction::Squash | RebaseAction::Fixup if after_structure => return Some(*c),
                _ => after_structure = false,
            },
        }
    }
    None
}

// ── Running git ──────────────────────────────────────────────────────────────

/// Gitsu's files for the running rebase (todo, commit messages), next to git's own state.
const STATE_DIR: &str = "gitsu-rebase";
/// Present when the rewritten commits must be signed: continuing the rebase keeps signing.
const SIGN_FILE: &str = "sign";

fn state_dir(repo: &Repository) -> PathBuf {
    repo.path().join(STATE_DIR)
}

fn reset_state_dir(repo: &Repository) -> GitResult<PathBuf> {
    let dir = state_dir(repo);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Removes Gitsu's rebase files once no operation is left in progress.
pub(crate) fn clear_state_dir_if_done(repo: &Repository) {
    if repo.state() == RepositoryState::Clean {
        let _ = std::fs::remove_dir_all(state_dir(repo));
    }
}

/// True when the running rebase was started with signing on.
pub(crate) fn sign_requested(repo: &Repository) -> bool {
    state_dir(repo).join(SIGN_FILE).exists()
}

fn message_path(dir: &Path, i: usize) -> PathBuf {
    dir.join(format!("message-{}.txt", i))
}

/// Single-quoted for Git's `sh`, with forward slashes (fine for Git for Windows too).
fn shell_quote(path: &Path) -> String {
    let p = path.to_string_lossy().replace('\\', "/");
    format!("'{}'", p.replace('\'', "'\\''"))
}

fn workdir_str(repo: &Repository) -> GitResult<String> {
    repo.workdir()
        .map(|w| w.to_string_lossy().into_owned())
        .ok_or_else(|| GitError::Git("Bare repositories have no working tree".to_string()))
}

/// `shell_quote` of a file of Gitsu's state folder as the sequencer's shell sees it: inside a
/// WSL distribution, its Linux path.
fn quoted_for(cwd: &str, path: &Path) -> String {
    match crate::util::git_path_arg(cwd, &path.to_string_lossy()) {
        Ok(p) => shell_quote(Path::new(&p)),
        Err(_) => shell_quote(path),
    }
}

/// A git command for the sequencer (inside the repository's WSL distribution when it lives
/// there): never waits for an editor; `-c commit.gpgsign=true` (inherited by the commands the
/// todo runs) when signing was asked for.
pub(crate) fn sequencer_command(repo: &Repository, sign: bool) -> GitResult<std::process::Command> {
    let cwd = workdir_str(repo)?;
    let mut cmd = crate::util::git_command_in(&cwd, &["GIT_EDITOR", "GIT_SEQUENCE_EDITOR"]);
    if sign {
        cmd.args(["-c", "commit.gpgsign=true"]);
    }
    cmd.env("GIT_EDITOR", "true");
    Ok(cmd)
}

/// The todo git generates for `args` (needed for `--rebase-merges`): git is run with a
/// sequence editor that copies the list and fails, so the rebase stops before doing anything.
fn generated_todo(repo: &Repository, dir: &Path, args: &[String], sign: bool) -> GitResult<String> {
    let capture = dir.join("generated");
    let editor = format!(
        "f() {{ while IFS= read -r l || [ -n \"$l\" ]; do printf '%s\\n' \"$l\"; done < \"$1\" > {}; exit 1; }}; f",
        quoted_for(&workdir_str(repo)?, &capture)
    );
    let mut cmd = sequencer_command(repo, sign)?;
    cmd.args(args).env("GIT_SEQUENCE_EDITOR", editor);
    let out = crate::util::command_output(cmd, None).map_err(GitError::Git)?;
    std::fs::read_to_string(&capture).map_err(|_| {
        GitError::Git(format!("Could not prepare the rebase: {}", tail(&output_text(&out), 3)))
    })
}

pub(crate) fn output_text(out: &Output) -> String {
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push('\n');
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    crate::util::redact_url_credentials(&text)
}

/// Last `n` meaningful lines (git's progress "Rebasing (1/3)" carriage returns dropped).
fn tail(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text
        .lines()
        .flat_map(|l| l.rsplit('\r').next())
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("hint:") && !l.starts_with("warning: in the working copy"))
        .collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

fn operation_running(repo: &Repository) -> bool {
    repo.state() != RepositoryState::Clean
}

/// Reads a sequencer run (start, continue, skip): stopped (edit, conflicts, failed step) or done.
pub(crate) fn sequencer_outcome(repo_path: &str, out: &Output) -> GitResult<RebaseResult> {
    let repo = Repository::open(repo_path)?;
    let text = output_text(out);
    if operation_running(&repo) {
        let conflicts = GitEngine::collect_conflicts(&repo)?;
        let progress = rebase_progress(&repo);
        let what = progress
            .as_ref()
            .and_then(|p| p.commit.clone())
            .map(|c| format!(" {}", c))
            .unwrap_or_default();
        let message = match progress.as_ref().map(|p| p.kind.as_str()) {
            _ if !conflicts.is_empty() => format!(
                "Stopped on conflicts in {} file{} while applying{}. Resolve them, then continue, skip this commit or abort.",
                conflicts.len(),
                if conflicts.len() == 1 { "" } else { "s" },
                if what.is_empty() { " a commit".to_string() } else { what }
            ),
            Some("edit") => format!(
                "Stopped to edit{}: amend it, or reset and commit it in several parts, then continue.",
                if what.is_empty() { " the commit".to_string() } else { what }
            ),
            _ => {
                let detail = tail(&text, 4);
                if detail.is_empty() { "Stopped. Continue or abort.".to_string() } else { detail }
            }
        };
        return Ok(RebaseResult {
            success: false,
            conflicts,
            current_commit: progress.as_ref().and_then(|p| p.step),
            total_commits: progress.as_ref().and_then(|p| p.total),
            message,
        });
    }
    clear_state_dir_if_done(&repo);
    if !out.status.success() {
        let detail = tail(&text, 4);
        return Err(GitError::Git(if detail.is_empty() { "git failed".to_string() } else { detail }));
    }
    // `--autostash` that could not be re-applied: the changes are in the stash list.
    let message = text
        .lines()
        .find(|l| l.contains("autostash") && l.contains("conflicts"))
        .map(|l| format!("{} Your changes are safe in the stash.", l.trim().trim_end_matches('.')))
        .unwrap_or_default();
    Ok(RebaseResult { success: true, conflicts: vec![], current_commit: None, total_commits: None, message })
}

fn read_trimmed(path: PathBuf) -> Option<String> {
    std::fs::read_to_string(path).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Where the paused rebase or `git am` stands; None when neither is running.
pub fn rebase_progress(repo: &Repository) -> Option<RebaseProgress> {
    let git = repo.path();
    let merge = git.join("rebase-merge");
    let apply = git.join("rebase-apply");
    let (dir, step_file, total_file) = if merge.is_dir() {
        (merge, "msgnum", "end")
    } else if apply.is_dir() {
        (apply, "next", "last")
    } else {
        return None;
    };
    let num = |f: &str| read_trimmed(dir.join(f)).and_then(|s| s.parse::<usize>().ok());
    let commit = read_trimmed(dir.join("stopped-sha"))
        .or_else(|| read_trimmed(dir.join("original-commit")))
        .and_then(|s| repo.revparse_single(&s).ok())
        .map(|o| commit_label(repo, o.id()))
        .or_else(|| read_trimmed(dir.join("final-commit")).map(|m| m.lines().next().unwrap_or("").to_string()));
    let conflicted = repo.index().map(|i| i.has_conflicts()).unwrap_or(false);
    let kind = if conflicted {
        "conflicts"
    } else if dir.join("amend").exists() && dir.join("git-rebase-todo").exists() {
        "edit"
    } else {
        "stopped"
    };
    Some(RebaseProgress { kind: kind.to_string(), commit, step: num(step_file), total: num(total_file) })
}

/// A rebase run by the Git CLI (sequencer todo, or the apply backend): libgit2's rebase API
/// cannot read its state, so continue / skip / abort must go through git.
pub(crate) fn cli_rebase_in_progress(repo: &Repository) -> bool {
    let git = repo.path();
    git.join("rebase-merge").join("git-rebase-todo").exists() || git.join("rebase-apply").is_dir()
}

/// An interactive rebase stopped at an `edit` step (git's `rebase-merge/amend`) without
/// conflicts: like git, committing, amending and resetting are allowed there (to amend or
/// split the commit). A stop on resolved conflicts is not one: committing there would replace
/// the replayed commit's author and message; it is concluded with `git rebase --continue`.
pub(crate) fn stopped_for_edit(repo: &Repository) -> bool {
    matches!(repo.state(), RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge)
        && cli_rebase_in_progress(repo)
        && repo.path().join("rebase-merge").join("amend").exists()
        && !repo.index().map(|i| i.has_conflicts()).unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn commit(dir: &str, file: &str, content: &str, msg: &str) {
        std::fs::write(format!("{}/{}", dir, file), content).unwrap();
        git(dir, &["add", "-A"]);
        git(dir, &["-c", "user.name=Original", "-c", "user.email=orig@x.com", "commit", "-m", msg]);
    }

    /// main: base, m1; topic (from base): t1, t2, merge of `side`, t3.
    fn setup() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        commit(&p, "base.txt", "base\n", "base");
        git(&p, &["checkout", "-b", "side"]);
        commit(&p, "side.txt", "side\n", "side");
        git(&p, &["checkout", "main"]);
        git(&p, &["checkout", "-b", "topic"]);
        commit(&p, "t1.txt", "t1\n", "t1");
        commit(&p, "t2.txt", "t2\n", "t2");
        git(&p, &["-c", "user.name=Original", "-c", "user.email=orig@x.com", "merge", "--no-ff", "side", "-m", "merge side"]);
        commit(&p, "t3.txt", "t3\n", "t3");
        git(&p, &["checkout", "main"]);
        commit(&p, "m1.txt", "m1\n", "m1");
        git(&p, &["checkout", "topic"]);
        (dir, p)
    }

    /// A linear branch `main` with commits c1..cN (file cI.txt each) on top of `base`.
    fn linear(n: usize) -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        commit(&p, "base.txt", "base\n", "base");
        for i in 1..=n {
            commit(&p, &format!("c{}.txt", i), &format!("{}\n", i), &format!("c{}\n\nbody {}", i, i));
        }
        (dir, p)
    }

    fn opts() -> RebaseRunOptions {
        RebaseRunOptions::default()
    }

    fn subjects(p: &str, range: &str) -> Vec<String> {
        git(p, &["log", "--format=%s", "--reverse", range]).lines().map(str::to_string).collect()
    }

    fn tc(sha: &str, action: RebaseAction, original: &str) -> TodoCommit {
        TodoCommit { sha: sha.into(), action, subject: original.lines().next().unwrap_or("").into(), new_message: None, original: original.into() }
    }

    fn file_ref(file: TodoFile, i: usize) -> String {
        match file {
            TodoFile::Message => format!("<m{}>", i),
            TodoFile::Base => format!("<b{}>", i),
        }
    }

    fn render(commits: &[TodoCommit]) -> (String, Vec<String>) {
        let items: Vec<TodoItem> = commits.iter().map(TodoItem::Commit).collect();
        render_todo(&items, &file_ref, true)
    }

    /// The lines around rewritten group `i`: before its first commit, and after its last one.
    fn guard(i: usize) -> (String, String) {
        (record_base_line(&format!("<b{}>", i)), amend_line(&format!("<b{}>", i), &format!("<m{}>", i), true))
    }

    #[test]
    fn todo_translates_actions_and_messages() {
        let mut reword = tc("b", RebaseAction::Reword, "old\n\nbody\n");
        reword.subject = "new".into();
        let (todo, msgs) = render(&[
            tc("a", RebaseAction::Pick, "a\n"),
            reword,
            tc("c", RebaseAction::Edit, "c\n"),
            tc("d", RebaseAction::Drop, "d\n"),
        ]);
        let (base, amend) = guard(0);
        assert_eq!(todo, format!("pick a\n{}\npick b\n{}\nedit c\ndrop d\n", base, amend));
        assert_eq!(msgs, vec!["new\n\nbody\n".to_string()], "single-line reword keeps the body");
    }

    #[test]
    fn todo_squash_groups_get_one_message() {
        let (todo, msgs) = render(&[
            tc("a", RebaseAction::Pick, "a\n"),
            tc("b", RebaseAction::Squash, "b\n"),
            tc("x", RebaseAction::Drop, "x\n"),
            tc("c", RebaseAction::Fixup, "c\n"),
            tc("d", RebaseAction::Pick, "d\n"),
            tc("e", RebaseAction::Fixup, "e\n"),
        ]);
        let (base, amend) = guard(0);
        assert_eq!(todo, format!("{}\npick a\nfixup b\ndrop x\nfixup c\n{}\npick d\nfixup e\n", base, amend));
        assert_eq!(msgs, vec!["a\n\nb".to_string()], "squash appends, fixup keeps, a plain fixup needs no message");

        let mut head = tc("a", RebaseAction::Pick, "a\n");
        head.new_message = Some("combined\n\nall of it\n".into());
        let (todo, msgs) = render(&[head, tc("b", RebaseAction::Squash, "b\n")]);
        assert_eq!(todo, format!("{}\npick a\nfixup b\n{}\n", base, amend));
        assert_eq!(msgs, vec!["combined\n\nall of it\n".to_string()], "a custom message is final");
    }

    #[test]
    fn todo_leading_squash_is_a_pick_and_unchanged_reword_is_a_pick() {
        let (todo, msgs) = render(&[tc("a", RebaseAction::Fixup, "a\n"), tc("b", RebaseAction::Reword, "b\n")]);
        assert_eq!(todo, "pick a\npick b\n");
        assert!(msgs.is_empty());
    }

    #[test]
    fn generated_todo_keeps_merge_structure() {
        let commits = vec![tc("1111111aaaa", RebaseAction::Reword, "s\n"), tc("2222222bbbb", RebaseAction::Drop, "t\n")];
        let mut commits = commits;
        commits[0].subject = "S".into();
        let generated = "label onto\n\n# Branch side\nreset onto\npick 1111111 # s\nlabel side\n\nreset onto\npick 2222222 # t\nmerge -C 3333333 side # merge\n";
        let items = items_from_generated(generated, &commits);
        let (todo, msgs) = render_todo(&items, &file_ref, true);
        let (base, amend) = guard(0);
        assert_eq!(
            todo,
            format!("label onto\nreset onto\n{}\npick 1111111aaaa\n{}\nlabel side\nreset onto\ndrop 2222222bbbb\nmerge -C 3333333 side # merge\n", base, amend)
        );
        assert_eq!(msgs, vec!["S\n".to_string()]);
    }

    #[test]
    fn prepare_skips_merge_commits_and_records_head() {
        let (_dir, p) = setup();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let messages: Vec<&str> = plan.commits.iter().map(|c| c.message.as_str()).collect();
        assert_eq!(messages.len(), 4, "{:?}", messages);
        assert!(!messages.contains(&"merge side"));
        let pos = |m: &str| messages.iter().position(|x| *x == m).unwrap();
        assert!(pos("t1") < pos("t2") && pos("t2") < pos("t3"), "oldest first: {:?}", messages);
        assert!(messages.contains(&"side"));
        assert_eq!(plan.head_sha.as_deref(), Some(git(&p, &["rev-parse", "HEAD"]).as_str()));
        assert_eq!(plan.head_ref.as_deref(), Some("refs/heads/topic"));
    }

    #[test]
    fn apply_uses_current_committer_and_keeps_author() {
        let (_dir, p) = setup();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        let repo = Repository::open(&p).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.summary(), Some("t3"));
        assert_eq!(head.author().name(), Some("Original"));
        assert_eq!(head.committer().name(), Some("Me"));
        assert_eq!(head.parent_count(), 1, "history linearized");
        assert_eq!(repo.head().unwrap().shorthand(), Some("topic"), "the branch moved");
        assert!(!state_dir(&repo).exists(), "Gitsu's rebase files are removed");
    }

    #[test]
    fn apply_with_rebase_merges_keeps_the_merge() {
        let (_dir, p) = setup();
        let mut plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let t1 = plan.commits.iter().position(|c| c.message == "t1").unwrap();
        plan.commits[t1].action = RebaseAction::Reword;
        plan.commits[t1].message = "t1 reworded".into();
        let res = RebaseEngine::apply_rebase(&p, &plan, &RebaseRunOptions { rebase_merges: true, ..opts() }).unwrap();
        assert!(res.success, "{}", res.message);
        let merges = git(&p, &["log", "--merges", "--format=%s", "main..topic"]);
        assert_eq!(merges, "merge side");
        let log = git(&p, &["log", "--format=%s", "main..topic"]);
        assert!(log.contains("t1 reworded") && !log.lines().any(|l| l == "t1"), "{}", log);
    }

    #[test]
    fn apply_reorders_drops_rewords_and_squashes() {
        let (_dir, p) = linear(4);
        let base = git(&p, &["rev-parse", "HEAD~4"]);
        let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~4".to_string()).unwrap();
        // c1 c2 c3 c4 → c3 (reworded), c1 + c4 squashed with a custom message, c2 dropped.
        let c = plan.commits.clone();
        let mut c3 = c[2].clone();
        c3.action = RebaseAction::Reword;
        c3.new_message = Some("third\n\nnew body\n".into());
        let mut c1 = c[0].clone();
        c1.new_message = Some("first and fourth\n".into());
        let mut c4 = c[3].clone();
        c4.action = RebaseAction::Squash;
        let mut c2 = c[1].clone();
        c2.action = RebaseAction::Drop;
        plan.commits = vec![c3, c1, c4, c2];
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "HEAD~2..HEAD"), vec!["third", "first and fourth"]);
        assert_eq!(git(&p, &["log", "-1", "--format=%b", "HEAD~1"]), "new body");
        assert_eq!(git(&p, &["rev-parse", "HEAD~2"]), base);
        assert!(!std::path::Path::new(&format!("{}/c2.txt", p)).exists(), "c2 dropped");
        assert!(std::path::Path::new(&format!("{}/c4.txt", p)).exists());
    }

    #[test]
    fn edit_pauses_then_continue_finishes() {
        let (_dir, p) = linear(3);
        let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~3".to_string()).unwrap();
        plan.commits[1].action = RebaseAction::Edit;
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(!res.success && res.conflicts.is_empty(), "{:?}", res);
        assert!(res.message.starts_with("Stopped to edit"), "{}", res.message);
        let repo = Repository::open(&p).unwrap();
        assert!(stopped_for_edit(&repo));
        assert_eq!(rebase_progress(&repo).unwrap().kind, "edit");
        // Amend the stopped commit (as the composer would), then continue.
        GitEngine::create_commit(&p, "c2 amended", true, false, true).unwrap();
        let res = GitEngine::continue_rebase(&p).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "HEAD~3..HEAD"), vec!["c1", "c2 amended", "c3"]);
        assert_eq!(git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
    }

    /// main: base, then c1 edits f.txt; `other` (from base) edits f.txt differently, then adds g.
    fn conflicting() -> (tempfile::TempDir, String) {
        let (dir, p) = linear(0);
        commit(&p, "f.txt", "base\n", "f");
        git(&p, &["checkout", "-b", "other"]);
        commit(&p, "f.txt", "other\n", "other f");
        commit(&p, "g.txt", "g\n", "g");
        git(&p, &["checkout", "main"]);
        commit(&p, "f.txt", "main\n", "main f");
        git(&p, &["checkout", "other"]);
        (dir, p)
    }

    #[test]
    fn conflict_pauses_then_continue_skip_or_abort() {
        // Continue after resolving.
        let (_d, p) = conflicting();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(!res.success && res.conflicts.len() == 1, "{:?}", res);
        assert!(res.message.contains("conflicts"), "{}", res.message);
        GitEngine::resolve_conflict(&p, "f.txt", ConflictStrategy::Theirs).unwrap();
        // Resolved conflicts are not an edit stop: a plain commit would take over the step.
        assert!(!stopped_for_edit(&Repository::open(&p).unwrap()));
        let err = GitEngine::create_commit(&p, "mine", false, false, true).unwrap_err();
        assert!(err.to_string().contains("continue the rebase"), "{}", err);
        let res = GitEngine::continue_rebase(&p).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "main..other"), vec!["other f", "g"]);
        assert_eq!(git(&p, &["log", "-1", "--format=%an", "other~1"]), "Original", "the step keeps its author");
        assert_eq!(std::fs::read_to_string(format!("{}/f.txt", p)).unwrap(), "other\n");

        // Skip the conflicting commit.
        let (_d, p) = conflicting();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        assert!(!RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap().success);
        let res = GitEngine::skip_rebase_step(&p).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "main..other"), vec!["g"]);

        // Abort restores the branch.
        let (_d, p) = conflicting();
        let before = git(&p, &["rev-parse", "HEAD"]);
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        assert!(!RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap().success);
        GitEngine::abort_rebase(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "HEAD"]), before);
        assert_eq!(git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "other");
        let repo = Repository::open(&p).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert!(!state_dir(&repo).exists());
    }

    #[test]
    fn autostash_keeps_local_changes_and_refuses_without_it() {
        let (_dir, p) = linear(2);
        std::fs::write(format!("{}/base.txt", p), "local edit\n").unwrap();
        let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~2".to_string()).unwrap();
        plan.commits.swap(0, 1);
        let err = RebaseEngine::apply_rebase(&p, &plan, &RebaseRunOptions { autostash: false, ..opts() }).unwrap_err();
        assert!(err.to_string().contains("rebase"), "{}", err);
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "HEAD~2..HEAD"), vec!["c2", "c1"]);
        assert_eq!(std::fs::read_to_string(format!("{}/base.txt", p)).unwrap(), "local edit\n");
    }

    #[test]
    fn cherry_pick_sequence_applies_in_order_and_pauses_on_conflict() {
        let (_d, p) = conflicting();
        // On main: pick `g` then `other f` (conflicts with main's f.txt).
        git(&p, &["checkout", "main"]);
        let g = git(&p, &["rev-parse", "other"]);
        let other_f = git(&p, &["rev-parse", "other~1"]);
        let res = cherry_pick_sequence(&p, &[g.clone(), other_f.clone()], false).unwrap();
        assert!(!res.success && res.conflicts.len() == 1, "{:?}", res);
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "g", "applied in the given order");
        assert_eq!(git(&p, &["log", "-1", "--format=%an", "HEAD"]), "Original");
        // Resolve and conclude through the banner path (complete_merge).
        GitEngine::resolve_conflict(&p, "f.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::complete_merge(&p, None, true).unwrap();
        assert_eq!(subjects(&p, "HEAD~2..HEAD"), vec!["g", "other f"]);
        let repo = Repository::open(&p).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);

        // Skip and abort.
        let (_d, p) = conflicting();
        git(&p, &["checkout", "main"]);
        let before = git(&p, &["rev-parse", "HEAD"]);
        let other_f = git(&p, &["rev-parse", "other~1"]);
        let g = git(&p, &["rev-parse", "other"]);
        assert!(!cherry_pick_sequence(&p, &[other_f.clone(), g.clone()], false).unwrap().success);
        let res = GitEngine::skip_rebase_step(&p).unwrap();
        assert!(res.success, "{:?}", res);
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "g");
        git(&p, &["reset", "--hard", &before]);
        assert!(!cherry_pick_sequence(&p, &[other_f, g], false).unwrap().success);
        GitEngine::abort_merge(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "HEAD"]), before);
        assert!(cherry_pick_sequence(&p, &[], false).is_err());
    }

    #[test]
    fn root_rebase_rewrites_the_first_commit() {
        let (_dir, p) = linear(1);
        let head = git(&p, &["rev-parse", "HEAD"]);
        let repo = Repository::open(&p).unwrap();
        let oids = rebasable_commits(&repo, Oid::from_str(&head).unwrap(), None).unwrap();
        let mut commits = plan_commits(&repo, &oids).unwrap();
        commits[0].action = RebaseAction::Reword;
        commits[0].new_message = Some("root reworded\n".into());
        let plan = RebasePlan {
            onto_sha: String::new(),
            onto_branch: String::new(),
            commits,
            current_idx: None,
            head_sha: Some(head),
            head_ref: Some("refs/heads/main".into()),
        };
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "HEAD"), vec!["root reworded", "c1"]);
    }

    #[test]
    fn apply_refuses_stale_or_tampered_plans() {
        let (_dir, p) = setup();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();

        let mut missing = plan.clone();
        missing.commits.pop();
        assert!(RebaseEngine::apply_rebase(&p, &missing, &opts()).is_err(), "a commit missing from the plan");

        let mut foreign = plan.clone();
        foreign.commits[0].sha = git(&p, &["rev-parse", "main"]);
        let err = RebaseEngine::apply_rebase(&p, &foreign, &opts()).unwrap_err().to_string();
        assert!(err.contains("not part of"), "{}", err);

        commit(&p, "t4.txt", "t4\n", "t4");
        let err = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap_err().to_string();
        assert!(err.contains("changed since"), "{}", err);
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "t4", "nothing rewritten");
    }

    #[test]
    fn apply_drops_commits_that_become_empty() {
        let (_dir, p) = setup();
        git(&p, &["checkout", "main"]);
        commit(&p, "t1.txt", "t1\n", "same as t1 on main");
        git(&p, &["checkout", "topic"]);
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        let log = git(&p, &["log", "--format=%s", "main..topic"]);
        assert!(!log.lines().any(|l| l == "t1"), "{}", log);
        assert!(log.contains("t2") && log.contains("t3"), "{}", log);
    }

    /// Plan with `t1` given `t1_action` (and a new subject when reworded) and `t2` squashed
    /// when asked, on a `main` that already has t1's change: t1 becomes empty and is dropped.
    fn rewritten_empty_head(t1_action: RebaseAction, squash_t2: bool) -> (tempfile::TempDir, String, String) {
        let (dir, p) = setup();
        git(&p, &["checkout", "main"]);
        commit(&p, "t1.txt", "t1\n", "same as t1 on main");
        let main = git(&p, &["rev-parse", "main"]);
        git(&p, &["checkout", "topic"]);
        let mut plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let t1 = plan.commits.iter().position(|c| c.message == "t1").unwrap();
        plan.commits[t1].action = t1_action;
        plan.commits[t1].message = "reworded t1".into();
        if squash_t2 {
            let t2 = plan.commits.iter().position(|c| c.message == "t2").unwrap();
            assert_eq!(t2, t1 + 1);
            plan.commits[t2].action = RebaseAction::Squash;
        }
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        (dir, p, main)
    }

    #[test]
    fn a_reword_dropped_as_empty_renames_nothing() {
        let (_dir, p, main) = rewritten_empty_head(RebaseAction::Reword, false);
        assert_eq!(git(&p, &["rev-parse", "main"]), main);
        assert_eq!(git(&p, &["merge-base", "main", "topic"]), main, "topic still starts from main");
        let log = git(&p, &["log", "--format=%s", "topic"]);
        assert!(!log.contains("reworded t1"), "{}", log);
        assert!(log.contains("t2") && log.contains("t3"), "{}", log);
    }

    #[test]
    fn a_squash_group_whose_head_is_dropped_as_empty_renames_nothing() {
        let (_dir, p, _main) = rewritten_empty_head(RebaseAction::Pick, true);
        let log = git(&p, &["log", "--format=%B", "topic"]);
        assert!(log.contains("same as t1 on main"), "the commit before the group keeps its message: {}", log);
        assert!(!log.lines().any(|l| l == "t1"), "{}", log);
    }

    /// `other f` (conflicting, given `action`) then `g` (squashed when asked) rebased on main;
    /// the conflicting commit is skipped.
    fn skip_rewritten_head(action: RebaseAction, squash_g: bool) -> String {
        let (dir, p) = conflicting();
        let mut plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        plan.commits[0].action = action;
        plan.commits[0].message = "reworded other f".into();
        if squash_g {
            plan.commits[1].action = RebaseAction::Squash;
        }
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(!res.success && res.conflicts.len() == 1, "{:?}", res);
        let res = GitEngine::skip_rebase_step(&p).unwrap();
        assert!(res.success, "{}", res.message);
        let log = git(&p, &["log", "--format=%B", "other"]);
        drop(dir);
        log
    }

    #[test]
    fn skipping_a_reworded_commit_renames_nothing() {
        let log = skip_rewritten_head(RebaseAction::Reword, false);
        assert!(log.contains("main f") && log.contains("g"), "{}", log);
        assert!(!log.contains("reworded other f"), "{}", log);
    }

    #[test]
    fn skipping_the_head_of_a_squash_group_renames_nothing() {
        let log = skip_rewritten_head(RebaseAction::Pick, true);
        assert!(log.contains("main f"), "the commit before the group keeps its message: {}", log);
        assert!(!log.contains("other f"), "{}", log);
    }

    #[test]
    fn generated_todo_with_abbreviated_commands_and_another_comment_char() {
        let commits = vec![tc("1111111aaaa", RebaseAction::Pick, "s\n"), tc("2222222bbbb", RebaseAction::Fixup, "t\n")];
        let generated = "l onto\n\n; Branch side\nt onto\np 1111111 s\np 2222222 t\nl side\nt onto\nm -C 3333333 side ; merge\n; Rebase 1..3 onto 4\n";
        let items = items_from_generated(generated, &commits);
        assert!(squash_after_merge_structure(&items).is_none(), "a comment line is not merge structure");
        let (todo, _) = render_todo(&items, &file_ref, true);
        assert_eq!(todo, "l onto\nt onto\npick 1111111aaaa\nfixup 2222222bbbb\nl side\nt onto\nm -C 3333333 side ; merge\n");

        let after_merge = "l onto\nt onto\np 1111111 s\nl side\nt onto\np 2222222 t\n";
        let items = items_from_generated(after_merge, &commits);
        assert_eq!(squash_after_merge_structure(&items).map(|c| c.sha.as_str()), Some("2222222bbbb"));
    }

    #[test]
    fn keep_merges_refuses_a_squash_right_after_the_merge() {
        let (_dir, p) = setup();
        let before = git(&p, &["rev-parse", "HEAD"]);
        let mut plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let t3 = plan.commits.iter().position(|c| c.message == "t3").unwrap();
        plan.commits[t3].action = RebaseAction::Squash;
        let err = RebaseEngine::apply_rebase(&p, &plan, &RebaseRunOptions { rebase_merges: true, ..opts() }).unwrap_err();
        assert!(err.to_string().contains("Keep merges"), "{}", err);
        assert_eq!(git(&p, &["rev-parse", "HEAD"]), before, "nothing rewritten");
        let repo = Repository::open(&p).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert!(!state_dir(&repo).exists());
    }

    #[test]
    fn keep_merges_with_abbreviated_commands_comment_char_and_strip_cleanup() {
        let (_dir, p) = setup();
        git(&p, &["config", "rebase.abbreviateCommands", "true"]);
        git(&p, &["config", "core.commentChar", ";"]);
        git(&p, &["config", "commit.cleanup", "strip"]);
        let mut plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let t1 = plan.commits.iter().position(|c| c.message == "t1").unwrap();
        plan.commits[t1].action = RebaseAction::Reword;
        plan.commits[t1].new_message = Some("t1 reworded\n\n#42 stays: ';' is the comment char\n".into());
        let t2 = plan.commits.iter().position(|c| c.message == "t2").unwrap();
        plan.commits[t2].action = RebaseAction::Squash;
        let res = RebaseEngine::apply_rebase(&p, &plan, &RebaseRunOptions { rebase_merges: true, ..opts() }).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(git(&p, &["log", "--merges", "--format=%s", "main..topic"]), "merge side");
        let subjects = git(&p, &["log", "--format=%s", "main..topic"]);
        assert!(subjects.lines().any(|l| l == "t1 reworded") && !subjects.lines().any(|l| l == "t2"), "{}", subjects);
        let body = git(&p, &["log", "-1", "--format=%B", ":/t1 reworded"]);
        assert!(body.contains("#42 stays"), "{}", body);
    }

    #[test]
    fn shell_quote_survives_quotes_spaces_and_backslashes() {
        assert_eq!(shell_quote(Path::new("/tmp/a b/c")), "'/tmp/a b/c'");
        assert_eq!(shell_quote(Path::new("/tmp/it's/x")), "'/tmp/it'\\''s/x'");
        assert_eq!(shell_quote(Path::new(r"C:\Users\me\repo\.git\gitsu-rebase\todo")), "'C:/Users/me/repo/.git/gitsu-rebase/todo'");
    }

    #[cfg(windows)]
    #[test]
    fn sequencer_in_wsl_gets_linux_paths_and_its_editor_variables() {
        let cwd = r"\\wsl.localhost\Ubuntu\home\me\repo";
        let todo = Path::new(r"\\wsl.localhost\Ubuntu\home\me\repo\.git\gitsu-rebase\todo");
        assert_eq!(quoted_for(cwd, todo), "'/home/me/repo/.git/gitsu-rebase/todo'");
        assert_eq!(quoted_for(r"C:\repo", Path::new(r"C:\repo\.git\todo")), "'C:/repo/.git/todo'");
        let cmd = crate::util::git_command_in(cwd, &["GIT_EDITOR", "GIT_SEQUENCE_EDITOR"]);
        assert_eq!(cmd.get_program(), "wsl.exe");
        let wslenv = cmd.get_envs().find(|(k, _)| *k == "WSLENV").and_then(|(_, v)| v).unwrap().to_string_lossy().into_owned();
        assert!(wslenv.split(':').any(|e| e == "GIT_SEQUENCE_EDITOR") && wslenv.split(':').any(|e| e == "GIT_EDITOR"), "{}", wslenv);
    }

    #[test]
    fn reword_in_a_folder_with_a_quote_and_spaces() {
        let parent = tempfile::tempdir().unwrap();
        let p = parent.path().join("it's a repo").to_string_lossy().to_string();
        std::fs::create_dir(&p).unwrap();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        commit(&p, "base.txt", "base\n", "base");
        commit(&p, "c1.txt", "1\n", "c1");
        commit(&p, "c2.txt", "2\n", "c2");
        let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~2".to_string()).unwrap();
        plan.commits[0].action = RebaseAction::Reword;
        plan.commits[0].message = "c1 reworded".into();
        let res = RebaseEngine::apply_rebase(&p, &plan, &RebaseRunOptions { rebase_merges: true, ..opts() }).unwrap();
        assert!(res.success, "{}", res.message);
        assert_eq!(subjects(&p, "HEAD~2..HEAD"), vec!["c1 reworded", "c2"]);
    }

    #[test]
    fn todo_squash_into_an_edit_step_is_left_to_git() {
        let mut c = tc("c", RebaseAction::Edit, "c\n");
        c.new_message = Some("ignored\n".into());
        let (todo, msgs) = render(&[c, tc("d", RebaseAction::Squash, "d\n"), tc("e", RebaseAction::Fixup, "e\n")]);
        assert_eq!(todo, "edit c\nsquash d\nfixup e\n");
        assert!(msgs.is_empty(), "no prepared message overwrites the one amended at the stop");
    }

    #[test]
    fn squash_into_an_edit_step_keeps_the_amended_message() {
        let (_dir, p) = linear(2);
        let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~2".to_string()).unwrap();
        plan.commits[0].action = RebaseAction::Edit;
        plan.commits[1].action = RebaseAction::Squash;
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(!res.success && res.message.starts_with("Stopped to edit"), "{}", res.message);
        GitEngine::create_commit(&p, "c1 amended", true, false, true).unwrap();
        let res = GitEngine::continue_rebase(&p).unwrap();
        assert!(res.success, "{}", res.message);
        let msg = git(&p, &["log", "-1", "--format=%B", "HEAD"]);
        assert!(msg.starts_with("c1 amended"), "{}", msg);
        assert!(msg.contains("c2") && !msg.contains('#'), "squashed message appended, no template: {}", msg);
        assert_eq!(git(&p, &["rev-list", "--count", "HEAD"]), "2");
    }

    #[test]
    fn undo_restores_the_branch_before_a_rebase_and_redo_reapplies_it() {
        for kind in ["drop", "reword", "squash"] {
            let (_dir, p) = linear(3);
            let before = git(&p, &["rev-parse", "HEAD"]);
            let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~3".to_string()).unwrap();
            match kind {
                "drop" => plan.commits[1].action = RebaseAction::Drop,
                "reword" => {
                    plan.commits[1].action = RebaseAction::Reword;
                    plan.commits[1].message = "c2 reworded".into();
                }
                _ => plan.commits[2].action = RebaseAction::Squash,
            }
            let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
            assert!(res.success, "{}: {}", kind, res.message);
            let after = git(&p, &["rev-parse", "HEAD"]);
            assert_ne!(after, before);

            let undo = GitEngine::describe_undo(&p).unwrap();
            assert!(undo.can_undo && undo.action == "rebase", "{}: {}", kind, undo.description);
            GitEngine::undo_last_operation(&p).unwrap();
            assert_eq!(git(&p, &["rev-parse", "HEAD"]), before, "{}", kind);
            assert_eq!(git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
            assert_eq!(git(&p, &["status", "--porcelain"]), "", "{}: the files are checked out too", kind);
            assert!(Path::new(&format!("{}/c2.txt", p)).exists(), "{}", kind);

            crate::git::redo::redo(&p).unwrap();
            assert_eq!(git(&p, &["rev-parse", "HEAD"]), after, "{}", kind);
            assert_eq!(git(&p, &["status", "--porcelain"]), "", "{}", kind);
        }
    }

    #[test]
    fn undo_of_a_pushed_rebase_is_refused() {
        let (_dir, p) = linear(2);
        let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~2".to_string()).unwrap();
        plan.commits[0].action = RebaseAction::Drop;
        assert!(RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap().success);
        git(&p, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        let undo = GitEngine::describe_undo(&p).unwrap();
        assert!(!undo.can_undo && undo.description.contains("pushed"), "{}", undo.description);
    }

    #[test]
    fn reworded_messages_go_through_commit_msg_unless_hooks_are_skipped() {
        for skip_hooks in [false, true] {
            let (_dir, p) = linear(2);
            let hooks = std::path::Path::new(&p).join(".git").join("hooks");
            crate::git::hooks::tests::write_hook(&hooks, "commit-msg", "echo 'Change-Id: I123' >> \"$1\"");
            let mut plan = RebaseEngine::prepare_rebase(&p, "HEAD~2".to_string()).unwrap();
            plan.commits[0].action = RebaseAction::Reword;
            plan.commits[0].message = "c1 reworded".into();
            let res = RebaseEngine::apply_rebase(&p, &plan, &RebaseRunOptions { skip_hooks, ..opts() }).unwrap();
            assert!(res.success, "{}", res.message);
            let msg = git(&p, &["log", "-1", "--format=%B", "HEAD~1"]);
            assert!(msg.starts_with("c1 reworded"), "{}", msg);
            assert_eq!(msg.contains("Change-Id: I123"), !skip_hooks, "skip_hooks={}: {}", skip_hooks, msg);
        }
    }

    #[test]
    fn apply_runs_post_rewrite_rebase_hook() {
        let (_dir, p) = setup();
        let hooks = std::path::Path::new(&p).join(".git").join("hooks");
        crate::git::hooks::tests::write_hook(&hooks, "post-rewrite", "echo \"$1\" >> .git/kind.txt");
        let mut plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let t2 = plan.commits.iter().position(|c| c.message == "t2").unwrap();
        plan.commits[t2].action = RebaseAction::Fixup;
        let res = RebaseEngine::apply_rebase(&p, &plan, &opts()).unwrap();
        assert!(res.success, "{}", res.message);
        let kinds = std::fs::read_to_string(format!("{}/.git/kind.txt", p)).unwrap();
        assert!(kinds.lines().any(|l| l.trim() == "rebase"), "{}", kinds);
        assert!(!git(&p, &["log", "--format=%s", "main..topic"]).lines().any(|l| l == "t2"));
    }
}
