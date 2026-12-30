# clubforge – Desktop-App und Push-Gateway

> Status: **Entwurf v0.1** · Stand: 2026-10-28 · Ergänzt [`SPEC-plattform.md`](SPEC-plattform.md) § 5 und § 7.1 ·
> Entscheidung: [ADR 0002](../../adr/0002-desktop-tauri.md)

## 0. Entscheidungen

| Thema | Entscheidung |
|---|---|
| Ziel | Desktop-App für **macOS und Windows**, eine App für alle Vereine (wie die Mehrvereins-App am Handy), Parität mit der bisherigen App am Desktop |
| Technik | **Tauri 2** um den Web-Export der Expo-App (`apps/mobile`), Build-Variante `EXPO_PUBLIC_DESKTOP=1` |
| Benachrichtigungen | **Pflicht**. Über das zentrale **Push-Gateway** (SPEC-plattform § 7.1), das jetzt mitgebaut wird. Zustellung, solange die App läuft (Tray/Menüleiste, Autostart). Bei beendeter App erst mit APNs (macOS) bzw. später |
| Signierung | **später** (Apple Developer Account, Windows-Zertifikat). Bis dahin warnen Gatekeeper und SmartScreen beim ersten Start |
| Bau | macOS lokal auf dem Mac (wie iPhone-Builds), Windows über GitHub Actions (nur bei Tags oder von Hand) |

## 1. Was die App ist

- Fenster mit der Web-Oberfläche (Desktop-Layout ab 900 px, SPEC-darstellung), Daten offline wie im Web (PowerSync, IndexedDB).
- **Mehrere Vereine** wie in der Handy-App (SPEC-plattform § 5.2/5.3): Verein per Adresse oder Join-Link
  `org.clubforge.app://join?host=…` verbinden, wechseln, entfernen. Ohne aktiven Verein trägt die App die clubforge-Marke.
- **Anmeldung wie in der Handy-App**: PKCE im **System-Browser**, Rückleitung auf `org.clubforge.app:/oauth/<host>` (Deep
  Link), danach Bearer-Tokens. Stand 0.9.1: Seit 0.7.0 vermittelt die Instanz die Anmeldung, die App löst den Einmal-Code unter
  `POST /api/v1/auth/native/redeem` ein ([SPEC-anmeldung](SPEC-anmeldung.md) § 4) statt über `/auth/native/session`. Das
  Refresh-Token liegt im Schlüsselbund des Systems (macOS Keychain, Windows Credential Manager), je Verein ein Eintrag.
- **Systemmitteilungen** über das Push-Gateway, mit Vereinsname, Klick öffnet Verein und Ziel. Zahl der ungelesenen
  Nachrichten am Dock-Symbol (macOS) bzw. als Overlay in der Taskleiste (Windows).
- Fenster schließen heißt **ausblenden**: Die App läuft im Tray (Windows) bzw. in der Menüleiste und im Dock (macOS)
  weiter, damit Mitteilungen ankommen. „Beenden“ im Tray-Menü beendet sie. **Autostart** beim Anmelden am System, in
  den Einstellungen abschaltbar; beim ersten Start an.
- Nur eine laufende Instanz; ein zweiter Start (auch über einen Deep Link) holt das vorhandene Fenster nach vorn.

Nicht in v1: Signierung und Notarisierung, Mitteilungen bei beendeter App, Mac App Store und Microsoft Store, Linux
(technisch fast gratis, aber ungetestet), Ansicht „Alle Termine“ über Vereine hinweg.

## 2. Aufbau

```
apps/desktop/                 Tauri-Hülle (Rust), baut apps/mobile mit EXPO_PUBLIC_DESKTOP=1 als Frontend
  src-tauri/src/              Fenster, Tray, Deep Links, Schlüsselbund, Gateway-Verbindung, Mitteilungen
apps/mobile/src/**.desktop.ts Desktop-Fassungen von auth, clubs/store, push, pwa, db/powersync
server/clubforge/pushgw/      Push-Gateway (eigener Dienst im selben Image, eigener Compose-Dienst)
```

