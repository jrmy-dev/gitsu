//! Claude Code hooks for live agent status. Installing adds one command hook per event to the
//! user's Claude Code settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`), next to the
//! hooks already there; uninstalling removes only Gitsu's. The file is backed up before every
//! change, never rewritten when nothing changes, and left alone when it is not valid JSON.
//!
//! The hook runs a small script Gitsu writes in its config folder. It only reports sessions
//! started in a Gitsu terminal (`GITSU_TERMINAL` set): it wraps the hook's JSON input with the
//! terminal id and drops it as a file in `<config>/agent-status/events`, which Gitsu reads. No
//! network, no output (Claude Code would add a hook's output to the conversation), and it
//! always exits 0 so it can never block Claude.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// Every Gitsu hook command contains it (how they are told apart from the user's hooks).
pub const MARKER: &str = "gitsu-agent-status";

/// (event, matcher): tool events match every tool.
pub const EVENTS: &[(&str, Option<&str>)] = &[
    ("SessionStart", None),
    ("UserPromptSubmit", None),
    ("PreToolUse", Some("*")),
    ("PostToolUse", Some("*")),
    ("Notification", None),
    ("Stop", None),
    ("SessionEnd", None),
];

/// Codex runs hooks with the same schema; its permission prompt is an event of its own.
pub const CODEX_EVENTS: &[(&str, Option<&str>)] = &[
    ("SessionStart", None),
    ("UserPromptSubmit", None),
    ("PreToolUse", Some("*")),
    ("PostToolUse", Some("*")),
    ("PermissionRequest", Some("*")),
    ("Stop", None),
    ("SessionEnd", None),
];

const HOOK_TIMEOUT_SECS: u64 = 10;

fn is_gitsu_hook(hook: &Value) -> bool {
    hook.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(MARKER))
}

/// `settings` without Gitsu's hooks; groups and events left empty by that are removed.
/// Returns how many hooks were removed.
pub fn remove_hooks(settings: &mut Value) -> usize {
    let Some(hooks) = settings.get_mut("hooks").and_then(Value::as_object_mut) else { return 0 };
    let mut removed = 0;
    let mut emptied_events = Vec::new();
    for (event, groups) in hooks.iter_mut() {
        let Some(groups) = groups.as_array_mut() else { continue };
        let mut removed_here = 0;
        // Only what Gitsu emptied goes away: a group or event the user left empty stays.
        groups.retain_mut(|group| {
            let Some(list) = group.get_mut("hooks").and_then(Value::as_array_mut) else { return true };
            let before = list.len();
            list.retain(|h| !is_gitsu_hook(h));
            let n = before - list.len();
            removed_here += n;
            !(n > 0 && list.is_empty())
        });
        if removed_here > 0 && groups.is_empty() {
            emptied_events.push(event.clone());
        }
        removed += removed_here;
    }
    for event in emptied_events {
        hooks.shift_remove(&event);
    }
    if removed > 0 && hooks.is_empty() {
        if let Some(obj) = settings.as_object_mut() {
            obj.shift_remove("hooks");
        }
    }
    removed
}

/// `async`: Claude Code does not wait for it (status reporting never slows a tool call).
fn gitsu_hook(command: &str) -> Value {
    json!({ "type": "command", "command": command, "timeout": HOOK_TIMEOUT_SECS, "async": true })
}

/// `settings` with Gitsu's hooks running `command` for every event in `EVENTS`, keeping every
/// other setting and hook. A Gitsu hook already there is updated where it is (reinstalling
/// moves nothing); duplicates and hooks of events no longer used are removed.
#[cfg(test)]
pub fn add_hooks(settings: &mut Value, command: &str) -> Result<(), String> {
    add_hooks_for(settings, command, EVENTS)
}

