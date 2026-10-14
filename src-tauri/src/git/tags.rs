//! Tag actions beyond create / delete / push one: several remotes at once, and the message of
//! an annotated tag (view, edit by re-creating the tag on the same target).

use git2::Repository;
use serde::Serialize;

use super::engine::GitEngine;
use super::network;
use super::remotes::RemoteOutcome;
use super::types::{GitError, GitResult};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// Runs `action` for each remote (all of them when `remotes` is None), going on after a
/// failure and stopping when the user cancels.
fn for_remotes(repo_path: &str, remotes: Option<Vec<String>>, action: impl Fn(&str) -> GitResult<()>) -> GitResult<Vec<RemoteOutcome>> {
    let repo = Repository::open(repo_path)?;
    let names = match remotes {
        Some(r) => r,
        None => repo.remotes()?.iter().flatten().map(str::to_string).collect(),
    };
    if names.is_empty() {
        return Err(git_err("This repository has no remotes"));
    }
    let key = network::cancel_key(&repo);
    let mut out = Vec::new();
    network::as_one_operation(&repo, || {
        for name in names {
            if network::is_cancelled(&key) {
                out.push(RemoteOutcome { error: Some(format!("'{}' was cancelled", name)), remote: name });
                break;
            }
            let result = action(&name);
            let stop = result.is_err() && network::is_cancelled(&key);
            out.push(RemoteOutcome { remote: name, error: result.err().map(|e| e.to_string()) });
            if stop {
                break;
            }
        }
    });
    Ok(out)
}

pub fn push_tag_to_remotes(repo_path: &str, tag: &str, remotes: Option<Vec<String>>) -> GitResult<Vec<RemoteOutcome>> {
    for_remotes(repo_path, remotes, |r| GitEngine::push_tag(repo_path, r, tag))
}

