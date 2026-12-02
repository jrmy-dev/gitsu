//! Git config editor: a fixed set of keys, read per scope (repository / global) with the
//! effective value, written through libgit2 to the chosen scope after validation.

use git2::{Config, ConfigLevel};
use serde::Serialize;
use std::path::PathBuf;

/// Keys the editor shows, in order.
pub const KEYS: &[&str] = &[
    "user.name", "user.email", "core.autocrlf", "core.longpaths", "init.defaultBranch", "pull.rebase", "fetch.prune", "commit.gpgsign",
];

/// Keys of Settings › Signing, in order.
pub const SIGNING_KEYS: &[&str] = &[
    "gpg.format", "user.signingkey", "gpg.program", "gpg.ssh.program", "gpg.ssh.allowedSignersFile", "commit.gpgsign", "tag.gpgSign",
];

/// Keys of the repository settings dialog's Hooks section.
pub const HOOKS_KEYS: &[&str] = &["core.hooksPath"];

/// The keys of a section: the Git config editor (`None`), "signing" or "hooks".
pub fn keys_for(section: Option<&str>) -> Result<&'static [&'static str], String> {
    match section {
        None | Some("general") => Ok(KEYS),
        Some("signing") => Ok(SIGNING_KEYS),
        Some("hooks") => Ok(HOOKS_KEYS),
        Some(other) => Err(format!("Unknown config section '{}'", other)),
    }
}

fn editable(key: &str) -> bool {
    KEYS.contains(&key) || SIGNING_KEYS.contains(&key) || HOOKS_KEYS.contains(&key)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ConfigValue {
    pub key: String,
    pub local: Option<String>,
    pub global: Option<String>,
    /// The value Git uses here, and which scope it comes from ("local", "global", "system", "other").
    pub effective: Option<String>,
    pub effective_scope: Option<String>,
}

fn bool_value(v: &str) -> Option<&'static str> {
    match v.to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some("true"),
        "false" | "no" | "off" | "0" => Some("false"),
        _ => None,
    }
}

/// The value to write for `key`, normalized, or why it is refused.
pub fn validate(key: &str, value: &str) -> Result<String, String> {
    let v = value.trim();
    if v.contains(['\n', '\r', '\0']) {
        return Err("Values cannot contain line breaks".into());
    }
    let one_of = |allowed: &[&str]| {
        let lower = v.to_ascii_lowercase();
        allowed
            .iter()
            .find(|a| **a == lower)
            .map(|a| a.to_string())
            .ok_or_else(|| format!("{} must be one of: {}", key, allowed.join(", ")))
    };
    match key {
        "user.name" => {
            if v.is_empty() || v.chars().count() > 200 {
                Err("Enter a name (at most 200 characters)".into())
            } else {
                Ok(v.to_string())
            }
        }
        "user.email" => {
            let ok = v.len() <= 254 && v.split_once('@').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty()) && !v.contains(|c: char| c.is_whitespace() || c == '<' || c == '>');
            if ok { Ok(v.to_string()) } else { Err(format!("'{}' is not an e-mail address", v)) }
        }
        "core.autocrlf" => bool_value(v).map(str::to_string).map_or_else(|| one_of(&["input"]).map_err(|_| "core.autocrlf must be true, false or input".to_string()), Ok),
        "pull.rebase" => bool_value(v).map(str::to_string).map_or_else(|| one_of(&["merges", "interactive"]).map_err(|_| "pull.rebase must be true, false, merges or interactive".to_string()), Ok),
        "core.longpaths" | "fetch.prune" | "commit.gpgsign" | "tag.gpgSign" => bool_value(v).map(str::to_string).ok_or_else(|| format!("{} must be true or false", key)),
        "init.defaultBranch" => {
            if !v.is_empty() && !v.starts_with('-') && git2::Branch::name_is_valid(v).unwrap_or(false) {
                Ok(v.to_string())
            } else {
                Err(format!("'{}' is not a valid branch name", v))
            }
        }
        "gpg.format" => one_of(&["openpgp", "x509", "ssh"]),
        // Forward slashes: Git reads a backslash in a config value as an escape.
        "core.hooksPath" => {
            if v.is_empty() || v.len() > 8192 {
                Err("Enter a folder for the hooks".into())
            } else {
                Ok(v.replace('\\', "/"))
            }
        }
        "user.signingkey" | "gpg.program" | "gpg.ssh.program" | "gpg.ssh.allowedSignersFile" => {
            if v.is_empty() || v.len() > 8192 {
                Err(format!("Enter a value for {}", key))
            } else {
                Ok(v.to_string())
            }
        }
        _ => Err(format!("'{}' cannot be edited here", key)),
    }
}