pub fn add_hooks_for(settings: &mut Value, command: &str, events: &[(&str, Option<&str>)]) -> Result<(), String> {
    let root = settings.as_object_mut().ok_or("The agent settings file is not a JSON object")?;
    let hooks = root.entry("hooks").or_insert_with(|| Value::Object(Map::new()));
    let hooks = hooks.as_object_mut().ok_or("\"hooks\" in the agent settings file is not an object")?;
    let hook = gitsu_hook(command);
    let mut emptied = Vec::new();
    for (event, groups) in hooks.iter_mut() {
        let Some(groups) = groups.as_array_mut() else { continue };
        let wanted = events.iter().any(|(e, _)| e == event);
        let mut placed = false;
        let mut removed = false;
        groups.retain_mut(|group| {
            let Some(list) = group.get_mut("hooks").and_then(Value::as_array_mut) else { return true };
            let before = list.len();
            list.retain_mut(|h| {
                if !is_gitsu_hook(h) {
                    return true;
                }
                if wanted && !placed {
                    placed = true;
                    *h = hook.clone();
                    return true;
                }
                false
            });
            removed |= list.len() < before;
            !(list.len() < before && list.is_empty())
        });
        if removed && groups.is_empty() {
            emptied.push(event.clone());
        }
    }
    for event in emptied {
        hooks.shift_remove(&event);
    }
    for (event, matcher) in events {
        let groups = hooks.entry(event.to_string()).or_insert_with(|| Value::Array(Vec::new()));
        let groups = groups.as_array_mut().ok_or_else(|| format!("\"hooks.{event}\" in the agent settings file is not a list"))?;
        if groups.iter().any(|g| g.get("hooks").and_then(Value::as_array).is_some_and(|l| l.iter().any(is_gitsu_hook))) {
            continue;
        }
        let mut group = Map::new();
        if let Some(m) = matcher {
            group.insert("matcher".into(), Value::String(m.to_string()));
        }
        group.insert("hooks".into(), Value::Array(vec![hook.clone()]));
        groups.push(Value::Object(group));
    }
    Ok(())
}

pub fn has_hooks(settings: &Value) -> bool {
    settings
        .get("hooks")
        .and_then(Value::as_object)
        .is_some_and(|h| h.values().filter_map(Value::as_array).flatten().any(|g| {
            g.get("hooks").and_then(Value::as_array).is_some_and(|l| l.iter().any(is_gitsu_hook))
        }))
}

/// The Claude Code user settings file.
pub fn claude_settings_path() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir).join("settings.json"));
    }
    dirs::home_dir().map(|h| h.join(".claude").join("settings.json")).ok_or_else(|| "Home folder not found".to_string())
}

fn backup_path(settings: &Path) -> PathBuf {
    let mut name = settings.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".gitsu-backup");
    settings.with_file_name(name)
}

fn read_settings(path: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(Value::Object(Map::new())),
        Ok(text) => {
            let value: Value = serde_json::from_str(&text)
                .map_err(|e| format!("{} is not valid JSON ({e}); fix it first, Gitsu does not overwrite it", path.display()))?;
            if !value.is_object() {
                return Err(format!("{} is not a JSON object; Gitsu does not overwrite it", path.display()));
            }
            Ok(value)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Object(Map::new())),
        Err(e) => Err(format!("Cannot read {}: {e}", path.display())),
    }
}

/// Writes `value` atomically. The first change keeps a backup of the file as it was before
/// Gitsu ever touched it (never overwritten later). A symlinked settings file (dotfile
/// managers) is written through to its target, and the file keeps its permissions (it may
/// hold an API key).
fn write_settings(path: &Path, value: &Value) -> Result<(), String> {
    let is_link = std::fs::symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    let target = if is_link {
        std::fs::canonicalize(path).map_err(|e| format!("Cannot follow the link {}: {e}", path.display()))?
    } else {
        path.to_path_buf()
    };
    let permissions = std::fs::metadata(&target).ok().map(|m| m.permissions());
    if permissions.is_some() {
        let backup = backup_path(path);
        if !backup.exists() {
            std::fs::copy(&target, &backup).map_err(|e| format!("Cannot back up {}: {e}", path.display()))?;
        }
    }
    let dir = target.parent().ok_or_else(|| format!("No folder for {}", target.display()))?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())? + "\n";
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.gitsu-{}.tmp", std::process::id()));
    let written = (|| -> std::io::Result<()> {
        std::fs::write(&tmp, &text)?;
        if let Some(p) = &permissions {
            std::fs::set_permissions(&tmp, p.clone())?;
        }
        std::fs::rename(&tmp, &target)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Cannot write {}: {e}", target.display()));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HooksState {
    pub installed: bool,
    pub settings_path: String,
    /// The copy made before Gitsu last changed the file, when there is one.
    pub backup_path: Option<String>,
    /// Why the state could not be read (e.g. invalid JSON).
    pub error: Option<String>,
}

pub fn state_at(path: &Path) -> HooksState {
    let backup = backup_path(path);
    let (installed, error) = match read_settings(path) {
        Ok(v) => (has_hooks(&v), None),
        Err(e) => (false, Some(e)),
    };
    HooksState {
        installed,
        settings_path: path.to_string_lossy().into_owned(),
        backup_path: backup.exists().then(|| backup.to_string_lossy().into_owned()),
        error,
    }
}

/// Adds Gitsu's hooks (idempotent: an up-to-date file is not touched).
pub fn install_at(path: &Path, command: &str) -> Result<HooksState, String> {
    install_events_at(path, command, EVENTS)
}

pub fn install_events_at(path: &Path, command: &str, events: &[(&str, Option<&str>)]) -> Result<HooksState, String> {
    let current = read_settings(path)?;
    let mut next = current.clone();
    add_hooks_for(&mut next, command, events)?;
    if next != current {
        write_settings(path, &next)?;
    }
    Ok(state_at(path))
}

/// Removes Gitsu's hooks only; the file is untouched when there are none.
pub fn uninstall_at(path: &Path) -> Result<HooksState, String> {
    if !path.exists() {
        return Ok(state_at(path));
    }
    let mut value = read_settings(path)?;
    if remove_hooks(&mut value) > 0 {
        write_settings(path, &value)?;
    }
    Ok(state_at(path))
}

// ── Reporter script ─────────────────────────────────────────────────────────

/// `<config>/agent-status`: the script, and `events/` where it drops events.
pub fn status_dir() -> Result<PathBuf, String> {
    Ok(crate::settings_manager::config_dir()?.join("agent-status"))
}

pub fn events_dir() -> Result<PathBuf, String> {
    Ok(status_dir()?.join("events"))
}

// The reporters keep only what the status needs — the event name, the session id, the folder,
// the tool name of tool events and the text of notifications — taken from the first 64 KiB of
// the input (Claude Code writes those fields before the tool input). Prompts, tool input and
// tool output are never written anywhere. The rest of the input is read and discarded.

const SH_SCRIPT: &str = r##"#!/bin/sh
# Written by Gitsu (gitsu-agent-status): reports Claude Code hook events of sessions started
# in a Gitsu terminal. Keeps only the event name, session id, folder, tool name and
# notification text. No output, no network, always exits 0.
case "$GITSU_TERMINAL" in
  ''|*[!0-9a-fA-F-]*) cat >/dev/null 2>&1; exit 0 ;;
