//! Live-status integrations of the coding agents other than Claude Code. Each one makes the
//! agent drop the same event files as the Claude hooks (see `hooks.rs`, `status.rs`):
//!
//! - Codex: command hooks in `~/.codex/hooks.json` (same schema as Claude's, merged in place).
//! - GitHub Copilot CLI: a hooks file Gitsu owns, `~/.copilot/hooks/gitsu-agent-status.json`.
//! - OpenCode: a plugin file Gitsu owns, `<opencode config>/plugins/gitsu-agent-status.js`.
//!
//! Gemini CLI and Cursor Agent are not covered: they are only reported as running or stopped.
//! Files Gitsu owns are removed on uninstall, and only when they carry Gitsu's marker.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

use super::hooks::{self, MARKER};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct IntegrationState {
    pub agent: String,
    /// Whether Gitsu can report live status for this agent.
    pub supported: bool,
    pub installed: bool,
    /// The file the integration lives in.
    pub path: Option<String>,
    pub backup_path: Option<String>,
    pub error: Option<String>,
    /// What the user must know (trust prompt, restart, or why live status is unavailable).
    pub note: String,
}

/// Agents with an integration, in the order Settings lists them.
pub const SUPPORTED: &[&str] = &["codex", "copilot", "opencode"];

const FILE_NAME: &str = "gitsu-agent-status";

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "Home folder not found".to_string())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|d| !d.is_empty()).map(PathBuf::from)
}

pub fn codex_hooks_path() -> Result<PathBuf, String> {
    Ok(env_dir("CODEX_HOME").unwrap_or(home()?.join(".codex")).join("hooks.json"))
}

pub fn copilot_hooks_path() -> Result<PathBuf, String> {
    Ok(env_dir("COPILOT_HOME").unwrap_or(home()?.join(".copilot")).join("hooks").join(format!("{FILE_NAME}.json")))
}

pub fn opencode_plugin_path() -> Result<PathBuf, String> {
    let config = env_dir("OPENCODE_CONFIG_DIR")
        .or_else(|| env_dir("XDG_CONFIG_HOME").map(|d| d.join("opencode")))
        .unwrap_or(home()?.join(".config").join("opencode"));
    Ok(config.join("plugins").join(format!("{FILE_NAME}.js")))
}

pub fn path_of(agent: &str) -> Result<PathBuf, String> {
    match agent {
        "codex" => codex_hooks_path(),
        "copilot" => copilot_hooks_path(),
        "opencode" => opencode_plugin_path(),
        other => Err(format!("No live status integration for {other}")),
    }
}

fn note_of(agent: &str) -> &'static str {
    match agent {
        "codex" => "Codex asks you to review new hooks: run /hooks in Codex once and trust them. Restart running Codex sessions. Hooks are on by default; they do nothing if [features] hooks = false in config.toml.",
        "copilot" => "Status comes from Copilot's hook events: working, tools and the end of a turn are reported. Waiting and permission prompts show only when Copilot sends a notification for them. Restart running Copilot CLI sessions to load the hooks.",
        "opencode" => "Restart running OpenCode sessions to load the plugin.",
        "gemini" => "Gemini CLI has no integration yet: Gitsu only shows whether the session is running.",
        "cursor" => "Cursor Agent has no hook or notification mechanism Gitsu can use: Gitsu only shows whether the session is running.",
        _ => "Gitsu only shows whether the session is running.",
    }
}

// ── Copilot CLI ──────────────────────────────────────────────────────────────

/// PascalCase events make Copilot send the same payload as Claude Code's hooks.
const COPILOT_EVENTS: &[&str] = &["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SessionEnd"];

pub fn copilot_config(bash: &str, powershell: Option<&str>) -> Value {
    let mut hook = Map::new();
    hook.insert("type".into(), json!("command"));
    hook.insert("bash".into(), json!(bash));
    if let Some(ps) = powershell {
        hook.insert("powershell".into(), json!(ps));
    }
    hook.insert("timeoutSec".into(), json!(10));
    let hooks: Map<String, Value> = COPILOT_EVENTS.iter().map(|e| (e.to_string(), json!([Value::Object(hook.clone())]))).collect();
    json!({ "version": 1, "hooks": hooks })
}