fn get(cfg: Option<&Config>, key: &str) -> Option<String> {
    cfg?.get_string(key).ok()
}

fn scope_name(level: ConfigLevel) -> &'static str {
    match level {
        ConfigLevel::Local | ConfigLevel::Worktree => "local",
        ConfigLevel::Global | ConfigLevel::XDG => "global",
        ConfigLevel::System | ConfigLevel::ProgramData => "system",
        _ => "other",
    }
}

/// `keys` with their local, global and effective values.
pub fn read(keys: &[&str], local: Option<&Config>, global: Option<&Config>, effective: &Config) -> Vec<ConfigValue> {
    keys.iter()
        .map(|key| {
            let entry = effective.get_entry(key).ok();
            ConfigValue {
                key: key.to_string(),
                local: get(local, key),
                global: get(global, key),
                effective: entry.as_ref().and_then(|e| e.value().map(str::to_string)),
                effective_scope: entry.map(|e| scope_name(e.level()).to_string()),
            }
        })
        .collect()
}

/// Sets (`Some`) or removes (`None`) `key` in `cfg`, which is a single scope's file.
pub fn write(cfg: &mut Config, key: &str, value: Option<&str>) -> Result<(), String> {
    if !editable(key) {
        return Err(format!("'{}' cannot be edited here", key));
    }
    match value {
        Some(v) => {
            let v = validate(key, v)?;
            cfg.set_str(key, &v).map_err(crate::error::user_error)
        }
        None => match cfg.remove(key) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(()),
            Err(e) => Err(crate::error::user_error(e)),
        },
    }
}

/// The user's global config file, created empty when missing (in the home folder libgit2 uses).
pub fn global_config() -> Result<Config, String> {
    if let Ok(path) = Config::find_global() {
        return Config::open(&path).map_err(crate::error::user_error);
    }
    let home = super::known_hosts::home_candidates(&|n| std::env::var(n).ok(), dirs::home_dir(), cfg!(windows))
        .into_iter()
        .next()
        .ok_or("No home folder for ~/.gitconfig")?;
    let path: PathBuf = home.join(".gitconfig");
    if !path.exists() {
        std::fs::write(&path, "").map_err(|e| format!("Cannot create {}: {}", path.display(), e))?;
    }
    Config::open(&path).map_err(crate::error::user_error)
}

