//! New repositories: `git init` with a default branch, bundled `.gitignore` templates
//! (github/gitignore, CC0) and license texts (choosealicense.com), an optional README and
//! an initial commit. Everything is bundled: creating a repository never needs the network.

use git2::{Repository, RepositoryInitOptions};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

macro_rules! gitignores {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_str!(concat!("../../templates/gitignore/", $name, ".gitignore")))),*]
    };
}

/// (name, content) of the bundled `.gitignore` templates.
const GITIGNORES: &[(&str, &str)] = gitignores![
    "Android", "C", "C++", "CMake", "Dart", "Elixir", "Go", "Gradle", "Haskell", "Java", "JetBrains", "Kotlin",
    "Laravel", "Linux", "macOS", "Maven", "Node", "Python", "Ruby", "Rust", "Swift", "Terraform", "Unity",
    "UnrealEngine", "VisualStudio", "VisualStudioCode", "Windows",
];

/// (SPDX id, name, text) of the bundled licenses. `[year]` and `[fullname]` are filled in.
const LICENSES: &[(&str, &str, &str)] = &[
    ("MIT", "MIT License", include_str!("../../templates/licenses/mit.txt")),
    ("Apache-2.0", "Apache License 2.0", include_str!("../../templates/licenses/apache-2.0.txt")),
    ("GPL-3.0", "GNU General Public License v3.0", include_str!("../../templates/licenses/gpl-3.0.txt")),
    ("BSD-2-Clause", "BSD 2-Clause \"Simplified\" License", include_str!("../../templates/licenses/bsd-2-clause.txt")),
    ("BSD-3-Clause", "BSD 3-Clause \"New\" or \"Revised\" License", include_str!("../../templates/licenses/bsd-3-clause.txt")),
    ("MPL-2.0", "Mozilla Public License 2.0", include_str!("../../templates/licenses/mpl-2.0.txt")),
    ("Unlicense", "The Unlicense", include_str!("../../templates/licenses/unlicense.txt")),
];

#[derive(Debug, Clone, Serialize)]
pub struct LicenseInfo {
    pub id: String,
    pub name: String,
    /// The text names the copyright holder (author and year are asked for).
    pub needs_author: bool,
}

/// What the "New repository" dialog offers, with its defaults.
#[derive(Debug, Clone, Serialize)]
pub struct InitDefaults {
    pub gitignore_templates: Vec<String>,
    pub licenses: Vec<LicenseInfo>,
    /// `init.defaultBranch`, else the app setting, else `main`.
    pub default_branch: String,
    pub author: String,
    pub year: i32,
    /// `git lfs version`; None when git-lfs is not installed.
    pub lfs_version: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InitOptions {
    pub parent_dir: String,
    pub name: String,
    pub default_branch: String,
    #[serde(default)]
    pub gitignore: Vec<String>,
    pub license: Option<String>,
    pub author: Option<String>,
    pub year: Option<i32>,
    #[serde(default)]
    pub readme: bool,
    pub description: Option<String>,
    #[serde(default)]
    pub initial_commit: bool,
    /// Run `git lfs install --local` in the new repository.
    #[serde(default)]
    pub lfs: bool,
}

fn normalize_newlines(s: &str) -> String {
    s.replace("\r\n", "\n")
}

pub fn defaults(setting_branch: &str, setting_author: &str) -> InitDefaults {
    let config = git2::Config::open_default().ok();
    let get = |key: &str| config.as_ref().and_then(|c| c.get_string(key).ok()).filter(|v| !v.trim().is_empty());
    let default_branch = get("init.defaultBranch")
        .or_else(|| Some(setting_branch.trim().to_string()).filter(|b| !b.is_empty()))
        .filter(|b| git2::Branch::name_is_valid(b).unwrap_or(false))
        .unwrap_or_else(|| "main".to_string());
    let author = get("user.name").unwrap_or_else(|| setting_author.trim().to_string());
    InitDefaults {
        gitignore_templates: GITIGNORES.iter().map(|(n, _)| n.to_string()).collect(),
        licenses: LICENSES
            .iter()
            .map(|(id, name, text)| LicenseInfo { id: id.to_string(), name: name.to_string(), needs_author: text.contains("[fullname]") })
            .collect(),
        default_branch,
        author,
        year: chrono::Datelike::year(&chrono::Local::now()),
        lfs_version: super::lfs::lfs_version(),
    }
}

/// A folder name that is valid on every platform.
pub fn validate_folder_name(name: &str) -> Result<(), String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("Enter a repository name".into());
    }
    if n == "." || n == ".." || n.ends_with('.') || n.ends_with(' ') {
        return Err(format!("'{}' cannot be used as a folder name", n));
    }
    if n.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control()) {
        return Err("The name cannot contain < > : \" / \\ | ? * or control characters".into());
    }
    let stem = n.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        return Err(format!("'{}' is a reserved name on Windows", n));
    }
    Ok(())
}

