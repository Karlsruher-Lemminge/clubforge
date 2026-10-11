# Lemmingbau – Spezifikation, Teil B: Zielarchitektur „local-first“

> Status: **Entwurf v0.3** · Stand: 2026-10-11 · Ergänzt [`SPEC.md`](SPEC.md)
>
> Mockup: <https://claude.ai/artifact/28gh3tr1qv4h3KuCK1R7nT>
>
> Plattform-Aspekte (eine gemeinsame App „clubforge“ für alle Vereine, Vereinswahl, Erweiterungen, Push-Gateway): [`SPEC-plattform.md`](SPEC-plattform.md)

## 0. Worum es geht

[`SPEC.md`](SPEC.md) beschreibt die **Variante A**: eine REST-API mit PWA, später verpackt mit Capacitor, Meilisearch für die Suche und Docker Compose für den Betrieb. Sie ist bewusst einfach.

Dieses Dokument beschreibt die **Variante B**. Sie ist besser für die Nutzer:innen und robuster im Betrieb, aber nicht größer dimensioniert: 300–400 Mitglieder bleiben wenig Last. „Besser“ heißt hier:

1. **Sofort und offline**: Die App arbeitet auf einer lokalen Datenbank im Gerät. Zusagen, Nachrichten und Kalender reagieren ohne Wartezeit und funktionieren auch an der Loipe in Kaltenbronn, in der Wechselzone oder im Keller des Hallenbads.
2. **Echte native Apps** für iOS und Android, nicht nur eine verpackte Web-App.
3. **Robuste Datenhaltung**: Jede Änderung wird als Ereignis festgehalten (Outbox), und die Datenbank lässt sich minutengenau wiederherstellen (PITR).
4. **Berechtigungen, die nachweisbar stimmen**: Sie werden in drei Schichten geprüft (Python, Datenbank, Sync), und automatische Tests vergleichen die Schichten miteinander.

**Unverändert gegenüber SPEC.md** bleiben die Fachlichkeit und alle Entscheidungen der Anforderungsrunde: §§ 1–6 (Ziel, Rollen, funktionale Anforderungen, Rechte- und Benachrichtigungs-Matrix, Datenmodell), § 9 (nicht-funktionale Anforderungen; die Offline-Anforderungen werden hier verschärft), § 10 (Datenschutz) und § 13 (Phasen, Pilot). **Ersetzt bzw. ergänzt** werden § 7 (API), § 8 (Integrationen), § 11 (Betrieb) und § 12 (Stack).

**Bewusst nicht Teil von Variante B**:
- Kubernetes bzw. k3s mit GitOps (Flux) und Vorschau-Umgebungen pro PR: Docker Compose bleibt.
- Rechteverwaltung über einen eigenen Dienst (OpenFGA, SpiceDB): Policy-Schicht und RLS reichen.

Beides wäre bei 400 Nutzer:innen Overkill.

---

## 1. Zielbild

```
   iOS / Android (Expo)        Web (Expo Router Web, PWA)
            └────────────┬────────────┘
        app/  (eine UI-Codebasis, React Native + NativeWind)
        packages/core (TS): Sync-Schema, Domänenlogik, Validierung (zod), i18n, API-Client
                         │
        Lokale SQLite im Gerät  ◀── PowerSync-Client-SDK (Sync, Upload-Queue, Live-Queries)
                         │  ▲
     Schreiben (Commands) │  │ Lesen/Sync (Buckets nach Sync-Regeln)
                         ▼  │
   FastAPI (Commands, Validierung, Serien-Logik, Plätze/Warteliste)   PowerSync Service
          │ eine Transaktion: Fachdaten + Outbox-Ereignis                  ▲ logische Replikation
          ▼                                                               │
   PostgreSQL 17 (ParadeDB-Image: pg_search BM25 + pgvector) ─────────────┘
     ├ RLS-Policies (zweite Verteidigungslinie)
     ├ domain_event (Outbox)
     └ WAL-G → S3 (PITR)
          │
   Worker (Procrastinate): Outbox-Verteiler → Benachrichtigungen, Timeline/Verlauf,
          Embeddings, Google-Kalender, easyVerein-Abgleich ↔ Zitadel-Provisionierung
   tusd (fortsetzbare Uploads) → S3 ← imgproxy (Bildgrößen, AVIF/WebP)
   Zitadel (Mitglieder vorab angelegt) · OpenTelemetry → OpenObserve · GlitchTip
```

---

## 2. Local-first mit PowerSync

### 2.1 Entscheidung

- **Sync-Engine: PowerSync** (Open Edition, selbst gehostet).
- **Begründung**: PowerSync repliziert aus Postgres (logische Replikation). **Schreibzugriffe laufen weiter über unser eigenes Backend**, das bleibt Python/FastAPI. Es gibt Client-SDKs für Web und React Native/Expo und SQLite im Client mit Live-Queries.
- **Zero** (Rocicorp) wurde verworfen, weil es Geschäftslogik in TypeScript-Mutatoren erwartet und damit schlechter zu einem Python-Backend passt.
- **Electric SQL** wurde verworfen, weil es nur liest und Schreiben und Offline-Queue selbst gebaut werden müssten.
- **Lizenz**: PowerSync Service unter FSL (wird nach 2 Jahren Apache 2.0), Client-SDKs unter Apache 2.0. Der Selbstbetrieb ist kostenlos.

### 2.2 So funktioniert es

