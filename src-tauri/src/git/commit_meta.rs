//! Data the commit composer prefills from the repository: the commit template and the
//! authors offered as co-authors.

use git2::{Repository, Sort};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use super::types::{GitError, GitResult};

#[derive(Debug, Clone, Serialize)]
pub struct CommitTemplateInfo {
    /// Content of the `commit.template` file; None when unset or unreadable.
    pub template: Option<String>,
    /// `core.commentChar` (`#` by default and for `auto`).
    pub comment_char: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AuthorInfo {
    pub name: String,
    pub email: String,
}

/// Upper bound on the commits scanned for authors, so a huge history stays fast.
const AUTHOR_SCAN_LIMIT: usize = 5000;

fn resolve_template_path(repo: &Repository, configured: &str) -> PathBuf {
    let path: PathBuf = super::hooks::expand_home(configured);
    if path.is_absolute() {
        path
    } else {
        repo.workdir().unwrap_or_else(|| repo.path()).join(path)
    }
}

/// The template file the editor reads and writes.
#[derive(Debug, Clone, Serialize)]
pub struct TemplateFile {
    pub path: String,
    pub content: String,
    /// Saving creates the file and sets `commit.template` (no template is configured yet).
    pub creates: bool,
}

/// The `.git` folder shared by all worktrees (a linked worktree's own folder points to it).
fn common_git_dir(repo: &Repository) -> PathBuf {
    let own = repo.path();
    let Ok(rel) = std::fs::read_to_string(own.join("commondir")) else { return own.to_path_buf() };
    let mut out = PathBuf::new();
    for c in own.join(rel.trim()).components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

const OWN_TEMPLATE_FILE: &str = "gitsu-commit-template.txt";

/// Where the template of this repository lives: the Gitsu repository setting, else the
/// `commit.template` of the repository's own config, else a new file under `.git/`. A template
/// configured only in a global or system config is never edited in place.
fn template_target(repo: &Repository, custom: Option<&str>) -> GitResult<(PathBuf, bool)> {
    let own = |s: &str| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(p) = custom.and_then(own) {
        return Ok((resolve_template_path(repo, &p), false));
    }
    let local = repo.config()?.open_level(git2::ConfigLevel::Local)?;
    if let Some(p) = local.get_string("commit.template").ok().and_then(|s| own(&s)) {
        return Ok((resolve_template_path(repo, &p), false));
    }
    Ok((common_git_dir(repo).join(OWN_TEMPLATE_FILE), true))
}

/// `path` with symlinks resolved (a file that does not exist yet: its folder resolved).
fn resolved(path: &Path) -> Option<PathBuf> {
    if let Ok(p) = std::fs::canonicalize(path) {
        return Some(p);
    }
    let name = path.file_name()?;
    Some(std::fs::canonicalize(path.parent()?).ok()?.join(name))
}

/// The template file is read and written by the editor, so it must stay inside the repository
/// (its git folder or working tree) once links are resolved: a repository's own config can name
/// any file, such as `~/.bashrc`, or a link to one.
fn ensure_inside_repository(repo: &Repository, path: &Path) -> GitResult<()> {
    let outside = || GitError::Git(format!("The commit template {} is outside this repository, so Gitsu will not edit it. Point commit.template to a file inside the repository.", path.display()));
    let target = resolved(path).ok_or_else(outside)?;
    let roots = [Some(common_git_dir(repo)), repo.workdir().map(Path::to_path_buf)];
    if roots.iter().flatten().filter_map(|r| std::fs::canonicalize(r).ok()).any(|root| target.starts_with(root)) {
        Ok(())
    } else {
        Err(outside())
    }
}

pub fn read_template_file(repo_path: &str, custom: Option<&str>) -> GitResult<TemplateFile> {
    let repo = Repository::open(repo_path)?;
    let (path, creates) = template_target(&repo, custom)?;
    if path.exists() {
        ensure_inside_repository(&repo, &path)?;
    }
    let content = std::fs::read_to_string(&path).unwrap_or_default();
    Ok(TemplateFile { path: path.to_string_lossy().into_owned(), content, creates: creates && !path.exists() })
}

/// Saves the template (creating `.git/gitsu-commit-template.txt` and the local
/// `commit.template` when none is configured) and returns the file written.
pub fn write_template_file(repo_path: &str, custom: Option<&str>, content: &str) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let (path, creates_config) = template_target(&repo, custom)?;
    if let Some(dir) = path.parent() {
        if !dir.exists() {
            // Refuse before creating folders somewhere unexpected.
            let mut existing = dir;
            while !existing.exists() {
                existing = existing.parent().ok_or_else(|| GitError::Git(format!("Cannot create {}", dir.display())))?;
            }
            ensure_inside_repository(&repo, &existing.join("probe"))?;
            std::fs::create_dir_all(dir).map_err(|e| GitError::Git(format!("Cannot create {}: {}", dir.display(), e)))?;
        }
    }
    ensure_inside_repository(&repo, &path)?;
    std::fs::write(&path, content).map_err(|e| GitError::Git(format!("Cannot write {}: {}", path.display(), e)))?;
    if creates_config {
        repo.config()?.open_level(git2::ConfigLevel::Local)?.set_str("commit.template", &path.to_string_lossy().replace('\\', "/"))?;
    }
    Ok(path.to_string_lossy().into_owned())
}

/// `custom`: the repository's template from Gitsu's repository settings, used instead of
/// `commit.template` (same path rules).
pub fn commit_template(repo_path: &str, custom: Option<&str>) -> GitResult<CommitTemplateInfo> {
    let repo = Repository::open(repo_path)?;
    let config = repo.config()?;
    let configured = |key: &str| config.get_string(key).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let path = custom.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string).or_else(|| configured("commit.template"));
    let template = path.and_then(|p| std::fs::read_to_string(resolve_template_path(&repo, &p)).ok());
    let comment_char = configured("core.commentChar")
        .filter(|c| c != "auto")
        .unwrap_or_else(|| "#".to_string());
    Ok(CommitTemplateInfo { template, comment_char })
}