### 2.1 Frontend (Web-Export für den Desktop)

- `EXPO_PUBLIC_DESKTOP=1` beim Export (`pnpm --filter @clubforge/mobile export:desktop` → `apps/mobile/dist-desktop`).
  Metro nimmt dann für eine Datei `x.web.ts(x)` die Nachbardatei `x.desktop.ts(x)`, falls es sie gibt
  (`metro.config.js`): `auth/auth`, `clubs/store`, `db/powersync`, `push`, `pwa`, `desktop-shell`. Der Web-Export für
  Caddy bleibt unverändert; Typprüfung über `src/desktop/parity.ts` (gleiche Exporte wie die Web-Fassung). Die
  Brücke zur Hülle steht in `src/desktop/bridge.ts`.
- `config.ts`: `DESKTOP` = Web-Laufzeit mit `EXPO_PUBLIC_DESKTOP=1`; `MULTI_CLUB` ist dort an. `SAME_ORIGIN` (nur
  Web hinter Caddy) entscheidet, ob API, Manifest und Teilen-Links relativ zum eigenen Ursprung laufen; am Desktop
  kommen sie wie nativ aus dem Manifest bzw. dem Host.
- Mitteilungen sind Pflicht: Nach der Anmeldung schaltet `ensurePush` (push.desktop.ts) sie für den Verein ein,
  solange die Person sie unter Ich › Geräte nicht für diesen Verein ausgeschaltet hat. Beim ersten Start schaltet
  die App den Autostart ein (abschaltbar unter Ich › Geräte).
- Kein Service Worker (`sw.js`), keine Installationsangebote; Badge über Tauri.
- **PowerSync unter `tauri://`** (Befunde des Spikes, macOS WKWebView):
  1. Ein Worker kann unter `tauri://localhost` keine weiteren Skripte (`import()`) und keine Dateien (`fetch`) vom
     eigenen Ursprung laden; WebKit reicht diese Anfragen nicht an den Tauri-Handler weiter. Der Export bündelt deshalb
     den PowerSync-Worker in **eine** Datei und bettet die benötigte wasm-Datei ein
     (`apps/mobile/scripts/inline-powersync-worker.mjs`, aufgerufen von `export-desktop.mjs`); fehlt die erwartete
     wasm-Datei oder lädt der gebündelte Worker noch Teile nach, bricht der Build ab.
  2. Ein **SharedWorker** darf unter `tauri://` kein IndexedDB öffnen (`SecurityError`). Die Desktop-Fassung öffnet die
     Datenbank deshalb mit `enableMultiTabs: false` (dedizierter Worker; Sync im Fenster). Die App hat ohnehin nur ein Fenster.
  3. Sync (HTTP-Streaming und WebSocket) zum Sync-Host, Manifest, `/api/v1/version` und der Token-Endpunkt von Zitadel
     funktionieren ohne Änderung (CORS dort schon offen).
  4. WebKit hält Teile des HTTP-Streams zurück, bis der nächste Block kommt (beim Sync bis zu 20 s, Messung 2026-12-26).
     Auf dem Mac und in Safari läuft der Sync deshalb über WebSocket, unter Windows nicht; scheitert WebSocket, geht es
     über HTTP weiter (core `sync-transport.ts`, App `db/transport.ts`). Das WebKit von Playwright zeigt den Fehler nicht,
     nur das des Systems.
- Deep Links und Mitteilungen funktionieren unter macOS nur aus einer **installierten** App (bei LaunchServices
  registriert, z. B. in `/Applications` oder `~/Applications`), nicht aus `target/` oder `/tmp`.

### 2.2 Rust-Hülle (`apps/desktop/src-tauri`)

Plugins: `single-instance` (zuerst registriert; Windows liefert Deep Links an die laufende Instanz), `deep-link`,
`opener`, `notification` (Klick über `on_action` in Rust), `autostart`, `updater` (nur wenn beim Build
`CF_DESKTOP_UPDATE_URL` gesetzt ist; einen festen öffentlichen Ort für `latest.json` gibt es noch nicht).

