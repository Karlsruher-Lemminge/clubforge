# clubforge – Plattform-Spezifikation (Open Source, mehrere Vereine)

> Status: **Entwurf v0.8** · Stand: 2026-12-22 · Ergänzt [`SPEC.md`](SPEC.md) und [`SPEC-v2-architektur.md`](SPEC-v2-architektur.md)
>
> Arbeitstitel des Projekts: **clubforge** (bis ein besserer Name gefunden ist). Die Karlsruher Lemminge betreiben eine eigene Instanz (im Folgenden „Lemminge-Instanz“).

## 0. Entscheidungen

| Thema | Entscheidung |
|---|---|
| Produkt | **clubforge**: Open-Source-Vereins-App für beliebige Vereine |
| Instanz der Lemminge | **Lemminge-Instanz**: nur Konfiguration (Name, Theme, Begriffe wie „Rudel“, Module) |
| Lizenz | **AGPL-3.0** (Server, App, Push-Gateway); Plugin-SDK und Vorlagen unter MIT (§ 4.4); Dokumentation unter CC BY-SA 4.0 |
| Herausgeber der App und Betreiber der zentralen Dienste | zunächst **Karlsruher Lemminge e.V.** |
| Sprachen | **Deutsch und Englisch** von Anfang an |
| Architektur | Variante B ([`SPEC-v2-architektur.md`](SPEC-v2-architektur.md)) mit **einer** gemeinsamen App für alle Vereine; Variante A bleibt Ausweichweg |
| Mandanten | **ein Server (Instanz) pro Verein**; ein Server für mehrere Vereine ist nicht Ziel von v1 |
| Erweiterungen | **eine** App und **ein** zentrales Image für alle Vereine; Vereinsspezifisches nur als Konfiguration, Modul oder Plugin, nie als Code im Kern (§ 4) |
| Domain des Projekts | Vorschlag `clubforge.org` (am 2026-10-10 noch frei; `.dev` ebenfalls frei; `.app`, `.de`, `.io` und `.eu` vergeben) |

Alles Fachliche aus `SPEC.md` gilt weiter. Wo dort „Rudel“, „Lemminge“, Vereinsfarben oder easyVerein fest genannt sind, gilt: **Das ist die Konfiguration der Lemminge-Instanz**, kein fester Bestandteil des Produkts (§ 2).

---

## 1. Produkt und Instanz

```
clubforge (Produkt, AGPL, github.com/<org>/clubforge)
├─ zentrales Server-Image (FastAPI, Worker, Sync-Regeln, Migrationen) – dasselbe für alle Vereine
├─ App (Expo: iOS, Android, Web) – EINE App in den Stores: „clubforge“
├─ Module (Mitfahrten, Umfragen, Neuigkeiten, … – im Image enthalten, pro Instanz schaltbar)
├─ Adapter (Mitglieder: easyVerein, CSV, Einladungen, SCIM; Login: Zitadel, beliebiges OIDC) – im Image enthalten
└─ zentrale Dienste (Push-Gateway, Link-Weiterleitung, Instanz-Verzeichnis, Demo)

Lemminge-Instanz (eigenes Repo z. B. Karlsruher-Lemminge/lemminge-instanz) – kein Code, nur Startwerte und Betrieb
├─ instance.yaml (Name, Theme, Begriffe, Module, Abteilungen, Rollen, Rechte-Standards)
├─ assets/ (Logo, Icon, Schriften)
└─ deploy/ (Compose-Overrides, .env.example, Backup-Ziele)
```

- **Ein Server pro Verein**. Das bedeutet getrennte Datenbanken, eigene Domain, eigener Login-Dienst und eigene Verantwortung für den Datenschutz. Mehrere Vereine auf einem Server (Hosting-Angebot) ist eine spätere Option. Das Datenmodell hat dafür bereits eine Tabelle `club` mit genau einer Zeile.
- **Upgrades**: Instanzen ziehen versionierte Images (`ghcr.io/<org>/clubforge-api:1.4.2`). Die Datenbank-Migrationen laufen beim Start. Die App unterstützt immer **die aktuelle und die vorherige Server-Hauptversion** (§ 5.4).

---

## 2. Konfiguration pro Instanz

Die Konfiguration liegt in der Datenbank und ist in der Admin-Oberfläche bearbeitbar. `instance.yaml` dient als reproduzierbarer Startwert (Import beim ersten Start bzw. per `clubforge config apply`).