// ── OpenCode ─────────────────────────────────────────────────────────────────

const PLUGIN: &str = r##"// Written by Gitsu (gitsu-agent-status): reports the status of OpenCode sessions started in a
// Gitsu terminal. Keeps only the event name, session id, folder and tool name; never prompts,
// tool input or output. Writes local files only, no network.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = __DIR__;
const TERMINAL = process.env.GITSU_TERMINAL || "";
const busy = new Set();
let seq = 0;

function report(event) {
  if (!/^[0-9a-fA-F-]{36}$/.test(TERMINAL)) return;
  try {
    mkdirSync(DIR, { recursive: true });
    const name = `${Date.now()}-${process.pid}-${String(seq++).padStart(6, "0")}`;
    const tmp = join(DIR, `.${name}.tmp`);
    writeFileSync(tmp, JSON.stringify({ terminal: TERMINAL, event }) + "\n");
    renameSync(tmp, join(DIR, `${name}.json`));
  } catch {}
}

export const GitsuAgentStatus = async ({ directory }) => {
  const base = (id, name, extra = {}) => ({ hook_event_name: name, session_id: id || "", cwd: directory || "", ...extra });
  return {
    event: async ({ event }) => {
      const p = event.properties || {};
      const id = p.sessionID || (p.info && p.info.id) || "";
      if (event.type === "session.created") {
        report(base(id, "SessionStart"));
      } else if (event.type === "session.status" && p.status && p.status.type === "busy") {
        if (!busy.has(id)) {
          busy.add(id);
          report(base(id, "UserPromptSubmit"));
        }
      } else if (event.type === "session.idle" || (event.type === "session.status" && p.status && p.status.type === "idle")) {
        busy.delete(id);
        report(base(id, "Stop"));
      } else if (event.type === "permission.asked" || event.type === "permission.updated") {
        report(base(id, "Notification", { notification_type: "permission_prompt", message: "OpenCode needs your permission" }));
      } else if (event.type === "session.deleted") {
        busy.delete(id);
        report(base(id, "SessionEnd"));
      }
    },
    "tool.execute.before": async (input) => report(base(input.sessionID, "PreToolUse", { tool_name: String(input.tool || "") })),
    "tool.execute.after": async (input) => report(base(input.sessionID, "PostToolUse", { tool_name: String(input.tool || "") })),
  };
};
"##;

/// The OpenCode plugin with the events folder written in (as a JS string literal).
pub fn plugin_text(events: &Path) -> String {
    let literal = serde_json::to_string(&events.to_string_lossy()).unwrap_or_else(|_| "\"\"".to_string());
    PLUGIN.replace("__DIR__", &literal)
}

// ── State, install, uninstall ────────────────────────────────────────────────

