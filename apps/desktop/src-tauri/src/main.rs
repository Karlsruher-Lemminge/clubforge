//! Desktop-Hülle von clubforge (SPEC-desktop § 2.2): Fenster mit dem Web-Export, Tray, Deep Links, Schlüsselbund
//! und Mitteilungen über das Push-Gateway.

// Unter Windows kein Konsolenfenster neben der App
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ece;
mod gateway;
#[cfg(target_os = "macos")]
mod menu;
mod push;
mod secrets;
mod webview;

use std::sync::Arc;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_notification::NotificationExt;

const MAIN: &str = "main";
/// Start beim Anmelden am System: Fenster bleibt verborgen, die App wartet im Tray auf Mitteilungen.
const HIDDEN_ARG: &str = "--hidden";

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn started_hidden(args: &[String]) -> bool {
    args.iter().any(|a| a == HIDDEN_ARG)
}

/// Dock-Badge (macOS). Windows kennt keine Zahl an der Taskleiste, nur ein Overlay-Symbol: dort ein Punkt.
#[tauri::command]
fn set_badge(app: AppHandle, count: i64) -> Result<(), String> {
    let Some(w) = app.get_webview_window(MAIN) else {
        return Ok(());
    };
    #[cfg(windows)]
    {
        let icon = (count > 0).then(badge_dot);
        w.set_overlay_icon(icon).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        w.set_badge_count((count > 0).then_some(count))
            .map_err(|e| e.to_string())
    }
}

#[cfg(windows)]
fn badge_dot() -> tauri::image::Image<'static> {
    const N: u32 = 16;
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    for y in 0..N {
        for x in 0..N {
            let (dx, dy) = (x as f32 - 7.5, y as f32 - 7.5);
            let inside = dx * dx + dy * dy <= 56.0;
            rgba.extend_from_slice(if inside {
                &[0xd9, 0x2d, 0x20, 0xff]
            } else {
                &[0, 0, 0, 0]
            });
        }
    }
    tauri::image::Image::new_owned(rgba, N, N)
}

