//! Remote access helpers shared by fetch / pull / push: relative local remote URLs,
//! user cancellation and remote-tracking bookkeeping.

use git2::{Direction, Oid, Remote, RemoteCallbacks, Repository};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use super::auth;
use super::types::{GitError, GitResult};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

// ── Cancellation ─────────────────────────────────────────────────────────────

fn cancelled() -> &'static Mutex<HashSet<String>> {
    static CANCELLED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CANCELLED.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Key identifying a repository for cancellation: its git dir, which is the same
/// whichever path variant the repository was opened with.
pub(crate) fn cancel_key(repo: &Repository) -> String {
    crate::repo_manager::path_key(&repo.path().to_string_lossy())
}

/// Asks the running network operation of the repository at `repo_path` to stop.
pub fn request_cancel(repo_path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    crate::util::lock(cancelled()).insert(cancel_key(&repo));
    Ok(())
}

/// Cancellation key of an operation without a repository yet (a clone).
pub(crate) fn clone_cancel_key(clone_id: &str) -> String {
    format!("clone:{}", clone_id)
}

pub(crate) fn request_cancel_key(key: &str) {
    crate::util::lock(cancelled()).insert(key.to_string());
}

pub(crate) fn clear_cancel_key(key: &str) {
    crate::util::lock(cancelled()).remove(key);
}

thread_local! {
    /// Inside `as_one_operation`: the steps must not clear a cancellation requested between them.
    static IN_ONE_OPERATION: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Clears a stale cancellation request before a new operation starts.
pub(crate) fn begin_operation(repo: &Repository) {
    if IN_ONE_OPERATION.with(|c| c.get()) {
        return;
    }
    crate::util::lock(cancelled()).remove(&cancel_key(repo));
}

/// Runs several network steps (one per remote) as one operation: the cancellation flag is
/// cleared once, before the first step, so Cancel between two remotes stops the rest.
pub(crate) fn as_one_operation<T>(repo: &Repository, f: impl FnOnce() -> T) -> T {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            let outer = self.0;
            IN_ONE_OPERATION.with(|c| c.set(outer));
        }
    }
    begin_operation(repo);
    let _restore = Restore(IN_ONE_OPERATION.with(|c| c.replace(true)));
    f()
}

pub(crate) fn is_cancelled(key: &str) -> bool {
    crate::util::lock(cancelled()).contains(key)
}

/// Authentication session for a network operation of `repo` on `url` (see `auth::AuthSession`).
pub(crate) fn session(repo: &Repository, url: &str) -> auth::AuthSession {
    auth::AuthSession::new(url, Some(repo))
}

/// The session's authentication callbacks plus progress hooks that abort the transfer once
/// the user cancels (libgit2 stops when a progress callback returns false).
pub(crate) fn callbacks<'a>(session: &'a auth::AuthSession, repo: &Repository) -> RemoteCallbacks<'a> {
    let mut cb = session.callbacks();
    let key = cancel_key(repo);
    let k = key.clone();
    cb.transfer_progress(move |_| !is_cancelled(&k));
    let k = key.clone();
    cb.sideband_progress(move |_| !is_cancelled(&k));
    cb.push_negotiation(move |_| {
        if is_cancelled(&key) {
            Err(git2::Error::from_str("Operation cancelled"))
        } else {
            Ok(())
        }
    });
    cb
}

// ── Relative local URLs ──────────────────────────────────────────────────────

/// `git` resolves a relative path URL (e.g. `../origin.git`) against the repository;
/// libgit2 would resolve it against the process directory and fail. Returns the
/// absolute URL when `url` is such a relative local path that exists.
pub(crate) fn resolve_relative_url(repo: &Repository, url: &str) -> Option<String> {
    let u = url.trim();
    let looks_relative = !u.is_empty()
        && !u.contains(':')
        && !u.starts_with('/')
        && !u.starts_with('\\')
        && !Path::new(u).is_absolute();
    if !looks_relative {
        return None;
    }
    [repo.workdir(), Some(repo.path())]
        .into_iter()
        .flatten()
        .map(|base| base.join(u))
        .find(|candidate| candidate.exists())
        .map(|p| crate::repo_manager::normalize_path(&p.to_string_lossy()).replace('\\', "/"))
}

