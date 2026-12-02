//! Live status of Claude Code sessions running in Gitsu terminals, from the events the hook
//! reporter drops in `<config>/agent-status/events` (see `hooks.rs`). A background thread
//! reads and deletes them, keeps the latest status per terminal and emits `agent-status`.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const EVENT: &str = "agent-status";
const POLL: Duration = Duration::from_millis(500);
/// Larger files are not events the reporter writes.
const MAX_EVENT_BYTES: u64 = 1 << 20;
const MAX_MESSAGE: usize = 300;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentStatus {
    /// Started, or finished its answer: waiting for the next prompt.
    Idle,
    /// Working on a prompt.
    Running,
    /// Running a tool.
    Tool { tool: String },
    /// Asking the user something (an idle prompt, a question).
    Waiting { message: String },
    /// Asking permission to use a tool.
    Permission { message: String },
    /// The session ended.
    Stopped,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AgentState {
    /// The Gitsu terminal session the agent runs in.
    pub terminal: String,
    pub session_id: String,
    pub cwd: String,
    pub status: AgentStatus,
    /// Unix time in milliseconds.
    pub at: u64,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// The status a hook event means; None for events that do not change it.
pub fn status_of(event: &Value) -> Option<AgentStatus> {
    let message = crate::util::truncate_str(&text(event, "message"), MAX_MESSAGE).to_string();
    Some(match text(event, "hook_event_name").as_str() {
        "SessionStart" | "Stop" => AgentStatus::Idle,
        "UserPromptSubmit" | "PostToolUse" => AgentStatus::Running,
        "PreToolUse" => AgentStatus::Tool { tool: text(event, "tool_name") },
        "Notification" => {
            let kind = text(event, "notification_type");
            // Copilot also notifies when a shell command or a sub-agent ends: not a status change.
            if matches!(kind.as_str(), "shell_completed" | "shell_detached_completed") {
                return None;
            }
            if kind == "agent_completed" {
                return Some(AgentStatus::Idle);
            }
            if kind == "permission_prompt" || (kind.is_empty() && message.to_ascii_lowercase().contains("permission")) {
                AgentStatus::Permission { message }
            } else {
                AgentStatus::Waiting { message }
            }
        }
        "PermissionRequest" => {
            let tool = text(event, "tool_name");
            AgentStatus::Permission { message: if tool.is_empty() { "Permission requested".to_string() } else { format!("Permission requested for {tool}") } }
        }
        "SessionEnd" => AgentStatus::Stopped,
        _ => return None,
    })
}

/// Parses one file written by the reporter: `{"terminal": "<uuid>", "event": {…hook input…}}`.
pub fn parse_event(content: &str, at: u64) -> Option<AgentState> {
    let v: Value = serde_json::from_str(content).ok()?;
    let terminal = text(&v, "terminal");
    if uuid::Uuid::parse_str(&terminal).is_err() {
        return None;
    }
    let event = v.get("event")?;
    Some(AgentState {
        terminal,
        session_id: text(event, "session_id"),
        cwd: text(event, "cwd"),
        status: status_of(event)?,
        at,
    })
}

fn millis(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Reads, in the order they were written, and deletes the event files of `dir`.
pub fn drain_events(dir: &Path) -> Vec<AgentState> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<(SystemTime, String, std::path::PathBuf, u64)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || !name.ends_with(".json") {
                return None;
            }
            let meta = e.metadata().ok()?;
            Some((meta.modified().unwrap_or(UNIX_EPOCH), name, e.path(), meta.len()))
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut out = Vec::new();
    for (modified, _, path, len) in files {
        let content = if len <= MAX_EVENT_BYTES { std::fs::read_to_string(&path).ok() } else { None };
        let _ = std::fs::remove_file(&path);
        if let Some(state) = content.and_then(|c| parse_event(&c, millis(modified))) {
            out.push(state);
        }
    }
    out
}

fn states() -> &'static Mutex<HashMap<String, AgentState>> {
    static STATES: OnceLock<Mutex<HashMap<String, AgentState>>> = OnceLock::new();
    STATES.get_or_init(Default::default)
}

/// Latest status per live terminal.
pub fn current() -> Vec<AgentState> {
    crate::util::lock(states()).values().cloned().collect()
}

/// Applies drained events (only of terminals still open) and forgets closed terminals.
/// Returns the states that changed.
pub fn apply(events: Vec<AgentState>, is_open: &dyn Fn(&str) -> bool) -> Vec<AgentState> {
    let mut map = crate::util::lock(states());
    map.retain(|t, _| is_open(t));
    let mut changed = Vec::new();
    for e in events {
        if !is_open(&e.terminal) {
            continue;
        }
        map.insert(e.terminal.clone(), e.clone());
        changed.push(e);
    }
    changed
}

/// Starts the watcher thread (once).
pub fn start(app: tauri::AppHandle, is_open: impl Fn(&str) -> bool + Send + 'static) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    std::thread::spawn(move || {
        use tauri::Emitter;
        let Ok(dir) = super::hooks::events_dir() else { return };
        loop {
            let events = drain_events(&dir);
            for state in apply(events, &is_open) {
                let _ = app.emit(EVENT, state);
            }
            std::thread::sleep(POLL);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const T: &str = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";

    fn event(e: Value) -> String {
        json!({ "terminal": T, "event": e }).to_string()
    }

    #[test]
    fn hook_events_map_to_statuses() {
        let s = |e: Value| parse_event(&event(e), 1).map(|s| s.status);
        assert_eq!(s(json!({"hook_event_name": "SessionStart", "session_id": "a"})), Some(AgentStatus::Idle));
        assert_eq!(s(json!({"hook_event_name": "UserPromptSubmit", "prompt": "secret plan"})), Some(AgentStatus::Running));
        assert_eq!(s(json!({"hook_event_name": "PreToolUse", "tool_name": "Bash"})), Some(AgentStatus::Tool { tool: "Bash".into() }));
        assert_eq!(s(json!({"hook_event_name": "PostToolUse", "tool_name": "Bash"})), Some(AgentStatus::Running));
        assert_eq!(
            s(json!({"hook_event_name": "Notification", "message": "Claude needs your permission to use Bash"})),
            Some(AgentStatus::Permission { message: "Claude needs your permission to use Bash".into() })
        );
        assert_eq!(
            s(json!({"hook_event_name": "Notification", "notification_type": "idle_prompt", "message": "Claude is waiting for your input"})),
            Some(AgentStatus::Waiting { message: "Claude is waiting for your input".into() })
        );
        assert_eq!(
            s(json!({"hook_event_name": "Notification", "notification_type": "permission_prompt", "message": "Allow?"})),
            Some(AgentStatus::Permission { message: "Allow?".into() })
        );
        assert_eq!(s(json!({"hook_event_name": "Notification", "notification_type": "shell_completed", "message": "done"})), None);
        assert_eq!(s(json!({"hook_event_name": "Notification", "notification_type": "agent_completed"})), Some(AgentStatus::Idle));
        assert_eq!(
            s(json!({"hook_event_name": "Notification", "notification_type": "agent_idle", "message": "Waiting"})),
            Some(AgentStatus::Waiting { message: "Waiting".into() })
        );
        assert_eq!(s(json!({"hook_event_name": "Stop"})), Some(AgentStatus::Idle));
        assert_eq!(s(json!({"hook_event_name": "SessionEnd", "reason": "exit"})), Some(AgentStatus::Stopped));
        assert_eq!(
            s(json!({"hook_event_name": "PermissionRequest", "tool_name": "shell"})),
            Some(AgentStatus::Permission { message: "Permission requested for shell".into() })
        );
        assert_eq!(s(json!({"hook_event_name": "PreCompact"})), None);
        let full = parse_event(&event(json!({"hook_event_name": "Stop", "session_id": "abc", "cwd": "/w"})), 7).unwrap();
        assert_eq!((full.terminal.as_str(), full.session_id.as_str(), full.cwd.as_str(), full.at), (T, "abc", "/w", 7));
    }

    #[test]
    fn malformed_events_are_ignored() {
        assert!(parse_event("{not json", 0).is_none());
        assert!(parse_event(r#"{"terminal":"x","event":{"hook_event_name":"Stop"}}"#, 0).is_none());
        assert!(parse_event(&format!(r#"{{"terminal":"{T}","event":}}"#), 0).is_none());
        assert!(parse_event(&format!(r#"{{"terminal":"{T}"}}"#), 0).is_none());
    }

    #[test]
    fn events_are_drained_in_order_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, content: &str| std::fs::write(dir.path().join(name), content).unwrap();
        write("100-1.json", &event(json!({"hook_event_name": "UserPromptSubmit"})));
        std::thread::sleep(Duration::from_millis(30));
        write("100-2.json", &event(json!({"hook_event_name": "PreToolUse", "tool_name": "Edit"})));
        write(".200-3.tmp", "partial");
        write("bad.json", "nope");
        let drained = drain_events(dir.path());
        assert_eq!(drained.iter().map(|s| s.status.clone()).collect::<Vec<_>>(), vec![AgentStatus::Running, AgentStatus::Tool { tool: "Edit".into() }]);
        let left: Vec<String> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(left, vec![".200-3.tmp"], "events consumed, partial file kept");
    }

    #[test]
    fn only_open_terminals_keep_a_state() {
        let other = "2b4e28ba-2fa1-11d2-883f-0016d3cca427";
        let mk = |t: &str| AgentState { terminal: t.into(), session_id: String::new(), cwd: String::new(), status: AgentStatus::Running, at: 0 };
        let changed = apply(vec![mk(T), mk(other)], &|t| t == T);
        assert_eq!(changed.len(), 1);
        assert!(current().iter().any(|s| s.terminal == T));
        apply(vec![], &|_| false);
        assert!(!current().iter().any(|s| s.terminal == T));
    }
}
