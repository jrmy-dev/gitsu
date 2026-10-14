//! Repositories inside WSL distributions (`\\wsl$\<distro>\…`, `\\wsl.localhost\<distro>\…`).
//! libgit2 reads them through the Windows file share; the Git CLI runs inside the distribution
//! (`wsl.exe -d <distro> --cd <linux path> --exec git …`), where the files are local and owned by
//! the user. Such folders belong to the Linux user, so libgit2's ownership check refuses them
//! until the user trusts the path (`safe.directory` in the global config, never a global bypass).

/// A path inside a WSL distribution.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslPath {
    pub distro: String,
    /// Absolute path inside the distribution (`/home/me/repo`).
    pub linux_path: String,
}

fn valid_distro(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Parses `\\wsl$\Ubuntu\home\me`, `\\wsl.localhost\Ubuntu\home\me`, their forward-slash forms
/// and the `\\?\UNC\` long-path form. None for any other path.
pub fn parse(path: &str) -> Option<WslPath> {
    let p = path.trim().replace('\\', "/");
    let rest = p
        .strip_prefix("//?/UNC/")
        .or_else(|| p.strip_prefix("//?/unc/"))
        .or_else(|| p.strip_prefix("//"))?;
    let (host, rest) = rest.split_once('/').unwrap_or((rest, ""));
    if !(host.eq_ignore_ascii_case("wsl$") || host.eq_ignore_ascii_case("wsl.localhost")) {
        return None;
    }
    let mut parts = rest.split('/').filter(|s| !s.is_empty());
    let distro = parts.next()?.to_string();
    if !valid_distro(&distro) {
        return None;
    }
    let mut segments = Vec::new();
    for s in parts {
        match s {
            "." => {}
            ".." => return None,
            s => segments.push(s),
        }
    }
    Some(WslPath { distro, linux_path: format!("/{}", segments.join("/")) })
}

/// `path` as seen inside `distro`: a path of that distribution → its Linux path, a Windows
/// drive path → `/mnt/<drive>/…` (WSL's default mount), a relative or Linux path unchanged
/// (backslashes become slashes). None for another distribution or a network share.
pub fn to_linux(distro: &str, path: &str) -> Option<String> {
    if let Some(w) = parse(path) {
        return w.distro.eq_ignore_ascii_case(distro).then_some(w.linux_path);
    }
    let p = path.replace('\\', "/");
    let p = p.strip_prefix("//?/").unwrap_or(&p);
    let b = p.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || b[2] == b'/') {
        return Some(format!("/mnt/{}{}", (b[0] as char).to_ascii_lowercase(), &p[2..]));
    }
    if p.starts_with("//") {
        return None;
    }
    Some(p.to_string())
}

pub fn is_wsl_path(path: &str) -> bool {
    cfg!(windows) && parse(path).is_some()
}

/// Program and leading arguments running `git` for a repository at `cwd` inside its
/// distribution; None when `cwd` is not a WSL path.
pub fn git_invocation(cwd: &str) -> Option<(String, Vec<String>)> {
    let w = parse(cwd)?;
    Some(("wsl.exe".into(), vec!["-d".into(), w.distro, "--cd".into(), w.linux_path, "--exec".into(), "git".into()]))
}

/// `WSLENV` forwarding `names` (environment set for git) into the distribution, keeping the
/// entries already there.
pub fn wslenv(existing: Option<&str>, names: &[&str]) -> String {
    let mut entries: Vec<String> = existing.unwrap_or("").split(':').filter(|e| !e.is_empty()).map(str::to_string).collect();
    for n in names {
        if !entries.iter().any(|e| e.split('/').next() == Some(*n)) {
            entries.push(n.to_string());
        }
    }
    entries.join(":")
}

/// `safe.directory` value matching how libgit2 sees the working tree at `workdir`: forward
/// slashes, no trailing slash (`//wsl.localhost/Ubuntu/home/me/repo`).
pub fn safe_directory_value(workdir: &str) -> String {
    let p = workdir.trim().replace('\\', "/");
    let p = p.strip_prefix("//?/UNC/").map(|r| format!("//{}", r)).unwrap_or(p);
    let trimmed = p.trim_end_matches('/');
    if trimmed.is_empty() { "/".to_string() } else { trimmed.to_string() }
}

