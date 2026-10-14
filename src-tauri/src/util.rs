use std::io::{Read, Write};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Locks a mutex, recovering the inner value if a previous holder panicked.
/// A poisoned lock must not take the whole app down with it.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Returns the longest prefix of `s` that is at most `max_bytes` long and ends on a char boundary.
pub fn truncate_str(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Removes `user:password@` from every URL in `text`, so tokens embedded in remote URLs
/// never reach error messages or logs.
pub fn redact_url_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("://") {
        let (head, tail) = rest.split_at(i + 3);
        out.push_str(head);
        let authority_end = tail
            .find(|c: char| matches!(c, '/' | '?' | '#' | '\'' | '"' | '<' | '>') || c.is_whitespace())
            .unwrap_or(tail.len());
        let authority = &tail[..authority_end];
        match authority.rfind('@') {
            Some(at) => out.push_str(&authority[at + 1..]),
            None => out.push_str(authority),
        }
        rest = &tail[authority_end..];
    }
    out.push_str(rest);
    out
}

/// Upper bound for git subprocesses: generous enough for a large `submodule update`,
/// but a wedged process (network stall, unexpected prompt) can no longer hang a command forever.
const GIT_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// True when the user chose their own SSH command (env or `core.sshCommand`, which the
/// `GIT_SSH_COMMAND` variable would override).
fn custom_ssh_configured(cwd: Option<&str>) -> bool {
    if std::env::var_os("GIT_SSH_COMMAND").is_some() || std::env::var_os("GIT_SSH").is_some() {
        return true;
    }
    let config = cwd
        .and_then(|d| git2::Repository::discover(d).ok())
        .and_then(|r| r.config().ok())
        .or_else(|| git2::Config::open_default().ok());
    config.is_some_and(|c| c.get_string("core.sshCommand").is_ok())
}

/// `git` CLI invocation that never flashes a console window on Windows and never waits for
/// interactive input (credentials, passphrases, host-key confirmation): there is no terminal.
pub fn git_command() -> Command {
    git_command_at(None)
}

/// Variables every git subprocess in a WSL distribution gets, forwarded through `WSLENV`.
/// Not `GIT_SSH_COMMAND`: it would override the distribution's own `core.sshCommand` (often
/// `ssh.exe`, to use the Windows agent), which Gitsu cannot read from Windows.
const WSL_GIT_ENV: [&str; 1] = ["GIT_TERMINAL_PROMPT"];

/// `wsl.exe … git` for a repository inside a WSL distribution (Windows only).
fn wsl_git(cwd: Option<&str>) -> Option<(String, Vec<String>)> {
    cwd.filter(|d| crate::wsl::is_wsl_path(d)).and_then(crate::wsl::git_invocation)
}

/// `git` run for the repository at `cwd` (inside its WSL distribution when it lives there), with
/// the variables in `env_names` (set by the caller afterwards) forwarded into the distribution.
pub fn git_command_in(cwd: &str, env_names: &[&str]) -> Command {
    let mut cmd = git_command_at(Some(cwd));
    if wsl_git(Some(cwd)).is_some() && !env_names.is_empty() {
        let mut names: Vec<&str> = WSL_GIT_ENV.to_vec();
        names.extend_from_slice(env_names);
        cmd.env("WSLENV", crate::wsl::wslenv(std::env::var("WSLENV").ok().as_deref(), &names));
    }
    cmd
}