| Bereich | Inhalt | Beispiel Lemminge-Instanz |
|---|---|---|
| Identität | Vereinsname, Kurzname, Domain, Kontakt, Impressum, Datenschutzerklärung (pro Sprache) | „Karlsruher Lemminge e.V.“, „Lemminge“ |
| Theme | Design-Tokens hell/dunkel (Primär, Akzent, Hintergrund, Kopf, Signal), Schriftpaar für Überschriften und Text (aus einer kuratierten Liste offener Schriften, später auch hochgeladen), Farbschema (Mitglieder wählen hell/dunkel oder für alle festgelegt), Logo (rund bzw. quadratisch, Wortmarke hell/dunkel). Aufbau und Ecken-Radius gehören zum Produkt (Entwurf „Startblock“), nicht zur Marke | `#095291` / `#021934` / `#76CAE5`, Schrift Big Shoulders + Barlow Semi Condensed, Farbschema immer dunkel. Standard des Produkts ohne eigene Marke: clubforge-Farben (Tinte `#1b1714`, Ember `#d9540c`/`#f26a1b`), Fjalla One + Lato, hell/dunkel nach Wahl |
| **Begriffe** | Überschreibungen der Standardbegriffe pro Sprache: Gruppe, Abteilung, Mitglied, Termin, Kanal, Thema … | Gruppe → „Rudel“ (de) / „Pack“ (en) |
| Struktur | Abteilungen, System-Gruppe „Alle Mitglieder“ (Name überschreibbar), Vereinsrollen, Standard-Capabilities | Triathlon, Radsport („die Soffi“), Skilanglauf; „Alle Lemminge“ |
| Module | an/aus und Einstellungen je Modul | Mitfahrten an, Umfragen an, Anwesenheit aus |
| Mitgliederquelle | Adapter und Zuordnungen (§ 6) | easyVerein, Abteilungs-Zuordnung über Gruppen |
| Login | OIDC-Issuer, Client-IDs (Web/Native), Provisionierung ja/nein | Zitadel unter `login.karlsruher-lemminge.de` |
| Integrationen | SMTP, Google-Kalender, Geocoder, Embeddings; Webhooks und Dienstkonten (§ 4.4) | GWS-Relay, Abteilungskalender |
| Sprachen | angebotene Sprachen, Standard | de (Standard), en |

Vereinsschrift, Standard-Darstellung und die Darstellung pro Person (Aufbau, Schrift, Textgröße, Kontrast): [`SPEC-darstellung.md`](SPEC-darstellung.md).

**Regel für den Code**: Im Produkt-Code gibt es **keine** vereinsspezifischen Texte, Farben oder Begriffe. Farben kommen nur aus Tokens, Begriffe nur aus i18n-Schlüsseln mit Platzhaltern (`{{term.group}}`). Ein Lint-Schritt in der CI sucht nach fest eingebauten Farbwerten und deutschen bzw. englischen Texten in Komponenten.

---

## 3. Mehrsprachigkeit (Deutsch und Englisch)

> Stand 2026-10-15: noch nicht umgesetzt; kommt nach den Funktionen (§ 4.6).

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

Es gibt **eine** vereinsunabhängige App in den Stores und **ein** zentrales clubforge-Image. Jeder Verein betreibt genau dieses Image:
- keine geänderten oder abgeleiteten Images,
- kein fremder Code in API, Worker oder Postgres,
- kein fremder Code im App-Bundle oder im Ursprung der Web-App.

Jede Instanz bekommt mit jedem Update dasselbe getestete Produkt, und der Contract-Test (Rechte in `authz.py`, RLS und Sync) gilt für alle Vereine.

Was ein Verein anders haben will, kommt auf genau einem von drei Wegen:

| Weg | Mechanismus | Läuft | Offline | Wer ändert |
|---|---|---|---|---|
| **a) Konfiguration** | Begriffe, Marke, Profil-Zusatzfelder, Sportarten, Info-Seiten, Menü-Links, Anordnung der Ansichten, Standardwerte; synchronisierte Daten, gepflegt im Admin-Bereich | Daten | ✓ | Vereins-Admin |
| **b) Module** | Funktionen im zentralen Image, pro Verein ein- und ausschaltbar | App + Server | ✓ | Vereins-Admin schaltet; neue Funktionen kommen über das Hauptprojekt zu allen Vereinen |
| **c) Plugins** | Manifest, wahlweise mit abgeschotteter Web-App und eigenem Dienst; dazu Dienstkonten ohne Manifest wie bisher | fremder Code nur in der Sandbox des Browsers oder außerhalb der Instanz | Blöcke und Sammlungen mit `sync` ✓ | Verein bzw. sein Dienstleister |

**Empfehlung für Mitwirkende**: Was mehreren Vereinen nützt, kommt als **Modul** ins Hauptprojekt. Vereinsspezifisches ist Konfiguration oder ein Plugin.

Begründung, Versuche und verworfene Wege: [ADR 0004](../../adr/0004-plugin-system.md). Die Web-Apps aus v0.2 (Stufe 5) kommen damit in anderer Form zurück: im Web in einem Rahmen ohne Zugriff auf die App, auf dem Handy im System-Browser und nie in der Store-App. Server-Plugins im Prozess und eine Ausdruckssprache bleiben ausgeschlossen.

### 4.2 Konfiguration (Daten)

- **Ort**: Tabellen im gemeinsamen Vereins-Bucket (Stream `club`), damit alles offline auf dem Gerät liegt.
  - Schreiben dürfen nur Vereins-Admins, über Commands; die Rechte stehen an den drei üblichen Stellen plus Contract-Test.
  - Der Schlüsselkatalog ist fest und validiert: Der Server prüft, die Typen stehen in `packages/core`. Es gibt kein freies JSON.
  - ENV-Werte und `instance.yaml` sind nur Startwerte (§ 2).
