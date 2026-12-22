# Plugin-System – Entwurf

Stand 2026-12-22, Basis `main` 854e313 (0.7.0). Status: **freigegeben am 2026-12-22**, danach ergänzt (§ 14).
Schwesterdokument: [Push, Diagnose und Store](2026-12-22-push-diagnose-store-design.md).

Kennzeichnung: **[N]** = vom Auftraggeber entschieden, **[E]** = Festlegung dieses Entwurfs, änderbar bei der Freigabe.

## 1. Ziel und Grund

Ein Verein soll clubforge anpassen und erweitern, indem er nur noch Plugins schreibt. **[N]** Dazu gehören externe Software
und Bots, eigene Apps in der Web-UI und angepasste Ansichten. Die Basissoftware bleibt für alle Vereine gleich und
aktualisierbar.

**Maßstab:** Drei Referenz-Plugins laufen, ohne dass dafür eine Zeile im Kern steht, die nur sie brauchen:

1. **Auslagen**: Mitglieder reichen Belege ein, zwei Rollen prüfen, die Einreichenden bekommen Bescheid.
2. **Wettkampfkalender**: findet Wettkämpfe in einer Quelle und legt dafür Termine an, ohne Dubletten.
3. **Trainingsstatistik** für den Vorstand **[N]**: Beteiligung, Auslastung, Reichweite, Zeitpunkt der Absagen und Ausfälle, dazu ein PDF. Nur Manifest
   und Web-Paket, ohne eigenen Dienst.

### Nicht-Ziele

- Fremder Code in API, Worker, Postgres oder im App-Bundle.
- Eigene Tabellen, RLS-Regeln oder Sync-Streams eines Plugins.
- Plugin-Oberflächen innerhalb der iOS- und Android-App; dort öffnet der Browser. **[N]**
- Marktplatz, Bezahl-Plugins, Datenaustausch zwischen Plugins.
- „Anmelden mit clubforge“ (OIDC-Anbieter) für eigenständige Anwendungen.

### Was das Ergebnis scheitern ließe

- Ein Plugin kommt an Sitzung, lokale Datenbank oder Daten, die ihm niemand freigegeben hat.
- Ein Update von clubforge macht Plugins still kaputt.
- Ein Verein braucht für ein einfaches Plugin einen eigenen Server oder DNS-Einträge.

### Bekannte Grenze

Plugins füllen vorgesehene Stellen. Eine ganz neue Stelle in der Oberfläche oder ein ganz neuer Command bleibt eine
Kernänderung, dann aber als allgemeiner Erweiterungspunkt.

## 2. Ansätze

| Ansatz | Vorteil | Nachteil |
|---|---|---|
| A. Nur beschreibende Plugins (JSON) | sicher, offline, alle Geräte | keine freie Oberfläche, Auslagen nicht machbar |
| **B. A plus abgeschottete Web-Apps, Serverlogik im eigenen Container** | erfüllt alle Ziele, Kern bleibt sauber | Web-Apps nur online, Brücke muss dauerhaft gepflegt werden |
| C. Plugin-Code im Server | größte Freiheit | hebelt Rechteprüfung und Updates aus |

**Gewählt: B. [N]** SPEC-plattform § 4.1, 4.4 und 4.5 schließt das heute aus. Der erste Arbeitsschritt ist deshalb ADR 0004
samt Neufassung von § 4. Bestehen bleibt dort: keine Plugins im Prozess, keine eigenen Sync-Regeln, keine Ausdruckssprache.

## 3. Was ein Plugin ist

Ein Plugin ist ein **Manifest** plus wahlweise ein **Web-Paket** (statische Dateien) und ein **Dienst** (eigener Container
oder externer Server).

| Bauart | Beispiel | Braucht |
|---|---|---|
| Nur Manifest | Formular „Trikotgröße“, Zusatzfeld am Termin | nichts |
| Manifest und Web-Paket | Trainingsrechner, Auswertung | nichts, das Paket liegt in clubforge |
| Manifest und Dienst | Wettkampfkalender, Bot | Container oder externer Server |
| Alles | Auslagen | Container |

### 3.1 Manifest

Datei `clubforge-plugin.json`, geprüft gegen ein JSON-Schema. Das Pydantic-Modell in `server/clubforge/plugins/manifest.py`
ist die einzige Quelle; Schema und Referenz werden daraus erzeugt.

