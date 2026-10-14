//! External tools: editors, terminals, diff and merge tools. Known tools are detected on `PATH`
//! and in their usual install folders (JetBrains IDEs through the Toolbox scripts folder); a
//! custom command is a template with `$REPO`, `$FILE`, `$LINE`, `$LOCAL`, `$REMOTE`, `$BASE` and
//! `$MERGED` placeholders. Commands are split into arguments here and run without a shell, so a
//! path with spaces or quotes stays one argument and is never interpreted.

pub mod run;

use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// A detected tool the settings can pick.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ToolInfo {
    pub id: String,
    pub name: String,
    /// Resolved executable.
    pub program: String,
}

/// Everything the Tools settings show.
#[derive(Debug, Clone, Serialize)]
pub struct DetectedTools {
    pub editors: Vec<ToolInfo>,
    pub terminals: Vec<ToolInfo>,
    /// Diff / merge tools Git knows by name (`git difftool --tool=<id>`).
    pub diff_tools: Vec<ToolInfo>,
    /// `diff.tool` / `merge.tool` of the global Git config.
    pub git_diff_tool: Option<String>,
    pub git_merge_tool: Option<String>,
}

// ── Command templates ────────────────────────────────────────────────────────

/// Splits a command line into arguments: whitespace separates, `"…"` and `'…'` group (quotes
/// removed), `\"` is a quote inside double quotes; any other backslash is kept (Windows paths).
pub fn split_command(text: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_arg = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                in_arg = true;
                loop {
                    match chars.next() {
                        Some('\\') if chars.peek() == Some(&'"') => {
                            cur.push('"');
                            chars.next();
                        }
                        Some('"') => break,
                        Some(ch) => cur.push(ch),
                        None => return Err("Unterminated \" in the command".to_string()),
                    }
                }
            }
            '\'' => {
                in_arg = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(ch) => cur.push(ch),
                        None => return Err("Unterminated ' in the command".to_string()),
                    }
                }
            }
            c if c.is_whitespace() => {
                if in_arg {
                    args.push(std::mem::take(&mut cur));
                    in_arg = false;
                }
            }
            c => {
                in_arg = true;
                cur.push(c);
            }
        }
    }
    if in_arg {
        args.push(cur);
    }
    Ok(args)
}

/// Values of the placeholders of one launch.
#[derive(Debug, Clone, Default)]
pub struct Vars {
    pub repo: String,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub local: Option<String>,
    pub remote: Option<String>,
    pub base: Option<String>,
    pub merged: Option<String>,
}

/// Replaces the placeholders inside one argument (after splitting, so a value never adds
/// arguments). `$FILE` falls back to the repository, `$LINE` to 1.
pub fn substitute(arg: &str, vars: &Vars) -> String {
    let line = vars.line.unwrap_or(1).to_string();
    let file = vars.file.clone().unwrap_or_else(|| vars.repo.clone());
    let pairs: [(&str, &str); 7] = [
        ("$REPO", &vars.repo),
        ("$FILE", &file),
        ("$LINE", &line),
        ("$LOCAL", vars.local.as_deref().unwrap_or("")),
        ("$REMOTE", vars.remote.as_deref().unwrap_or("")),
        ("$BASE", vars.base.as_deref().unwrap_or("")),
        ("$MERGED", vars.merged.as_deref().unwrap_or("")),
    ];
    let mut out = String::with_capacity(arg.len());
    let mut rest = arg;
    'outer: while !rest.is_empty() {
        if rest.starts_with('$') {
            for (name, value) in &pairs {
                if let Some(after) = rest.strip_prefix(name) {
                    out.push_str(value);
                    rest = after;
                    continue 'outer;
                }
            }
        }
        let ch = rest.chars().next().expect("not empty");
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out
}

/// A program and its arguments, ready to run without a shell.
#[derive(Debug, Clone, PartialEq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
}

/// Builds a launch from a custom command template.
pub fn from_template(template: &str, vars: &Vars) -> Result<Launch, String> {
    let parts = split_command(template)?;
    let (program, args) = parts.split_first().ok_or("The command is empty")?;
    Ok(Launch { program: substitute(program, vars), args: args.iter().map(|a| substitute(a, vars)).collect() })
}

