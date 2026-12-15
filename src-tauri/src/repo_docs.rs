//! Files the repository management view reads: a repository's README, and the folders of a
//! VS Code `.code-workspace` file.

use serde::Serialize;
use std::path::{Path, PathBuf};

const README_LIMIT: u64 = 256 * 1024;
const WORKSPACE_FILE_LIMIT: u64 = 1024 * 1024;
const WORKSPACE_EXT: &str = ".code-workspace";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Readme {
    pub file_name: String,
    pub content: String,
    /// The file was longer than the limit and was cut.
    pub truncated: bool,
    pub markdown: bool,
}

/// The README of the repository folder at `dir`: `README.md`, `.markdown`, `.txt` or no
/// extension, in any letter case. None when there is none.
pub fn read_readme(dir: &str) -> Result<Option<Readme>, String> {
    let root = Path::new(dir);
    if !root.is_dir() {
        return Err(format!("Folder not found: {}", dir));
    }
    // Only the root of a Git repository: the command must not read files of any other folder.
    let repo = git2::Repository::open(root).map_err(|_| format!("Not a Git repository: {}", dir))?;
    let is_root = repo.workdir().and_then(|w| std::fs::canonicalize(w).ok()) == std::fs::canonicalize(root).ok();
    if !is_root {
        return Err(format!("Not the root of a Git repository: {}", dir));
    }
    let canonical_root = std::fs::canonicalize(root).map_err(|e| format!("Cannot read {}: {}", dir, e))?;
    let mut candidates: Vec<(u8, String)> = std::fs::read_dir(root)
        .map_err(|e| format!("Cannot read {}: {}", dir, e))?
        .flatten()
        // A link counts only when its target is a file inside the repository.
        .filter(|e| std::fs::canonicalize(e.path()).is_ok_and(|p| p.is_file() && p.starts_with(&canonical_root)))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let rank = match name.to_ascii_lowercase().as_str() {
                "readme.md" => 0,
                "readme.markdown" => 1,
                "readme" => 2,
                "readme.txt" => 3,
                _ => return None,
            };
            Some((rank, name))
        })
        .collect();
    candidates.sort();
    let Some((_, file_name)) = candidates.into_iter().next() else { return Ok(None) };
    let file = std::fs::File::open(root.join(&file_name)).map_err(|e| format!("Cannot read {}: {}", file_name, e))?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(file, README_LIMIT + 1), &mut bytes).map_err(|e| format!("Cannot read {}: {}", file_name, e))?;
    let truncated = bytes.len() as u64 > README_LIMIT;
    bytes.truncate(README_LIMIT as usize);
    let lower = file_name.to_ascii_lowercase();
    Ok(Some(Readme {
        content: String::from_utf8_lossy(&bytes).into_owned(),
        markdown: lower.ends_with(".md") || lower.ends_with(".markdown"),
        file_name,
        truncated,
    }))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CodeWorkspace {
    /// The file name without `.code-workspace`.
    pub name: String,
    /// Folders that are Git repositories.
    pub repos: Vec<CodeWorkspaceFolder>,
    /// Folders listed in the file that are missing or not Git repositories.
    pub skipped: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CodeWorkspaceFolder {
    pub name: String,
    pub path: String,
}

/// JSON with `//` and `/* */` comments and trailing commas, the dialect of `.code-workspace`.
fn strip_jsonc(src: &str) -> String {
    let chars: Vec<char> = src.chars().collect();
    let mut out: Vec<char> = Vec::with_capacity(chars.len());
    let (mut i, mut in_str) = (0, false);
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if c == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 1;
            } else if c == '"' {
                in_str = false;
            }
        } else if c == '"' {
            in_str = true;
            out.push(c);
        } else if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        } else if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        } else {
            out.push(c);
        }
        i += 1;
    }
    let mut cleaned = String::with_capacity(out.len());
    let mut in_str = false;
    let mut i = 0;
    while i < out.len() {
        let c = out[i];
        if in_str {
            cleaned.push(c);
            if c == '\\' && i + 1 < out.len() {
                cleaned.push(out[i + 1]);
                i += 1;
            } else if c == '"' {
                in_str = false;
            }
        } else if c == ',' && matches!(out[i + 1..].iter().find(|n| !n.is_whitespace()), Some('}') | Some(']')) {
            // A trailing comma: dropped.
        } else {
            if c == '"' {
                in_str = true;
            }
            cleaned.push(c);
        }
        i += 1;
    }
    cleaned
}