- **Inhalte**:
  - **Begriffe**: alle aus § 2, mit Einzahl, Mehrzahl und Geschlecht, damit Deutsch grammatisch korrekt bleibt.
  - **Marke**: Name, Kurzname, Farben (mit Kontrastprüfung), Logo, Favicon.
  - **Profil-Zusatzfelder** und **Sportarten** bzw. Disziplinen.
  - **Info-Seiten** in Markdown-light (Renderer aus `packages/core`).
  - **Menü-Links**: Titel und https-URL.
  - **Standardwerte** für neue Termine und für die Kanäle der Benachrichtigungsregeln. Die Einstellungen der einzelnen Person haben weiter Vorrang.
  - **Speicher je Person** für alle hochgeladenen Dateien zusammen (SPEC F-CHAT-03 AK7).
- Im Produktcode stehen nur **neutrale Standardwerte**. Die Werte eines bestimmten Vereins stehen nur im Seed bzw. in seiner Konfiguration.
- Das Instanz-Manifest (§ 5.1) liest Datenbankwerte vor ENV-Werten, damit die Vereinswahl schon vor dem Login richtig aussieht.

### 4.3 Module

- **Was ein Modul ist**: eine Funktion im zentralen Image, pro Verein schaltbar. Beispiele: Mitfahrten, Umfragen, Neuigkeiten, Anhänge, Gäste, Direktnachrichten, Verzeichnis, Kalender-Abo.
- **Ausgeschaltet** heißt:
  - Die App blendet Tabs, Abschnitte und Knöpfe aus.
  - Der Server lehnt zugehörige Commands und REST-Endpunkte mit `Problem` `module_disabled` ab.
  - Vorhandene Daten bleiben erhalten.
- Ein Modul, das technisch nicht verfügbar ist (z. B. Anhänge ohne S3), bleibt aus, auch wenn es eingeschaltet ist; der Admin-Bereich zeigt den Grund.
- **Neue Funktionen** entstehen nur im Hauptprojekt und kommen mit dem nächsten Update zu allen Vereinen.
- **Keine Erweiterungspunkte im Code**: Plugins füllen nur vorgesehene Stellen (§ 4.4). Die Register für Commands (`HANDLERS`), Outbox-Consumer (`CONSUMERS`) und Benachrichtigungsregeln (`RULES`) bleiben geschlossene Literale. Von außen lassen sie sich nicht erweitern, und das ist Absicht.

### 4.4 Plugins

Ein Plugin ist ein **Manifest** (`clubforge-plugin.json`) plus wahlweise ein **Web-Paket** (statische Dateien) und ein **Dienst**. Der Vereins-Admin installiert es unter **Verwaltung › Plugins**, erteilt die Rechte und ordnet die Rollen zu. Hauptschalter ist das Modul `integrations` (standardmäßig aus).

- **Manifest**: Modell in `server/clubforge/plugins/manifest.py`, daraus erzeugtes Schema unter [`docs/plugins/schema/`](../../plugins/schema/). Unbekannte Felder und Rechte lehnt der Server ab. Die `id` ist zugleich der Namespace und gehört genau einem Plugin oder Dienstkonto.
- **Rechte**: eine Liste in `server/clubforge/plugins/scopes.py`. Weitet ein Update irgendetwas aus (Rechte, Lesekreise, Hosts, Webhooks, Identität), wartet es auf den Admin; wirksam ist nur, was erteilt ist und im aktiven Manifest steht. Kein Recht öffnet private Gruppen oder private Termine. Sehen nur Verantwortliche die Teilnehmerliste, erfährt auch ein Plugin nicht, wer zugesagt hat.
- **Anzeige in der App**: feste, beschreibende Blöcke (Karte, Abschnitt, Menü, Formular, Tabelle) an festen Stellen (Startseite, Termin, Terminformular, Gruppe, Profil, Navigation, Verwaltung). Kein HTML, keine Ausdrücke, keine Bedingungen. Sie laufen auf allen Geräten in der App.
- **Web-App**: Die API liefert das Paket unter `/plugins/<id>/<version>/` aus. Es läuft in einem Sandbox-iframe ohne eigenen Ursprung und spricht nur über die Brücke (`packages/plugin-sdk`, `packages/plugin-host`) mit der App. Auf iOS, Android und vorerst auch auf dem Desktop öffnet der System-Browser.
- **Daten**: Das Manifest beschreibt **Sammlungen** mit Schema, Besitzer und Rechten.
  - `sync: true`: Zeile in `extension_record`, offline verfügbar, für alle, die den Besitzer sehen. Ein Trigger überträgt die Zielgruppe des Besitzers auf die Zeile (`aud_*`), weil ein Bucket je Termin das Limit von PowerSync reißt ([ADR 0001](../../adr/0001-variante-b.md) Befund 2). Es bleibt die einzige synchronisierte Plugin-Tabelle.
  - `sync: false`: `plugin_record`, nur online über REST, mit RLS nach den Rechten der Sammlung.
