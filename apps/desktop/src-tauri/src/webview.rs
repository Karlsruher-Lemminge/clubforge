//! Hauptfenster: Navigation, neue Fenster und Downloads.
//!
//! Die Oberfläche öffnet fremde Seiten wie im Browser (`window.open`, `Linking.openURL`, `location.assign`). Im
//! Webview darf nur die eigene App laufen; alles Fremde geht an das System (Browser, Mail, Kalender).

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, Url, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, PartialEq, Eq)]
pub enum Target {
    /// Eigene Herkunft: im Fenster laden
    Own,
    /// An das System übergeben
    External,
    Deny,
}

/// `tauri://localhost` (macOS, Linux), `http(s)://tauri.localhost` (Windows), im Entwicklungsbuild der Dev-Server.
pub fn classify(url: &Url, dev_url: Option<&Url>) -> Target {
    let own = match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,
        ("http" | "https", Some("tauri.localhost")) => true,
        // Leere Rahmen (iframes ohne Quelle) sind keine Navigation zu fremden Inhalten
        ("about", _) => matches!(url.path(), "blank" | "srcdoc"),
        _ => dev_url.is_some_and(|d| d.origin() == url.origin()),
    };
    if own {
        Target::Own
    } else if matches!(url.scheme(), "http" | "https" | "mailto" | "webcal") {
        Target::External
    } else {
        Target::Deny
    }
}

fn open_external(app: &AppHandle, url: &Url) {
    if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
        log::warn!("Link nicht geöffnet: {e}");
    }
}

/// Anleitung auf der Webseite von clubforge, in der Sprache des Systems.
#[cfg(target_os = "macos")]
pub fn open_guide(app: &AppHandle) {
    let path = if english() { "en/anleitung/" } else { "anleitung/" };
    if let Ok(url) = Url::parse(&format!(
        "https://karlsruher-lemminge.github.io/clubforge-site/{path}"
    )) {
        open_external(app, &url);
    }
}

/// Dateiname aus dem Vorschlag des Webviews ohne Pfadanteile und Steuerzeichen.
pub fn clean_file_name(raw: &str) -> String {
    let name: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':'))
        .collect();
    let name = name.trim().trim_start_matches('.').trim();
    if name.is_empty() {
        "download".into()
    } else {
        name.chars().take(200).collect()
    }
}

/// Freier Name im Ordner: `bericht.pdf`, dann `bericht (1).pdf` … Belegt sind vorhandene Dateien und laufende Downloads.
pub fn unique_path(dir: &Path, name: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    let mut path = dir.join(name);
    let mut n = 1;
    while taken(&path) {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

/// Laufende Downloads je URL; macOS meldet beim Abschluss keinen Pfad.
#[derive(Default)]
pub struct Downloads(Mutex<HashMap<String, VecDeque<PathBuf>>>);

impl Downloads {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, VecDeque<PathBuf>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub fn english() -> bool {
    sys_locale::get_locale().is_some_and(|l| l.to_lowercase().starts_with("en"))
}

fn on_download(app: &AppHandle, event: DownloadEvent<'_>) -> bool {
    let downloads = app.state::<Downloads>();
    match event {
        DownloadEvent::Requested { url, destination } => {
            let suggested = destination
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .or_else(|| url.path_segments()?.next_back().map(str::to_string))
                .unwrap_or_default();
            let Some(dir) = app
                .path()
                .download_dir()
                .ok()
                .or_else(|| destination.parent().map(Path::to_path_buf))
            else {
                return false;
            };
            let mut pending = downloads.lock();
            let path = unique_path(&dir, &clean_file_name(&suggested), |p| {
                p.exists() || pending.values().flatten().any(|q| q == p)
            });
            pending
                .entry(url.to_string())
                .or_default()
                .push_back(path.clone());
            *destination = path;
            true
        }
        DownloadEvent::Finished { url, path, success } => {
            let remembered = {
                let mut pending = downloads.lock();
                let key = url.to_string();
                let first = pending.get_mut(&key).and_then(VecDeque::pop_front);
                if pending.get(&key).is_some_and(VecDeque::is_empty) {
                    pending.remove(&key);
                }
                first
            };
            let Some(path) = path.or(remembered) else {
                return true;
            };
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !success {
                log::warn!("Download fehlgeschlagen");
            }
            let title = match (success, english()) {
                (true, true) => format!("Saved: {name}"),
                (true, false) => format!("Gespeichert: {name}"),
                (false, true) => format!("Download failed: {name}"),
                (false, false) => format!("Download fehlgeschlagen: {name}"),
            };
            let mut note = app.notification().builder().title(title);
            if success {
                note = note.extra("path", path.to_string_lossy());
            }
            if let Err(e) = note.show() {
                log::warn!("Mitteilung nicht angezeigt: {e}");
            }
            true
        }
        _ => true,
    }
}

/// Klick auf „Gespeichert: …“: Datei im Finder bzw. Explorer zeigen.
pub fn reveal(app: &AppHandle, path: &str) {
    if let Err(e) = app.opener().reveal_item_in_dir(path) {
        log::warn!("Datei nicht gezeigt: {e}");
    }
}

/// Gibt dem Webview die Tastatur zurück, wenn der Vollbildmodus gewechselt hat (nicht bei jeder Größenänderung).
#[cfg(target_os = "macos")]
pub fn refocus_after_fullscreen(window: &tauri::Window) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static FULL: AtomicBool = AtomicBool::new(false);
    let Ok(full) = window.is_fullscreen() else {
        return;
    };
    if FULL.swap(full, Ordering::Relaxed) == full {
        return;
    }
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    // Erst nach der Animation: vorher nimmt das System die Tastatur wieder weg
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(900));
        if let Some(w) = app.get_webview_window(&label) {
            if w.is_focused().unwrap_or(false) {
                let _ = w.as_ref().set_focus();
            }
        }
    });
}