/// POSIX regular expression matching exactly `value` (libgit2 multivar matching).
fn exact_regex(value: &str) -> String {
    let mut out = String::from("^");
    for c in value.chars() {
        if "\\^$.|?*+()[]{}".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('$');
    out
}

/// libgit2 refused the repository because another user owns it.
pub fn is_owner_error(e: &git2::Error) -> bool {
    e.code() == git2::ErrorCode::Owner
}

/// Adds `safe.directory = <path>` to the user's global config (once) for a repository that
/// libgit2 refuses for its owner. Refuses paths that open normally or are no repository.
pub fn trust_repository(path: &str) -> Result<String, String> {
    let normalized = crate::repo_manager::normalize_path(path);
    match git2::Repository::open(&normalized) {
        Ok(_) => return Err("This repository is already trusted".into()),
        Err(e) if is_owner_error(&e) => {}
        Err(e) => return Err(crate::error::user_error(e)),
    }
    let value = safe_directory_value(&normalized);
    let mut cfg = crate::git::config_editor::global_config()?;
    add_safe_directory(&mut cfg, &value)?;
    git2::Repository::open(&normalized).map_err(|e| format!("Still refused after trusting it: {}", crate::error::user_error(e)))?;
    Ok(value)
}

fn add_safe_directory(cfg: &mut git2::Config, value: &str) -> Result<(), String> {
    // Replacing the exact same value (or adding it) keeps the other entries untouched.
    cfg.set_multivar("safe.directory", &exact_regex(value), value).map_err(crate::error::user_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wsl_paths() {
        let w = |d: &str, p: &str| Some(WslPath { distro: d.into(), linux_path: p.into() });
        assert_eq!(parse(r"\\wsl$\Ubuntu\home\me\repo"), w("Ubuntu", "/home/me/repo"));
        assert_eq!(parse(r"\\wsl.localhost\Ubuntu-22.04\home\me\"), w("Ubuntu-22.04", "/home/me"));
        assert_eq!(parse("//WSL$/Debian/srv/x"), w("Debian", "/srv/x"));
        assert_eq!(parse(r"\\?\UNC\wsl.localhost\Ubuntu\home\me\."), w("Ubuntu", "/home/me"));
        assert_eq!(parse(r"\\wsl$\Ubuntu"), w("Ubuntu", "/"));
        for other in [r"C:\Users\me", r"\\server\share\x", "/home/me", r"\\wsl$\", r"\\wsl$\bad name\x", r"\\wsl$\Ubuntu\home\..\etc", ""] {
            assert_eq!(parse(other), None, "{other}");
        }
    }

    #[test]
    fn git_runs_inside_the_distribution() {
        let (program, args) = git_invocation(r"\\wsl$\Ubuntu\home\me\repo").unwrap();
        assert_eq!(program, "wsl.exe");
        assert_eq!(args, ["-d", "Ubuntu", "--cd", "/home/me/repo", "--exec", "git"]);
        assert!(git_invocation(r"C:\repo").is_none());
        assert_eq!(wslenv(None, &["GIT_TERMINAL_PROMPT", "GIT_SSH_COMMAND"]), "GIT_TERMINAL_PROMPT:GIT_SSH_COMMAND");
        assert_eq!(wslenv(Some("USERPROFILE/p:GIT_TERMINAL_PROMPT"), &["GIT_TERMINAL_PROMPT", "X"]), "USERPROFILE/p:GIT_TERMINAL_PROMPT:X");
    }

    #[test]
    fn paths_are_translated_for_the_distribution() {
        assert_eq!(to_linux("Ubuntu", r"\\wsl.localhost\Ubuntu\home\me\repo\.git\COMMIT_EDITMSG").as_deref(), Some("/home/me/repo/.git/COMMIT_EDITMSG"));
        assert_eq!(to_linux("ubuntu", "//wsl$/Ubuntu/home/me").as_deref(), Some("/home/me"));
        assert_eq!(to_linux("Ubuntu", r"\\wsl$\Debian\home"), None);
        assert_eq!(to_linux("Ubuntu", r"C:\Users\me\wt").as_deref(), Some("/mnt/c/Users/me/wt"));
        assert_eq!(to_linux("Ubuntu", r"\\?\D:\x").as_deref(), Some("/mnt/d/x"));
        assert_eq!(to_linux("Ubuntu", "E:").as_deref(), Some("/mnt/e"));
        assert_eq!(to_linux("Ubuntu", "/home/me/wt").as_deref(), Some("/home/me/wt"));
        assert_eq!(to_linux("Ubuntu", r"..\wt").as_deref(), Some("../wt"));
        assert_eq!(to_linux("Ubuntu", r"\\server\share\x"), None);
    }

    #[test]
    fn safe_directory_matches_libgit2_paths() {
        assert_eq!(safe_directory_value(r"\\wsl.localhost\Ubuntu\home\me\repo\"), "//wsl.localhost/Ubuntu/home/me/repo");
        assert_eq!(safe_directory_value(r"\\?\UNC\wsl$\Ubuntu\home\me"), "//wsl$/Ubuntu/home/me");
        assert_eq!(exact_regex("//wsl$/a.b"), r"^//wsl\$/a\.b$");
    }

    #[test]
    fn safe_directory_is_added_once_next_to_existing_entries() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("global.gitconfig");
        std::fs::write(&path, "[safe]\n\tdirectory = /other\n").unwrap();
        let mut cfg = git2::Config::open(&path).unwrap();
        add_safe_directory(&mut cfg, "//wsl$/Ubuntu/home/me/repo").unwrap();
        add_safe_directory(&mut cfg, "//wsl$/Ubuntu/home/me/repo").unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.matches("//wsl$/Ubuntu/home/me/repo").count(), 1, "{text}");
        assert!(text.contains("/other"));
    }

    #[test]
    fn trusting_a_normal_repository_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        assert!(trust_repository(&dir.path().to_string_lossy()).unwrap_err().contains("already trusted"));
        assert!(trust_repository(&dir.path().join("missing").to_string_lossy()).is_err());
    }
}
