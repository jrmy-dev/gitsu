//! OpenSSH `known_hosts` lookup and update for SSH host key verification.
//!
//! libgit2 (libssh2) checks `~/.ssh/known_hosts` itself, but git2's `certificate_check`
//! callback does not receive its verdict, so the file is checked here: plain and hashed
//! (`|1|salt|hash`) host names, `[host]:port` for non-default ports, wildcard and negated
//! patterns, several key types per host, `@revoked` lines (`@cert-authority` lines are ignored).
//!
//! This check is the only authority: libgit2's own lookup may read another file (it resolves
//! the home directory differently on Windows) or fail to parse one, and any disagreement must
//! never turn a changed key into an "unknown host" prompt.

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq)]
pub enum HostKeyStatus {
    Known,
    /// The host has a key of this type with a different value: possible man-in-the-middle.
    Changed { known_fingerprint: String },
    Revoked,
    /// No key of this type; `other_types` lists the types known for the host.
    Unknown { other_types: Vec<String> },
}

/// Home directories in libgit2's order (Windows: `HOME`, `HOMEDRIVE`+`HOMEPATH`,
/// `USERPROFILE`; elsewhere `HOME`), then the OS profile folder, without duplicates.
pub fn home_candidates(env: &dyn Fn(&str) -> Option<String>, profile: Option<PathBuf>, windows: bool) -> Vec<PathBuf> {
    let var = |name: &str| env(name).filter(|v| !v.trim().is_empty());
    let mut out: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if !out.contains(&p) {
            out.push(p);
        }
    };
    if let Some(home) = var("HOME") {
        push(PathBuf::from(home));
    }
    if windows {
        if let (Some(drive), Some(path)) = (var("HOMEDRIVE"), var("HOMEPATH")) {
            push(PathBuf::from(format!("{}{}", drive, path)));
        }
        if let Some(profile) = var("USERPROFILE") {
            push(PathBuf::from(profile));
        }
    }
    if let Some(p) = profile {
        push(p);
    }
    out
}

/// Every `known_hosts` file Gitsu or libgit2 may read; the first is libgit2's, where trusted
/// keys are added.
pub fn default_paths() -> Vec<PathBuf> {
    home_candidates(&|name| std::env::var(name).ok(), dirs::home_dir(), cfg!(windows))
        .into_iter()
        .map(|home| home.join(".ssh").join("known_hosts"))
        .collect()
}

/// Each existing file with its content (missing ones skipped). Any other read error is
/// returned: a file that cannot be read could hold the entry that would reveal a changed key.
pub fn read_each(paths: &[PathBuf]) -> Result<Vec<(PathBuf, String)>, String> {
    let mut files = Vec::new();
    for path in paths {
        match std::fs::read(path) {
            Ok(bytes) => files.push((path.clone(), String::from_utf8_lossy(&bytes).into_owned())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("cannot read {}: {}", path.display(), e)),
        }
    }
    Ok(files)
}

/// The content of every file, as one text.
pub fn join(files: &[(PathBuf, String)]) -> String {
    files.iter().map(|(_, c)| format!("{}\n", c)).collect()
}

/// The file holding the entry that makes the key look changed (the first one, when several do).
pub fn changed_entry_file(files: &[(PathBuf, String)], host: &str, port: u16, key_type: &str, key: &[u8]) -> Option<PathBuf> {
    files
        .iter()
        .find(|(_, content)| matches!(check(content, host, port, key_type, key), HostKeyStatus::Changed { .. }))
        .map(|(path, _)| path.clone())
}

/// A host name or address that can be written to known_hosts as is. libgit2 percent-decodes
/// URL hosts and scp-like URLs accept anything, so `x,github.com` or a newline would otherwise
/// add (or match) an entry for another host.
pub fn valid_host(host: &str) -> bool {
    let h = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
    if h.is_empty() || h.len() > 253 {
        return false;
    }
    if h.contains(':') {
        let (addr, zone) = match h.split_once('%') {
            Some((a, z)) => (a, Some(z)),
            None => (h, None),
        };
        return addr.parse::<std::net::Ipv6Addr>().is_ok()
            && zone.map_or(true, |z| !z.is_empty() && z.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)));
    }
    !h.starts_with(['-', '.']) && h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

/// Name looked up in known_hosts: `host`, or `[host]:port` for a non-default port.
pub fn host_name(host: &str, port: u16) -> String {
    let host = host.to_ascii_lowercase();
    if port == 22 {
        host
    } else {
        format!("[{}]:{}", host, port)
    }
}

