//! Small platform services for the interface: app information, the unread
//! badge, focusing the window, opening links, saving files and logging.
//! Also contains the start-up self test used by the CI workflow.

use std::io::Write;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

/// How long the start-up self test waits for the interface to report in.
const SMOKE_TEST_TIMEOUT: Duration = Duration::from_secs(90);

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

/// Log file `main.log` in the platform's log directory, e.g.
/// `~/Library/Logs/de.autevico.mediaversefeeds/` on macOS or
/// `%LOCALAPPDATA%\de.autevico.mediaversefeeds\logs\` on Windows. Debug
/// builds (and release builds started with `AMF_DEBUG=1`) also print to the
/// terminal.
pub fn log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

    let mut builder = tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::LogDir {
            file_name: Some("main".into()),
        }))
        .level(log::LevelFilter::Info)
        // Keep the log small: one previous file is enough for bug reports.
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepOne);
    if cfg!(debug_assertions) || std::env::var_os(crate::DEBUG_ENV).is_some() {
        builder = builder.target(Target::new(TargetKind::Stdout));
    }
    builder.build()
}

/// Writes the most important facts about this installation to the log.
pub fn log_startup(app: &AppHandle) {
    log::info!(
        "starting AUTEVICO Mediaverse Feeds {} (Tauri {}, web view {}, {} {}, {})",
        app.package_info().version,
        tauri::VERSION,
        tauri::webview_version().unwrap_or_else(|_| "?".into()),
        std::env::consts::OS,
        std::env::consts::ARCH,
        if cfg!(debug_assertions) {
            "debug"
        } else {
            "release"
        },
    );
}

/// Path of the current log file.
fn log_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_log_dir()
        .ok()
        .map(|dir| dir.join("main.log"))
}

/// Shows the log file in the file manager ("Hilfe → Protokolldatei anzeigen").
#[cfg_attr(mobile, allow(dead_code))]
pub fn reveal_log_file(app: &AppHandle) {
    if let Some(file) = log_file(app)
        && let Err(e) = app.opener().reveal_item_in_dir(&file)
    {
        log::warn!("could not reveal the log file: {e}");
    }
}

/// Lets the interface write into the same log file (uncaught errors, …).
#[tauri::command]
pub fn log_message(level: String, message: String) {
    // Cut extremely long messages (for example whole HTML pages).
    let message: String = message.chars().take(4000).collect();
    match level.as_str() {
        "error" => log::error!(target: "interface", "{message}"),
        "warn" => log::warn!(target: "interface", "{message}"),
        _ => log::info!(target: "interface", "{message}"),
    }
}

// ---------------------------------------------------------------------------
// Start-up self test (CI)
// ---------------------------------------------------------------------------

/// If `AMF_SMOKE_TEST` is set, ends the process with exit code 1 when the
/// interface has not reported readiness within [`SMOKE_TEST_TIMEOUT`].
pub fn arm_smoke_test_timeout(app: &AppHandle) {
    if std::env::var_os(crate::SMOKE_TEST_ENV).is_none() {
        return;
    }
    log::info!("self test active: waiting for the interface");
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SMOKE_TEST_TIMEOUT);
        log::error!("self test failed: the interface did not start within {SMOKE_TEST_TIMEOUT:?}");
        app.exit(1);
        // Make sure the process really ends even if the event loop hangs.
        std::thread::sleep(Duration::from_secs(5));
        std::process::exit(1);
    });
}

/// Called by the interface once its first screen has rendered. Shows the
/// main window and remembers the page colour (`background`, `[r, g, b]`) for
/// the next start. In self-test mode this ends the app successfully.
#[tauri::command]
#[cfg_attr(mobile, allow(unused_variables))]
pub fn app_ready(app: AppHandle, background: Option<[u8; 3]>) {
    log::info!("interface ready");
    #[cfg(desktop)]
    {
        if let Some(color) = background {
            save_window_background(&app, color);
        }
        show_main_window(&app);
    }
    if std::env::var_os(crate::SMOKE_TEST_ENV).is_some() {
        log::info!("self test passed");
        app.exit(0);
    }
}

// ---------------------------------------------------------------------------
// App information and window handling
// ---------------------------------------------------------------------------

/// Information shown on the "Über" page and in the settings.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    /// windows | macos | linux | android | ios
    platform: &'static str,
    arch: &'static str,
    tauri: &'static str,
    webview: String,
    /// `true` on phones and tablets.
    mobile: bool,
}

#[tauri::command]
pub fn app_info(app: AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        tauri: tauri::VERSION,
        webview: tauri::webview_version().unwrap_or_default(),
        mobile: cfg!(mobile),
    }
}

