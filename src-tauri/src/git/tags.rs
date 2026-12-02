//! Tag actions beyond create / delete / push one: several remotes at once, the message of an
//! annotated tag (view, edit by re-creating the tag on the same target, annotate a lightweight
//! tag) and moving a tag to another commit.

use git2::{Oid, Repository};
use serde::Serialize;

use super::engine::{resolve_commit, GitEngine};
use super::network::{self, ResolvedRemote};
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

/// Replaces tag `name` by a new one on `target_sha` (`message`: annotated, `None`: lightweight).
/// The old tag object, or the commit a lightweight tag pointed at, stays reachable from
/// `refs/gitsu-backup/tags/<name>/<timestamp>`; on failure the tag is left as it was.
fn recreate_tag(repo_path: &str, name: &str, target_sha: &str, message: Option<&str>, sign: Option<bool>, why: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let refname = format!("refs/tags/{}", name);
    let old = repo
        .find_reference(&refname)
        .map_err(|_| git_err(format!("Tag '{}' not found", name)))?
        .target()
        .ok_or_else(|| git_err("Invalid tag"))?;
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let mut backup = format!("refs/gitsu-backup/tags/{}/{}", name, stamp);
    let mut n = 2;
    while repo.find_reference(&backup).is_ok() {
        backup = format!("refs/gitsu-backup/tags/{}/{}-{}", name, stamp, n);
        n += 1;
    }
    repo.reference(&backup, old, false, &format!("backup of tag {} {}", name, why))?;
    super::undo_ops::prune_ref_backups(&repo);
    repo.find_reference(&refname)?.delete()?;
    match GitEngine::create_tag(repo_path, name, target_sha, message, sign) {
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

/// Sets the message of tag `name`: an annotated tag is re-created on the same target, a
/// lightweight tag becomes an annotated one on the commit it named. Tagger: the current
/// identity; signed per `sign`, `None` following `tag.gpgSign`.
pub fn edit_tag_message(repo_path: &str, name: &str, message: &str, sign: Option<bool>) -> GitResult<()> {
    if message.trim().is_empty() {
        return Err(git_err("An annotated tag needs a message"));
    }
    let repo = Repository::open(repo_path)?;
    let reference = repo.find_reference(&format!("refs/tags/{}", name)).map_err(|_| git_err(format!("Tag '{}' not found", name)))?;
    let old = reference.target().ok_or_else(|| git_err("Invalid tag"))?;
    let (target_sha, why) = match repo.find_tag(old) {
        Ok(tag) => (tag.target()?.id().to_string(), "before editing its message"),
        Err(_) => (old.to_string(), "before turning it into an annotated tag"),
    };
    drop(reference);
    recreate_tag(repo_path, name, &target_sha, Some(message), sign, why)
}

/// Points tag `name` at `target` (any revision), keeping its kind: an annotated tag keeps its
/// message (new tagger and date, signed again when it was signed), a lightweight tag stays one.
/// Returns the commit the tag pointed at before.
pub fn move_tag(repo_path: &str, name: &str, target: &str) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let reference = repo.find_reference(&format!("refs/tags/{}", name)).map_err(|_| git_err(format!("Tag '{}' not found", name)))?;
    let previous = reference.peel_to_commit()?.id();
    let destination = resolve_commit(&repo, target)?;
    if destination.id() == previous {
        return Err(git_err(format!("Tag '{}' already points to {}", name, &previous.to_string()[..7])));
    }
    let old = reference.target().ok_or_else(|| git_err("Invalid tag"))?;
    let (message, signed) = match repo.find_tag(old) {
        Ok(tag) => {
            let (text, signed) = split_signature(tag.message().unwrap_or(""));
            (Some(text).filter(|t| !t.trim().is_empty()), signed)
        }
        Err(_) => (None, false),
    };
    let sign = if message.is_some() { Some(signed) } else { Some(false) };
    let destination_sha = destination.id().to_string();
    drop(destination);
    drop(reference);
    recreate_tag(repo_path, name, &destination_sha, message.as_deref(), sign, "before moving it")?;
    Ok(previous.to_string())
}

/// Where a remote has a tag, as `probe_remote_tags` found it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RemoteTagState {
    pub remote: String,
    /// What the remote's tag points at (the tag object for an annotated tag); `None` when the
    /// remote does not have the tag.
    pub remote_sha: Option<String>,
    /// The commit that tag resolves to (differs from `remote_sha` for an annotated tag).
    pub remote_commit: Option<String>,
    pub error: Option<String>,
}

