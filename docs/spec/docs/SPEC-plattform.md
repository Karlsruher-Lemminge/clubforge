# clubforge – Plattform-Spezifikation (Open Source, mehrere Vereine)

> Status: **Entwurf v0.2** · Stand: 2026-10-10 · Ergänzt [`SPEC.md`](SPEC.md) und [`SPEC-v2-architektur.md`](SPEC-v2-architektur.md)
>
> Arbeitstitel des Projekts: **clubforge** (bis ein besserer Name gefunden ist). **Lemmingbau** ist die Instanz der Karlsruher Lemminge.

## 0. Entscheidungen

| Thema | Entscheidung |
|---|---|
| Produkt | **clubforge**: Open-Source-Vereins-App für beliebige Vereine |
| Instanz der Lemminge | **Lemmingbau** (Name, Theme, Begriffe wie „Rudel“, Erweiterungen) |
| Lizenz | **AGPL-3.0** (Server, App, Push-Gateway); Dokumentation unter CC BY-SA 4.0 |
| Herausgeber der App und Betreiber der zentralen Dienste | zunächst **Karlsruher Lemminge e.V.** |
| Sprachen | **Deutsch und Englisch** von Anfang an |
| Architektur | Variante B ([`SPEC-v2-architektur.md`](SPEC-v2-architektur.md)) mit **einer** gemeinsamen App für alle Vereine; Variante A bleibt Ausweichweg |
| Mandanten | **ein Server (Instanz) pro Verein**; ein Server für mehrere Vereine ist nicht Ziel von v1 |
| Domain des Projekts | Vorschlag `clubforge.org` (am 2026-10-10 noch frei; `.dev` ebenfalls frei; `.app`, `.de`, `.io` und `.eu` vergeben) |

Alles Fachliche aus `SPEC.md` gilt weiter. Wo dort „Rudel“, „Lemminge“, Vereinsfarben oder easyVerein fest genannt sind, gilt: **Das ist die Konfiguration der Instanz Lemmingbau**, kein fester Bestandteil des Produkts (§ 2).

---

## 1. Produkt und Instanz

```
clubforge (Produkt, AGPL, github.com/<org>/clubforge)
├─ Server-Image (FastAPI, Worker, Sync-Regeln, Migrationen)
├─ App (Expo: iOS, Android, Web) – EINE App in den Stores: „clubforge“
├─ Module (Mitfahrten, Umfragen, Neuigkeiten, … – im Produkt enthalten, pro Instanz schaltbar)
├─ Adapter (Mitglieder: easyVerein, CSV, Einladungen, SCIM; Login: Zitadel, beliebiges OIDC)
└─ zentrale Dienste (Push-Gateway, Link-Weiterleitung, Instanz-Verzeichnis, Demo)

Lemmingbau (Instanz, eigenes Repo z. B. cygnusb/lemmingbau)
├─ instance.yaml (Name, Theme, Begriffe, Module, Abteilungen, Rollen, Rechte-Standards)
├─ assets/ (Logo, Icon, Schriften)
├─ plugins/ (vereinsspezifische Server-Plugins, optional)
└─ deploy/ (Compose-Overrides, .env.example, Backup-Ziele)
```

- **Ein Server pro Verein**. Das bedeutet getrennte Datenbanken, eigene Domain, eigener Login-Dienst und eigene Verantwortung für den Datenschutz. Mehrere Vereine auf einem Server (Hosting-Angebot) ist eine spätere Option. Das Datenmodell hat dafür bereits eine Tabelle `club` mit genau einer Zeile.
- **Upgrades**: Instanzen ziehen versionierte Images (`ghcr.io/<org>/clubforge-api:1.4.2`). Die Datenbank-Migrationen laufen beim Start. Die App unterstützt immer **die aktuelle und die vorherige Server-Hauptversion** (§ 5.4).

---

## 2. Konfiguration pro Instanz

Die Konfiguration liegt in der Datenbank und ist in der Admin-Oberfläche bearbeitbar. `instance.yaml` dient als reproduzierbarer Startwert (Import beim ersten Start bzw. per `clubforge config apply`).

