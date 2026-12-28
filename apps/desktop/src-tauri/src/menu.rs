//! Menüleiste unter macOS. Das Standardmenü von Tauri ist immer englisch; hier dieselben Einträge in der Sprache des
//! Systems. Die Kürzel bringen die vordefinierten Einträge mit. Windows zeigt keine Menüleiste.

use tauri::menu::{
    AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Item, Submenu, HELP_SUBMENU_ID,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Wry};

/// Eintrag „Anleitung“ im Hilfe-Menü; öffnet die Webseite im Browser.
pub const GUIDE: &str = "guide";

pub fn build(app: &AppHandle, en: bool) -> tauri::Result<Menu<Wry>> {
    let t = |de: &'static str, english: &'static str| if en { english } else { de };
    let name = app.package_info().name.clone();
    let about = AboutMetadata {
        name: Some(name.clone()),
        version: Some(app.package_info().version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    let named = |de: &str, english: &str| if en { english } else { de }.replace("{}", &name);

    let main = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &Item::about(app, Some(&named("Über {}", "About {}")), Some(about))?,
            &Item::separator(app)?,
            &Item::services(app, Some(t("Dienste", "Services")))?,
            &Item::separator(app)?,
            &Item::hide(app, Some(&named("{} ausblenden", "Hide {}")))?,
            &Item::hide_others(app, Some(t("Andere ausblenden", "Hide Others")))?,
            &Item::show_all(app, Some(t("Alle einblenden", "Show All")))?,
            &Item::separator(app)?,
            &Item::quit(app, Some(&named("{} beenden", "Quit {}")))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        t("Ablage", "File"),
        true,
        &[&Item::close_window(
            app,
            Some(t("Fenster schließen", "Close Window")),
        )?],
    )?;
    let edit = Submenu::with_items(
        app,
        t("Bearbeiten", "Edit"),
        true,
        &[
            &Item::undo(app, Some(t("Widerrufen", "Undo")))?,
            &Item::redo(app, Some(t("Wiederholen", "Redo")))?,
            &Item::separator(app)?,
            &Item::cut(app, Some(t("Ausschneiden", "Cut")))?,
            &Item::copy(app, Some(t("Kopieren", "Copy")))?,
            &Item::paste(app, Some(t("Einsetzen", "Paste")))?,
            &Item::select_all(app, Some(t("Alles auswählen", "Select All")))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        t("Darstellung", "View"),
        true,
        &[&Item::fullscreen(
            app,
            Some(t("Vollbildmodus ein/aus", "Toggle Full Screen")),
        )?],
    )?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        t("Fenster", "Window"),
        true,
        &[
            &Item::minimize(app, Some(t("Im Dock ablegen", "Minimize")))?,
            &Item::maximize(app, Some(t("Zoomen", "Zoom")))?,
        ],
    )?;
    let guide = MenuItem::with_id(app, GUIDE, t("Anleitung", "Guide"), true, None::<&str>)?;
    let help =
        Submenu::with_id_and_items(app, HELP_SUBMENU_ID, t("Hilfe", "Help"), true, &[&guide])?;
    Menu::with_items(app, &[&main, &file, &edit, &view, &window, &help])
}
