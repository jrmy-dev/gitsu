//! Coding agent command-line tools Gitsu can start in a terminal session, found on PATH.
//!
//! Detection uses Gitsu's own PATH, which can differ from the one of the user's shell (a folder
//! added to PATH by a shell profile, or on macOS / Linux by an installer after Gitsu started): an
//! agent that is not detected can still be started as a custom command. On Windows the current
//! user and machine PATH from the registry are searched too, since installers only change those.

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
    let dirs = process_path_dirs();
    #[cfg(windows)]
    let dirs = merge_path_dirs(dirs, &registry::path_values(), stored_var);
    let pathext = std::env::var("PATHEXT").ok();
    detect_in(&dirs, &executable_extensions(pathext.as_deref(), cfg!(windows)))
}

fn process_path_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default()
}

#[cfg(windows)]
fn stored_var(name: &str) -> Option<String> {
    stored_or_process_var(name, 2, &registry::variable, &|n| std::env::var(n).ok())
}

/// The PATH terminal sessions start with: the folders agents are detected in, so the programs an
/// agent or a setup command runs (node, pnpm...) are found too. portable-pty already gives Windows
/// terminals the stored Path, but expands its `%VAR%` with Gitsu's stale environment (leaving
/// `%PNPM_HOME%` literal when the variable was created after Gitsu started) and drops the folders
/// only Gitsu's PATH has. The stored order still comes first, like in a newly opened terminal, so
/// a folder the user removed or moved since Gitsu started does not win; relative entries are
/// dropped, as in detection, so a checkout cannot plant the programs its terminal runs.
#[cfg(windows)]
pub fn terminal_path() -> std::ffi::OsString {
    let stored = merge_path_dirs(Vec::new(), &registry::path_values(), stored_var);
    let dirs: Vec<PathBuf> = append_missing(stored, process_path_dirs()).into_iter().filter(|d| d.is_absolute()).collect();
    join_path_dirs(&dirs)
}

/// `dirs` followed by the folders of `more` it lacks.
#[cfg(any(windows, test))]
fn append_missing(mut dirs: Vec<PathBuf>, more: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen: std::collections::HashSet<String> = dirs.iter().map(|d| dir_key(&d.to_string_lossy())).collect();
    dirs.extend(more.into_iter().filter(|d| seen.insert(dir_key(&d.to_string_lossy()))));
    dirs
}

/// `dirs` as a Windows PATH value; a folder containing `;` is quoted, as Windows reads it.
#[cfg(any(windows, test))]
fn join_path_dirs(dirs: &[PathBuf]) -> std::ffi::OsString {
    let mut path = std::ffi::OsString::new();
    for dir in dirs.iter().filter(|d| !d.as_os_str().is_empty()) {
        if !path.is_empty() {
            path.push(";");
        }
        if dir.to_string_lossy().contains(';') {
            path.push("\"");
            path.push(dir);
            path.push("\"");
        } else {
            path.push(dir);
        }
    }
    path
}

