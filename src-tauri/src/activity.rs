//! Activity log: every repository operation Gitsu ran (the `blocking_write` commands), every
//! Git CLI command (argv with credentials redacted, exit code, end of the output) and every
//! hook run, newest last in a bounded in-memory log; each entry is also sent to the UI
//! (`activity` event). Recording happens centrally, in `blocking_write`, the Git runner and
//! the hook log, never per operation.

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ActivityEntry {
    pub id: u64,
    /// Repository folder as given (empty when unknown) and its normalized key.
    pub repo_path: String,
    pub repo_key: String,
    /// "operation" (a Gitsu command on a repository), "git" (a Git CLI command) or "hook".
    pub kind: String,
    /// Operation or hook name, or the Git subcommand.
    pub name: String,
    /// Full command line for Git commands (credentials redacted), empty otherwise.
    pub command: String,
    /// Unix time in milliseconds.
    pub started: u64,
    pub duration_ms: u64,
    pub success: bool,
    pub exit_code: Option<i32>,
    /// End of the output (Git, hooks) or the error message, credentials redacted.
    pub output: String,
}

pub const CAPACITY: usize = 500;
const OUTPUT_MAX: usize = 4000;

type Sink = Box<dyn Fn(&ActivityEntry) + Send + Sync>;
static SINK: OnceLock<Sink> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Installs the receiver of new entries (the app emits them as the `activity` event).
pub fn set_sink(sink: Sink) {
    let _ = SINK.set(sink);
}

/// Bounded entries, oldest first.
struct Log {
    entries: VecDeque<ActivityEntry>,
    capacity: usize,
}

impl Log {
    fn new(capacity: usize) -> Self {
        Log { entries: VecDeque::with_capacity(capacity), capacity }
    }

    fn push(&mut self, entry: ActivityEntry) {
        while self.entries.len() >= self.capacity {
            self.entries.pop_front();
        }
        self.entries.push_back(entry);
    }

    fn newest_first(&self) -> Vec<ActivityEntry> {
        self.entries.iter().rev().cloned().collect()
    }
}

fn log() -> &'static Mutex<Log> {
    static LOG: OnceLock<Mutex<Log>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(Log::new(CAPACITY)))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Keeps the end of `text` (where errors are), at most `OUTPUT_MAX` bytes.
fn tail(text: &str) -> String {
    let text = text.trim();
    if text.len() <= OUTPUT_MAX {
        return text.to_string();
    }
    let mut start = text.len() - OUTPUT_MAX;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("…{}", &text[start..])
}

/// A started entry; `finish` records it with its duration.
pub struct Pending {
    repo_path: String,
    kind: &'static str,
    name: String,
    command: String,
    started: u64,
    at: Instant,
}

pub fn start(repo_path: &str, kind: &'static str, name: &str, command: String) -> Pending {
    Pending {
        repo_path: repo_path.to_string(),
        kind,
        name: name.to_string(),
        command,
        started: now_ms(),
        at: Instant::now(),
    }
}

impl Pending {
    pub fn finish(self, success: bool, exit_code: Option<i32>, output: &str) {
        push(self.entry(success, exit_code, output));
    }

    fn entry(self, success: bool, exit_code: Option<i32>, output: &str) -> ActivityEntry {
        let duration_ms = self.at.elapsed().as_millis() as u64;
        ActivityEntry {
            id: 0,
            repo_key: key_of(&self.repo_path),
            repo_path: self.repo_path,
            kind: self.kind.to_string(),
            name: self.name,
            command: self.command,
            started: self.started,
            duration_ms,
            success,
            exit_code,
            output: tail(&crate::util::redact_url_credentials(output)),
        }
    }
}

fn key_of(path: &str) -> String {
    if path.is_empty() {
        String::new()
    } else {
        crate::repo_manager::path_key(path)
    }
}

pub fn push(mut entry: ActivityEntry) {
    entry.id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    crate::util::lock(log()).push(entry.clone());
    if let Some(sink) = SINK.get() {
        sink(&entry);
    }
}

/// Entries, newest first.
pub fn entries() -> Vec<ActivityEntry> {
    crate::util::lock(log()).newest_first()
}

pub fn clear() {
    crate::util::lock(log()).entries.clear();
}

/// A hook run from the hook log.
pub fn record_hook(repo_path: &str, run: &crate::git::hooks::HookRun) {
    push(ActivityEntry {
        id: 0,
        repo_path: repo_path.to_string(),
        repo_key: key_of(repo_path),
        kind: "hook".to_string(),
        name: run.hook.clone(),
        command: String::new(),
        started: run.timestamp,
        duration_ms: run.duration_ms,
        success: run.success,
        exit_code: run.exit_code,
        output: tail(&crate::util::redact_url_credentials(&run.output)),
    });
}