- **Handeln**: als es selbst, mit eigenem Namen und gekennzeichnet, oder im Namen einer Person. Dann gilt die Schnittmenge aus Recht des Plugins, Zustimmung und Recht der Person; nur Commands der Positivliste, im Vordergrund mit Bestätigung je Vorgang.
- **Identität**: Ein Plugin kennt Personen nur unter einer eigenen Kennung, in der Statistik unter einer zweiten. Ein Plugin mit Verlauf je Person bekommt keine Zusagen je Person und setzt keine im Namen von jemandem, weil sich die Kennungen darüber verbinden ließen. Zwei Plugins desselben Herausgebers können ihre Daten trotzdem zusammenführen; davor warnt die Installation, verhindern kann clubforge es nicht. Name, Rollen und Mitglieds-ID gibt es nur mit Recht und Zustimmung. Mit `"identity": "none"` erfährt das ganze Plugin nie, wer es benutzt, und clubforge speichert es auch nicht. Zugang bekommen trotzdem nur Mitglieder, mit einem Nachweis, der für alle im selben Zeitfenster gleich ist; öffentlich schaltet ein Plugin nur der Admin. Zugriffsprotokolle des Webservers können zeigen, dass jemand den Nachweis geholt hat.
- **Dienst**: als Container neben clubforge in einem eigenen internen Netz oder extern. Ins Internet kommt ein Container nur über einen Proxy zu Zielen, die das Manifest nennt und die Betriebsperson freigibt. Mails versenden kann er nicht. Container richtet nur die Betriebsperson ein, nie die Verwaltung im Web.
- **Schnittstellen eines Dienstes** (auch für Dienstkonten ohne Manifest):
  - signierte Webhooks aus der Outbox (HMAC-SHA256 über Zeitstempel und Inhalt, Wiederholung mit Backoff). Die Nutzdaten enthalten nur, was freigegeben ist. Widerruft eine Person ihre Zustimmung oder wird sie anonymisiert, erfährt der Dienst es immer, damit er löschen kann;
  - Tokens, die ablaufen, widerrufbar sind und nur gehasht gespeichert werden; schreibende Zugriffe stehen im Audit-Log.
- **Lizenz**: SDK, Hilfen und Vorlagen unter MIT, damit Vereine ihre Plugins frei lizenzieren können.
- **Versionen**: Manifest, Brücke und Integrations-API tragen je eine Version. Innerhalb einer Version gibt es nur Ergänzungen; Entfallendes ist mindestens zwei Minor-Versionen vorher als veraltet markiert.

### 4.5 Was nicht geht

- Eigener Code eines Vereins in API, Worker, Datenbank oder App-Bundle, auch nicht als Patch oder abgeleitetes Image. Plugins laufen daneben (§ 4.4).
- Eigene Tabellen eines Plugins, Datenaustausch zwischen Plugins, eine ganz neue Stelle in der Oberfläche oder ein ganz neuer Command ohne Änderung im Hauptprojekt.
- Eigene Sync-Regeln oder Rechte pro Verein. `deploy/powersync/sync-config.yaml` gehört zum Checkout des Produkts, und lokale Änderungen blockieren `update.sh`. Rechte ändern sich nur im Hauptprojekt (drei Stellen plus Contract-Test).
- Eigenes App-Icon oder eigener App-Name pro Verein in der gemeinsamen App. Die App heißt „clubforge“; im Inneren erscheint der Verein mit Namen, Logo und Farben.
- **White-Label-Build** (bis v0.2 Stufe 6): Eine `app.config.ts` setzt per Umgebungsvariablen Name, Bundle-ID, Icon, Splash und eine feste Instanz. Der Verein braucht dafür eigene Store-Konten und eigene Push-Schlüssel (§ 7).
  - **Offen: wird entfernt oder bleibt reine Entwickleroption (Entscheidung des Projektverantwortlichen).**
  - Auch als Entwickleroption bleibt es derselbe Code; es ändern sich nur Name, Icon und die feste Instanz.

### 4.6 Stand der Umsetzung (0.2.0, Plugins 2026-12-22)