1. **Lesen**: Der Client hält eine lokale SQLite-Datenbank. Die UI liest ausschließlich lokal über Live-Queries, die sich bei Änderungen selbst aktualisieren. Es gibt keine Ladezustände für bereits synchronisierte Daten.
2. **Sync**: Der PowerSync Service liest die Postgres-Änderungen aus dem WAL und verteilt sie nach **Sync-Regeln** (Buckets) an die berechtigten Geräte. Neue Nachrichten, geänderte Termine und Belegungszahlen kommen so in < 1 s an. Dafür ist **kein eigener WebSocket-Code** nötig, der Hub aus SPEC.md § 7.3 entfällt.
3. **Schreiben**: Eine Änderung landet sofort lokal (optimistisch) und in der **Upload-Queue** des SDKs. Der Connector schickt sie als **Command** an FastAPI (`POST /api/v1/commands/<name>`). FastAPI validiert, prüft Rechte, schreibt in Postgres, und das Ergebnis kommt per Sync zurück. Offline gesammelte Änderungen werden beim Wiederverbinden in Reihenfolge übertragen.
4. **Der Server entscheidet**: Wo es knapp wird, z. B. bei Plätzen, Warteliste oder Mitfahrplätzen, entscheidet ausschließlich der Server.
   - Der Client zeigt „Dabei – wird bestätigt …“.
   - Wandelt der Server die Zusage in „Warteliste Platz 2“ um, erscheint das per Sync mit einem Hinweis-Toast.
   - Lehnt der Server einen Command ab (z. B. Frist abgelaufen), wird die lokale Änderung zurückgenommen und der Grund angezeigt.
5. **IDs**: Der Client erzeugt UUIDv7-IDs für neue Nachrichten, Zusagen und Fahrten. Commands sind idempotent über die ID und einen `Idempotency-Key`.

### 2.3 Sync-Regeln (Buckets)

| Bucket | Inhalt | Parameter (pro Gerät) |
|---|---|---|
| `me` | eigenes Mitglied, Einstellungen, eigene Glocke (letzte 90 Tage), Push-Geräte | `member_id` aus dem Token |
| `directory` | alle aktiven Mitglieder: Name, Foto, Abteilungen, Rollen und **nur** die freigegebenen Profilfelder (über eine View) | – (alle Mitglieder) |
| `rudel_meta` | alle für mich sichtbaren Rudel (offene, auf Anfrage, eigene private) | Mitgliedschaften |
| `rudel_content:{rudel_id}` | Termine (−30 Tage … +12 Monate), Zusagen-Aggregate, Themen und Kanal mit Nachrichten der letzten 90 Tage, Umfragen, Neuigkeiten | pro Rudel, in dem ich Mitglied bin |
| `club_events` | vereinsweite Termine und Neuigkeiten | – |
| `my_occurrences` | Termine mit eigener Zusage, Verantwortung oder Einladung, inkl. Teilnehmerlisten und Event-Chat (90 Tage) | `member_id` |
| `my_rides` | Fahrten, an denen ich beteiligt bin, inkl. Fahrt-Chat | `member_id` |
| `my_dms` | Direktnachrichten, an denen ich beteiligt bin (letzte 12 Monate) | `member_id` |

- Älteres (z. B. Kanal-Nachrichten > 90 Tage) lädt der Client bei Bedarf über die REST-Lese-API nach (§ 4). Das hält die lokale Datenbank klein: Ziel < 50 MB pro Gerät.
- Die Regeln liegen versioniert in `infra/powersync/sync-rules.yaml`. Sie werden aus derselben Rechte-Definition abgeleitet wie `authz.py` und RLS und durch Contract-Tests abgesichert (§ 5.3).
- Authentifizierung gegenüber PowerSync: FastAPI stellt ein kurzlebiges JWT (5 min, `sub = member_id`) aus, das der Client per Token-Endpunkt erneuert. PowerSync prüft es über die JWKS-Schlüssel des Backends.

### 2.4 Offline-Anforderungen (verschärft gegenüber NF-OFF-01/02)

| ID | Anforderung |
|---|---|
| **NF-OFF-B1** | Ohne Netz bleiben **alle** synchronisierten Funktionen lesend nutzbar: Kalender (−30 Tage … +12 Monate meiner Rudel), Termin-Details, Teilnehmerlisten, Chats (90 Tage), Verzeichnis, Profil |
| **NF-OFF-B2** | Ohne Netz sind Zusagen, Nachrichten, Reaktionen, Mitfahrten anbieten und beitreten, Umfrage-Stimmen und Profiländerungen möglich. Sie werden mit „wartet auf Verbindung“ markiert und automatisch übertragen |
| **NF-OFF-B3** | Bilder werden bei Funkloch fortsetzbar hochgeladen (tus) und nach dem Upload in der Nachricht ersetzt |
| **NF-OFF-B4** | App-Start bis zur nutzbaren Startseite < 1 s aus lokalen Daten, auch offline |
| **NF-OFF-B5** | Die Suche funktioniert offline über die lokalen Daten (SQLite FTS5) und ergänzt online die Server-Treffer (§ 6) |

---

## 3. Native Apps und Web: Expo (React Native)

### 3.1 Entscheidung