Befehle an die Oberfläche (`invoke`):

| Befehl | Zweck |
|---|---|
| `secret_get/secret_set/secret_delete(key)` | Schlüsselbund (`keyring`), Dienst `org.clubforge.desktop`; Refresh-Tokens je Verein |
| `push_register({host, club_name, gateway, vapid_key})` | Gerät beim Gateway (einmalig) und Endpunkt für diesen Verein anlegen; liefert `{endpoint, keys: {p256dh, auth}}` im Format von `PushSubscription.toJSON()` |
| `push_unregister({host})` | Endpunkt beim Gateway löschen, Schlüssel vergessen; liefert den alten Endpunkt (die Oberfläche trägt ihn beim Verein aus) |
| `push_endpoint({host})` | Endpunkt dieses Geräts für den Verein oder `null` |
| `set_badge(count)` | Dock-Badge (macOS) bzw. Overlay (Windows) |
| `autostart_get/autostart_set` | über das Plugin |

Ereignisse an die Oberfläche: `cf-open {host, url}` (Klick auf eine Mitteilung), Deep Links über das Plugin.

Die Verbindung zum Gateway, die Entschlüsselung (RFC 8291, `aes128gcm`, Crate `ece`) und das Anzeigen laufen in Rust,
unabhängig davon, ob das Fenster sichtbar ist. Gerätedaten und Endpunkt-Schlüssel liegen im App-Datenverzeichnis
(`push.json`, nur für die Person lesbar), das Geräte-Token im Schlüsselbund.

### 2.3 Server der Vereine

- `CF_PUSH_GATEWAY` (leer = aus; `https://push.clubforge.org`, sobald das Gateway dort läuft): Das Manifest meldet es unter
  `endpoints.push_gateway`; `push.endpoint_allowed` erlaubt Endpunkte auf diesem Host (https, Port 443). Sonst bleibt
  die Zustellung unverändert: Der Zustell-Job schickt Standard-Web-Push (VAPID, `aes128gcm`).
- **CORS** für die Herkunft der Desktop-App (`tauri://localhost` macOS, `http://tauri.localhost` Windows;
  `CF_DESKTOP_ORIGINS`), ohne Cookies. Cookie-Sitzung und CSRF-Schutz des Webs bleiben unberührt: Die Herkunft der
  Desktop-App ist keine Webseite, und Antworten mit Cookies gibt es für sie nicht (kein `Allow-Credentials`). Gemeinsamer
  Code ruft deshalb mit `credentials: 'same-origin'` auf, nie mit `include`: Damit sperrte die App jede Antwort.
- Caddy: `/maps/*` mit `Access-Control-Allow-Origin: *` (öffentliche Kacheln, Range-Requests), sonst bleibt die Karte
  am Desktop leer.

## 3. Push-Gateway

Ein kleiner Dienst (FastAPI, SQLite), zunächst auf dem Server der Beispiel-Instanz (SPEC-plattform § 7.1). Er hält
**keine Inhalte im Klartext**: Die Nachricht ist Ende-zu-Ende verschlüsselt (RFC 8291), das Gateway speichert sie nur,
bis das Gerät sie abholt.

### 3.1 Begriffe

- **Gerät**: eine Installation der Desktop-App. Hat eine ID und ein geheimes Token (32 Byte, base64url; gespeichert
  wird nur SHA-256). Transport `ws`; Handys haben `apns` oder `fcm` und ein Ziel (Token bei Apple oder Google, § 3.4).
- **Endpunkt**: ein Verein auf einem Gerät. Öffentliche URL `<PUSHGW_PUBLIC_URL>/v1/push/<opaque>` (opaque: 32 Byte
  zufällig, base64url). Gebunden an den **VAPID-Schlüssel der Instanz** (`/api/v1/push/vapid-key`), bei der sich das
  Gerät angemeldet hat.

