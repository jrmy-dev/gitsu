//! Bisect driven by libgit2. State lives in `<gitdir>/gitsu-bisect.json` so the
//! git CLI's own bisect files are never touched.

use git2::{Oid, Repository, Sort};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use super::engine::{ensure_clean_state, ensure_no_tracked_changes, resolve_commit, safe_checkout, short_sha};
use super::types::GitError;

pub const STATE_FILE: &str = "gitsu-bisect.json";

/// Above this many candidates the midpoint is chosen in topological order
/// instead of by exact ancestor counting (which is quadratic).
const EXACT_MIDPOINT_LIMIT: usize = 1500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BisectStatus {
    /// Commit currently checked out for testing (the culprit once complete).
    pub current_sha: String,
    /// Commits that may still be the first bad one.
    pub remaining_count: usize,
    /// Estimated number of good/bad answers still needed.
    pub remaining_steps: usize,
    /// Commits marked good or bad so far.
    pub tested_count: usize,
    pub is_complete: bool,
    /// First bad commit, once found.
    pub result_sha: Option<String>,
    /// "<short sha> <summary>" of the first bad commit, once found.
    pub result_summary: Option<String>,
    /// Human-readable progress or result.
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BisectState {
    /// Full ref name (refs/heads/x) or a SHA when HEAD was detached.
    original_head: String,
    bad: String,
    good: Vec<String>,
    #[serde(default)]
    skipped: Vec<String>,
    current: String,
    #[serde(default)]
    tested: usize,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn state_path(repo: &Repository) -> std::path::PathBuf {
    repo.path().join(STATE_FILE)
}

fn load_state(repo: &Repository) -> Result<Option<BisectState>, String> {
    let path = state_path(repo);
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path).map_err(err)?;
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|e| format!("Corrupted bisect state ({}). Abort the bisect to reset it.", e))
}

fn save_state(repo: &Repository, state: &BisectState) -> Result<(), String> {
    let raw = serde_json::to_string_pretty(state).map_err(err)?;
    std::fs::write(state_path(repo), raw).map_err(err)
}

fn oid(s: &str) -> Result<Oid, String> {
    Oid::from_str(s).map_err(err)
}

fn git_error_to_string(e: GitError) -> String {
    e.to_string()
}

/// Commits reachable from `bad` but not from any good commit, newest first (bad included).
fn candidates(repo: &Repository, state: &BisectState) -> Result<Vec<Oid>, String> {
    let mut walk = repo.revwalk().map_err(err)?;
    walk.set_sorting(Sort::TOPOLOGICAL).map_err(err)?;
    walk.push(oid(&state.bad)?).map_err(err)?;
    for g in &state.good {
        walk.hide(oid(g)?).map_err(err)?;
    }
    walk.collect::<Result<Vec<_>, _>>().map_err(err)
}

fn steps_for(n: usize) -> usize {
    // ceil(log2(n)) answers are needed to isolate one commit among n.
    if n <= 1 { 0 } else { (usize::BITS - (n - 1).leading_zeros()) as usize }
}

/// Picks the candidate splitting the remaining range most evenly.
fn pick_midpoint(repo: &Repository, state: &BisectState, cands: &[Oid]) -> Result<Option<Oid>, String> {
    let bad = oid(&state.bad)?;
    let skipped: HashSet<Oid> = state.skipped.iter().filter_map(|s| Oid::from_str(s).ok()).collect();
    let testable: Vec<Oid> = cands.iter().copied().filter(|c| *c != bad && !skipped.contains(c)).collect();
    if testable.is_empty() {
        return Ok(None);
    }
    let n = cands.len();
    if n > EXACT_MIDPOINT_LIMIT {
        return Ok(Some(testable[testable.len() / 2]));
    }
    let mut best: Option<(usize, Oid)> = None;
    for c in testable {
        // Candidates that would be eliminated if `c` is bad: c and its ancestors in range.
        let mut walk = repo.revwalk().map_err(err)?;
        walk.push(c).map_err(err)?;
        for g in &state.good {
            walk.hide(oid(g)?).map_err(err)?;
        }
        let ancestors = walk.count();
        let score = ancestors.min(n - ancestors);
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, c));
        }
    }
    Ok(best.map(|(_, c)| c))
}