- **Expo SDK mit Expo Router**, als **eine** UI-Codebasis für iOS, Android **und** Web (React Native Web).
- Styling mit **NativeWind** (Tailwind-Klassen, gleiche Design-Tokens wie in SPEC.md § 12.4), Komponenten nach dem Muster von **react-native-reusables** (shadcn-Stil).
- **Gemeinsamer Kern** `packages/core` (TypeScript): Sync-Schema, Domänen-Hilfen (Formatierung, Serien-Anzeige, Zusage-Status), zod-Schemas, i18n (`i18next`), generierter API-Client.
- **Warum nicht Capacitor**: Capacitor verpackt die Web-App. Listen mit tausenden Nachrichten, Gesten (Wischen zum Antworten), Tastatur-Verhalten, Teilen-Menü („In Lemmingbau teilen“), Widgets („Nächster Termin“) und Hintergrund-Sync sind nativ spürbar besser.
- **Warum nicht zwei getrennte UIs** (React Web + React Native): Das wäre doppelter UI-Aufwand für ein Freiwilligen-Team.

### 3.2 Risiko und Absicherung

Die Web-Variante über React Native Web ist am Desktop weniger „webby“: Textauswahl, Rechtsklick, Tastaturbedienung und Layouts mit mehreren Spalten brauchen Aufmerksamkeit. Absicherung:
- Ein **Spike in Phase 0b** (§ 9) prüft gezielt die Desktop-Kalenderansicht, das Chat-Layout mit Seitenleiste, Web Push über einen eigenen Service Worker und die Barrierefreiheit (Screenreader, Tastatur).
- **Ausweichweg**, falls der Spike scheitert: Das Web bekommt eine eigene React-DOM-Oberfläche auf demselben `packages/core` und derselben PowerSync-Web-SDK. Datenzugriff und Logik bleiben gleich, nur die Oberfläche wird doppelt gebaut.

### 3.3 Push

- **iOS und Android**: `expo-notifications`; der Versand läuft über das **zentrale Push-Gateway** des Projekts (SPEC-plattform § 7.1). Die Instanzen senden einheitlich Web Push mit Ende-zu-Ende-verschlüsseltem Inhalt, das Gateway setzt das auf APNs bzw. FCM um. Nicht über den Expo-Push-Dienst, damit kein weiterer US-Dienstleister in der Kette ist.
- **Web**: Web Push (VAPID) über einen eigenen Service Worker, wie in SPEC.md § 8.4.
- Inhalte minimal, Bündelung, Ruhezeiten: wie in SPEC.md F-NOT.

### 3.4 Store und Konten

- Apple Developer Program (99 $/Jahr) und Google Play Console (25 $ einmalig) laufen auf den Verein.
- Builds über **EAS Build** oder lokal bzw. in GitHub Actions mit `expo prebuild` und Fastlane (ohne EAS-Abo).
- **OTA-Updates** für JavaScript-Änderungen über `expo-updates` mit eigenem Update-Server oder EAS Update, damit nicht jede Korrektur durch die App-Store-Prüfung muss.
- **Sign in with Apple** in Zitadel aktivieren, weil die App Google-Login anbietet (App-Store-Richtlinie).

---

## 4. Backend: Commands, Outbox, RLS

### 4.1 API-Form (ersetzt SPEC.md § 7.2/7.3)

- **Schreiben**: `POST /api/v1/commands/{command}` mit typisierten Pydantic-Modellen, z. B.:
  - `commitment.set`, `occurrence.cancel`, `event.create`, `event.update` (mit `scope`), `event.preview_change`
  - `ride.offer`, `ride.join`
  - `message.send`, `message.edit`, `reaction.toggle`
  - `poll.vote`
  - `rudel.join`, `profile.set_field`

  Antwort: `202 Accepted` mit dem Ergebnis (z. B. `{status: "waitlist", position: 2}`) oder ein RFC-9457-Fehler.
- **Lesen über REST** nur für das, was nicht synchronisiert wird: ältere Nachrichten, Suche, Admin-Ansichten, Exporte, iCal, Datei-Downloads.
- **Echtzeit** über PowerSync. Ein eigener WebSocket wird nur noch für flüchtige Signale gebraucht („tippt gerade …“, optional, Phase 3+).

### 4.2 Transaktionale Outbox

- Jeder Command schreibt **in derselben Transaktion** wie die Fachdaten ein oder mehrere **Domain Events** in die Tabelle `domain_event`. Spalten: `id` UUIDv7, `type` (z. B. `OccurrenceCancelled`, `CommitmentChanged`, `WaitlistPromoted`, `MessagePosted`, `RideCancelled`, `MemberDeactivated` …), `aggregate_type`, `aggregate_id`, `actor_id`, `payload` (jsonb, versioniert), `occurred_at`.
- **Verteilung**:
  - Ein Dispatcher im Worker liest neue Ereignisse (`FOR UPDATE SKIP LOCKED`, angestoßen per `NOTIFY` und abgesichert durch Polling).
  - Er reicht sie an **Consumer** mit eigener **Watermark** weiter (Tabelle `event_consumer_offset`, Startwert explizit, siehe Hinweis unten).
  - Consumer:
    - `notifications`: Regeln aus SPEC.md § 5, Bündelung, Ruhezeiten, Digest-Sammlung
    - `history`: Änderungsverlauf je Event bzw. Termin und Audit-Log
    - `embeddings`: Vektoren für die semantische Suche
    - `gcal`: Google-Kalender-Abgleich
    - `zitadel`: Provisionierung, § 7