fn git_command_at(cwd: Option<&str>) -> Command {
    let wsl = wsl_git(cwd);
    let mut cmd = match &wsl {
        Some((program, args)) => {
            let mut c = Command::new(program);
            c.args(args);
            c.env("WSLENV", crate::wsl::wslenv(std::env::var("WSLENV").ok().as_deref(), &WSL_GIT_ENV));
            c
        }
        None => Command::new("git"),
    };
    cmd.stdin(Stdio::null()).env("GIT_TERMINAL_PROMPT", "0");
    if wsl.is_none() && !custom_ssh_configured(cwd) {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    if let (Some(dir), None) = (cwd, &wsl) {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// `path` as the git process run for `cwd` must receive it: inside a WSL distribution its Linux
/// path (git there cannot open `\\wsl$\…` or `C:\…`); unchanged otherwise.
pub fn git_path_arg(cwd: &str, path: &str) -> Result<String, String> {
    match wsl_git(Some(cwd)).and_then(|_| crate::wsl::parse(cwd)) {
        Some(w) => crate::wsl::to_linux(&w.distro, path)
            .ok_or_else(|| format!("'{}' cannot be reached from the WSL distribution {}", path, w.distro)),
        None => Ok(path.to_string()),
    }
}

/// `args` for git run in `cwd`, with the ones that are paths of a WSL distribution translated
/// to Linux paths (hook arguments such as the message file).
pub fn git_args_with_paths(cwd: &str, args: &[&str]) -> Vec<String> {
    args.iter()
        .map(|a| match crate::wsl::parse(a) {
            Some(_) => git_path_arg(cwd, a).unwrap_or_else(|_| a.to_string()),
            None => a.to_string(),
        })
        .collect()
}

/// Runs `git <args>` in `cwd` and returns stdout, or a readable error (stderr / missing git).
pub fn run_git(cwd: &str, args: &[&str]) -> Result<String, String> {
    let output = git_output(cwd, args)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let msg = if stderr.is_empty() {
            format!("git {} failed ({})", args.first().copied().unwrap_or(""), output.status)
        } else {
            redact_url_credentials(&stderr)
        };
        return Err(msg);
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn git_output(cwd: &str, args: &[&str]) -> Result<Output, String> {
    git_output_with_stdin(cwd, args, &[], None)
}

/// `git_output` with extra environment variables and, when `stdin` is given, that payload
/// written to the child's standard input.
pub fn git_output_with_stdin(
    cwd: &str,
    args: &[&str],
    envs: &[(&str, &str)],
    stdin: Option<Vec<u8>>,
) -> Result<Output, String> {
    git_output_limited(cwd, args, envs, stdin, &RunLimits::bounded(&|| false))
}

/// `git_output_with_stdin` under explicit `limits`.
pub fn git_output_limited(
    cwd: &str,
    args: &[&str],
    envs: &[(&str, &str)],
    stdin: Option<Vec<u8>>,
    limits: &RunLimits<'_>,
) -> Result<Output, String> {
    command_output_limited(git_command_with(cwd, args, envs), stdin, limits)
}

/// `git <args>` for the repository at `cwd` (the distribution's git for a WSL repository)
/// with `envs` set, and forwarded through `WSLENV` when git runs in WSL.
fn git_command_with(cwd: &str, args: &[&str], envs: &[(&str, &str)]) -> Command {
    let mut cmd = git_command_at(Some(cwd));
    cmd.args(args);
    for (k, v) in envs {
        cmd.env(k, v);
    }
    if wsl_git(Some(cwd)).is_some() && !envs.is_empty() {
        let mut names: Vec<&str> = WSL_GIT_ENV.to_vec();
        names.extend(envs.iter().map(|(k, _)| *k));
        cmd.env("WSLENV", crate::wsl::wslenv(std::env::var("WSLENV").ok().as_deref(), &names));
    }
    cmd
}

/// Runs a prepared command (normally from `git_command`) with the git timeout.
pub fn command_output(cmd: Command, stdin: Option<Vec<u8>>) -> Result<Output, String> {
    command_output_cancellable(cmd, stdin, &|| false)
}

/// Error of a command stopped because `cancelled` returned true.
pub const CANCELLED: &str = "Operation cancelled";

/// A transfer is only stopped after this long without any output (or by the user).
const TRANSFER_IDLE: Duration = Duration::from_secs(5 * 60);
/// Output kept per stream for commands whose output is only shown (hooks, transfers):
/// the first `OUTPUT_HEAD` bytes and the last bytes up to this total.
const OUTPUT_CAP: usize = 1024 * 1024;
const OUTPUT_HEAD: usize = 64 * 1024;

/// How long a subprocess may run and how much of its output is kept.
pub struct RunLimits<'a> {
    /// Killed once this much time has passed.
    pub total: Option<Duration>,
    /// Killed after this long without output on stdout or stderr.
    pub idle: Option<Duration>,
    /// Bytes kept per stream (head and tail); everything when None.
    pub output_cap: Option<usize>,
    /// Killed as soon as this returns true.
    pub cancelled: &'a dyn Fn() -> bool,
}

impl<'a> RunLimits<'a> {
    /// Ordinary git commands: `GIT_TIMEOUT` at most, full output.
    pub fn bounded(cancelled: &'a dyn Fn() -> bool) -> Self {
        RunLimits { total: Some(GIT_TIMEOUT), idle: None, output_cap: None, cancelled }
    }

    /// Keeps only the head and tail of long output (it is shown, not parsed).
    pub fn capped(mut self) -> Self {
        self.output_cap = Some(OUTPUT_CAP);
        self
    }

    /// Transfers (Git LFS, the pre-push hook) take as long as the data needs: no total limit,
    /// only an inactivity limit (run them with progress output forced on), capped output.
    pub fn transfer(cancelled: &'a dyn Fn() -> bool) -> Self {
        RunLimits { total: None, idle: Some(TRANSFER_IDLE), output_cap: Some(OUTPUT_CAP), cancelled }
    }
}

/// `command_output` that kills the command (and what it started) as soon as `cancelled`
/// returns true, failing with `CANCELLED`.
pub fn command_output_cancellable(cmd: Command, stdin: Option<Vec<u8>>, cancelled: &dyn Fn() -> bool) -> Result<Output, String> {
    command_output_limited(cmd, stdin, &RunLimits::bounded(cancelled))
}

pub fn command_output_limited(cmd: Command, stdin: Option<Vec<u8>>, limits: &RunLimits<'_>) -> Result<Output, String> {
    let logged = activity_entry(&cmd);
    let result = output_with_limits(cmd, limits, stdin);
    if let Some(entry) = logged {
        match &result {
            Ok(out) => {
                let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
                text.push_str(&String::from_utf8_lossy(&out.stderr));
                entry.finish(out.status.success(), out.status.code(), &text);
            }
            Err(e) => entry.finish(false, None, &e.to_string()),
        }
    }
    result.map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            "Git executable not found on PATH. Install Git (https://git-scm.com) and restart Gitsu.".to_string()
        }
        std::io::ErrorKind::Interrupted => CANCELLED.to_string(),
        _ => format!("Failed to run git: {}", e),
    })
}

