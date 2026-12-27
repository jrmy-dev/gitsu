//! Remote management: list with fetch / push URLs, add, edit (rename, URLs), remove.
//! Fetching a single remote, all remotes and pruning live in `GitEngine::fetch_with`.

use git2::{Remote, Repository};
use serde::{Deserialize, Serialize};

use super::types::{GitError, GitResult};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteInfo {
    pub name: String,
    pub url: String,
    /// Separate push URL (`remote.<name>.pushurl`); `None` pushes to `url`.
    pub push_url: Option<String>,
    /// The URL is on a hosting service Gitsu builds web links for (set by `cmd_get_remotes`).
    #[serde(default)]
    pub hosted: bool,
    /// Gitsu can call the service's API for this URL: GitHub, GitLab or Bitbucket cloud, or a
    /// connected self-hosted server (set by `cmd_get_remotes`). Links-only hosts are `hosted` only.
    #[serde(default)]
    pub api: bool,
}

/// Result of one remote in an action run on several remotes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteOutcome {
    pub remote: String,
    /// None when it succeeded.
    pub error: Option<String>,
}

/// What `git remote add` accepts, minus names that look like options or contain spaces.
pub fn validate_remote_name(name: &str) -> GitResult<()> {
    let ok = !name.is_empty()
        && !name.starts_with('-')
        && !name.chars().any(|c| c.is_whitespace() || c.is_control())
        && Remote::is_valid_name(name);
    if ok {
        Ok(())
    } else {
        Err(git_err(format!("'{}' is not a valid remote name", name)))
    }
}

/// Remotes whose remote-tracking refs `name`'s would contain: `team` holds `refs/remotes/team/*`,
/// which also matches every ref of `team/fork`. libgit2 removes, renames and prunes by that
/// glob, so it would destroy the nested remote's refs.
fn nested_remotes(repo: &Repository, name: &str) -> Vec<String> {
    let prefix = format!("{}/", name);
    repo.remotes()
        .map(|names| names.iter().flatten().filter(|r| r.starts_with(&prefix)).map(str::to_string).collect())
        .unwrap_or_default()
}

/// A new remote name must not contain, or be contained in, another remote's namespace.
fn ensure_no_overlap(repo: &Repository, name: &str, except: Option<&str>) -> GitResult<()> {
    let names: Vec<String> = repo.remotes()?.iter().flatten().map(str::to_string).collect();
    let other = names.iter().filter(|r| Some(r.as_str()) != except).find(|r| {
        name.starts_with(&format!("{}/", r)) || r.starts_with(&format!("{}/", name))
    });
    match other {
        Some(other) => Err(git_err(format!(
            "'{}' overlaps the remote '{}': the remote-tracking branches of one would include the other's. Choose another name.",
            name, other
        ))),
        None => Ok(()),
    }
}

fn refuse_if_nested(repo: &Repository, name: &str, action: &str) -> GitResult<()> {
    match nested_remotes(repo, name).first() {
        Some(inner) => Err(git_err(format!(
            "Cannot {} '{}': the remote '{}' keeps its branches inside '{}/'. Rename or remove '{}' first.",
            action, name, inner, name, inner
        ))),
        None => Ok(()),
    }
}

const SCHEMES: [&str; 7] = ["https", "http", "ssh", "git", "file", "git+ssh", "ssh+git"];

/// Accepts the URL forms Git clones from (http(s), ssh, git, file, scp-like `user@host:path`,
/// local paths). Remote helpers that run commands (`ext::`, `fd::`) are refused, like any
/// other `<helper>::` transport or unknown scheme.
pub fn validate_remote_url(url: &str) -> GitResult<()> {
    let u = url.trim();
    if u.is_empty() {
        return Err(git_err("The remote URL is empty"));
    }
    if u.starts_with('-') || u.chars().any(|c| c.is_control()) {
        return Err(git_err(format!("'{}' is not a valid remote URL", u)));
    }
    if let Some((helper, _)) = u.split_once("::") {
        if !helper.contains('/') {
            return Err(git_err(format!(
                "Remote helper URLs ('{}::…') are not allowed: they can run commands",
                helper
            )));
        }
    }
    if let Some((scheme, _)) = u.split_once("://") {
        let scheme = scheme.to_ascii_lowercase();
        if !SCHEMES.contains(&scheme.as_str()) {
            return Err(git_err(format!("Unsupported URL scheme '{}://'", scheme)));
        }
    }
    Ok(())
}

pub fn list_remotes(repo_path: &str) -> GitResult<Vec<RemoteInfo>> {
    let repo = Repository::open(repo_path)?;
    let names = repo.remotes()?;
    let mut out = Vec::new();
    for name in names.iter().flatten() {
        let Ok(remote) = repo.find_remote(name) else { continue };
        out.push(RemoteInfo {
            name: name.to_string(),
            url: remote.url().unwrap_or("").to_string(),
            push_url: remote.pushurl().map(str::to_string),
            hosted: false,
            api: false,
        });
    }
    Ok(out)
}

