//! Anmeldung beim Push-Gateway (SPEC-desktop § 3): ein Gerät je Gateway, ein Endpunkt je Verein.
//!
//! Gerätedaten und Endpunkt-Schlüssel liegen in `push.json` im App-Datenverzeichnis (nur für die Person lesbar),
//! das Geräte-Token im Schlüsselbund.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{watch, Mutex};
use url::Url;

use crate::{ece, secrets};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Device {
    pub device_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Endpoint {
    pub endpoint_id: String,
    pub endpoint: String,
    pub gateway: String,
    pub vapid_key: String,
    pub club_name: String,
    /// Privater P-256-Schlüssel (32 Byte), base64url
    pub private_key: String,
    /// Öffentlicher Schlüssel, unkomprimiert (65 Byte), base64url
    pub public_key: String,
    pub auth: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Store {
    /// Je normalisierter Gateway-Adresse
    #[serde(default)]
    pub devices: BTreeMap<String, Device>,
    /// Je Verein (Host)
    #[serde(default)]
    pub endpoints: BTreeMap<String, Endpoint>,
}

impl Store {
    pub fn load(path: &Path) -> Store {
        match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|e| {
                log::warn!("push.json unlesbar, beginne neu: {e}");
                Store::default()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Store::default(),
            Err(e) => {
                log::warn!("push.json nicht lesbar: {e}");
                Store::default()
            }
        }
    }

    /// Schreibt über eine Zwischendatei, damit ein Absturz nie eine halbe Datei mit Schlüsseln hinterlässt.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(&serde_json::to_vec_pretty(self)?)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }

    /// Gerät und alle Endpunkte eines Gateways vergessen; liefert die betroffenen Vereine.
    pub fn forget_gateway(&mut self, gateway: &str) -> Vec<String> {
        self.devices.remove(gateway);
        let hosts: Vec<String> = self
            .endpoints
            .iter()
            .filter(|(_, e)| e.gateway == gateway)
            .map(|(h, _)| h.clone())
            .collect();
        for h in &hosts {
            self.endpoints.remove(h);
        }
        hosts
    }

    /// Gateways mit Gerät und mindestens einem Endpunkt, mit der Geräte-ID.
    pub fn active_gateways(&self) -> BTreeMap<String, String> {
        self.endpoints
            .values()
            .filter_map(|e| {
                self.devices
                    .get(&e.gateway)
                    .map(|d| (e.gateway.clone(), d.device_id.clone()))
            })
            .collect()
    }

    pub fn find(&self, gateway: &str, endpoint_id: &str) -> Option<(&String, &Endpoint)> {
        self.endpoints
            .iter()
            .find(|(_, e)| e.gateway == gateway && e.endpoint_id == endpoint_id)
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SubscriptionKeys {
    pub p256dh: String,
    pub auth: String,
}

/// Wie `PushSubscription.toJSON()`, damit die Oberfläche denselben Weg wie im Web nimmt.
#[derive(Serialize, Debug, PartialEq)]
pub struct Subscription {
    pub endpoint: String,
    pub keys: SubscriptionKeys,
}

impl Endpoint {
    fn subscription(&self) -> Subscription {
        Subscription {
            endpoint: self.endpoint.clone(),
            keys: SubscriptionKeys {
                p256dh: self.public_key.clone(),
                auth: self.auth.clone(),
            },
        }
    }
}

/// Host eines Vereins wie `verein.example.org` oder `localhost:8080`.
pub fn valid_host(host: &str) -> bool {
    let (name, port) = match host.rsplit_once(':') {
        Some((n, p)) => (n, Some(p)),
        None => (host, None),
    };
    let name_ok = (1..=253).contains(&name.len())
        && !name.starts_with(['.', '-'])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    let port_ok = port.is_none_or(|p| (1..=5).contains(&p.len()) && p.parse::<u16>().is_ok());
    name_ok && port_ok
}

/// Basisadresse des Gateways ohne abschließenden `/`. Unverschlüsselt nur lokal zum Entwickeln.
pub fn normalize_gateway(raw: &str) -> Result<String, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "invalid_gateway".to_string())?;
    let host = url.host_str().ok_or("invalid_gateway")?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    let scheme_ok = url.scheme() == "https" || (url.scheme() == "http" && local);
    if !scheme_ok
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid_gateway".into());
    }
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    Ok(format!(
        "{}://{host}{port}{}",
        url.scheme(),
        url.path().trim_end_matches('/')
    ))
}

pub fn stream_url(gateway: &str) -> String {
    let ws = if let Some(rest) = gateway.strip_prefix("https://") {
        format!("wss://{rest}")
    } else {
        format!("ws://{}", gateway.trim_start_matches("http://"))
    };
    format!("{ws}/v1/stream")
}

pub fn token_key(gateway: &str) -> String {
    let digest = Sha256::digest(gateway.as_bytes());
    let hex: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    format!("cf.pushgw.{hex}")
}

/// Unkomprimierter P-256-Schlüssel der Instanz, base64url mit oder ohne Auffüllung.
fn normalize_vapid(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    let bytes = URL_SAFE_NO_PAD
        .decode(s.trim_end_matches('='))
        .or_else(|_| URL_SAFE.decode(s))
        .map_err(|_| "invalid_vapid_key".to_string())?;
    if bytes.len() != 65 || bytes[0] != 4 {
        return Err("invalid_vapid_key".into());
    }
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

#[derive(Debug)]
enum GwError {
    Unauthorized,
    Other(String),
}

impl std::fmt::Display for GwError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GwError::Unauthorized => f.write_str("401"),
            GwError::Other(e) => f.write_str(e),
        }
    }
}