```json
{
  "manifest": 1,
  "id": "auslagen",
  "version": "1.0.0",
  "min_clubforge": "0.9.0",
  "name": {"de": "Auslagen", "en": "Expenses"},
  "description": {"de": "Belege einreichen und freigeben", "en": "Submit and approve receipts"},
  "publisher": {"name": "Beispielverein", "url": "https://example.org"},
  "scopes": ["identity:roles", "notify:member", "events:read"],
  "optional_scopes": ["members:external_id"],
  "settings": [{"key": "limit", "type": "number", "label": {"de": "Höchstbetrag", "en": "Limit"}}],
  "roles": [{"id": "kasse", "label": {"de": "Kasse", "en": "Treasurer"}}],
  "identity": "required",
  "collections": {},
  "pages": [
    {"id": "start", "title": {"de": "Auslagen", "en": "Expenses"}, "kind": "app", "path": "index.html"}
  ],
  "slots": [
    {"slot": "nav.more", "page": "start", "icon": "receipt"},
    {"slot": "admin.page", "page": "start", "visible_to": ["club_admin"]}
  ],
  "service": {"mode": "proxied"},
  "webhooks": ["MemberAnonymized"]
}
```

- `id`: `^[a-z][a-z0-9-]{1,39}$`, zugleich der Namespace.
- Texte immer als `{de, en}`, `de` ist Pflicht.
- Unbekannte Felder und Rechte lehnt der Server ab.
- **Rollen:** Vereinsrollen haben je Verein andere Namen. Ein Plugin nennt deshalb eigene Rollen, der Admin ordnet ihnen bei der Installation
  Vereinsrollen oder einzelne Personen zu. Fest vorgegeben ist nur `club_admin`. Überall, wo dieses Dokument `role:` schreibt, ist eine
  Plugin-Rolle gemeint.
- Geheimnisse stehen nie im Manifest. Einstellungen vom Typ `secret` speichert der Server mit Fernet verschlüsselt und gibt
  sie nur an den Dienst.

### 3.2 Installation und Lebenszyklus

1. Der Vereins-Admin lädt unter **Verwaltung › Plugins** eine Datei hoch: das Manifest oder ein ZIP mit Manifest und Web-Paket. **[E]**
2. Die App zeigt Herausgeber, verlangte Rechte in Klartext, Seiten und Webhook-Ziele. Der Admin erteilt die Rechte und ordnet die Rollen zu.
3. Der Server legt Plugin und Dienstkonto an. Hat das Plugin einen Dienst, zeigt er Token und Webhook-Geheimnis einmal an.
4. **Update:** neues Paket hochladen. Weitet es irgendetwas aus (§ 14), bleibt die alte Fassung aktiv, bis der Admin zustimmt.
5. **Abschalten** wirkt sofort: keine neuen Tokens, API und Webhooks gesperrt, Stellen und Seiten verschwinden. Daten bleiben.
   Einzige Ausnahme: `MemberDeactivated`, `MemberAnonymized` und `ConsentRevoked` (§ 14) gehen weiter an den Dienst, damit er Personendaten löschen kann.
6. **Entfernen** löscht nach Bestätigung auch Datensätze, Zustimmungen und Paket. Termine und Neuigkeiten des Plugins bleiben
   und lassen sich dann normal bearbeiten. Der Dienst bekommt zuletzt `PluginUninstalled` mit der Aufforderung, alle Personendaten zu löschen; die
   App weist den Admin darauf hin, dass clubforge das nicht prüfen kann.

Jeder Schritt steht im Audit-Log. Das Modul `integrations` bleibt der Hauptschalter und standardmäßig aus.

Das Web-Paket liegt in Postgres (`plugin_file`, höchstens 10 MB je Fassung, 500 Dateien). **[E]** So funktioniert es ohne S3,
ohne DNS und ist in der Sicherung enthalten. Es gibt die aktive und die vorherige Fassung, ein Zurück ist möglich.

### 3.3 Bestehende Dienstkonten

Die Integrations-API bleibt und wird erweitert, es entsteht keine zweite. Ein Dienstkonto ohne Manifest funktioniert weiter.
**Behoben wird zuerst**, dass zwei Konten im selben Namespace sich überschreiben (`integrations.py:424-428`): Eine neue Tabelle
bindet jeden Namespace an genau ein Konto. Bei bestehenden Doppelungen gewinnt das zuletzt schreibende Konto, die Migration
schreibt einen Eintrag ins Audit-Log.