fn probe_remote_tag(repo_path: &str, remote: &str, tag: &str) -> GitResult<Option<Oid>> {
    let repo = Repository::open(repo_path)?;
    network::begin_operation(&repo);
    let mut resolved = ResolvedRemote::open(&repo, remote, false)?;
    let url = resolved.remote.url().unwrap_or("").to_string();
    let session = network::session(&repo, &url);
    let probe = format!("refs/gitsu-probe/{}/{}", remote, tag);
    let spec = format!("+refs/tags/{}:{}", tag, probe);
    let fetched = session.run(|| {
        let mut opts = git2::FetchOptions::new();
        opts.remote_callbacks(network::callbacks(&session, &repo));
        opts.download_tags(git2::AutotagOption::None);
        resolved.remote.fetch(&[spec.as_str()], Some(&mut opts), None)
    });
    match fetched {
        Ok(()) => {}
        Err(e) if e.code() == git2::ErrorCode::NotFound => return Ok(None),
        Err(e) => return Err(git_err(format!("Could not ask '{}' for tag {}: {}", remote, tag, crate::util::redact_url_credentials(e.message())))),
    }
    let oid = repo.refname_to_id(&probe).ok();
    if let Ok(mut r) = repo.find_reference(&probe) {
        let _ = r.delete();
    }
    Ok(oid)
}

/// The commit an object (a tag object or a commit) resolves to.
fn peeled_commit(repo: &Repository, oid: Oid) -> Option<String> {
    repo.find_object(oid, None).ok()?.peel_to_commit().ok().map(|c| c.id().to_string())
}

/// Overwrites `tag` on `remote` with the local one, but only while the remote still has it at
/// `expected` (what the confirmation showed): a force push with a lease. Otherwise nothing is pushed.
pub fn force_push_tag_with_lease(repo_path: &str, remote: &str, tag: &str, expected: &str) -> GitResult<()> {
    let now = probe_remote_tag(repo_path, remote, tag)?;
    if now.map(|o| o.to_string()).as_deref() != Some(expected) {
        return Err(git_err(match now {
            Some(o) => format!("Tag {} changed on '{}' since you looked at it (it now points at {}). Nothing was pushed: check it and try again.", tag, remote, &o.to_string()[..7]),
            None => format!("Tag {} is no longer on '{}'. Nothing was pushed: push it normally instead.", tag, remote),
        }));
    }
    GitEngine::push_tag_force(repo_path, remote, tag)
}