/// Brings the main window to the front (restoring it if minimized).
pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = crate::main_window(app) {
        #[cfg(desktop)]
        {
            let _ = window.unminimize();
            let _ = window.show();
        }
        let _ = window.set_focus();
    }
}

/// Shows the hidden main window on first start-up. Later calls do nothing,
/// so a reload of the interface does not steal the focus.
#[cfg(desktop)]
pub(crate) fn show_main_window(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static SHOWN: AtomicBool = AtomicBool::new(false);
    if SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = crate::main_window(app) {
        let _ = window.show();
        #[cfg(windows)]
        set_cloaked(&window, false);
        let _ = window.set_focus();
    }
}

/// Windows only: puts the still hidden main window on screen "cloaked", that
/// is shown to the system but not drawn by the desktop compositor. WebView2
/// does not paint while its window is hidden, so a window that is only shown
/// once the interface is ready would still flash an empty frame with just the
/// menu bar. Cloaked, the web view renders in the background and the window
/// appears complete when [`show_main_window`] uncloaks it.
#[cfg(windows)]
pub(crate) fn show_main_window_cloaked(window: &tauri::WebviewWindow) {
    set_cloaked(window, true);
    let _ = window.show();
}

#[cfg(windows)]
fn set_cloaked(window: &tauri::WebviewWindow, cloaked: bool) {
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAK, DwmSetWindowAttribute};
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let value: i32 = cloaked.into();
    // SAFETY: `hwnd` is the live main window; the attribute value is a BOOL
    // (4 bytes) that outlives the call.
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0 as _,
            DWMWA_CLOAK as u32,
            (&value as *const i32).cast(),
            std::mem::size_of::<i32>() as u32,
        )
    };
    if result != 0 {
        log::warn!("could not change the cloaking of the main window: {result:#x}");
    }
}

/// File in the app's configuration folder holding the last page colour.
#[cfg(desktop)]
fn window_background_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("window-background"))
}

/// The page colour of the last start as `[r, g, b]`, used to paint the main
/// window before the interface has rendered (light or dark theme).
#[cfg(desktop)]
pub(crate) fn window_background(app: &AppHandle) -> Option<[u8; 3]> {
    let text = std::fs::read_to_string(window_background_file(app)?).ok()?;
    let hex = text.trim().strip_prefix('#')?;
    let value = u32::from_str_radix(hex, 16)
        .ok()
        .filter(|_| hex.len() == 6)?;
    Some([(value >> 16) as u8, (value >> 8) as u8, value as u8])
}

#[cfg(desktop)]
fn save_window_background(app: &AppHandle, [r, g, b]: [u8; 3]) {
    let Some(file) = window_background_file(app) else {
        return;
    };
    let text = format!("#{r:02x}{g:02x}{b:02x}");
    if std::fs::read_to_string(&file).is_ok_and(|old| old.trim() == text) {
        return;
    }
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(err) = std::fs::write(&file, text) {
        log::warn!("could not save the window colour: {err}");
    }
}

/// Shows the main window after a few seconds even if the interface never
/// reports that it is ready (for example after a script error), so the app
/// cannot end up running invisibly.
#[cfg(desktop)]
pub(crate) fn show_main_window_fallback(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || show_main_window(&handle));
    });
}

#[tauri::command]
pub fn focus_window(app: AppHandle) {
    focus_main_window(&app);
}

/// Shows the number of unread notifications and messages on the app icon
/// (Dock on macOS, launcher on Linux, home screen on iOS). Windows has no
/// numeric badges; a small red dot is drawn over the taskbar icon instead.
/// Android shows badges based on notifications only, so this is a no-op there.
#[tauri::command]
pub fn set_badge(app: AppHandle, count: u32) {
    let Some(window) = crate::main_window(&app) else {
        return;
    };
    #[cfg(target_os = "windows")]
    {
        let icon = (count > 0).then(red_dot);
        let _ = window.set_overlay_icon(icon);
    }
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = window.set_badge_count((count > 0).then_some(count as i64));
    }
    #[cfg(target_os = "android")]
    {
        let _ = (window, count);
    }
}

