//! Update checks and self-updates.
//!
//! New versions are published as GitHub releases (tag `v<version>`). Each
//! release carries a `latest.json` manifest with download URLs and minisign
//! signatures for every desktop package (written by the CI workflow).
//!
//! * **Windows (installer), macOS, Linux AppImage/.deb/.rpm:** the Tauri
//!   updater downloads the new package, verifies its signature against the
//!   public key in `tauri.conf.json` and installs it; the app then restarts.
//! * **Everything else** (Arch package, Windows portable ZIP, Android,
//!   iOS/iPadOS): the app asks the GitHub API for the newest release and
//!   offers a download link instead.
//!
//! The interface (`src/components/UpdateNotice.tsx`, settings page) decides
//! when to check (after start and every six hours, if enabled) and talks to
//! this module through the `update_*` commands and listens for
//! `update-status` events carrying an [`UpdateStatus`].

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

/// GitHub repository the releases come from.
const REPOSITORY: &str = "Chrisski333/Feeds";

/// Event name used to push status changes to the interface.
const STATUS_EVENT: &str = "update-status";

/// The update state shown in the interface. Mirrors `UpdateStatus` in
/// `src/lib/native.ts`.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// idle | checking | none | available | downloading | downloaded | error
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    /// `true` if the app can install the update itself, otherwise `url`
    /// points to the download.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_install: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl UpdateStatus {
    fn simple(state: &'static str) -> Self {
        Self {
            state,
            ..Default::default()
        }
    }
    fn error(message: impl Into<String>) -> Self {
        Self {
            state: "error",
            message: Some(message.into()),
            ..Default::default()
        }
    }
}

/// Mutable updater state shared between the commands.
#[derive(Default)]
pub struct UpdateState {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    status: UpdateStatus,
    /// The update found by the Tauri updater (self-updating packages only).
    #[cfg(desktop)]
    pending: Option<tauri_plugin_updater::Update>,
    /// Downloaded and verified package, ready to be installed.
    #[cfg(desktop)]
    bytes: Option<Vec<u8>>,
}

/// Stores a new status and pushes it to the interface.
fn set_status(app: &AppHandle, status: UpdateStatus) -> UpdateStatus {
    let state = app.state::<UpdateState>();
    state.inner.lock().unwrap_or_else(|e| e.into_inner()).status = status.clone();
    let _ = app.emit(STATUS_EVENT, &status);
    status
}

fn current_status(app: &AppHandle) -> UpdateStatus {
    app.state::<UpdateState>()
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .status
        .clone()
}

/// Returns the last known status without checking again.
#[tauri::command]
pub fn update_status(state: State<'_, UpdateState>) -> UpdateStatus {
    state
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .status
        .clone()
}

/// Looks for a newer version. `manual` is `true` when the user pressed the
/// button: errors are then shown instead of silently ignored.
#[tauri::command]
pub async fn update_check(app: AppHandle, manual: Option<bool>) -> UpdateStatus {
    check(&app, manual.unwrap_or(false)).await
}

async fn check(app: &AppHandle, manual: bool) -> UpdateStatus {
    if cfg!(debug_assertions) {
        return if manual {
            set_status(
                app,
                UpdateStatus::error("Updates gibt es nur in der installierten App."),
            )
        } else {
            current_status(app)
        };
    }
    set_status(app, UpdateStatus::simple("checking"));

    let result = if can_self_update() {
        check_with_updater(app).await
    } else {
        check_github(app).await
    };
    match result {
        Ok(status) => set_status(app, status),
        Err(message) => {
            log::warn!("update check failed: {message}");
            if manual {
                set_status(app, UpdateStatus::error(message))
            } else {
                set_status(
                    app,
                    UpdateStatus {
                        state: "idle",
                        message: Some(message),
                        ..Default::default()
                    },
                )
            }
        }
    }
}

/// Can this installation replace itself? Only packages the Tauri updater
/// knows how to install, and only where the matching tool exists (an Arch
/// package is built from the .deb contents and marked as `Pacman` by the CI
/// workflow, which the updater cannot install).
fn can_self_update() -> bool {
    #[cfg(desktop)]
    {
        use tauri::utils::{config::BundleType, platform::bundle_type};
        match bundle_type() {
            Some(
                BundleType::Nsis
                | BundleType::Msi
                | BundleType::App
                | BundleType::Dmg
                | BundleType::AppImage,
            ) => true,
            Some(BundleType::Deb) => std::path::Path::new("/usr/bin/dpkg").exists(),
            Some(BundleType::Rpm) => std::path::Path::new("/usr/bin/rpm").exists(),
            _ => false,
        }
    }
    #[cfg(mobile)]
    {
        false
    }
}

/// Self-updating packages: ask the Tauri updater (reads `latest.json`).
#[cfg(desktop)]
async fn check_with_updater(app: &AppHandle) -> Result<UpdateStatus, String> {
    use tauri_plugin_updater::UpdaterExt;

    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await.map_err(describe_updater_error)? {
        Some(update) => {
            let status = UpdateStatus {
                state: "available",
                version: Some(update.version.clone()),
                notes: update.body.clone(),
                can_install: Some(true),
                ..Default::default()
            };
            let state = app.state::<UpdateState>();
            let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.pending = Some(update);
            inner.bytes = None;
            Ok(status)
        }
        None => Ok(UpdateStatus {
            state: "none",
            version: Some(app.package_info().version.to_string()),
            ..Default::default()
        }),
    }
}

#[cfg(mobile)]
async fn check_with_updater(app: &AppHandle) -> Result<UpdateStatus, String> {
    check_github(app).await
}

