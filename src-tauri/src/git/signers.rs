//! The allowed signers file that makes SSH signatures show as verified
//! (`gpg.ssh.allowedSignersFile`): lines of `<principal> <key type> <base64 key>`.

use serde::Serialize;
use std::path::{Path, PathBuf};

const CONFIG_KEY: &str = "gpg.ssh.allowedSignersFile";

#[derive(Debug, Clone, Serialize)]
pub struct SignersInfo {
    /// The file `gpg.ssh.allowedSignersFile` points to (global config), None when unset.
    pub configured: Option<String>,
    /// Where a new file is created when nothing is configured.
    pub default_path: String,
    /// The `user.email` of the global config.
    pub email: Option<String>,
    /// Number of keys already listed in the configured file.
    pub entries: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AddedSigner {
    pub path: String,
    /// False when the key was already listed for this e-mail.
    pub added: bool,
    /// The setting had to be created or changed to point to `path`.
    pub configured: bool,
}

fn global_config() -> Result<git2::Config, String> {
    let path = git2::Config::find_global()
        .ok()
        .or_else(|| dirs::home_dir().map(|h| h.join(".gitconfig")))
        .ok_or("Home folder not found")?;
    if !path.exists() {
        std::fs::write(&path, "").map_err(|e| format!("Cannot create {}: {}", path.display(), e))?;
    }
    git2::Config::open(&path).map_err(|e| format!("Cannot open the global Git config: {}", e))
}

fn default_path() -> Result<PathBuf, String> {
    dirs::home_dir().map(|h| h.join(".config").join("git").join("allowed_signers")).ok_or_else(|| "Home folder not found".to_string())
}

fn is_entry(line: &str) -> bool {
    let t = line.trim();
    !t.is_empty() && !t.starts_with('#')
}

pub fn info() -> Result<SignersInfo, String> {
    let cfg = global_config()?;
    let configured = cfg.get_string(CONFIG_KEY).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let entries = configured
        .as_ref()
        .and_then(|p| std::fs::read_to_string(super::signing::expand_home(p)).ok())
        .map(|t| t.lines().filter(|l| is_entry(l)).count())
        .unwrap_or(0);
    Ok(SignersInfo {
        configured,
        default_path: default_path()?.to_string_lossy().into_owned(),
        email: cfg.get_string("user.email").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        entries,
    })
}

/// `<email> <key type> <base64 key>`: the key's comment is dropped.
pub fn format_line(email: &str, public_key: &str) -> Result<String, String> {
    let email = email.trim();
    if email.is_empty() || email.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') {
        return Err("Enter an e-mail address without spaces".into());
    }
    let key = super::keys::parse_public_key(public_key).ok_or("This is not an SSH public key (expected: ssh-ed25519 AAAA… comment)")?;
    let mut parts = key.public_key.split_whitespace();
    let (kind, blob) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    Ok(format!("{} {} {}", email, kind, blob))
}

/// Appends `line` to the file at `path` (created with its folder when missing). False when an
/// identical entry is already there.
pub fn append_entry(path: &Path, line: &str) -> Result<bool, String> {
    let existing = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Cannot read {}: {}", path.display(), e)),
    };
    let normalized = |l: &str| l.split_whitespace().collect::<Vec<_>>().join(" ");
    if existing.lines().any(|l| is_entry(l) && normalized(l) == normalized(line)) {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {}", dir.display(), e))?;
    }
    let mut text = existing;
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(line);
    text.push('\n');
    std::fs::write(path, text).map_err(|e| format!("Cannot write {}: {}", path.display(), e))?;
    Ok(true)
}

/// Lists `public_key` for `email` in the configured allowed signers file, creating the file and
/// setting `gpg.ssh.allowedSignersFile` (global) when it is not configured yet.
pub fn add_signer(email: &str, public_key: &str) -> Result<AddedSigner, String> {
    let line = format_line(email, public_key)?;
    let mut cfg = global_config()?;
    let configured = cfg.get_string(CONFIG_KEY).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let (path, set) = match configured {
        Some(p) => (super::signing::expand_home(&p), false),
        None => (default_path()?, true),
    };
    let added = append_entry(&path, &line)?;
    if set {
        cfg.set_str(CONFIG_KEY, &path.to_string_lossy().replace('\\', "/")).map_err(|e| format!("Cannot set {}: {}", CONFIG_KEY, e))?;
    }
    Ok(AddedSigner { path: path.to_string_lossy().into_owned(), added, configured: set })
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl me@laptop";

    #[test]
    fn line_has_no_comment_and_validates_input() {
        assert_eq!(format_line(" me@x.org ", KEY).unwrap(), "me@x.org ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl");
        assert!(format_line("", KEY).is_err());
        assert!(format_line("a b@x.org", KEY).is_err());
        assert!(format_line("me@x.org", "ssh-rsa not-base64!").is_err());
        assert!(format_line("me@x.org", "hello world").is_err());
    }

    #[test]
    fn entries_are_appended_once_and_files_created() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("allowed_signers");
        let line = format_line("me@x.org", KEY).unwrap();
        assert!(append_entry(&path, &line).unwrap());
        assert!(!append_entry(&path, &line).unwrap(), "same entry twice");
        let other = format_line("you@x.org", KEY).unwrap();
        assert!(append_entry(&path, &other).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap().lines().count(), 2);

        // A file whose last line has no newline keeps its content.
        std::fs::write(&path, "# trusted\nold@x.org ssh-ed25519 AAAA").unwrap();
        assert!(append_entry(&path, &line).unwrap());
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().collect::<Vec<_>>(), ["# trusted", "old@x.org ssh-ed25519 AAAA", line.as_str()]);
    }
}