/// The repository's own config file (`.git/config`).
pub fn local_config(repo: &git2::Repository) -> Result<Config, String> {
    repo.config().and_then(|c| c.open_level(ConfigLevel::Local)).map_err(crate::error::user_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hooks_path_is_editable_and_written_with_forward_slashes() {
        assert_eq!(keys_for(Some("hooks")).unwrap(), HOOKS_KEYS);
        assert_eq!(validate("core.hooksPath", " C:\\repo\\hooks ").unwrap(), "C:/repo/hooks");
        assert_eq!(validate("core.hooksPath", ".githooks").unwrap(), ".githooks");
        assert!(validate("core.hooksPath", "  ").is_err());
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let mut cfg = local_config(&repo).unwrap();
        write(&mut cfg, "core.hooksPath", Some("~/team-hooks")).unwrap();
        assert_eq!(crate::git::hooks::hooks_dir(&repo), crate::git::hooks::expand_home("~/team-hooks"));
        write(&mut cfg, "core.hooksPath", None).unwrap();
        assert_eq!(crate::git::hooks::hooks_dir(&repo), repo.path().join("hooks"));
    }

    #[test]
    fn values_are_validated_and_normalized() {
        assert_eq!(validate("core.autocrlf", "Input").unwrap(), "input");
        assert_eq!(validate("core.autocrlf", "yes").unwrap(), "true");
        assert!(validate("core.autocrlf", "maybe").is_err());
        assert_eq!(validate("pull.rebase", "merges").unwrap(), "merges");
        assert_eq!(validate("fetch.prune", "ON").unwrap(), "true");
        assert!(validate("commit.gpgsign", "sometimes").is_err());
        assert_eq!(validate("user.email", " me@example.com ").unwrap(), "me@example.com");
        for bad in ["me", "@x", "a b@c", "<a@b>"] {
            assert!(validate("user.email", bad).is_err(), "{bad}");
        }
        assert!(validate("user.name", "a\nb").is_err());
        assert!(validate("user.name", "").is_err());
        assert_eq!(validate("init.defaultBranch", "trunk").unwrap(), "trunk");
        assert!(validate("init.defaultBranch", "a..b").is_err());
        assert!(validate("core.editor", "vim").is_err());
        assert_eq!(validate("gpg.format", "SSH").unwrap(), "ssh");
        assert!(validate("gpg.format", "pgp").is_err());
        assert_eq!(validate("tag.gpgSign", "yes").unwrap(), "true");
        assert_eq!(validate("user.signingkey", " key::ssh-ed25519 AAAA me ").unwrap(), "key::ssh-ed25519 AAAA me");
        assert!(validate("gpg.ssh.allowedSignersFile", " ").is_err());
        assert!(keys_for(Some("signing")).unwrap().contains(&"gpg.ssh.allowedSignersFile"));
        assert!(keys_for(Some("other")).is_err());
    }

    #[test]
    fn scoped_read_and_write() {
        let dir = tempfile::tempdir().unwrap();
        let global_path = dir.path().join("global.gitconfig");
        std::fs::write(&global_path, "[user]\n\tname = Global Name\n[pull]\n\trebase = true\n").unwrap();
        let repo = git2::Repository::init(dir.path().join("repo")).unwrap();
        let mut local = local_config(&repo).unwrap();
        let mut global = Config::open(&global_path).unwrap();

        write(&mut local, "user.name", Some("Local Name")).unwrap();
        write(&mut local, "core.autocrlf", Some("INPUT")).unwrap();
        write(&mut global, "fetch.prune", Some("yes")).unwrap();
        assert!(write(&mut local, "core.editor", Some("vim")).is_err());
        assert!(write(&mut local, "fetch.prune", Some("perhaps")).is_err());

        // Effective view: the local file over the global one.
        let mut effective = Config::new().unwrap();
        effective.add_file(&global_path, ConfigLevel::Global, false).unwrap();
        effective.add_file(&repo.path().join("config"), ConfigLevel::Local, false).unwrap();
        let local = local_config(&repo).unwrap();
        let global = Config::open(&global_path).unwrap();
        let values = read(KEYS, Some(&local), Some(&global), &effective.snapshot().unwrap());
        let by_key = |k: &str| values.iter().find(|v| v.key == k).unwrap().clone();
        let name = by_key("user.name");
        assert_eq!((name.local.as_deref(), name.global.as_deref()), (Some("Local Name"), Some("Global Name")));
        assert_eq!((name.effective.as_deref(), name.effective_scope.as_deref()), (Some("Local Name"), Some("local")));
        let rebase = by_key("pull.rebase");
        assert_eq!((rebase.effective.as_deref(), rebase.effective_scope.as_deref()), (Some("true"), Some("global")));
        assert_eq!(by_key("core.autocrlf").local.as_deref(), Some("input"));
        assert_eq!(by_key("fetch.prune").global.as_deref(), Some("true"));
        assert!(by_key("commit.gpgsign").effective.is_none());

        // Unset, also when already absent.
        let mut local = local_config(&repo).unwrap();
        write(&mut local, "user.name", None).unwrap();
        write(&mut local, "user.name", None).unwrap();
        assert!(local_config(&repo).unwrap().get_string("user.name").is_err());
        assert_eq!(std::fs::read_to_string(&global_path).unwrap().matches("Global Name").count(), 1, "global untouched");
    }
}