| Bereich | Inhalt | Beispiel Lemmingbau |
|---|---|---|
| Identität | Vereinsname, Kurzname, Domain, Kontakt, Impressum, Datenschutzerklärung (pro Sprache) | „Karlsruher Lemminge e.V.“, „Lemmingbau“ |
| Theme | Design-Tokens hell/dunkel (Primär, Akzent, Hintergrund, Flächen, Warnung …), Schrift für Überschriften und Text (aus einer kuratierten Liste offener Schriften oder hochgeladen), Logo (rund bzw. quadratisch, Wortmarke hell/dunkel), Ecken-Radius | `#095291` / `#021934` / `#76CAE5`, Fjalla One + Lato |
| **Begriffe** | Überschreibungen der Standardbegriffe pro Sprache: Gruppe, Abteilung, Mitglied, Termin, Kanal, Thema … | Gruppe → „Rudel“ (de) / „Pack“ (en) |
| Struktur | Abteilungen, System-Gruppe „Alle Mitglieder“ (Name überschreibbar), Vereinsrollen, Standard-Capabilities | Triathlon, Radsport („die Soffi“), Skilanglauf; „Alle Lemminge“ |
| Module | an/aus und Einstellungen je Modul | Mitfahrten an, Umfragen an, Anwesenheit aus |
| Mitgliederquelle | Adapter und Zuordnungen (§ 6) | easyVerein, Abteilungs-Zuordnung über Gruppen |
| Login | OIDC-Issuer, Client-IDs (Web/Native), Provisionierung ja/nein | Zitadel unter `login.karlsruher-lemminge.de` |
| Integrationen | SMTP, Google-Kalender, Geocoder, Embeddings | GWS-Relay, Abteilungskalender |
| Sprachen | angebotene Sprachen, Standard | de (Standard), en |

**Regel für den Code**: Im Produkt-Code gibt es **keine** vereinsspezifischen Texte, Farben oder Begriffe. Farben kommen nur aus Tokens, Begriffe nur aus i18n-Schlüsseln mit Platzhaltern (`{{term.group}}`). Ein Lint-Schritt in der CI sucht nach fest eingebauten Farbwerten und deutschen bzw. englischen Texten in Komponenten.

---

## 3. Mehrsprachigkeit (Deutsch und Englisch)

- **Oberfläche**: `i18next` mit Namespaces je Modul; Dateien `locales/{de,en}/*.json` in `packages/core`. Die CI bricht ab, wenn ein Schlüssel in einer Sprache fehlt.
- **Backend**: Mails, Push-Texte, iCal-Texte und Fehlermeldungen über Babel bzw. gettext. Problem-Details enthalten einen stabilen `code`, und die App übersetzt anhand des `code`.
- **Begriffs-Schicht**: Die Übersetzung wird in drei Stufen aufgelöst: Produkt-Standard → Instanz-Überschreibung → (später) Community-Übersetzungen. Begriffe stehen als eigene Schlüssel (`term.group.one`, `term.group.other`, `term.group.accusative` …), damit Deutsch grammatisch korrekt bleibt: „Rudel beitreten“, „in 3 Rudeln“.
- **Sprachwahl**: pro Person, Standard ist die Sprache des Geräts. Fehlt sie bei der Instanz, gilt der Instanz-Standard.
- **Inhalte** (Termine, Nachrichten, Neuigkeiten) werden nicht übersetzt. Instanz-Texte wie Datenschutz und Infoseiten gibt es pro Sprache.
- **Formate**: `Intl` bzw. `date-fns` mit Locale; Zeitzone pro Instanz (Standard Europe/Berlin).
- **Suche**: Stemmer und Stoppwörter für Deutsch und Englisch, je nach Sprache des Inhalts (erkannt bzw. Instanz-Standard).
- **Weitere Sprachen** über eine Übersetzungsplattform (z. B. Weblate), wenn andere Vereine beitragen.

---

## 4. Erweiterungen

### 4.1 Grundsatz

**Eine** App in den Stores bedient alle Vereine. Die Store-Regeln, insbesondere die von Apple, verbieten das Nachladen von ausführbarem Code, der die Funktion der App ändert. Deshalb **laden Erweiterungen in der App keinen eigenen Code**. Sie wirken in sechs Stufen:

| Stufe | Mechanismus | Läuft | Offline | gemeinsame App |
|---|---|---|---|---|
| **1. Konfiguration** | Theme, Begriffe, Zusatzfelder (Profil, Termin, Zusage-Fragen), Termintypen, Menü-Links, Info-Seiten (Markdown) | Daten | ✓ | ✓ |
| **2. Eingebaute Module** | Mitfahrten, Umfragen, Neuigkeiten, Anwesenheit, Kurse/Anmeldungen, Hallen-/Bahnenbelegung, Wettkampf-Meldungen … werden im Produkt entwickelt und pro Instanz geschaltet | App + Server | ✓ | ✓ |
| **3. Server-Plugins** | Python-Pakete mit Entry Points: Commands, Outbox-Consumer, periodische Jobs, Adapter, Benachrichtigungsregeln, ausgehende Webhooks | Server | – | ✓ (unsichtbar für die App) |
| **4. Server-beschriebene Oberfläche** | Plugins liefern Bildschirme und Karten als **deklaratives JSON**; die App rendert sie mit eigenen Komponenten | Daten | ✓ | ✓ |
| **5. Web-Mini-Apps** | HTML-Seite eines Plugins in einer WebView mit Brücke (Token, Theme, Sprache, Navigation) | WebView | eingeschränkt | ✓ unter Auflagen |
| **6. Eigener nativer Code** | eigene, gebrandete App aus dem Open-Source-Repo (White-Label-Build) | eigene App | ✓ | ✗ |