esac
input=$(head -c 65536 2>/dev/null)
cat >/dev/null 2>&1
field() {
  printf '%s' "$input" | grep -o -E '"'"$1"'"[[:space:]]*:[[:space:]]*"([^"\\]|\\.)*"' 2>/dev/null \
    | head -n 1 | sed -E 's/^"[a-z_]+"[[:space:]]*:[[:space:]]*//'
}
event=$(field hook_event_name)
[ -n "$event" ] || exit 0
json="\"hook_event_name\":$event"
keys="session_id cwd"
case "$event" in
  '"PreToolUse"'|'"PostToolUse"'|'"PermissionRequest"') keys="$keys tool_name" ;;
  '"Notification"') keys="$keys notification_type message" ;;
esac
for key in $keys; do
  value=$(field "$key")
  [ -n "$value" ] && json="$json,\"$key\":$value"
done
dir=__DIR__
tmp="$dir/.$$.tmp"
printf '{"terminal":"%s","event":{%s}}\n' "$GITSU_TERMINAL" "$json" >"$tmp" 2>/dev/null \
  && mv -f "$tmp" "$dir/$(date +%s)-$$.json" 2>/dev/null
rm -f "$tmp" 2>/dev/null
exit 0
"##;

const PS_SCRIPT: &str = r##"# Written by Gitsu (gitsu-agent-status): reports Claude Code hook events of sessions started
# in a Gitsu terminal. Keeps only the event name, session id, folder, tool name and
# notification text. No output, no network, always exits 0.
$ErrorActionPreference = 'SilentlyContinue'
try {
  $stdin = [Console]::OpenStandardInput()
  $buffer = New-Object byte[] 65536
  $read = 0
  while ($read -lt $buffer.Length) {
    $n = $stdin.Read($buffer, $read, $buffer.Length - $read)
    if ($n -le 0) { break }
    $read += $n
  }
  $sink = New-Object byte[] 65536
  while ($stdin.Read($sink, 0, $sink.Length) -gt 0) {}
  $id = $env:GITSU_TERMINAL
  if ($id -match '^[0-9a-fA-F-]{36}$') {
    $text = [Text.Encoding]::UTF8.GetString($buffer, 0, $read)
    function Field($key) {
      $m = [regex]::Match($text, '"' + $key + '"\s*:\s*("(?:[^"\\]|\\.)*")')
      if ($m.Success) { return $m.Groups[1].Value }
      return $null
    }
    $event = Field 'hook_event_name'
    if ($event) {
      $keys = @('session_id', 'cwd')
      if ($event -eq '"PreToolUse"' -or $event -eq '"PostToolUse"' -or $event -eq '"PermissionRequest"') { $keys += 'tool_name' }
      if ($event -eq '"Notification"') { $keys += 'notification_type', 'message' }
      $fields = @('"hook_event_name":' + $event)
      foreach ($key in $keys) {
        $value = Field $key
        if ($value) { $fields += '"' + $key + '":' + $value }
      }
      $json = '{"terminal":"' + $id + '","event":{' + ($fields -join ',') + '}}' + "`n"
      $dir = __DIR__
      $name = [DateTime]::UtcNow.Ticks.ToString() + '-' + $PID
      $tmp = Join-Path $dir ('.' + $name + '.tmp')
      [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding $false))
      Move-Item -LiteralPath $tmp -Destination (Join-Path $dir ($name + '.json')) -Force
    }
  }
} catch {}
exit 0
"##;

