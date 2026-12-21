//! The native application menu (desktop only).
//!
//! The labels are German like the rest of the interface. Menu entries that
//! belong to the app (navigation, new post, refresh) are forwarded to the
//! interface as a `menu` event; the interface reacts in `src/App.tsx`.
//! Standard editing entries (cut, copy, paste …) are native items, so they
//! work in every text field and respect the platform conventions.

use std::sync::Mutex;

use serde::Serialize;

/// Current zoom factor of the main window (the web view offers no getter).
pub struct ZoomState(pub Mutex<f64>);

impl Default for ZoomState {
    fn default() -> Self {
        Self(Mutex::new(1.0))
    }
}

/// Payload of the `menu` event sent to the interface. Mirrors `MenuCommand`
/// in `src/lib/native.ts`.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MenuCommand {
    Navigate { path: String },
    Compose,
    Refresh,
}

#[cfg(desktop)]
pub use desktop::install;

#[cfg(desktop)]
mod desktop {
    use super::*;
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::{AppHandle, Emitter, Manager, Wry};

    /// Shortcut prefix: ⌘ on macOS, Ctrl elsewhere.
    const MOD: &str = "CmdOrCtrl";

    /// Zoom steps offered by "Vergrößern"/"Verkleinern".
    const ZOOM_MIN: f64 = 0.5;
    const ZOOM_MAX: f64 = 3.0;
    const ZOOM_STEP: f64 = 0.1;

    /// Navigation entries of the "Gehe zu" menu: label, route, shortcut digit.
    const DESTINATIONS: [(&str, &str); 9] = [
        ("Startseite", "/"),
        ("Mitteilungen", "/notifications"),
        ("Nachrichten", "/messages"),
        ("Feeds", "/feeds"),
        ("RSS-Feeds", "/rss"),
        ("Entdecken", "/explore"),
        ("Lesezeichen", "/bookmarks"),
        ("Listen", "/lists"),
        ("Konten", "/accounts"),
    ];

    /// Builds the menu, installs it and wires up its event handler.
    pub fn install(app: &AppHandle) -> tauri::Result<()> {
        let menu = build(app)?;
        app.set_menu(menu)?;
        app.on_menu_event(|app, event| handle(app, event.id().as_ref()));
        Ok(())
    }

    /// Shorthand for a custom menu entry with an optional shortcut.
    fn item(
        app: &AppHandle,
        id: &str,
        label: &str,
        accelerator: Option<&str>,
    ) -> tauri::Result<MenuItem<Wry>> {
        MenuItem::with_id(app, id, label, true, accelerator)
    }

    fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
        let is_mac = cfg!(target_os = "macos");
        let name = "AUTEVICO Mediaverse Feeds";
        let sep = || PredefinedMenuItem::separator(app);
        let about = AboutMetadata {
            name: Some(name.into()),
            version: Some(app.package_info().version.to_string()),
            copyright: Some("GPL-3.0-or-later".into()),
            icon: app.default_window_icon().cloned(),
            ..Default::default()
        };

        let menu = Menu::new(app)?;

        // macOS: the application menu with the standard entries.
        if is_mac {
            menu.append(&Submenu::with_items(
                app,
                name,
                true,
                &[
                    &PredefinedMenuItem::about(
                        app,
                        Some(&format!("Über {name}")),
                        Some(about.clone()),
                    )?,
                    &sep()?,
                    &item(app, "nav:/settings", "Einstellungen …", Some("Cmd+,"))?,
                    &sep()?,
                    &PredefinedMenuItem::services(app, Some("Dienste"))?,
                    &sep()?,
                    &PredefinedMenuItem::hide(app, Some(&format!("{name} ausblenden")))?,
                    &PredefinedMenuItem::hide_others(app, Some("Andere ausblenden"))?,
                    &PredefinedMenuItem::show_all(app, Some("Alle einblenden"))?,
                    &sep()?,
                    &PredefinedMenuItem::quit(app, Some(&format!("{name} beenden")))?,
                ],
            )?)?;
        }

        // Datei
        let file = Submenu::with_items(
            app,
            "Datei",
            true,
            &[
                &item(app, "compose", "Neuer Beitrag", Some(&format!("{MOD}+N")))?,
                &item(
                    app,
                    "nav:/rss?add=1",
                    "RSS-Feed abonnieren …",
                    Some(&format!("{MOD}+Shift+R")),
                )?,
                &item(app, "nav:/accounts/add", "Konto hinzufügen …", None)?,
                &sep()?,
            ],
        )?;
        if is_mac {
            file.append(&PredefinedMenuItem::close_window(
                app,
                Some("Fenster schließen"),
            )?)?;
        } else {
            file.append(&item(
                app,
                "nav:/settings",
                "Einstellungen",
                Some("Ctrl+,"),
            )?)?;
            file.append(&sep()?)?;
            file.append(&PredefinedMenuItem::quit(app, Some("Beenden"))?)?;
        }
        menu.append(&file)?;