fn checkout_detached(repo: &Repository, target: Oid) -> Result<(), String> {
    let commit = repo.find_commit(target).map_err(err)?;
    safe_checkout(repo, commit.as_object(), "bisect").map_err(git_error_to_string)?;
    repo.set_head_detached(target).map_err(err)
}

fn restore_original(repo: &Repository, state: &BisectState) -> Result<(), String> {
    if state.original_head.starts_with("refs/") {
        if let Ok(reference) = repo.find_reference(&state.original_head) {
            let commit = reference.peel_to_commit().map_err(err)?;
            safe_checkout(repo, commit.as_object(), "bisect reset").map_err(git_error_to_string)?;
            return repo.set_head(&state.original_head).map_err(err);
        }
    }
    match Oid::from_str(&state.original_head) {
        Ok(o) => checkout_detached(repo, o),
        Err(_) => Err(format!("Original branch '{}' no longer exists", state.original_head)),
    }
}

fn commit_label(repo: &Repository, id: Oid) -> String {
    let summary = repo
        .find_commit(id)
        .ok()
        .and_then(|c| c.summary().map(str::to_string))
        .unwrap_or_default();
    format!("{} {}", short_sha(id), summary).trim_end().to_string()
}

/// Computes the next step: checks out the next commit to test, or finishes.
fn advance(repo: &Repository, mut state: BisectState) -> Result<BisectStatus, String> {
    let cands = candidates(repo, &state)?;
    let bad = oid(&state.bad)?;
    let remaining = cands.len().max(1);

    let next = if cands.len() <= 1 { None } else { pick_midpoint(repo, &state, &cands)? };

    match next {
        Some(next) => {
            checkout_detached(repo, next)?;
            state.current = next.to_string();
            save_state(repo, &state)?;
            let steps = steps_for(remaining);
            Ok(BisectStatus {
                current_sha: state.current.clone(),
                remaining_count: remaining,
                remaining_steps: steps,
                tested_count: state.tested,
                is_complete: false,
                result_sha: None,
                result_summary: None,
                message: format!(
                    "Testing {} — {} revisions left (about {} step{})",
                    commit_label(repo, next),
                    remaining,
                    steps,
                    if steps == 1 { "" } else { "s" }
                ),
            })
        }
        None => {
            let label = commit_label(repo, bad);
            let mut message = if cands.len() <= 1 {
                format!("{} is the first bad commit", label)
            } else {
                // Only skipped commits are left: the culprit is ambiguous.
                let others: Vec<String> = cands.iter().filter(|c| **c != bad).map(|c| short_sha(*c)).collect();
                format!(
                    "Could not isolate the first bad commit (skipped commits remain). It is {} or one of: {}",
                    label,
                    others.join(", ")
                )
            };
            // Bisect is over: return to where the user started.
            match restore_original(repo, &state) {
                Ok(()) => {
                    let _ = std::fs::remove_file(state_path(repo));
                }
                Err(e) => {
                    state.current = state.bad.clone();
                    save_state(repo, &state)?;
                    message.push_str(&format!(". Could not return to the original branch ({}); abort the bisect to retry.", e));
                }
            }
            // With only skipped commits left the culprit is ambiguous: no single result.
            let isolated = cands.len() <= 1;
            Ok(BisectStatus {
                current_sha: bad.to_string(),
                remaining_count: cands.len().max(1),
                remaining_steps: 0,
                tested_count: state.tested,
                is_complete: true,
                result_sha: isolated.then(|| bad.to_string()),
                result_summary: isolated.then_some(label),
                message,
            })
        }
    }
}