/// Builds a launch from a known program and argument template.
pub fn from_args(program: &str, args: &[&str], vars: &Vars) -> Launch {
    Launch { program: program.to_string(), args: args.iter().map(|a| substitute(a, vars)).collect() }
}

// ── Finding programs ─────────────────────────────────────────────────────────

/// Where to look for programs: `PATH` folders and, on Windows, the `PATHEXT` extensions.
#[derive(Debug, Clone)]
pub struct SearchPath {
    pub dirs: Vec<PathBuf>,
    pub exts: Vec<String>,
}

impl SearchPath {
    pub fn from_env() -> Self {
        let dirs = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
        let exts = if cfg!(windows) {
            std::env::var("PATHEXT")
                .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string())
                .split(';')
                .filter(|e| !e.is_empty())
                .map(|e| e.to_ascii_lowercase())
                .collect()
        } else {
            Vec::new()
        };
        SearchPath { dirs, exts }
    }

    /// The first `name` (or `name` + an extension) that is a file in a `PATH` folder.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        let has_ext = Path::new(name).extension().is_some();
        for dir in &self.dirs {
            if !has_ext || self.exts.is_empty() {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
            for ext in &self.exts {
                let p = dir.join(format!("{}{}", name, ext));
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }
}

/// The program to run for `name`: unchanged when it is a path, else found on `PATH` (the name
/// itself when not found, so the error names it).
pub fn resolve_program(name: &str, search: &SearchPath) -> String {
    if name.contains('/') || name.contains('\\') {
        return name.to_string();
    }
    search.find(name).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| name.to_string())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Usual install locations of a tool, from environment folders (`%LOCALAPPDATA%`,
/// `%ProgramFiles%`…) or absolute paths, for the current platform.
fn known_locations(candidates: &[(&str, &str)]) -> Vec<PathBuf> {
    candidates
        .iter()
        .filter_map(|(base, rel)| match *base {
            "" => Some(PathBuf::from(rel)),
            "~" => dirs::home_dir().map(|h| h.join(rel)),
            var => env_dir(var).map(|d| d.join(rel)),
        })
        .collect()
}

/// The first of `names` on `PATH`, else the first existing known location.
fn locate(names: &[&str], known: &[(&str, &str)], search: &SearchPath) -> Option<PathBuf> {
    names
        .iter()
        .find_map(|n| search.find(n))
        .or_else(|| known_locations(known).into_iter().find(|p| p.is_file()))
}

// ── Editors ──────────────────────────────────────────────────────────────────

struct EditorDef {
    id: &'static str,
    name: &'static str,
    names: &'static [&'static str],
    known: &'static [(&'static str, &'static str)],
    file_args: &'static [&'static str],
    repo_args: &'static [&'static str],
}

const VSCODE_FILE: &[&str] = &["--goto", "$FILE:$LINE"];
const REPO_ONLY: &[&str] = &["$REPO"];

#[cfg(windows)]
const EDITORS: &[EditorDef] = &[
    EditorDef { id: "vscode", name: "Visual Studio Code", names: &["code"], known: &[("LOCALAPPDATA", r"Programs\Microsoft VS Code\Code.exe"), ("ProgramFiles", r"Microsoft VS Code\Code.exe")], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "cursor", name: "Cursor", names: &["cursor"], known: &[("LOCALAPPDATA", r"Programs\cursor\Cursor.exe")], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "vscodium", name: "VSCodium", names: &["codium"], known: &[("LOCALAPPDATA", r"Programs\VSCodium\VSCodium.exe"), ("ProgramFiles", r"VSCodium\VSCodium.exe")], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "sublime", name: "Sublime Text", names: &["subl"], known: &[("ProgramFiles", r"Sublime Text\subl.exe"), ("ProgramFiles", r"Sublime Text 3\subl.exe")], file_args: &["$FILE:$LINE"], repo_args: REPO_ONLY },
    EditorDef { id: "notepadpp", name: "Notepad++", names: &["notepad++"], known: &[("ProgramFiles", r"Notepad++\notepad++.exe"), ("ProgramFiles(x86)", r"Notepad++\notepad++.exe")], file_args: &["-n$LINE", "$FILE"], repo_args: &["-openFoldersAsWorkspace", "$REPO"] },
    EditorDef { id: "zed", name: "Zed", names: &["zed"], known: &[("LOCALAPPDATA", r"Programs\Zed\Zed.exe")], file_args: &["$FILE:$LINE"], repo_args: REPO_ONLY },
];