fn sh_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// The reporter script for this platform, with the events folder written in.
pub fn script_text(events: &Path, windows: bool) -> String {
    let dir = events.to_string_lossy();
    if windows {
        PS_SCRIPT.replace("__DIR__", &ps_single_quote(&dir))
    } else {
        SH_SCRIPT.replace("__DIR__", &sh_single_quote(&dir))
    }
}

/// Windows reporter for agents that read the hook's stdout as JSON (Codex): same script, then
/// an empty JSON object so the answer is never mistaken for plain text.
pub fn script_text_json(events: &Path, windows: bool) -> String {
    let text = script_text(events, windows);
    if windows {
        let trimmed = text.trim_end();
        if let Some(head) = trimmed.strip_suffix("exit 0") {
            return format!("{head}Write-Output '{{}}'\nexit 0\n");
        }
    }
    text
}

/// The PowerShell code of a Windows hook command: runs `script` only when the session runs in
/// a Gitsu terminal and the script still exists; otherwise it does nothing, answering `{}` when
/// the agent reads the hook's stdout as JSON. No `$` anywhere, so the command survives being
/// parsed by cmd, PowerShell or sh before it reaches powershell.exe.
pub fn ps_guarded_script(script: &Path, json_answer: bool) -> Result<String, String> {
    let path = script.to_string_lossy().replace('\\', "/");
    if path.contains(['"', '$', '`', '%', '!', '\n', '\r']) {
        return Err(format!("The Gitsu config folder path cannot be used in a hook command: {path}"));
    }
    let quoted = ps_single_quote(&path);
    let otherwise = if json_answer { " else { Write-Output '{}' }" } else { "" };
    Ok(format!(
        "& {{ if ([Environment]::GetEnvironmentVariable('GITSU_TERMINAL') -and (Test-Path -LiteralPath {quoted})) {{ & {quoted} }}{otherwise} }}"
    ))
}

/// Windows hook command for agents whose hooks run in an unknown shell (Codex) or in
/// PowerShell (Copilot): the guarded script of `ps_guarded_script` run by powershell.exe.
pub fn windows_guarded_command(script: &Path, json_answer: bool) -> Result<String, String> {
    let code = ps_guarded_script(script, json_answer)?;
    Ok(format!("powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"{code}\""))
}

/// The command Codex runs. Unix: the Claude form plus an empty JSON answer. Windows: the
/// shell-agnostic guarded command (it answers `{}` itself).
pub fn codex_hook_command(script: &Path, windows: bool) -> Result<String, String> {
    if !windows {
        let base = hook_command(script, false)?;
        return Ok(base.strip_suffix("; true").map(|b| format!("{b}; echo '{{}}'")).unwrap_or(base));
    }
    windows_guarded_command(script, true)
}

/// The hook command running `script`. Hooks are global (every Claude Code session on the
/// machine runs them), so the command first checks, in the shell Claude Code runs hooks with
/// (sh / bash, Git Bash on Windows), that the session runs in a Gitsu terminal and that the
/// script still exists: anywhere else nothing is started (no PowerShell), and nothing fails
/// once Gitsu is gone. Paths needing more than double quotes are refused.
pub fn hook_command(script: &Path, windows: bool) -> Result<String, String> {
    let path = script.to_string_lossy().replace('\\', "/");
    if path.contains(['"', '$', '`', '%', '!', '\n', '\r']) {
        return Err(format!("The Gitsu config folder path cannot be used in a hook command: {path}"));
    }
    let run = if windows {
        format!("powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{path}\"")
    } else {
        format!("sh \"{path}\"")
    };
    Ok(format!("[ -n \"$GITSU_TERMINAL\" ] && [ -f \"{path}\" ] && {run}; true"))
}