**Empfehlung für Mitwirkende**: Was mehreren Vereinen nützt, soll als **Modul (Stufe 2)** ins Produkt. Stufe 4 ist für Vereinsspezifisches gedacht, Stufe 5 nur für Sonderfälle.

### 4.2 Server-Plugins (Stufe 3)

```toml
# pyproject.toml eines Plugins
[project.entry-points."clubforge.plugins"]
lemminge_turmberg = "lemminge_turmberg:plugin"
```

```python
from clubforge.plugins import Plugin, command, on_event, job, ui

plugin = Plugin(id="lemminge.turmberg", version="1.0.0", requires="clubforge>=1.2,<2")

@on_event("CommitmentChanged")            # Outbox-Consumer mit eigener Watermark
async def count_helpers(evt, ctx): ...

@command("turmberg.register_result")      # erscheint als POST /api/v1/commands/ext/lemminge.turmberg/register_result
async def register_result(cmd, ctx): ...  # ctx.authz, ctx.records, ctx.notify, ctx.i18n

@job(cron="0 6 * * *")
async def nightly(ctx): ...

ui.register(...)                          # Stufe-4-Beschreibungen, siehe 4.3
```

- **Datenhaltung**: Standard ist die generische Tabelle `extension_record` (`plugin_id`, `type`, `id`, `scope_type` ∈ {club, gruppe, termin, member}, `scope_id`, `data` jsonb, `updated_at`, `deleted_at`).
  - Diese Tabelle wird über die Sync-Regeln **nach Scope** synchronisiert, mit denselben Rechten wie der Scope, und ist damit offline verfügbar.
  - Plugins mit größerem Bedarf bringen eigene Tabellen mit eigenen Alembic-Zweigen mit; sie sind dann nur über REST erreichbar und nicht synchronisiert.
- **Rechte**: Plugins definieren eigene Capabilities (`lemminge.turmberg.manage`). Diese werden wie die Standard-Capabilities pro Gruppe vergeben, und die Prüfung läuft über `ctx.authz`.
- **Isolation**: Plugins laufen im selben Prozess (vertrauenswürdig, vom Instanz-Admin installiert). Instanz-Admins installieren nur Plugins, deren Code sie kennen; es gibt **keinen** Plugin-Marktplatz mit automatischer Installation in v1.
- **Stabile API**: `clubforge.plugins` folgt Semver. Interne Module sind nicht Teil der API.

### 4.3 Server-beschriebene Oberfläche (Stufe 4)

- **Andockpunkte** (Slots):
  - `home.card`
  - `event.section` und `occurrence.section`
  - `group.tab`
  - `profile.tab`
  - `menu.item`
  - `chat.message_type` (Darstellung eines eigenen Nachrichtentyps)
  - `admin.page`
  - `screen` (eigener Bildschirm, per Menü bzw. Deep Link erreichbar)
- **Komponenten-Katalog** (versioniert, `ui-schema v1`):
  - Darstellung: `stack`, `card`, `list`, `list_item`, `table`, `stat`, `chart` (Balken/Linie), `text` (Markdown), `image`, `badge`, `avatar_row`, `empty_state`
  - Interaktion: `form` (Felder: Text, Zahl, Datum, Auswahl, Schalter, Mitglied, Datei), `button` (löst einen Plugin-Command aus oder navigiert), `link`
- **Datenbindung**: Ausdrücke greifen auf `extension_record`-Abfragen bzw. Kontext-Variablen zu (`occurrence.id`, `me.id`). Es gibt **keine** freien Skripte, nur eine begrenzte, sichere Ausdruckssprache (z. B. JSONata-Teilmenge oder eigene Mini-Syntax), die in Python und TypeScript gleich ausgewertet wird.
- **Theme und Sprache**: Komponenten erben das Instanz-Theme. Texte im Schema sind i18n-Schlüssel des Plugins (`plugin.lemminge.turmberg.title`) mit Übersetzungen für de und en.
- **Rückwärtskompatibel**: Unbekannte Komponenten oder Slots blendet die App aus (mit Hinweis im Admin-Modus). Das Manifest nennt `min_app_version`.
- **Beispiel**:

```json
{ "slot": "occurrence.section", "when": "occurrence.event.tags contains 'turmbergrennen'",
  "component": { "type": "card", "title": "plugin.lemminge.turmberg.helpers",
    "children": [
      { "type": "stat", "label": "plugin.lemminge.turmberg.slots_open",
        "value": "{{ records('helper_slot', scope=occurrence.id) | where(taken=false) | count }}" },
      { "type": "button", "label": "plugin.lemminge.turmberg.signup",
        "action": { "command": "turmberg.take_slot", "args": { "occurrence": "{{ occurrence.id }}" } } } ] } }
```

### 4.4 Web-Mini-Apps (Stufe 5)