## 4. Ansichten anpassen

### 4.1 Layout als Konfiguration

Neuer Schlüssel `layout` in `club_config.CATALOG`, Spiegel in core. Je Ansicht (Startseite, Termin, Gruppe, Profil, Navigation)
eine Liste von Blöcken mit stabiler ID, Reihenfolge und „ausgeblendet“.

- Ein Register in core nennt alle Kern-Blöcke. Ohne Konfiguration entsteht genau das heutige Bild.
- Unverzichtbares ist als `required` markiert und nicht ausblendbar: Absage-Hinweis, Zusage, Melden, Einstellungen, Kontolöschung.
- Unbekannte IDs werden übergangen, neue Kern-Blöcke erscheinen an ihrer Standardstelle.
- Handy-Navigation: fünf Reiter. Wo Plugin-Seiten stehen, legt der Entwurf zur neuen Navigation fest; Welle 1 „Layout und Stellen“ wartet darauf.
- Bearbeitet wird unter **Verwaltung › Ansichten** mit Vorschau und „Zurück auf Standard“.

### 4.2 Stellen für Plugins

| Stelle | Ort | Nimmt auf |
|---|---|---|
| `home.card` | Startseite | Blöcke |
| `event.section`, `event.aside` | Termin | Blöcke |
| `event.form` | Terminformular | Zusatzfelder |
| `group.section` | Gruppenseite | Blöcke |
| `profile.section` | eigenes Profil | Blöcke |
| `nav.sidebar`, `nav.more` | Navigation | Seite oder Link |
| `admin.page` | Verwaltung | Seite, Einstellungen |

`visible_to` (Plugin-Rollen, Gruppen) blendet in der App aus. Das ist nur Anzeige; durchgesetzt wird auf dem Server bei
Token und Datenzugriff.

### 4.3 Blöcke

Bestehend: `ui.card`, `ui.section`, `ui.menu`. Neu: `ui.form`, `ui.table`, `ui.page` (eine Seite aus Blöcken). Schema fest,
Texte wahlweise `{de, en}`, kein HTML, keine Ausdrücke. Beschreibende Seiten laufen **auf allen Geräten in der App**, auch offline.

`ui.form` kennt Text, mehrzeilig, Zahl, Datum, Auswahl, Ja/Nein und Mitglied. Der Server prüft gegen das Schema der Sammlung und meldet dem Dienst
`ExtensionSubmitted`.

- Sammlung mit `sync: true`: neuer Command `ext.submit`, auch offline. Mitglieder dürfen `extension_record` heute nicht schreiben; der Command
  bekommt dafür eine eigene DEFINER-Funktion, die Policies bleiben.
- Sammlung mit `sync: false`: nur online über REST. Vertrauliche Eingaben warten nie auf dem Gerät und stehen nie in `command_log`.

## 5. Daten eines Plugins

Das Manifest beschreibt **Sammlungen**:

```json
"collections": {
  "groesse": {
    "schema": {"type": "object", "properties": {"size": {"enum": ["S", "M", "L"]}}, "required": ["size"]},
    "owner": "member", "read": ["author", "role:club_admin"], "write": ["author"], "sync": false
  }
}
```

- `owner` nennt, woran der Datensatz hängt: `club`, `rudel`, `event`, `occurrence` oder `member`. Zusätzlich speichert jeder Datensatz, wer ihn
  angelegt hat (`author`); `extension_record` bekommt dafür eine Spalte.
- `read`/`write` kennen: `author`, `viewers` (wer das Objekt sieht, an dem er hängt), `editors` (wer dieses Objekt bearbeiten darf, etwa
  Verantwortliche am Termin), `role:<Plugin-Rolle>` und `plugin`. Zusatzfelder am Termin sind also `read: viewers`, `write: editors`.
- `sync: true`: Zeile in `extension_record`, offline verfügbar. Nur erlaubt mit `read: ["viewers"]`, denn genau das leisten die vorhandenen Streams.
  **`extension_record` bleibt die einzige synchronisierte Plugin-Tabelle.**
- `sync: false`: neue Tabelle `plugin_record`, nur online über REST, mit RLS auf Basis der Sammlungsrechte. Hier liegt alles, was
  nicht jeder sehen darf.