/// A configured remote, possibly replaced by an anonymous remote pointing at the
/// absolute form of a relative URL. The configuration is never modified.
pub(crate) struct ResolvedRemote<'r> {
    pub name: String,
    pub remote: Remote<'r>,
    named: Remote<'r>,
    anonymous: bool,
}

impl<'r> ResolvedRemote<'r> {
    pub fn open(repo: &'r Repository, name: &str, push: bool) -> GitResult<Self> {
        let named = repo
            .find_remote(name)
            .map_err(|_| git_err(format!("Remote '{}' not found", name)))?;
        let url = if push { named.pushurl().or_else(|| named.url()) } else { named.url() };
        let absolute = url.and_then(|u| resolve_relative_url(repo, u));
        let (remote, anonymous) = match absolute {
            Some(abs) => (repo.remote_anonymous(&abs)?, true),
            None => (repo.find_remote(name)?, false),
        };
        Ok(ResolvedRemote { name: name.to_string(), remote, named, anonymous })
    }

    /// Refspecs to pass to fetch: an anonymous remote has none of its own.
    pub fn fetch_refspecs(&self) -> GitResult<Vec<String>> {
        if !self.anonymous {
            return Ok(Vec::new());
        }
        Ok(self.named.fetch_refspecs()?.iter().flatten().map(str::to_string).collect())
    }

    /// Remote-tracking ref for a ref on the remote (refs/heads/x → refs/remotes/origin/x).
    pub fn tracking_ref(&self, remote_ref: &str) -> Option<String> {
        self.named
            .refspecs()
            .filter(|s| s.direction() == Direction::Fetch)
            .find(|s| s.src_matches(remote_ref))
            .and_then(|s| s.transform(remote_ref).ok())
            .and_then(|b| b.as_str().map(str::to_string))
    }

    /// libgit2 only updates remote-tracking refs after a push for named remotes;
    /// mirror it for the anonymous stand-in. `updates` are (local src or None for a
    /// deletion, remote dst) pairs that the server accepted.
    pub fn after_push(&self, repo: &Repository, updates: &[(Option<Oid>, String)]) {
        if !self.anonymous {
            return;
        }
        for (src, dst) in updates {
            let Some(tracking) = self.tracking_ref(dst) else { continue };
            match src {
                Some(oid) => {
                    let _ = repo.reference(&tracking, *oid, true, "update by push");
                }
                None => {
                    if let Ok(mut r) = repo.find_reference(&tracking) {
                        let _ = r.delete();
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_url_detection() {
        let dir = tempfile::tempdir().unwrap();
        let repo_dir = dir.path().join("repo");
        let repo = Repository::init(&repo_dir).unwrap();
        std::fs::create_dir_all(dir.path().join("origin.git")).unwrap();
        let abs = resolve_relative_url(&repo, "../origin.git").unwrap();
        assert!(abs.ends_with("/origin.git"), "{abs}");
        assert!(Path::new(&abs).is_absolute());
        assert!(resolve_relative_url(&repo, "https://github.com/a/b.git").is_none());
        assert!(resolve_relative_url(&repo, "git@github.com:a/b.git").is_none());
        assert!(resolve_relative_url(&repo, "../missing.git").is_none());
        assert!(resolve_relative_url(&repo, &abs).is_none());
    }

    #[test]
    fn cancellation_flag_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let key = cancel_key(&repo);
        assert!(!is_cancelled(&key));
        request_cancel(&dir.path().to_string_lossy()).unwrap();
        assert!(is_cancelled(&key));
        begin_operation(&repo);
        assert!(!is_cancelled(&key));
    }
}
