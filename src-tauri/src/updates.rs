//! Version bookkeeping and update checks.
//!
//! Two modes, chosen at startup from the build's configuration:
//! - **install**: `plugins.updater.pubkey` in `tauri.conf.json` holds a valid minisign public
//!   key; `tauri-plugin-updater` reads `latest.json` from the GitHub release, verifies the
//!   signed package and installs it.
//! - **notify only** (no key yet): the latest GitHub release is read through the REST API
//!   from Rust (the webview's CSP allows IPC only) and the user is pointed at its page.
//!
//! The state (`update_state.json`, outside `settings.json`, which the UI rewrites from its own
//! snapshot) remembers the last version whose release notes were shown, a skipped version and
//! a "remind me later" deadline.

use semver::Version;
use serde::{Deserialize, Serialize};

pub const RELEASES_API: &str = "https://api.github.com/repos/jrmy-dev/gitsu/releases/latest";
pub const RELEASES_PAGE: &str = "https://github.com/jrmy-dev/gitsu/releases";
/// "Remind me later" hides an available update this long.
pub const REMIND_LATER_SECS: i64 = 24 * 3600;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateState {
    /// The app version that last started (release notes are shown once after it changes).
    pub last_seen_version: Option<String>,
    /// "Skip this version": not offered again by automatic checks.
    pub skipped_version: Option<String>,
    /// "Remind me later": automatic checks stay quiet until then (unix seconds).
    pub remind_after: Option<i64>,
}

fn state_file() -> Result<std::path::PathBuf, String> {
    crate::settings_manager::config_file("update_state.json")
}

pub fn load_state() -> UpdateState {
    state_file().map(|f| load_state_in(&f)).unwrap_or_default()
}

fn load_state_in(file: &std::path::Path) -> UpdateState {
    std::fs::read_to_string(file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Reads, changes and saves the state under its file lock, so a check and a click on
/// "Skip this version" at the same time never drop each other's change.
pub fn update_state<R>(change: impl FnOnce(&mut UpdateState) -> R) -> Result<R, String> {
    update_state_in(&state_file()?, change)
}

fn update_state_in<R>(file: &std::path::Path, change: impl FnOnce(&mut UpdateState) -> R) -> Result<R, String> {
    let lock = crate::settings_manager::file_lock(file);
    let _guard = crate::util::lock(&lock);
    let mut state = load_state_in(file);
    let result = change(&mut state);
    let json = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic_locked(file, &json)?;
    Ok(result)
}

/// `v1.2.3` / `1.2.3` as a version.
pub fn parse_version(text: &str) -> Option<Version> {
    Version::parse(text.trim().trim_start_matches(['v', 'V'])).ok()
}

/// Records `current` as seen and returns the previously seen version when `current` is newer:
/// the release notes since that version are worth showing. A first start (nothing recorded)
/// shows nothing.
pub fn take_whats_new(state: &mut UpdateState, current: &Version) -> Option<String> {
    let previous = state.last_seen_version.as_deref().and_then(parse_version);
    state.last_seen_version = Some(current.to_string());
    previous.filter(|p| p < current).map(|p| p.to_string())
}

/// Whether `candidate` is offered: newer than `current`; for automatic checks (`manual`
/// false) also not skipped and not snoozed.
pub fn should_offer(state: &UpdateState, current: &Version, candidate: &Version, now: i64, manual: bool) -> bool {
    if candidate <= current {
        return false;
    }
    if manual {
        return true;
    }
    let skipped = state.skipped_version.as_deref().and_then(parse_version).is_some_and(|s| &s == candidate);
    let snoozed = state.remind_after.is_some_and(|t| t > now);
    !skipped && !snoozed
}

/// The latest published release, from `GET /repos/{owner}/{repo}/releases/latest`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReleaseInfo {
    pub version: String,
    pub name: Option<String>,
    pub notes: Option<String>,
    pub url: String,
    /// Unix seconds.
    pub published_at: Option<i64>,
}

/// The answer of the GitHub "latest release" endpoint.
pub fn release_from_response(status: u16, body: &str) -> Result<ReleaseInfo, String> {
    match status {
        404 => return Err("No release is published yet".into()),
        // Unauthenticated API calls are limited per IP address (shared networks hit it).
        403 | 429 => return Err("GitHub limits update checks from this network for now; try again later".into()),
        s if !(200..300).contains(&s) => return Err(format!("GitHub answered {}", s)),
        _ => {}
    }
    let json: serde_json::Value = serde_json::from_str(body).map_err(|e| format!("Unexpected answer from GitHub: {}", e))?;
    parse_release(&json)
}

pub fn parse_release(json: &serde_json::Value) -> Result<ReleaseInfo, String> {
    if json["draft"].as_bool() == Some(true) || json["prerelease"].as_bool() == Some(true) {
        return Err("The latest release is not a published, stable release".into());
    }
    let tag = json["tag_name"].as_str().ok_or("The release has no tag")?;
    let version = parse_version(tag).ok_or_else(|| format!("'{}' is not a version", tag))?;
    let url = json["html_url"]
        .as_str()
        .filter(|u| u.starts_with("https://github.com/"))
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}/tag/{}", RELEASES_PAGE, tag));
    let text = |k: &str| json[k].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let published_at = json["published_at"]
        .as_str()
        .and_then(|d| chrono::DateTime::parse_from_rfc3339(d).ok())
        .map(|d| d.timestamp());
    Ok(ReleaseInfo { version: version.to_string(), name: text("name"), notes: text("body"), url, published_at })
}