- JSON-Schema als Teilmenge ohne `$ref` auf Fremdes und ohne reguläre Ausdrücke. **[E]**
- Grenzen je Plugin: 64 KB je Datensatz, 50.000 Datensätze, 100 MB. Für `extension_record` bleiben die heutigen.
- Dateien speichert in Version 1 nur ein Dienst. Eine Dateiablage für Plugins ohne Dienst folgt bei Bedarf.

## 6. Identität und Rechte

Ein Plugin handelt auf zwei Arten, **beide sind möglich [N]**. Private Gruppen und private Termine bleiben in beiden Fällen
unsichtbar und nicht beschreibbar. **[E]**

### 6.1 Als es selbst (Bot)

Das Plugin tritt mit eigenem Namen und Symbol auf, gekennzeichnet als „Plugin“.

- `event`, `news_post` und `message` bekommen `source_plugin_id`; die Verfasser-Spalte darf leer sein, wenn sie gesetzt ist.
  Ein Bot ist **keine** Zeile in `member`: Der Mitgliederabgleich würde ihn deaktivieren.
- **Termine und Neuigkeiten** (zeitgesteuertes Veröffentlichen prüft bei Bots Status, Recht und Gruppenfreigabe des Plugins statt der Person): anlegen, ändern, absagen, veröffentlichen, nur eigene und nur für Gruppen, die der Admin freigab.
  `external_key` je Plugin ist eindeutig: Zweimal anlegen ergibt einen Termin.
- **Änderungen von Hand gewinnen.** Felder, die ein Mensch geändert hat, überschreibt das Plugin nicht; die Antwort nennt sie in
  `skipped_fields`.
- **Verantwortliche** eigener Termine darf das Plugin setzen, sofern die Personen `listed` und in der Gruppe sind.
- **Chat:** schreiben nur in Gruppenkanäle, die der Admin freigab. Lesen nur Nachrichten, die den Bot mit `@name` ansprechen oder
  auf ihn antworten (Webhook `BotMentioned`). Nie Direktnachrichten. Melden und Entfernen funktionieren wie bei Personen.
- **Benachrichtigen:** neu auch einzelne Personen (`notify:member`) und Plugin-Rollen (`notify:roles`, § 14), eigenes Kontingent, je Plugin abschaltbar.

### 6.2 Im Namen einer Person

Der Server führt den vorhandenen Command mit der Person als Handelnder aus. Es gilt die **Schnittmenge** aus Recht des Plugins,
Zustimmung der Person und Recht der Person; RLS, Schreibsperre und Verhaltensregeln greifen unverändert.

- **Positivliste:** `commitment.set`, `event.create`, `event.update`, `occurrence.update`, `occurrence.cancel`,
  `occurrence.set_responsibles`, `news.create`, `news.publish`. Je Command ein Recht `act:<command>`.
- **Vorprüfung je Command:** private Gruppen und Termine werden als Ziel abgelehnt, auch wenn die Person sie sieht. `commitment.set` gilt nur für die
  Person selbst, nie für andere.
- **Nie:** Konfiguration, Rollen, App-Sperre, Moderation, Bestätigen von Regeln, Direktnachrichten.
- **Zustimmung** beim ersten Mal, in einem Dialog der App mit Klartext. Zwei Stufen: „nur während ich das Plugin nutze“ und
  „auch im Hintergrund“ (höchstens 365 Tage). Widerruf unter **Profil › Plugins**, wirkt sofort.
- Im Vordergrund bestätigt die Person jeden Schreibvorgang in einem Dialog der App, den das Plugin nicht beeinflussen kann.
- Audit, Ereignis und Anzeige tragen „über Plugin ‹Name›“.

### 6.3 Plugin-Token

- EdDSA über das vorhandene JWKS, `aud = plugin:<id>`, 5 Minuten gültig, an API und PowerSync wertlos.
- `sub` ist eine Kennung je Plugin, nicht die Mitglieds-ID. **Dieselbe Kennung** steht bei Plugins mit Manifest in Webhooks, `notify`, `act` und
  Datensätzen, **nicht aber in der Statistik** (eigene Kennung, § 14); so kann ein Dienst Bescheid geben und löschen, ohne die Mitglieds-ID zu kennen. Dienstkonten ohne Manifest behalten `member_id`.
- Weitere Angaben nur mit Recht: Anzeigename (`identity:name`), Plugin-Rollen
  und nicht private Gruppen (`identity:roles`), Mitglieds-ID (`members:read`), ID der Mitgliederquelle (`members:external_id`).