/// Operation name of a `blocking_write` closure: its type name contains the command's
/// function ("…::cmd_stage_file::{{closure}}" → "stage_file").
pub fn operation_name(type_name: &str) -> String {
    type_name
        .split("::")
        .find_map(|seg| seg.strip_prefix("cmd_"))
        .unwrap_or("operation")
        .to_string()
}

/// Config keys whose values are secrets (`-c http.extraHeader=Authorization: …`).
fn secret_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    ["extraheader", "password", "token", "authorization", "secret", "credential"].iter().any(|s| k.contains(s))
}

/// The command line for the log: URL credentials removed, secret config values and
/// `--password=…`-like options masked, arguments with spaces quoted.
pub fn redact_args(program: &str, args: &[String]) -> String {
    let mut out = vec![program.to_string()];
    let mut config_next = false;
    for a in args {
        let mut shown = crate::util::redact_url_credentials(a);
        if config_next {
            if let Some((k, _)) = shown.split_once('=') {
                if secret_key(k) {
                    shown = format!("{}=***", k);
                }
            }
        } else if let Some((k, _)) = shown.split_once('=') {
            if k.starts_with("--") && secret_key(k) {
                shown = format!("{}=***", k);
            }
        }
        config_next = a == "-c";
        out.push(if shown.contains(' ') || shown.is_empty() { format!("\"{}\"", shown) } else { shown });
    }
    out.join(" ")
}

/// The Git subcommand of `args` (after `-c key=value`, `-C dir` and other global options).
pub fn git_subcommand(args: &[String]) -> (Option<&str>, Option<&str>) {
    let mut it = args.iter().map(String::as_str);
    while let Some(a) = it.next() {
        if a == "-c" || a == "-C" {
            it.next();
            continue;
        }
        if a.starts_with('-') {
            continue;
        }
        return (Some(a), it.next());
    }
    (None, None)
}

/// Read-only Git commands Gitsu runs on every refresh (status, attributes, worktree list…):
/// logging them would flood the log with polling.
pub fn quiet_git(args: &[String]) -> bool {
    match git_subcommand(args) {
        (None, _) => true,
        (Some(sub), next) => match sub {
            "version" | "status" | "check-attr" | "rev-parse" | "config" | "hook" | "ls-files" | "cat-file"
            | "for-each-ref" | "show-ref" | "var" => true,
            "worktree" => next == Some("list"),
            "lfs" => matches!(next, Some("version" | "ls-files" | "env" | "status") | None)
                || (next == Some("track") && args.iter().filter(|a| !a.starts_with('-')).count() <= 2),
            _ => false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn redacts_credentials_in_command_lines() {
        let line = redact_args(
            "git",
            &s(&["-c", "http.extraHeader=Authorization: Bearer abc", "push", "https://user:tok@github.com/o/r.git", "--password=hunter2", "-c", "user.name=Me Myself"]),
        );
        assert_eq!(line, "git -c http.extraHeader=*** push https://github.com/o/r.git --password=*** -c \"user.name=Me Myself\"");
        assert!(!line.contains("abc") && !line.contains("tok") && !line.contains("hunter2"));
    }

    #[test]
    fn names_and_quiet_commands() {
        assert_eq!(operation_name("gitsu_app::commands::cmd_stage_file::{{closure}}::{{closure}}"), "stage_file");
        assert_eq!(operation_name("closure"), "operation");
        assert_eq!(git_subcommand(&s(&["-c", "a=b", "-C", "dir", "rebase", "-i"])), (Some("rebase"), Some("-i")));
        assert!(quiet_git(&s(&["status", "--porcelain"])));
        assert!(quiet_git(&s(&["worktree", "list", "--porcelain"])));
        assert!(!quiet_git(&s(&["worktree", "add", "x"])));
        assert!(quiet_git(&s(&["lfs", "track"])));
        assert!(!quiet_git(&s(&["lfs", "track", "*.psd"])));
        assert!(!quiet_git(&s(&["-c", "commit.gpgsign=true", "rebase", "-i", "HEAD~2"])));
    }

    #[test]
    fn log_is_bounded_newest_first_and_output_trimmed() {
        let mut log = Log::new(5);
        for i in 0..12 {
            log.push(start("/r", "operation", &format!("op{}", i), String::new()).entry(true, None, ""));
        }
        let names: Vec<String> = log.newest_first().into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["op11", "op10", "op9", "op8", "op7"]);

        let e = start("/r", "git", "push", String::new()).entry(false, Some(1), &format!("{}https://u:secret@h/x end", "x".repeat(10_000)));
        assert!(e.output.len() <= OUTPUT_MAX + 4 && e.output.ends_with("https://h/x end"));
        assert!(!e.output.contains("secret"));
        assert_eq!((e.success, e.exit_code, e.repo_key.is_empty()), (false, Some(1), false));
    }
}