#[cfg(target_os = "macos")]
const EDITORS: &[EditorDef] = &[
    EditorDef { id: "vscode", name: "Visual Studio Code", names: &["code"], known: &[("", "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code")], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "cursor", name: "Cursor", names: &["cursor"], known: &[("", "/Applications/Cursor.app/Contents/Resources/app/bin/cursor")], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "vscodium", name: "VSCodium", names: &["codium"], known: &[("", "/Applications/VSCodium.app/Contents/Resources/app/bin/codium")], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "sublime", name: "Sublime Text", names: &["subl"], known: &[("", "/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl")], file_args: &["$FILE:$LINE"], repo_args: REPO_ONLY },
    EditorDef { id: "zed", name: "Zed", names: &["zed"], known: &[("", "/Applications/Zed.app/Contents/MacOS/cli")], file_args: &["$FILE:$LINE"], repo_args: REPO_ONLY },
];

#[cfg(not(any(windows, target_os = "macos")))]
const EDITORS: &[EditorDef] = &[
    EditorDef { id: "vscode", name: "Visual Studio Code", names: &["code"], known: &[], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "cursor", name: "Cursor", names: &["cursor"], known: &[], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "vscodium", name: "VSCodium", names: &["codium"], known: &[], file_args: VSCODE_FILE, repo_args: REPO_ONLY },
    EditorDef { id: "sublime", name: "Sublime Text", names: &["subl"], known: &[], file_args: &["$FILE:$LINE"], repo_args: REPO_ONLY },
    EditorDef { id: "zed", name: "Zed", names: &["zed", "zeditor"], known: &[], file_args: &["$FILE:$LINE"], repo_args: REPO_ONLY },
];

/// JetBrains launchers: Toolbox script names (and `PATH` names) with their product.
const JETBRAINS: &[(&str, &str)] = &[
    ("idea", "IntelliJ IDEA"),
    ("webstorm", "WebStorm"),
    ("pycharm", "PyCharm"),
    ("phpstorm", "PhpStorm"),
    ("goland", "GoLand"),
    ("rider", "Rider"),
    ("clion", "CLion"),
    ("rubymine", "RubyMine"),
    ("rustrover", "RustRover"),
    ("datagrip", "DataGrip"),
    ("fleet", "Fleet"),
    ("studio", "Android Studio"),
];
const JETBRAINS_FILE: &[&str] = &["--line", "$LINE", "$FILE"];

/// Folder where JetBrains Toolbox writes its shell scripts.
fn toolbox_scripts_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        env_dir("LOCALAPPDATA").map(|d| d.join(r"JetBrains\Toolbox\scripts"))
    } else if cfg!(target_os = "macos") {
        dirs::home_dir().map(|h| h.join("Library/Application Support/JetBrains/Toolbox/scripts"))
    } else {
        dirs::home_dir().map(|h| h.join(".local/share/JetBrains/Toolbox/scripts"))
    }
}

/// JetBrains IDEs: Toolbox scripts first (any IDE in `scripts_dir`), then launchers on `PATH`.
pub fn detect_jetbrains(scripts_dir: Option<&Path>, search: &SearchPath) -> Vec<ToolInfo> {
    let mut out: Vec<ToolInfo> = Vec::new();
    for (script, product) in JETBRAINS {
        let from_toolbox = scripts_dir.and_then(|d| {
            let candidates = if cfg!(windows) { vec![d.join(format!("{}.cmd", script))] } else { vec![d.join(script)] };
            candidates.into_iter().find(|p| p.is_file())
        });
        if let Some(p) = from_toolbox.or_else(|| search.find(script)) {
            out.push(ToolInfo { id: format!("jetbrains:{}", script), name: product.to_string(), program: p.to_string_lossy().into_owned() });
        }
    }
    out
}

pub fn detect_editors(search: &SearchPath) -> Vec<ToolInfo> {
    let mut out: Vec<ToolInfo> = EDITORS
        .iter()
        .filter_map(|e| {
            locate(e.names, e.known, search)
                .map(|p| ToolInfo { id: e.id.to_string(), name: e.name.to_string(), program: p.to_string_lossy().into_owned() })
        })
        .collect();
    out.extend(detect_jetbrains(toolbox_scripts_dir().as_deref(), search));
    out
}