/// A minisign public key as `tauri signer generate` prints it: base64 of
/// "untrusted comment: …\n<base64 of 42 bytes starting with Ed>".
pub fn valid_pubkey(key: &str) -> bool {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let Ok(decoded) = b64.decode(key.trim()) else { return false };
    let Ok(text) = String::from_utf8(decoded) else { return false };
    let mut lines = text.lines();
    let comment_ok = lines.next().is_some_and(|l| l.starts_with("untrusted comment:"));
    let key_ok = lines.next().and_then(|l| b64.decode(l.trim()).ok()).is_some_and(|k| k.len() == 42 && k.starts_with(b"Ed"));
    comment_ok && key_ok
}

/// The updater public key of this build, when it is a real key (a build whose configuration
/// holds an empty placeholder runs in notify-only mode).
pub fn configured_pubkey(config: &tauri::Config) -> Option<String> {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .filter(|k| valid_pubkey(k))
        .map(str::to_string)
}

/// Registers the updater plugin only with a valid key: its configuration cannot load without
/// one, and an unsigned package must never be installed.
pub fn with_updater<R: tauri::Runtime>(builder: tauri::Builder<R>, pubkey: Option<&str>) -> tauri::Builder<R> {
    match pubkey {
        Some(key) => builder.plugin(tauri_plugin_updater::Builder::new().pubkey(key).build()),
        None => builder,
    }
}

/// Managed state: which mode this build runs in, and the update found by the last check
/// (install mode), kept for `cmd_install_update`.
pub struct Updates {
    pub can_install: bool,
    pub pending: std::sync::Mutex<Option<tauri_plugin_updater::Update>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn latest_release_answers() {
        let body = json!({ "tag_name": "v1.4.0", "html_url": "https://github.com/jrmy-dev/gitsu/releases/tag/v1.4.0", "draft": false, "prerelease": false }).to_string();
        assert_eq!(release_from_response(200, &body).unwrap().version, "1.4.0");
        assert_eq!(release_from_response(404, "").unwrap_err(), "No release is published yet");
        for limited in [403, 429] {
            assert!(release_from_response(limited, "{}").unwrap_err().contains("try again later"), "{limited}");
        }
        assert_eq!(release_from_response(502, "").unwrap_err(), "GitHub answered 502");
        assert!(release_from_response(200, "<html>").unwrap_err().starts_with("Unexpected answer from GitHub"));
        assert!(release_from_response(200, "{}").unwrap_err().contains("no tag"));
    }