### 3.2 Schnittstelle `/v1`

Alle Antworten JSON, Fehler als `{"code": …, "detail": …}`.

| Aufruf | Anmeldung | Wirkung |
|---|---|---|
| `POST /v1/devices` `{platform}` | – (Rate-Limit je IP) | `201 {device_id, token}` |
| `POST /v1/devices` mit Ziel (Handys, § 3.4) | – (Rate-Limit je IP) | wie oben |
| `PUT /v1/devices/me/target` | Bearer | Ziel und Lebenszeichen melden, `204`; `401` = Gerät ist weg, neu anlegen |
| `GET /v1/info` | – | `{"transports": ["ws", "apns", "fcm"]}`, nur eingerichtete |
| `DELETE /v1/devices/me` | `Authorization: Bearer <token>` | Gerät, Endpunkte und Nachrichten löschen |
| `POST /v1/endpoints` `{vapid_key}` | Bearer | `201 {endpoint_id, endpoint}`; `vapid_key` = unkomprimierter P-256-Schlüssel, base64url (65 Byte) |
| `DELETE /v1/endpoints/{endpoint_id}` | Bearer | Endpunkt löschen; Instanzen bekommen danach `404` und löschen ihr Abo |
| `POST /v1/push/{opaque}` | VAPID (RFC 8292) | Nachricht annehmen: `201`, `Location` |
| `GET /v1/stream` (WebSocket) | Bearer im Handshake | Nachrichten abholen; ohne gültiges Token lehnt das Gateway den Handshake ab (`403`) |
| `GET /healthz` | – | `200` |

**Annahme einer Nachricht** (`POST /v1/push/{opaque}`, RFC 8030):

- `Authorization: vapid t=<JWT>, k=<Schlüssel>`; ES256, `aud` = Ursprung von `PUSHGW_PUBLIC_URL`, `exp` in der Zukunft und
  höchstens 24 h entfernt, `k` = gebundener Schlüssel. Sonst `401` (fehlt, ungültig, abgelaufen) bzw. `403` (fremder Schlüssel).
- `Content-Encoding: aes128gcm` (sonst `415`), Inhalt höchstens 4096 Byte (sonst `413`), `TTL` Pflicht (0 bis 7 Tage,
  größere Werte werden gekürzt), `Urgency` und `Topic` optional. Eine noch nicht abgeholte Nachricht desselben
  Endpunkts mit gleichem `Topic` wird ersetzt.
- Unbekannter Endpunkt `404`. Rate-Limit je VAPID-Schlüssel und je Endpunkt `429`. Gesperrte Instanz-Schlüssel
  (`PUSHGW_BLOCKED_KEYS`) `403`.
- Höchstens 200 offene Nachrichten je Gerät; darüber fällt die älteste weg.

**Abholen** (`/v1/stream`): Nach dem Verbinden schickt das Gateway alle offenen Nachrichten, danach neue sofort.

```json
{"type": "msg", "id": "<uuid>", "endpoint_id": "<id>", "payload": "<base64url aes128gcm>", "urgency": "normal", "topic": "…"}
```

Das Gerät antwortet `{"type": "ack", "id": "<uuid>"}`; erst dann wird die Nachricht gelöscht. Nicht bestätigte kommen
beim nächsten Verbinden wieder (die App erkennt Wiederholungen an der ID). Ping alle 30 s. Ein Gerät hat höchstens
eine Verbindung; eine neue löst die alte ab.

**Aufräumen**: abgelaufene Nachrichten (TTL); Geräte, die sich 90 Tage nicht verbunden haben, samt Endpunkten
(Handys: 270 Tage ohne Meldung des Ziels).

### 3.3 Betrieb

- Compose-Dienst `push-gateway` (Profil `push-gateway`), gleiches Image, `uvicorn clubforge.pushgw.app:app`, ein
  Prozess (Verbindungen im Speicher, SQLite im Volume `pushgw-data` unter `/pushgw`), read-only, ohne Datenbank und
  ohne Geheimnisse der Instanz. Lauscht auf `BIND_IP:PUSHGW_PORT` (Standard 8446); davor ein TLS-Proxy mit
  WebSocket-Upgrade für den eigenen Host (`push.clubforge.org`).
