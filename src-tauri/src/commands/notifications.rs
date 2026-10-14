//! OS notifications for long operations that finish while Gitsu is in the background. Shown
//! from Rust, so the webview needs no notification permission of its own.

use tauri_plugin_notification::{NotificationExt, PermissionState};

fn state_name(state: PermissionState) -> &'static str {
    match state {
        PermissionState::Granted => "granted",
        PermissionState::Denied => "denied",
        _ => "prompt",
    }
}

/// "granted", "denied" or "prompt" (desktop systems always answer granted; the OS can still
/// silence Gitsu in its own notification settings).
#[tauri::command]
pub async fn cmd_notification_permission(app: tauri::AppHandle) -> Result<String, String> {
    app.notification().permission_state().map(|s| state_name(s).to_string()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_request_notification_permission(app: tauri::AppHandle) -> Result<String, String> {
    app.notification().request_permission().map(|s| state_name(s).to_string()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_notify(app: tauri::AppHandle, title: String, body: Option<String>) -> Result<(), String> {
    let title: String = title.chars().take(120).collect();
    let mut builder = app.notification().builder().title(title);
    if let Some(body) = body.filter(|b| !b.trim().is_empty()) {
        builder = builder.body(body.chars().take(400).collect::<String>());
    }
    builder.show().map_err(|e| e.to_string())
}
