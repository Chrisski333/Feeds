//! OAuth / MiAuth sign-in.
//!
//! Mastodon, Pixelfed, GoToSocial, Akkoma, Misskey and similar servers let
//! the user sign in on the server's own web page, which finally redirects to
//! a *redirect URI* chosen by the app, carrying the authorization code.
//!
//! * **Desktop:** the server page opens in a separate, small app window. The
//!   window watches every navigation; as soon as the server redirects to
//!   [`DESKTOP_REDIRECT_BASE`], the address is captured, the window closes and
//!   the code is handed to the interface. The redirect target never has to
//!   exist – nothing is ever loaded from it.
//! * **Android / iOS:** embedded web views are not trusted for sign-ins by
//!   many servers (and Apple's guidelines discourage them), so the page opens
//!   in the system browser. The server then redirects to the custom URL
//!   scheme [`MOBILE_REDIRECT_BASE`], the operating system hands that link
//!   to the app (deep link), and [`listen_for_deep_links`] completes the
//!   pending sign-in.

use std::sync::{Arc, Mutex};
#[cfg(mobile)]
use std::time::Duration;

use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

/// Window label of the desktop sign-in window.
pub const OAUTH_WINDOW: &str = "oauth";

/// Redirect base used on desktop (mirrored by `NATIVE_REDIRECT_BASE` in
/// `src/lib/native.ts`). It points to a port nobody listens on;
/// the sign-in window intercepts the navigation before anything is loaded.
#[allow(dead_code)]
pub const DESKTOP_REDIRECT_BASE: &str = "http://localhost/autevico-mediaverse-feeds";

/// Redirect base used on phones and tablets: a custom URL scheme registered
/// for the app in `tauri.conf.json` (`plugins > deep-link > mobile`).
#[allow(dead_code)]
pub const MOBILE_REDIRECT_BASE: &str = "autevico-mediaverse-feeds://auth";

/// How long a sign-in in the system browser may take before it is given up.
#[cfg(mobile)]
const MOBILE_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// Result channel of the sign-in that is currently in progress.
type Pending = Arc<Mutex<Option<(String, oneshot::Sender<Result<String, String>>)>>>;

/// At most one sign-in can be in progress; starting a new one cancels the
/// previous one.
#[derive(Default)]
pub struct OAuthState {
    pending: Pending,
}

/// Completes the pending sign-in if `url` is the expected redirect. Returns
/// `true` when the URL was consumed.
fn complete(pending: &Pending, url: &str) -> bool {
    let mut guard = pending.lock().unwrap_or_else(|e| e.into_inner());
    let matches = guard
        .as_ref()
        .is_some_and(|(prefix, _)| url.starts_with(prefix.as_str()));
    if matches && let Some((_, tx)) = guard.take() {
        let _ = tx.send(Ok(url.to_string()));
    }
    matches
}

/// Aborts the pending sign-in (window closed, timeout, replaced).
fn abort(pending: &Pending, message: &str) {
    let mut guard = pending.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, tx)) = guard.take() {
        let _ = tx.send(Err(message.to_string()));
    }
}