- Vor der ersten Weitergabe stimmt die Person zu, auch beim bestehenden Knopf `ext.action`.

### 6.4 Plugins ohne Identität

`"identity": "none"` gilt **für das ganze Plugin**, nicht je Seite. Sonst könnte eine angemeldete Seite die Kennung an die anonyme weiterreichen.
Die Brücke liefert nur Sprache und Farben, kein Token, keine Kennung, keinen Referrer. Sammlungen, `ext.submit`, `act` und die Knöpfe in Karten sind
nicht nutzbar, der Versand geht direkt an den Dienst. Die App zeigt an, dass das Plugin nicht erfährt, wer schreibt. Ehrlich dokumentiert wird:
Webserver-Protokolle können IP-Adressen enthalten. Zugang nur für Mitglieder: § 14.

## 7. Eigene Apps in der Web-UI

### 7.1 Abschottung

Die API liefert Paketdateien unter `/plugins/<id>/<version>/…` aus. Kopfzeilen je Antwort:

- `Content-Security-Policy` mit `sandbox allow-scripts allow-forms allow-downloads`, **nie** `allow-same-origin`. Der Rahmen hat damit
  einen undurchsichtigen Ursprung: kein Cookie, kein Speicher, kein Zugriff auf die App.
- `default-src 'none'`; Skripte, Stile, Bilder, Schriften und Medien nur aus dem eigenen Paket; `form-action 'none'`. `connect-src` nur der eigene
  Dienst und die im Manifest genannten, vom Admin bestätigten Hosts. So kann ein Paket Daten nicht über Bild-Adressen hinausschicken.
- `frame-ancestors` nur der App-Host, `nosniff`, `Referrer-Policy: no-referrer`, `Access-Control-Allow-Origin: *` (die Dateien sind
  öffentlich, das steht in der Doku).

Dazu setzt die App dieselbe `sandbox` am iframe. Beide Sperren sichern sich gegenseitig; ein E2E-Test prüft in Chromium,
Firefox und WebKit, dass Cookie, `localStorage`, IndexedDB, `/api/v1/auth/token` und das Elternfenster unerreichbar sind.
`frame-src 'self'` der App reicht. Caddy bekommt eine Route `/plugins/*` zur API; heute landet der Pfad bei `index.html`. Der Service Worker lässt `/plugins/` immer durch. Der Upload
des Pakets braucht eine eigene Größengrenze, weil `/api/*` bei 5 MB endet.

**Vorhandene Anwendungen mit eigenem Ursprung** (`"kind": "external_app"`) lassen sich ebenfalls einbetten. Das braucht wegen der festen
CSP einen Eintrag der Betriebsperson (`CF_PLUGIN_FRAME_SRC`) und der Host muss `frame-ancestors` setzen. Weil ein Geschwister-Host
Cookies für die übergeordnete Domain setzen kann, heißt das Sitzungs-Cookie künftig `__Host-cf_session`. Version 0.8.0
schreibt es um, **0.9.0 nimmt das alte nicht mehr an**; erst dann gibt es `external_app`. Wer dazwischen nie im Web war, meldet sich einmal neu an.

### 7.2 Brücke

Die App übergibt dem Rahmen einen `MessagePort` und prüft dabei `event.source`. Nachrichten sind versioniert und werden gegen ein Schema
geprüft. Methoden in Version 1:

| Methode | Zweck |
|---|---|
| `context.get` | Sprache, Farben, Gerätegröße, Kontext der Stelle |
| `identity.token` | Plugin-Token |
| `records.list/get/put/delete` | Sammlungen des Plugins, mit den Rechten der Person |
| `events.list`, `members.search`, `groups.list` | Lesen, was Plugin **und** Person dürfen |
| `act.run` | Command im Namen der Person, mit Bestätigung |
| `ui.toast`, `ui.resize`, `ui.navigate`, `ui.openExternal` | Oberfläche |

Daten holt immer die Host-Seite über Plugin-Endpunkte der API, nie aus der lokalen Datenbank. Der Host-Teil liegt in
`packages/plugin-host`, der Plugin-Teil in `packages/plugin-sdk`.

### 7.3 Handy und Desktop