fn clean_push_url(push_url: Option<&str>) -> GitResult<Option<String>> {
    match push_url.map(str::trim).filter(|u| !u.is_empty()) {
        Some(u) => {
            validate_remote_url(u)?;
            Ok(Some(u.to_string()))
        }
        None => Ok(None),
    }
}

pub fn add_remote(repo_path: &str, name: &str, url: &str, push_url: Option<&str>) -> GitResult<()> {
    let name = name.trim();
    validate_remote_name(name)?;
    validate_remote_url(url)?;
    let push_url = clean_push_url(push_url)?;
    let repo = Repository::open(repo_path)?;
    if repo.find_remote(name).is_ok() {
        return Err(git_err(format!("A remote named '{}' already exists", name)));
    }
    ensure_no_overlap(&repo, name, None)?;
    repo.remote(name, url.trim())?;
    if let Some(p) = push_url {
        repo.remote_set_pushurl(name, Some(&p))?;
    }
    Ok(())
}

/// Renames (`new_name` differs; remote-tracking refs, refspecs and branch upstreams follow)
/// and sets both URLs (`push_url` empty or `None` removes the separate push URL).
pub fn edit_remote(repo_path: &str, name: &str, new_name: &str, url: &str, push_url: Option<&str>) -> GitResult<()> {
    let new_name = new_name.trim();
    validate_remote_url(url)?;
    let push_url = clean_push_url(push_url)?;
    let repo = Repository::open(repo_path)?;
    repo.find_remote(name).map_err(|_| git_err(format!("Remote '{}' not found", name)))?;
    let current = if new_name != name {
        validate_remote_name(new_name)?;
        if repo.find_remote(new_name).is_ok() {
            return Err(git_err(format!("A remote named '{}' already exists", new_name)));
        }
        refuse_if_nested(&repo, name, "rename")?;
        ensure_no_overlap(&repo, new_name, Some(name))?;
        let problems = repo.remote_rename(name, new_name)?;
        if !problems.is_empty() {
            tracing::warn!(count = problems.len(), "custom fetch refspecs were not renamed");
        }
        new_name
    } else {
        name
    };
    repo.remote_set_url(current, url.trim())?;
    repo.remote_set_pushurl(current, push_url.as_deref())?;
    Ok(())
}

/// Removes the remote, its remote-tracking refs and the upstream settings of branches that
/// tracked it (libgit2 does all three, like `git remote remove`).
pub fn remove_remote(repo_path: &str, name: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    repo.find_remote(name).map_err(|_| git_err(format!("Remote '{}' not found", name)))?;
    refuse_if_nested(&repo, name, "remove")?;
    let snapshot = super::undo_ops::snapshot_remote(&repo, name)?;
    let neighbours = super::undo_ops::dotted_neighbour_entries(&repo, name)?;
    repo.remote_delete(name)?;
    super::undo_ops::restore_missing_entries(&repo, &neighbours)?;
    super::undo_ops::record_remote_remove(repo_path, snapshot);
    Ok(())
}