/// `text` without the progress meters git-lfs prints when progress is forced on
/// (`Uploading LFS objects:  50% (1/2)`, rewritten in place with carriage returns).
pub fn without_progress(text: &str) -> String {
    text.split(['\r', '\n'])
        .filter(|line| !line.trim().is_empty() && !line.contains("LFS objects:"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Activity log entry for a Git command (not for the read-only commands run on every refresh).
fn activity_entry(cmd: &Command) -> Option<crate::activity::Pending> {
    let program = std::path::Path::new(cmd.get_program()).file_stem()?.to_string_lossy().to_lowercase();
    let all: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    let (args, cwd) = match program.as_str() {
        "git" => (all, cmd.get_current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default()),
        // Git inside WSL has no current directory: `wsl.exe -d <distro> --cd <linux path> --exec git …`
        // (`wsl::git_invocation`), so the repository is rebuilt from those arguments.
        "wsl" => {
            let exec = all.iter().position(|a| a == "--exec")?;
            if all.get(exec + 1).map(String::as_str) != Some("git") {
                return None;
            }
            let after = |flag: &str| all[..exec].iter().position(|a| a == flag).and_then(|i| all.get(i + 1));
            let cwd = match (after("-d"), after("--cd")) {
                (Some(distro), Some(path)) => format!(r"\\wsl.localhost\{}{}", distro, path.replace('/', "\\")),
                _ => String::new(),
            };
            (all[exec + 2..].to_vec(), cwd)
        }
        _ => return None,
    };
    if crate::activity::quiet_git(&args) {
        return None;
    }
    let (sub, _) = crate::activity::git_subcommand(&args);
    let name = sub.unwrap_or("git").to_string();
    Some(crate::activity::start(&cwd, "git", &name, crate::activity::redact_args("git", &args)))
}

/// How long the output pipes may stay open once the child exited. A process started in the
/// background (by a hook, say) inherits them and can keep them open indefinitely.
const PIPE_GRACE: Duration = Duration::from_secs(2);

/// Output of one stream: everything, or with a cap its head and its most recent tail.
struct Captured {
    head: Vec<u8>,
    tail: Vec<u8>,
    omitted: u64,
    cap: Option<usize>,
}

impl Captured {
    fn push(&mut self, data: &[u8]) {
        let Some(cap) = self.cap else {
            self.head.extend_from_slice(data);
            return;
        };
        let head_room = OUTPUT_HEAD.min(cap).saturating_sub(self.head.len());
        let (to_head, rest) = data.split_at(head_room.min(data.len()));
        self.head.extend_from_slice(to_head);
        self.tail.extend_from_slice(rest);
        let tail_cap = cap.saturating_sub(OUTPUT_HEAD.min(cap));
        // Trimmed in bulk once twice over the limit, so the copy is amortized.
        if self.tail.len() > tail_cap.max(1) * 2 {
            let excess = self.tail.len() - tail_cap;
            self.tail.drain(..excess);
            self.omitted += excess as u64;
        }
    }

    fn finish(mut self) -> Vec<u8> {
        if let Some(cap) = self.cap {
            let tail_cap = cap.saturating_sub(OUTPUT_HEAD.min(cap));
            if self.tail.len() > tail_cap {
                let excess = self.tail.len() - tail_cap;
                self.tail.drain(..excess);
                self.omitted += excess as u64;
            }
        }
        if self.omitted > 0 {
            self.head.extend_from_slice(format!("\n[... {} bytes omitted ...]\n", self.omitted).as_bytes());
        }
        self.head.extend_from_slice(&self.tail);
        self.head
    }
}

/// Collects a pipe from its own thread, so whatever was read can be taken without waiting
/// for an end of file that may never come. `seen` counts every byte, kept or not.
struct PipeReader {
    buf: Arc<Mutex<Captured>>,
    seen: Arc<AtomicU64>,
    done: mpsc::Receiver<()>,
}

impl PipeReader {
    fn spawn(pipe: Option<impl Read + Send + 'static>, cap: Option<usize>) -> Self {
        let buf = Arc::new(Mutex::new(Captured { head: Vec::new(), tail: Vec::new(), omitted: 0, cap }));
        let seen = Arc::new(AtomicU64::new(0));
        let (tx, done) = mpsc::channel();
        let (sink, counter) = (buf.clone(), seen.clone());
        std::thread::spawn(move || {
            if let Some(mut p) = pipe {
                let mut chunk = [0u8; 8192];
                loop {
                    match p.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            counter.fetch_add(n as u64, Ordering::Relaxed);
                            lock(&sink).push(&chunk[..n]);
                        }
                    }
                }
            }
            let _ = tx.send(());
        });
        PipeReader { buf, seen, done }
    }

    fn seen(&self) -> u64 {
        self.seen.load(Ordering::Relaxed)
    }

    fn finish(self, until: Instant) -> Vec<u8> {
        let _ = self.done.recv_timeout(until.saturating_duration_since(Instant::now()));
        let mut guard = lock(&self.buf);
        let captured = std::mem::replace(&mut *guard, Captured { head: Vec::new(), tail: Vec::new(), omitted: 0, cap: None });
        captured.finish()
    }
}

/// The child and every process it starts, so that all of them can be killed: killing `git`
/// alone would leave a hook's shell running with the pipes open. On Windows a Job Object
/// (descendants join it as they are created, even once their parent exited); elsewhere the
/// child's process group.
struct ProcessTree {
    #[cfg(windows)]
    job: Option<windows_sys::Win32::Foundation::HANDLE>,
}

impl ProcessTree {
    /// Processes the child starts before it joins the job (a few instructions after spawn)
    /// would escape it; `taskkill /T` below still covers those.
    fn track(child: &Child) -> Self {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};
            // SAFETY: plain Win32 calls on a handle we own and the live child's process handle.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return ProcessTree { job: None };
                }
                if AssignProcessToJobObject(job, child.as_raw_handle() as _) == 0 {
                    windows_sys::Win32::Foundation::CloseHandle(job);
                    return ProcessTree { job: None };
                }
                // No KILL_ON_JOB_CLOSE: a process a hook deliberately leaves running in the
                // background must survive a normal exit.
                ProcessTree { job: Some(job) }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = child;
            ProcessTree {}
        }
    }

    fn kill(&self, child: &mut Child) {
        let pid = child.id().to_string();
        #[cfg(windows)]
        {
            if let Some(job) = self.job {
                // SAFETY: `job` is a valid job handle until drop.
                unsafe {
                    windows_sys::Win32::System::JobObjects::TerminateJobObject(job, 1);
                }
            }
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = Command::new("taskkill")
                .args(["/T", "/F", "/PID", &pid])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        #[cfg(unix)]
        {
            // The child leads its own process group (see `output_with_limits`).
            let _ = Command::new("kill")
                .args(["-KILL", &format!("-{}", pid)])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = child.kill();
    }
}

#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        if let Some(job) = self.job.take() {
            // SAFETY: closing the handle created in `track`, once.
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(job);
            }
        }
    }
}