- **iOS/Android [N]:** Ein Tippen auf eine Plugin-App öffnet den System-Browser. Die App holt dafür einen Einmal-Code (2 Minuten, einmal
  verwendbar, an Person, Plugin und Seite gebunden, `login_ticket kind = 'plugin'`). Der Browser öffnet `/plugins/open#<code>`, eine
  schlanke Host-Seite. Sie tauscht den Code gegen eine **Plugin-Sitzung** im Speicher der Seite: nur dieses Plugin, 60 Minuten, keine
  Anmeldung an clubforge selbst. Der Code steht im Fragment und gelangt so nicht in Protokolle. Vor dem Start zeigt die Seite „Weiter als
  ‹Name›“ zur Bestätigung und danach dauerhaft den Namen; sonst könnte ein zugeschickter Link jemandem eine fremde Sitzung unterschieben. Die Seite
  hat eine eigene CSP mit `frame-src 'self'`.
- **Desktop:** zunächst derselbe Weg. Einbettung erst, wenn ein Versuch zeigt, dass Tauri den Rahmen zulässt (`webview.rs:25-40`).
- Beschreibende Seiten und Blöcke laufen überall in der App.

## 8. Eigener Dienst

| `service.mode` | Wo | Erreichbar über |
|---|---|---|
| `external` | beim Verein oder Dienstleister | eigene https-Adresse, Webhooks wie heute |
| `proxied` | Container neben clubforge | `https://<app-host>/plugins/<id>/api/…`, ohne eigenes DNS |

**Container-Rezept [E]:** `deploy/plugin.sh add|update|remove|list <id>` richtet ein eigenes Compose-Projekt ein, mit **einem eigenen Netz je Plugin**.
Vorgaben: ohne Capabilities, schreibgeschützt, eigene UID, Speicher- und Prozessgrenze, eigenes Daten-Volume. `update.sh` lässt Plugin-Projekte
unberührt, `backup` nimmt ihre Volumes mit.

- Das Netz eines Plugins ist `internal`, darin hängen außer ihm **nur Caddy** und, bei freigegebenen Zielen, sein Ausgangs-Proxy (§ 14). API, Worker, Postgres, PowerSync, S3, Zitadel und andere Plugins sind nicht erreichbar.
- Ein interner Caddy-Eingang reicht nur `/api/v1/integration/*` und das JWKS an die API weiter und setzt die Proxy-Kopfzeilen selbst neu. Webhooks
  des Workers nehmen denselben Weg in Gegenrichtung.
- Der Dienst heißt im Netz immer `plugin-<id>`, andere Namen und Aliasse lehnt das Skript ab. Caddy spricht die API über einen eindeutigen Alias an,
  damit kein Plugin sich als `api` ausgeben kann.
- Auf `/plugins/<id>/api/` entfernt Caddy Cookies in beide Richtungen, lässt bei Antworten nur eine Positivliste von Kopfzeilen durch (nie
  `Set-Cookie`, `Clear-Site-Data`, `Service-Worker-Allowed`) und erzwingt die `sandbox`-CSP.
- Webhooks an interne Dienste gehen nur an Einträge in `CF_PLUGIN_INTERNAL_HOSTS`, die `plugin.sh` schreibt. Aus der Web-Verwaltung ist
  das nicht änderbar, der SSRF-Schutz für alle anderen Ziele bleibt.
- Installation von Containern nie aus der Verwaltung: Das hieße Docker-Zugriff für die API.

### Neue Ereignisse und Lesezugriffe

- Webhooks: `MemberDeactivated`, `MemberAnonymized`, `ExtensionSubmitted`, `BotMentioned`, `PluginSettingsChanged`, `PluginUninstalled`, `ConsentRevoked`.
- **Zusagen je Person:** eigenes Recht `commitments:read` (§ 14).
- **Statistik [E]:** zwei getrennte Rechte, beide ohne private Termine und Gruppen.
  - `stats:read`: fertige Zählungen je Terminserie und Zeitraum (Teilnehmende, Plätze, Ausfälle, Besuchsquoten in Stufen, Vorlauf der Zu- und
    Absagen). Werte aus weniger als fünf Personen fehlen (§ 14).
  - `stats:pseudonymous`: Zu- und Absagen mit Zeitpunkt und eigener Statistik-Kennung je Plugin, ohne Namen und ohne Termine mit eingeschränkter Teilnehmerliste. Für Auswertungen, die `stats:read` nicht hergibt. Die
    Verwaltung warnt, dass Personen in kleinen Gruppen erkennbar bleiben.
  - Grundlage sind `occurrence_stats` und die Ereignisse `CommitmentChanged` (13 Monate, `lifecycle.EVENT_RETENTION`). Gezählt werden Zusagen, nicht
    Anwesenheit. Ist das Modul
    `attendance` an (Schwesterdokument § 5), enthält `stats:read` zusätzlich Zählungen der Anwesenden; Anwesenheit je Person gibt es nicht für Plugins.