| Punkt | Stand | Ziel |
|---|---|---|
| Instanz-Manifest | `server/clubforge/manifest.py`, gelesen in `packages/core/src/clubs.ts`. Werte aus der Datenbank (`club_setting`) vor ENV, dazu `unavailable`, `attachments`, `maps` und `legal` | erledigt |
| Begriffe | alle sechs Grundbegriffe (Gruppe, Abteilung, Mitglied, Termin, Kanal, Thema) mit Einzahl, Mehrzahl und Geschlecht im Admin-Bereich (`club_config.TERM_KEYS`). Ohne Eintrag kommt „Gruppe“ aus `CLUB_GROUP_*`, sonst gilt seit 0.2.1 auch hier der neutrale Standard „Gruppe“ (`terms.Group`, `DEFAULT_GROUP`) | erledigt |
| Marke | Name, Farben, Logos und Favicon in der Datenbank (`club_asset`), auch für die Zitadel-Anmeldeseite; ENV und `deploy/branding/` sind Startwerte | erledigt |
| Sportarten | Konfiguration im Admin-Bereich; Startwert für bestehende Instanzen aus Migration `0023`, Vereinswerte im Seed | erledigt |
| Module | Schalter im Admin-Bereich, geprüft in App (`useModule`) und Server (`module_disabled`); `CF_MODULES` nur Startwert. Was technisch nicht geht (Anhänge ohne S3), steht im Manifest unter `unavailable` | erledigt; `integrations`, `gcal` und `attendance` sind standardmäßig aus |
| Register im Code | `HANDLERS`, `CONSUMERS`, `SLOW_CONSUMERS`, `RULES` sind geschlossene Literale | bleibt so (§ 4.3) |
| Sync-Regeln | `sync-config.yaml` gehört zum Checkout; lokale Änderungen blockieren `update.sh` | bleibt so (§ 4.5) |
| Integrationen von außen | umgesetzt auf `feat/integrationen` (für 0.2.0): Dienstkonten mit Tokens, `extension_record` mit `aud_*`, Anzeige-Bausteine, signierte Webhooks im eigenen Worker-Faden | § 4.4 |
| Plugins | Verträge stehen (Manifest, Rechte, Brücke, Schema der Sammlungen, Kopfzeilen), Installation und Anzeige noch nicht | 0.9.0 (§ 4.4) |
| Isolierte Hilfsdienste | Die PDF-Vorschau rendert der Compose-Dienst `pdfrender` aus **demselben** Image: ohne Netz, ohne Geheimnisse, schreibgeschützt, eigene UID. Kein eigenes Image, kein Fremdcode. Ausnahme ist der optionale Dienst `video` (Videos im Chat): gleich isoliert, aber mit eigenem Image-Tag `<Version>-video`, weil ffmpeg rund 430 MB braucht | bleibt so (§ 4.1) |
| Ausgeblendete Videos | Gemeldet oder noch nicht freigegeben: Andere Geräte bekommen einen Platzhalter ohne Name, Typ, Größe, Datei-ID und Vorschaubild. Anders als bei Bildern enthält er Umwandlungsstand, Dauer, Breite und Höhe, weil sonst die hochladende Person an ihrer eigenen Kachel die Meldung erkennen würde. Preis: Dauer und Format eines gemeldeten Videos stehen in der lokalen Datenbank aller, die die Nachricht sehen; die App zeigt sie nicht. Freigeben lässt der Server ein Video erst nach dem Umwandeln, ablehnen jederzeit; scheitert das Umwandeln, verschwindet es aus der Prüfliste | bleibt so |
| Ausgeblendetes im älteren Verlauf | Nachrichten außerhalb der 90 Tage kommen vom Server statt aus dem Sync. Für ein ausgeblendetes Bild oder Video bekommen andere dort keine Zeile, auch keinen Platzhalter; eine alte Nachricht, die nur daraus besteht, wirkt leer. Es wird nichts verraten; ein Platzhalter bräuchte eine eigene DEFINER-Funktion. Die hochladende Person bekommt dieselben Spalten wie im Sync | hingenommen |
| Karten | Kacheln vom eigenen Server (`/maps/`, `deploy/maps.sh`); `CF_MAPS_*` nehmen nur Pfade, keine fremden Adressen | bleibt so |
| OTA-Updates | `expo-updates` fehlt in der App | § 5.4 |
| Mehrsprachigkeit | fehlt; Texte stehen deutsch im Code | § 3, kommt nach den Funktionen |
| White-Label-Build | Entscheidung offen | § 4.5 |

---|---|---|
| Instanz-Manifest | vorhanden (`server/clubforge/manifest.py`, gelesen in `packages/core/src/clubs.ts`), Werte nur aus ENV | Datenbank vor ENV (§ 4.2) |
| Begriffe | genau **einer**: Gruppe (`CLUB_GROUP_*`) mit Artikel- und Fall-Logik in `terms.py`/`terms.ts`. Der Standardwert „Rudel“ steht im Produktcode (`config.py`) | alle Begriffe aus § 2 als Konfiguration, neutraler Standard |
| Marke | Name, Farben und Logo über ENV, Schriften fest im Manifest | Konfiguration im Admin-Bereich |
| Sportarten | `DISCIPLINES` in `packages/core/src/profile.ts` ist Vereinsinhalt im Produktcode | Konfiguration; neutrale Standardwerte, Vereinswerte nur im Seed |
| Module | `modules` steht nur im Manifest (Quelle `CF_MODULES`) und wird weder in der App noch auf dem Server ausgewertet: alle Funktionen sind immer an | Schalter mit Prüfung in App und Server (§ 4.3) |
| Register im Code | `HANDLERS`, `CONSUMERS`, `RULES` sind geschlossene Literale | bleibt so (§ 4.3) |
| Sync-Regeln | `sync-config.yaml` gehört zum Checkout; lokale Änderungen blockieren `update.sh` | bleibt so (§ 4.5) |
| Integrationen von außen | nicht vorhanden: `CONSUMERS` kennt nur `notifications` und `rides`; keine Webhooks, keine Dienstkonten (Sitzungen gehören immer zu Mitgliedern), keine Erweiterungstabelle | § 4.4, nach dem Admin-Bereich |
| OTA-Updates | `expo-updates` fehlt in der App | § 5.4 |
| Mehrsprachigkeit | fehlt; Texte stehen deutsch im Code | § 3, kommt nach den Funktionen |

**In Umsetzung**: der Admin-Bereich mit Vereinskonfiguration als synchronisierten Daten (Begriffe, Marke, Profil-Zusatzfelder und Sportarten, Info-Seiten, Menü-Links, Standardwerte) und den Modulschaltern. Damit sind die Zeilen Manifest, Begriffe, Marke, Sportarten und Module erledigt.