/// The launch opening `file` (at `line`) or, without a file, the repository in editor `id`.
pub fn editor_launch(id: &str, program: &str, vars: &Vars) -> Launch {
    let (file_args, repo_args) = if id.starts_with("jetbrains:") {
        (JETBRAINS_FILE, REPO_ONLY)
    } else {
        EDITORS.iter().find(|e| e.id == id).map(|e| (e.file_args, e.repo_args)).unwrap_or((&["$FILE"][..], REPO_ONLY))
    };
    from_args(program, if vars.file.is_some() { file_args } else { repo_args }, vars)
}

// ── Terminals ────────────────────────────────────────────────────────────────

struct TerminalDef {
    id: &'static str,
    name: &'static str,
    names: &'static [&'static str],
    known: &'static [(&'static str, &'static str)],
    args: &'static [&'static str],
    /// Console program: needs its own console window (Windows) and starts in `$REPO`.
    console: bool,
}

#[cfg(windows)]
const TERMINALS: &[TerminalDef] = &[
    TerminalDef { id: "wt", name: "Windows Terminal", names: &["wt"], known: &[("LOCALAPPDATA", r"Microsoft\WindowsApps\wt.exe")], args: &["-d", "$REPO"], console: false },
    TerminalDef { id: "pwsh", name: "PowerShell 7", names: &["pwsh"], known: &[("ProgramFiles", r"PowerShell\7\pwsh.exe")], args: &["-NoExit"], console: true },
    TerminalDef { id: "powershell", name: "Windows PowerShell", names: &["powershell"], known: &[("SystemRoot", r"System32\WindowsPowerShell\v1.0\powershell.exe")], args: &["-NoExit"], console: true },
    TerminalDef { id: "cmd", name: "Command Prompt", names: &["cmd"], known: &[("SystemRoot", r"System32\cmd.exe")], args: &["/K"], console: true },
    TerminalDef { id: "gitbash", name: "Git Bash", names: &[], known: &[("ProgramFiles", r"Git\git-bash.exe"), ("LOCALAPPDATA", r"Programs\Git\git-bash.exe")], args: &["--cd=$REPO"], console: false },
];

#[cfg(target_os = "macos")]
const TERMINALS: &[TerminalDef] = &[
    TerminalDef { id: "terminal", name: "Terminal", names: &[], known: &[("", "/usr/bin/open")], args: &["-a", "Terminal", "$REPO"], console: false },
    TerminalDef { id: "iterm", name: "iTerm", names: &[], known: &[("", "/Applications/iTerm.app/Contents/MacOS/iTerm2")], args: &["-a", "iTerm", "$REPO"], console: false },
];

#[cfg(not(any(windows, target_os = "macos")))]
const TERMINALS: &[TerminalDef] = &[
    TerminalDef { id: "x-terminal-emulator", name: "Default terminal", names: &["x-terminal-emulator"], known: &[], args: &[], console: true },
    TerminalDef { id: "gnome-terminal", name: "GNOME Terminal", names: &["gnome-terminal"], known: &[], args: &["--working-directory=$REPO"], console: false },
    TerminalDef { id: "konsole", name: "Konsole", names: &["konsole"], known: &[], args: &["--workdir", "$REPO"], console: false },
    TerminalDef { id: "xfce4-terminal", name: "Xfce Terminal", names: &["xfce4-terminal"], known: &[], args: &["--working-directory=$REPO"], console: false },
    TerminalDef { id: "kitty", name: "kitty", names: &["kitty"], known: &[], args: &["--directory", "$REPO"], console: false },
    TerminalDef { id: "alacritty", name: "Alacritty", names: &["alacritty"], known: &[], args: &["--working-directory", "$REPO"], console: false },
];

pub fn detect_terminals(search: &SearchPath) -> Vec<ToolInfo> {
    TERMINALS
        .iter()
        .filter_map(|t| {
            let found = locate(t.names, t.known, search)?;
            // macOS terminals run through `open -a`; the app bundle only proves it is installed.
            let program = if cfg!(target_os = "macos") { "/usr/bin/open".to_string() } else { found.to_string_lossy().into_owned() };
            Some(ToolInfo { id: t.id.to_string(), name: t.name.to_string(), program })
        })
        .collect()
}