- **Nutzen**: eine einzige Quelle für alles, was „danach“ passiert. Nichts geht verloren, wenn der Worker ausfällt; Consumer lassen sich neu abspielen (z. B. eine Benachrichtigungsregel korrigieren und für die letzten 24 h nachholen). Ereignisse werden 13 Monate aufbewahrt und danach archiviert bzw. gelöscht (Datenschutz).
- **Hinweis Watermark**: Der Startwert eines neuen Consumers muss bewusst gesetzt werden („ab jetzt“ oder „von Anfang“). `NULL` und `0` dürfen nicht stillschweigend gleich behandelt werden, sonst spielt ein neuer Consumer die gesamte Historie ab und verschickt z. B. alte Benachrichtigungen erneut.

### 4.3 Benachrichtigungen ohne Novu

- **Novu** (selbst gehostet) wurde geprüft und **verworfen**. Es bringt MongoDB, Redis und mehrere Dienste mit, und dieser Betriebsaufwand übersteigt den Nutzen bei 400 Personen.
- Stattdessen: der Consumer `notifications` auf der Outbox mit einer tabellengesteuerten Regel-Matrix (SPEC.md § 5) und Kanal-Adaptern (APNs, FCM, Web Push, SMTP-Relay).
- Die **Glocke in der App** ist eine synchronisierte Tabelle (Bucket `me`). Sie funktioniert damit sofort, offline und ohne eigene Infrastruktur.

### 4.4 Row Level Security (zweite Verteidigungslinie)

- Alle fachlichen Tabellen haben **RLS-Policies**. FastAPI setzt pro Transaktion `SET LOCAL app.member_id = '…'` und verbindet sich mit einer Rolle **ohne** `BYPASSRLS`.
- Hilfs-SQL-Funktionen spiegeln die Regeln aus SPEC.md § 4, z. B. `lb_can_read_rudel(member_id, rudel_id)` und `lb_can_read_occurrence(…)`, und werden von RLS **und** von der Suche (§ 6) verwendet.
- Die Python-Policy-Schicht (`authz.py`) bleibt die **erste** Prüfung mit verständlichen Fehlermeldungen. RLS fängt Programmierfehler ab: Ein vergessener Filter führt zu „keine Zeilen“ statt zu einem Datenleck.
- **Ausnahmen** mit eigenen DB-Rollen: der Worker (braucht Lesezugriff über alle Mitglieder für Benachrichtigungen) und die Replikation für PowerSync (liest das WAL, RLS greift dort nicht, deshalb Contract-Tests nach § 5.3).

---

## 5. Qualitätssicherung (zusätzlich zu SPEC.md § 13.3)

### 5.1 Property-based Tests für Serien

Mit **Hypothesis** werden zufällige Regeln, Zeitzonen-Grenzen und Änderungsfolgen erzeugt. Geprüfte Invarianten:
- höchstens ein Termin pro Kalendertag und Serie;
- die Wandzeit bleibt über die Zeitumstellung konstant;
- `split` ergibt dieselbe Vereinigungsmenge wie vorher plus die geänderten Termine;
- Kürzen entfernt alle Termine nach dem neuen Ende und **keine** Abweichung überlebt;
- Materialisieren ist idempotent (zweimal ausführen = einmal);
- Termine mit Zusagen werden nie stillschweigend gelöscht, sondern abgesagt.

### 5.2 Nebenläufigkeit

Schwarm-Tests: 50 gleichzeitige Commands `commitment.set` auf einen Termin mit Limit 16, und Offline-Wiederholungen (dieselbe ID doppelt). Erwartet wird exakt das Limit, eine korrekte Wartelisten-Reihenfolge und keine Duplikate.

### 5.3 Contract-Tests der Berechtigungen

- Für einen generierten Testverein (Rudel aller Sichtbarkeiten, DMs, private Termine, ausgetretene Mitglieder) wird pro Mitglied berechnet:
  - (a) was `authz.py` erlaubt,
  - (b) was RLS liefert,
  - (c) was die PowerSync-Sync-Regeln an das Gerät schicken (über die PowerSync-Testwerkzeuge bzw. eine Auswertung der Bucket-Abfragen gegen die Testdatenbank),
  - (d) was die Suche liefert.
- **Alle vier Mengen müssen identisch sein.** Die Tests laufen in der CI bei jeder Änderung an Regeln oder Schema.

---

## 6. Suche: Postgres statt Meilisearch

### 6.1 Entscheidung

- **Server-Suche**: `pg_search` (ParadeDB, BM25 auf Tantivy) und `pgvector` direkt in Postgres. Das ParadeDB-Image bringt beides mit.
- **Begründung**: Berechtigungen werden **exakt per SQL** geprüft (Join bzw. RLS-Funktion), es gibt keinen Index, der hinterherhinkt, keine Neuindizierung bei Rechteänderungen und keinen zusätzlichen Dienst. Hybrid-Suche (Stichwörter und Bedeutung) ist von Anfang an möglich.
- **Lokale Suche** auf dem Gerät: SQLite FTS5 über die synchronisierten Daten liefert Treffer sofort beim Tippen, auch offline. Online kommen die Server-Treffer hinzu (ältere Nachrichten, andere Rudel-Inhalte, Dateien), zusammengeführt und ohne Dubletten.

### 6.2 Details