impl From<reqwest::Error> for GwError {
    fn from(e: reqwest::Error) -> Self {
        GwError::Other(e.to_string())
    }
}

#[derive(Deserialize)]
struct DeviceCreated {
    device_id: String,
    token: String,
}

#[derive(Deserialize)]
struct EndpointCreated {
    endpoint_id: String,
    endpoint: String,
}

fn api_url(gateway: &str, segments: &[&str]) -> Result<Url, GwError> {
    let mut url = Url::parse(gateway).map_err(|e| GwError::Other(e.to_string()))?;
    url.path_segments_mut()
        .map_err(|_| GwError::Other("invalid_gateway".into()))?
        .pop_if_empty()
        .extend(segments);
    Ok(url)
}

pub struct Push {
    path: PathBuf,
    pub store: Mutex<Store>,
    pub changed: watch::Sender<()>,
    http: reqwest::Client,
}

pub type PushState = Arc<Push>;

impl Push {
    pub fn new(path: PathBuf) -> Push {
        let store = Store::load(&path);
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent(concat!("clubforge-desktop/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("HTTP-Client");
        Push {
            path,
            store: Mutex::new(store),
            changed: watch::channel(()).0,
            http,
        }
    }

    fn save(&self, store: &Store) -> Result<(), String> {
        store.save(&self.path).map_err(|e| {
            log::error!("push.json nicht gespeichert: {e}");
            "storage_failed".to_string()
        })
    }

    async fn register_device(&self, gateway: &str) -> Result<DeviceCreated, GwError> {
        let res = self
            .http
            .post(api_url(gateway, &["v1", "devices"])?)
            .json(&serde_json::json!({ "platform": platform() }))
            .send()
            .await?;
        if !res.status().is_success() {
            return Err(GwError::Other(format!("devices: {}", res.status())));
        }
        Ok(res.json().await?)
    }

    async fn create_endpoint(
        &self,
        gateway: &str,
        token: &str,
        vapid_key: &str,
    ) -> Result<EndpointCreated, GwError> {
        let res = self
            .http
            .post(api_url(gateway, &["v1", "endpoints"])?)
            .bearer_auth(token)
            .json(&serde_json::json!({ "vapid_key": vapid_key }))
            .send()
            .await?;
        match res.status() {
            reqwest::StatusCode::UNAUTHORIZED => Err(GwError::Unauthorized),
            s if s.is_success() => Ok(res.json().await?),
            s => Err(GwError::Other(format!("endpoints: {s}"))),
        }
    }

    /// Löscht den Endpunkt beim Gateway; Netzfehler zählen nicht, die Instanz räumt bei `404` selbst auf.
    async fn delete_remote(&self, ep: &Endpoint) {
        let Ok(Some(token)) = secrets::get_async(token_key(&ep.gateway)).await else {
            return;
        };
        let Ok(url) = api_url(&ep.gateway, &["v1", "endpoints", &ep.endpoint_id]) else {
            return;
        };
        match self.http.delete(url).bearer_auth(token).send().await {
            Ok(res) if !res.status().is_success() => {
                log::info!("Endpunkt nicht gelöscht: {}", res.status())
            }
            Err(e) => log::info!("Endpunkt nicht gelöscht: {e}"),
            Ok(_) => {}
        }
    }

    /// Token des Geräts für dieses Gateway, bei Bedarf neu angemeldet. Ein neues Gerät kostet die Endpunkte
    /// des alten; die betroffenen Vereine landen in `lost`.
    async fn ensure_device(
        &self,
        store: &mut Store,
        gateway: &str,
        lost: &mut Vec<String>,
    ) -> Result<String, String> {
        if store.devices.contains_key(gateway) {
            if let Some(token) = secrets::get_async(token_key(gateway)).await? {
                return Ok(token);
            }
            lost.extend(store.forget_gateway(gateway));
        }
        let created = self.register_device(gateway).await.map_err(|e| {
            log::warn!("Gerät nicht angemeldet: {e}");
            "gateway_unavailable".to_string()
        })?;
        secrets::set_async(token_key(gateway), created.token.clone()).await?;
        store.devices.insert(
            gateway.to_string(),
            Device {
                device_id: created.device_id,
            },
        );
        self.save(store)?;
        Ok(created.token)
    }

    /// Das Gateway kennt das Gerät nicht mehr (401 beim Verbinden): Gerät und Endpunkte vergessen, die
    /// Oberfläche meldet die Vereine beim nächsten Abgleich neu an.
    pub async fn device_rejected(&self, app: &AppHandle, gateway: &str, device_id: &str) {
        let mut store = self.store.lock().await;
        if store.devices.get(gateway).map(|d| d.device_id.as_str()) != Some(device_id) {
            return;
        }
        let lost = store.forget_gateway(gateway);
        let _ = self.save(&store);
        drop(store);
        let _ = secrets::delete_async(token_key(gateway)).await;
        self.changed.send_replace(());
        emit_lost(app, lost);
    }
}

fn emit_lost(app: &AppHandle, hosts: Vec<String>) {
    if !hosts.is_empty() {
        log::warn!("Push-Endpunkte verloren: {}", hosts.len());
        let _ = app.emit("cf-push-lost", serde_json::json!({ "hosts": hosts }));
    }
}

fn clean_club_name(name: &str) -> String {
    name.chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect::<String>()
        .trim()
        .to_string()
}

#[tauri::command]
pub async fn push_register(
    app: AppHandle,
    state: State<'_, PushState>,
    host: String,
    club_name: String,
    gateway: String,
    vapid_key: String,
) -> Result<Subscription, String> {
    if !valid_host(&host) {
        return Err("invalid_host".into());
    }
    let gateway = normalize_gateway(&gateway)?;
    let vapid_key = normalize_vapid(&vapid_key)?;
    let club_name = clean_club_name(&club_name);
    let push = state.inner().clone();

    let mut store = push.store.lock().await;
    if let Some(ep) = store.endpoints.get_mut(&host) {
        if ep.gateway == gateway && ep.vapid_key == vapid_key {
            if ep.club_name != club_name {
                ep.club_name = club_name;
                push.save(&store)?;
            }
            return Ok(store.endpoints[&host].subscription());
        }
    }
    // Anderes Gateway oder neuer Schlüssel der Instanz: der alte Endpunkt taugt nicht mehr
    if let Some(old) = store.endpoints.remove(&host) {
        push.save(&store)?;
        push.delete_remote(&old).await;
    }

    let mut lost = Vec::new();
    let token = push.ensure_device(&mut store, &gateway, &mut lost).await?;
    let created = match push.create_endpoint(&gateway, &token, &vapid_key).await {
        Err(GwError::Unauthorized) => {
            lost.extend(store.forget_gateway(&gateway));
            let token = push.ensure_device(&mut store, &gateway, &mut lost).await?;
            push.create_endpoint(&gateway, &token, &vapid_key).await
        }
        other => other,
    }
    .map_err(|e| {
        log::warn!("Endpunkt nicht angelegt: {e}");
        "gateway_unavailable".to_string()
    })?;

    let keys = ece::generate();
    let ep = Endpoint {
        endpoint_id: created.endpoint_id,
        endpoint: created.endpoint,
        gateway,
        vapid_key,
        club_name,
        private_key: URL_SAFE_NO_PAD.encode(keys.private),
        public_key: URL_SAFE_NO_PAD.encode(keys.public),
        auth: URL_SAFE_NO_PAD.encode(keys.auth),
    };
    let sub = ep.subscription();
    store.endpoints.insert(host.clone(), ep);
    push.save(&store)?;
    drop(store);
    push.changed.send_replace(());
    lost.retain(|h| h != &host);
    emit_lost(&app, lost);
    Ok(sub)
}

#[tauri::command]
pub async fn push_unregister(
    state: State<'_, PushState>,
    host: String,
) -> Result<Option<String>, String> {
    let push = state.inner().clone();
    let mut store = push.store.lock().await;
    let Some(old) = store.endpoints.remove(&host) else {
        return Ok(None);
    };
    push.save(&store)?;
    drop(store);
    push.changed.send_replace(());
    push.delete_remote(&old).await;
    Ok(Some(old.endpoint))
}

#[tauri::command]
pub async fn push_endpoint(
    state: State<'_, PushState>,
    host: String,
) -> Result<Option<String>, String> {
    let store = state.store.lock().await;
    Ok(store.endpoints.get(&host).map(|e| e.endpoint.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn endpoint(gateway: &str, id: &str) -> Endpoint {
        Endpoint {
            endpoint_id: id.into(),
            endpoint: format!("{gateway}/v1/push/{id}"),
            gateway: gateway.into(),
            vapid_key: "BAAA".into(),
            club_name: "Testverein".into(),
            private_key: "p".into(),
            public_key: "q".into(),
            auth: "a".into(),
        }
    }

    #[test]
    fn hosts() {
        assert!(valid_host("verein.example.org"));
        assert!(valid_host("localhost:8080"));
        assert!(valid_host("127.0.0.1:443"));
        assert!(!valid_host(""));
        assert!(!valid_host("verein.example.org/pfad"));
        assert!(!valid_host("a b"));
        assert!(!valid_host("host:"));
        assert!(!valid_host("host:99999"));
        assert!(!valid_host(".example.org"));
        assert!(!valid_host("user@example.org"));
    }

    #[test]
    fn gateways() {
        assert_eq!(
            normalize_gateway("https://Push.Example.org/").unwrap(),
            "https://push.example.org"
        );
        assert_eq!(
            normalize_gateway("https://push.example.org:443/gw/").unwrap(),
            "https://push.example.org/gw"
        );
        assert_eq!(
            normalize_gateway("http://127.0.0.1:8090").unwrap(),
            "http://127.0.0.1:8090"
        );
        assert!(normalize_gateway("http://push.example.org").is_err());
        assert!(normalize_gateway("https://u:p@push.example.org").is_err());
        assert!(normalize_gateway("https://push.example.org/?x=1").is_err());
        assert!(normalize_gateway("ftp://push.example.org").is_err());
        assert_eq!(
            stream_url("https://push.example.org/gw"),
            "wss://push.example.org/gw/v1/stream"
        );
        assert_eq!(
            stream_url("http://localhost:8090"),
            "ws://localhost:8090/v1/stream"
        );
        assert_eq!(
            api_url("https://push.example.org/gw", &["v1", "endpoints", "a/b"])
                .unwrap()
                .as_str(),
            "https://push.example.org/gw/v1/endpoints/a%2Fb"
        );
        let k = token_key("https://push.example.org");
        assert!(secrets::valid_key(&k));
        assert_eq!(k.len(), "cf.pushgw.".len() + 32);
    }

    #[test]
    fn vapid() {
        let key = URL_SAFE_NO_PAD.encode([4u8; 65]);
        assert_eq!(normalize_vapid(&key).unwrap(), key);
        assert_eq!(normalize_vapid(&URL_SAFE.encode([4u8; 65])).unwrap(), key);
        assert!(normalize_vapid(&URL_SAFE_NO_PAD.encode([3u8; 65])).is_err());
        assert!(normalize_vapid(&URL_SAFE_NO_PAD.encode([4u8; 33])).is_err());
        assert!(normalize_vapid("kein base64!").is_err());
    }

    #[test]
    fn store_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("push.json");
        assert_eq!(Store::load(&path), Store::default());

        let gw = "https://push.example.org";
        let mut store = Store::default();
        store.devices.insert(
            gw.into(),
            Device {
                device_id: "d1".into(),
            },
        );
        store
            .endpoints
            .insert("a.example.org".into(), endpoint(gw, "e1"));
        store
            .endpoints
            .insert("b.example.org".into(), endpoint(gw, "e2"));
        store.endpoints.insert(
            "c.example.org".into(),
            endpoint("https://other.example.org", "e3"),
        );
        store.save(&path).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let loaded = Store::load(&path);
        assert_eq!(loaded, store);

        // Gateway ohne Gerät zählt nicht als aktiv
        let active = loaded.active_gateways();
        assert_eq!(active.len(), 1);
        assert_eq!(active[gw], "d1");
        assert_eq!(loaded.find(gw, "e2").unwrap().0, "b.example.org");
        assert!(loaded.find("https://other.example.org", "e1").is_none());

        let mut store = loaded;
        let mut lost = store.forget_gateway(gw);
        lost.sort();
        assert_eq!(lost, ["a.example.org", "b.example.org"]);
        assert!(store.devices.is_empty());
        assert_eq!(store.endpoints.len(), 1);

        std::fs::write(&path, b"{kaputt").unwrap();
        assert_eq!(Store::load(&path), Store::default());
    }

    fn vapid_auth(endpoint: &str, key: &p256::ecdsa::SigningKey) -> String {
        use p256::ecdsa::signature::Signer;
        let aud = Url::parse(endpoint).unwrap().origin().ascii_serialization();
        let exp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 3600;
        let part = |v: serde_json::Value| URL_SAFE_NO_PAD.encode(v.to_string());
        let input = format!(
            "{}.{}",
            part(serde_json::json!({ "typ": "JWT", "alg": "ES256" })),
            part(serde_json::json!({ "aud": aud, "exp": exp, "sub": "mailto:test@example.org" }))
        );
        let sig: p256::ecdsa::Signature = key.sign(input.as_bytes());
        let k = URL_SAFE_NO_PAD.encode(key.verifying_key().to_encoded_point(false).as_bytes());
        format!(
            "vapid t={input}.{}, k={k}",
            URL_SAFE_NO_PAD.encode(sig.to_bytes())
        )
    }

    /// Protokoll gegen ein laufendes Gateway (SPEC-desktop § 4):
    /// `CF_TEST_PUSHGW=http://127.0.0.1:18473 cargo test -- --ignored`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn gateway_protocol() {
        use futures_util::{SinkExt, StreamExt};
        use rand_core::{OsRng, RngCore};
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::{Error as WsError, Message};

        let gw =
            normalize_gateway(&std::env::var("CF_TEST_PUSHGW").expect("CF_TEST_PUSHGW")).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let push = Push::new(dir.path().join("push.json"));
        let connect = |token: &str| {
            let mut req = stream_url(&gw).into_client_request().unwrap();
            req.headers_mut()
                .insert("authorization", format!("Bearer {token}").parse().unwrap());
            tokio_tungstenite::connect_async(req)
        };

        let dev = push.register_device(&gw).await.unwrap();
        let vapid = p256::ecdsa::SigningKey::random(&mut OsRng);
        let vapid_pub =
            URL_SAFE_NO_PAD.encode(vapid.verifying_key().to_encoded_point(false).as_bytes());
        assert!(matches!(
            push.create_endpoint(&gw, "falsch", &vapid_pub).await,
            Err(GwError::Unauthorized)
        ));
        let ep = push
            .create_endpoint(&gw, &dev.token, &vapid_pub)
            .await
            .unwrap();

        // Senden wie eine Instanz (pywebpush: VAPID, aes128gcm, TTL)
        let keys = ece::generate();
        let plain = br#"{"title":"Test","url":"/chats/1"}"#;
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let body = ece::encrypt(
            &keys.public,
            &keys.auth,
            plain,
            salt,
            &p256::SecretKey::random(&mut OsRng),
        );
        let send = |body: Vec<u8>| {
            push.http
                .post(&ep.endpoint)
                .header("Authorization", vapid_auth(&ep.endpoint, &vapid))
                .header("Content-Encoding", "aes128gcm")
                .header("TTL", "60")
                .body(body)
                .send()
        };
        assert_eq!(send(body.clone()).await.unwrap().status(), 201);

        let (mut ws, _) = connect(&dev.token).await.unwrap();
        let msg = tokio::time::timeout(Duration::from_secs(10), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let v: serde_json::Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        assert_eq!(v["type"], "msg");
        assert_eq!(v["endpoint_id"], ep.endpoint_id.as_str());
        let payload = URL_SAFE_NO_PAD
            .decode(v["payload"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            ece::decrypt(&keys.private, &keys.auth, &payload).unwrap(),
            plain
        );
        let ack = serde_json::json!({ "type": "ack", "id": v["id"] }).to_string();
        ws.send(Message::Text(ack.into())).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let _ = ws.close(None).await;

        // Bestätigt: kommt beim nächsten Verbinden nicht wieder
        let (mut ws, _) = connect(&dev.token).await.unwrap();
        assert!(tokio::time::timeout(Duration::from_millis(1500), ws.next())
            .await
            .is_err());
        let _ = ws.close(None).await;

        match connect("falsch").await {
            Err(WsError::Http(res)) => assert!(crate::gateway::rejected(res.status())),
            other => panic!("Handshake mit falschem Token: {:?}", other.map(|_| ())),
        }

        // Gelöschter Endpunkt: Instanzen bekommen 404 und löschen ihr Abo
        let del = push
            .http
            .delete(api_url(&gw, &["v1", "endpoints", &ep.endpoint_id]).unwrap())
            .bearer_auth(&dev.token)
            .send()
            .await
            .unwrap();
        assert!(del.status().is_success());
        assert_eq!(send(body).await.unwrap().status(), 404);
    }

    #[test]
    fn subscription_json() {
        let sub = endpoint("https://push.example.org", "e1").subscription();
        assert_eq!(
            serde_json::to_value(&sub).unwrap(),
            serde_json::json!({
                "endpoint": "https://push.example.org/v1/push/e1",
                "keys": { "p256dh": "q", "auth": "a" }
            })
        );
    }
}