/// Whether fetching `remote` prunes: an explicit choice, else `remote.<name>.prune`, else
/// `fetch.prune`, else no. A remote holding another one's refs (`team` / `team/fork`) never
/// prunes from the configuration, and an explicit prune is refused: it would delete them.
pub(crate) fn effective_prune(repo: &Repository, remote: &str, explicit: Option<bool>) -> GitResult<bool> {
    let nested = !nested_remotes(repo, remote).is_empty();
    if let Some(p) = explicit {
        if p && nested {
            refuse_if_nested(repo, remote, "prune")?;
        }
        return Ok(p);
    }
    if nested {
        return Ok(false);
    }
    let Ok(cfg) = repo.config() else { return Ok(false) };
    Ok(cfg
        .get_bool(&format!("remote.{}.prune", remote))
        .or_else(|_| cfg.get_bool("fetch.prune"))
        .unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn repo() -> (TempDir, String) {
        let dir = TempDir::new().unwrap();
        Repository::init(dir.path()).unwrap();
        let p = dir.path().to_string_lossy().to_string();
        (dir, p)
    }

    #[test]
    fn names_and_urls_are_validated() {
        for ok in ["origin", "upstream", "my-fork", "team/fork", "jrmy.dev"] {
            assert!(validate_remote_name(ok).is_ok(), "{ok}");
        }
        for bad in ["", "-x", "a b", "a..b", "a~b", "a:b", "x.lock", "tab\tname"] {
            assert!(validate_remote_name(bad).is_err(), "{bad:?}");
        }
        for ok in [
            "https://github.com/a/b.git",
            "http://host:8080/a/b",
            "ssh://git@host:2222/a/b.git",
            "git@github.com:a/b.git",
            "git://host/a.git",
            "file:///srv/repo.git",
            "../origin.git",
            "C:/repos/origin.git",
            "/srv/repo.git",
        ] {
            assert!(validate_remote_url(ok).is_ok(), "{ok}");
        }
        for bad in ["", "  ", "ext::sh -c touch% /tmp/pwned", "fd::17", "EXT::x", "-uhttps://x", "ftp://host/a", "https://a\nb", "foo::bar"] {
            assert!(validate_remote_url(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn add_edit_rename_and_remove() {
        let (_d, p) = repo();
        add_remote(&p, "origin", "https://example.com/a.git", Some("  ")).unwrap();
        add_remote(&p, "fork", "https://example.com/f.git", Some("git@example.com:f.git")).unwrap();
        assert!(add_remote(&p, "origin", "https://x", None).unwrap_err().to_string().contains("already exists"));
        assert!(add_remote(&p, "bad", "ext::sh", None).is_err());
        let list = list_remotes(&p).unwrap();
        assert_eq!(list.len(), 2);
        let origin = list.iter().find(|r| r.name == "origin").unwrap();
        assert_eq!(origin.push_url, None);
        let fork = list.iter().find(|r| r.name == "fork").unwrap();
        assert_eq!(fork.push_url.as_deref(), Some("git@example.com:f.git"));

        // Rename keeps remote-tracking refs and upstreams pointing at the new name.
        let repo = Repository::open(&p).unwrap();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let c = repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &[]).unwrap();
        repo.reference("refs/remotes/fork/main", c, true, "test").unwrap();
        let head = repo.head().unwrap().shorthand().unwrap().to_string();
        repo.find_branch(&head, git2::BranchType::Local).unwrap().set_upstream(Some("fork/main")).unwrap();

        edit_remote(&p, "fork", "mine", "https://example.com/m.git", None).unwrap();
        let list = list_remotes(&p).unwrap();
        let mine = list.iter().find(|r| r.name == "mine").unwrap();
        assert_eq!(mine.url, "https://example.com/m.git");
        assert_eq!(mine.push_url, None, "an empty push URL clears it");
        assert!(repo.find_reference("refs/remotes/mine/main").is_ok());
        assert!(repo.find_reference("refs/remotes/fork/main").is_err());
        let up = repo.branch_upstream_remote(&format!("refs/heads/{}", head)).unwrap();
        assert_eq!(up.as_str(), Some("mine"));
        assert!(edit_remote(&p, "mine", "origin", "https://x", None).unwrap_err().to_string().contains("already exists"));

        remove_remote(&p, "mine").unwrap();
        assert!(repo.find_reference("refs/remotes/mine/main").is_err(), "tracking refs removed");
        assert!(repo.branch_upstream_remote(&format!("refs/heads/{}", head)).is_err(), "upstream unset");
        assert!(remove_remote(&p, "mine").is_err());
        assert_eq!(list_remotes(&p).unwrap().len(), 1);
    }

    #[test]
    fn prune_follows_explicit_choice_then_config() {
        let (_d, p) = repo();
        let repo = Repository::open(&p).unwrap();
        let prune = |r: &str, e: Option<bool>| effective_prune(&repo, r, e).unwrap();
        assert!(!prune("origin", None));
        repo.config().unwrap().set_bool("fetch.prune", true).unwrap();
        assert!(prune("origin", None));
        assert!(!prune("origin", Some(false)));
        repo.config().unwrap().set_bool("remote.origin.prune", false).unwrap();
        assert!(!prune("origin", None), "remote setting wins");
        assert!(prune("other", None));
    }

    #[test]
    fn nested_remote_names_are_refused_and_protected() {
        let (_d, p) = repo();
        add_remote(&p, "team", "https://example.com/t.git", None).unwrap();
        for bad in ["team/fork", "team/a/b"] {
            assert!(add_remote(&p, bad, "https://x", None).unwrap_err().to_string().contains("overlaps"), "{bad}");
        }
        add_remote(&p, "other", "https://example.com/o.git", None).unwrap();
        assert!(edit_remote(&p, "other", "team/x", "https://x", None).unwrap_err().to_string().contains("overlaps"));

        // Created outside Gitsu (git remote add): the outer remote's refs glob covers the inner's.
        let repo = Repository::open(&p).unwrap();
        repo.remote("team/fork", "https://example.com/f.git").unwrap();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let c = repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &[]).unwrap();
        repo.reference("refs/remotes/team/fork/main", c, true, "test").unwrap();
        repo.reference("refs/remotes/team/main", c, true, "test").unwrap();

        assert!(remove_remote(&p, "team").unwrap_err().to_string().contains("team/fork"));
        assert!(edit_remote(&p, "team", "crew", "https://x", None).unwrap_err().to_string().contains("team/fork"));
        assert!(effective_prune(&repo, "team", Some(true)).is_err());
        repo.config().unwrap().set_bool("fetch.prune", true).unwrap();
        assert!(!effective_prune(&repo, "team", None).unwrap(), "configured prune is skipped");
        assert!(effective_prune(&repo, "team/fork", None).unwrap());
        assert!(repo.find_reference("refs/remotes/team/fork/main").is_ok());

        // The inner remote can go; its own refs only.
        remove_remote(&p, "team/fork").unwrap();
        assert!(repo.find_reference("refs/remotes/team/main").is_ok());
        remove_remote(&p, "team").unwrap();
    }
}