- BM25-Indizes auf Titel, Betreff, Text, Ort und Dateiname mit deutschem Stemmer, unscharfer Suche (Tippfehler, Editierdistanz 1–2 je nach Wortlänge) und Präfixsuche für das letzte Wort.
- Synonyme (Rad = Radsport = Soffi …) als Erweiterung der Anfrage im Backend, gepflegt über `search_synonym` (SPEC.md F-ADM-08).
- **Semantik**:
  - Embeddings über ein mehrsprachiges Modell, **lokal** in einem `text-embeddings-inference`-Container (CPU, kleines Modell wie `multilingual-e5-small`). Es werden keine Chatinhalte an Dritte geschickt.
  - Die Vektoren erzeugt der Outbox-Consumer `embeddings`.
  - Die Ergebnisse werden per Reciprocal Rank Fusion kombiniert.
  - Der Anteil der Semantik lässt sich abschalten.
- **Ausweichweg**: Erreicht `pg_search` die Ziele für Tippfehler und Suche beim Tippen nicht (gemessen im Spike, Ziel: p95 < 100 ms, „schwimen“ findet „Schwimmtraining“), wird für die Server-Suche Meilisearch wie in SPEC.md § 8.5 verwendet. Die lokale Suche bleibt in beiden Fällen.

---

## 7. Identität: easyVerein → Zitadel-Provisionierung

- Der easyVerein-Abgleich (SPEC.md § 8.2) **legt die Mitglieder vorab in Zitadel an** (Zitadel User API v2):
  - Benutzer mit bestätigter **Login-E-Mail**, d. h. der easyVerein-Adresse mit der höchsten Priorität;
  - Metadaten `easyverein_id` und `member_id`.
- **Austritt** (Status inaktiv) führt sofort zu `DeactivateUser` in Zitadel und widerruft alle Sitzungen. **Wiedereintritt** führt zu `ReactivateUser`.
- **Selbstregistrierung aus**: Wer nicht in easyVerein steht, kann sich gar nicht erst anmelden. Das ist eine klarere Botschaft als die Seite „Kein aktives Mitglied“. Die App-Prüfung aus SPEC.md F-AUTH-02 bleibt als zweite Prüfung bestehen.
- **Google-Login**:
  - Automatische Verknüpfung über die E-Mail, wenn das Google-Konto dieselbe Adresse hat. Das betrifft insbesondere die Workspace-Konten `@karlsruher-lemminge.de`, deren Adresse der Abgleich als Workspace-Adresse kennt.
  - Weicht die Adresse des Google-Kontos ab, meldet man sich einmal per Mail-Code an und verknüpft Google dann im Zitadel-Konto („Konto verknüpfen“).
- **Willkommens-Mail**: Neue Mitglieder bekommen eine Einladung mit Einmal-Link zum Einrichten (Passkey, Google, Passwort), versandt über das Workspace-Relay.
- **Änderung der E-Mail in easyVerein** aktualisiert die Login-E-Mail in Zitadel, als bestätigt markiert, weil easyVerein die führende Quelle ist. Die Person bekommt eine Info-Mail an die alte und die neue Adresse.
- **Schutzmechanismen** wie im Abgleich: Probelauf, Löschschutz (> 5 % Deaktivierungen → Abbruch), Konflikte nie automatisch auflösen, Admin-Bericht.

---

## 8. Medien: tus + imgproxy

- **Upload** über **tusd** (tus-Protokoll, fortsetzbar):
  - Speicherung direkt in S3.
  - Der Pre-Create-Hook fragt FastAPI nach der Berechtigung (Ziel-Unterhaltung bzw. -Event, Größe, Typ).
  - Der Post-Finish-Hook legt `file` an und stellt Prüfung bzw. Metadaten-Auslese ein.
  - Im Client: Expo bzw. Web mit `tus-js-client`. Uploads laufen im Hintergrund weiter und setzen nach einem Funkloch an derselben Stelle fort.
- **Auslieferung** über **imgproxy**:
  - Signierte URLs mit Größe und Format: AVIF bzw. WebP je nach Client, z. B. 64/128/512 px für Avatare und 480/1080/2048 px für Chat-Bilder.
  - EXIF wird entfernt; Ergebnisse werden in Caddy zwischengespeichert.
  - Die Signatur stellt FastAPI erst nach der Rechteprüfung aus, sie ist 1 h gültig.
- **Dateien** (PDF, GPX …): vorsignierte S3-URLs wie in SPEC.md § 8.7. PDF-Vorschauen erzeugt der Worker mit `pdftoppm` und liefert sie über imgproxy aus.
- **Strecken und Karten** (SPEC.md F-EVT-11, § 8.8): Die ausgewertete Strecke (`route`) wird wie andere Termindaten synchronisiert und ist damit offline verfügbar. Die Karte zeigt MapLibre (`maplibre-gl` im Web, `@maplibre/maplibre-react-native` in den Apps) mit denselben selbst gehosteten PMTiles.

---

## 9. Betrieb (ersetzt SPEC.md § 11.1–11.4)

### 9.1 Server und Dienste (Docker Compose)

- **VPS**: 8 vCPU / 16 GB RAM / 160 GB SSD, z. B. Hetzner CX42/CCX23, ca. 20–30 €/Monat.