- Ein Plugin liefert eine HTML-Seite unter `/ext/<plugin>/…` aus, mit derselben Herkunft wie die API und einer CSP.
- Die App öffnet sie in einer WebView (iOS/Android) bzw. einem `iframe` mit Sandbox (Web).
- **Brücke** über `postMessage`: `getContext()` (Mitglied, Sprache, Theme-Tokens), `getToken()` (kurzlebig, nur für Plugin-Endpunkte), `navigate(route)`, `close()`, `share()`.
- **Store-Auflagen** (Apple-Richtlinie 4.7): kein Nachladen nativer Funktionen, keine Zahlungen, Inhalte unter der Verantwortung der Instanz, und Melden muss möglich sein. Mini-Apps sind daher **abschaltbar**, für den Store-Review-Demo-Server aus, und werden nur für Sonderfälle empfohlen.

### 4.5 Was nicht geht

- Eigener nativer Code oder eigene native Bibliotheken pro Verein in der gemeinsamen App.
- Eigenes App-Icon oder eigener App-Name pro Verein in der gemeinsamen App: Die App heißt „clubforge“. Im Inneren erscheint der Verein mit Namen, Logo und Farben.
- **Ausweg**: **White-Label-Build** (Stufe 6). Das Repo enthält eine `app.config.ts`, die per Umgebungsvariablen Name, Bundle-ID, Icon, Splash und eine **feste** Instanz setzt. Der Verein braucht dafür eigene Store-Konten und, für Push, entweder ein eigenes Gateway oder einen Gateway-Eintrag mit eigenen APNs- und FCM-Schlüsseln (§ 7).

---

## 5. Gemeinsame App: Verein wählen

### 5.1 Instanz-Manifest

Jede Instanz veröffentlicht `https://<host>/.well-known/clubforge.json`:

```json
{
  "schema": 1,
  "server_version": "1.4.2",
  "min_app_version": "1.3.0",
  "club": { "name": "Karlsruher Lemminge e.V.", "app_name": "Lemmingbau", "locale_default": "de",
            "locales": ["de", "en"], "timezone": "Europe/Berlin",
            "logo": "https://…/logo.png", "wordmark": { "light": "…", "dark": "…" } },
  "theme": { "light": { "primary": "#095291", "…": "…" }, "dark": { "…": "…" },
             "fonts": { "heading": "Fjalla One", "body": "Lato" } },
  "terms": { "de": { "group.one": "Rudel", "group.other": "Rudel" }, "en": { "group.one": "Pack" } },
  "auth": { "issuer": "https://login.karlsruher-lemminge.de", "client_id_native": "…", "client_id_web": "…" },
  "endpoints": { "api": "https://app.karlsruher-lemminge.de/api/v1",
                 "sync": "https://sync.karlsruher-lemminge.de",
                 "push_gateway": "https://push.clubforge.org" },
  "modules": ["rides", "polls", "news"],
  "attachments": true,
  "maps": { "pmtiles": "https://app.karlsruher-lemminge.de/maps/basemap.pmtiles",
            "glyphs": "https://app.karlsruher-lemminge.de/maps/fonts/{fontstack}/{range}.pbf",
            "sprite": "https://app.karlsruher-lemminge.de/maps/sprites/v4",
            "attribution": "© OpenStreetMap-Mitwirkende",
            "attribution_url": "https://www.openstreetmap.org/copyright", "build": "20261013" },
  "extensions": [{ "id": "lemminge.turmberg", "ui_schema": 1, "min_app_version": "1.3.0" }],
  "legal": { "privacy": { "de": "…", "en": "…" }, "imprint": "…", "account_deletion": "…" }
}
```

`attachments` sagt, ob die Instanz Object Storage für Anhänge eingerichtet hat (SPEC.md § 8.7); ohne blendet die App Anhänge, Strecken-Upload und Profilbild aus. `maps` beschreibt die Kartenkacheln der Instanz (SPEC.md § 8.8): PMTiles-Datei, Glyphen-Vorlage, Sprite-Basis (die App hängt `/light` bzw. `/dark` an), Namensnennung und Stand; `false`, wenn keine Region geladen ist, dann zeigt die App Strecken ohne Hintergrundkarte. Ein unvollständiges `maps` behandelt die App wie `false`. Das Manifest ist öffentlich und enthält keine Mitgliederdaten. Es wird nur über HTTPS geladen und gecacht (ETag). Der Instanz-Host ist der Vertrauensanker.

### 5.2 Ablauf beim ersten Start

1. **„Verein verbinden“**, auf einem von drei Wegen:
   - **Einladungslink bzw. QR-Code** (Standard): `https://join.clubforge.org/<host>[/<code>]`.
   - **Adresse eingeben**: `app.karlsruher-lemminge.de` (Autovervollständigung: `https://` und `/.well-known/…` werden ergänzt).
   - **Verzeichnis durchsuchen**: optional, nur für Instanzen, die sich freiwillig eintragen (Name, Ort, Logo, Host).
