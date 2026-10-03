use std::io::Read;
use std::process::{Command, Output, Stdio};
use std::sync::{Mutex, MutexGuard};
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

fn git_command_at(cwd: Option<&str>) -> Command {
    let mut cmd = Command::new("git");
    cmd.stdin(Stdio::null()).env("GIT_TERMINAL_PROMPT", "0");
    if !custom_ssh_configured(cwd) {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    if let Some(dir) = cwd {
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
    let mut cmd = git_command_at(Some(cwd));
    cmd.args(args);
    output_with_timeout(cmd, GIT_TIMEOUT).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "Git executable not found on PATH. Install Git (https://git-scm.com) and restart Gitsu.".to_string()
        } else {
            format!("Failed to run git: {}", e)
        }
    })
}

/// `Command::output` with a deadline: the child is killed once `timeout` elapses.
fn output_with_timeout(mut cmd: Command, timeout: Duration) -> std::io::Result<Output> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    // Drain both pipes concurrently so a chatty child never blocks on a full pipe buffer.
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            buf
        })
    };
    let stdout = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let stderr = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));

    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("git did not finish within {} seconds", timeout.as_secs()),
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    Ok(Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let err = output_with_timeout(cmd, Duration::from_millis(300)).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(20));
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
