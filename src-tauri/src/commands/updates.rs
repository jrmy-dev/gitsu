//! Release notes after an update, update checks and installation (see `updates.rs`).

use super::repo::blocking;
use crate::updates::{self, Updates};
use serde::Serialize;
use tauri::{Emitter, Manager};

/// The version whose release notes were last shown, when Gitsu was updated since (the notes
/// from that version on are worth showing); records the running version.
#[tauri::command]
pub async fn cmd_take_whats_new(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let current = app.package_info().version.clone();
    blocking(move || updates::update_state(|state| updates::take_whats_new(state, &current))).await
}

#[derive(Debug, Clone, Serialize)]
pub struct AvailableUpdate {
    pub version: String,
    pub current: String,
    pub notes: Option<String>,
    /// The release page (opened in the browser).
    pub url: String,
    pub date: Option<i64>,
    /// Signed build: Gitsu can download, verify and install it.
    pub can_install: bool,
    /// Signed build whose installer for this platform is not in `latest.json` yet (still
    /// uploading after the release was published): the UI checks again sooner.
    pub installer_pending: bool,
}

fn release_page(version: &str) -> String {
    format!("{}/tag/v{}", updates::RELEASES_PAGE, version)
}

async fn latest_release(current: &str) -> Result<updates::ReleaseInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("Gitsu/{}", current))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(updates::RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Cannot reach GitHub: {}", e))?;
    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| format!("Cannot read GitHub's answer: {}", e))?;
    updates::release_from_response(status, &body)
}

/// Looks for a newer version: the signed `latest.json` in install mode, the GitHub release
/// otherwise. `manual`: a skipped or postponed version is offered anyway.
#[tauri::command]
pub async fn cmd_check_for_update(app: tauri::AppHandle, manual: Option<bool>) -> Result<Option<AvailableUpdate>, String> {
    let manual = manual.unwrap_or(false);
    let current = app.package_info().version.clone();
    let state = blocking(|| Ok(updates::load_state())).await?;
    let now = chrono::Utc::now().timestamp();
    let updates_state = app.state::<Updates>();

    if updates_state.can_install {
        use tauri_plugin_updater::UpdaterExt;
        let checked = match app.updater() {
            Ok(updater) => updater.check().await.map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        };
        match checked {
            Ok(found) => {
                let Some(update) = found else { return Ok(None) };
                let Some(version) = updates::parse_version(&update.version) else { return Ok(None) };
                if !updates::should_offer(&state, &current, &version, now, manual) {
                    return Ok(None);
                }
                let info = AvailableUpdate {
                    version: version.to_string(),
                    current: current.to_string(),
                    notes: update.body.clone(),
                    url: release_page(&version.to_string()),
                    date: update.date.map(|d| d.unix_timestamp()),
                    can_install: true,
                    installer_pending: false,
                };
                *crate::util::lock(&updates_state.pending) = Some(update);
                return Ok(Some(info));
            }
            // No usable latest.json (a release built without the signing secret, or installers
            // still uploading after the release was published): point at the release instead
            // of failing silently.
            Err(e) => tracing::warn!(error = %e, "signed update check failed, reading the GitHub release"),
        }
    }

    let release = latest_release(&current.to_string()).await?;
    let Some(version) = updates::parse_version(&release.version) else { return Ok(None) };
    if !updates::should_offer(&state, &current, &version, now, manual) {
        return Ok(None);
    }
    Ok(Some(AvailableUpdate {
        version: release.version.clone(),
        current: current.to_string(),
        notes: release.notes,
        url: release.url,
        date: release.published_at,
        can_install: false,
        installer_pending: updates_state.can_install,
    }))
}

#[derive(Clone, Serialize)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// Installing while a push, rebase or merge runs would cut it off: on Windows the installer
/// ends Gitsu at once.
pub(crate) fn refuse_install_while_busy() -> Result<(), String> {
    if super::any_repo_busy() {
        return Err("A Git operation is running: install the update once it has finished".into());
    }
    Ok(())
}

/// Downloads the update found by the last check, verifies its signature and installs it
/// (on Windows the installer closes Gitsu). Emits `update-progress`.
#[tauri::command]
pub async fn cmd_install_update(app: tauri::AppHandle) -> Result<(), String> {
    refuse_install_while_busy()?;
    let update = crate::util::lock(&app.state::<Updates>().pending)
        .clone()
        .ok_or("No update to install: check for updates first")?;
    let mut downloaded: u64 = 0;
    let emitter = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = emitter.emit("update-progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("The update could not be downloaded: {}", e))?;
    // An operation may have started during the download.
    refuse_install_while_busy()?;
    // The Windows installer exits the process without RunEvent::Exit, which is where shells
    // are closed and SSH key passphrases wiped otherwise.
    #[cfg(windows)]
    {
        app.state::<crate::AppState>().terminal_manager.close_all();
        crate::git::auth::forget_passphrases();
    }
    update.install(bytes).map_err(|e| format!("The update could not be installed: {}", e))
}

#[tauri::command]
pub fn cmd_restart_app(app: tauri::AppHandle) {
    app.request_restart();
}

/// "Skip this version": automatic checks no longer offer it.
#[tauri::command]
pub async fn cmd_skip_update(version: String) -> Result<(), String> {
    blocking(move || {
        updates::update_state(|state| {
            state.skipped_version = Some(version);
            state.remind_after = None;
        })
    })
    .await
}

/// "Remind me later": automatic checks stay quiet for a day.
#[tauri::command]
pub async fn cmd_remind_update_later() -> Result<(), String> {
    blocking(|| updates::update_state(|state| state.remind_after = Some(chrono::Utc::now().timestamp() + updates::REMIND_LATER_SECS))).await
}