fn owned_file_installed(path: &Path) -> (bool, Option<String>) {
    match std::fs::read_to_string(path) {
        Ok(text) => (text.contains(MARKER), None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (false, None),
        Err(e) => (false, Some(format!("Cannot read {}: {e}", path.display()))),
    }
}

fn state(agent: &str) -> IntegrationState {
    let note = note_of(agent).to_string();
    if !SUPPORTED.contains(&agent) {
        return IntegrationState { agent: agent.into(), supported: false, installed: false, path: None, backup_path: None, error: None, note };
    }
    let path = match path_of(agent) {
        Ok(p) => p,
        Err(e) => return IntegrationState { agent: agent.into(), supported: true, installed: false, path: None, backup_path: None, error: Some(e), note },
    };
    let (installed, backup_path, error) = if agent == "codex" {
        let s = hooks::state_at(&path);
        (s.installed, s.backup_path, s.error)
    } else {
        let (installed, error) = owned_file_installed(&path);
        (installed, None, error)
    };
    IntegrationState { agent: agent.into(), supported: true, installed, path: Some(path.to_string_lossy().into_owned()), backup_path, error, note }
}

/// One entry per known agent except Claude Code (which has its own section).
pub fn states() -> Vec<IntegrationState> {
    ["codex", "copilot", "opencode", "gemini", "cursor"].iter().map(|a| state(a)).collect()
}

pub fn install(agent: &str) -> Result<IntegrationState, String> {
    let path = path_of(agent)?;
    match agent {
        "codex" => {
            let script = hooks::write_reporter(true)?;
            let command = hooks::codex_hook_command(&script, cfg!(windows))?;
            hooks::install_events_at(&path, &command, hooks::CODEX_EVENTS)?;
        }
        "copilot" => {
            let windows = cfg!(windows);
            let script = hooks::write_reporter(false)?;
            let bash = hooks::hook_command(&script, windows)?;
            let ps = windows.then(|| hooks::windows_guarded_command(&script, false)).transpose()?;
            let text = serde_json::to_string_pretty(&copilot_config(&bash, ps.as_deref())).map_err(|e| e.to_string())? + "\n";
            crate::settings_manager::write_atomic(&path, &text)?;
        }
        "opencode" => {
            let events = hooks::events_dir()?;
            std::fs::create_dir_all(&events).map_err(|e| format!("Cannot create {}: {e}", events.display()))?;
            crate::settings_manager::write_atomic(&path, &plugin_text(&events))?;
        }
        _ => unreachable!("path_of rejects other agents"),
    }
    Ok(state(agent))
}

pub fn uninstall(agent: &str) -> Result<IntegrationState, String> {
    let path = path_of(agent)?;
    if agent == "codex" {
        hooks::uninstall_at(&path)?;
    } else if owned_file_installed(&path).0 {
        std::fs::remove_file(&path).map_err(|e| format!("Cannot remove {}: {e}", path.display()))?;
    }
    Ok(state(agent))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copilot_config_runs_the_reporter_for_every_status_event() {
        let cfg = copilot_config("sh \"/x/gitsu-agent-status.sh\"", Some("powershell.exe -File \"C:/x/gitsu-agent-status.ps1\""));
        assert_eq!(cfg["version"], 1);
        for e in COPILOT_EVENTS {
            let h = &cfg["hooks"][e][0];
            assert_eq!((h["type"].as_str(), h["timeoutSec"].as_u64()), (Some("command"), Some(10)), "{e}");
            assert!(h["bash"].as_str().unwrap().contains(MARKER) && h["powershell"].as_str().unwrap().contains(MARKER));
        }
        assert!(copilot_config("b", None)["hooks"]["Stop"][0].get("powershell").is_none());
    }

    #[test]
    fn the_plugin_embeds_the_events_folder_as_a_js_string() {
        let text = plugin_text(Path::new(r"C:\Users\o'brien\gitsu\events"));
        assert!(text.contains(r#"const DIR = "C:\\Users\\o'brien\\gitsu\\events";"#), "{text}");
        assert!(text.contains(MARKER) && !text.contains("__DIR__"));
    }

    #[test]
    fn unsupported_agents_say_so() {
        let all = states();
        for id in ["gemini", "cursor"] {
            let s = all.iter().find(|s| s.agent == id).unwrap();
            assert!(!s.supported && s.path.is_none() && s.note.contains("running"), "{id}");
        }
        assert!(all.iter().filter(|s| s.supported).count() == SUPPORTED.len());
        assert!(install("gemini").is_err());
    }

    #[test]
    fn owned_files_are_only_removed_when_they_are_gitsus() {
        let dir = tempfile::tempdir().unwrap();
        let ours = dir.path().join("ours.js");
        let theirs = dir.path().join("theirs.js");
        std::fs::write(&ours, plugin_text(dir.path())).unwrap();
        std::fs::write(&theirs, "export default {}").unwrap();
        assert!(owned_file_installed(&ours).0 && !owned_file_installed(&theirs).0);
        assert!(!owned_file_installed(&dir.path().join("none.js")).0);
    }

    /// The plugin must at least be valid JavaScript, when Node is around.
    #[test]
    fn the_plugin_parses() {
        let Ok(node) = which_node() else { return };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("plugin.mjs");
        std::fs::write(&file, plugin_text(dir.path())).unwrap();
        let out = std::process::Command::new(node).arg("--check").arg(&file).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    fn which_node() -> Result<PathBuf, ()> {
        let dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
        let exts = super::super::cli::executable_extensions(std::env::var("PATHEXT").ok().as_deref(), cfg!(windows));
        super::super::cli::find_program("node", &dirs, &exts).ok_or(())
    }
}