        // Bearbeiten
        menu.append(&Submenu::with_items(
            app,
            "Bearbeiten",
            true,
            &[
                &PredefinedMenuItem::undo(app, Some("Rückgängig"))?,
                &PredefinedMenuItem::redo(app, Some("Wiederholen"))?,
                &sep()?,
                &PredefinedMenuItem::cut(app, Some("Ausschneiden"))?,
                &PredefinedMenuItem::copy(app, Some("Kopieren"))?,
                &PredefinedMenuItem::paste(app, Some("Einfügen"))?,
                &PredefinedMenuItem::select_all(app, Some("Alles auswählen"))?,
                &sep()?,
                &item(app, "nav:/search", "Suchen", Some(&format!("{MOD}+F")))?,
            ],
        )?)?;

        // Gehe zu – ⌘/Ctrl+1 … 9 jump to the main sections.
        let go = Submenu::new(app, "Gehe zu", true)?;
        for (i, (label, path)) in DESTINATIONS.iter().enumerate() {
            go.append(&item(
                app,
                &format!("nav:{path}"),
                label,
                Some(&format!("{MOD}+{}", i + 1)),
            )?)?;
        }
        go.append(&sep()?)?;
        go.append(&item(
            app,
            "back",
            "Zurück",
            Some(if is_mac { "Cmd+[" } else { "Alt+Left" }),
        )?)?;
        go.append(&item(
            app,
            "forward",
            "Vorwärts",
            Some(if is_mac { "Cmd+]" } else { "Alt+Right" }),
        )?)?;
        go.append(&item(app, "refresh", "Aktualisieren", Some("F5"))?)?;
        menu.append(&go)?;

        // Ansicht
        menu.append(&Submenu::with_items(
            app,
            "Ansicht",
            true,
            &[
                &item(
                    app,
                    "zoom-reset",
                    "Originalgröße",
                    Some(&format!("{MOD}+0")),
                )?,
                &item(app, "zoom-in", "Vergrößern", Some(&format!("{MOD}+Plus")))?,
                &item(app, "zoom-out", "Verkleinern", Some(&format!("{MOD}+-")))?,
                &sep()?,
                &PredefinedMenuItem::fullscreen(app, Some("Vollbild"))?,
                &sep()?,
                &item(
                    app,
                    "reload",
                    "App neu laden",
                    Some(&format!("{MOD}+Shift+F5")),
                )?,
            ],
        )?)?;

        // Fenster
        menu.append(&Submenu::with_items(
            app,
            "Fenster",
            true,
            &[
                &PredefinedMenuItem::minimize(app, Some("Minimieren"))?,
                &PredefinedMenuItem::maximize(
                    app,
                    Some(if is_mac { "Zoomen" } else { "Maximieren" }),
                )?,
                &sep()?,
                &PredefinedMenuItem::close_window(app, Some("Schließen"))?,
            ],
        )?)?;

        // Hilfe
        let help = Submenu::with_items(
            app,
            "Hilfe",
            true,
            &[
                &item(app, "nav:/about", &format!("Über {name}"), None)?,
                &item(app, "show-log", "Protokolldatei anzeigen", None)?,
                &MenuItem::new(
                    app,
                    "Tastenkürzel: N = Beitrag, / = Suche, . = Aktualisieren",
                    false,
                    None::<&str>,
                )?,
            ],
        )?;
        if !is_mac {
            help.append(&sep()?)?;
            help.append(&PredefinedMenuItem::about(
                app,
                Some("Programminformationen"),
                Some(about),
            )?)?;
        }
        menu.append(&help)?;

        Ok(menu)
    }

    /// Reacts to a click on one of the custom menu entries.
    fn handle(app: &AppHandle, id: &str) {
        let Some(window) = crate::main_window(app) else {
            return;
        };
        let send = |cmd: MenuCommand| {
            let _ = window.emit("menu", cmd);
        };
        match id {
            "compose" => send(MenuCommand::Compose),
            "refresh" => send(MenuCommand::Refresh),
            "back" => {
                let _ = window.eval("history.back()");
            }
            "forward" => {
                let _ = window.eval("history.forward()");
            }
            "reload" => {
                let _ = window.eval("location.reload()");
            }
            "zoom-in" | "zoom-out" | "zoom-reset" => {
                let state = app.state::<ZoomState>();
                let mut zoom = state.0.lock().unwrap_or_else(|e| e.into_inner());
                *zoom = match id {
                    "zoom-in" => (*zoom + ZOOM_STEP).min(ZOOM_MAX),
                    "zoom-out" => (*zoom - ZOOM_STEP).max(ZOOM_MIN),
                    _ => 1.0,
                };
                let _ = window.set_zoom(*zoom);
            }
            "show-log" => crate::platform::reveal_log_file(app),
            other => {
                if let Some(path) = other.strip_prefix("nav:") {
                    send(MenuCommand::Navigate {
                        path: path.to_string(),
                    });
                }
            }
        }
    }
}