/// Writes the script (and the events folder) and returns its path. `json_stdout` selects the
/// Windows variant that answers with an empty JSON object (own file: Claude's must stay silent).
pub fn write_reporter(json_stdout: bool) -> Result<PathBuf, String> {
    let windows = cfg!(windows);
    let dir = status_dir()?;
    let events = events_dir()?;
    std::fs::create_dir_all(&events).map_err(|e| format!("Cannot create {}: {e}", events.display()))?;
    let (name, text) = match (windows, json_stdout) {
        (true, true) => (format!("{MARKER}-json.ps1"), script_text_json(&events, true)),
        (true, false) => (format!("{MARKER}.ps1"), script_text(&events, true)),
        (false, _) => (format!("{MARKER}.sh"), script_text(&events, false)),
    };
    let script = dir.join(name);
    crate::settings_manager::write_atomic(&script, &text)?;
    Ok(script)
}

/// Writes the script (and the events folder) and returns the hook command.
pub fn prepare_reporter() -> Result<String, String> {
    hook_command(&write_reporter(false)?, cfg!(windows))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CMD: &str = "sh \"/home/me/.config/gitsu/agent-status/gitsu-agent-status.sh\"";

    fn user_settings() -> Value {
        json!({
            "model": "opus",
            "permissions": { "allow": ["Bash(ls:*)"] },
            "hooks": {
                "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "~/bin/audit.sh" }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": "notify-send done" }] }]
            }
        })
    }

    #[test]
    fn install_keeps_other_hooks_and_settings_and_is_idempotent() {
        let mut v = user_settings();
        add_hooks(&mut v, CMD).unwrap();
        assert!(has_hooks(&v));
        assert_eq!(v["model"], "opus");
        assert_eq!(v["permissions"]["allow"][0], "Bash(ls:*)");
        let pre = v["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 2);
        assert_eq!(pre[0]["hooks"][0]["command"], "~/bin/audit.sh");
        assert_eq!(pre[1]["matcher"], "*");
        assert_eq!(pre[1]["hooks"][0]["command"], CMD);
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2);
        for (event, _) in EVENTS {
            assert!(v["hooks"][event].as_array().unwrap().iter().any(|g| g["hooks"][0]["command"] == CMD), "{event}");
        }
        let once = v.clone();
        add_hooks(&mut v, CMD).unwrap();
        assert_eq!(v, once, "installing twice changes nothing");
        // Key order of the user's file is kept.
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, vec!["model", "permissions", "hooks"]);
    }

    #[test]
    fn uninstall_removes_only_gitsu_hooks() {
        let mut v = user_settings();
        add_hooks(&mut v, CMD).unwrap();
        assert_eq!(remove_hooks(&mut v), EVENTS.len());
        assert_eq!(v, user_settings());
        assert_eq!(remove_hooks(&mut v), 0);

        let mut only_ours = json!({ "theme": "dark" });
        add_hooks(&mut only_ours, CMD).unwrap();
        remove_hooks(&mut only_ours);
        assert_eq!(only_ours, json!({ "theme": "dark" }));
    }

    #[test]
    fn a_hook_sharing_a_group_with_gitsu_survives_uninstall() {
        let mut v = json!({ "hooks": { "Stop": [{ "hooks": [
            { "type": "command", "command": "mine.sh" },
            { "type": "command", "command": CMD }
        ] }] } });
        assert_eq!(remove_hooks(&mut v), 1);
        assert_eq!(v, json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }] } }));
    }

    #[test]
    fn files_are_backed_up_never_clobbered_and_left_alone_when_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".claude").join("settings.json");
        // No file yet: created, no backup.
        let state = install_at(&path, CMD).unwrap();
        assert!(state.installed && state.backup_path.is_none());

        std::fs::write(&path, serde_json::to_string_pretty(&user_settings()).unwrap()).unwrap();
        let state = install_at(&path, CMD).unwrap();
        assert!(state.installed);
        let backup = std::fs::read_to_string(state.backup_path.unwrap()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&backup).unwrap(), user_settings());

        let written = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        install_at(&path, CMD).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), written, "unchanged file not rewritten");

        let state = uninstall_at(&path).unwrap();
        assert!(!state.installed);
        let back: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(back, user_settings());

        std::fs::write(&path, "{ not json").unwrap();
        assert!(install_at(&path, CMD).unwrap_err().contains("not valid JSON"));
        assert!(uninstall_at(&path).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
        std::fs::write(&path, "[1]").unwrap();
        assert!(install_at(&path, CMD).unwrap_err().contains("not a JSON object"));
    }

    #[test]
    fn reinstalling_keeps_the_position_of_gitsu_hooks() {
        let mut v = user_settings();
        add_hooks(&mut v, CMD).unwrap();
        // The user adds a hook after Gitsu's.
        v["hooks"]["PreToolUse"].as_array_mut().unwrap().push(json!({ "matcher": "Edit", "hooks": [{ "type": "command", "command": "fmt.sh" }] }));
        let before = v.clone();
        add_hooks(&mut v, CMD).unwrap();
        assert_eq!(v, before, "reinstall with the same command changes nothing");
        add_hooks(&mut v, "sh \"/new/gitsu-agent-status.sh\"").unwrap();
        let pre = v["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 3);
        assert_eq!(pre[1]["hooks"][0]["command"], "sh \"/new/gitsu-agent-status.sh\"", "updated in place");
        assert_eq!(pre[2]["hooks"][0]["command"], "fmt.sh");
        // A duplicate and a hook of an event Gitsu no longer uses are removed.
        v["hooks"]["Stop"].as_array_mut().unwrap().push(json!({ "hooks": [gitsu_hook(CMD)] }));
        v["hooks"]["SubagentStop"] = json!([{ "hooks": [gitsu_hook(CMD)] }]);
        v["hooks"]["Empty"] = json!([]);
        add_hooks(&mut v, CMD).unwrap();
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().iter().filter(|g| g["hooks"][0]["command"] == CMD).count(), 1);
        assert!(v["hooks"].get("SubagentStop").is_none());
        assert_eq!(v["hooks"]["Empty"], json!([]), "the user's own empty list stays");
    }

    #[test]
    fn the_first_backup_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, serde_json::to_string_pretty(&user_settings()).unwrap()).unwrap();
        install_at(&path, CMD).unwrap();
        uninstall_at(&path).unwrap();
        let mut edited = user_settings();
        edited["model"] = json!("sonnet");
        std::fs::write(&path, edited.to_string()).unwrap();
        let state = install_at(&path, CMD).unwrap();
        let backup: Value = serde_json::from_str(&std::fs::read_to_string(state.backup_path.unwrap()).unwrap()).unwrap();
        assert_eq!(backup, user_settings(), "the original file, from before Gitsu's first change");
    }

    #[test]
    fn a_symlinked_settings_file_is_written_through() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("dotfiles").join("claude-settings.json");
        std::fs::create_dir_all(real.parent().unwrap()).unwrap();
        std::fs::write(&real, user_settings().to_string()).unwrap();
        let link = dir.path().join(".claude").join("settings.json");
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&real, &link);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(&real, &link);
        if made.is_err() {
            // Creating symlinks needs Developer Mode or admin rights on Windows.
            return;
        }
        install_at(&link, CMD).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "still a link");
        let through: Value = serde_json::from_str(&std::fs::read_to_string(&real).unwrap()).unwrap();
        assert!(has_hooks(&through));
    }

    #[cfg(unix)]
    #[test]
    fn permissions_of_the_settings_file_are_kept() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, user_settings().to_string()).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        install_at(&path, CMD).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        uninstall_at(&path).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn hook_commands_check_the_terminal_and_the_script_first() {
        let cmd = hook_command(Path::new(r"C:\Users\Jo Doe\AppData\Roaming\gitsu\agent-status\gitsu-agent-status.ps1"), true).unwrap();
        let path = "C:/Users/Jo Doe/AppData/Roaming/gitsu/agent-status/gitsu-agent-status.ps1";
        assert_eq!(
            cmd,
            format!("[ -n \"$GITSU_TERMINAL\" ] && [ -f \"{path}\" ] && powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{path}\"; true")
        );
        assert!(cmd.contains(MARKER));
        assert!(hook_command(Path::new("/home/$USER/x.sh"), false).is_err());
        assert_eq!(
            hook_command(Path::new("/home/me/gitsu-agent-status.sh"), false).unwrap(),
            "[ -n \"$GITSU_TERMINAL\" ] && [ -f \"/home/me/gitsu-agent-status.sh\" ] && sh \"/home/me/gitsu-agent-status.sh\"; true"
        );
        assert_eq!(gitsu_hook("x")["async"], true);
    }

    #[test]
    fn scripts_embed_the_events_folder_quoted() {
        let sh = script_text(Path::new("/home/o'brien/.config/gitsu/agent-status/events"), false);
        assert!(sh.contains(r"dir='/home/o'\''brien/.config/gitsu/agent-status/events'"));
        assert!(sh.contains(MARKER) && sh.trim_end().ends_with("exit 0"));
        let ps = script_text(Path::new(r"C:\Users\o'brien\gitsu\events"), true);
        assert!(ps.contains(r"$dir = 'C:\Users\o''brien\gitsu\events'"));
    }

    #[test]
    fn codex_gets_its_own_events_and_a_json_answer() {
        let mut v = json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }] } });
        add_hooks_for(&mut v, CMD, CODEX_EVENTS).unwrap();
        assert!(v["hooks"]["PermissionRequest"].is_array() && v["hooks"].get("Notification").is_none());
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(remove_hooks(&mut v), CODEX_EVENTS.len());
        assert_eq!(v, json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }] } }));

        let unix = codex_hook_command(Path::new("/home/me/gitsu-agent-status.sh"), false).unwrap();
        assert!(unix.ends_with("; echo '{}'") && unix.contains(MARKER), "{unix}");
        let win = codex_hook_command(Path::new(r"C:\Users\Jo\gitsu-agent-status-json.ps1"), true).unwrap();
        assert!(win.starts_with("powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"& { if ("), "{win}");
        assert!(win.contains("GetEnvironmentVariable('GITSU_TERMINAL')") && win.contains("Test-Path -LiteralPath 'C:/Users/Jo/gitsu-agent-status-json.ps1'"));
        assert!(win.contains("else { Write-Output '{}' }") && !win.contains('$') && win.contains(MARKER));
        assert!(!windows_guarded_command(Path::new("C:/x/gitsu-agent-status.ps1"), false).unwrap().contains("Write-Output"));
        assert!(codex_hook_command(Path::new("/a/$b"), true).is_err());
        let ps = script_text_json(Path::new(r"C:\e"), true);
        assert!(ps.trim_end().ends_with("Write-Output '{}'\nexit 0"), "{ps}");
        assert!(!script_text(Path::new(r"C:\e"), true).contains("Write-Output '{}'"));
    }

    #[cfg(windows)]
    #[test]
    fn the_guarded_windows_command_is_silent_outside_gitsu_and_without_the_script() {
        let dir = tempfile::tempdir().unwrap();
        let events = dir.path().join("events");
        std::fs::create_dir_all(&events).unwrap();
        let script = dir.path().join(format!("{MARKER}-json.ps1"));
        std::fs::write(&script, script_text_json(&events, true)).unwrap();
        let input = br#"{"hook_event_name":"Stop","session_id":"s"}"#;
        let run_code = |script: &Path, json: bool, terminal: Option<&str>| {
            let code = ps_guarded_script(script, json).unwrap();
            let mut c = std::process::Command::new("powershell.exe");
            c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]).arg(code);
            c.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
            match terminal { Some(t) => c.env("GITSU_TERMINAL", t), None => c.env_remove("GITSU_TERMINAL") };
            let mut child = c.spawn().unwrap();
            let mut stdin = child.stdin.take().unwrap();
            let writer = std::thread::spawn(move || { use std::io::Write; let _ = stdin.write_all(input); });
            let out = child.wait_with_output().unwrap();
            let _ = writer.join();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        assert_eq!(run_code(&script, true, None), "{}");
        assert_eq!(run_code(&script, false, None), "");
        assert!(drain(&events).is_empty());
        assert_eq!(run_code(&dir.path().join("gone.ps1"), true, Some(TERMINAL)), "{}");
        assert_eq!(run_code(&script, true, Some(TERMINAL)), "{}");
        assert_eq!(drain(&events).len(), 1, "the script ran and reported");
    }

    const TERMINAL: &str = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";

    /// A POSIX sh: the system one, or Git Bash's on Windows.
    fn posix_sh() -> Option<PathBuf> {
        if cfg!(windows) {
            [r"C:\Program Files\Git\bin\sh.exe", r"C:\Program Files\Git\usr\bin\sh.exe"].iter().map(PathBuf::from).find(|p| p.is_file())
        } else {
            Some(PathBuf::from("sh"))
        }
    }

    fn run(mut cmd: std::process::Command, terminal: Option<&str>, input: &[u8]) {
        use std::io::Write;
        cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        match terminal {
            Some(t) => cmd.env("GITSU_TERMINAL", t),
            None => cmd.env_remove("GITSU_TERMINAL"),
        };
        let mut child = cmd.spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let input = input.to_vec();
        // Written from a thread: a reporter may stop reading early.
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
        let out = child.wait_with_output().unwrap();
        let _ = writer.join();
        assert!(out.status.success(), "exit {:?}: {}", out.status, String::from_utf8_lossy(&out.stderr));
        assert!(out.stdout.is_empty(), "{}", String::from_utf8_lossy(&out.stdout));
    }

    fn drain(events: &Path) -> Vec<(String, crate::agents::status::AgentState)> {
        let mut files: Vec<PathBuf> = std::fs::read_dir(events).unwrap().map(|e| e.unwrap().path()).collect();
        files.sort();
        files
            .into_iter()
            .map(|f| {
                let text = std::fs::read_to_string(&f).unwrap();
                std::fs::remove_file(&f).unwrap();
                let state = crate::agents::status::parse_event(&text, 0).unwrap_or_else(|| panic!("unparsable event: {text}"));
                (text, state)
            })
            .collect()
    }

    /// Runs the same checks against a reporter started by `command()`.
    fn check_reporter(events: &Path, command: impl Fn() -> std::process::Command) {
        use crate::agents::status::AgentStatus;
        run(command(), None, br#"{"hook_event_name":"Stop"}"#);
        run(command(), Some("bad;id"), br#"{"hook_event_name":"Stop"}"#);
        assert!(drain(events).is_empty(), "only Gitsu terminals report");

        run(command(), Some(TERMINAL), "{\"session_id\":\"s1\",\"cwd\":\"C:\\\\\u{e9}t\u{e9}\",\"hook_event_name\":\"Stop\"}".as_bytes());
        let got = drain(events);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].1.terminal.as_str(), got[0].1.session_id.as_str(), got[0].1.cwd.as_str()), (TERMINAL, "s1", "C:\\\u{e9}t\u{e9}"));

        // Tool input is never kept, even a "message" inside it.
        run(command(), Some(TERMINAL), br#"{"session_id":"s1","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"cat secret.txt","message":"private"}}"#);
        let got = drain(events);
        assert_eq!(got[0].1.status, AgentStatus::Tool { tool: "Bash".into() });
        assert!(!got[0].0.contains("secret.txt") && !got[0].0.contains("private"), "{}", got[0].0);

        // A prompt larger than 1 MiB: still reported, the prompt never written.
        let big = format!(r#"{{"session_id":"s1","hook_event_name":"UserPromptSubmit","prompt":"my secret plan {}"}}"#, "x".repeat(2 << 20));
        run(command(), Some(TERMINAL), big.as_bytes());
        let got = drain(events);
        assert_eq!(got[0].1.status, AgentStatus::Running);
        assert!(got[0].0.len() < 1024 && !got[0].0.contains("secret plan"), "{}", got[0].0.len());

        run(command(), Some(TERMINAL), br#"{"session_id":"s1","hook_event_name":"Notification","notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"}"#);
        let got = drain(events);
        assert_eq!(got[0].1.status, AgentStatus::Permission { message: "Claude needs your permission to use Bash".into() });
    }

    #[cfg(windows)]
    #[test]
    fn the_powershell_reporter_keeps_only_status_fields() {
        let dir = tempfile::tempdir().unwrap();
        let events = dir.path().join("ev'ents");
        std::fs::create_dir_all(&events).unwrap();
        let script = dir.path().join(format!("{MARKER}.ps1"));
        std::fs::write(&script, script_text(&events, true)).unwrap();
        check_reporter(&events, || {
            let mut c = std::process::Command::new("powershell.exe");
            c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script);
            c
        });
    }

    #[test]
    fn the_sh_reporter_keeps_only_status_fields() {
        let Some(sh) = posix_sh() else { return };
        let dir = tempfile::tempdir().unwrap();
        let events = dir.path().join("ev'ents");
        std::fs::create_dir_all(&events).unwrap();
        let script = dir.path().join(format!("{MARKER}.sh"));
        std::fs::write(&script, script_text(&events, false)).unwrap();
        check_reporter(&events, || {
            let mut c = std::process::Command::new(&sh);
            c.arg(&script);
            c
        });
    }

    #[test]
    fn the_hook_command_does_nothing_outside_gitsu_and_never_fails() {
        let Some(sh) = posix_sh() else { return };
        let dir = tempfile::tempdir().unwrap();
        let events = dir.path().join("events");
        std::fs::create_dir_all(&events).unwrap();
        let script = dir.path().join(format!("{MARKER}.sh"));
        std::fs::write(&script, script_text(&events, false)).unwrap();
        let hook = |script: &Path| {
            let mut c = std::process::Command::new(&sh);
            c.arg("-c").arg(hook_command(script, false).unwrap());
            c
        };
        let input = br#"{"hook_event_name":"Stop","session_id":"s"}"#;
        run(hook(&script), None, input);
        assert!(drain(&events).is_empty());
        run(hook(&dir.path().join("gone.sh")), Some(TERMINAL), input);
        assert!(drain(&events).is_empty(), "a missing script is not an error");
        run(hook(&script), Some(TERMINAL), input);
        assert_eq!(drain(&events).len(), 1);
        // The Windows form: without a Gitsu terminal PowerShell is never started.
        let mut c = std::process::Command::new(&sh);
        c.arg("-c").arg(hook_command(&dir.path().join("gone.ps1"), true).unwrap().replace("powershell.exe", "false"));
        run(c, None, input);
    }
}