/// Starts a bisect between a known bad and a known good revision (SHAs, short SHAs or ref names).
pub fn start_bisect(repo_path: &str, bad_sha: &str, good_sha: &str) -> Result<BisectStatus, String> {
    let repo = Repository::open(repo_path).map_err(err)?;
    if load_state(&repo)?.is_some() {
        return Err("A bisect is already in progress. Abort it before starting a new one.".to_string());
    }
    ensure_clean_state(&repo, "start bisect").map_err(git_error_to_string)?;
    ensure_no_tracked_changes(&repo, "start bisect").map_err(git_error_to_string)?;

    let bad = resolve_commit(&repo, bad_sha).map_err(git_error_to_string)?.id();
    let good = resolve_commit(&repo, good_sha).map_err(git_error_to_string)?.id();
    if bad == good {
        return Err("The good and bad commits must be different".to_string());
    }
    if !repo.graph_descendant_of(bad, good).map_err(err)? {
        return Err(format!(
            "The good commit {} is not an ancestor of the bad commit {}",
            short_sha(good),
            short_sha(bad)
        ));
    }

    let head = repo.find_reference("HEAD").map_err(err)?;
    let original_head = match head.symbolic_target() {
        Some(t) if repo.find_reference(t).is_ok() => t.to_string(),
        _ => repo
            .head()
            .ok()
            .and_then(|h| h.target())
            .map(|o| o.to_string())
            .ok_or_else(|| "Cannot bisect a repository without commits".to_string())?,
    };

    let state = BisectState {
        original_head,
        bad: bad.to_string(),
        good: vec![good.to_string()],
        skipped: vec![],
        current: bad.to_string(),
        tested: 0,
    };
    advance(&repo, state)
}

fn mark(repo_path: &str, verdict: &str) -> Result<BisectStatus, String> {
    let repo = Repository::open(repo_path).map_err(err)?;
    let mut state = load_state(&repo)?.ok_or_else(|| "No bisect in progress".to_string())?;
    match verdict {
        "good" => {
            state.good.push(state.current.clone());
            state.tested += 1;
        }
        "bad" => {
            state.bad = state.current.clone();
            state.tested += 1;
        }
        _ => state.skipped.push(state.current.clone()),
    }
    advance(&repo, state)
}

/// Marks the checked-out commit as good and moves to the next one.
pub fn bisect_good(repo_path: &str) -> Result<BisectStatus, String> {
    mark(repo_path, "good")
}

/// Marks the checked-out commit as bad and moves to the next one.
pub fn bisect_bad(repo_path: &str) -> Result<BisectStatus, String> {
    mark(repo_path, "bad")
}

/// Skips the checked-out commit (cannot be tested) and moves to another one.
#[allow(dead_code)]
pub fn bisect_skip(repo_path: &str) -> Result<BisectStatus, String> {
    mark(repo_path, "skip")
}

/// Current bisect progress without changing anything, or None when no bisect runs.
pub fn get_bisect_status(repo_path: &str) -> Result<Option<BisectStatus>, String> {
    let repo = Repository::open(repo_path).map_err(err)?;
    let Some(state) = load_state(&repo)? else { return Ok(None) };
    let remaining = candidates(&repo, &state)?.len().max(1);
    let current = oid(&state.current)?;
    Ok(Some(BisectStatus {
        current_sha: state.current.clone(),
        remaining_count: remaining,
        remaining_steps: steps_for(remaining),
        tested_count: state.tested,
        is_complete: false,
        result_sha: None,
        result_summary: None,
        message: format!("Testing {} — {} revisions left", commit_label(&repo, current), remaining),
    }))
}

/// Ends the bisect and checks out the branch (or commit) that was current at start.
pub fn abort_bisect(repo_path: &str) -> Result<(), String> {
    let repo = Repository::open(repo_path).map_err(err)?;
    if let Some(state) = load_state(&repo).unwrap_or(None) {
        restore_original(&repo, &state)?;
    }
    let path = state_path(&repo);
    if path.exists() {
        std::fs::remove_file(&path).map_err(err)?;
    }
    Ok(())
}

