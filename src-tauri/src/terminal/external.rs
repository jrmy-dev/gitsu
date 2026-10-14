//! "Open in external terminal": the platform's terminal application in a folder.

use std::path::Path;
use std::process::Command;

/// Windows Terminal reads `;` in its arguments as a command separator, so a folder containing
/// one is opened in a plain console instead.
fn windows_terminal_usable(cwd: &str) -> bool {
    !cwd.contains(';')
}

/// Starts a terminal window in `cwd`. `shell` is the integrated terminal's shell, used for the
/// plain console fallback on Windows.
pub fn open(cwd: &str, shell: &str) -> Result<(), String> {
    if !Path::new(cwd).is_dir() {
        return Err(format!("Folder not found: {}", cwd));
    }
    spawn(cwd, shell).map_err(|e| format!("Cannot open an external terminal: {}", e))
}

#[cfg(windows)]
fn spawn(cwd: &str, shell: &str) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    if windows_terminal_usable(cwd) {
        if let Some(wt) = super::find_on_path("wt.exe") {
            return Command::new(wt).arg("-d").arg(cwd).spawn().map(|_| ());
        }
    }
    // No `cmd /c start`: the shell path would be parsed by cmd.exe.
    Command::new(shell).current_dir(cwd).creation_flags(CREATE_NEW_CONSOLE).spawn().map(|_| ())
}

#[cfg(target_os = "macos")]
fn spawn(cwd: &str, _shell: &str) -> std::io::Result<()> {
    let _ = windows_terminal_usable;
    Command::new("open").args(["-a", "Terminal"]).arg(cwd).spawn().map(|_| ())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn spawn(cwd: &str, _shell: &str) -> std::io::Result<()> {
    let _ = windows_terminal_usable;
    let candidates = ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "alacritty", "kitty", "wezterm", "xterm"];
    let found = candidates.iter().find(|c| super::find_on_path(c).is_some()).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "no terminal application found on PATH")
    })?;
    let mut cmd = Command::new(found);
    if *found == "gnome-terminal" {
        // gnome-terminal opens windows through a server that ignores our working directory.
        cmd.arg(format!("--working-directory={}", cwd));
    }
    cmd.current_dir(cwd).spawn().map(|_| ())
}

#[cfg(test)]
mod tests {
    #[test]
    fn semicolons_keep_windows_terminal_out() {
        assert!(super::windows_terminal_usable(r"C:\src\repo"));
        assert!(!super::windows_terminal_usable(r"C:\src\a;b"));
    }

    #[test]
    fn missing_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope");
        assert!(super::open(&missing.to_string_lossy(), "sh").unwrap_err().contains("Folder not found"));
    }
}