/// The launch of terminal `id` and whether it needs a console window of its own.
pub fn terminal_launch(id: &str, program: &str, vars: &Vars) -> (Launch, bool) {
    match TERMINALS.iter().find(|t| t.id == id) {
        Some(t) => (escape_for_windows_terminal(from_args(program, t.args, vars)), t.console),
        None => (escape_for_windows_terminal(from_args(program, &[], vars)), true),
    }
}

/// Windows Terminal (`wt`) splits its command line on `;` into subcommands, even inside quotes:
/// a folder named `x;calc` would run `calc`. `\;` is its escape for a literal semicolon.
pub fn escape_for_windows_terminal(launch: Launch) -> Launch {
    let stem = Path::new(&launch.program).file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase());
    if stem.as_deref() != Some("wt") {
        return launch;
    }
    Launch { args: launch.args.into_iter().map(|a| a.replace(';', "\\;")).collect(), ..launch }
}

// ── Diff and merge tools ─────────────────────────────────────────────────────

struct DiffToolDef {
    /// Git's tool name (`git difftool --tool=<id>`).
    id: &'static str,
    name: &'static str,
    names: &'static [&'static str],
    known: &'static [(&'static str, &'static str)],
}

#[cfg(windows)]
const DIFF_TOOLS: &[DiffToolDef] = &[
    DiffToolDef { id: "vscode", name: "Visual Studio Code", names: &["code"], known: &[("LOCALAPPDATA", r"Programs\Microsoft VS Code\bin\code.cmd"), ("ProgramFiles", r"Microsoft VS Code\bin\code.cmd")] },
    DiffToolDef { id: "bc", name: "Beyond Compare", names: &["bcomp", "BComp"], known: &[("ProgramFiles", r"Beyond Compare 5\BComp.exe"), ("ProgramFiles", r"Beyond Compare 4\BComp.exe")] },
    DiffToolDef { id: "meld", name: "Meld", names: &["meld"], known: &[("ProgramFiles", r"Meld\Meld.exe"), ("ProgramFiles(x86)", r"Meld\Meld.exe"), ("LOCALAPPDATA", r"Programs\Meld\Meld.exe")] },
    DiffToolDef { id: "kdiff3", name: "KDiff3", names: &["kdiff3"], known: &[("ProgramFiles", r"KDiff3\kdiff3.exe"), ("ProgramFiles", r"KDiff3\bin\kdiff3.exe")] },
    DiffToolDef { id: "winmerge", name: "WinMerge", names: &["WinMergeU"], known: &[("ProgramFiles", r"WinMerge\WinMergeU.exe"), ("LOCALAPPDATA", r"Programs\WinMerge\WinMergeU.exe")] },
    DiffToolDef { id: "p4merge", name: "P4Merge", names: &["p4merge"], known: &[("ProgramFiles", r"Perforce\p4merge.exe")] },
    DiffToolDef { id: "araxis", name: "Araxis Merge", names: &[], known: &[("ProgramFiles", r"Araxis\Araxis Merge\Compare.exe")] },
];

#[cfg(target_os = "macos")]
const DIFF_TOOLS: &[DiffToolDef] = &[
    DiffToolDef { id: "vscode", name: "Visual Studio Code", names: &["code"], known: &[("", "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code")] },
    DiffToolDef { id: "bc", name: "Beyond Compare", names: &["bcomp"], known: &[("", "/Applications/Beyond Compare.app/Contents/MacOS/bcomp")] },
    DiffToolDef { id: "meld", name: "Meld", names: &["meld"], known: &[] },
    DiffToolDef { id: "kdiff3", name: "KDiff3", names: &["kdiff3"], known: &[("", "/Applications/kdiff3.app/Contents/MacOS/kdiff3")] },
    DiffToolDef { id: "p4merge", name: "P4Merge", names: &["p4merge"], known: &[("", "/Applications/p4merge.app/Contents/MacOS/p4merge")] },
    DiffToolDef { id: "araxis", name: "Araxis Merge", names: &[], known: &[("", "/Applications/Araxis Merge.app/Contents/Utilities/compare")] },
];