// ── Automated bisect (`git bisect run`) ──────────────────────────────────────

/// What an exit code of the test command means, as for `git bisect run`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunVerdict {
    Good,
    Bad,
    Skip,
    /// The command could not decide (exit code 128 and above, negative, or killed): stop.
    Abort,
}

pub fn classify_exit(code: Option<i32>) -> RunVerdict {
    match code {
        Some(0) => RunVerdict::Good,
        Some(125) => RunVerdict::Skip,
        Some(1..=127) => RunVerdict::Bad,
        _ => RunVerdict::Abort,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct BisectRunStep {
    /// Commit the command was run on.
    pub tested_sha: String,
    /// "good" | "bad" | "skip".
    pub verdict: String,
    pub exit_code: Option<i32>,
    /// End of the command's output.
    pub output: String,
    /// Progress after marking it (the next commit to test, or the result).
    pub status: BisectStatus,
}

#[derive(Debug, Clone, Serialize)]
pub struct BisectRunResult {
    pub status: BisectStatus,
    /// Commits tested by the command.
    pub steps: usize,
    /// Why the run stopped before the end (the bisect itself stays in progress).
    pub stopped: Option<String>,
    pub last_output: String,
}

const RUN_OUTPUT_TAIL: usize = 4000;

fn output_tail(out: &std::process::Output) -> String {
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    let text = text.trim();
    if text.len() <= RUN_OUTPUT_TAIL {
        return text.to_string();
    }
    let mut start = text.len() - RUN_OUTPUT_TAIL;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("…{}", &text[start..])
}

/// The test command run in the working tree: `cmd` on Windows (`sh` inside a WSL
/// distribution), `sh` elsewhere.
pub fn script_command(cwd: &str, script: &str) -> std::process::Command {
    use std::process::{Command, Stdio};
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut c = match crate::wsl::parse(cwd) {
            Some(w) => {
                let mut c = Command::new("wsl.exe");
                c.args(["-d", &w.distro, "--cd", &w.linux_path, "--exec", "sh", "-c", script]);
                c
            }
            None => {
                let mut c = Command::new("cmd");
                // `/S` with the whole line quoted: cmd strips only those outer quotes, so the
                // user's own quoting reaches the command unchanged.
                c.raw_arg(format!("/D /S /C \"{}\"", script));
                c.current_dir(cwd);
                c
            }
        };
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("sh");
        c.args(["-c", script]).current_dir(cwd);
        c
    };
    cmd.stdin(Stdio::null());
    cmd
}

fn run_result(status: BisectStatus, steps: usize, stopped: Option<String>, last_output: String) -> BisectRunResult {
    BisectRunResult { status, steps, stopped, last_output }
}

/// Runs `script` on each commit the bisect checks out and marks it from the exit code until
/// the first bad commit is found, the command aborts or `cancelled` returns true. With
/// `timeout`, a command running longer is killed and stops the run like an abort.
pub fn bisect_run(
    repo_path: &str,
    script: &str,
    timeout: Option<std::time::Duration>,
    cancelled: &dyn Fn() -> bool,
    on_step: &mut dyn FnMut(&BisectRunStep),
) -> Result<BisectRunResult, String> {
    let script = script.trim();
    if script.is_empty() {
        return Err("Enter the command that tests a commit".to_string());
    }
    let mut status = get_bisect_status(repo_path)?.ok_or_else(|| "No bisect in progress. Start one first.".to_string())?;
    // Skipped commits add steps; a generous bound still ends a run that never converges.
    let limit = status.remaining_count * 2 + 16;
    let mut steps = 0;
    let mut last_output = String::new();
    loop {
        if cancelled() {
            return Ok(run_result(status, steps, Some("Cancelled".to_string()), last_output));
        }
        let tested = status.current_sha.clone();
        let mut limits = crate::util::RunLimits::bounded(cancelled).capped();
        limits.total = timeout;
        let out = match crate::util::command_output_limited(script_command(repo_path, script), None, &limits) {
            Ok(o) => o,
            Err(e) if e == crate::util::CANCELLED || cancelled() => {
                return Ok(run_result(status, steps, Some("Cancelled".to_string()), last_output));
            }
            Err(_) if timeout.is_some() => {
                let stopped = format!(
                    "The command did not finish within {} s on {}: it was stopped and the run with it, like an abort. The bisect stays in progress.",
                    timeout.map_or(0, |t| t.as_secs()),
                    short_sha(oid(&tested)?)
                );
                return Ok(run_result(status, steps, Some(stopped), last_output));
            }
            Err(e) => return Err(format!("Could not run the command: {}", e)),
        };
        last_output = output_tail(&out);
        let code = out.status.code();
        let verdict = match classify_exit(code) {
            RunVerdict::Good => "good",
            RunVerdict::Bad => "bad",
            RunVerdict::Skip => "skip",
            RunVerdict::Abort => {
                let why = code.map(|c| format!("exit code {}", c)).unwrap_or_else(|| "no exit code (killed)".to_string());
                let stopped = format!(
                    "The command ended with {} on {}: the run stopped (codes 128 and above abort, like git bisect run).",
                    why,
                    short_sha(oid(&tested)?)
                );
                return Ok(run_result(status, steps, Some(stopped), last_output));
            }
        };
        status = mark(repo_path, verdict)?;
        steps += 1;
        on_step(&BisectRunStep {
            tested_sha: tested,
            verdict: verdict.to_string(),
            exit_code: code,
            output: last_output.clone(),
            status: status.clone(),
        });
        if status.is_complete {
            return Ok(run_result(status, steps, None, last_output));
        }
        if steps >= limit {
            return Ok(run_result(status, steps, Some(format!("Stopped after {} steps", steps)), last_output));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// 10 linear commits; the "bug" file appears in commit 7 (1-based).
    fn setup() -> (tempfile::TempDir, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        let mut shas = Vec::new();
        for i in 1..=10 {
            std::fs::write(format!("{}/f.txt", p), format!("v{}\n", i)).unwrap();
            if i == 7 {
                std::fs::write(format!("{}/bug", p), "bug\n").unwrap();
            }
            git(&p, &["add", "-A"]);
            git(&p, &["commit", "-m", &format!("c{}", i)]);
            shas.push(git(&p, &["rev-parse", "HEAD"]));
        }
        (dir, shas)
    }

    #[test]
    fn bisect_finds_culprit_on_linear_history() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        // Short SHA and ref name are accepted.
        let mut status = start_bisect(p, "main", &shas[0][..8]).unwrap();
        assert!(!status.is_complete);
        assert!(!dir.path().join(".git/BISECT_START").exists(), "must not touch git CLI state");

        let mut guard = 0;
        while !status.is_complete {
            guard += 1;
            assert!(guard < 10, "bisect must converge");
            // The checked-out commit is the one being tested.
            assert_eq!(git(p, &["rev-parse", "HEAD"]), status.current_sha);
            status = if dir.path().join("bug").exists() { bisect_bad(p).unwrap() } else { bisect_good(p).unwrap() };
        }
        assert_eq!(status.result_sha.as_deref(), Some(shas[6].as_str()));
        assert!(status.message.contains("first bad commit"));
        assert_eq!(git(p, &["symbolic-ref", "HEAD"]), "refs/heads/main", "original branch restored");
        assert!(get_bisect_status(p).unwrap().is_none());
    }

    #[test]
    fn bisect_abort_restores_branch() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        start_bisect(p, &shas[9], &shas[0]).unwrap();
        assert!(git(p, &["symbolic-ref", "-q", "HEAD"]).is_empty(), "HEAD detached during bisect");
        abort_bisect(p).unwrap();
        assert_eq!(git(p, &["symbolic-ref", "HEAD"]), "refs/heads/main");
        assert_eq!(git(p, &["rev-parse", "HEAD"]), shas[9]);
    }

    #[test]
    fn bisect_rejects_good_not_ancestor() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        assert!(start_bisect(p, &shas[0], &shas[9]).is_err());
    }

    #[test]
    fn bisect_with_only_skipped_candidates_has_no_single_result() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        // Range of 3 candidates (c8, c9, c10 bad): skip everything testable.
        let mut status = start_bisect(p, &shas[9], &shas[6]).unwrap();
        let mut guard = 0;
        while !status.is_complete {
            guard += 1;
            assert!(guard < 10);
            status = bisect_skip(p).unwrap();
        }
        assert!(status.result_sha.is_none(), "ambiguous result must not name a culprit");
        assert!(status.result_summary.is_none());
        assert!(status.message.contains("Could not isolate"), "{}", status.message);
        assert!(status.message.contains(&shas[7][..7]), "{}", status.message);
    }

    #[test]
    fn exit_codes_map_like_git_bisect_run() {
        assert_eq!(classify_exit(Some(0)), RunVerdict::Good);
        assert_eq!(classify_exit(Some(1)), RunVerdict::Bad);
        assert_eq!(classify_exit(Some(127)), RunVerdict::Bad);
        assert_eq!(classify_exit(Some(125)), RunVerdict::Skip);
        assert_eq!(classify_exit(Some(128)), RunVerdict::Abort);
        assert_eq!(classify_exit(Some(-1)), RunVerdict::Abort);
        assert_eq!(classify_exit(None), RunVerdict::Abort);
    }

    #[cfg(windows)]
    const TEST_BUG: &str = "if exist bug (exit 1) else (exit 0)";
    #[cfg(not(windows))]
    const TEST_BUG: &str = "test ! -f bug";

    #[test]
    fn bisect_run_finds_culprit_with_a_command() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        start_bisect(p, &shas[9], &shas[0]).unwrap();
        let mut seen = Vec::new();
        let result = bisect_run(p, TEST_BUG, None, &|| false, &mut |s| seen.push(s.verdict.clone())).unwrap();
        assert!(result.stopped.is_none(), "{:?}", result.stopped);
        assert_eq!(result.status.result_sha.as_deref(), Some(shas[6].as_str()));
        assert_eq!(result.steps, seen.len());
        assert!(seen.iter().any(|v| v == "good") && seen.iter().any(|v| v == "bad"));
        assert_eq!(git(p, &["symbolic-ref", "HEAD"]), "refs/heads/main");
    }

    #[test]
    fn bisect_run_stops_on_abort_code_and_on_cancel() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        start_bisect(p, &shas[9], &shas[0]).unwrap();
        let result = bisect_run(p, "exit 200", None, &|| false, &mut |_| {}).unwrap();
        assert!(result.stopped.as_deref().unwrap_or("").contains("200"), "{:?}", result.stopped);
        assert_eq!(result.steps, 0);
        assert!(get_bisect_status(p).unwrap().is_some(), "bisect still in progress");

        let result = bisect_run(p, TEST_BUG, None, &|| true, &mut |_| {}).unwrap();
        assert_eq!(result.stopped.as_deref(), Some("Cancelled"));
        abort_bisect(p).unwrap();
        assert!(bisect_run(p, TEST_BUG, None, &|| false, &mut |_| {}).is_err(), "no bisect in progress");
    }

    #[test]
    fn bisect_run_timeout_stops_the_run() {
        let (dir, shas) = setup();
        let p = dir.path().to_str().unwrap();
        start_bisect(p, &shas[9], &shas[0]).unwrap();
        let slow = if cfg!(windows) { "ping -n 30 127.0.0.1 >nul" } else { "sleep 30" };
        let started = std::time::Instant::now();
        let result = bisect_run(p, slow, Some(std::time::Duration::from_secs(1)), &|| false, &mut |_| {}).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
        assert!(result.stopped.as_deref().unwrap_or("").contains("did not finish within 1 s"), "{:?}", result.stopped);
        assert_eq!(result.steps, 0);
        assert!(get_bisect_status(p).unwrap().is_some(), "bisect still in progress");
    }
}