/// Replaces each `%NAME%` with `lookup(NAME)`, keeping undefined references as written, like
/// Windows does when it builds PATH.
#[cfg(any(windows, test))]
fn expand_env_refs(value: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('%') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let name = &after[..end];
        match (!name.is_empty()).then(|| lookup(name)).flatten() {
            Some(v) => {
                out.push_str(&v);
                rest = &after[end + 1..];
            }
            None => {
                // The closing `%` may open the next reference (`%UNSET%%DEFINED%`).
                out.push('%');
                out.push_str(name);
                rest = &after[end..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The value of `name` for expanding a stored PATH: the stored (registry) one first, its own
/// references expanded, since a variable an installer created or changed after Gitsu started
/// (NVM_HOME, PNPM_HOME...) is only there; then Gitsu's environment, which also holds the ones
/// Windows sets per session (USERPROFILE, LOCALAPPDATA...).
#[cfg(any(windows, test))]
fn stored_or_process_var(
    name: &str,
    depth: u8,
    stored: &dyn Fn(&str) -> Option<String>,
    process: &dyn Fn(&str) -> Option<String>,
) -> Option<String> {
    match stored(name) {
        // Bounded so that variables referring to each other cannot loop.
        Some(v) if depth > 0 => Some(expand_env_refs(&v, |n| stored_or_process_var(n, depth - 1, stored, process))),
        Some(v) => Some(v),
        None => process(name),
    }
}

/// The process PATH followed by the folders of `extra` (`;`-separated PATH values, `%VAR%`
/// expanded) that it lacks. Windows compares folders without case or trailing separator.
#[cfg(any(windows, test))]
fn merge_path_dirs(process: Vec<PathBuf>, extra: &[String], lookup: impl Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let mut seen: std::collections::HashSet<String> = process.iter().map(|p| dir_key(&p.to_string_lossy())).collect();
    let mut dirs = process;
    for value in extra {
        for entry in expand_env_refs(value, &lookup).split(';') {
            let entry = entry.trim().trim_matches('"');
            if !entry.is_empty() && seen.insert(dir_key(entry)) {
                dirs.push(PathBuf::from(entry));
            }
        }
    }
    dirs
}

/// Windows compares folders without case or trailing separator.
#[cfg(any(windows, test))]
fn dir_key(dir: &str) -> String {
    dir.trim_end_matches(['\\', '/']).to_lowercase()
}

#[cfg(windows)]
mod registry {
    use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    const MACHINE: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    const USER: &str = "Environment";

    /// The machine then the user `Path` as stored now (the order Windows joins them in), skipping
    /// the ones that cannot be read.
    pub fn path_values() -> Vec<String> {
        [(HKEY_LOCAL_MACHINE, MACHINE), (HKEY_CURRENT_USER, USER)]
            .into_iter()
            .filter_map(|(root, key)| read_string(root, key, "Path"))
            .collect()
    }

    /// A variable as stored now, unexpanded; the user's value wins over the machine's, like Windows.
    pub fn variable(name: &str) -> Option<String> {
        read_string(HKEY_CURRENT_USER, USER, name).or_else(|| read_string(HKEY_LOCAL_MACHINE, MACHINE, name))
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// A REG_SZ / REG_EXPAND_SZ value, unexpanded: RegGetValueW would expand it with Gitsu's own
    /// environment too, but expanding in Rust keeps that step tested.
    fn read_string(root: HKEY, key: &str, name: &str) -> Option<String> {
        let (key, name) = (wide(key), wide(name));
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut buf: Vec<u16> = vec![0; 2048];
        // The value can grow between the size query and the read: retry a few times.
        for _ in 0..4 {
            let mut bytes = (buf.len() * 2) as u32;
            // SAFETY: both names are NUL-terminated and `bytes` is the size of `buf` in bytes.
            let status = unsafe {
                RegGetValueW(root, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut bytes)
            };
            match status {
                ERROR_SUCCESS => {
                    let len = (bytes as usize / 2).min(buf.len());
                    let value = &buf[..len];
                    let end = value.iter().position(|&c| c == 0).unwrap_or(value.len());
                    return Some(String::from_utf16_lossy(&value[..end]));
                }
                ERROR_MORE_DATA => buf.resize((bytes as usize).div_ceil(2) + 1, 0),
                _ => return None,
            }
        }
        None
    }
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
    fn env_references_are_expanded_like_windows() {
        let lookup = |name: &str| match name {
            "USERPROFILE" => Some(r"C:\Users\me".to_string()),
            "SystemRoot" => Some(r"C:\Windows".to_string()),
            _ => None,
        };
        assert_eq!(expand_env_refs(r"%USERPROFILE%\bin;%SystemRoot%\System32", lookup), r"C:\Users\me\bin;C:\Windows\System32");
        assert_eq!(expand_env_refs(r"%UNSET%\bin;100%", lookup), r"%UNSET%\bin;100%");
        assert_eq!(expand_env_refs(r"%UNSET%%USERPROFILE%;%%", lookup), r"%UNSET%C:\Users\me;%%");
    }

    #[test]
    fn stored_variables_win_over_the_process_environment_and_are_expanded() {
        let stored = |name: &str| match name {
            "NVM_HOME" => Some(r"%APPDATA%\nvm".to_string()),
            "PNPM_HOME" => Some(r"%NVM_HOME%\pnpm".to_string()),
            "LOOP_A" => Some("%LOOP_B%".to_string()),
            "LOOP_B" => Some("%LOOP_A%".to_string()),
            _ => None,
        };
        let process = |name: &str| match name {
            "APPDATA" => Some(r"C:\Users\me\AppData\Roaming".to_string()),
            "NVM_HOME" => Some(r"C:\old\nvm".to_string()),
            _ => None,
        };
        let var = |name: &str| stored_or_process_var(name, 2, &stored, &process);
        assert_eq!(var("NVM_HOME").as_deref(), Some(r"C:\Users\me\AppData\Roaming\nvm"));
        assert_eq!(var("PNPM_HOME").as_deref(), Some(r"C:\Users\me\AppData\Roaming\nvm\pnpm"));
        assert_eq!(var("APPDATA").as_deref(), Some(r"C:\Users\me\AppData\Roaming"));
        assert_eq!(var("UNSET"), None);
        assert!(var("LOOP_A").is_some());
    }

    #[test]
    fn registry_path_is_merged_after_the_process_path_without_duplicates() {
        let lookup = |name: &str| (name == "LOCALAPPDATA").then(|| r"C:\Users\me\AppData\Local".to_string());
        let process = vec![PathBuf::from(r"C:\Windows\System32"), PathBuf::from(r"C:\Tools\")];
        let extra = vec![
            r"c:\windows\system32;C:\Tools;;C:\New\bin".to_string(),
            r#"%LOCALAPPDATA%\Programs\codex; "C:\Quoted" ;C:\new\bin\"#.to_string(),
        ];
        let merged = merge_path_dirs(process, &extra, lookup);
        let expected: Vec<PathBuf> = [r"C:\Windows\System32", r"C:\Tools\", r"C:\New\bin", r"C:\Users\me\AppData\Local\Programs\codex", r"C:\Quoted"]
            .iter()
            .map(PathBuf::from)
            .collect();
        assert_eq!(merged, expected);
    }

    #[test]
    fn terminal_path_is_the_stored_path_then_gitsus_own_folders_joined() {
        let lookup = |name: &str| (name == "PNPM_HOME").then(|| r"C:\Users\me\AppData\Local\pnpm".to_string());
        let stored = merge_path_dirs(Vec::new(), &[r"C:\Windows\System32;%PNPM_HOME%".to_string()], lookup);
        let process = vec![PathBuf::from(r"c:\windows\system32\"), PathBuf::new(), PathBuf::from(r"C:\Odd;Name")];
        let merged = append_missing(stored, process);
        let joined = join_path_dirs(&merged);
        assert_eq!(joined, r#"C:\Windows\System32;C:\Users\me\AppData\Local\pnpm;"C:\Odd;Name""#);
        // What the terminal's programs will read back.
        #[cfg(windows)]
        assert_eq!(
            std::env::split_paths(&joined).collect::<Vec<_>>(),
            merged.into_iter().filter(|d| !d.as_os_str().is_empty()).collect::<Vec<_>>()
        );
        assert_eq!(join_path_dirs(&[]), "");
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