| Dienst | Zweck | RAM (Richtwert) |
|---|---|---|
| `caddy` | TLS, Reverse Proxy, Cache für imgproxy | 50 MB |
| `api` | FastAPI (Commands, REST-Lesen, Token-Endpunkte) | 400 MB |
| `worker` | Procrastinate: Outbox-Verteiler, Benachrichtigungen, Abgleich, Embeddings-Aufträge | 400 MB |
| `postgres` | `paradedb/paradedb` (Postgres 17 + pg_search + pgvector), `wal_level=logical`, WAL-G | 2–3 GB |
| `powersync` | PowerSync Service (Bucket-Speicher in Postgres) | 1 GB |
| `zitadel` | Login | 500 MB |
| `tusd` | fortsetzbare Uploads | 100 MB |
| `imgproxy` | Bildgrößen | 300 MB |
| `embeddings` | `text-embeddings-inference` (CPU), optional ab Phase 3 | 1 GB |
| `otel-collector` + `openobserve` | Traces, Logs, Metriken | 1 GB |
| `glitchtip` | Fehler-Tracking für App, Web und Backend (Sentry-SDK-kompatibel) | 500 MB |

### 9.2 Backups mit Point-in-Time-Recovery

- **WAL-G** im Postgres-Container:
  - kontinuierliche WAL-Archivierung nach S3 (separater Backup-Bucket, verschlüsselt);
  - Basis-Backup nächtlich, aufbewahrt 30 Tage.
- **Wiederherstellung auf eine beliebige Minute** der letzten 30 Tage, z. B. „vor dem fehlerhaften Abgleich um 14:03“. Restore-Übung vierteljährlich auf Staging (Protokoll in `docs/ops/restore-log.md`).
- **Zusätzlich** einmal pro Woche `pg_dump` als zweites, unabhängiges Format.
- **PowerSync-Bucket-Speicher** wird nicht gesichert, er wird aus Postgres neu aufgebaut. Nach einem Restore müssen die Clients neu synchronisieren; das passiert automatisch über die Erkennung durch die Sync-Version.

### 9.3 Beobachtbarkeit

- **OpenTelemetry** von Ende zu Ende:
  - Expo- bzw. Web-Client mit Fehlern und Performance über das Sentry-SDK nach GlitchTip;
  - API-Aufrufe mit `traceparent`;
  - FastAPI, SQLAlchemy und Worker-Jobs über die OTel-Instrumentierung;
  - Collector → **OpenObserve** (ein Container, Speicher in S3, AGPL).
- Damit lässt sich verfolgen: „Jana tippt auf Zusagen am iPhone → Command → Transaktion → Outbox → Push an Tobi“.
- **Dashboards**: Länge der Upload-Queue und Sync-Rückstand (PowerSync-Metriken), Rückstand der Outbox-Consumer, Push-Fehlerquote, Abgleich-Heartbeat, Backup-Alter.
- **Alarme** per Mail an die Admins; externer Uptime-Check wie in SPEC.md § 11.4.
- **Datenschutz**: Telemetrie ohne Inhalte (keine Nachrichtentexte, keine Namen); Mitglieds-IDs sind pseudonymisiert; Aufbewahrung 14 Tage.

### 9.4 Deployment

- Unverändert Compose mit GHCR-Images und Deployment per Release-Tag (SPEC.md § 11.2). Dazu kommen Sync-Regeln und Zitadel-Konfiguration als Dateien im Repo.
- **App-Releases**: Store-Builds über GitHub Actions; JavaScript-Korrekturen per OTA-Update.
- **Schema-Änderungen** nach dem Expand-Contract-Muster, weil alte App-Versionen im Feld noch alte Spalten bzw. Sync-Schemata erwarten. Das Sync-Schema ist versioniert, und der Client fordert bei Bedarf ein Update an („Bitte App aktualisieren“).

---

## 10. Stack (ersetzt SPEC.md § 12.2)

| Bereich | Variante B |
|---|---|
| Client | **Expo SDK + Expo Router** (iOS, Android, Web), **NativeWind**, react-native-reusables, `react-hook-form` + `zod`, `i18next`, `date-fns` + `@date-fns/tz`, FlashList für lange Listen |
| Lokale Daten | **PowerSync-Client-SDK** (React Native: `@powersync/react-native` mit OP-SQLite; Web: `@powersync/web` mit wa-sqlite/OPFS), Live-Queries, FTS5 |
| Gemeinsamer Kern | `packages/core` (TS): Sync-Schema, zod-Schemas, Formatierung, generierter Client für Commands und REST |
| Backend | **Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic**, Procrastinate |
| Datenbank | **PostgreSQL 17 (ParadeDB-Image)**: pg_search, pgvector, RLS, logische Replikation, WAL-G |
| Sync | **PowerSync Service** (selbst gehostet), Bucket-Speicher in Postgres |
| Login | **Zitadel** mit Provisionierung aus easyVerein; Google und Apple als IdP |
| Medien | **tusd**, **imgproxy**, S3 (Hetzner Object Storage) |
| Benachrichtigungen | eigener Outbox-Consumer; APNs/FCM direkt, Web Push (VAPID), SMTP-Relay von Google Workspace |
| Beobachtbarkeit | OpenTelemetry, OpenObserve, GlitchTip |
| Tests | pytest, **Hypothesis**, testcontainers; Jest/Vitest für `packages/core`; **Maestro** (native E2E) und Playwright (Web-E2E) |
| Betrieb | Docker Compose, Caddy, GitHub Actions → GHCR, EAS bzw. Fastlane für Store-Builds |

**Repo-Layout (Monorepo mit pnpm-Workspaces und uv)**:

