//! Pinning the app to the Windows taskbar.
//!
//! Windows does not let setup programs pin anything. The supported way is
//! `Windows.UI.Shell.TaskbarManager.RequestPinCurrentAppAsync`, called by the
//! running app from its foreground UI thread; Windows then shows its own
//! confirmation. The setup program therefore only offers the option ("Programm
//! an die Taskleiste anheften", see `windows/installer-hooks.nsh`) and leaves
//! the marker file `pin-to-taskbar.flag` next to the program. On start the
//! interface calls [`taskbar_pin_pending`]; when it reports a pending request
//! it calls [`taskbar_pin`], which asks Windows once per Windows user.
//!
//! For desktop (non-Store) apps Microsoft makes taskbar pinning a "Limited
//! Access Feature": it only works after unlocking it with a token Microsoft
//! issues per app. Builds pick that token up from the environment variables
//! `AMF_TASKBAR_LAF_TOKEN` and `AMF_TASKBAR_LAF_ATTESTATION` at compile time.
//! Without a token (or on systems or policies that forbid pinning) the result
//! is `"unavailable"` and the interface explains how to pin the app by hand.

use serde::Serialize;
use tauri::AppHandle;

/// Name of the marker the setup program writes into the installation folder.
#[cfg_attr(not(windows), allow(dead_code))]
const MARKER: &str = "pin-to-taskbar.flag";

/// Name of the per-user file that remembers that the request was handled.
#[cfg_attr(not(windows), allow(dead_code))]
const DONE: &str = "taskbar-pin.done";

/// Outcome of a pin request, as reported to the interface.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum PinResult {
    /// The app is (now) pinned to the taskbar.
    Pinned,
    /// The user said no in Windows' confirmation.
    Declined,
    /// Windows does not offer pinning to this app (no unlock token, policy,
    /// no taskbar, too old a Windows version, …).
    Unavailable,
}

/// Whether the setup program asked for the app to be pinned and this Windows
/// user has not been asked yet. Always `false` outside Windows.
#[tauri::command]
pub fn taskbar_pin_pending(app: AppHandle) -> bool {
    imp::pending(&app)
}

/// Asks Windows to pin the app to the taskbar and remembers that this user
/// has been asked, so the setup program's request is only handled once.
#[tauri::command]
pub async fn taskbar_pin(app: AppHandle) -> PinResult {
    imp::pin(app).await
}

#[cfg(windows)]
mod imp {
    use std::path::PathBuf;
    use std::sync::mpsc;

    use tauri::{AppHandle, Manager};
    use windows::ApplicationModel::{LimitedAccessFeatureStatus, LimitedAccessFeatures};
    use windows::UI::Shell::{ITaskbarManagerDesktopAppSupportStatics, TaskbarManager};
    use windows::core::HSTRING;

    use super::{DONE, MARKER, PinResult};

    const FEATURE: &str = "com.microsoft.windows.taskbar.pin";

    fn marker() -> Option<PathBuf> {
        Some(std::env::current_exe().ok()?.parent()?.join(MARKER))
    }

    fn done_file(app: &AppHandle) -> Option<PathBuf> {
        Some(app.path().app_local_data_dir().ok()?.join(DONE))
    }

    pub fn pending(app: &AppHandle) -> bool {
        let requested = marker().is_some_and(|m| m.exists());
        let handled = done_file(app).is_some_and(|d| d.exists());
        requested && !handled
    }

    fn remember(app: &AppHandle) {
        if let Some(file) = done_file(app) {
            if let Some(dir) = file.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if let Err(e) = std::fs::write(&file, b"1") {
                log::warn!("could not remember the taskbar pin request: {e}");
            }
        }
    }

    /// Unlocks the Limited Access Feature with the token compiled into this
    /// build, if there is one. Returns whether the feature may be used.
    fn unlock() -> bool {
        let token = option_env!("AMF_TASKBAR_LAF_TOKEN").unwrap_or("");
        let attestation = option_env!("AMF_TASKBAR_LAF_ATTESTATION").unwrap_or("");
        let result = LimitedAccessFeatures::TryUnlockFeature(
            &HSTRING::from(FEATURE),
            &HSTRING::from(token),
            &HSTRING::from(attestation),
        );
        match result.and_then(|r| r.Status()) {
            Ok(status) => {
                log::info!("taskbar pinning feature status: {}", status.0);
                status == LimitedAccessFeatureStatus::Available
                    || status == LimitedAccessFeatureStatus::AvailableWithoutToken
            }
            Err(e) => {
                log::info!("taskbar pinning feature unavailable: {e}");
                false
            }
        }
    }

    /// Checks whether Windows lets this app ask for pinning. Returns a final
    /// result when there is nothing to ask.
    fn check() -> Result<(), PinResult> {
        // Desktop apps can only use TaskbarManager on Windows versions that
        // carry this marker interface.
        if windows::core::factory::<TaskbarManager, ITaskbarManagerDesktopAppSupportStatics>()
            .is_err()
        {
            log::info!("taskbar pinning is not available to desktop apps here");
            return Err(PinResult::Unavailable);
        }
        // Without an unlock token Windows may still allow it;
        // IsPinningAllowed below has the final word.
        let unlocked = unlock();
        let manager = TaskbarManager::GetDefault().map_err(|_| PinResult::Unavailable)?;
        if !manager.IsPinningAllowed().unwrap_or(false) {
            log::info!("taskbar pinning not allowed (unlocked: {unlocked})");
            return Err(PinResult::Unavailable);
        }
        if manager
            .IsCurrentAppPinnedAsync()
            .and_then(|op| op.join())
            .unwrap_or(false)
        {
            return Err(PinResult::Pinned);
        }
        Ok(())
    }

    /// Everything except the request itself runs on a worker thread; the
    /// request has to come from the foreground UI thread.
    fn request(app: &AppHandle) -> PinResult {
        if let Err(result) = check() {
            return result;
        }
        let (tx, rx) = mpsc::channel();
        let started = app.run_on_main_thread(move || {
            let op = TaskbarManager::GetDefault().and_then(|m| m.RequestPinCurrentAppAsync());
            let _ = tx.send(op);
        });
        if started.is_err() {
            return PinResult::Unavailable;
        }
        match rx.recv() {
            Ok(Ok(op)) => match op.join() {
                Ok(true) => PinResult::Pinned,
                Ok(false) => PinResult::Declined,
                Err(e) => {
                    log::warn!("taskbar pin request failed: {e}");
                    PinResult::Unavailable
                }
            },
            Ok(Err(e)) => {
                log::warn!("taskbar pin request failed: {e}");
                PinResult::Unavailable
            }
            Err(_) => PinResult::Unavailable,
        }
    }

    pub async fn pin(app: AppHandle) -> PinResult {
        remember(&app);
        let result = tauri::async_runtime::spawn_blocking(move || request(&app))
            .await
            .unwrap_or(PinResult::Unavailable);
        log::info!("taskbar pin request: {result:?}");
        result
    }
}

#[cfg(not(windows))]
mod imp {
    use super::PinResult;
    use tauri::AppHandle;

    pub fn pending(_app: &AppHandle) -> bool {
        false
    }

    pub async fn pin(_app: AppHandle) -> PinResult {
        PinResult::Unavailable
    }
}
