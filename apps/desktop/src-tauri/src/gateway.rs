//! Verbindung zum Push-Gateway (`/v1/stream`, SPEC-desktop § 3.2) und Anzeige der Mitteilungen.
//!
//! Läuft unabhängig vom Fenster: Je Gateway mit mindestens einem Endpunkt hält ein Task eine WebSocket-Verbindung,
//! entschlüsselt in Rust und zeigt die Mitteilung über das System an.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use rand_core::{OsRng, RngCore};
use serde::Deserialize;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{header::AUTHORIZATION, HeaderValue, StatusCode};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

use crate::push::{self, PushState};
use crate::{ece, secrets};

/// Das Gateway pingt alle 30 s; bleibt länger alles still (z. B. nach dem Ruhezustand), ist die Verbindung tot.
const IDLE: Duration = Duration::from_secs(90);
const BACKOFF_MIN: Duration = Duration::from_secs(1);
const BACKOFF_MAX: Duration = Duration::from_secs(60);
const SEEN_MAX: usize = 1000;

/// Hält je aktivem Gateway genau eine Verbindung und folgt Anmeldungen und Abmeldungen.
pub async fn supervise(app: AppHandle, push: PushState) {
    let mut changed = push.changed.subscribe();
    let mut running: HashMap<String, (String, JoinHandle<()>)> = HashMap::new();
    loop {
        let wanted = push.store.lock().await.active_gateways();
        running.retain(|gw, (device, task)| {
            let keep = wanted.get(gw) == Some(device);
            if !keep {
                task.abort();
            }
            keep
        });
        for (gw, device) in wanted {
            if let Entry::Vacant(slot) = running.entry(gw) {
                let task = tauri::async_runtime::spawn(connect_loop(
                    app.clone(),
                    push.clone(),
                    slot.key().clone(),
                    device.clone(),
                ));
                slot.insert((device, task));
            }
        }
        if changed.changed().await.is_err() {
            return;
        }
    }
}

enum SessionError {
    Rejected,
    Other(String),
}

/// Abgelehntes Geräte-Token im Handshake. Starlette antwortet auf ein Schließen vor `accept` mit 403, daher zählt
/// beides.
pub fn rejected(status: StatusCode) -> bool {
    status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN
}

impl From<WsError> for SessionError {
    fn from(e: WsError) -> Self {
        match e {
            WsError::Http(res) if rejected(res.status()) => SessionError::Rejected,
            e => SessionError::Other(e.to_string()),
        }
    }
}

/// IDs der zuletzt angezeigten Nachrichten: nicht bestätigte kommen nach dem Wiederverbinden erneut.
#[derive(Default)]
struct Seen {
    order: VecDeque<String>,
    ids: HashSet<String>,
}

impl Seen {
    /// `true`, wenn die ID neu ist.
    fn insert(&mut self, id: &str) -> bool {
        if !self.ids.insert(id.to_string()) {
            return false;
        }
        self.order.push_back(id.to_string());
        if self.order.len() > SEEN_MAX {
            if let Some(old) = self.order.pop_front() {
                self.ids.remove(&old);
            }
        }
        true
    }
}

fn jitter(d: Duration) -> Duration {
    let extra = d.as_millis() as u64 * (OsRng.next_u32() % 26) as u64 / 100;
    d + Duration::from_millis(extra)
}

async fn connect_loop(app: AppHandle, push: PushState, gateway: String, device_id: String) {
    let mut backoff = BACKOFF_MIN;
    let mut seen = Seen::default();
    loop {
        let token = match secrets::get_async(push::token_key(&gateway)).await {
            Ok(Some(t)) => t,
            Ok(None) => {
                push.device_rejected(&app, &gateway, &device_id).await;
                return;
            }
            Err(e) => {
                log::warn!("Geräte-Token nicht lesbar: {e}");
                tokio::time::sleep(BACKOFF_MAX).await;
                continue;
            }
        };
        let mut connected = false;
        match session(&app, &push, &gateway, &token, &mut seen, &mut connected).await {
            Ok(()) => log::info!("Gateway-Verbindung beendet"),
            Err(SessionError::Rejected) => {
                log::warn!("Gateway kennt das Gerät nicht mehr");
                push.device_rejected(&app, &gateway, &device_id).await;
                return;
            }
            Err(SessionError::Other(e)) => log::info!("Gateway-Verbindung: {e}"),
        }
        if connected {
            backoff = BACKOFF_MIN;
        }
        tokio::time::sleep(jitter(backoff)).await;
        backoff = (backoff * 2).min(BACKOFF_MAX);
    }
}