/// A 16 × 16 px red circle used as the Windows taskbar overlay badge.
#[cfg(target_os = "windows")]
fn red_dot() -> tauri::image::Image<'static> {
    const SIZE: u32 = 16;
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    let centre = (SIZE as f32 - 1.0) / 2.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let d = ((x as f32 - centre).powi(2) + (y as f32 - centre).powi(2)).sqrt();
            // Soft edge: fully opaque inside, fading out over one pixel.
            let alpha = ((SIZE as f32 / 2.0 - d).clamp(0.0, 1.0) * 255.0) as u8;
            rgba.extend_from_slice(&[0xE5, 0x2B, 0x50, alpha]);
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/// Is `url` part of the bundled interface (as opposed to an external page)?
pub fn is_app_url(url: &url::Url) -> bool {
    match url.scheme() {
        // macOS, iOS and Linux serve the interface from tauri://localhost.
        "tauri" => true,
        // Windows and Android use https://tauri.localhost.
        "http" | "https" => {
            matches!(url.host_str(), Some("tauri.localhost"))
                // Development server (`npm run dev`).
                || (cfg!(debug_assertions) && url.host_str() == Some("localhost") && url.port() == Some(5173))
        }
        "about" | "data" | "blob" => true,
        _ => false,
    }
}

/// Stops the interface from rendering while the main window is minimized
/// (Windows).
///
/// Chromium's own occlusion detection (`CalculateNativeWinOcclusion`) would
/// do this, but it has to stay switched off: it also treats the window as
/// hidden while it is cloaked at start-up and then leaves it unpainted (see
/// `WEBVIEW2_ARGS`). Browser arguments are fixed for the lifetime of the
/// WebView2 environment, so it cannot be switched back on after the start.
/// Instead the webview is hidden while the window is minimized, as Microsoft
/// recommends for WebView2 hosts: the page then counts as hidden
/// (`document.hidden`), animations and video frames stop and timers are
/// throttled, while sound keeps playing.
#[cfg(windows)]
pub fn pause_when_minimized(window: &tauri::WebviewWindow) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static PAUSED: AtomicBool = AtomicBool::new(false);
    let w = window.clone();
    window.on_window_event(move |event| {
        // Windows reports a minimized window with a size of 0 × 0.
        if let tauri::WindowEvent::Resized(size) = event {
            let minimized = size.width == 0 && size.height == 0;
            if PAUSED.swap(minimized, Ordering::SeqCst) == minimized {
                return;
            }
            let webview: &tauri::Webview = w.as_ref();
            let result = if minimized {
                webview.hide()
            } else {
                webview.show()
            };
            if let Err(e) = result {
                log::warn!("could not change webview visibility: {e}");
            }
        }
    });
}

/// Opens an http(s) or mailto link in the default browser or mail program,
/// a `lightning:` payment request (Nostr zaps) in the Lightning wallet, or a
/// `nostrconnect:` link (NIP-46 sign-in) in the Nostr signer app.
pub fn open_in_browser(app: &AppHandle, url: &str) {
    let allowed = [
        "https://",
        "http://",
        "mailto:",
        "lightning:",
        "nostrconnect:",
    ]
    .iter()
    .any(|p| url.starts_with(p));
    if !allowed {
        log::warn!("refusing to open a link with an unsupported scheme");
        return;
    }
    if let Err(e) = app.opener().open_url(url, None::<&str>) {
        log::warn!("could not open link: {e}");
    }
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) {
    open_in_browser(&app, &url);
}

// ---------------------------------------------------------------------------
// Saving files
// ---------------------------------------------------------------------------

/// Asks for a location and saves the request body there. The suggested file
/// name arrives URL-encoded in the `x-file-name` header (the body is the raw
/// file content). Resolves to `false` if the user cancelled the dialog.
#[tauri::command]
pub async fn save_file(app: AppHandle, request: Request<'_>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_fs::{FsExt, OpenOptions};

    let InvokeBody::Raw(data) = request.body() else {
        return Err("Ungültige Daten.".into());
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            url::form_urlencoded::parse(format!("n={v}").as_bytes())
                .map(|(_, v)| v.into_owned())
                .next()
                .unwrap_or_default()
        })
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "export.json".into());

    // The dialog blocks until the user decides; this command runs on a
    // worker thread, so the interface stays responsive.
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(&name)
        .blocking_save_file()
    else {
        return Ok(false);
    };

    // The fs plugin can also write to Android content URIs and iOS
    // security-scoped URLs returned by the system file pickers.
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    let mut file = app
        .fs()
        .open(path, options)
        .map_err(|e| format!("Datei konnte nicht gespeichert werden: {e}"))?;
    file.write_all(data)
        .map_err(|e| format!("Datei konnte nicht gespeichert werden: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::is_app_url;

    #[test]
    fn recognises_the_bundled_interface() {
        assert!(is_app_url(&"tauri://localhost/settings".parse().unwrap()));
        assert!(is_app_url(&"https://tauri.localhost/".parse().unwrap()));
        assert!(!is_app_url(&"https://example.com/".parse().unwrap()));
        assert!(!is_app_url(
            &"https://tauri.localhost.evil.example/".parse().unwrap()
        ));
    }
}