#[cfg(desktop)]
fn describe_updater_error(e: tauri_plugin_updater::Error) -> String {
    let text = e.to_string();
    if text.contains("404") {
        "Keine veröffentlichten Versionen gefunden.".into()
    } else {
        text
    }
}

/// The parts of a GitHub release this module needs.
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

/// All other installations: compare with the newest GitHub release and offer
/// the matching download (APK on Android, IPA on iOS, release page otherwise).
async fn check_github(app: &AppHandle) -> Result<UpdateStatus, String> {
    let client = &app.state::<crate::net::HttpClient>().0;
    let res = client
        .get(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases/latest"
        ))
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("GitHub ist nicht erreichbar: {e}"))?;
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("Keine veröffentlichten Versionen gefunden.".into());
    }
    if !res.status().is_success() {
        return Err(format!("GitHub antwortete mit {}", res.status()));
    }
    let release: Release = res
        .json()
        .await
        .map_err(|e| format!("Unerwartete Antwort von GitHub: {e}"))?;
    let latest = release.tag_name.trim_start_matches('v').to_string();
    let current = app.package_info().version.to_string();
    if !is_newer(&latest, &current) {
        return Ok(UpdateStatus {
            state: "none",
            version: Some(current),
            ..Default::default()
        });
    }
    let suffix = if cfg!(target_os = "android") {
        Some(".apk")
    } else if cfg!(target_os = "ios") {
        Some(".ipa")
    } else {
        None
    };
    let url = suffix
        .and_then(|s| release.assets.iter().find(|a| a.name.ends_with(s)))
        .map(|a| a.browser_download_url.clone())
        .unwrap_or(release.html_url);
    Ok(UpdateStatus {
        state: "available",
        version: Some(latest),
        notes: release.body,
        can_install: Some(false),
        url: Some(url),
        ..Default::default()
    })
}

/// Compares two dotted version numbers (`2.0.10` > `2.0.9`).
fn is_newer(candidate: &str, current: &str) -> bool {
    let parse = |v: &str| -> Vec<u64> {
        v.split(['.', '-', '+'])
            .map_while(|p| p.parse().ok())
            .collect()
    };
    let (a, b) = (parse(candidate), parse(current));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x > y;
        }
    }
    false
}

/// Starts the download of an available update – or, where the app cannot
/// update itself, opens the download page in the browser.
#[tauri::command]
pub async fn update_download(app: AppHandle) -> UpdateStatus {
    let status = current_status(&app);
    if status.state != "available" {
        return status;
    }
    if status.can_install != Some(true) {
        let url = status
            .url
            .clone()
            .unwrap_or_else(|| format!("https://github.com/{REPOSITORY}/releases/latest"));
        crate::platform::open_in_browser(&app, &url);
        return status;
    }
    start_download(&app, status)
}

#[cfg(desktop)]
fn start_download(app: &AppHandle, status: UpdateStatus) -> UpdateStatus {
    let update = app
        .state::<UpdateState>()
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .pending
        .clone();
    let Some(update) = update else {
        return set_status(
            app,
            UpdateStatus::error("Bitte zuerst erneut nach Updates suchen."),
        );
    };
    let downloading = set_status(
        app,
        UpdateStatus {
            state: "downloading",
            percent: Some(0),
            ..status.clone()
        },
    );

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut received = 0usize;
        let mut last_percent = 0u8;
        let progress_app = app.clone();
        let progress_status = status.clone();
        let result = update
            .download(
                move |chunk, total| {
                    received += chunk;
                    if let Some(total) = total.filter(|t| *t > 0) {
                        let percent = ((received as u64 * 100) / total).min(100) as u8;
                        // Only emit when the visible number changes.
                        if percent != last_percent {
                            last_percent = percent;
                            set_status(
                                &progress_app,
                                UpdateStatus {
                                    state: "downloading",
                                    percent: Some(percent),
                                    ..progress_status.clone()
                                },
                            );
                        }
                    }
                },
                || log::info!("update downloaded"),
            )
            .await;
        match result {
            Ok(bytes) => {
                app.state::<UpdateState>()
                    .inner
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .bytes = Some(bytes);
                set_status(
                    &app,
                    UpdateStatus {
                        state: "downloaded",
                        version: status.version.clone(),
                        ..Default::default()
                    },
                );
            }
            Err(e) => {
                log::error!("update download failed: {e}");
                set_status(
                    &app,
                    UpdateStatus::error(format!("Download fehlgeschlagen: {e}")),
                );
            }
        }
    });
    downloading
}

#[cfg(mobile)]
fn start_download(app: &AppHandle, status: UpdateStatus) -> UpdateStatus {
    let _ = app;
    status
}

/// Installs the downloaded update and restarts the app.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let (update, bytes) = {
            let state = app.state::<UpdateState>();
            let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            (inner.pending.clone(), inner.bytes.take())
        };
        let (Some(update), Some(bytes)) = (update, bytes) else {
            return Err("Es liegt kein heruntergeladenes Update vor.".into());
        };
        log::info!("installing update {}", update.version);
        update
            .install(bytes)
            .map_err(|e| format!("Installation fehlgeschlagen: {e}"))?;
        // On Windows the installer has already taken over and ended the app;
        // everywhere else the new version starts now.
        app.restart();
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err("Auf diesem Gerät wird das Update über den Download installiert.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn compares_versions_numerically() {
        assert!(is_newer("2.0.10", "2.0.9"));
        assert!(is_newer("2.1.0", "2.0.99"));
        assert!(!is_newer("2.0.0", "2.0.0"));
        assert!(!is_newer("1.9.9", "2.0.0"));
    }
}
