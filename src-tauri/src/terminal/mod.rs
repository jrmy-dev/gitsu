use crate::util::lock;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

pub mod external;
pub mod shell;

/// Open terminals are real processes: cap them so a buggy or hostile caller cannot fork-bomb.
const MAX_SESSIONS: usize = 16;
/// Pending input chunks per session. Bounded so a shell that stops reading cannot grow memory
/// forever; IPC calls fail fast instead of blocking an async worker.
const INPUT_QUEUE: usize = 1024;

pub struct TerminalSession {
    #[allow(dead_code)] pub id: String,
    #[allow(dead_code)] pub cwd: String,
    /// Feeds the session's writer thread: a PTY write can block (shell not reading).
    input: SyncSender<Vec<u8>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

impl TerminalSession {
    pub fn write_input(&self, input: &str) -> Result<(), String> {
        match self.input.try_send(input.as_bytes().to_vec()) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err("Terminal is not accepting input".to_string()),
            Err(TrySendError::Disconnected(_)) => Err("Terminal session has ended".to_string()),
        }
    }

    pub fn resize(&self, rows: u16, cols: u16) -> Result<(), String> {
        if rows == 0 || cols == 0 {
            return Ok(());
        }
        lock(&self.master)
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string())
    }

    fn kill(&self) {
        let _ = lock(&self.killer).kill();
    }
}

type Sessions = Arc<Mutex<HashMap<String, Arc<TerminalSession>>>>;

#[derive(Clone)]
pub struct TerminalManager {
    sessions: Sessions,
}

pub(crate) fn find_on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
}

/// Shell for new sessions: the user setting if given, otherwise pwsh → Windows PowerShell →
/// %COMSPEC% on Windows, `$SHELL` → bash elsewhere.
pub(crate) fn default_shell() -> String {
    #[cfg(windows)]
    {
        if let Some(p) = find_on_path("pwsh.exe") {
            return p.to_string_lossy().into_owned();
        }
        if let Some(p) = find_on_path("powershell.exe") {
            return p.to_string_lossy().into_owned();
        }
        let system_ps = Path::new(&std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string()))
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        if system_ps.is_file() {
            return system_ps.to_string_lossy().into_owned();
        }
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| find_on_path("bash").map(|p| p.to_string_lossy().into_owned()))
            .unwrap_or_else(|| "/bin/sh".to_string())
    }
}

/// The folder a new terminal starts in: the repository itself unless `requested` names one of
/// its worktrees (`worktrees`: their paths). Anything else is refused, so the UI cannot open a
/// shell in an arbitrary folder through a repository id.
pub fn resolve_cwd(repo_path: &str, requested: Option<&str>, worktrees: &[String]) -> Result<String, String> {
    let Some(requested) = requested.map(str::trim).filter(|r| !r.is_empty()) else {
        return Ok(repo_path.to_string());
    };
    let key = crate::repo_manager::path_key(requested);
    if key == crate::repo_manager::path_key(repo_path) {
        return Ok(repo_path.to_string());
    }
    worktrees
        .iter()
        .find(|w| crate::repo_manager::path_key(w) == key)
        .cloned()
        .ok_or_else(|| format!("Not a worktree of this repository: {}", requested))
}

/// The shell process of a session. `NoDefaultCurrentDirectoryInExePath` stops cmd.exe (and
/// programs it starts) from running a `claude.cmd` / `pnpm.cmd` found in the working folder
/// before PATH: the folder is a checkout whose files the user may not have written. On Windows
/// every terminal, not only agent sessions, gets the folders agents are detected in
/// (`terminal_path`): setup commands and the user's own commands find what detection finds.
fn shell_command(shell: &str, cwd: &str, id: &str) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("GITSU_TERMINAL", id);
    cmd.env("NoDefaultCurrentDirectoryInExePath", "1");
    #[cfg(windows)]
    // Windows spells it "Path": a second "PATH" key would confuse case-sensitive env copies.
    cmd.env("Path", crate::agents::cli::terminal_path());
    cmd
}