2. **Manifest laden und prüfen**: Prüfung von Schema und `min_app_version`; ist die App zu alt, erscheint „Bitte App aktualisieren“.
3. **Vorschau**: Logo, Name, Farben und „Verbinden“.
4. **Anmeldung** beim OIDC-Dienst des Vereins (PKCE, System-Browser). Die Rückleitung erfolgt auf `org.clubforge.app:/oauth/<host>`.
5. **Erst-Sync**, dann das Onboarding nach SPEC.md F-AUTH-04, im Vereins-Look.

### 5.3 Mehrere Vereine

- Personen können **mehrere Vereine** verbinden (z. B. Lauf- und Skiverein). Gewechselt wird oben auf der Startseite bzw. per langem Druck auf das Vereinslogo.
- **Pro Verein** gibt es eine eigene lokale Datenbank, eigene Tokens und eigene Push-Registrierung. Die Daten mischen sich nicht.
- Push-Nachrichten tragen den Vereinsnamen als Präfix und öffnen beim Tippen den richtigen Verein.
- Optional (später): eine Ansicht „Alle Termine“ über alle Vereine hinweg, rein lokal zusammengeführt.

### 5.4 Versionen

- **App**: Store-Releases plus OTA-Updates für JavaScript-Änderungen (`expo-updates`, Kanal pro Hauptversion).
- **Kompatibilität**: Die App unterstützt die aktuelle und die vorherige Server-Hauptversion. Server-Upgrades halten Sync-Schema und Commands rückwärtskompatibel (Expand-Contract-Muster).
- **Fähigkeiten statt Versionen**: Die App liest Module und Erweiterungen aus dem Manifest und zeigt nur, was beide Seiten können.

### 5.5 Deep Links ohne Vereinsdomain in der App

Universal Links (iOS) bzw. App Links (Android) funktionieren nur für Domains, die **in der App hinterlegt** sind. Deshalb laufen alle Links über `join.clubforge.org` bzw. `open.clubforge.org/<host>/<pfad>`:
- Ist die App installiert, öffnet sie den richtigen Verein an der richtigen Stelle.
- Sonst leitet die Seite auf die Web-Version der Instanz weiter (`https://<host>/<pfad>`) bzw. zeigt die Store-Links.

Mails und Push der Instanzen verwenden diese Links.

---

## 6. Adapter

| Art | Adapter v1 | später |
|---|---|---|
| Mitgliederquelle | **easyVerein**, **CSV-Import** (mit Abgleich), **manuelle Einladungen** (Admin lädt per Mail ein) | SCIM 2.0, weitere Vereinsverwaltungen (z. B. Campai, ClubDesk, Netxp-Verein, SEWOBE) nach Bedarf |
| Login | **Zitadel** (mitgeliefert, mit Provisionierung), **beliebiger OIDC-Anbieter** (Keycloak, Authentik, Google Workspace …, ohne Provisionierung; Zugangsprüfung nach dem Login) | – |
| Mail | SMTP (beliebig) | – |
| Kalender | iCal-Abo (immer), Google-Kalender | CalDAV, Microsoft 365 |
| Speicher | S3-kompatibel | – |

- Adapter sind Server-Plugins (§ 4.2) mit festen Schnittstellen: `MemberSource.fetch() → [MemberRecord]` bzw. `IdentityProvisioner.upsert/deactivate`.
- easyVerein wird damit vom festen Bestandteil (SPEC.md § 8.2) zum ersten Adapter. Die Regeln dort, etwa zur E-Mail-Zuordnung, zu Konflikten und zum Löschschutz, gelten für **alle** Mitgliederquellen.

---

## 7. Zentrale Dienste

Weil es **eine** App gibt, braucht das Projekt wenige zentrale Dienste. Betreiber ist zunächst der **Karlsruher Lemminge e.V.**

| Dienst | Zweck | Pflicht? |
|---|---|---|
| **Push-Gateway** `push.clubforge.org` | Leitet Push-Nachrichten der Instanzen an Apple (APNs) und Google (FCM) weiter | **ja**, für Push in der Store-App |
| **Link-Weiterleitung** `join.`/`open.clubforge.org` | Einladungen und Deep Links (§ 5.5), `apple-app-site-association` und `assetlinks.json` | ja |
| **Instanz-Verzeichnis** | Freiwilliges Verzeichnis zum Finden des Vereins in der App | nein |
| **Demo-Instanz** `demo.clubforge.org` | Für die Store-Prüfung (Apple und Google verlangen Testzugänge) und für Interessierte; fiktive Daten, nächtlich zurückgesetzt | ja, für die Store-Prüfung |
| **Projekt-Website und Doku** | Installation, Konfiguration, Plugin-Entwicklung | empfohlen (statisch, z. B. GitHub Pages) |

### 7.1 Push-Gateway

