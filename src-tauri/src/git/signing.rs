//! Commit signing (OpenPGP via gpg, X.509 via gpgsm, SSH via ssh-keygen),
//! following git's `commit.gpgsign` / `gpg.format` / `gpg.program` / `user.signingkey` config.

use git2::{Commit, Oid, Repository, Signature, Tree};
use std::io::Write;
use std::process::{Command, Stdio};

use super::types::{GitError, GitResult};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// External program without a flashing console window on Windows.
fn no_window_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn config_string(repo: &Repository, key: &str) -> Option<String> {
    repo.config()
        .ok()?
        .get_string(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Signing applies when the caller asks for it or when `commit.gpgsign` is true.
pub(crate) fn sign_enabled(repo: &Repository, requested: bool) -> bool {
    requested
        || repo
            .config()
            .and_then(|c| c.get_bool("commit.gpgsign"))
            .unwrap_or(false)
}

fn spawn_error(program: &str, e: std::io::Error) -> GitError {
    if e.kind() == std::io::ErrorKind::NotFound {
        git_err(format!(
            "Cannot sign the commit: signing program '{}' was not found. Install it, set gpg.program \
             (or gpg.ssh.program) in your git config, or disable commit signing.",
            program
        ))
    } else {
        git_err(format!("Cannot sign the commit: failed to run '{}': {}", program, e))
    }
}

fn failure(program: &str, stderr: &[u8]) -> GitError {
    let detail = String::from_utf8_lossy(stderr)
        .lines()
        .filter(|l| !l.starts_with("[GNUPG:]"))
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string();
    git_err(format!(
        "Commit signing with '{}' failed{}",
        program,
        if detail.is_empty() { String::new() } else { format!(": {}", detail) }
    ))
}

/// gpg / gpgsm: payload on stdin, armored detached signature on stdout.
fn sign_with_gpg(program: &str, key: &str, payload: &str) -> GitResult<String> {
    let mut child = no_window_command(program)
        .args(["--status-fd=2", "-bsau", key])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| spawn_error(program, e))?;
    if let Some(mut stdin) = child.stdin.take() {
        // A failed write surfaces through the exit status below.
        let _ = stdin.write_all(payload.as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| spawn_error(program, e))?;
    let signature = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.status.success() || signature.trim().is_empty() {
        return Err(failure(program, &out.stderr));
    }
    Ok(signature)
}

/// ssh-keygen -Y sign: works on files, like git does.
fn sign_with_ssh(program: &str, key: &str, payload: &str) -> GitResult<String> {
    let tmp = std::env::temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    let payload_path = tmp.join(format!("gitsu-sign-{}", id));
    let sig_path = tmp.join(format!("gitsu-sign-{}.sig", id));
    let literal_key_path = tmp.join(format!("gitsu-sign-{}.pub", id));

    let key_path = if let Some(literal) = key.strip_prefix("key::") {
        std::fs::write(&literal_key_path, literal).map_err(GitError::Io)?;
        literal_key_path.clone()
    } else if key.starts_with("ssh-") || key.starts_with("ecdsa-") || key.starts_with("sk-") {
        std::fs::write(&literal_key_path, key).map_err(GitError::Io)?;
        literal_key_path.clone()
    } else if let Some(rest) = key.strip_prefix("~/") {
        dirs::home_dir().map(|h| h.join(rest)).unwrap_or_else(|| key.into())
    } else {
        key.into()
    };

    let result = (|| {
        std::fs::write(&payload_path, payload).map_err(GitError::Io)?;
        let out = no_window_command(program)
            .args(["-Y", "sign", "-n", "git", "-f"])
            .arg(&key_path)
            .arg(&payload_path)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| spawn_error(program, e))?;
        if !out.status.success() {
            return Err(failure(program, &out.stderr));
        }
        std::fs::read_to_string(&sig_path)
            .map_err(|_| failure(program, &out.stderr))
    })();

    for p in [&payload_path, &sig_path, &literal_key_path] {
        let _ = std::fs::remove_file(p);
    }
    result
}

fn sign_payload(repo: &Repository, payload: &str, committer: &Signature<'_>) -> GitResult<String> {
    let format = config_string(repo, "gpg.format").unwrap_or_else(|| "openpgp".to_string());
    let key = config_string(repo, "user.signingkey");
    match format.as_str() {
        "ssh" => {
            let key = key.ok_or_else(|| {
                git_err("SSH commit signing needs a key: set user.signingkey in your git config.")
            })?;
            let program = config_string(repo, "gpg.ssh.program").unwrap_or_else(|| "ssh-keygen".to_string());
            sign_with_ssh(&program, &key, payload)
        }
        "x509" => {
            let program = config_string(repo, "gpg.x509.program").unwrap_or_else(|| "gpgsm".to_string());
            let key = key.unwrap_or_else(|| committer_ident(committer));
            sign_with_gpg(&program, &key, payload)
        }
        _ => {
            let program = config_string(repo, "gpg.openpgp.program")
                .or_else(|| config_string(repo, "gpg.program"))
                .unwrap_or_else(|| "gpg".to_string());
            let key = key.unwrap_or_else(|| committer_ident(committer));
            sign_with_gpg(&program, &key, payload)
        }
    }
}

fn committer_ident(sig: &Signature<'_>) -> String {
    format!("{} <{}>", sig.name().unwrap_or(""), sig.email().unwrap_or(""))
}

/// Creates a signed commit object without updating any reference.
pub(crate) fn create_signed_commit(
    repo: &Repository,
    author: &Signature<'_>,
    committer: &Signature<'_>,
    message: &str,
    tree: &Tree<'_>,
    parents: &[&Commit<'_>],
) -> GitResult<Oid> {
    let buf = repo.commit_create_buffer(author, committer, message, tree, parents)?;
    let content = buf
        .as_str()
        .ok_or_else(|| git_err("Cannot sign a commit whose content is not valid UTF-8"))?;
    let signature = sign_payload(repo, content, committer)?;
    Ok(repo.commit_signed(content, &signature, None)?)
}

/// Points HEAD (its branch, or HEAD itself when detached) at `oid`, recording `reflog`.
pub(crate) fn update_head(repo: &Repository, oid: Oid, reflog: &str) -> GitResult<()> {
    let head = repo.find_reference("HEAD")?;
    match head.symbolic_target() {
        Some(branch) => {
            repo.reference(branch, oid, true, reflog)?;
        }
        None => repo.set_head_detached(oid)?,
    }
    Ok(())
}

/// Commits on HEAD, signing when requested or configured (`commit.gpgsign`).
pub(crate) fn commit_on_head(
    repo: &Repository,
    author: &Signature<'_>,
    committer: &Signature<'_>,
    message: &str,
    tree: &Tree<'_>,
    parents: &[&Commit<'_>],
    sign: bool,
) -> GitResult<Oid> {
    if !sign_enabled(repo, sign) {
        return Ok(repo.commit(Some("HEAD"), author, committer, message, tree, parents)?);
    }
    let oid = create_signed_commit(repo, author, committer, message, tree, parents)?;
    let kind = match parents.len() {
        0 => " (initial)",
        1 => "",
        _ => " (merge)",
    };
    let summary = message.lines().next().unwrap_or("");
    update_head(repo, oid, &format!("commit{}: {}", kind, summary))?;
    Ok(oid)
}