/// OpenSSH-style fingerprint of a raw public key blob: `SHA256:<base64 without padding>`.
pub fn fingerprint(key: &[u8]) -> String {
    format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(key)))
}

pub fn format_line(host: &str, port: u16, key_type: &str, key: &[u8]) -> String {
    format!("{} {} {}", host_name(host, port), key_type, STANDARD.encode(key))
}

/// Checks the server key (`key_type` as written in known_hosts, raw `key` blob) against `content`.
pub fn check(content: &str, host: &str, port: u16, key_type: &str, key: &[u8]) -> HostKeyStatus {
    let name = host_name(host, port);
    let mut known = false;
    let mut changed: Option<String> = None;
    let mut other_types: Vec<String> = Vec::new();
    for line in content.lines() {
        let mut fields = line.split_whitespace();
        let Some(mut first) = fields.next() else { continue };
        if first.starts_with('#') {
            continue;
        }
        let mut revoked = false;
        if first.starts_with('@') {
            match first {
                "@revoked" => revoked = true,
                _ => continue,
            }
            let Some(next) = fields.next() else { continue };
            first = next;
        }
        let (Some(line_type), Some(line_key)) = (fields.next(), fields.next()) else { continue };
        if !hosts_match(first, &name) {
            continue;
        }
        let Ok(line_blob) = STANDARD.decode(line_key) else { continue };
        if revoked {
            if line_blob == key {
                return HostKeyStatus::Revoked;
            }
            continue;
        }
        if line_type != key_type {
            if !other_types.iter().any(|t| t == line_type) {
                other_types.push(line_type.to_string());
            }
        } else if line_blob == key {
            known = true;
        } else if changed.is_none() {
            changed = Some(fingerprint(&line_blob));
        }
    }
    // Like OpenSSH, one matching entry is enough: hosts list several keys of a type while they
    // rotate them, and a wildcard entry may sit next to a host's own.
    match (known, changed) {
        (true, _) => HostKeyStatus::Known,
        (false, Some(known_fingerprint)) => HostKeyStatus::Changed { known_fingerprint },
        (false, None) => HostKeyStatus::Unknown { other_types },
    }
}

/// `patterns` is the host field of a line: a hashed name or a comma-separated pattern list.
fn hosts_match(patterns: &str, name: &str) -> bool {
    if let Some(hashed) = patterns.strip_prefix("|1|") {
        return hashed_match(hashed, name);
    }
    let mut matched = false;
    for pattern in patterns.split(',') {
        let (negated, pattern) = match pattern.strip_prefix('!') {
            Some(p) => (true, p),
            None => (false, pattern),
        };
        if glob(&pattern.to_ascii_lowercase(), name) {
            if negated {
                return false;
            }
            matched = true;
        }
    }
    matched
}

fn hashed_match(hashed: &str, name: &str) -> bool {
    let Some((salt, hash)) = hashed.split_once('|') else { return false };
    let (Ok(salt), Ok(hash)) = (STANDARD.decode(salt), STANDARD.decode(hash)) else { return false };
    let Ok(mut mac) = Hmac::<sha1::Sha1>::new_from_slice(&salt) else { return false };
    mac.update(name.as_bytes());
    mac.verify_slice(&hash).is_ok()
}

/// `*` and `?` wildcards, as in OpenSSH host patterns.
fn glob(pattern: &str, text: &str) -> bool {
    fn go(p: &[u8], t: &[u8]) -> bool {
        match p.split_first() {
            None => t.is_empty(),
            Some((b'*', rest)) => (0..=t.len()).any(|i| go(rest, &t[i..])),
            Some((b'?', rest)) => !t.is_empty() && go(rest, &t[1..]),
            Some((c, rest)) => t.first() == Some(c) && go(rest, &t[1..]),
        }
    }
    go(pattern.as_bytes(), text.as_bytes())
}