---

## 5. Gemeinsame App: Verein wählen

### 5.1 Instanz-Manifest

Jede Instanz veröffentlicht `https://<host>/.well-known/clubforge.json`:

```json
{
  "schema": 1,
  "server_version": "1.4.2",
  "min_app_version": "1.3.0",
  "club": { "name": "Beispielverein e.V.", "app_name": "Beispiel-App", "locale_default": "de",
            "locales": ["de", "en"], "timezone": "Europe/Berlin",
            "logo": "https://…/logo.png", "wordmark": { "light": "…", "dark": "…" } },
  "theme": { "light": { "primary": "#095291", "…": "…" }, "dark": { "…": "…" },
             "fonts": { "heading": "Fjalla One", "body": "Lato" } },
  "terms": { "de": { "group.one": "Rudel", "group.other": "Rudel" }, "en": { "group.one": "Pack" } },
  "auth": { "issuer": "https://login.example.org", "client_id_native": "…", "client_id_web": "…" },
  "endpoints": { "api": "https://app.example.org/api/v1",
                 "sync": "https://sync.example.org",
                 "push_gateway": "https://push.clubforge.org" },
  "modules": ["rides", "polls", "news"],
  "attachments": true,
  "maps": { "pmtiles": "https://app.example.org/maps/basemap-20261013.pmtiles",
            "glyphs": "https://app.example.org/maps/fonts/{fontstack}/{range}.pbf",
            "sprite": "https://app.example.org/maps/sprites/v4",
            "attribution": "© OpenStreetMap-Mitwirkende",
            "attribution_url": "https://www.openstreetmap.org/copyright", "build": "20261013" },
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
- **Pro Verein** gibt es eine eigene lokale Datenbank, eigene Tokens und eigene Push-Registrierung. Die Daten mischen sich nicht. Umgesetzt zuerst in der Desktop-App: ein Endpunkt und ein Schlüsselpaar je Verein ([SPEC-desktop](SPEC-desktop.md) § 2.2, § 3), seit 0.8 ebenso auf iOS und Android ([Mitteilungen in der App](../../betrieb/app-push.md)).
- Push-Nachrichten tragen den Vereinsnamen als Präfix und öffnen beim Tippen den richtigen Verein.
- Optional (später): eine Ansicht „Alle Termine“ über alle Vereine hinweg, rein lokal zusammengeführt.

### 5.4 Versionen

- **App**: Store-Releases plus OTA-Updates für JavaScript-Änderungen (`expo-updates`, Kanal pro Hauptversion). `expo-updates` ist noch nicht eingebaut (§ 4.6). OTA-Updates kommen nur aus dem Hauptprojekt, nie von einer Instanz.
- **Kompatibilität**: Die App unterstützt die aktuelle und die vorherige Server-Hauptversion. Server-Upgrades halten Sync-Schema und Commands rückwärtskompatibel (Expand-Contract-Muster).
- **Fähigkeiten statt Versionen**: Die App liest die Module aus dem Manifest und zeigt nur, was beide Seiten können.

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

- Adapter sind Teil des zentralen Images und werden pro Verein eingeschaltet und eingerichtet wie Module (§ 4.3). Sie haben feste Schnittstellen: `MemberSource.fetch() → [MemberRecord]` bzw. `IdentityProvisioner.upsert/deactivate`. Ein neuer Adapter kommt über das Hauptprojekt.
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
| **Projekt-Website und Doku** | Installation, Konfiguration, Integrationen von außen | empfohlen (statisch, z. B. GitHub Pages) |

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

**Stand (Dezember 2026)**: Das Gateway gibt es als `clubforge.pushgw` im gemeinsamen Image (nicht unter `services/push-gateway`, [ADR 0002](../../adr/0002-desktop-tauri.md)). Es stellt über `ws` (Desktop-App), APNs und FCM zu ([SPEC-desktop](SPEC-desktop.md) § 3). APNs und FCM sind gegen nachgebaute Server geprüft, nicht mit echten Konten ([Betrieb](../../betrieb/push-gateway.md)).

**Betrieb und Kosten**:

| Posten | Kosten |
|---|---|
| APNs (Apple Push) | **kostenlos**; braucht nur einen Schlüssel aus dem Apple-Entwicklerkonto, das für den App Store ohnehin nötig ist |
| FCM (Firebase Cloud Messaging) | **kostenlos** (Firebase-Projekt im Spark-Tarif) |
| Server | ein Container mit unter 100 MB RAM; **kann zunächst auf dem Server der Lemminge-Instanz mitlaufen** (0 € extra), später ggf. eigener Klein-Server ca. 4–5 €/Monat |
| Domain `clubforge.org` | ca. 10–15 €/Jahr (auch für Link-Weiterleitung und Demo) |

**Alternative ohne eigenes Gateway**: Expos kostenloser Push-Dienst nimmt dieselbe Rolle ein (dann mit Ende-zu-Ende-verschlüsseltem Inhalt). Der Nachteil ist ein zusätzlicher US-Dienstleister in der Kette und die Abhängigkeit von Expo. Wegen Datenschutz und Unabhängigkeit ist das eigene Gateway empfohlen.

### 7.2 Kosten und Pflichten für den Verein als Herausgeber

| Posten | Kosten | Hinweis |
|---|---|---|
| Apple Developer Program (Organisation) | 99 $/Jahr (≈ 95 €) | braucht eine **D-U-N-S-Nummer** (kostenlos) und den Verein als Rechtsträger; Apple bietet für gemeinnützige Organisationen eine **Gebührenbefreiung** an, prüfen und ggf. beantragen |
| Google Play Console | 25 $ einmalig | Organisationskonto, Identitätsprüfung |
| Firebase/FCM, APNs | 0 € | |
| Domain `clubforge.org` | ca. 10–15 €/Jahr | |
| Demo-Instanz | ca. 0–10 €/Monat | anfangs als zweite Instanz auf dem Server der Lemminge (eigene DB) bzw. auf kleinem Extra-Server |
| Push-Gateway und Link-Weiterleitung | ca. 0–5 €/Monat | anfangs auf dem Server der Lemminge |
| **Summe der Projekt-Posten** | **ca. 110–300 €/Jahr** | davon ca. 95 € Apple-Konto, das bei Variante B ohnehin nötig ist; echte Mehrkosten durch Open Source also ca. **15–200 €/Jahr**; mit Apple-Gebührenbefreiung entsprechend weniger |

**Pflichten (ohne Geld)**:
- **Store-Präsenz**: App-Beschreibung, Datenschutz-Angaben (App Privacy bzw. Data Safety), Support-Kontakt, Reaktion auf Store-Prüfungen, Exportkontroll-Erklärung (Standardverschlüsselung, befreit).
- **Verantwortung für die App-Hülle**: Die Inhalte verantworten die jeweiligen Instanzen. Die Nutzungsbedingungen der App stellen klar, dass jeder Verein für seine Instanz verantwortlich ist.
- **Datenschutz**:
  - Das Push-Gateway verarbeitet Gerätetoken auch von Mitgliedern **anderer** Vereine. Sobald andere Vereine die App nutzen, braucht es eine kurze **Datenschutzerklärung des Gateways** und ggf. eine Vereinbarung mit den Instanzen (Auftragsverarbeitung bzw. gemeinsame Verantwortung prüfen).
  - Solange nur die Lemminge-Instanz existiert, ist das Teil der Lemminge-eigenen Verarbeitung.
- **Verfügbarkeit**: Fällt das Gateway aus, kommen bei **allen** Vereinen keine Push-Nachrichten mehr an; Mail und Glocke funktionieren weiter. Es braucht Überwachung und eine zweite Person mit Zugang.
- **Übergabe**: Wächst das Projekt, können Store-Konten und Dienste an einen eigenen Trägerverein übertragen werden. Bei Apple ist eine App-Übertragung zwischen Konten möglich.

---

## 8. Repos und Projektorganisation

```
github.com/<org>/clubforge          # Produkt (AGPL-3.0)
├─ apps/mobile/                     # Expo-App (iOS, Android, Web)
├─ packages/core/                   # Sync-Schema, i18n (de/en), Begriffe, Markdown-light, API-Client
├─ server/                          # FastAPI, Worker, Module, Webhooks, Dienstkonten
├─ adapters/                        # easyverein/, csv/, zitadel/ … (Teil des zentralen Images)
├─ services/push-gateway/           # zentrales Gateway
├─ services/links/                  # join./open.-Weiterleitung, Verzeichnis
├─ deploy/                          # Compose-Referenz, Caddy, PowerSync-Regeln, Zitadel-Init
└─ docs/                            # Installations-, Admin- und Integrations-Handbuch (de/en)