pub fn validate_branch_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Enter a default branch name".into());
    }
    if !git2::Branch::name_is_valid(name).unwrap_or(false) {
        return Err(format!("'{}' is not a valid branch name", name));
    }
    Ok(())
}

/// The `.gitignore` built from the selected templates, in the given order.
pub fn gitignore_content(selected: &[String]) -> Result<String, String> {
    let mut out = String::new();
    for name in selected {
        let (_, text) = GITIGNORES
            .iter()
            .find(|(n, _)| n == name)
            .ok_or_else(|| format!("Unknown .gitignore template '{}'", name))?;
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&format!("# ---- {} ----\n", name));
        out.push_str(normalize_newlines(text).trim_end());
        out.push('\n');
    }
    Ok(out)
}

/// The license text with the year and copyright holder filled in.
pub fn license_content(id: &str, author: &str, year: i32) -> Result<String, String> {
    let (_, _, text) = LICENSES.iter().find(|(i, _, _)| *i == id).ok_or_else(|| format!("Unknown license '{}'", id))?;
    if text.contains("[fullname]") && author.trim().is_empty() {
        return Err("Enter the copyright holder for the license".into());
    }
    Ok(normalize_newlines(text).replace("[year]", &year.to_string()).replace("[fullname]", author.trim()))
}

fn readme_content(name: &str, description: Option<&str>) -> String {
    match description.map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => format!("# {}\n\n{}\n", name, d),
        None => format!("# {}\n", name),
    }
}

fn write_files(dir: &Path, files: &[(&str, String)]) -> Result<(), String> {
    for (name, content) in files {
        std::fs::write(dir.join(name), content).map_err(|e| format!("Cannot write {}: {}", name, e))?;
    }
    Ok(())
}

fn commit_files(repo: &Repository, files: &[&str], sign: bool) -> Result<(), String> {
    let sig = crate::settings::repo_signature(repo).map_err(crate::error::user_error)?;
    let mut index = repo.index().map_err(crate::error::user_error)?;
    for f in files {
        index.add_path(Path::new(f)).map_err(crate::error::user_error)?;
    }
    index.write().map_err(crate::error::user_error)?;
    let tree = repo.find_tree(index.write_tree().map_err(crate::error::user_error)?).map_err(crate::error::user_error)?;
    super::signing::commit_on_head(repo, &sig, &sig, "Initial commit", &tree, &[], sign).map_err(crate::error::user_error)?;
    Ok(())
}