async fn session(
    app: &AppHandle,
    push: &PushState,
    gateway: &str,
    token: &str,
    seen: &mut Seen,
    connected: &mut bool,
) -> Result<(), SessionError> {
    let mut req = push::stream_url(gateway).into_client_request()?;
    let auth = HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|e| SessionError::Other(e.to_string()))?;
    req.headers_mut().insert(AUTHORIZATION, auth);
    let (ws, _) = tokio::time::timeout(
        Duration::from_secs(20),
        tokio_tungstenite::connect_async(req),
    )
    .await
    .map_err(|_| SessionError::Other("Zeitüberschreitung beim Verbinden".into()))??;
    *connected = true;
    log::info!("Gateway verbunden");
    let (mut tx, mut rx) = ws.split();
    loop {
        let msg = match tokio::time::timeout(IDLE, rx.next()).await {
            Err(_) => return Err(SessionError::Other("keine Pings mehr".into())),
            Ok(None) => return Ok(()),
            Ok(Some(msg)) => msg?,
        };
        match msg {
            Message::Text(text) => {
                if let Some(ack) = handle(app, push, gateway, text.as_str(), seen).await {
                    tx.send(Message::Text(ack.into())).await?;
                }
            }
            // tungstenite stellt die Antwort nur in die Warteschlange; senden, bevor das Gateway aufgibt
            Message::Ping(_) => tx.flush().await?,
            Message::Close(_) => return Ok(()),
            _ => {}
        }
    }
}

#[derive(Deserialize)]
struct Incoming {
    #[serde(rename = "type")]
    kind: String,
    id: Option<String>,
    endpoint_id: Option<String>,
    payload: Option<String>,
}

#[derive(Deserialize)]
struct Payload {
    title: Option<String>,
    body: Option<String>,
    url: Option<String>,
}

/// Verarbeitet eine Nachricht des Gateways und liefert die Bestätigung. Auch unlesbare Nachrichten werden
/// bestätigt, sonst kämen sie bei jedem Verbinden wieder.
async fn handle(
    app: &AppHandle,
    push: &PushState,
    gateway: &str,
    text: &str,
    seen: &mut Seen,
) -> Option<String> {
    let msg: Incoming = serde_json::from_str(text).ok()?;
    if msg.kind != "msg" {
        return None;
    }
    let id = msg.id?;
    let ack = serde_json::json!({ "type": "ack", "id": id }).to_string();
    if !seen.insert(&id) {
        return Some(ack);
    }
    let found = {
        let store = push.store.lock().await;
        let multi = store.endpoints.len() > 1;
        msg.endpoint_id
            .as_deref()
            .and_then(|e| store.find(gateway, e))
            .map(|(host, ep)| (host.clone(), ep.clone(), multi))
    };
    let Some((host, ep, multi)) = found else {
        log::info!("Nachricht für unbekannten Endpunkt verworfen");
        return Some(ack);
    };
    match open(&ep, msg.payload.as_deref().unwrap_or_default()) {
        Ok(payload) => notify(app, &host, &ep.club_name, multi, payload),
        Err(e) => log::warn!("Nachricht nicht lesbar: {e}"),
    }
    Some(ack)
}

fn b64(s: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD
        .decode(s.trim_end_matches('='))
        .or_else(|_| URL_SAFE.decode(s))
        .map_err(|_| "base64".to_string())
}

