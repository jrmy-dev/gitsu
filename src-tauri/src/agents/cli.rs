//! Coding agent command-line tools Gitsu can start in a terminal session, found on PATH.
//!
//! Detection uses Gitsu's own PATH, which can differ from the one of the user's shell (a tool
//! installed after Gitsu started, or added to PATH by a shell profile): an agent that is not
//! detected can still be started as a custom command.

use serde::Serialize;
use std::path::{Path, PathBuf};

/// Known agents: (id, display name, program).
pub const KNOWN_AGENTS: &[(&str, &str, &str)] = &[
    ("claude", "Claude Code", "claude"),
    ("codex", "Codex", "codex"),
    ("gemini", "Gemini CLI", "gemini"),
    ("opencode", "OpenCode", "opencode"),
    ("copilot", "GitHub Copilot CLI", "copilot"),
    ("cursor", "Cursor Agent", "cursor-agent"),
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AgentCli {
    pub id: String,
    pub name: String,
    pub program: String,
    /// Where it was found; None when not on PATH.
    pub path: Option<String>,
}

/// File extensions tried for a bare program name: `PATHEXT` on Windows (npm installs
/// `claude.cmd`), none elsewhere.
pub fn executable_extensions(pathext: Option<&str>, windows: bool) -> Vec<String> {
    if !windows {
        return vec![String::new()];
    }
    let list = pathext.filter(|p| !p.trim().is_empty()).unwrap_or(".COM;.EXE;.BAT;.CMD");
    list.split(';').map(|e| e.trim().to_ascii_lowercase()).filter(|e| e.starts_with('.')).collect()
}

/// The first `program` + extension that is a file in one of `dirs`. Relative entries (`.`,
/// `node_modules/.bin`) are skipped: they would resolve inside whatever folder is current,
/// e.g. a checkout planting its own `claude.cmd`.
pub fn find_program(program: &str, dirs: &[PathBuf], extensions: &[String]) -> Option<PathBuf> {
    for dir in dirs.iter().filter(|d| d.is_absolute()) {
        for ext in extensions {
            let candidate = dir.join(format!("{program}{ext}"));
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else { return false };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Every known agent with where it is installed.
pub fn detect_in(dirs: &[PathBuf], extensions: &[String]) -> Vec<AgentCli> {
    KNOWN_AGENTS
        .iter()
        .map(|(id, name, program)| AgentCli {
            id: id.to_string(),
            name: name.to_string(),
            program: program.to_string(),
            path: find_program(program, dirs, extensions).map(|p| p.to_string_lossy().into_owned()),
        })
        .collect()
}

pub fn detect() -> Vec<AgentCli> {
    let dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    let pathext = std::env::var("PATHEXT").ok();
    detect_in(&dirs, &executable_extensions(pathext.as_deref(), cfg!(windows)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_extensions_come_from_pathext() {
        assert_eq!(executable_extensions(Some(".EXE;.CMD;;junk"), true), vec![".exe", ".cmd"]);
        assert_eq!(executable_extensions(None, true), vec![".com", ".exe", ".bat", ".cmd"]);
        assert_eq!(executable_extensions(Some(".EXE"), false), vec![""]);
    }

    #[test]
    fn agents_are_found_in_path_order() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let make = |dir: &Path, name: &str| {
            let p = dir.join(name);
            std::fs::write(&p, "#!/bin/sh\n").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            p
        };
        let exts = vec![".cmd".to_string(), String::new()];
        let first = make(b.path(), "claude.cmd");
        make(b.path(), "codex");
        std::fs::create_dir(a.path().join("gemini")).unwrap(); // a folder, not a program
        let dirs = vec![a.path().to_path_buf(), b.path().to_path_buf()];
        let found = detect_in(&dirs, &exts);
        assert_eq!(found.len(), KNOWN_AGENTS.len());
        let path_of = |id: &str| found.iter().find(|f| f.id == id).unwrap().path.clone();
        assert_eq!(path_of("claude"), Some(first.to_string_lossy().into_owned()));
        assert!(path_of("codex").is_some());
        assert_eq!(path_of("gemini"), None);
        assert_eq!(found.iter().find(|f| f.id == "cursor").unwrap().program, "cursor-agent");
    }

    #[test]
    fn relative_path_entries_are_ignored() {
        // A program reachable through a relative entry from the current folder (the crate
        // folder under `cargo test`).
        let rel = PathBuf::from("target").join(format!("gitsu-path-test-{}", std::process::id()));
        std::fs::create_dir_all(&rel).unwrap();
        let program = rel.join("claude");
        std::fs::write(&program, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let exts = vec![String::new()];
        let relative_hit = find_program("claude", std::slice::from_ref(&rel), &exts);
        let absolute_hit = find_program("claude", &[std::fs::canonicalize(&rel).unwrap()], &exts);
        std::fs::remove_dir_all(&rel).unwrap();
        assert_eq!(relative_hit, None);
        assert!(absolute_hit.is_some());
    }
}
