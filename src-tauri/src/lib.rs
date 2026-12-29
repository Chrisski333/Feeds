//! AUTEVICO Mediaverse Feeds – native application shell.
//!
//! The whole user interface is a single-page React app (see `../src`). This
//! library hosts it in the operating system's web view through Tauri and adds
//! the native capabilities a sandboxed web page lacks:
//!
//! | Module          | Purpose                                                        |
//! |-----------------|----------------------------------------------------------------|
//! | [`net`]         | HTTP requests without CORS restrictions (RSS, link previews …) |
//! | [`oauth`]       | OAuth/MiAuth sign-in for Mastodon, Pixelfed, Misskey & co.     |
//! | [`updates`]     | Update checks and self-updates from GitHub releases            |
//! | [`menu`]        | The German application menu (desktop only)                     |
//! | [`platform`]    | Badges, focusing, file saving, opening links, logging          |
//!
//! The same code runs on Windows, macOS and Linux (as a binary, see
//! `main.rs`) and on Android and iOS/iPadOS (as a library loaded by the
//! generated native projects, through the `mobile_entry_point` attribute).

mod menu;
mod net;
mod oauth;
mod platform;
mod updates;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// Browser arguments for every WebView2 instance (Windows). WebView2
/// (Chromium) stops painting windows it considers occluded, and a cloaked
/// window counts as one: without `CalculateNativeWinOcclusion` disabled the
/// first screen would only be painted after the main window was uncloaked,
/// which shows up as a short white flash. The other features are the ones wry
/// disables by default (mini menu, PDF menu, SmartScreen). All web views
/// sharing a data folder must use the same arguments, so the sign-in window
/// passes them too.
#[cfg(windows)]
pub(crate) const WEBVIEW2_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion";

/// Label of the one and only main window.
pub const MAIN_WINDOW: &str = "main";

/// Environment variable that turns on the start-up self test used by CI:
/// the app exits with code 0 as soon as the interface reports that it has
/// rendered, or with code 1 if that does not happen within the time limit.
pub const SMOKE_TEST_ENV: &str = "AMF_SMOKE_TEST";

/// Environment variable with an alternative profile directory for the web
/// view (cookies, local storage, caches). Used by tests and for portable use.
pub const USER_DATA_ENV: &str = "AMF_USER_DATA";

/// Environment variable that mirrors the log file to standard output in
/// release builds (debug builds always log to the terminal).
pub const DEBUG_ENV: &str = "AMF_DEBUG";

/// Builds and runs the application. Never returns on desktop; on mobile the
/// generated Android/iOS project calls this from its activity/app delegate.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // rustls needs a process-wide crypto provider. `ring` compiles on every
    // supported platform (including Android and iOS cross builds) without
    // additional C build tools, and the Tauri updater uses it as well. rustls
    // marks it deprecated only because it lacks post-quantum key exchange.
    // Ignoring the result is fine: it only fails if a provider was already
    // installed.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    let mut builder = tauri::Builder::default();

    // A second start of the app (for example by clicking its icon again or
    // through a deep link) must not open a second, competing instance. The
    // single-instance plugin has to be registered first so that it can stop
    // the new process before anything else is set up.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            log::info!("second start detected ({args:?}), focusing the running instance");
            platform::focus_main_window(app);
        }));
    }

    builder = builder
        .plugin(platform::log_plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(
                // Remember size, position and maximized state of the main
                // window only; the sign-in window always opens centred.
                // Visibility is not restored: the main window starts hidden and
                // is shown once the interface has rendered (see `app_ready`).
                tauri_plugin_window_state::Builder::default()
                    .with_denylist(&[oauth::OAUTH_WINDOW])
                    .with_state_flags(
                        tauri_plugin_window_state::StateFlags::all()
                            - tauri_plugin_window_state::StateFlags::VISIBLE,
                    )
                    .build(),
            );
    }

    builder
        .manage(net::HttpClient::new())
        .manage(oauth::OAuthState::default())
        .manage(updates::UpdateState::default())
        .manage(menu::ZoomState::default())
        .invoke_handler(tauri::generate_handler![
            net::net_fetch,
            oauth::oauth_authorize,
            updates::update_check,
            updates::update_status,
            updates::update_download,
            updates::update_install,
            platform::app_info,
            platform::app_ready,
            platform::set_badge,
            platform::open_external,
            platform::save_file,
            platform::focus_window,
            platform::log_message,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            platform::log_startup(&handle);
            platform::arm_smoke_test_timeout(&handle);

            // Desktop: native menu bar with German labels and shortcuts.
            #[cfg(desktop)]
            menu::install(&handle)?;

            // Mobile: sign-in callbacks arrive as deep links
            // (autevico-mediaverse-feeds://oauth/callback?code=…).
            oauth::listen_for_deep_links(&handle);

            create_main_window(&handle)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running AUTEVICO Mediaverse Feeds");
}

/// Creates the main window. It is created in code rather than in
/// `tauri.conf.json` so that navigation can be filtered (external links open
/// in the default browser) and the profile directory can be overridden.
fn create_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let nav_app = app.clone();
    #[allow(unused_mut)]
    let mut builder =
        WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
            // Serve the interface from https://tauri.localhost on Windows and
            // Android (instead of http://). Embedded players such as YouTube
            // refuse to play inside pages without a secure origin and referrer.
            .use_https_scheme(true)
            // Every navigation away from the bundled interface is a link the user
            // clicked: hand it to the default browser instead of replacing the app.
            .on_navigation(move |url| {
                if platform::is_app_url(url) {
                    return true;
                }
                platform::open_in_browser(&nav_app, url.as_str());
                false
            });

    #[cfg(desktop)]
    {
        let popup_app = app.clone();
        builder = builder
            .title("AUTEVICO Mediaverse Feeds")
            .inner_size(1320.0, 900.0)
            .min_inner_size(420.0, 560.0)
            .center()
            // Start hidden: size, position and maximized state are restored
            // first and the window only appears once the interface has
            // painted, instead of flashing an empty frame with just the menu.
            .visible(false)
            // window.open() (links with target="_blank") opens the browser too.
            .on_new_window(move |url, _features| {
                platform::open_in_browser(&popup_app, url.as_str());
                tauri::webview::NewWindowResponse::Deny
            });
        #[cfg(windows)]
        {
            builder = builder.additional_browser_args(WEBVIEW2_ARGS);
        }
        // Paint the window in the page colour of the last start (light or
        // dark theme) rather than white until the interface has rendered.
        if let Some([r, g, b]) = platform::window_background(app) {
            builder = builder.background_color(tauri::window::Color(r, g, b, 255));
        }
        if let Ok(dir) = std::env::var(USER_DATA_ENV)
            && !dir.is_empty()
        {
            builder = builder.data_directory(dir.into());
        }
    }

    let window = builder.build()?;
    log::info!("main window created ({})", window.label());
    #[cfg(windows)]
    {
        platform::show_main_window_cloaked(&window);
        platform::pause_when_minimized(&window);
    }
    #[cfg(desktop)]
    platform::show_main_window_fallback(app);
    Ok(())
}

/// Convenience accessor for the main window, if it is (still) open.
pub(crate) fn main_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(MAIN_WINDOW)
}