```
lemmingbau/
├─ apps/mobile/          # Expo-App (iOS, Android, Web) – app/ = Expo-Router-Routen
├─ packages/core/        # Sync-Schema, Domänen-Hilfen, zod, i18n, API-Client
├─ backend/              # FastAPI, Worker, Alembic, authz.py, recurrence.py, outbox/
├─ infra/                # compose.yaml, Caddyfile, powersync/sync-rules.yaml, zitadel/, walg/, otel/
└─ docs/                 # SPEC.md, SPEC-v2-architektur.md, mockup/, adr/, ops/
```

---

## 11. Phasen (Anpassung von SPEC.md § 13.1)

| Phase | Variante B: was sich ändert |
|---|---|
| **0 – Spec & Mockup** | unverändert |
| **0b – Spike (2–3 Wochen)** | **neu**. Prototyp mit Expo-App (iOS, Android, Web), Zitadel-Login, PowerSync mit zwei Tabellen (Termine und Zusagen) und einem Chat; Commands über FastAPI; Offline-Test (Flugmodus); Web-Desktop-Kalender; Web Push; Suche mit `pg_search` („schwimen“). **Go/No-go-Kriterien**: Sync < 1 s, Offline-Zusage funktioniert, die Web-Desktop-Ansicht ist akzeptabel, die Sync-Regeln lassen sich mit Contract-Tests abbilden, das Team traut sich Expo zu. **Bei No-go** gilt Variante A (SPEC.md) mit B-Vorbereitung (§ 13.2); Outbox, PITR, Zitadel-Provisionierung, imgproxy und OpenTelemetry übernimmt sie trotzdem (siehe § 12) |
| **1 – Fundament** | zusätzlich: Outbox mit Dispatcher, RLS-Grundgerüst, PowerSync-Dienst, WAL-G, OTel; Zitadel-Provisionierung statt Prüfung nach dem Login |
| **2 – Pilot-Kern** | Funktionsumfang wie SPEC.md. Der Pilot läuft **direkt mit den nativen Apps** (TestFlight bzw. interner Test in Google Play) plus Web |
| **3 – Ausbau** | wie SPEC.md, dazu semantische Suche (Embeddings) und das Widget „Nächster Termin“ |
| **4 – Umstieg** | Veröffentlichung in den Stores vor dem Umstieg des ganzen Vereins |
| **5 – Später** | Anwesenheit, öffentlicher Kalender; die Capacitor-Phase entfällt |

**Aufwand**: Variante B kostet geschätzt **30–50 % mehr Entwicklungszeit** bis zum Pilot, vor allem wegen Sync-Regeln, Commands und Store-Builds. Danach ist sie in Pflege und Erweiterung nicht teurer, weil Echtzeit, Offline und native Apps nicht nachgerüstet werden müssen.

---

## 12. Was in jedem Fall übernommen wird (auch bei Variante A)

Diese Punkte haben ein gutes Verhältnis von Nutzen zu Komplexität und sollen in SPEC.md einfließen, unabhängig von der Local-first-Entscheidung:

| Punkt | Wirkung | Mehraufwand |
|---|---|---|
| Transaktionale Outbox (§ 4.2) | Benachrichtigungen, Verlauf, Suche und Kalender aus einer Quelle; nichts geht verloren | gering |
| WAL-G mit PITR (§ 9.2) | kein Datenverlust zwischen zwei Backups | gering |
| Zitadel-Provisionierung (§ 7) | Wer kein Mitglied ist, kommt gar nicht erst durch den Login; Austritt sperrt sofort | mittel |
| imgproxy (+ optional tus) (§ 8) | schnellere, kleinere Bilder; fortsetzbare Uploads | gering |
| OpenTelemetry + GlitchTip (§ 9.3) | Fehler auf Mitglieder-Handys werden nachvollziehbar | gering |
| Hypothesis-Tests für Serien (§ 5.1) | Randfälle der Serien systematisch abgesichert | gering |
| RLS als zweite Linie (§ 4.4) | Programmierfehler führen nicht zu Datenlecks | mittel |

---

## 13. Umstiegspfad: erst A, später B

### 13.1 Geht das?

Ja. Der Wechsel besteht aus zwei **unabhängigen** Umbauten:
- vom Laden per REST auf lokale Daten (local-first);
- von der PWA mit Capacitor-Hülle auf native Apps mit Expo.

Das Backend, also der fachlich wertvollere Teil, bleibt weitgehend erhalten.

| Bereich | Was beim Wechsel passiert | Aufwand |
|---|---|---|
| Backend-Fachlogik (Datenmodell, `authz.py`, `recurrence.py`, Benachrichtigungen, easyVerein, Zitadel) | bleibt fast vollständig | gering |
| Outbox, PITR, Zitadel-Provisionierung, imgproxy, OpenTelemetry | werden nach § 12 ohnehin schon in A gebaut | keiner |
| Schreibzugriffe | REST-Endpunkte werden zu Commands (§ 4.1); trivial, wenn A sie schon so schneidet | gering bis mittel |
| **Datenzugriff in der App** | statt TanStack-Query-Abfragen Live-Queries auf der lokalen SQLite; der eigene WebSocket-Hub entfällt; **jeder Bildschirm ist betroffen** | **hoch** |
| **Native Apps** | Die Capacitor-Hülle wird durch Expo ersetzt, die Oberfläche in React Native neu gebaut; Logik und Hooks lassen sich teilweise übernehmen | **hoch** |
| Server-Suche | Meilisearch kann bleiben; `pg_search` ist optional | optional |
| Sync-Regeln und Contract-Tests | neu (§ 2.3, § 5.3) | mittel |
| Übergangsbetrieb | alte und neue App-Versionen parallel, Schema nach dem Expand-Contract-Muster, Pilot-Nutzer:innen erleben den Wechsel mit | mittel |