/// Asks each remote (all of them when `remotes` is None) whether it has tag `tag`, and where.
/// A remote that cannot be reached is reported in its entry, not as a failure of the call.
pub fn probe_remote_tags(repo_path: &str, tag: &str, remotes: Option<Vec<String>>) -> GitResult<Vec<RemoteTagState>> {
    let repo = Repository::open(repo_path)?;
    let names: Vec<String> = match remotes {
        Some(r) => r,
        None => repo.remotes()?.iter().flatten().map(str::to_string).collect(),
    };
    let key = network::cancel_key(&repo);
    let mut out = Vec::new();
    network::as_one_operation(&repo, || {
        for name in names {
            if network::is_cancelled(&key) {
                break;
            }
            let state = match probe_remote_tag(repo_path, &name, tag) {
                Ok(oid) => RemoteTagState {
                    remote: name,
                    remote_sha: oid.map(|o| o.to_string()),
                    remote_commit: oid.and_then(|o| peeled_commit(&repo, o)),
                    error: None,
                },
                Err(e) => RemoteTagState { remote: name, remote_sha: None, remote_commit: None, error: Some(e.to_string()) },
            };
            out.push(state);
        }
    });
    Ok(out)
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
        assert!(edit_tag_message(&a, "v2", "  ", None).is_err());
        assert!(edit_tag_message(&a, "missing", "x", None).is_err());
        assert_eq!(split_signature("msg\n-----BEGIN SSH SIGNATURE-----\nabc"), ("msg".to_string(), true));
    }

    #[test]
    fn a_lightweight_tag_becomes_annotated_on_the_same_commit() {
        let (_root, _remote, a, _b) = remote_setup();
        git(&a, &["tag", "light"]);
        commit_file(&a, "later.txt", "x\n");
        let target = git(&a, &["rev-parse", "light"]);

        edit_tag_message(&a, "light", "Now annotated", Some(false)).unwrap();
        let d = tag_details(&a, "light").unwrap();
        assert!(d.annotated);
        assert_eq!(d.message.as_deref(), Some("Now annotated"));
        assert_eq!(d.target_sha, target, "the commit it named, not HEAD");
        let backups = git(&a, &["for-each-ref", "--format=%(objectname)", "refs/gitsu-backup/tags/light/"]);
        assert_eq!(backups, target, "the old target stays referenced");
        assert!(edit_tag_message(&a, "light", " ", None).is_err());
    }

    #[test]
    fn moving_a_tag_keeps_its_kind_and_message() {
        let (_root, _remote, a, _b) = remote_setup();
        git(&a, &["tag", "-a", "v1", "-m", "Release one"]);
        git(&a, &["tag", "light"]);
        let first = git(&a, &["rev-parse", "HEAD"]);
        commit_file(&a, "next.txt", "x\n");
        let second = git(&a, &["rev-parse", "HEAD"]);

        assert_eq!(move_tag(&a, "v1", &second).unwrap(), first);
        let d = tag_details(&a, "v1").unwrap();
        assert!(d.annotated);
        assert_eq!(d.message.as_deref(), Some("Release one"));
        assert_eq!(d.target_sha, second);

        assert_eq!(move_tag(&a, "light", "HEAD").unwrap(), first);
        assert!(!tag_details(&a, "light").unwrap().annotated);
        assert_eq!(git(&a, &["rev-parse", "light"]), second);

        assert!(move_tag(&a, "light", &second).unwrap_err().to_string().contains("already points"));
        assert!(move_tag(&a, "light", "no-such-rev").is_err());
        assert!(move_tag(&a, "missing", "HEAD").is_err());
        assert_eq!(git(&a, &["rev-parse", "light"]), second, "refused moves change nothing");
        assert_eq!(git(&a, &["for-each-ref", "refs/gitsu-backup/tags/light/"]).lines().count(), 1);
    }

    #[test]
    fn a_moved_tag_is_detected_on_the_remote_and_force_pushed() {
        let (_root, remote, a, _b) = remote_setup();
        git(&a, &["tag", "v1"]);
        git(&a, &["tag", "local-only"]);
        git(&a, &["push", "-q", "origin", "v1"]);
        commit_file(&a, "next.txt", "x\n");
        let first = git(&a, &["rev-parse", "v1"]);
        move_tag(&a, "v1", "HEAD").unwrap();

        let states = probe_remote_tags(&a, "v1", None).unwrap();
        assert_eq!(states.len(), 1, "{states:?}");
        assert_eq!(states[0].remote, "origin");
        assert_eq!(states[0].remote_sha.as_deref(), Some(first.as_str()), "{states:?}");
        assert_eq!(git(&a, &["for-each-ref", "refs/gitsu-probe/"]), "", "the probe leaves nothing behind");
        assert!(git(&a, &["tag", "--list"]).contains("v1"), "no tag was fetched over the local one");

        let none = probe_remote_tags(&a, "local-only", None).unwrap();
        assert_eq!(none[0].remote_sha, None, "{none:?}");
        assert!(none[0].error.is_none(), "{none:?}");

        assert_eq!(states[0].remote_commit.as_deref(), Some(first.as_str()), "a lightweight tag is its own commit");
        // The remote tag moved after the probe: the lease refuses and pushes nothing.
        let stale = git(&a, &["rev-parse", "HEAD"]);
        let err = force_push_tag_with_lease(&a, "origin", "v1", &stale).unwrap_err().to_string();
        assert!(err.contains("changed on 'origin'"), "{err}");
        assert_eq!(git(&remote, &["rev-parse", "v1"]), first, "nothing was pushed");

        force_push_tag_with_lease(&a, "origin", "v1", &first).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "v1"]), git(&a, &["rev-parse", "v1"]));
        let gone = force_push_tag_with_lease(&a, "origin", "never-pushed", &first).unwrap_err().to_string();
        assert!(gone.contains("no longer on 'origin'"), "{gone}");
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