github.com/Karlsruher-Lemminge/lemminge-instanz # Instanz der Lemminge (privat oder öffentlich ohne Secrets)
├─ instance.yaml, assets/, deploy/  # kein Code
└─ docs/                            # SPEC*, Mockup (bisheriger Inhalt)
```

- **Ein Image**: Aus dem Produkt-Repo entsteht genau ein Server-Image (`ghcr.io/<org>/clubforge-api`) für alle Vereine. Instanz-Repos enthalten keinen Code, nur Startwerte und Betriebsdateien.
- **GitHub-Organisation** für das Produkt, z. B. `clubforge`, sofern der Name verfügbar ist; sonst `clubforge-app`. Sie wird vom Verein verwaltet, mit zwei Owner:innen.
- **Beiträge** laufen über das Developer Certificate of Origin (DCO, Sign-off) statt über eine Contributor License Agreement (CLA). Dazu kommen ein Verhaltenskodex und `SECURITY.md` mit Meldeweg.
- **Releases**: Semver. Server-Images und App-Releases sind versioniert, ein Changelog ist Pflicht. LTS-Linien gibt es erst bei Bedarf.
- **Telemetrie**: keine Nutzungsstatistik an das Projekt. Optional meldet eine Instanz nur ihre Version, damit Sicherheitswarnungen ankommen.

---

## 9. Auswirkungen auf die bestehenden Specs

| Stelle | Änderung |
|---|---|
| SPEC.md § 1–3 | „Rudel“ ist der **Begriff der Lemminge-Instanz** für die generische „Gruppe“; Vereinsfarben, Abteilungen und Orte sind Instanz-Konfiguration |
| SPEC.md NF-I18N-01 | **de und en** von Anfang an (statt nur de, aber i18n-fähig) |
| SPEC.md § 8.2 | easyVerein wird **Adapter** (§ 6); seine Regeln gelten für alle Mitgliederquellen |
| SPEC.md § 8.4 / SPEC-v2 § 3.3 | Native Push läuft über das **Push-Gateway** (§ 7.1); Instanzen senden einheitlich Web Push |
| SPEC.md § 12.3 / SPEC-v2 § 10 | Repo-Aufteilung Produkt/Instanz (§ 8) |
| SPEC-v2 § 3.4 | Store-Konten auf den **Verein**; App-Name „clubforge“; Demo-Instanz für die Prüfung |
| SPEC-v2 § 11 | Phase 0b prüft zusätzlich: Vereinswahl mit Manifest, dynamisches Theme, Push über das Gateway |
| UMSETZUNG-B S12 | „Server-beschriebene Oberfläche (Stufe 4)“ mit Beispiel-Plugin entfällt; an ihre Stelle treten die festen Anzeigeblöcke für Integrationen (§ 4.4) |

### 9.1 Mehraufwand

Gegenüber einer reinen Lemminge-App geschätzt **+15–25 % bis zum Pilot**. Der Aufwand verteilt sich auf:
- Theme- und Begriffs-Schicht
- zweite Sprache
- Instanz-Manifest und Vereinswahl
- Admin-Bereich mit Vereinskonfiguration und Modulschaltern (§ 4.2, § 4.3)
- Push-Gateway und Link-Weiterleitung

Integrationen von außen (§ 4.4) können **nach** dem Pilot kommen. Die drei Anzeigestellen (Startseite, Termin, Menü) werden aber von Anfang an vorgesehen.

---

## 10. Offene Punkte

| # | Punkt | Vorschlag |
|---|---|---|
| P1 | Endgültiger Projektname | „clubforge“ als Arbeitstitel; vor Store-Veröffentlichung Markenrecherche (DPMA/EUIPO) |
| P2 | Domain | `clubforge.org` registrieren (frei am 2026-10-10) |
| P3 | GitHub-Organisation | `clubforge` (prüfen), Verwaltung durch den Verein |
| P4 | Apple-Gebührenbefreiung für Gemeinnützige | prüfen und ggf. beantragen; D-U-N-S-Nummer für den Verein beantragen |
| P5 | ~~Ausdruckssprache für ui-schema~~ | entfällt mit v0.3: keine Ausdruckssprache, feste Anzeigeblöcke (§ 4.4) |
| P6 | Instanz-Repo der Lemminge öffentlich? | Startwerte und Assets können öffentlich sein, Secrets nie; Vorstands-Unterlagen ggf. in ein privates Repo auslagern |
| P7 | White-Label-Build (bis v0.2 Stufe 6) | offen: wird entfernt oder bleibt reine Entwickleroption (Entscheidung des Projektverantwortlichen, § 4.5) |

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
| **Clubnest** | Nest: das Zuhause, in dem der Verein zusammenkommt | frei | frei | | mehrere kleine GitHub-Projekte gleichen Namens |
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
| 0.8 | 2026-12-22 | § 4 neu: Plugins (Manifest, abgeschottete Web-App, eigener Dienst) statt nur Integrationen von außen, [ADR 0004](../../adr/0004-plugin-system.md); SDK unter MIT |
| 0.7 | 2026-10-28 | § 5.3 und § 7.1 Stand der Desktop-App: Push-Gateway mit WebSocket-Zustellung, Verweis auf SPEC-desktop |
| 0.6 | 2026-10-15 | § 4.6 auf den Stand von 0.2.0: Konfiguration, Marke, Sportarten und Module erledigt; Integrationen, `pdfrender` aus demselben Image, Karten nur vom eigenen Server |
| 0.5 | 2026-10-15 | § 5.1 Manifest-Feld `maps` (Kartenkacheln vom eigenen Server) |
| 0.4 | 2026-10-15 | § 5.1 Manifest-Feld `attachments` (Object Storage eingerichtet) |
| 0.3 | 2026-10-15 | § 4 neu nach Vorgabe des Auftraggebers: eine App, ein zentrales Image, kein Fremdcode im Prozess oder in der App. Drei Wege: Konfiguration als synchronisierte Daten, Module im Image, Integrationen von außen (Webhooks, Dienstkonten, Erweiterungstabelle mit `aud_*`, feste Anzeigeblöcke). Server-Plugins, Web-Mini-Apps und Ausdruckssprache entfallen; White-Label offen (P7). Korrektur: Erweiterungstabelle nicht „nach Scope“ synchronisiert (ADR 0001 Befund 2). § 4.6 Stand der Umsetzung. Folgeänderungen in § 0, 1, 2, 3, 5.1, 5.4, 6, 7, 8, 9, 10 |
| 0.2 | 2026-10-10 | § 10.1 Namensvorschläge mit Domain-Prüfung |
| 0.1 | 2026-10-10 | Erster Entwurf: Produkt/Instanz, Konfiguration, de/en, Erweiterungsstufen, Vereinswahl in der App, Adapter, Push-Gateway und zentrale Dienste, Kosten für den Verein |