- Lesen: Gruppen (ohne private), Zuordnung der Plugin-Rollen, Absagegrund und Verantwortliche am Termin, externe ID mit eigenem Recht.

### Datenschutz

- `plugin_record` und Zustimmungen gehören in `lifecycle.OWN_ROWS` und in den Export.
- `MemberAnonymized` bekommt einen eigenen Zeitplan über 7 Tage und zählt nicht zum automatischen Abschalten des Abos (heute 7 Versuche in
  knapp einem Tag, Abschalten nach 20 Fehlern). Bleibt die Zustellung erfolglos, sieht der Admin „Löschung beim Plugin offen“.
- Wer Mitgliederdaten an einen externen Dienst gibt, braucht meist einen Vertrag. Die Installation weist darauf hin.

## 9. Verträge und Versionen

- `manifest: 1`, Brücke `v1`, Integrations-API `v1`. Innerhalb einer Version nur Ergänzungen.
- Was entfällt, ist mindestens zwei Minor-Versionen vorher als veraltet markiert; die Verwaltung zeigt betroffene Plugins.
- Ein Kompatibilitätstest spielt eingefrorene Manifeste und Brücken-Nachrichten jeder veröffentlichten Version ab.
- Lizenz: `packages/plugin-sdk`, Python-Hilfe und Vorlagen unter MIT, damit Vereine Plugins frei lizenzieren können. **[E]**

## 10. Werkzeuge und Dokumentation

Für Menschen und Agenten **[N]**, auf Deutsch, Feldnamen englisch.

```text
docs/plugins/
  README.md            Was geht, welche Bauart passt, Entscheidungshilfe
  schnellstart/        drei Wege: Formular, Web-App, Dienst; je in unter 30 Minuten
  konzepte.md          Rechte, Identität, Zustimmung, Abschottung, Lebenszyklus
  referenz/            ERZEUGT: Manifest, Stellen, Blöcke, Rechte, Brücke, Webhooks, REST
  rezepte/             kurze, lauffähige Lösungen je Aufgabe
  datenschutz.md  betrieb.md  fehlersuche.md
  AGENTS.md            Regeln und Ablauf für Coding-Agenten, mit Prüfbefehlen
  llms.txt, llms-full.txt   ERZEUGT: Verzeichnis und Gesamttext
  schema/manifest.v1.json   ERZEUGT
```

- `scripts/plugin.py check|pack` prüft ein Manifest gegen das Schema und packt das ZIP, nur mit Python-Standardbibliothek und Docker.
- Vorlagen unter `plugins/vorlagen/` (Formular, Web-App, Dienst in Python). Jedes Beispiel in der Doku wird im Test ausgeführt.
- Die CI bricht ab, wenn erzeugte Dateien veraltet sind oder ein Codebeispiel nicht läuft.
- **Abnahme der Doku:** Ein Agent ohne Kenntnis des Repos baut nur mit `docs/plugins/` ein lauffähiges Plugin.

## 11. Prüfung

- **Rechte an drei Stellen:** `authz.py`, RLS und Streams gemeinsam, Contract-Test erweitert um Bot-Termine, Bot-Neuigkeiten und Plugin-Daten.
- **Angriffstests:** fremder Namespace, abgelaufene und fremde Tokens, zurückgezogene Zustimmung, private Gruppe, Pfade mit `..` im ZIP,
  Zip-Bombe, SVG/HTML direkt aufgerufen, Brücken-Nachricht aus fremdem Fenster, Einmal-Code doppelt,
  untergeschobener Übergabe-Link, Abfluss über Bild-Adressen, Plugin-Container gegen API und Nachbarn, Dienst namens `api`.
- Am Ende eine eigene Sicherheitsprüfung des ganzen Pfads durch einen Agenten, der nicht mitgebaut hat.

## 12. Aufteilung