/// Baut das Hauptfenster aus `tauri.conf.json` (dort `create: false`) mit den Haken für Navigation und Downloads.
pub fn build_main(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == label)
        .cloned()
        .expect("Hauptfenster in tauri.conf.json");
    let dev_url = cfg!(debug_assertions)
        .then(|| app.config().build.dev_url.clone())
        .flatten();
    let dev_new = dev_url.clone();
    let (nav_app, new_app, dl_app) = (app.clone(), app.clone(), app.clone());
    WebviewWindowBuilder::from_config(app, &config)?
        .initialization_script_for_all_frames(include_str!("keys.js"))
        .on_navigation(move |url| match classify(url, dev_url.as_ref()) {
            Target::Own => true,
            Target::External => {
                open_external(&nav_app, url);
                false
            }
            Target::Deny => {
                log::info!("Navigation abgelehnt ({})", url.scheme());
                false
            }
        })
        // Nie ein zweites Webview: fremde Ziele ins System, eigene bleiben im Hauptfenster
        .on_new_window(move |url, _| {
            if classify(&url, dev_new.as_ref()) == Target::External {
                open_external(&new_app, &url);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| on_download(&dl_app, event))
        .build()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn navigation() {
        let dev = u("http://localhost:8081");
        assert_eq!(classify(&u("tauri://localhost/termine"), None), Target::Own);
        assert_eq!(classify(&u("http://tauri.localhost/x"), None), Target::Own);
        assert_eq!(classify(&u("https://tauri.localhost/x"), None), Target::Own);
        assert_eq!(classify(&u("about:blank"), None), Target::Own);
        assert_eq!(
            classify(&u("http://localhost:8081/chats"), Some(&dev)),
            Target::Own
        );
        assert_eq!(
            classify(&u("http://localhost:8081/chats"), None),
            Target::External
        );
        assert_eq!(
            classify(&u("http://localhost:9999/"), Some(&dev)),
            Target::External
        );
        assert_eq!(
            classify(&u("https://verein.example.org/datei.pdf"), None),
            Target::External
        );
        assert_eq!(
            classify(&u("https://tauri.localhost.example.org/"), None),
            Target::External
        );
        assert_eq!(
            classify(&u("mailto:info@example.org"), None),
            Target::External
        );
        assert_eq!(
            classify(&u("webcal://verein.example.org/cal.ics"), None),
            Target::External
        );
        assert_eq!(classify(&u("tauri://evil/"), None), Target::Deny);
        assert_eq!(classify(&u("file:///etc/passwd"), None), Target::Deny);
        assert_eq!(classify(&u("blob:tauri://localhost/1"), None), Target::Deny);
        assert_eq!(classify(&u("javascript:alert(1)"), None), Target::Deny);
        assert_eq!(classify(&u("about:config"), None), Target::Deny);
    }

    #[test]
    fn file_names() {
        assert_eq!(clean_file_name("bericht.pdf"), "bericht.pdf");
        assert_eq!(clean_file_name("../../.ssh/x"), "sshx");
        assert_eq!(clean_file_name("a\\b:c\n.txt"), "abc.txt");
        assert_eq!(clean_file_name(".."), "download");
        assert_eq!(clean_file_name(""), "download");
        assert_eq!(clean_file_name(".profile"), "profile");
    }

    #[test]
    fn unique_names() {
        let dir = Path::new("/dl");
        let taken = [
            dir.join("bericht.pdf"),
            dir.join("bericht (1).pdf"),
            dir.join("README"),
        ];
        let is_taken = |p: &Path| taken.iter().any(|t| t == p);
        assert_eq!(
            unique_path(dir, "bericht.pdf", is_taken),
            dir.join("bericht (2).pdf")
        );
        assert_eq!(unique_path(dir, "neu.pdf", is_taken), dir.join("neu.pdf"));
        assert_eq!(unique_path(dir, "README", is_taken), dir.join("README (1)"));
        assert_eq!(
            unique_path(dir, "a.tar.gz", |p| p == dir.join("a.tar.gz")),
            dir.join("a.tar (1).gz")
        );
    }
}