- Einstellungen: `PUSHGW_PUBLIC_URL` (Standard `https://push.clubforge.org`), `PUSHGW_BLOCKED_KEYS` (VAPID-Schlüssel
  gesperrter Instanzen, base64url, durch Komma getrennt).
- Schlüssel für Apple und Google: [Push-Gateway](../../betrieb/push-gateway.md).

### 3.4 Handys (APNs und FCM)

Formen der Nachrichten (`e` ist die `endpoint_id`, `b` der unveränderte `aes128gcm`-Inhalt):

- **APNs:** `{"aps": {"alert": {"title": "clubforge", "body": "Neue Mitteilung"}, "mutable-content": 1}, "cf": {"v": 1, "e": "…", "b": "…"}}`
- **FCM:** nur Daten, keine `notification`: `{"cf_v": "1", "cf_e": "…", "cf_b": "…"}`, `android.priority = HIGH`

Die Schnittstelle zu den Instanzen bleibt gleich, mit diesen Unterschieden:

- **Anlegen:** `{platform: "ios"|"android", transport, target, target_kind, environment, app_id}`. `ios` gehört zu `apns` (nur
  `token`), `android` zu `fcm` (`token` oder `fid`). Fremde `app_id` → `422 unknown_app`, Transport nicht eingerichtet →
  `503 transport_unavailable`.
- **Weiterreichen statt ablegen**, Zeitlimit 5 s. Inhalt höchstens 2900 Byte (`413`). `/v1/stream` gibt es für Handys nicht.
- **Fehler:** `410` nur, wenn Apple (`410`, `BadDeviceToken`, `DeviceTokenNotForTopic`) oder Google (`UNREGISTERED`, ungültiges
  Token) das Ziel für ungültig erklärt; das Gerät ist dann samt allen Endpunkten gelöscht. `BadDeviceToken` prüft vorher die andere
  Umgebung. Drosselung → `429`. Alles andere, auch eigene Konfigurationsfehler und Unbekanntes → `503`: Instanzen löschen ein Abo
  auch bei anderen `4xx` nach einigen Versuchen.
- **Test-Mitteilung:** Neue und gewechselte Ziele prüft das Gateway unsichtbar (APNs `background`, FCM `validate_only`). Nimmt der
  Anbieter das Ziel an, gilt es als bestätigt; bis dahin 10 Nachrichten je Stunde, danach 120 je Minute und Gerät.
- **Dasselbe Ziel** in höchstens 3 Geräten (`409 too_many_devices`) und 10 Anmeldungen je Stunde (`429`). Platz machen nur Geräte
  ohne Endpunkt, die älter als eine Stunde sind.
- **Instanz:** `push_gateway.py` fragt `/v1/info` stündlich ab; das Manifest meldet `push_gateway_transports` (`apns`, `fcm`).

## 4. Tests

- Server (pytest): `endpoint_allowed` mit Gateway-Host, Manifest, CORS-Preflight für beide Herkünfte; Gateway im
  Testprozess mit echtem pywebpush-Versand über `delivery`, Entschlüsselung mit `http_ece`; VAPID falsch → 401/403,
  unbekannt → 404, TTL, Topic, Obergrenzen.
- Rust (`cargo test`): Entschlüsselung eines mit pywebpush erzeugten Testvektors; Protokoll gegen ein laufendes Gateway
  (`--ignored`).
- App: `pnpm typecheck`, Vitest, Web-Export baut weiter.
- Von Hand (macOS, installierte App): Start, Verein verbinden, Deep Link kalt und warm, Mitteilung und Badge, Fenster
  schließen und wieder öffnen.

## 5. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.1 | 2026-10-28 | Erster Entwurf nach dem Spike (macOS) |