/// Session id proposed by the frontend (so it can subscribe to events before the shell starts):
/// must be a hyphenated UUID, which also keeps it safe inside event names.
fn validate_session_id(id: &str) -> Result<(), String> {
    if id.len() == 36 && uuid::Uuid::parse_str(id).is_ok() {
        Ok(())
    } else {
        Err("Invalid terminal session id".to_string())
    }
}

/// Moves the longest valid UTF-8 prefix out of `pending` as a String. An incomplete sequence at
/// the end is kept for the next read; genuinely invalid bytes become U+FFFD.
pub fn drain_utf8(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                out.push_str(s);
                pending.clear();
                return out;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                out.push_str(std::str::from_utf8(&pending[..valid]).unwrap_or_default());
                match e.error_len() {
                    None => {
                        pending.drain(..valid);
                        return out;
                    }
                    Some(bad) => {
                        out.push('\u{FFFD}');
                        pending.drain(..valid + bad);
                    }
                }
            }
        }
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        TerminalManager { sessions: Arc::new(Mutex::new(HashMap::new())) }
    }

    /// Fails when `id` is taken or too many terminals are open.
    fn check_can_add(sessions: &HashMap<String, Arc<TerminalSession>>, id: &str) -> Result<(), String> {
        Self::check_limit(sessions.len(), sessions.contains_key(id))
    }

    fn check_limit(open: usize, id_taken: bool) -> Result<(), String> {
        if id_taken {
            return Err("Terminal session id already in use".to_string());
        }
        if open >= MAX_SESSIONS {
            return Err(format!("Too many open terminals (max {})", MAX_SESSIONS));
        }
        Ok(())
    }

    /// Spawns a shell in `cwd` and returns its session id: `proposed_id` when given (validated),
    /// otherwise a new UUID. Emits `terminal-data-{id}` (String chunks) and, when the shell
    /// exits, `terminal-exit-{id}` (exit code as u32). `startup_input` is typed into the shell
    /// once it runs (agent sessions). The shell gets `GITSU_TERMINAL=<id>`, which the agent
    /// status hooks use to tell which session an event comes from.
    pub fn create_session(
        &self,
        proposed_id: Option<String>,
        cwd: String,
        shell: String,
        startup_input: Option<String>,
        app: tauri::AppHandle,
    ) -> Result<String, String> {
        let id = match proposed_id {
            Some(id) => {
                validate_session_id(&id)?;
                id
            }
            None => uuid::Uuid::new_v4().to_string(),
        };
        Self::check_can_add(&lock(&self.sessions), &id)?;
        if !Path::new(&cwd).is_dir() {
            return Err(format!("Working directory does not exist: {}", cwd));
        }
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("Failed to open terminal: {}", e))?;

        let cmd = shell_command(&shell, &cwd, &id);

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to start shell '{}': {}", shell, e))?;
        // Release our copy of the slave so the reader sees EOF once the shell exits.
        drop(pair.slave);

        let mut killer = child.clone_killer();
        let pipes = pair
            .master
            .take_writer()
            .and_then(|w| pair.master.try_clone_reader().map(|r| (w, r)));
        let (mut writer, mut reader) = match pipes {
            Ok(p) => p,
            Err(e) => {
                let _ = killer.kill();
                return Err(e.to_string());
            }
        };

        let (input, input_rx) = sync_channel::<Vec<u8>>(INPUT_QUEUE);
        let session = Arc::new(TerminalSession {
            id: id.clone(),
            cwd,
            input,
            master: Mutex::new(pair.master),
            killer: Mutex::new(killer),
        });
        {
            // Re-check: another session may have been added while the shell was starting.
            let mut sessions = lock(&self.sessions);
            if let Err(e) = Self::check_can_add(&sessions, &id) {
                session.kill();
                return Err(e);
            }
            if let Some(text) = startup_input {
                // Queued before the writer starts: the shell reads it once it is ready.
                let _ = session.write_input(&text);
            }
            sessions.insert(id.clone(), session);
        }

        // Ends when the session is dropped (sender gone) or the PTY is closed (write error).
        std::thread::spawn(move || {
            for chunk in input_rx {
                if writer.write_all(&chunk).and_then(|_| writer.flush()).is_err() {
                    break;
                }
            }
        });

        let data_event = format!("terminal-data-{}", id);
        let app_reader = app.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut pending: Vec<u8> = Vec::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let text = drain_utf8(&mut pending);
                        if !text.is_empty() {
                            let _ = app_reader.emit(&data_event, text);
                        }
                    }
                }
            }
            if !pending.is_empty() {
                let _ = app_reader.emit(&data_event, String::from_utf8_lossy(&pending).into_owned());
            }
        });

        let id_out = id.clone();
        let sessions = self.sessions.clone();
        std::thread::spawn(move || {
            let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
            // Dropping the session closes the PTY, which also ends the reader thread on Windows.
            lock(&sessions).remove(&id);
            let _ = app.emit(&format!("terminal-exit-{}", id), code);
        });

        Ok(id_out)
    }

    fn get(&self, id: &str) -> Result<Arc<TerminalSession>, String> {
        lock(&self.sessions)
            .get(id)
            .cloned()
            .ok_or_else(|| "Terminal session has ended".to_string())
    }

    pub fn contains(&self, id: &str) -> bool {
        lock(&self.sessions).contains_key(id)
    }

    pub fn write(&self, id: &str, input: &str) -> Result<(), String> {
        self.get(id)?.write_input(input)
    }

    pub fn resize(&self, id: &str, rows: u16, cols: u16) -> Result<(), String> {
        self.get(id)?.resize(rows, cols)
    }

    pub fn close(&self, id: &str) -> Result<(), String> {
        let session = lock(&self.sessions).remove(id);
        if let Some(session) = session {
            session.kill();
        }
        Ok(())
    }

    /// Kills every shell; called when the app exits so no orphaned processes survive it.
    pub fn close_all(&self) {
        let sessions: Vec<_> = lock(&self.sessions).drain().map(|(_, s)| s).collect();
        for session in sessions {
            session.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{drain_utf8, resolve_cwd, validate_session_id, TerminalManager, MAX_SESSIONS};

    #[test]
    fn session_ids_must_be_uuids() {
        assert!(validate_session_id("1b4e28ba-2fa1-11d2-883f-0016d3cca427").is_ok());
        assert!(validate_session_id(&uuid::Uuid::new_v4().to_string()).is_ok());
        for bad in ["", "abc", "1b4e28ba2fa111d2883f0016d3cca427", "../../x", "1b4e28ba-2fa1-11d2-883f-0016d3cca42*"] {
            assert!(validate_session_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn session_limit_and_duplicate_ids_are_refused() {
        let manager = TerminalManager::new();
        assert!(TerminalManager::check_can_add(&super::lock(&manager.sessions), "a").is_ok());
        assert!(TerminalManager::check_limit(MAX_SESSIONS - 1, false).is_ok());
        assert!(TerminalManager::check_limit(0, true).unwrap_err().contains("already in use"));
        assert!(TerminalManager::check_limit(MAX_SESSIONS, false).unwrap_err().contains("max 16"));
    }

    #[test]
    fn shells_never_run_programs_from_the_working_folder_first() {
        let cmd = super::shell_command("cmd.exe", ".", "1b4e28ba-2fa1-11d2-883f-0016d3cca427");
        assert_eq!(cmd.get_env("NoDefaultCurrentDirectoryInExePath").and_then(|v| v.to_str()), Some("1"));
        assert_eq!(cmd.get_env("GITSU_TERMINAL").and_then(|v| v.to_str()), Some("1b4e28ba-2fa1-11d2-883f-0016d3cca427"));
    }

    #[cfg(windows)]
    #[test]
    fn terminals_get_the_path_agents_are_detected_with() {
        let cmd = super::shell_command("cmd.exe", ".", "1b4e28ba-2fa1-11d2-883f-0016d3cca427");
        // The builder's base environment spells it `Path`: the override must replace that entry.
        let path = cmd.get_env("Path").expect("PATH is set");
        assert_eq!(path, crate::agents::cli::terminal_path());
        let key = |d: &std::path::Path| d.to_string_lossy().trim_end_matches('\\').to_lowercase();
        let terminal: Vec<String> = std::env::split_paths(path).map(|d| key(&d)).collect();
        assert!(std::env::split_paths(path).all(|d| d.is_absolute()), "{path:?}");
        for dir in std::env::split_paths(&std::env::var_os("PATH").unwrap()).filter(|d| d.is_absolute()) {
            assert!(terminal.contains(&key(&dir)), "Gitsu's PATH folder {dir:?} is kept");
        }
    }

    #[cfg(windows)]
    #[test]
    fn cmd_with_the_variable_ignores_a_program_in_the_current_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("gitsu-probe-tool.cmd"), "@echo planted\r\n").unwrap();
        let run = |gate: bool| {
            let mut c = std::process::Command::new("cmd.exe");
            c.args(["/d", "/c", "gitsu-probe-tool"]).current_dir(dir.path());
            if gate {
                c.env("NoDefaultCurrentDirectoryInExePath", "1");
            } else {
                c.env_remove("NoDefaultCurrentDirectoryInExePath");
            }
            String::from_utf8_lossy(&c.output().unwrap().stdout).contains("planted")
        };
        assert!(run(false), "cmd searches the current folder by default");
        assert!(!run(true), "the variable stops it");
    }

    #[test]
    fn terminals_start_in_the_repository_or_one_of_its_worktrees() {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        let wt = root.path().join("repo-feature");
        let other = root.path().join("elsewhere");
        for d in [&repo, &wt, &other] {
            std::fs::create_dir_all(d).unwrap();
        }
        let repo_s = repo.to_string_lossy().into_owned();
        let worktrees = vec![repo_s.clone(), wt.to_string_lossy().into_owned()];
        assert_eq!(resolve_cwd(&repo_s, None, &worktrees).unwrap(), repo_s);
        assert_eq!(resolve_cwd(&repo_s, Some("  "), &worktrees).unwrap(), repo_s);
        assert_eq!(resolve_cwd(&repo_s, Some(&repo_s), &worktrees).unwrap(), repo_s);
        let wt_s = wt.to_string_lossy().into_owned();
        assert_eq!(resolve_cwd(&repo_s, Some(&format!("{}{}", wt_s, std::path::MAIN_SEPARATOR)), &worktrees).unwrap(), wt_s);
        assert!(resolve_cwd(&repo_s, Some(&other.to_string_lossy()), &worktrees).is_err());
        assert!(resolve_cwd(&repo_s, Some(&format!("{}/../elsewhere", repo_s)), &worktrees).is_err());
    }

    #[test]
    fn utf8_split_across_reads_is_reassembled() {
        let bytes = "héllo 😀".as_bytes();
        // Split inside the 2-byte 'é' and inside the 4-byte emoji.
        let mut pending = Vec::new();
        let mut out = String::new();
        for chunk in [&bytes[..2], &bytes[2..9], &bytes[9..]] {
            pending.extend_from_slice(chunk);
            out.push_str(&drain_utf8(&mut pending));
        }
        assert_eq!(out, "héllo 😀");
        assert!(pending.is_empty());
    }

    #[test]
    fn incomplete_tail_is_kept() {
        let mut pending = vec![b'a', 0xE2, 0x82];
        assert_eq!(drain_utf8(&mut pending), "a");
        assert_eq!(pending, vec![0xE2, 0x82]);
        pending.push(0xAC);
        assert_eq!(drain_utf8(&mut pending), "€");
    }

    #[test]
    fn invalid_bytes_are_replaced() {
        let mut pending = vec![b'a', 0xFF, b'b'];
        assert_eq!(drain_utf8(&mut pending), "a\u{FFFD}b");
        assert!(pending.is_empty());
    }
}