fn open(ep: &push::Endpoint, payload: &str) -> Result<Payload, String> {
    let body = b64(payload)?;
    let plain = ece::decrypt(&b64(&ep.private_key)?, &b64(&ep.auth)?, &body)
        .map_err(|e| format!("{e:?}"))?;
    serde_json::from_slice(&plain).map_err(|_| "json".to_string())
}

/// Nur Pfade des Vereins öffnen, nie eine fremde Adresse aus der Nutzlast (wie `notificationclick` in sw.js).
pub fn local_path(url: Option<&str>, host: &str) -> String {
    let Some(url) = url else {
        return "/".into();
    };
    let path = if url.starts_with('/') {
        url.to_string()
    } else {
        match url::Url::parse(url) {
            Ok(u) if u.scheme() == "https" && u.authority() == host => {
                let mut p = u.path().to_string();
                if let Some(q) = u.query() {
                    p = format!("{p}?{q}");
                }
                if let Some(f) = u.fragment() {
                    p = format!("{p}#{f}");
                }
                p
            }
            _ => return "/".into(),
        }
    };
    if path.starts_with("//") || path.starts_with("/\\") {
        return "/".into();
    }
    path
}

/// Ziele angezeigter Mitteilungen nach ID; Ersatz, falls das System die Zusatzdaten beim Klick nicht mitliefert.
#[derive(Default)]
pub struct Targets(Mutex<VecDeque<(i32, String, String)>>);

impl Targets {
    fn remember(&self, id: i32, host: String, url: String) {
        let mut list = self.0.lock().unwrap_or_else(|e| e.into_inner());
        list.push_back((id, host, url));
        if list.len() > 200 {
            list.pop_front();
        }
    }

    pub fn lookup(&self, id: i32) -> Option<(String, String)> {
        let list = self.0.lock().unwrap_or_else(|e| e.into_inner());
        list.iter()
            .find(|(i, _, _)| *i == id)
            .map(|(_, h, u)| (h.clone(), u.clone()))
    }
}

fn notify(app: &AppHandle, host: &str, club_name: &str, multi: bool, payload: Payload) {
    let base = payload
        .title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| host.to_string());
    let club = if club_name.is_empty() {
        host
    } else {
        club_name
    };
    let title = if multi {
        format!("{club}: {base}")
    } else {
        base
    };
    let url = local_path(payload.url.as_deref(), host);
    let id = (OsRng.next_u32() & 0x7fff_ffff) as i32;
    app.state::<Targets>()
        .remember(id, host.to_string(), url.clone());
    let mut builder = app
        .notification()
        .builder()
        .id(id)
        .title(title)
        .extra("host", host)
        .extra("url", url);
    if let Some(body) = payload.body.filter(|b| !b.is_empty()) {
        builder = builder.body(body);
    }
    if let Err(e) = builder.show() {
        log::warn!("Mitteilung nicht angezeigt: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        let h = "verein.example.org";
        assert_eq!(local_path(None, h), "/");
        assert_eq!(local_path(Some("/chats/1?x=2"), h), "/chats/1?x=2");
        assert_eq!(local_path(Some("//evil.example"), h), "/");
        assert_eq!(local_path(Some("/\\evil.example"), h), "/");
        assert_eq!(
            local_path(Some("https://verein.example.org/termine/5#a"), h),
            "/termine/5#a"
        );
        assert_eq!(local_path(Some("https://evil.example/x"), h), "/");
        assert_eq!(local_path(Some("javascript:alert(1)"), h), "/");
        assert_eq!(local_path(Some("termine"), h), "/");
    }

    #[test]
    fn seen_is_bounded() {
        let mut seen = Seen::default();
        assert!(seen.insert("a"));
        assert!(!seen.insert("a"));
        for i in 0..SEEN_MAX {
            seen.insert(&i.to_string());
        }
        assert!(seen.insert("a"));
        assert_eq!(seen.order.len(), SEEN_MAX);
    }
}
