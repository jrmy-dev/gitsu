use std::process::{Command, Output};
use std::sync::{Mutex, MutexGuard};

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

/// `git` CLI invocation that never flashes a console window on Windows.
pub fn git_command() -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new("git");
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
            stderr
        };
        return Err(msg);
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn git_output(cwd: &str, args: &[&str]) -> Result<Output, String> {
    git_command()
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "Git executable not found on PATH. Install Git (https://git-scm.com) and restart Gitsu.".to_string()
            } else {
                format!("Failed to run git: {}", e)
            }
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