/// Creates `<parent_dir>/<name>` as a new repository and returns its path. Nothing is left
/// behind when a step fails (unless the folder existed, empty, before).
pub fn init_repository(opts: &InitOptions, sign: bool) -> Result<String, String> {
    let name = opts.name.trim();
    validate_folder_name(name)?;
    let branch = opts.default_branch.trim();
    validate_branch_name(branch)?;
    let parent = PathBuf::from(crate::repo_manager::normalize_path(&opts.parent_dir));
    if opts.parent_dir.trim().is_empty() || !parent.is_dir() {
        return Err(format!("Folder does not exist: {}", opts.parent_dir));
    }
    let dest = parent.join(name);
    let existed = dest.exists();
    if existed && std::fs::read_dir(&dest).map(|mut d| d.next().is_some()).unwrap_or(true) {
        return Err(format!("Destination already exists and is not empty: {}", dest.display()));
    }

    if opts.lfs && super::lfs::lfs_version().is_none() {
        return Err("Git LFS is not installed: install git-lfs or untick \"Set up Git LFS\"".into());
    }
    let mut files: Vec<(&str, String)> = Vec::new();
    if !opts.gitignore.is_empty() {
        files.push((".gitignore", gitignore_content(&opts.gitignore)?));
    }
    if let Some(id) = opts.license.as_deref().filter(|l| !l.is_empty()) {
        let year = opts.year.unwrap_or_else(|| chrono::Datelike::year(&chrono::Local::now()));
        files.push(("LICENSE", license_content(id, opts.author.as_deref().unwrap_or(""), year)?));
    }
    if opts.readme {
        files.push(("README.md", readme_content(name, opts.description.as_deref())));
    }

    let run = || -> Result<(), String> {
        let mut init = RepositoryInitOptions::new();
        init.initial_head(branch).mkdir(true).no_reinit(true);
        let repo = Repository::init_opts(&dest, &init).map_err(crate::error::user_error)?;
        if opts.lfs {
            super::lfs::install(&dest.to_string_lossy()).map_err(|e| format!("Git LFS setup failed: {}", e))?;
        }
        write_files(&dest, &files)?;
        if opts.initial_commit && !files.is_empty() {
            let names: Vec<&str> = files.iter().map(|(n, _)| *n).collect();
            commit_files(&repo, &names, sign).map_err(|e| format!("Initial commit failed: {}", e))?;
        }
        Ok(())
    };
    if let Err(e) = run() {
        if existed {
            let _ = std::fs::remove_dir_all(dest.join(".git"));
            for (n, _) in &files {
                let _ = std::fs::remove_file(dest.join(n));
            }
        } else {
            let _ = std::fs::remove_dir_all(&dest);
        }
        return Err(e);
    }
    Ok(dest.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(parent: &Path, name: &str) -> InitOptions {
        InitOptions {
            parent_dir: parent.to_string_lossy().into_owned(),
            name: name.into(),
            default_branch: "trunk".into(),
            gitignore: vec!["Rust".into(), "macOS".into()],
            license: Some("MIT".into()),
            author: Some("Ada Lovelace".into()),
            year: Some(2026),
            readme: true,
            description: Some("Analytical engine".into()),
            initial_commit: true,
            lfs: false,
        }
    }

    #[test]
    fn creates_repository_with_templates_license_readme_and_branch() {
        let dir = tempfile::tempdir().unwrap();
        let mut o = opts(dir.path(), "engine");
        o.initial_commit = false;
        let path = init_repository(&o, false).unwrap();
        let repo = Repository::open(&path).unwrap();
        let head = repo.find_reference("HEAD").unwrap();
        assert_eq!(head.symbolic_target(), Some("refs/heads/trunk"));
        let gi = std::fs::read_to_string(Path::new(&path).join(".gitignore")).unwrap();
        assert!(gi.starts_with("# ---- Rust ----\n") && gi.contains("\n# ---- macOS ----\n"), "{gi}");
        let lic = std::fs::read_to_string(Path::new(&path).join("LICENSE")).unwrap();
        assert!(lic.starts_with("MIT License") && lic.contains("Copyright (c) 2026 Ada Lovelace"), "{lic}");
        assert!(!lic.contains('\r'));
        let readme = std::fs::read_to_string(Path::new(&path).join("README.md")).unwrap();
        assert_eq!(readme, "# engine\n\nAnalytical engine\n");
        assert!(repo.head().is_err(), "no commit was requested");
    }

    #[test]
    fn lfs_option_installs_the_filters_or_refuses_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let mut o = opts(dir.path(), "lfs");
        o.initial_commit = false;
        o.lfs = true;
        match super::super::lfs::lfs_version() {
            None => {
                assert!(init_repository(&o, false).unwrap_err().contains("not installed"));
                assert!(!dir.path().join("lfs").exists());
            }
            Some(_) => {
                let path = init_repository(&o, false).unwrap();
                let cfg = Repository::open(&path).unwrap().config().unwrap();
                assert_eq!(cfg.get_string("filter.lfs.required").ok().as_deref(), Some("true"));
            }
        }
    }

    #[test]
    fn initial_commit_contains_the_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = init_repository(&opts(dir.path(), "with-commit"), false);
        let path = match path {
            Ok(p) => p,
            // No identity on this machine: the failure must leave nothing behind.
            Err(e) => {
                assert!(e.starts_with("Initial commit failed"), "{e}");
                assert!(!dir.path().join("with-commit").exists());
                return;
            }
        };
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap();
        assert_eq!(head.shorthand(), Some("trunk"));
        let commit = head.peel_to_commit().unwrap();
        assert_eq!(commit.message(), Some("Initial commit"));
        let tree = commit.tree().unwrap();
        let names: Vec<String> = tree.iter().filter_map(|e| e.name().map(str::to_string)).collect();
        assert_eq!(names, vec![".gitignore", "LICENSE", "README.md"]);
    }

    #[test]
    fn validation_and_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let mut o = opts(dir.path(), "bad");
        o.default_branch = "has space".into();
        assert!(init_repository(&o, false).unwrap_err().contains("not a valid branch name"));
        let mut o = opts(dir.path(), "x");
        o.license = Some("MIT".into());
        o.author = Some(" ".into());
        assert!(init_repository(&o, false).unwrap_err().contains("copyright holder"));
        assert!(!dir.path().join("x").exists());
        let mut o = opts(dir.path(), "y");
        o.gitignore = vec!["Nope".into()];
        assert!(init_repository(&o, false).unwrap_err().contains("Unknown .gitignore template"));
        for bad in ["", "..", "a/b", "con", "COM1.txt", "name.", "a:b"] {
            assert!(validate_folder_name(bad).is_err(), "{bad}");
        }
        assert!(validate_folder_name("my-repo.v2").is_ok());
        std::fs::create_dir_all(dir.path().join("full")).unwrap();
        std::fs::write(dir.path().join("full/file"), "x").unwrap();
        assert!(init_repository(&opts(dir.path(), "full"), false).unwrap_err().contains("not empty"));
        let mut o = opts(dir.path(), "z");
        o.parent_dir = dir.path().join("missing").to_string_lossy().into_owned();
        assert!(init_repository(&o, false).unwrap_err().starts_with("Folder does not exist"));
    }

    #[test]
    fn every_bundled_template_is_usable() {
        let d = defaults("", "");
        assert!(d.gitignore_templates.len() >= 20);
        assert!(gitignore_content(&d.gitignore_templates).is_ok());
        assert_eq!(d.licenses.len(), 7);
        for l in &d.licenses {
            let text = license_content(&l.id, "Someone", 2026).unwrap();
            assert!(!text.contains("[fullname]") && !text.contains("[year]"), "{}", l.id);
            assert!(!text.starts_with("---"), "{}: front matter left", l.id);
        }
        assert!(d.licenses.iter().find(|l| l.id == "MIT").unwrap().needs_author);
        assert!(!d.licenses.iter().find(|l| l.id == "Apache-2.0").unwrap().needs_author);
        assert!(git2::Branch::name_is_valid(&d.default_branch).unwrap());
    }
}