/// Opens the sign-in page `auth_url` and resolves with the full redirect URL
/// (including `?code=…` or `?session=…`) once the server redirects to
/// `redirect_uri`.
#[tauri::command]
pub async fn oauth_authorize(
    app: AppHandle,
    state: State<'_, OAuthState>,
    auth_url: String,
    redirect_uri: String,
) -> Result<String, String> {
    let target =
        url::Url::parse(&auth_url).map_err(|e| format!("Ungültige Anmeldeadresse: {e}"))?;
    if !matches!(target.scheme(), "http" | "https") {
        return Err("Ungültige Anmeldeadresse.".into());
    }

    // Register the new sign-in, cancelling any earlier one.
    abort(&state.pending, "Anmeldung abgebrochen.");
    let (tx, rx) = oneshot::channel();
    *state.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some((redirect_uri, tx));

    #[cfg(desktop)]
    open_sign_in_window(&app, state.pending.clone(), target)?;

    #[cfg(mobile)]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(target.as_str(), None::<&str>)
            .map_err(|e| format!("Browser konnte nicht geöffnet werden: {e}"))?;
        // The user may simply never come back from the browser.
        let pending = state.pending.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(MOBILE_TIMEOUT).await;
            abort(&pending, "Zeitüberschreitung bei der Anmeldung.");
        });
    }

    let result = rx
        .await
        .unwrap_or_else(|_| Err("Anmeldung abgebrochen.".into()));

    // Close the sign-in window and bring the app back to the front.
    #[cfg(desktop)]
    if let Some(win) = app.get_webview_window(OAUTH_WINDOW) {
        let _ = win.destroy();
    }
    crate::platform::focus_main_window(&app);
    result
}

/// Desktop: opens (or replaces) the small sign-in window.
#[cfg(desktop)]
fn open_sign_in_window(app: &AppHandle, pending: Pending, target: url::Url) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(old) = app.get_webview_window(OAUTH_WINDOW) {
        let _ = old.destroy();
    }

    let nav_pending = pending.clone();
    let load_pending = pending.clone();
    let popup_app = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, OAUTH_WINDOW, WebviewUrl::External(target))
        .title("Anmelden – AUTEVICO Mediaverse Feeds")
        .inner_size(520.0, 760.0)
        .center()
        .focused(true)
        // Every navigation (including HTTP redirects) passes through here.
        // The redirect to our own URI is captured and never loaded.
        .on_navigation(move |url| !complete(&nav_pending, url.as_str()))
        // Fallback for engines that report some redirects only after loading.
        .on_page_load(move |_window, payload| {
            complete(&load_pending, payload.url().as_str());
        })
        // Links such as "Terms of service" open in the regular browser.
        .on_new_window(move |url, _features| {
            crate::platform::open_in_browser(&popup_app, url.as_str());
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(crate::WEBVIEW2_ARGS);
    }
    if let Some(main) = crate::main_window(app) {
        builder = builder.parent(&main).map_err(|e| e.to_string())?;
    }
    let window = builder
        .build()
        .map_err(|e| format!("Anmeldefenster konnte nicht geöffnet werden: {e}"))?;

    // Closing the window by hand cancels the sign-in.
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            abort(&pending, "Anmeldung abgebrochen.");
        }
    });
    Ok(())
}

/// Routes incoming deep links (mobile sign-in callbacks) to the pending
/// sign-in. On desktop no URL scheme is registered, so this does nothing.
pub fn listen_for_deep_links(app: &AppHandle) {
    use tauri_plugin_deep_link::DeepLinkExt;

    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        let state = handle.state::<OAuthState>();
        for url in event.urls() {
            log::info!("deep link received: {}", url.scheme());
            complete(&state.pending, url.as_str());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_expected_redirect_completes_the_sign_in() {
        let pending: Pending = Default::default();
        let (tx, mut rx) = oneshot::channel();
        *pending.lock().unwrap() = Some(("http://localhost/x/oauth/callback".into(), tx));

        assert!(!complete(
            &pending,
            "https://social.example/oauth/authorize"
        ));
        assert!(rx.try_recv().is_err());

        assert!(complete(
            &pending,
            "http://localhost/x/oauth/callback?code=abc"
        ));
        assert_eq!(
            rx.try_recv().unwrap().unwrap(),
            "http://localhost/x/oauth/callback?code=abc"
        );
    }

    #[test]
    fn abort_reports_an_error() {
        let pending: Pending = Default::default();
        let (tx, mut rx) = oneshot::channel();
        *pending.lock().unwrap() = Some(("x".into(), tx));
        abort(&pending, "weg");
        assert_eq!(rx.try_recv().unwrap().unwrap_err(), "weg");
    }
}