/// `Command::output` under `limits`: the child and its descendants are killed when the
/// total time or the time without output runs out, or on cancellation. `stdin`, when given,
/// is written from a thread so a child that does not read it (or reads it slowly) can never
/// block the caller.
pub(crate) fn output_with_limits(mut cmd: Command, limits: &RunLimits<'_>, stdin: Option<Vec<u8>>) -> std::io::Result<Output> {
    if stdin.is_some() {
        cmd.stdin(Stdio::piped());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let tree = ProcessTree::track(&child);
    if let (Some(data), Some(mut pipe)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = pipe.write_all(&data);
        });
    }
    // Drain both pipes concurrently so a chatty child never blocks on a full pipe buffer.
    let stdout = PipeReader::spawn(child.stdout.take(), limits.output_cap);
    let stderr = PipeReader::spawn(child.stderr.take(), limits.output_cap);

    let started = Instant::now();
    let mut last_output = started;
    let mut seen = 0;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        let now = Instant::now();
        let total_seen = stdout.seen() + stderr.seen();
        if total_seen != seen {
            seen = total_seen;
            last_output = now;
        }
        let stop = if (limits.cancelled)() {
            Some(std::io::Error::new(std::io::ErrorKind::Interrupted, CANCELLED))
        } else if limits.total.is_some_and(|t| now.duration_since(started) >= t) {
            let secs = limits.total.map_or(0, |t| t.as_secs());
            Some(std::io::Error::new(std::io::ErrorKind::TimedOut, format!("git did not finish within {} seconds", secs)))
        } else if limits.idle.is_some_and(|i| now.duration_since(last_output) >= i) {
            let secs = limits.idle.map_or(0, |i| i.as_secs());
            Some(std::io::Error::new(std::io::ErrorKind::TimedOut, format!("git produced no output for {} seconds", secs)))
        } else {
            None
        };
        if let Some(err) = stop {
            tree.kill(&mut child);
            let _ = child.wait();
            return Err(err);
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let until = Instant::now() + PIPE_GRACE;
    Ok(Output { status, stdout: stdout.finish(until), stderr: stderr.finish(until) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_in_wsl_is_recorded_for_its_repository() {
        let mut cmd = Command::new("wsl.exe");
        cmd.args(["-d", "Ubuntu", "--cd", "/home/me/wsl-activity", "--exec", "git", "commit", "-m", "x"]);
        activity_entry(&cmd).expect("recorded").finish(true, Some(0), "");
        let key = crate::repo_manager::path_key(r"\\wsl.localhost\Ubuntu\home\me\wsl-activity");
        let e = crate::activity::entries().into_iter().find(|e| e.repo_key == key).expect("same repository key");
        assert_eq!((e.kind.as_str(), e.name.as_str()), ("git", "commit"));

        let mut status = Command::new("wsl.exe");
        status.args(["-d", "Ubuntu", "--cd", "/home/me/wsl-activity", "--exec", "git", "status"]);
        assert!(activity_entry(&status).is_none(), "read-only commands stay quiet");
        assert!(activity_entry(&Command::new("wsl.exe")).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn git_in_wsl_keeps_the_distribution_ssh_command() {
        let env_of = |cmd: &Command, name: &str| {
            cmd.get_envs().find(|(k, _)| *k == name).and_then(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
        };
        let cmd = git_command_at(Some(r"\\wsl.localhost\Ubuntu\home\me\repo"));
        assert_eq!(env_of(&cmd, "GIT_SSH_COMMAND"), None, "the distribution's core.sshCommand applies");
        assert!(!env_of(&cmd, "WSLENV").unwrap().split(':').any(|e| e.starts_with("GIT_SSH_COMMAND")));
        assert_eq!(env_of(&cmd, "GIT_TERMINAL_PROMPT").as_deref(), Some("0"));
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        let cwd = dir.path().to_string_lossy().into_owned();
        if !custom_ssh_configured(Some(&cwd)) {
            assert_eq!(env_of(&git_command_at(Some(&cwd)), "GIT_SSH_COMMAND").as_deref(), Some("ssh -o BatchMode=yes"));
        }
    }

    /// Git LFS transfers, sequencer commands and conflict helpers go through
    /// `git_command_with`: in a WSL repository they run the distribution's git with their
    /// variables (credentials, progress, editor) forwarded.
    #[cfg(windows)]
    #[test]
    fn git_in_wsl_runs_the_distribution_git_with_forwarded_variables() {
        let cwd = r"\\wsl.localhost\Ubuntu\home\me\repo";
        let cmd = git_command_with(cwd, &["lfs", "push", "origin", "main"], &[("GIT_LFS_FORCE_PROGRESS", "1"), ("GITSU_CREDENTIAL_SECRET", "x")]);
        assert!(cmd.get_program().to_string_lossy().to_ascii_lowercase().ends_with("wsl.exe"), "{:?}", cmd.get_program());
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(args.contains(&"Ubuntu".to_string()), "{args:?}");
        assert!(args.ends_with(&["lfs".to_string(), "push".into(), "origin".into(), "main".into()]), "{args:?}");
        let wslenv = cmd.get_envs().find(|(k, _)| *k == "WSLENV").and_then(|(_, v)| v).unwrap().to_string_lossy().into_owned();
        for name in ["GIT_LFS_FORCE_PROGRESS", "GITSU_CREDENTIAL_SECRET", "GIT_TERMINAL_PROMPT"] {
            assert!(wslenv.split(':').any(|e| e == name), "{name} in {wslenv}");
        }
        let local = tempfile::tempdir().unwrap();
        let cmd = git_command_with(&local.path().to_string_lossy(), &["status"], &[("GIT_EDITOR", "true")]);
        assert_eq!(cmd.get_program(), "git");
        assert_eq!(cmd.get_current_dir(), Some(local.path()));
    }

    #[cfg(windows)]
    #[test]
    fn git_in_wsl_gets_linux_path_arguments() {
        let cwd = r"\\wsl.localhost\Ubuntu\home\me\repo";
        assert_eq!(git_path_arg(cwd, r"\\wsl.localhost\Ubuntu\home\me\repo\.git\gitsu-hook-input-1").unwrap(), "/home/me/repo/.git/gitsu-hook-input-1");
        assert_eq!(git_path_arg(cwd, r"C:\Users\me\wt").unwrap(), "/mnt/c/Users/me/wt");
        assert_eq!(git_path_arg(cwd, "/home/me/wt").unwrap(), "/home/me/wt");
        assert!(git_path_arg(cwd, r"\\wsl$\Debian\home").is_err());
        assert_eq!(git_path_arg(r"C:\repo", r"C:\Users\me\wt").unwrap(), r"C:\Users\me\wt", "native git keeps Windows paths");
        assert_eq!(
            git_args_with_paths(cwd, &["//wsl.localhost/Ubuntu/home/me/repo/.git/COMMIT_EDITMSG", "message"]),
            ["/home/me/repo/.git/COMMIT_EDITMSG", "message"]
        );
        assert_eq!(git_args_with_paths(r"C:\repo", &["C:/repo/.git/COMMIT_EDITMSG"]), ["C:/repo/.git/COMMIT_EDITMSG"]);
    }

    #[test]
    fn truncate_respects_char_boundaries() {
        let s = "aé€😀";
        // 'a'=1, 'é'=2, '€'=3, '😀'=4 bytes
        assert_eq!(truncate_str(s, 0), "");
        assert_eq!(truncate_str(s, 1), "a");
        assert_eq!(truncate_str(s, 2), "a");
        assert_eq!(truncate_str(s, 3), "aé");
        assert_eq!(truncate_str(s, 5), "aé");
        assert_eq!(truncate_str(s, 6), "aé€");
        assert_eq!(truncate_str(s, 9), "aé€");
        assert_eq!(truncate_str(s, 10), s);
        assert_eq!(truncate_str(s, 100), s);
    }

    #[test]
    fn redacts_userinfo_in_urls() {
        assert_eq!(
            redact_url_credentials("fatal: unable to access 'https://user:ghp_secret@github.com/o/r.git/': 403"),
            "fatal: unable to access 'https://github.com/o/r.git/': 403"
        );
        assert_eq!(redact_url_credentials("https://tok@host"), "https://host");
        assert_eq!(redact_url_credentials("a http://x@h/p and ssh://git@h:22/p"), "a http://h/p and ssh://h:22/p");
        assert_eq!(redact_url_credentials("git@github.com:o/r.git"), "git@github.com:o/r.git");
        assert_eq!(redact_url_credentials("https://github.com/a@b"), "https://github.com/a@b");
        assert_eq!(redact_url_credentials("no url here"), "no url here");
    }

    #[test]
    fn git_subprocess_is_non_interactive() {
        let cmd = git_command();
        let envs: Vec<_> = cmd.get_envs().collect();
        assert!(envs.iter().any(|(k, v)| *k == "GIT_TERMINAL_PROMPT" && *v == Some("0".as_ref())));
    }

    #[test]
    fn git_output_runs_and_reports_errors() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        assert!(run_git(cwd, &["--version"]).unwrap().starts_with("git version"));
        assert!(run_git(cwd, &["rev-parse", "HEAD"]).is_err());
    }

    fn total(limit: Duration) -> RunLimits<'static> {
        RunLimits { total: Some(limit), idle: None, output_cap: None, cancelled: &|| false }
    }

    fn idle(limit: Duration) -> RunLimits<'static> {
        RunLimits { total: None, idle: Some(limit), output_cap: Some(4096), cancelled: &|| false }
    }

    #[test]
    fn idle_limit_spares_a_chatty_child_and_stops_a_silent_one() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        // Runs longer than the idle limit, but reports progress more often than that.
        let out = output_with_limits(git_sh(cwd, "for i in 1 2 3 4 5 6; do echo tick >&2; sleep 0.4; done; echo done"), &idle(Duration::from_millis(1500)), None).unwrap();
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains("done"));

        let start = Instant::now();
        let err = output_with_limits(git_sh(cwd, "echo start; sleep 20"), &idle(Duration::from_millis(1500)), None).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(err.to_string().contains("no output"), "{err}");
        assert!(start.elapsed() < Duration::from_secs(15));
    }

    #[test]
    fn progress_meters_are_dropped() {
        let text = "Uploading LFS objects:   0% (0/2)\rUploading LFS objects:  50% (1/2)\rUploading LFS objects: 100% (2/2), done.\nerror: denied\n";
        assert_eq!(without_progress(text), "error: denied");
    }

    #[test]
    fn capped_output_keeps_head_and_tail() {
        let mut c = Captured { head: Vec::new(), tail: Vec::new(), omitted: 0, cap: Some(OUTPUT_HEAD + 10) };
        c.push(&vec![b'h'; OUTPUT_HEAD]);
        for _ in 0..1000 {
            c.push(b"middle-middle-");
        }
        c.push(b"0123456789");
        let out = String::from_utf8(c.finish()).unwrap();
        assert!(out.starts_with(&"h".repeat(OUTPUT_HEAD)));
        assert!(out.ends_with("0123456789"), "{}", &out[out.len() - 40..]);
        assert!(out.contains("bytes omitted"));
        assert!(out.len() < OUTPUT_HEAD + 100);

        let mut all = Captured { head: Vec::new(), tail: Vec::new(), omitted: 0, cap: None };
        all.push(&vec![b'x'; 3 * OUTPUT_CAP]);
        assert_eq!(all.finish().len(), 3 * OUTPUT_CAP);
    }

    #[test]
    fn timeout_kills_slow_child() {
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("powershell");
            c.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"]);
            c
        } else {
            let mut c = Command::new("sleep");
            c.arg("30");
            c
        };
        cmd.stdin(Stdio::null());
        let start = Instant::now();
        let err = output_with_limits(cmd, &total(Duration::from_millis(300)), None).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(20));
    }

    /// `git -c alias.x=!<script> x`: a shell command through Git's own `sh`, which is also
    /// what runs hooks (on Windows `sh` is usually not on PATH).
    fn git_sh(dir: &str, script: &str) -> Command {
        let mut cmd = git_command_at(Some(dir));
        cmd.args(["-c", &format!("alias.gitsu-test=!{}", script), "gitsu-test"]);
        cmd
    }

    #[test]
    fn stdin_payload_reaches_the_child() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let out = output_with_limits(git_sh(cwd, "cat"), &total(Duration::from_secs(60)), Some(b"a b\nc d\n".to_vec())).unwrap();
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout), "a b\nc d\n");
    }

    #[test]
    fn background_process_holding_the_pipes_does_not_hang() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let start = Instant::now();
        let out = output_with_limits(git_sh(cwd, "sleep 20 & echo started"), &total(Duration::from_secs(60)), None).unwrap();
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains("started"));
        assert!(start.elapsed() < Duration::from_secs(10), "returned after {:?}", start.elapsed());
    }

    #[test]
    fn timeout_kills_the_whole_process_tree() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let marker = dir.path().join("survived");
        let start = Instant::now();
        let err = output_with_limits(git_sh(cwd, "sleep 3; echo x > survived"), &total(Duration::from_millis(700)), None).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_secs(5));
        assert!(!marker.exists(), "the shell started by git outlived the timeout");
    }

    #[test]
    fn cancellation_stops_the_command() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        let start = Instant::now();
        let stop_after = start + Duration::from_millis(500);
        let err = command_output_cancellable(git_sh(cwd, "sleep 30"), None, &|| Instant::now() >= stop_after).unwrap_err();
        assert_eq!(err, CANCELLED);
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn lock_recovers_from_poison() {
        let m = std::sync::Arc::new(Mutex::new(1));
        let m2 = m.clone();
        let _ = std::thread::spawn(move || {
            let _g = m2.lock().unwrap();
            panic!("poison");
        })
        .join();
        assert!(m.is_poisoned());
        *lock(&m) += 1;
        assert_eq!(*lock(&m), 2);
    }
}