#[cfg(not(any(windows, target_os = "macos")))]
const DIFF_TOOLS: &[DiffToolDef] = &[
    DiffToolDef { id: "vscode", name: "Visual Studio Code", names: &["code"], known: &[] },
    DiffToolDef { id: "bc", name: "Beyond Compare", names: &["bcompare", "bcomp"], known: &[] },
    DiffToolDef { id: "meld", name: "Meld", names: &["meld"], known: &[] },
    DiffToolDef { id: "kdiff3", name: "KDiff3", names: &["kdiff3"], known: &[] },
    DiffToolDef { id: "p4merge", name: "P4Merge", names: &["p4merge"], known: &[] },
];

pub fn detect_diff_tools(search: &SearchPath) -> Vec<ToolInfo> {
    DIFF_TOOLS
        .iter()
        .filter_map(|t| {
            locate(t.names, t.known, search)
                .map(|p| ToolInfo { id: t.id.to_string(), name: t.name.to_string(), program: p.to_string_lossy().into_owned() })
        })
        .collect()
}

/// Every tool group, plus the global `diff.tool` / `merge.tool`.
pub fn detect_all() -> DetectedTools {
    let search = SearchPath::from_env();
    let config = git2::Config::open_default().ok();
    let get = |k: &str| config.as_ref().and_then(|c| c.get_string(k).ok()).filter(|v| !v.trim().is_empty());
    DetectedTools {
        editors: detect_editors(&search),
        terminals: detect_terminals(&search),
        diff_tools: detect_diff_tools(&search),
        git_diff_tool: get("diff.tool"),
        git_merge_tool: get("merge.tool").or_else(|| get("diff.tool")),
    }
}

/// `(program, path given to git)` for a named diff tool: a tool found outside `PATH` is given to
/// Git through `difftool.<tool>.path` / `mergetool.<tool>.path`.
pub fn named_tool_path(id: &str, search: &SearchPath) -> Option<OsString> {
    let def = DIFF_TOOLS.iter().find(|t| t.id == id)?;
    if def.names.iter().any(|n| search.find(n).is_some()) {
        return None;
    }
    known_locations(def.known).into_iter().find(|p| p.is_file()).map(PathBuf::into_os_string)
}