/// Appends `line`, creating `~/.ssh` (private) and the file as needed.
pub fn append(path: &Path, line: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        if !dir.exists() {
            std::fs::create_dir_all(dir)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
            }
        }
    }
    let needs_newline = std::fs::read(path).map(|c| !c.is_empty() && !c.ends_with(b"\n")).unwrap_or(false);
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    let prefix = if needs_newline { "\n" } else { "" };
    file.write_all(format!("{}{}\n", prefix, line).as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ED: &[u8] = b"\0\0\0\x0bssh-ed25519\0\0\0\x20AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const ED2: &[u8] = b"\0\0\0\x0bssh-ed25519\0\0\0\x20BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    const RSA: &[u8] = b"\0\0\0\x07ssh-rsa\0\0\0\x03\x01\0\x01";
    const ED3: &[u8] = b"\0\0\0\x0bssh-ed25519\0\0\0\x20CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

    fn read_all(paths: &[PathBuf]) -> Result<String, String> {
        Ok(join(&read_each(paths)?))
    }

    fn line(hosts: &str, ty: &str, key: &[u8]) -> String {
        format!("{} {} {} comment", hosts, ty, STANDARD.encode(key))
    }

    fn hashed(name: &str, salt: &[u8]) -> String {
        let mut mac = Hmac::<sha1::Sha1>::new_from_slice(salt).unwrap();
        mac.update(name.as_bytes());
        format!("|1|{}|{}", STANDARD.encode(salt), STANDARD.encode(mac.finalize().into_bytes()))
    }

    #[test]
    fn plain_entries_and_patterns() {
        let content = format!("# comment\n\n{}\n", line("github.com,140.82.1.1", "ssh-ed25519", ED));
        assert_eq!(check(&content, "github.com", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert_eq!(check(&content, "GitHub.com", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert_eq!(check(&content, "gitlab.com", 22, "ssh-ed25519", ED), HostKeyStatus::Unknown { other_types: vec![] });
        // Same host on another port is a different entry.
        assert!(matches!(check(&content, "github.com", 2222, "ssh-ed25519", ED), HostKeyStatus::Unknown { .. }));

        let wild = line("*.corp.example,!evil.corp.example", "ssh-ed25519", ED);
        assert_eq!(check(&wild, "git.corp.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert!(matches!(check(&wild, "evil.corp.example", 22, "ssh-ed25519", ED), HostKeyStatus::Unknown { .. }));
        assert_eq!(check(&line("git?.example", "ssh-ed25519", ED), "git1.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
    }

    #[test]
    fn bracketed_port_and_hashed_entries() {
        let content = line("[git.example]:2222", "ssh-ed25519", ED);
        assert_eq!(check(&content, "git.example", 2222, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert!(matches!(check(&content, "git.example", 22, "ssh-ed25519", ED), HostKeyStatus::Unknown { .. }));

        let content = format!("{}\n{}", line(&hashed("git.example", b"0123456789abcdef0123"), "ssh-ed25519", ED), line(&hashed("[git.example]:2200", b"salt-two-salt-two-xx"), "ssh-rsa", RSA));
        assert_eq!(check(&content, "git.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert_eq!(check(&content, "git.example", 2200, "ssh-rsa", RSA), HostKeyStatus::Known);
        assert!(matches!(check(&content, "other.example", 22, "ssh-ed25519", ED), HostKeyStatus::Unknown { .. }));
    }

    #[test]
    fn multiple_key_types_changed_and_revoked() {
        let content = format!("{}\n{}", line("h.example", "ssh-rsa", RSA), line("h.example", "ssh-ed25519", ED));
        assert_eq!(check(&content, "h.example", 22, "ssh-rsa", RSA), HostKeyStatus::Known);
        assert_eq!(check(&content, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert_eq!(
            check(&content, "h.example", 22, "ssh-ed25519", ED2),
            HostKeyStatus::Changed { known_fingerprint: fingerprint(ED) }
        );
        // Only other types known: unknown for this type, not a change.
        let rsa_only = line("h.example", "ssh-rsa", RSA);
        assert_eq!(check(&rsa_only, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Unknown { other_types: vec!["ssh-rsa".into()] });
        // One matching entry is enough, like OpenSSH: key rotation lists old and new keys.
        let both = format!("{}\n{}", line("h.example", "ssh-ed25519", ED2), line("h.example", "ssh-ed25519", ED));
        assert_eq!(check(&both, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert_eq!(check(&both, "h.example", 22, "ssh-ed25519", ED3), HostKeyStatus::Changed { known_fingerprint: fingerprint(ED2) });
        let wildcard = format!("{}\n{}", line("h.example", "ssh-ed25519", ED), line("*.example", "ssh-ed25519", ED2));
        assert_eq!(check(&wildcard, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        assert!(matches!(check(&wildcard, "other.example", 22, "ssh-ed25519", ED), HostKeyStatus::Changed { .. }));
        let revoked = format!("@revoked {}\n{}", line("*", "ssh-ed25519", ED), line("h.example", "ssh-ed25519", ED));
        assert_eq!(check(&revoked, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Revoked);
        let ca = format!("@cert-authority {}", line("h.example", "ssh-ed25519", ED2));
        assert!(matches!(check(&ca, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Unknown { .. }));
    }

    #[test]
    fn line_formatting_round_trips() {
        let l = format_line("Git.Example", 22, "ssh-ed25519", ED);
        assert!(l.starts_with("git.example ssh-ed25519 "), "{l}");
        assert_eq!(check(&l, "git.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        let l = format_line("git.example", 2222, "ssh-rsa", RSA);
        assert!(l.starts_with("[git.example]:2222 ssh-rsa "), "{l}");
        assert_eq!(check(&l, "git.example", 2222, "ssh-rsa", RSA), HostKeyStatus::Known);
        assert!(fingerprint(ED).starts_with("SHA256:") && !fingerprint(ED).ends_with('='));
    }

    #[test]
    fn home_resolution_follows_libgit2() {
        let env = |vars: &'static [(&'static str, &'static str)]| move |name: &str| vars.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string());
        let vars: &[(&str, &str)] = &[("HOME", "H:\\home"), ("HOMEDRIVE", "C:"), ("HOMEPATH", "\\Users\\me"), ("USERPROFILE", "C:\\Users\\me")];
        assert_eq!(
            home_candidates(&env(vars), Some(PathBuf::from("C:\\Users\\me")), true),
            vec![PathBuf::from("H:\\home"), PathBuf::from("C:\\Users\\me")]
        );
        let vars: &[(&str, &str)] = &[("HOME", ""), ("USERPROFILE", "C:\\Users\\me")];
        assert_eq!(home_candidates(&env(vars), None, true), vec![PathBuf::from("C:\\Users\\me")]);
        let vars: &[(&str, &str)] = &[("HOME", "/home/me"), ("USERPROFILE", "/ignored")];
        assert_eq!(home_candidates(&env(vars), Some(PathBuf::from("/home/me")), false), vec![PathBuf::from("/home/me")]);
    }

    #[test]
    fn every_file_is_read_and_unreadable_files_refuse() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        // Not UTF-8: decoded lossily, the valid lines still count.
        std::fs::write(&a, [b"\xff\xfe garbage\n".to_vec(), line("h.example", "ssh-ed25519", ED).into_bytes()].concat()).unwrap();
        std::fs::write(&b, line("h.example", "ssh-ed25519", ED2)).unwrap();
        let content = read_all(&[a.clone(), dir.path().join("missing"), b.clone()]).unwrap();
        assert_eq!(check(&content, "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known, "a matching entry in any file");
        assert_eq!(check(&read_all(std::slice::from_ref(&a)).unwrap(), "h.example", 22, "ssh-ed25519", ED), HostKeyStatus::Known);
        // Another key: changed, and the stale entry is reported in its own file.
        let files = read_each(&[dir.path().join("missing"), b.clone(), a.clone()]).unwrap();
        assert_eq!(files.len(), 2);
        assert!(matches!(check(&join(&files), "h.example", 22, "ssh-ed25519", ED3), HostKeyStatus::Changed { .. }));
        assert_eq!(changed_entry_file(&files, "h.example", 22, "ssh-ed25519", ED3), Some(b));
        assert_eq!(changed_entry_file(&files[1..], "h.example", 22, "ssh-ed25519", ED3), Some(a));
        // A directory where the file should be: a read error, not "no entries".
        assert!(read_all(&[dir.path().to_path_buf()]).is_err());
    }

    #[test]
    fn host_names_that_could_inject_entries_are_refused() {
        for ok in ["github.com", "git-1.corp.example", "10.0.0.1", "::1", "[fe80::1%eth0]", "localhost"] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in ["x,github.com", "x\ngithub.com ssh-ed25519 AAAA", "x github.com", "*.example", "!evil", "-oProxyCommand=x", "h|1|", "[x]:22", "", "fe80::1%", "under_score.example"] {
            assert!(!valid_host(bad), "{bad}");
        }
    }

    #[test]
    fn append_creates_and_terminates_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".ssh").join("known_hosts");
        append(&path, "a ssh-ed25519 AAAA").unwrap();
        std::fs::write(&path, "a ssh-ed25519 AAAA").unwrap();
        append(&path, "b ssh-ed25519 BBBB").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "a ssh-ed25519 AAAA\nb ssh-ed25519 BBBB\n");
    }
}