    #[test]
    fn state_changes_are_saved_under_the_file_lock() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("update_state.json");
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let file = file.clone();
                std::thread::spawn(move || {
                    update_state_in(&file, |s| {
                        let n: i64 = s.remind_after.unwrap_or(0);
                        s.remind_after = Some(n + 1);
                        i
                    })
                    .unwrap()
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(load_state_in(&file).remind_after, Some(8), "no change lost");
    }

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn release_notes_once_after_an_update() {
        let mut state = UpdateState::default();
        assert_eq!(take_whats_new(&mut state, &v("0.2.0")), None, "first start");
        assert_eq!(state.last_seen_version.as_deref(), Some("0.2.0"));
        assert_eq!(take_whats_new(&mut state, &v("0.2.0")), None, "same version");
        assert_eq!(take_whats_new(&mut state, &v("0.3.1")), Some("0.2.0".into()), "updated");
        assert_eq!(take_whats_new(&mut state, &v("0.3.1")), None, "shown once");
        assert_eq!(take_whats_new(&mut state, &v("0.3.0")), None, "a downgrade shows nothing");
        assert_eq!(state.last_seen_version.as_deref(), Some("0.3.0"));
        state.last_seen_version = Some("garbage".into());
        assert_eq!(take_whats_new(&mut state, &v("0.4.0")), None);
    }

    #[test]
    fn versions_with_or_without_v() {
        assert_eq!(parse_version("v1.2.3"), Some(Version::new(1, 2, 3)));
        assert_eq!(parse_version(" 0.10.0 "), Some(Version::new(0, 10, 0)));
        assert!(parse_version("1.2").is_none());
        assert!(parse_version("v1.0.0-beta.1").unwrap() < Version::new(1, 0, 0));
        assert!(v("0.10.0") > v("0.9.9"), "numeric, not lexical");
    }

    #[test]
    fn offer_skip_and_remind_later() {
        let now = 1_000_000;
        let mut state = UpdateState::default();
        let current = v("0.2.0");
        assert!(should_offer(&state, &current, &v("0.3.0"), now, false));
        assert!(!should_offer(&state, &current, &v("0.2.0"), now, false), "same version");
        assert!(!should_offer(&state, &current, &v("0.1.9"), now, true), "older, even manually");

        state.skipped_version = Some("v0.3.0".into());
        assert!(!should_offer(&state, &current, &v("0.3.0"), now, false), "skipped");
        assert!(should_offer(&state, &current, &v("0.3.1"), now, false), "a newer version is offered again");
        assert!(should_offer(&state, &current, &v("0.3.0"), now, true), "a manual check shows it anyway");

        state.skipped_version = None;
        state.remind_after = Some(now + REMIND_LATER_SECS);
        assert!(!should_offer(&state, &current, &v("0.3.0"), now, false), "reminded later");
        assert!(should_offer(&state, &current, &v("0.3.0"), now + REMIND_LATER_SECS + 1, false));
        assert!(should_offer(&state, &current, &v("0.3.0"), now, true));
    }

    #[test]
    fn github_release_json() {
        let release = json!({
            "tag_name": "v0.3.0",
            "name": "v0.3.0",
            "html_url": "https://github.com/jrmy-dev/gitsu/releases/tag/v0.3.0",
            "body": "## Features\n\n* per-repository settings\n",
            "draft": false,
            "prerelease": false,
            "published_at": "2026-10-20T08:30:00Z",
            "assets": []
        });
        let info = parse_release(&release).unwrap();
        assert_eq!(info.version, "0.3.0");
        assert_eq!(info.url, "https://github.com/jrmy-dev/gitsu/releases/tag/v0.3.0");
        assert!(info.notes.unwrap().contains("per-repository"));
        assert_eq!(info.published_at, Some(1_792_485_000));

        let mut odd = release.clone();
        odd["html_url"] = json!("https://evil.example/x");
        odd["body"] = json!("   ");
        let info = parse_release(&odd).unwrap();
        assert_eq!(info.url, "https://github.com/jrmy-dev/gitsu/releases/tag/v0.3.0", "only GitHub pages are opened");
        assert!(info.notes.is_none());

        for bad in [json!({ "tag_name": "nightly" }), json!({}), json!({ "tag_name": "v1.0.0", "prerelease": true }), json!({ "tag_name": "v1.0.0", "draft": true })] {
            assert!(parse_release(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn public_key_detection() {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        let mut raw = b"Ed".to_vec();
        raw.extend([7u8; 40]);
        let file = format!("untrusted comment: minisign public key: ABCDEF\n{}\n", b64.encode(&raw));
        let key = b64.encode(file);
        assert!(valid_pubkey(&key));
        assert!(!valid_pubkey(""), "empty placeholder");
        assert!(!valid_pubkey("REPLACE_WITH_PUBKEY"));
        assert!(!valid_pubkey(&b64.encode("untrusted comment: x\nnot-base64!")));
        assert!(!valid_pubkey(&b64.encode(format!("comment\n{}", b64.encode(&raw)))));

        let mut config: tauri::Config = serde_json::from_value(json!({ "identifier": "com.example.test" })).unwrap();
        assert_eq!(configured_pubkey(&config), None, "no updater configuration");
        config.plugins.0.insert("updater".into(), json!({ "endpoints": [], "pubkey": "" }));
        assert_eq!(configured_pubkey(&config), None, "placeholder");
        config.plugins.0.insert("updater".into(), json!({ "endpoints": [], "pubkey": key.clone() }));
        assert_eq!(configured_pubkey(&config), Some(key));
    }

    #[test]
    fn release_builds_carry_the_signing_key() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        assert!(valid_pubkey(updater["pubkey"].as_str().unwrap_or_default()), "updater pubkey");
        assert_eq!(updater["endpoints"], json!(["https://github.com/jrmy-dev/gitsu/releases/latest/download/latest.json"]));
    }
}