/// A path on another machine (UNC, verbatim or device path): probing it would contact the server.
fn is_network_path(path: &str) -> bool {
    path.starts_with("\\\\") || path.starts_with("//")
}

/// Lexically resolves `.` and `..` (the folder may not exist, so no canonicalize).
fn resolve(base: &Path, folder: &str) -> PathBuf {
    let raw = Path::new(folder);
    let joined = if raw.is_absolute() { raw.to_path_buf() } else { base.join(raw) };
    let mut out = PathBuf::new();
    for c in joined.components() {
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

/// The repositories of a `.code-workspace` file; relative folders are resolved from the file's
/// directory.
pub fn parse_code_workspace(file: &str) -> Result<CodeWorkspace, String> {
    let path = Path::new(file);
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if !file_name.to_ascii_lowercase().ends_with(WORKSPACE_EXT) {
        return Err("Choose a .code-workspace file".into());
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read {}: {}", file_name, e))?;
    if meta.len() > WORKSPACE_FILE_LIMIT {
        return Err(format!("{} is too large to be a workspace file", file_name));
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("Cannot read {}: {}", file_name, e))?;
    let value: serde_json::Value =
        serde_json::from_str(&strip_jsonc(text.trim_start_matches('\u{feff}'))).map_err(|e| format!("{} is not a valid workspace file: {}", file_name, e))?;
    let base = path.parent().unwrap_or_else(|| Path::new("."));
    let entries = value.get("folders").and_then(|f| f.as_array()).ok_or_else(|| format!("{} lists no folders", file_name))?;
    let (mut repos, mut skipped) = (Vec::new(), Vec::new());
    for entry in entries {
        let resolved = if let Some(p) = entry.get("path").and_then(|p| p.as_str()) {
            resolve(base, p)
        } else if let Some(uri) = entry.get("uri").and_then(|u| u.as_str()) {
            // `file://host/share` is a network location: only an empty host or `localhost` is local.
            let local = url::Url::parse(uri).ok().filter(|u| u.scheme() == "file" && u.host_str().map_or(true, |h| h.is_empty() || h.eq_ignore_ascii_case("localhost")));
            match local.and_then(|u| u.to_file_path().ok()) {
                Some(p) => p,
                None => {
                    skipped.push(uri.to_string());
                    continue;
                }
            }
        } else {
            continue;
        };
        let shown = resolved.to_string_lossy().into_owned();
        if is_network_path(&shown) {
            skipped.push(shown);
            continue;
        }
        if !resolved.is_dir() || git2::Repository::open(&resolved).is_err() {
            skipped.push(shown);
            continue;
        }
        let name = entry
            .get("name")
            .and_then(|n| n.as_str())
            .map(str::to_string)
            .or_else(|| resolved.file_name().map(|n| n.to_string_lossy().into_owned()))
            .unwrap_or_else(|| shown.clone());
        let path = crate::repo_manager::normalize_path(&shown);
        if !repos.iter().any(|r: &CodeWorkspaceFolder| r.path == path) {
            repos.push(CodeWorkspaceFolder { name, path });
        }
    }
    let name = file_name[..file_name.len() - WORKSPACE_EXT.len()].to_string();
    Ok(CodeWorkspace { name: if name.is_empty() { "Workspace".into() } else { name }, repos, skipped })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readme_prefers_markdown_and_ignores_case() {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        assert_eq!(read_readme(&p).unwrap(), None);
        std::fs::write(dir.path().join("README.txt"), "plain").unwrap();
        assert!(!read_readme(&p).unwrap().unwrap().markdown);
        std::fs::write(dir.path().join("Readme.MD"), "# Title").unwrap();
        let r = read_readme(&p).unwrap().unwrap();
        assert_eq!((r.file_name.as_str(), r.content.as_str(), r.markdown, r.truncated), ("Readme.MD", "# Title", true, false));
        assert!(read_readme("Z:/definitely/missing").is_err());
    }

    #[test]
    fn only_repository_roots_are_read() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("README.md"), "secret").unwrap();
        assert!(read_readme(&dir.path().to_string_lossy()).unwrap_err().contains("Not a Git repository"));
        git2::Repository::init(dir.path()).unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub").join("README.md"), "sub").unwrap();
        assert!(read_readme(&dir.path().join("sub").to_string_lossy()).is_err());
        assert!(read_readme(&dir.path().to_string_lossy()).unwrap().is_some());
    }

    #[cfg(unix)]
    #[test]
    fn readme_links_leaving_the_repository_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), "secret").unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret"), dir.path().join("README.md")).unwrap();
        assert_eq!(read_readme(&dir.path().to_string_lossy()).unwrap(), None);
        std::fs::write(dir.path().join("real.md"), "inside").unwrap();
        std::fs::remove_file(dir.path().join("README.md")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real.md"), dir.path().join("README.md")).unwrap();
        assert_eq!(read_readme(&dir.path().to_string_lossy()).unwrap().unwrap().content, "inside");
    }

    #[test]
    fn readme_is_cut_at_the_limit() {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join("README.md"), vec![b'a'; README_LIMIT as usize + 10]).unwrap();
        let r = read_readme(&dir.path().to_string_lossy()).unwrap().unwrap();
        assert!(r.truncated);
        assert_eq!(r.content.len() as u64, README_LIMIT);
    }

    #[test]
    fn jsonc_comments_and_trailing_commas_are_dropped() {
        let src = "{\n // c\n \"a\": \"x // not a comment, }\",\n /* b */ \"l\": [1, 2,],\n}";
        let v: serde_json::Value = serde_json::from_str(&strip_jsonc(src)).unwrap();
        assert_eq!(v["a"], "x // not a comment, }");
        assert_eq!(v["l"], serde_json::json!([1, 2]));
    }

    #[test]
    fn code_workspace_folders_are_resolved_from_the_file() {
        let root = tempfile::tempdir().unwrap();
        let ws = root.path().join("ws");
        std::fs::create_dir_all(ws.join("sub")).unwrap();
        for d in ["a", "b", "ws/app"] {
            std::fs::create_dir_all(root.path().join(d)).unwrap();
            git2::Repository::init(root.path().join(d)).unwrap();
        }
        std::fs::create_dir_all(root.path().join("plain")).unwrap();
        let file = ws.join("my-project.code-workspace");
        std::fs::write(
            &file,
            r#"{
              // folders
              "folders": [
                { "path": "app" },
                { "path": "../a", "name": "Alpha" },
                { "path": "../plain" },
                { "path": "./sub/../../b/" },
                { "path": "../a" },
                { "path": "../missing" },
                { "path": "//server/share/repo" },
                { "uri": "file://server/share/repo" },
                { "uri": "file://localhost/nope" },
              ],
              "settings": {}
            }"#,
        )
        .unwrap();
        let w = parse_code_workspace(&file.to_string_lossy()).unwrap();
        assert_eq!(w.name, "my-project");
        let names: Vec<&str> = w.repos.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["app", "Alpha", "b"]);
        assert_eq!(w.skipped.len(), 5);
        assert!(w.skipped.iter().any(|s| s.contains("server")), "{:?}", w.skipped);
        assert!(w.repos[0].path.replace('\\', "/").ends_with("/ws/app"));
        assert!(parse_code_workspace(&root.path().join("x.json").to_string_lossy()).is_err());
    }
}
