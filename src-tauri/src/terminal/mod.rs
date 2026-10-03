use crate::util::lock;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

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

fn find_on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
}

/// Shell for new sessions: the user setting if given, otherwise pwsh → Windows PowerShell →
/// %COMSPEC% on Windows, `$SHELL` → bash elsewhere.
fn default_shell() -> String {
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
        if sessions.contains_key(id) {
            return Err("Terminal session id already in use".to_string());
        }
        if sessions.len() >= MAX_SESSIONS {
            return Err(format!("Too many open terminals (max {})", MAX_SESSIONS));
        }
        Ok(())
    }

    /// Spawns a shell in `cwd` and returns its session id: `proposed_id` when given (validated),
    /// otherwise a new UUID. Emits `terminal-data-{id}` (String chunks) and, when the shell
    /// exits, `terminal-exit-{id}` (exit code as u32).
    pub fn create_session(
        &self,
        proposed_id: Option<String>,
        cwd: String,
        shell: Option<String>,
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

        let shell = shell.unwrap_or_else(default_shell);
        let mut cmd = CommandBuilder::new(&shell);
        cmd.cwd(&cwd);
        cmd.env("TERM", "xterm-256color");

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
    use super::{drain_utf8, validate_session_id};

    #[test]
    fn session_ids_must_be_uuids() {
        assert!(validate_session_id("1b4e28ba-2fa1-11d2-883f-0016d3cca427").is_ok());
        assert!(validate_session_id(&uuid::Uuid::new_v4().to_string()).is_ok());
        for bad in ["", "abc", "1b4e28ba2fa111d2883f0016d3cca427", "../../x", "1b4e28ba-2fa1-11d2-883f-0016d3cca42*"] {
            assert!(validate_session_id(bad).is_err(), "{bad}");
        }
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