| Welle | Inhalt | Parallel |
|---|---|---|
| 0 | ADR 0004, Neufassung § 4, Manifest-Modell, Brücken-Protokoll, Rechteliste, Migrationsnummern. Versuche: Sandbox in drei Browsern, Tauri-Rahmen | ein Agent, dann Prüfung |
| 1 | Registrierung und Namespaces · Layout und Stellen · Sammlungen · Paket-Auslieferung und Brücke | vier Agenten |
| 2 | Bot-Termine und -Neuigkeiten · Im Namen von · Handy-Übergabe · Container-Rezept · Doku-Gerüst und Vorlagen | fünf Agenten |
| 3 | Auslagen · Wettkampfkalender · Trainingsstatistik samt Statistik-Rechten · Bot im Chat · Doku-Rezepte | fünf Agenten |
| 4 | Sicherheitsprüfung, Doku-Abnahme, Korrekturen | zwei Agenten |

Migrationen `0052` bis `0057` sind für das Plugin-System reserviert, `0049` bis `0051` sowie `0058` bis `0060` für das Schwesterdokument. Ziel ist Version 0.9.0.

## 13. Dem Bau überlassen

Tabellen- und Spaltennamen im Detail, Aufteilung in Module, genaue Gestaltung der Verwaltungsseiten im vorhandenen Stil, Texte der
Zustimmungsdialoge, Kontingente der neuen Benachrichtigungen (Richtwert: 20 je Person und Tag, 200 je Plugin und Tag).

## 14. Ergänzungen nach der Freigabe

Am 2026-12-22 von der Koordination entschieden, vom Auftraggeber nicht einzeln bestätigt. Regeln im Einzelnen:
[Schnittstellen § 8](../plans/2026-12-22-plugin-schnittstellen.md#8-ergänzungen-für-plugins-mit-fremddienst). Weitere Abweichungen aus Welle 0:
[ADR 0004](../../adr/0004-plugin-system.md#abweichungen-vom-entwurf).

- **Zusagen je Person:** Recht `commitments:read`, nur für Dienste, mit der Kennung je Plugin und für Mitglieder freigegebener, nicht privater Gruppen. Bei Plugins mit
  Manifest nennt auch `CommitmentChanged` die Person nur mit diesem Recht.
- **Eingeschränkte Teilnehmerliste** gilt auf allen Wegen: keine Person über `commitments:read`, Webhook oder `stats:pseudonymous`. Wird sie nachträglich
  eingeschränkt, kommt `OccurrenceChanged`. Eigene Zusagen dafür freizugeben, gehört nicht in die erste Fassung.
- **Statistik mit eigener Kennung** (`stats_subject`), damit sich der Verlauf nicht über `members:read` benennen lässt. Abweichung von § 6.3.
- **Kein Verbinden der Kennungen:** `stats:pseudonymous` geht nicht zusammen mit `commitments:read` oder `act:commitment.set`. Zwei Plugins desselben Herausgebers bleiben ein Restrisiko.
- **Zusagen je Person** nur von Personen mit dauerhafter Zustimmung (Hintergrund).
- **Updates:** Jede Ausweitung braucht eine neue Bestätigung, nicht nur neue Rechte.
- **Statistik:** `stats:read` reicht für den Vorstand: Gesamtzeile, Mitgliederzahl, Quoten in Stufen, Vorlauf; kleine Werte fehlen, nur ganze Zeiträume. **Offen beim Auftraggeber:** ob der
  Vorstand Namen sehen darf. Bis dahin ohne.
- **Zugang zu Plugins ohne Identität:** nur aus der angemeldeten App, mit einem signierten Nachweis, der nur Plugin und Ablauf nennt und für alle im selben Zeitfenster gleich ist. Der
  Dienst prüft ihn. Der Admin kann ein solches Plugin ausdrücklich öffentlich schalten (Standard aus).
- **Rollen benachrichtigen** (`notify:roles`) geht auch ohne Identität. **Kein Mail-Ausgang** für Dienste in v1.
- **`ConsentRevoked`:** Der Widerruf unter **Profil › Plugins** geht immer an den Dienst und nennt, was entzogen wurde (`kind`, `scope`).
- **Ausgang ins Internet:** Netz `internal`; Ziele nennt das Manifest (`service.egress_hosts`), freigeben kann sie nur die Betriebsperson über `plugin.sh`,
  verbunden wird nur über einen Proxy je Plugin.
- **Zurückgestellt:** Rückleitungsseite für die Verknüpfung fremder Konten (ID `return` reserviert).