**Gesamtbild**: „Erst A, dann B“ kostet insgesamt **mehr** als „gleich B“, vor allem weil die Oberfläche zweimal entsteht und die Datenzugriffe aller Bildschirme umgebaut werden. Dafür kommt A schneller zum Pilot und mit weniger Risiko. Sinnvoll ist der Weg, wenn der Spike in Phase 0b scheitert oder anfangs zu wenige Leute für Expo bzw. React Native da sind.

### 13.2 Variante A mit B-Vorbereitung (verbindlich, falls A gebaut wird)

Diese Regeln kosten in A wenig, machen den späteren Wechsel aber deutlich billiger:

1. **Schreibzugriffe als Commands schneiden**, also `POST /api/v1/commands/{name}` statt beliebiger PATCH-Kombinationen. Die App erzeugt UUIDv7-IDs selbst; jeder Command ist idempotent (`Idempotency-Key`).
2. **Plätze und Warteliste entscheidet nur der Server.** Die App zeigt einen Zustand „wird bestätigt“; Antworten wie „Warteliste Platz 2“ werden sauber zurückgespielt. Das ist in A und B dasselbe Bedienkonzept.
3. **Outbox von Anfang an** (§ 4.2) statt direkt eingestellter Jobs.
4. **Rechte zusätzlich als SQL-Funktionen bzw. RLS** (§ 4.4), nicht nur in Python. Dieselben Funktionen braucht später das Ableiten der Sync-Regeln.
5. **Datenzugriff in der App kapseln**: Bildschirme verwenden ausschließlich Domänen-Hooks aus `packages/core` bzw. `src/data/`, z. B. `useOccurrences()`, `useConversationMessages()` oder `useSetCommitment()`, nie TanStack Query oder `fetch` direkt. Beim Wechsel wird die Implementierung der Hooks getauscht, nicht die Bildschirme.
6. **Gemeinsamen Kern früh herauslösen**: zod-Schemas, Formatierung, Serien-Anzeige, i18n-Texte und der generierte API-Client kommen in ein eigenes Paket `packages/core`, das auch eine Expo-App nutzen kann.
7. **Das Datenmodell sync-tauglich halten**:
   - UUID-Primärschlüssel;
   - `updated_at` überall;
   - Weichlöschen (`deleted_at`) statt hartem Löschen bei synchronisierbaren Tabellen;
   - keine Logik, die nur in Datenbank-Triggern steckt und die die App kennen müsste;
   - `wal_level=logical` schon in A aktivieren.
8. **Nicht in Capacitor investieren.** Solange B eine Option ist, bleibt A eine reine PWA. Native Apps entstehen gleich mit Expo und nicht über eine Capacitor-Zwischenstufe.
9. **Komponenten nach dem shadcn-Muster** mit denselben Design-Tokens (CSS-Variablen bzw. Tailwind-Konfiguration) bauen, die NativeWind später übernehmen kann.

### 13.3 Empfohlene Reihenfolge, falls A zuerst kommt

| Schritt | Inhalt | Ergebnis |
|---|---|---|
| A | PWA mit REST, alle Regeln aus § 13.2 | Pilot und Umstieg des Vereins |
| A → A+ | Das **PowerSync-Web-SDK** kommt in die bestehende React-Web-App; nur die Domänen-Hooks werden umgestellt, die Oberfläche bleibt | Die Web-App wird sofort und offline nutzbar, ohne neue Oberfläche |
| A+ → B | **Expo-App** für iOS und Android auf `packages/core` und PowerSync-React-Native; Web bleibt die React-DOM-Oberfläche (Ausweichweg nach § 3.2) oder zieht später auf Expo Web um | echte Store-Apps |

Jeder Schritt bringt für sich einen Nutzen und lässt sich einzeln entscheiden.

---

## 14. Offene Entscheidungen zu Variante B

| # | Entscheidung | Empfehlung |
|---|---|---|
| B1 | Variante A oder B | **B**, abgesichert durch den Spike in Phase 0b mit festen Go/No-go-Kriterien; bei No-go A mit B-Vorbereitung (§ 13.2) |
| B2 | Eine UI-Codebasis (Expo Web) oder eigene Web-Oberfläche | eine Codebasis; Ausweichweg nach § 3.2 |
| B3 | Server-Suche `pg_search` oder Meilisearch | `pg_search` mit Messung im Spike; Meilisearch als Ausweichweg |
| B4 | EAS (Expo-Cloud-Builds, kostenpflichtig ab gewisser Nutzung) oder eigene Builds in GitHub Actions | anfangs EAS Free bzw. Starter, später bei Bedarf eigene Builds |
| B5 | Wer betreut die Store-Konten (Apple und Google, Zugang des Vereins, 2 Personen) | Vorstand benennen |

---

## 15. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.3 | 2026-10-11 | Strecken und Karten in Variante B (MapLibre, PMTiles); Tabelle in § 13.4 vereinfacht |
| 0.1 | 2026-10-08 | Erster Entwurf Variante B (local-first mit PowerSync, Expo, Outbox, RLS, pg_search/pgvector, Zitadel-Provisionierung, tus/imgproxy, WAL-G/PITR, OpenTelemetry); ohne k3s/GitOps und ReBAC |