**Warum es nötig ist**: Push-Nachrichten an eine iOS- bzw. Android-App kann nur senden, wer die Schlüssel des **Herausgebers der App** besitzt (APNs-Schlüssel des Apple-Entwicklerkontos, Firebase-Dienstkonto). Die Schlüssel an jede Vereinsinstanz zu verteilen, wäre ein Sicherheitsrisiko. Deshalb senden die Instanzen an das Gateway, und nur das Gateway hält die Schlüssel. Mastodon, Matrix und Nextcloud machen es genauso.

**Funktionsweise (Web-Push-kompatibel)**:
1. Die App registriert sich beim Gateway mit ihrem APNs- bzw. FCM-Gerätetoken und bekommt eine **Endpunkt-URL** (`https://push.clubforge.org/v1/push/<opaque-id>`).
2. Die App erzeugt pro Verein ein Schlüsselpaar (Web-Push-Verschlüsselung nach RFC 8291) und meldet **Endpunkt und öffentlichen Schlüssel** bei ihrer Instanz an. Das ist dasselbe Format wie Web Push im Browser.
3. Die Instanz sendet einen **Standard-Web-Push** (RFC 8030 mit VAPID, Inhalt Ende-zu-Ende-verschlüsselt) an diesen Endpunkt. Es ist **derselbe Code** wie für Browser-Push.
4. Das Gateway wandelt die Nachricht in einen APNs- bzw. FCM-Aufruf um und reicht den **verschlüsselten Inhalt** unverändert weiter.
5. Auf dem Gerät entschlüsselt die App den Inhalt und zeigt die Nachricht. Unter iOS passiert das über eine Notification Service Extension, unter Android in der App.

**Was das Gateway sieht**: Gerätetoken, Endpunkt-ID, VAPID-Schlüssel der sendenden Instanz, Zeitpunkt und Größe. **Keine Inhalte, keine Namen.**

**Missbrauchsschutz**:
- Ein Endpunkt ist an die **VAPID-Schlüssel der Instanz** gebunden, bei der sich die App registriert hat. Andere Instanzen können ihn nicht nutzen.
- Rate-Limits pro Instanz und Endpunkt.
- Gesperrte Instanzen lassen sich auf eine Sperrliste setzen.
- Abgelaufene Gerätetoken werden gelöscht, und die Instanz erhält `410 Gone`.

**Umsetzung**:
- Ein kleiner Dienst im Projekt-Repo (`services/push-gateway`): Python/FastAPI oder Rust, wenige hundert Zeilen.
- APNs über HTTP/2 mit Token-Authentifizierung (`.p8`-Schlüssel), FCM über die HTTP-v1-API mit Dienstkonto.
- Speicher: SQLite oder Postgres (nur Endpunkt-ID → Gerätetoken, Plattform, Instanz-Schlüssel).

**Betrieb und Kosten**:

| Posten | Kosten |
|---|---|
| APNs (Apple Push) | **kostenlos**; braucht nur einen Schlüssel aus dem Apple-Entwicklerkonto, das für den App Store ohnehin nötig ist |
| FCM (Firebase Cloud Messaging) | **kostenlos** (Firebase-Projekt im Spark-Tarif) |
| Server | ein Container mit unter 100 MB RAM; **kann zunächst auf dem Lemmingbau-Server mitlaufen** (0 € extra), später ggf. eigener Klein-Server ca. 4–5 €/Monat |
| Domain `clubforge.org` | ca. 10–15 €/Jahr (auch für Link-Weiterleitung und Demo) |

**Alternative ohne eigenes Gateway**: Expos kostenloser Push-Dienst nimmt dieselbe Rolle ein (dann mit Ende-zu-Ende-verschlüsseltem Inhalt). Der Nachteil ist ein zusätzlicher US-Dienstleister in der Kette und die Abhängigkeit von Expo. Wegen Datenschutz und Unabhängigkeit ist das eigene Gateway empfohlen.

### 7.2 Kosten und Pflichten für den Verein als Herausgeber

| Posten | Kosten | Hinweis |
|---|---|---|
| Apple Developer Program (Organisation) | 99 $/Jahr (≈ 95 €) | braucht eine **D-U-N-S-Nummer** (kostenlos) und den Verein als Rechtsträger; Apple bietet für gemeinnützige Organisationen eine **Gebührenbefreiung** an, prüfen und ggf. beantragen |
| Google Play Console | 25 $ einmalig | Organisationskonto, Identitätsprüfung |
| Firebase/FCM, APNs | 0 € | |
| Domain `clubforge.org` | ca. 10–15 €/Jahr | |
| Demo-Instanz | ca. 0–10 €/Monat | anfangs als zweite Instanz auf dem Lemmingbau-Server (eigene DB) bzw. auf kleinem Extra-Server |
| Push-Gateway und Link-Weiterleitung | ca. 0–5 €/Monat | anfangs auf dem Lemmingbau-Server |
| **Summe der Projekt-Posten** | **ca. 110–300 €/Jahr** | davon ca. 95 € Apple-Konto, das bei Variante B ohnehin nötig ist; echte Mehrkosten durch Open Source also ca. **15–200 €/Jahr**; mit Apple-Gebührenbefreiung entsprechend weniger |