/// Distinct authors (by e-mail, case-insensitive) of the commits reachable from HEAD,
/// most recent first.
pub fn list_authors(repo_path: &str, limit: usize) -> GitResult<Vec<AuthorInfo>> {
    let repo = Repository::open(repo_path)?;
    let mut walk = repo.revwalk()?;
    if walk.push_head().is_err() {
        return Ok(Vec::new());
    }
    walk.set_sorting(Sort::TIME)?;
    let mut seen = HashSet::new();
    let mut authors = Vec::new();
    for oid in walk.take(AUTHOR_SCAN_LIMIT) {
        if authors.len() >= limit {
            break;
        }
        let Ok(commit) = repo.find_commit(oid?) else { continue };
        let author = commit.author();
        let (Some(name), Some(email)) = (author.name(), author.email()) else { continue };
        let (name, email) = (name.trim(), email.trim());
        if email.is_empty() || !seen.insert(email.to_lowercase()) {
            continue;
        }
        authors.push(AuthorInfo { name: name.to_string(), email: email.to_string() });
    }
    Ok(authors)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_with_commits(authors: &[(&str, &str)]) -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let mut parent: Option<git2::Oid> = None;
        for (i, (name, email)) in authors.iter().enumerate() {
            let sig = git2::Signature::new(name, email, &git2::Time::new(1_700_000_000 + i as i64, 0)).unwrap();
            let tree_id = repo.index().unwrap().write_tree().unwrap();
            let tree = repo.find_tree(tree_id).unwrap();
            let parents: Vec<git2::Commit<'_>> = parent.iter().map(|p| repo.find_commit(*p).unwrap()).collect();
            let refs: Vec<&git2::Commit<'_>> = parents.iter().collect();
            parent = Some(repo.commit(Some("HEAD"), &sig, &sig, &format!("c{}", i), &tree, &refs).unwrap());
        }
        let path = dir.path().to_string_lossy().into_owned();
        (dir, path)
    }

    #[test]
    fn authors_are_unique_and_most_recent_first() {
        let (_dir, path) = repo_with_commits(&[
            ("Ann", "ann@x.io"),
            ("Bob", "bob@x.io"),
            ("Ann Again", "ANN@x.io"),
            ("Cid", "cid@x.io"),
        ]);
        let authors = list_authors(&path, 10).unwrap();
        let emails: Vec<&str> = authors.iter().map(|a| a.email.as_str()).collect();
        assert_eq!(emails, ["cid@x.io", "ANN@x.io", "bob@x.io"]);
        assert_eq!(authors[1].name, "Ann Again");
        assert_eq!(list_authors(&path, 2).unwrap().len(), 2);
    }

    #[test]
    fn authors_of_an_empty_repository() {
        let (_dir, path) = repo_with_commits(&[]);
        assert!(list_authors(&path, 10).unwrap().is_empty());
    }

    #[test]
    fn template_relative_to_worktree_and_comment_char() {
        let (dir, path) = repo_with_commits(&[]);
        let info = commit_template(&path, None).unwrap();
        assert!(info.template.is_none());
        assert_eq!(info.comment_char, "#");

        std::fs::write(dir.path().join(".gitmessage"), "Summary\n\n; explain why\n").unwrap();
        let repo = Repository::open(&path).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("commit.template", ".gitmessage").unwrap();
        config.set_str("core.commentChar", ";").unwrap();
        let info = commit_template(&path, None).unwrap();
        assert_eq!(info.template.as_deref(), Some("Summary\n\n; explain why\n"));
        assert_eq!(info.comment_char, ";");

        // The repository setting replaces commit.template.
        std::fs::write(dir.path().join("team.txt"), "Team template\n").unwrap();
        let info = commit_template(&path, Some("team.txt")).unwrap();
        assert_eq!(info.template.as_deref(), Some("Team template\n"));
        assert_eq!(commit_template(&path, Some("  ")).unwrap().template.as_deref(), Some("Summary\n\n; explain why\n"));

        config.set_str("core.commentChar", "auto").unwrap();
        config.set_str("commit.template", "missing.txt").unwrap();
        let info = commit_template(&path, None).unwrap();
        assert!(info.template.is_none());
        assert_eq!(info.comment_char, "#");
    }

    #[test]
    fn template_editor_creates_the_file_and_the_local_setting() {
        let (dir, path) = repo_with_commits(&[]);
        let info = read_template_file(&path, None).unwrap();
        assert!(info.creates && info.content.is_empty());
        assert!(info.path.ends_with(OWN_TEMPLATE_FILE));

        let written = write_template_file(&path, None, "feat: \n\n# why\n").unwrap();
        assert!(written.ends_with(OWN_TEMPLATE_FILE));
        assert_eq!(commit_template(&path, None).unwrap().template.as_deref(), Some("feat: \n\n# why\n"));
        let again = read_template_file(&path, None).unwrap();
        assert!(!again.creates);
        assert_eq!(again.content, "feat: \n\n# why\n");

        // An existing local setting is edited in place.
        std::fs::write(dir.path().join(".gitmessage"), "old").unwrap();
        Repository::open(&path).unwrap().config().unwrap().set_str("commit.template", ".gitmessage").unwrap();
        write_template_file(&path, None, "new").unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join(".gitmessage")).unwrap(), "new");

        // A template outside the repository is neither read nor overwritten.
        let outside = tempfile::tempdir().unwrap();
        let victim = outside.path().join("rc");
        std::fs::write(&victim, "keep").unwrap();
        for target in [victim.to_string_lossy().replace('\\', "/"), "../../outside-rc".to_string()] {
            Repository::open(&path).unwrap().config().unwrap().open_level(git2::ConfigLevel::Local).unwrap().set_str("commit.template", &target).unwrap();
            assert!(write_template_file(&path, None, "pwned").unwrap_err().to_string().contains("outside this repository"), "{target}");
            // An existing file outside is never read; a missing one has nothing to read.
            assert!(read_template_file(&path, None).is_err() || !std::path::Path::new(&target).exists());
        }
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
        assert!(write_template_file(&path, Some(&victim.to_string_lossy()), "pwned").is_err());
        Repository::open(&path).unwrap().config().unwrap().open_level(git2::ConfigLevel::Local).unwrap().set_str("commit.template", ".gitmessage").unwrap();

        // The Gitsu repository setting wins.
        std::fs::write(dir.path().join("team.txt"), "t").unwrap();
        assert!(read_template_file(&path, Some("team.txt")).unwrap().path.ends_with("team.txt"));
    }

    #[cfg(unix)]
    #[test]
    fn template_symlink_leaving_the_repository_is_refused() {
        let (dir, path) = repo_with_commits(&[]);
        let outside = tempfile::tempdir().unwrap();
        let victim = outside.path().join("rc");
        std::fs::write(&victim, "keep").unwrap();
        std::os::unix::fs::symlink(&victim, dir.path().join(".gitmessage")).unwrap();
        Repository::open(&path).unwrap().config().unwrap().set_str("commit.template", ".gitmessage").unwrap();
        assert!(write_template_file(&path, None, "pwned").is_err());
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
    }
}