fn tray_labels() -> (&'static str, &'static str) {
    if webview::english() {
        ("Open clubforge", "Quit")
    } else {
        ("clubforge öffnen", "Beenden")
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let (open_label, quit_label) = tray_labels();
    let open = MenuItem::with_id(app, "open", open_label, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("clubforge")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    // macOS: einfarbiges Template wie die Symbole daneben, das System färbt es für helle und dunkle Menüleisten
    // (Quelle assets/brand/tray-template.svg). Windows zeigt in der Taskleiste farbige Symbole: dort das App-Symbol.
    #[cfg(target_os = "macos")]
    {
        tray = tray
            .icon(tauri::include_image!("icons/tray-template.png"))
            .icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Klick auf eine Mitteilung: Fenster nach vorn, die Oberfläche öffnet Verein und Ziel.
fn on_notification_action(app: &AppHandle, performed: &tauri_plugin_notification::ActionPerformed) {
    // Hinweis auf einen fertigen Download: Datei zeigen statt einen Verein zu öffnen
    if let Some(path) = performed
        .notification()
        .and_then(|n| n.extra().get("path")?.as_str().map(str::to_string))
    {
        webview::reveal(app, &path);
        return;
    }
    let target = performed.notification().and_then(|n| {
        let extra = n.extra();
        let text = |k: &str| extra.get(k).and_then(|v| v.as_str()).map(str::to_string);
        text("host")
            .zip(text("url"))
            .or_else(|| app.state::<gateway::Targets>().lookup(n.id()))
    });
    show_main(app);
    if let Some((host, url)) = target {
        let _ = app.emit("cf-open", serde_json::json!({ "host": host, "url": url }));
    }
}

/// Beim ersten Start ist Autostart an (SPEC-desktop § 2.1); danach entscheidet allein die Einstellung. Nicht in
/// Entwicklungsbuilds und nicht aus einem Build-Ordner, sonst zeigt der Anmeldestart auf eine Datei unter `target/`.
fn autostart_first_run(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let from_target = std::env::current_exe().is_ok_and(|p| {
        p.components()
            .any(|c| c.as_os_str() == "target" || c.as_os_str() == "src-tauri")
    });
    if cfg!(debug_assertions) || from_target {
        return;
    }
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let marker = dir.join("autostart-initialized");
    if marker.exists() {
        return;
    }
    if let Err(e) = app.autolaunch().enable() {
        log::warn!("Autostart nicht eingerichtet: {e}");
        return;
    }
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(marker, b"");
}

/// Updates nur in Builds mit Feature `updater` und Feed-Adresse beim Bau (siehe README).
#[cfg(feature = "updater")]
mod update {
    use tauri::AppHandle;
    use tauri_plugin_updater::UpdaterExt;

    pub const PUBKEY: &str = env!("CF_DESKTOP_UPDATE_PUBKEY");
    const URL: &str = env!("CF_DESKTOP_UPDATE_URL");

    /// Lädt ein neueres Release im Hintergrund und installiert es; es gilt ab dem nächsten Start.
    pub async fn check(app: AppHandle) {
        let result = async {
            let updater = app
                .updater_builder()
                .endpoints(vec![URL.parse()?])?
                .build()?;
            if let Some(update) = updater.check().await? {
                log::info!("Update {} wird installiert", update.version);
                update.download_and_install(|_, _| {}, || {}).await?;
            }
            Ok::<_, Box<dyn std::error::Error>>(())
        }
        .await;
        if let Err(e) = result {
            log::warn!("Update-Prüfung fehlgeschlagen: {e}");
        }
    }
}

fn main() {
    let builder = tauri::Builder::default()
        // Zuerst registrieren: ein zweiter Start (auch per Deep Link) endet hier und holt das Fenster nach vorn
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !started_hidden(&args) {
                show_main(app);
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![HIDDEN_ARG]),
        ));
    #[cfg(feature = "updater")]
    let builder = builder.plugin(
        tauri_plugin_updater::Builder::new()
            .pubkey(update::PUBKEY)
            .build(),
    );

    let app = builder
        .manage(gateway::Targets::default())
        .manage(webview::Downloads::default())
        .invoke_handler(tauri::generate_handler![
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            push::push_register,
            push::push_unregister,
            push::push_endpoint,
            set_badge,
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Unter Windows und Linux trägt erst der Installer das Schema ein; beim Entwickeln von Hand
            #[cfg(all(debug_assertions, any(windows, target_os = "linux")))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    log::warn!("Deep-Link-Schema nicht registriert: {e}");
                }
            }

            // Vor dem ersten Anzeigen registrieren: das Plugin meldet Klicks nur für Mitteilungen, die danach kommen
            let h = handle.clone();
            app.notification()
                .on_action(move |performed| on_notification_action(&h, performed))?;

            let push: push::PushState = Arc::new(push::Push::new(
                app.path().app_data_dir()?.join("push.json"),
            ));
            app.manage(push.clone());
            tauri::async_runtime::spawn(gateway::supervise(handle.clone(), push));

            #[cfg(target_os = "macos")]
            {
                app.set_menu(menu::build(&handle, webview::english())?)?;
                app.on_menu_event(|app, event| {
                    if event.id().as_ref() == menu::GUIDE {
                        webview::open_guide(app);
                    }
                });
            }
            webview::build_main(&handle, MAIN)?;
            build_tray(&handle)?;

            let args: Vec<String> = std::env::args().collect();
            if !started_hidden(&args) {
                show_main(&handle);
            }

            autostart_first_run(&handle);
            #[cfg(feature = "updater")]
            tauri::async_runtime::spawn(update::check(handle.clone()));
            Ok(())
        })
        .on_window_event(|window, event| {
            // macOS: Beim Wechsel in den Vollbildmodus und zurück verliert der Webview die Tastatur bis zum nächsten Klick
            #[cfg(target_os = "macos")]
            if let WindowEvent::Resized(_) = event {
                webview::refocus_after_fullscreen(window);
            }
            // Schließen heißt ausblenden: Mitteilungen kommen weiter an, „Beenden“ steht im Tray
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("clubforge konnte nicht starten");

    app.run(|handle, event| {
        // Klick aufs Dock-Symbol bei verborgenem Fenster
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main(handle);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::started_hidden;

    #[test]
    fn hidden_arg() {
        assert!(started_hidden(&["clubforge".into(), "--hidden".into()]));
        assert!(!started_hidden(&["clubforge".into()]));
        assert!(!started_hidden(&[
            "clubforge".into(),
            "org.clubforge.app://join?host=x".into()
        ]));
    }
}