**Pflichten (ohne Geld)**:
- **Store-Präsenz**: App-Beschreibung, Datenschutz-Angaben (App Privacy bzw. Data Safety), Support-Kontakt, Reaktion auf Store-Prüfungen, Exportkontroll-Erklärung (Standardverschlüsselung, befreit).
- **Verantwortung für die App-Hülle**: Die Inhalte verantworten die jeweiligen Instanzen. Die Nutzungsbedingungen der App stellen klar, dass jeder Verein für seine Instanz verantwortlich ist.
- **Datenschutz**:
  - Das Push-Gateway verarbeitet Gerätetoken auch von Mitgliedern **anderer** Vereine. Sobald andere Vereine die App nutzen, braucht es eine kurze **Datenschutzerklärung des Gateways** und ggf. eine Vereinbarung mit den Instanzen (Auftragsverarbeitung bzw. gemeinsame Verantwortung prüfen).
  - Solange nur Lemmingbau existiert, ist das Teil der Lemminge-eigenen Verarbeitung.
- **Verfügbarkeit**: Fällt das Gateway aus, kommen bei **allen** Vereinen keine Push-Nachrichten mehr an; Mail und Glocke funktionieren weiter. Es braucht Überwachung und eine zweite Person mit Zugang.
- **Übergabe**: Wächst das Projekt, können Store-Konten und Dienste an einen eigenen Trägerverein übertragen werden. Bei Apple ist eine App-Übertragung zwischen Konten möglich.

---

## 8. Repos und Projektorganisation

```
github.com/<org>/clubforge          # Produkt (AGPL-3.0)
├─ apps/mobile/                     # Expo-App (iOS, Android, Web)
├─ packages/core/                   # Sync-Schema, i18n (de/en), ui-schema-Renderer, API-Client
├─ packages/ui-schema/              # JSON-Schema des Komponenten-Katalogs + Referenz-Auswertung
├─ server/                          # FastAPI, Worker, Module, Plugin-API (clubforge.plugins)
├─ adapters/                        # easyverein/, csv/, zitadel/ …
├─ services/push-gateway/           # zentrales Gateway
├─ services/links/                  # join./open.-Weiterleitung, Verzeichnis
├─ deploy/                          # Compose-Referenz, Caddy, PowerSync-Regeln, Zitadel-Init
├─ examples/plugin-hello/           # Beispiel-Plugin (Stufen 3 + 4)
└─ docs/                            # Installations-, Admin- und Plugin-Handbuch (de/en)

github.com/cygnusb/lemmingbau       # Instanz der Lemminge (privat oder öffentlich ohne Secrets)
├─ instance.yaml, assets/, plugins/, deploy/
└─ docs/                            # SPEC*, Mockup (bisheriger Inhalt)
```

- **GitHub-Organisation** für das Produkt, z. B. `clubforge`, sofern der Name verfügbar ist; sonst `clubforge-app`. Sie wird vom Verein verwaltet, mit zwei Owner:innen.
- **Beiträge** laufen über das Developer Certificate of Origin (DCO, Sign-off) statt über eine Contributor License Agreement (CLA). Dazu kommen ein Verhaltenskodex und `SECURITY.md` mit Meldeweg.
- **Releases**: Semver. Server-Images und App-Releases sind versioniert, ein Changelog ist Pflicht. LTS-Linien gibt es erst bei Bedarf.
- **Telemetrie**: keine Nutzungsstatistik an das Projekt. Optional meldet eine Instanz nur ihre Version, damit Sicherheitswarnungen ankommen.

---

## 9. Auswirkungen auf die bestehenden Specs

| Stelle | Änderung |
|---|---|
| SPEC.md § 1–3 | „Rudel“ ist der **Lemmingbau-Begriff** für die generische „Gruppe“; Vereinsfarben, Abteilungen und Orte sind Instanz-Konfiguration |
| SPEC.md NF-I18N-01 | **de und en** von Anfang an (statt nur de, aber i18n-fähig) |
| SPEC.md § 8.2 | easyVerein wird **Adapter** (§ 6); seine Regeln gelten für alle Mitgliederquellen |
| SPEC.md § 8.4 / SPEC-v2 § 3.3 | Native Push läuft über das **Push-Gateway** (§ 7.1); Instanzen senden einheitlich Web Push |
| SPEC.md § 12.3 / SPEC-v2 § 10 | Repo-Aufteilung Produkt/Instanz (§ 8) |
| SPEC-v2 § 3.4 | Store-Konten auf den **Verein**; App-Name „clubforge“; Demo-Instanz für die Prüfung |
| SPEC-v2 § 11 | Phase 0b prüft zusätzlich: Vereinswahl mit Manifest, dynamisches Theme, ein Stufe-4-Beispiel, Push über das Gateway |