/// True when `text` still has a conflict block (`<<<<<<<` … `>>>>>>>` at line starts).
pub fn has_conflict_markers(text: &str) -> bool {
    let mut open = false;
    for line in text.lines() {
        if line.starts_with("<<<<<<<") {
            open = true;
        } else if open && line.starts_with(">>>>>>>") {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_terminal_gets_semicolons_escaped() {
        let vars = Vars { repo: r"C:\repos\x;calc".into(), ..Default::default() };
        let wt = escape_for_windows_terminal(from_args(r"C:\Users\me\AppData\Local\Microsoft\WindowsApps\wt.exe", &["-d", "$REPO"], &vars));
        assert_eq!(wt.args, vec!["-d".to_string(), r"C:\repos\x\;calc".to_string()]);
        let custom = escape_for_windows_terminal(from_template("WT.EXE -d $REPO", &vars).unwrap());
        assert_eq!(custom.args[1], r"C:\repos\x\;calc");
        let other = escape_for_windows_terminal(from_args("pwsh", &["-wd", "$REPO"], &vars));
        assert_eq!(other.args[1], r"C:\repos\x;calc", "other programs get the folder as is");
        #[cfg(windows)]
        assert_eq!(terminal_launch("wt", "wt.exe", &vars).0.args, vec!["-d".to_string(), r"C:\repos\x\;calc".to_string()]);
    }

    #[test]
    fn splits_commands_like_a_shell_without_running_one() {
        assert_eq!(split_command(r#"code --goto "$FILE:$LINE""#).unwrap(), vec!["code", "--goto", "$FILE:$LINE"]);
        assert_eq!(
            split_command(r#""C:\Program Files\Tool\tool.exe" -a 'single quoted' "say \"hi\"""#).unwrap(),
            vec![r"C:\Program Files\Tool\tool.exe", "-a", "single quoted", r#"say "hi""#]
        );
        assert_eq!(split_command("  a   b\tc  ").unwrap(), vec!["a", "b", "c"]);
        assert_eq!(split_command(r#"x "" y"#).unwrap(), vec!["x", "", "y"]);
        assert_eq!(split_command("a;rm -rf /").unwrap(), vec!["a;rm", "-rf", "/"], "no shell operators");
        assert!(split_command(r#"a "unterminated"#).is_err());
        assert!(split_command("a 'unterminated").is_err());
        assert!(split_command("").unwrap().is_empty());
    }

    #[test]
    fn placeholders_stay_inside_their_argument() {
        let vars = Vars {
            repo: r"C:\My Repos\project".into(),
            file: Some(r"C:\My Repos\project\src\a b.ts".into()),
            line: Some(42),
            ..Default::default()
        };
        let l = from_template(r#"myedit --line=$LINE "$FILE" -w $REPO"#, &vars).unwrap();
        assert_eq!(l.program, "myedit");
        assert_eq!(l.args, vec!["--line=42", r"C:\My Repos\project\src\a b.ts", "-w", r"C:\My Repos\project"]);
        let no_file = Vars { repo: "/r".into(), ..Default::default() };
        assert_eq!(substitute("$FILE:$LINE", &no_file), "/r:1");
        assert_eq!(substitute("$UNKNOWN $$REPO", &no_file), "$UNKNOWN $/r");
        let merge = Vars { repo: "/r".into(), local: Some("/t/a.LOCAL".into()), remote: Some("/t/a.REMOTE".into()), base: Some("/t/a.BASE".into()), merged: Some("/r/a".into()), ..Default::default() };
        let l = from_template("tool $BASE $LOCAL $REMOTE -o $MERGED", &merge).unwrap();
        assert_eq!(l.args, vec!["/t/a.BASE", "/t/a.LOCAL", "/t/a.REMOTE", "-o", "/r/a"]);
        assert!(from_template("   ", &merge).is_err());
    }

    #[test]
    fn editor_arguments_for_files_and_repositories() {
        let file = Vars { repo: "/r".into(), file: Some("/r/x.rs".into()), line: Some(7), ..Default::default() };
        let repo = Vars { repo: "/r".into(), ..Default::default() };
        assert_eq!(editor_launch("vscode", "code", &file).args, vec!["--goto", "/r/x.rs:7"]);
        assert_eq!(editor_launch("vscode", "code", &repo).args, vec!["/r"]);
        assert_eq!(editor_launch("jetbrains:idea", "idea", &file).args, vec!["--line", "7", "/r/x.rs"]);
        assert_eq!(editor_launch("unknown", "ed", &file).args, vec!["/r/x.rs"]);
    }

    fn touch(p: &Path) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "").unwrap();
    }

    #[test]
    fn finds_programs_on_path_with_extensions() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        let exe = if cfg!(windows) { "subl.exe" } else { "subl" };
        touch(&bin.join(exe));
        let search = SearchPath { dirs: vec![dir.path().join("missing"), bin.clone()], exts: if cfg!(windows) { vec![".exe".into(), ".cmd".into()] } else { vec![] } };
        assert_eq!(search.find("subl"), Some(bin.join(exe)));
        assert_eq!(search.find("nope"), None);
        assert_eq!(resolve_program("subl", &search), bin.join(exe).to_string_lossy());
        assert_eq!(resolve_program("nope", &search), "nope");
        assert_eq!(resolve_program("/opt/x/tool", &search), "/opt/x/tool");
    }

    #[test]
    fn jetbrains_ides_come_from_toolbox_scripts() {
        let dir = tempfile::tempdir().unwrap();
        let scripts = dir.path().join("scripts");
        let name = |s: &str| if cfg!(windows) { format!("{}.cmd", s) } else { s.to_string() };
        touch(&scripts.join(name("webstorm")));
        touch(&scripts.join(name("rider")));
        touch(&scripts.join("notes.txt"));
        let found = detect_jetbrains(Some(&scripts), &SearchPath { dirs: vec![], exts: vec![] });
        let ids: Vec<&str> = found.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["jetbrains:webstorm", "jetbrains:rider"]);
        assert_eq!(found[0].name, "WebStorm");
        assert!(detect_jetbrains(None, &SearchPath { dirs: vec![], exts: vec![] }).is_empty());
    }

    #[test]
    fn conflict_markers_need_a_whole_block() {
        assert!(has_conflict_markers("a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> topic\nb\n"));
        assert!(!has_conflict_markers("a\nb\n"));
        assert!(!has_conflict_markers("text mentioning <<<<<<< inline\n"));
        assert!(!has_conflict_markers("<<<<<<< only the start\n"));
    }
}