pub fn delete_tag_on_remotes(repo_path: &str, tag: &str, remotes: Option<Vec<String>>) -> GitResult<Vec<RemoteOutcome>> {
    for_remotes(repo_path, remotes, |r| GitEngine::delete_remote_tag(repo_path, r, tag))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TagDetails {
    pub name: String,
    /// The commit the tag points to.
    pub target_sha: String,
    pub annotated: bool,
    pub message: Option<String>,
    pub tagger: Option<String>,
    pub date: Option<i64>,
    /// The message carries a signature block (OpenPGP, X.509 or SSH).
    pub signed: bool,
}

pub fn tag_details(repo_path: &str, name: &str) -> GitResult<TagDetails> {
    let repo = Repository::open(repo_path)?;
    let reference = repo
        .find_reference(&format!("refs/tags/{}", name))
        .map_err(|_| git_err(format!("Tag '{}' not found", name)))?;
    let commit = reference.peel_to_commit()?;
    let tag = reference.target().and_then(|oid| repo.find_tag(oid).ok());
    Ok(match tag {
        Some(t) => {
            let raw = t.message().unwrap_or("").to_string();
            let (message, signed) = split_signature(&raw);
            TagDetails {
                name: name.to_string(),
                target_sha: commit.id().to_string(),
                annotated: true,
                message: Some(message),
                tagger: t.tagger().map(|s| format!("{} <{}>", s.name().unwrap_or(""), s.email().unwrap_or(""))),
                date: t.tagger().map(|s| s.when().seconds()),
                signed,
            }
        }
        None => TagDetails { name: name.to_string(), target_sha: commit.id().to_string(), annotated: false, message: None, tagger: None, date: None, signed: false },
    })
}

/// A tag message without the signature block Git appends to signed tags. Like Git's
/// `parse_signed_buffer`, the block starts at the last line beginning with a signature
/// header: a message quoting one (an armored key, a pasted signature) keeps its text.
fn split_signature(raw: &str) -> (String, bool) {
    const MARKERS: [&str; 4] = [
        "-----BEGIN PGP SIGNATURE-----",
        "-----BEGIN PGP MESSAGE-----",
        "-----BEGIN SIGNED MESSAGE-----",
        "-----BEGIN SSH SIGNATURE-----",
    ];
    let mut start = None;
    let mut offset = 0;
    for line in raw.split_inclusive('\n') {
        if MARKERS.iter().any(|m| line.starts_with(m)) {
            start = Some(offset);
        }
        offset += line.len();
    }
    match start {
        Some(i) => (raw[..i].trim_end().to_string(), true),
        None => (raw.trim_end().to_string(), false),
    }
}

/// Re-creates annotated tag `name` on the same target with `message` (tagger: the current
/// identity; signed per `sign`, `None` following `tag.gpgSign`). The old tag object stays
/// reachable from `refs/gitsu-backup/tags/<name>/<timestamp>` (its signature, its tagger);
/// on failure the tag is left as it was.
pub fn edit_tag_message(repo_path: &str, name: &str, message: &str, sign: Option<bool>) -> GitResult<()> {
    if message.trim().is_empty() {
        return Err(git_err("An annotated tag needs a message"));
    }
    let repo = Repository::open(repo_path)?;
    let refname = format!("refs/tags/{}", name);
    let reference = repo.find_reference(&refname).map_err(|_| git_err(format!("Tag '{}' not found", name)))?;
    let old = reference.target().ok_or_else(|| git_err("Invalid tag"))?;
    let tag = repo
        .find_tag(old)
        .map_err(|_| git_err(format!("'{}' is a lightweight tag: it has no message to edit", name)))?;
    let target = tag.target()?;
    let target_sha = target.id().to_string();
    drop(tag);
    drop(target);
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let mut backup = format!("refs/gitsu-backup/tags/{}/{}", name, stamp);
    let mut n = 2;
    while repo.find_reference(&backup).is_ok() {
        backup = format!("refs/gitsu-backup/tags/{}/{}-{}", name, stamp, n);
        n += 1;
    }
    repo.reference(&backup, old, false, &format!("backup of tag {} before editing its message", name))?;
    repo.find_reference(&refname)?.delete()?;
    match GitEngine::create_tag(repo_path, name, &target_sha, Some(message), sign) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = repo.reference(&refname, old, true, "restore tag after a failed edit");
            if let Ok(mut b) = repo.find_reference(&backup) {
                let _ = b.delete();
            }
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::branches::tests::{commit_file, git, remote_setup};

    #[test]
    fn push_and_delete_a_tag_on_every_remote() {
        let (root, remote, a, _b) = remote_setup();
        let r = root.path().to_string_lossy().to_string();
        let second = format!("{}/second.git", r);
        git(&r, &["clone", "-q", "--bare", &remote, &second]);
        crate::git::remotes::add_remote(&a, "second", &second, None).unwrap();
        crate::git::remotes::add_remote(&a, "broken", &format!("{}/missing.git", r), None).unwrap();
        git(&a, &["tag", "v1"]);

        let out = push_tag_to_remotes(&a, "v1", None).unwrap();
        assert_eq!(out.len(), 3);
        assert!(out.iter().filter(|o| o.remote != "broken").all(|o| o.error.is_none()), "{out:?}");
        assert!(out.iter().find(|o| o.remote == "broken").unwrap().error.is_some());
        for bare in [&remote, &second] {
            assert_eq!(git(bare, &["tag", "--list", "v1"]), "v1");
        }
        let out = push_tag_to_remotes(&a, "v1", Some(vec!["second".into()])).unwrap();
        assert_eq!(out.len(), 1);

        let out = delete_tag_on_remotes(&a, "v1", Some(vec!["origin".into(), "second".into()])).unwrap();
        assert!(out.iter().all(|o| o.error.is_none()), "{out:?}");
        for bare in [&remote, &second] {
            assert_eq!(git(bare, &["tag", "--list", "v1"]), "");
        }
        assert_eq!(git(&a, &["tag", "--list", "v1"]), "v1", "the local tag is kept");
    }

    #[test]
    fn annotated_tag_message_view_and_edit_keep_the_target() {
        let (_root, _remote, a, _b) = remote_setup();
        git(&a, &["tag", "-a", "v2", "-m", "First text"]);
        git(&a, &["tag", "light"]);
        commit_file(&a, "later.txt", "x\n");
        let target = git(&a, &["rev-parse", "v2^{commit}"]);

        let d = tag_details(&a, "v2").unwrap();
        assert!(d.annotated && !d.signed);
        assert_eq!(d.message.as_deref(), Some("First text"));
        assert_eq!(d.target_sha, target);
        assert!(d.tagger.unwrap().contains("Cloner"));
        let light = tag_details(&a, "light").unwrap();
        assert!(!light.annotated && light.message.is_none());

        let first = git(&a, &["rev-parse", "v2"]);
        edit_tag_message(&a, "v2", "Second text\n\nWith a body", Some(false)).unwrap();
        let backups = git(&a, &["for-each-ref", "--format=%(objectname)", "refs/gitsu-backup/tags/v2/"]);
        assert_eq!(backups, first, "the old tag object is kept");
        let d = tag_details(&a, "v2").unwrap();
        assert_eq!(d.message.as_deref(), Some("Second text\n\nWith a body"));
        assert_eq!(git(&a, &["rev-parse", "v2^{commit}"]), target, "same target, not HEAD");
        assert!(edit_tag_message(&a, "light", "x", None).unwrap_err().to_string().contains("lightweight"));
        assert!(edit_tag_message(&a, "v2", "  ", None).is_err());
        assert!(edit_tag_message(&a, "missing", "x", None).is_err());
        assert_eq!(split_signature("msg\n-----BEGIN SSH SIGNATURE-----\nabc"), ("msg".to_string(), true));
    }

    #[test]
    fn signature_block_is_the_last_one_at_a_line_start() {
        let quoted = "Release\n\nKey:\n-----BEGIN PGP SIGNATURE-----\nquoted\n-----END PGP SIGNATURE-----\n";
        let signed = format!("{}-----BEGIN PGP SIGNATURE-----\nreal\n-----END PGP SIGNATURE-----\n", quoted);
        assert_eq!(split_signature(&signed), (quoted.trim_end().to_string(), true));
        // Mid-line text is not a header.
        let inline = "See -----BEGIN SSH SIGNATURE----- in the docs";
        assert_eq!(split_signature(inline), (inline.to_string(), false));
        assert_eq!(split_signature("-----BEGIN SSH SIGNATURE-----\nx"), (String::new(), true));
        assert_eq!(split_signature("plain\n"), ("plain".to_string(), false));
    }
}