### 9.1 Mehraufwand

Gegenüber einer reinen Lemminge-App geschätzt **+15–25 % bis zum Pilot**. Der Aufwand verteilt sich auf:
- Theme- und Begriffs-Schicht
- zweite Sprache
- Instanz-Manifest und Vereinswahl
- Plugin-API (Stufe 3)
- Push-Gateway und Link-Weiterleitung

Stufe 4 (server-beschriebene Oberfläche) und Stufe 5 (Mini-Apps) können **nach** dem Pilot kommen. Die Andockpunkte werden aber von Anfang an vorgesehen.

---

## 10. Offene Punkte

| # | Punkt | Vorschlag |
|---|---|---|
| P1 | Endgültiger Projektname | „clubforge“ als Arbeitstitel; vor Store-Veröffentlichung Markenrecherche (DPMA/EUIPO) |
| P2 | Domain | `clubforge.org` registrieren (frei am 2026-10-10) |
| P3 | GitHub-Organisation | `clubforge` (prüfen), Verwaltung durch den Verein |
| P4 | Apple-Gebührenbefreiung für Gemeinnützige | prüfen und ggf. beantragen; D-U-N-S-Nummer für den Verein beantragen |
| P5 | Ausdruckssprache für ui-schema | JSONata-Teilmenge oder eigene Mini-Syntax; Entscheidung im Spike |
| P6 | Lemmingbau-Repo öffentlich? | Konfiguration und Plugins können öffentlich sein, Secrets nie; Vorstands-Unterlagen ggf. in ein privates Repo auslagern |

### 10.1 Namensvorschläge (alle englisch)

Domain-Prüfung vom 2026-10-10 über RDAP bzw. DNS. „frei“ heißt, dass die Domain nicht registriert war. **Markenrecht ist nicht geprüft** (vor der Store-Veröffentlichung DPMA/EUIPO/USPTO recherchieren). `.app`-Abfragen waren teils unzuverlässig (Rate-Limit) und sind nur genannt, wo eindeutig frei.

| Name | Idee | .org | .dev | weitere | Anmerkung |
|---|---|---|---|---|---|
| **clubforge** (Arbeitstitel) | Werkstatt, in der Vereine ihre App „schmieden“; passt zu Open Source | frei | frei | .com/.app/.de/.io/.eu vergeben | ein ungarisches Gaming-Projekt nutzt „clubforge“ (.eu); drei kleine GitHub-Repos gleichen Namens |
| **Clubhearth** | Feuerstelle bzw. Herd: der Ort, an dem sich der Verein versammelt | frei | frei | .app frei, .com vermutlich frei | keine GitHub-Treffer; beste Verfügbarkeit |
| **Clubcommons** | Allmende: gehört allen Vereinen, Open-Source-Gedanke | frei | frei | .app frei | eher lang |
| **Clubharbor** | Hafen bzw. Heimathafen des Vereins | frei | frei | .app frei | |
| **Clubhaven** | sicherer Ort für die Vereinsgemeinschaft | frei | frei | .app frei | |
| **Clubbeacon** | Leuchtfeuer: Termine und Neuigkeiten, die alle sehen | frei | frei | .app frei | |
| **Clubhive** | Bienenstock: viele Gruppen, ein Verein | frei | frei | | mehrere kleine GitHub-Projekte gleichen Namens |
| **Clubnest** | Nest bzw. Bau: Anspielung auf den Lemming-Bau | frei | frei | | mehrere kleine GitHub-Projekte gleichen Namens |
| **Clubtrail** | Pfad: Sport und Outdoor | frei | frei | | |
| **Clubyard** | Vereinshof | frei | frei | | |
| **Teamstead** | Heimstatt für Teams | frei | frei | | weniger „Verein“ |

Bewusst **nicht** vorgeschlagen:
- „Clubhouse“: bekannte App
- „Huddle“, „Rallypoint“, „Fieldhouse“: belegt bzw. vergeben

**Empfehlung**:
- **Clubhearth** wegen Verfügbarkeit, Eigenständigkeit und Bedeutung;
- **Clubcommons**, wenn der Open-Source-Gedanke im Vordergrund stehen soll;
- **clubforge** bleibt bis zur Entscheidung Arbeitstitel.

---

## 11. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.4 | 2026-10-15 | § 5.1 Manifest-Feld `maps` (Kartenkacheln vom eigenen Server) |
| 0.3 | 2026-10-15 | § 5.1 Manifest-Feld `attachments` (Object Storage eingerichtet) |
| 0.2 | 2026-10-10 | § 10.1 Namensvorschläge mit Domain-Prüfung |
| 0.1 | 2026-10-10 | Erster Entwurf: Produkt/Instanz, Konfiguration, de/en, Erweiterungsstufen, Vereinswahl in der App, Adapter, Push-Gateway und zentrale Dienste, Kosten für den Verein |
