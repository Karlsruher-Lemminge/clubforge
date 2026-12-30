# clubforge – Spezifikation, Teil B: Zielarchitektur „local-first“

> Status: **Entwurf v0.12** · Stand: 2026-10-24 · Ergänzt [`SPEC.md`](SPEC.md)
>
> Plattform-Aspekte (eine gemeinsame App „clubforge“ für alle Vereine, Vereinswahl, Erweiterungen, Push-Gateway): [`SPEC-plattform.md`](SPEC-plattform.md)
>
> Umsetzungsplan mit Spike-Aufgaben und Reihenfolge: [`UMSETZUNG-B.md`](UMSETZUNG-B.md)

## 0. Worum es geht

[`SPEC.md`](SPEC.md) beschreibt die **Variante A**: eine REST-API mit PWA, später verpackt mit Capacitor, Meilisearch für die Suche und Docker Compose für den Betrieb. Sie ist bewusst einfach.

Dieses Dokument beschreibt die **Variante B**. Sie ist besser für die Nutzer:innen und robuster im Betrieb, aber nicht größer dimensioniert: 300–400 Mitglieder bleiben wenig Last. „Besser“ heißt hier:

1. **Sofort und offline**: Die App arbeitet auf einer lokalen Datenbank im Gerät. Zusagen, Nachrichten und Kalender reagieren ohne Wartezeit und funktionieren auch an der Loipe in Waldau, in der Wechselzone oder im Keller des Hallenbads.
2. **Echte native Apps** für iOS und Android, nicht nur eine verpackte Web-App.
3. **Robuste Datenhaltung**: Jede Änderung wird als Ereignis festgehalten (Outbox), und die Datenbank lässt sich minutengenau wiederherstellen (PITR).
4. **Berechtigungen, die nachweisbar stimmen**: Sie werden in drei Schichten geprüft (Python, Datenbank, Sync), und automatische Tests vergleichen die Schichten miteinander.

**Unverändert gegenüber SPEC.md** bleiben die Fachlichkeit und alle Entscheidungen der Anforderungsrunde: §§ 1–5 (Ziel, Rollen, funktionale Anforderungen, Rechte- und Benachrichtigungs-Matrix), § 6 (Datenmodell; **ergänzt** um Zielgruppen-Spalten, `in_window`, `occurrence_stats`, `poll_result`, `moderation_state` nach § 2.3, `command_log` nach § 2.5 und Sitzungsfelder nach § 3.5), § 9 (nicht-funktionale Anforderungen; die Offline-Anforderungen werden hier verschärft), § 10 (Datenschutz) und § 13 (Phasen, Pilot). **Ersetzt bzw. ergänzt** werden § 7 (API), § 8 (Integrationen; der Login-Ablauf aus § 8.1 wird durch § 3.5 ergänzt), § 11 (Betrieb) und § 12 (Stack). Wo SPEC.md von PWA-Installation spricht (F-AUTH-04 AK4, F-AUTH-05, NF-COMP-01), gilt in B § 3.8.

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
   Zitadel (Mitglieder vorab angelegt) · OpenTelemetry → OpenObserve
```

---

## 2. Local-first mit PowerSync

### 2.1 Entscheidung

- **Sync-Engine: PowerSync** (Open Edition, selbst gehostet).
- **Begründung**: PowerSync repliziert aus Postgres (logische Replikation). **Schreibzugriffe laufen weiter über unser eigenes Backend**, das bleibt Python/FastAPI. Es gibt Client-SDKs für Web und React Native/Expo und SQLite im Client mit Live-Queries.
- **Zero** (Rocicorp) wurde verworfen, weil es Geschäftslogik in TypeScript-Mutatoren erwartet und damit schlechter zu einem Python-Backend passt.
- **Electric SQL** wurde verworfen, weil es nur liest und Schreiben und Offline-Queue selbst gebaut werden müssten.
- **Lizenz**: PowerSync Service 1.27.2 unter FSL-1.1-ALv2 (wird nach 2 Jahren Apache 2.0; `main` steht seit 2026 unter Apache 2.0), Client-SDKs unter Apache 2.0. Der Selbstbetrieb ist kostenlos.

### 2.2 So funktioniert es

1. **Lesen**: Der Client hält eine lokale SQLite-Datenbank. Die UI liest ausschließlich lokal über Live-Queries, die sich bei Änderungen selbst aktualisieren. Es gibt keine Ladezustände für bereits synchronisierte Daten.
2. **Sync**: Der PowerSync Service liest die Postgres-Änderungen aus dem WAL und verteilt sie nach **Sync-Regeln** (Buckets) an die berechtigten Geräte. Neue Nachrichten, geänderte Termine und Belegungszahlen kommen so in < 1 s an. Dafür ist **kein eigener WebSocket-Code** nötig, der Hub aus SPEC.md § 7.3 entfällt.
3. **Schreiben**: Eine Änderung landet sofort lokal (optimistisch) und in der **Upload-Queue** des SDKs. Der Connector schickt sie als **Command** an FastAPI (`POST /api/v1/commands/<name>`). FastAPI validiert, prüft Rechte, schreibt in Postgres, und das Ergebnis kommt per Sync zurück. Offline gesammelte Änderungen werden beim Wiederverbinden in Reihenfolge übertragen. Details: § 2.5.
4. **Der Server entscheidet**: Wo es knapp wird, z. B. bei Plätzen, Warteliste oder Mitfahrplätzen, entscheidet ausschließlich der Server.
   - Der Client zeigt „Dabei – wird bestätigt …“.
   - Wandelt der Server die Zusage in „Warteliste Platz 2“ um, erscheint das per Sync mit einem Hinweis-Toast.
   - Lehnt der Server einen Command ab (z. B. Frist abgelaufen), wird die lokale Änderung zurückgenommen und der Grund angezeigt.
5. **IDs**: Der Client erzeugt UUIDv7-IDs für neue Nachrichten, Zusagen und Fahrten. Commands sind idempotent über die ID und einen `Idempotency-Key`.

### 2.3 Sync-Regeln (Buckets)

| Bucket | Inhalt | Parameter (pro Gerät) |
|---|---|---|
| `me` | eigenes Mitglied mit allen eigenen Profilfeldern, Einstellungen (`notification_pref`), eigene Glocke (90 Tage), eigene Zeilen aus `conversation_participant` (Lesestand, Benachrichtigungsstufe, archiviert), `rudel_membership`, `rudel_join_request`, `member_block`, eigene Meldungen (`report`: Ziel, Grund, Status, **ohne** Entscheidungsdetails), eigene aktive Sanktionen (`member_sanction`: Art, Rudel, bis, Grund), `rules_acceptance`, eigene Umfrage-Stimmen, eigene Mitfahrten (`ride_passenger`) | `member_id` aus dem Token |
| `club` | Abteilungen, Vereinsrollen (alle mit Name und Beschreibung; wer eine nicht im Profil sichtbare hat, nur an die Person selbst), Vereinsorte, aktuelle Version der Verhaltensregeln, Systemhinweis, Verzeichnis aller aktiven Mitglieder (Projektion `sync_member_public`: Name, Foto, Abteilungen, Rollen und **nur** die für `alle Mitglieder` freigegebenen Profilfelder), Kopfdaten aller offenen und „auf Anfrage“-Rudel inkl. Mitgliederzahl, vereinsweite Termine (Fenster s. u.) mit Strecken, Mitfahrten und Event-Chat, vereinsweite Neuigkeiten | – (alle aktiven Mitglieder) |
| `rudel:{rudel_id}` | Rudel-Kopf (auch privat), Mitgliederliste, Capabilities, Kanal und Themen mit Nachrichten (90 Tage) inkl. Reaktionen, Erwähnungen, Anhang-Metadaten und Pins, Termine des Rudels (Fenster s. u.) mit Strecken, Zusagen (sofern die Teilnehmerliste für alle sichtbar ist, F-RSVP-02), Mitfahrten und Event-Chat, Umfragen mit Ergebnis-Aggregaten, Neuigkeiten an das Rudel, Profilfelder mit Freigabe `nur meine Rudel` der Rudel-Mitglieder (Projektion `sync_member_rudel_field`) | pro Rudel, in dem ich Mitglied bin |
| `occurrence:{occurrence_id}` | Termine, die ich nicht über `club` oder `rudel` bekomme: private Termine (eingeladen oder verantwortlich), Termine, deren Sichtbarkeit nach meiner Zusage eingeschränkt wurde (F-EVT-07 AK3), Termine mit eingeschränkter Teilnehmerliste, für die ich verantwortlich bin (dann inkl. Teilnehmerliste), Termine, zu denen ich fahre oder mitfahre (wie mit einer Zusage); jeweils mit Strecken, Mitfahrten und Event-Chat. Mitfahrende einer Fahrt gehen wie Zusagen nur dorthin, wo die Teilnehmerliste sichtbar ist, dazu an die Person, die fährt; die Belegung steht als Zahl auf der Fahrt | pro Termin aus `occurrence_access(member_id)` |
| `ride` (Fahrt-Chat) | Fahrt-Chats der Fahrten, bei denen ich Fahrer:in oder Mitfahrer:in bin oder war: Die Unterhaltung trägt in `participant_ids` alle, die je dabei waren, jede Nachricht die Beteiligten beim Schreiben. Wer aussteigt, behält die bisherigen Nachrichten und bekommt keine neuen (F-RIDE-04 AK2) | pro Person (`participant_ids`, wie Direktnachrichten), nicht pro Fahrt |
| `dm:{conversation_id}` | Direktnachrichten (12 Monate) mit Reaktionen und Anhang-Metadaten | pro Unterhaltung, an der ich aktuell beteiligt bin |

**Bewusst nicht synchronisiert** (nur online über die REST-Lese-API, § 4.1):
- Inhalte offener Rudel, in denen ich **nicht** Mitglied bin (Vorschau nach F-RUD-03). Sonst bekäme jedes Gerät fast den ganzen Verein.
- Ältere Nachrichten außerhalb des Fensters, Unterhaltungen nach dem Verlassen (F-RIDE-04 AK2, Gruppen-DM verlassen): bisherige Nachrichten bleiben online lesbar.
- Die **Meldungs-Warteschlange** und Prüfansicht (F-CHAT-08 AK5, F-ADM-06): Sie enthält die meldende Person und Kontext, der sonst nicht sichtbar wäre. Moderation geht nur online.
- Admin-Ansichten, Audit-Log, Änderungsverlauf, Exporte, iCal-Token, Push-Geräte, Sitzungen.

**Grenzen von PowerSync und wie wir damit umgehen** (*Sync Streams*, `edition: 3`, Entscheidung B8; im Spike gemessen):
- **Bucket-Schlüssel auf der Zeile**: Sync Streams erlauben zwar Unterabfragen, CTEs und `INNER JOIN`, aber jede Unterabfrage über eine Elterntabelle erzeugt einen Bucket **pro Elternzeile**. Im Spike lieferte „Zusagen zu Terminen in meinen Rudeln“ so einen Bucket pro Termin; ab rund 200 Terminen pro Person reißt das Limit von 1.000 Parameter-Ergebnissen (`PSYNC_S2305`). Deshalb tragen synchronisierte Tabellen **Zielgruppen-Spalten**:
  - `aud_club` (bool) – Vereinstermine, ein gemeinsamer Bucket,
  - `aud_rudel` (JSON-Array der Rudel-IDs) – Filter `aud_rudel && (SELECT rudel_id FROM rudel_membership WHERE member_id = auth.user_id())`, ein Bucket pro eigenem Rudel; ein Termin für mehrere Rudel (F-EVT-07 AK2) erscheint so in allen Rudel-Buckets,
  - `aud_members` (JSON-Array) – Eingeladene und Verantwortliche, Filter `auth.user_id() IN aud_members`, ein Bucket pro Person,
  - `aud_always` (JSON-Array) – Personen mit eigener Zusage; ohne Zeitfenster (F-EVT-07 AK3).
  Die Spalten stehen auf `event`, `occurrence`, `occurrence_stats` und `commitment`; bei Zusagen hängen sie zusätzlich an der Sichtbarkeit der Teilnehmerliste (F-RSVP-02). Kind-Tabellen ohne eigene Zielgruppe (z. B. `message_reaction`) bekommen den Schlüssel der Elternzeile (`conversation_id`) und deren `in_window`. Gemessen im Spike: 12–57 Buckets pro Person (400 Mitglieder, 100 Rudel, 185 Events, 8.457 Termine).
- Die Zielgruppen-Spalten pflegen **Trigger in Postgres** (SECURITY DEFINER, eine Migration, eine Funktion pro Ebene: Event, Termin), damit jeder Schreibweg sie aktualisiert – Commands, Admin-Werkzeuge, Generator und Migrationen. Sie schreiben nur geänderte Zeilen (`IS DISTINCT FROM`), um unnötige Replikation zu vermeiden. Die Contract-Tests (§ 5.3) prüfen, dass das Ergebnis mit `authz.py` übereinstimmt.
- **Zielgruppen-Spalten verlassen nie den Server**: Die Datenabfragen nennen ihre Spalten explizit statt `SELECT *`; `aud_always` würde sonst z. B. eine nur für Verantwortliche sichtbare Teilnehmerliste verraten.
- **Zeitstempel**: `timestamp_max_precision: milliseconds`, damit synchronisierte Zeitstempel das Format von `toISOString()` haben und sich lokal als Text vergleichen lassen.
- **Keine Zeitfenster mit `now()`**: Ein Worker-Job setzt nächtlich bzw. bei Änderung die Spalte `in_window` (Termine −30 Tage … +12 Monate, Nachrichten 90 Tage, DMs 12 Monate). Die Regeln filtern auf `in_window = true`.
- **Eine Spalte `id` pro Zeile**: Tabellen mit zusammengesetztem Schlüssel (`commitment`, `rudel_membership`, `message_reaction`, `poll_vote` …) liefern in der Datenabfrage eine berechnete `id` (z. B. `occurrence_id || ':' || member_id`).
- **Zusammengefasste Zahlen statt Rohdaten**, wo Rohdaten nicht sichtbar sein dürfen: `occurrence_stats` (dabei, vielleicht, Warteliste, belegte Plätze) und `poll_result` (bei anonymen Umfragen). Beide pflegt der Server transaktional.
- **Moderation**: `message.moderation_state` (`none`/`under_review`/`removed`) wird mit der Nachricht synchronisiert. Bei `removed` leert der Server den Inhalt, bevor er synchronisiert wird. Das persönliche Zuklappen nach eigener Meldung bzw. Blockade leitet die App aus `me` ab.
- **Strecken** (`route`) erben die Zielgruppe ihres Anhangs. Linie und Profil (≤ 1.000 bzw. 500 Punkte) sind klein genug für den Sync. Kartenkacheln werden nicht synchronisiert; offline zeigt die Strecken-Karte die Linie ohne Hintergrund.
- **Dateien**: Nur Metadaten (`file`, `attachment`) werden synchronisiert. Bilder lädt die App über imgproxy und hält sie in einem Cache, Dateien erst beim Öffnen.

**Lokales Schema**: Das Client-Schema (`packages/core/src/schema.ts`) spiegelt die synchronisierten Spalten. PowerSync speichert Zeilen intern als JSON und legt das Schema als Views darüber. Zusätzliche Spalten vom Server sind deshalb unschädlich und werden erst mit einem App-Update sichtbar (Grundlage für § 9.5). Dazu kommen **lokale Tabellen**, die nie synchronisiert werden: `command_queue` (§ 2.5), `command_result`, `draft` (Entwürfe, F-CHAT-03 AK11), `recent_search` (F-SRCH-01 AK7), `ui_pref` (Filter, Ansicht). Volltextsuche lokal über FTS5-Tabellen auf Nachrichten, Terminen, Themen und Mitgliedern.

- Die Regeln liegen versioniert in `deploy/powersync/sync-config.yaml` (Repo-Aufteilung nach SPEC-plattform § 8). Sie werden aus derselben Rechte-Definition abgeleitet wie `authz.py` und RLS und durch Contract-Tests abgesichert (§ 5.3).
- **Größe**: Ziel < 50 MB pro Gerät bei 400 Mitgliedern, 100 Rudeln und 100.000 Nachrichten im Jahr. Der Spike misst das mit generierten Daten.
- Authentifizierung gegenüber PowerSync: mit dem Access-Token aus § 3.5 (5 min, `sub = member_id`, Zielgruppe `powersync`). PowerSync prüft es über die JWKS-Schlüssel des Backends.

### 2.4 Offline-Anforderungen (verschärft gegenüber NF-OFF-01/02)

| ID | Anforderung |
|---|---|
| **NF-OFF-B1** | Ohne Netz bleiben **alle** synchronisierten Funktionen lesend nutzbar: Kalender (−30 Tage … +12 Monate meiner Rudel), Termin-Details, Teilnehmerlisten, Chats (90 Tage), Verzeichnis, Profil |
| **NF-OFF-B2** | Ohne Netz sind Zusagen, Nachrichten, Reaktionen, Mitfahrten anbieten und beitreten, Umfrage-Stimmen und Profiländerungen möglich. Sie werden mit „wartet auf Verbindung“ markiert und automatisch übertragen |
| **NF-OFF-B3** | Bilder werden bei Funkloch fortsetzbar hochgeladen (tus) und nach dem Upload in der Nachricht ersetzt |
| **NF-OFF-B4** | App-Start bis zur nutzbaren Startseite < 1 s aus lokalen Daten, auch offline |
| **NF-OFF-B5** | Die Suche funktioniert offline über die lokalen Daten (SQLite FTS5) und ergänzt online die Server-Treffer (§ 6) |

### 2.5 Schreiben über die Command-Queue

1. Ein Domänen-Hook (z. B. `useSetCommitment()`) schreibt in **einer lokalen Transaktion**:
   - die optimistische Änderung in die synchronisierten Tabellen (die Oberfläche reagiert sofort) und
   - genau einen Eintrag in `command_queue` (`id` UUIDv7 = Idempotency-Key, `name`, `payload`, `created_at`, `app_version`).
2. Der PowerSync-Connector (`uploadData`) arbeitet die Upload-Queue **transaktionsweise in Reihenfolge** ab. Er schickt nur den Command (`POST /api/v1/commands/{name}`), die optimistischen Zeilenänderungen derselben Transaktion verwirft er.
3. Antwort des Servers:
   - **Erfolg** (`202`): Transaktion abschließen. Das Ergebnis (z. B. `{status: "waitlist", position: 2}`) landet in `command_result` und erzeugt bei Bedarf einen Hinweis.
   - **Fachlich abgelehnt** (`4xx` mit RFC-9457-`code`): Transaktion trotzdem abschließen (sonst blockiert die Queue), Grund in `command_result`. Sobald die Queue leer ist, übernimmt PowerSync den Serverstand und **setzt die optimistische Änderung automatisch zurück**. Die App zeigt den Grund.
   - **Vorübergehend** (Netzfehler, `5xx`, `429`, `401` mit erfolgreicher Token-Erneuerung): erneut versuchen mit Backoff, Reihenfolge bleibt.
4. Der Server ist idempotent: Derselbe Idempotency-Key liefert dasselbe Ergebnis, ohne die Änderung zu wiederholen (Tabelle `command_log`). Die Antwort hält er 30 Tage, danach nur Status und Code; die Zeile mit dem Key löscht er nach 180 Tagen (mindestens die längste Sitzung, die App verliert ihre Warteschlange mit der Sitzung). Commands, deren Key (UUIDv7) älter als diese Frist ist, lehnt er mit `410 command_expired` ab, statt sie womöglich ein zweites Mal auszuführen; gelöscht wird eine Zeile erst, wenn auch ihr Key so alt ist (Betrieb: Verzeichnis der Löschfristen).
5. **Personenwechsel**: Die lokale Datenbank gehört einer Person, das Cookie im Browser kann inzwischen einer anderen gehören. Die App verbindet erst, wenn die Sitzung dieselbe Person bestätigt (oder kein Netz da ist). Das Web nennt die Person zusätzlich mit jedem angemeldeten Aufruf (`X-CF-Member`), auch beim Lesen, Hochladen, Verwalten, Abmelden und Löschen; weicht sie von der Sitzung ab, geschieht nichts, und die gemeinsame Sitzungsprüfung des Servers antwortet `409 wrong_member`. Die App fragt dann die Sitzung neu ab. Nur `/auth/token` prüft die Kopfzeile nicht: Dort erfährt der Tab, wem die Sitzung gehört. App und Desktop vergleichen die Person selbst mit ihrem Token, bevor sie senden (kein eigener Header, sonst scheiterte die Desktop-App an der CORS-Prüfung älterer Server). Der Command bleibt in der Warteschlange und geht mit der nächsten Sitzung dieser Person raus. Ohne Kopfzeile (ältere Apps) prüft der Server nur die Sitzung. Wechselt die Person in einem offenen Tab, lädt das Web die Seite unter derselben Adresse (ohne Suchwort) neu, damit weder Treffer noch getippter Text der vorigen Person stehen bleiben. Beendet der Server eine Sitzung, löscht die App nur die Daten der Person, der sie gehörte. Bei `403 app_deletion_pending` und `403 app_blocked` holt die App ein neues Token und zeigt die Rückfrage oder den Hinweis. Gehören die lokalen Daten der Person dieser Sitzung, löscht sie sie sofort, samt den liegengebliebenen Commands; die Rückfrage bzw. der Hinweis sagt, wenn dabei Ungesendetes verloren ging. Dasselbe sagt der Login-Bildschirm, wenn der Server die Sitzung beendet hat. Gehören sie jemand anderem, bleiben sie und der Command liegen.
6. Die App kennzeichnet Objekte mit offenem Command als „wartet auf Verbindung“ bzw. „wird bestätigt …“ (NF-OFF-B2).

Ob PowerSync den Serverstand wie beschrieben über abgelehnte optimistische Änderungen legt, bestätigt der Spike (Aufgabe S6 in [`UMSETZUNG-B.md`](UMSETZUNG-B.md)).

### 2.6 Stabile IDs ohne Rückfrage

Damit zwei Geräte offline dasselbe Objekt anlegen können, ohne Dubletten zu erzeugen, sind einige IDs **deterministisch** (UUIDv5 über einen festen Namensraum):
- 1:1-Direktnachricht: aus den beiden sortierten `member_id`s (F-CHAT-06 AK2). Beide Seiten erzeugen dieselbe Unterhaltung.
- Event-Chat: aus `occurrence_id`; Fahrt-Chat: aus `ride_id` (sie entstehen mit der ersten Nachricht, F-CHAT-01).
- Zusage: Schlüssel (`occurrence_id`, `member_id`).

Alle anderen IDs sind zufällige UUIDv7 aus dem Client.

---

## 3. Native Apps und Web: Expo (React Native)

### 3.1 Entscheidung

- **Expo SDK mit Expo Router**, als **eine** UI-Codebasis für iOS, Android **und** Web (React Native Web).
- Styling mit **NativeWind** (Tailwind-Klassen, gleiche Design-Tokens wie in SPEC.md § 12.4), Komponenten nach dem Muster von **react-native-reusables** (shadcn-Stil).
- **Gemeinsamer Kern** `packages/core` (TypeScript): Sync-Schema, Domänen-Hilfen (Formatierung, Serien-Anzeige, Zusage-Status), zod-Schemas, i18n (`i18next`), generierter API-Client.
- **Warum nicht Capacitor**: Capacitor verpackt die Web-App. Listen mit tausenden Nachrichten, Gesten (Wischen zum Antworten), Tastatur-Verhalten, Teilen-Menü („In clubforge teilen“), Widgets („Nächster Termin“) und Hintergrund-Sync sind nativ spürbar besser.
- **Warum nicht zwei getrennte UIs** (React Web + React Native): Das wäre doppelter UI-Aufwand für ein Freiwilligen-Team.

### 3.2 Risiko und Absicherung

Die Web-Variante über React Native Web ist am Desktop weniger „webby“: Textauswahl, Rechtsklick, Tastaturbedienung und Layouts mit mehreren Spalten brauchen Aufmerksamkeit. Absicherung:
- Ein **Spike in Phase 0b** (§ 11) prüft gezielt die Desktop-Kalenderansicht, das Chat-Layout mit Seitenleiste, Web Push über einen eigenen Service Worker und die Barrierefreiheit (Screenreader, Tastatur).
- **Ausweichweg**, falls der Spike scheitert: Das Web bekommt eine eigene React-DOM-Oberfläche auf demselben `packages/core` und derselben PowerSync-Web-SDK. Datenzugriff und Logik bleiben gleich, nur die Oberfläche wird doppelt gebaut.

### 3.3 Push

- **iOS und Android**: `expo-notifications`; der Versand läuft über das **zentrale Push-Gateway** des Projekts (SPEC-plattform § 7.1). Die Instanzen senden einheitlich Web Push mit Ende-zu-Ende-verschlüsseltem Inhalt, das Gateway setzt das auf APNs bzw. FCM um. Nicht über den Expo-Push-Dienst, damit kein weiterer US-Dienstleister in der Kette ist.
- **Web**: Web Push (VAPID) über einen eigenen Service Worker, wie in SPEC.md § 8.4.
- Inhalte minimal, Bündelung, Ruhezeiten: wie in SPEC.md F-NOT.

### 3.4 Store und Konten

- Apple Developer Program (99 $/Jahr) und Google Play Console (25 $ einmalig) laufen auf den Verein.
- Builds über **EAS Build** oder lokal bzw. in GitHub Actions mit `expo prebuild` und Fastlane (ohne EAS-Abo).
- **OTA-Updates** für JavaScript-Änderungen über `expo-updates` mit eigenem Update-Server oder EAS Update, damit nicht jede Korrektur durch die App-Store-Prüfung muss.
- **Sign in with Apple** in Zitadel aktivieren, weil die App Google-Login anbietet (App-Store-Richtlinie). Weil Apple auf Wunsch eine Weiterleitungsadresse statt der echten Adresse liefert, kann die Zuordnung zu easyVerein darüber scheitern. Apple wird deshalb wie ein Google-Konto mit abweichender Adresse nachträglich im Zitadel-Konto verknüpft (§ 7).

### 3.5 Login in der App und Sitzungen

> **Abgelöst (0.7.0):** Der Ablauf der Anmeldung in diesem Abschnitt beschreibt den Stand mit Zitadel als einzigem Anmeldedienst. Anmeldewege, Login-Vermittlung,
> Link per Mail und optionales Zitadel: [SPEC-anmeldung](SPEC-anmeldung.md). Sitzungen und Mitglieds-Prüfung gelten weiter.

**Grundsatz**: Web und App nutzen **dasselbe Sitzungsmodell** im Backend (Tabelle `session`, F-AUTH-03). Im Web trägt ein Cookie die Sitzung (BFF wie SPEC.md § 8.1), in der App ein Refresh-Token im sicheren Speicher des Geräts. Zitadel-Tokens verlassen die App nicht dauerhaft, und das Backend entscheidet über jede Sitzung.

**Ablauf in der App** (iOS, Android):
1. Die App liest `auth.issuer` und `auth.client_id_native` aus dem Instanz-Manifest (SPEC-plattform § 5.1).
2. Authorization Code Flow mit PKCE im **System-Browser** (`expo-auth-session`: `ASWebAuthenticationSession` bzw. Custom Tabs), Rückleitung auf `org.clubforge.app:/oauth/<host>` (SPEC-plattform § 5.2). Der Browser läuft ohne geteilte Cookies (ephemeral), damit „Abmelden“ wirklich abmeldet; Passkeys und Google-Login funktionieren trotzdem.
3. Die App schickt das ID-Token an `POST /api/v1/auth/native/session` (mit `nonce`, Gerätename, Plattform, App-Version). Das Backend prüft das Token (JWKS, `iss`, `aud`, `nonce`, `email_verified`), ordnet das Mitglied zu (F-AUTH-02; bei Zitadel-Provisionierung nach § 7 über `sub`) und legt eine `session` an.
4. Antwort: ein **Refresh-Token** (zufällig, 256 bit, serverseitig nur als Hash gespeichert) und ein **Access-Token** (vom Backend signiertes JWT, 5 min, `sub = member_id`, `sid = session_id`, Zielgruppen `api` und `powersync`).
5. Das Refresh-Token liegt **pro Verein** in `expo-secure-store` (Keychain bzw. Android Keystore), das Access-Token nur im Speicher.

**Erneuern**: `POST /api/v1/auth/refresh` gibt ein neues Access-Token und ein **neues Refresh-Token** aus (Rotation). Wird ein bereits verbrauchtes Refresh-Token erneut vorgelegt, gilt die Sitzung als kompromittiert und wird beendet. Ausnahme ist das direkt vorige, solange niemand mit dem neuen erneuert hat: Bricht die Verbindung vor der Antwort ab, kennt das Gerät nur dieses. Es gibt dann wieder ein neues aus, das nicht angekommene wird ungültig; wer das noch vorlegt, beendet die Sitzung. Laufzeiten wie F-AUTH-03 AK1: 30 Tage ohne Nutzung, höchstens 180 Tage.

**Web**: Cookie-Sitzung wie SPEC.md § 8.1, Cookie `__Host-cf_session` (seit 0.8.0; das alte `cf_session` gilt bis zum Umschreiben beim nächsten Token-Abruf, ab 0.9.0 nicht mehr). PowerSync-Web braucht ein JWT: `GET /api/v1/auth/token` liefert mit dem Cookie dasselbe 5-Minuten-Access-Token, gehalten nur im Speicher.

**Widerruf**: Austritt, App-Sperre (F-ADM-05), „Sitzung beenden“ (F-AUTH-03 AK3) und Zitadel-Deaktivierung (§ 7) setzen `session.revoked_at`. Neue Access-Tokens gibt es dann nicht mehr, laufende verfallen spätestens nach 5 min, und damit endet auch der Sync. Bekommt die App `session_revoked`, löscht sie die lokale Datenbank dieses Vereins, seine Schlüssel und die Push-Registrierung und zeigt „Zugang beendet“.

**Offline**: Lokale Daten bleiben lesbar, auch wenn das Access-Token abgelaufen ist (NF-OFF-B1); Commands warten in der Queue. Ist beim Wiederverbinden auch das Refresh-Token abgelaufen, meldet sich die Person neu an. Ist es **dieselbe** Person, wird die Queue danach gesendet, sonst verworfen.

**Abmelden**: Sitzung beenden (`POST /auth/logout`), lokale Datenbank, Tokens und Push-Registrierung des Vereins löschen. Die Zitadel-Sitzung endet über den End-Session-Endpunkt. Ist der Server nicht erreichbar, bleibt im Web das HttpOnly-Cookie stehen: Die App merkt sich die Sitzung, die enden soll, nimmt sie nicht mehr an und holt das Abmelden beim nächsten Start nach; eine neue Anmeldung (andere Sitzung) ist davon nicht betroffen.

**Zitadel**: Die Native-Applikation (PKCE, öffentlicher Client) gibt es schon ab Phase 1, nicht erst in Phase 5 (SPEC.md § 8.1). Erlaubte Rückleitung: `org.clubforge.app:/oauth/<host>`.

**Datenmodell** (Ergänzung zu SPEC.md § 6.2, Tabelle `session`): `kind` (`web`/`native`), `refresh_token_hash`, `refresh_token_prev_hash` (Erkennung wiederverwendeter Tokens), `device_name`, `platform`, `app_version`. `app_version` dient auch der Entscheidung nach § 9.5, wann alte Spalten entfernt werden dürfen.

### 3.6 Push empfangen und entschlüsseln

Die Instanzen senden verschlüsselten Web Push über das Push-Gateway (SPEC-plattform § 7.1). Die App muss den Inhalt **vor der Anzeige** entschlüsseln. Das braucht nativen Code, den `expo-notifications` nicht mitbringt:

| | iOS | Android |
|---|---|---|
| Zustellung | APNs-Alert mit `mutable-content: 1`, Platzhaltertext „Neue Benachrichtigung“ und dem verschlüsselten Inhalt in einem eigenen Feld | FCM-Datennachricht mit hoher Priorität |
| Entschlüsseln | **Notification Service Extension** (Swift), ersetzt Titel und Text, setzt `thread-identifier` (Bündelung) und Badge | eigener `FirebaseMessagingService` (Kotlin), erzeugt die Benachrichtigung selbst |
| Schlüssel | Schlüsselpaar (P-256) und Auth-Secret nach RFC 8291 pro Verein, in einer Keychain-Zugriffsgruppe, die App und Extension teilen | im Android Keystore bzw. verschlüsselten Einstellungen |
| Fehlerfall | Kann nicht entschlüsselt werden, bleibt der neutrale Platzhalter stehen | ebenso |
| Kanäle | – | ein Benachrichtigungskanal je Verein (in den Systemeinstellungen einzeln abschaltbar); die Art der Mitteilung wählt die Person in der App |

- **Umsetzung** als lokales Expo-Modul `apps/mobile/modules/push-crypto` mit Config-Plugin, das die Extension bzw. den Service beim Build einfügt (keine eingecheckten `ios/`-/`android/`-Ordner).
- **Gleiches Verhalten überall**: Dieselben Testvektoren (RFC 8291 und eigene, `modules/push-crypto/vectors.json`) laufen in Swift, Kotlin und Rust (Desktop-App).
- **Registrierung**: Die App holt das **native** Gerätetoken (`getDevicePushTokenAsync`, nicht das Expo-Token), registriert es beim Gateway, bekommt die Endpunkt-URL und meldet Endpunkt und öffentlichen Schlüssel wie ein Browser über `POST /me/push-subscriptions` bei der Instanz an.
- **Antippen** öffnet die Ziel-URL (`open.clubforge.org/<host>/<pfad>`, SPEC-plattform § 5.5) im richtigen Verein.
- **Größe**: APNs und FCM tragen den verschlüsselten Inhalt Base64-kodiert in JSON (rund ein Drittel größer). Beide erlauben insgesamt 4 kB. Die Instanz begrenzt den Klartext deshalb auf **2,5 kB**; Längeres wird gekürzt, den Rest zeigt die App.

### 3.7 Vorgaben der App-Stores

| Vorgabe | Umsetzung |
|---|---|
| Nutzergenerierte Inhalte: melden, blockieren, Verhaltensregeln, zeitnahe Reaktion | F-CHAT-08, F-CHAT-06 AK3; Eskalation nach 24 h |
| Konto löschen in der App | Konten legt der Verein an, nicht die App. Trotzdem gibt es unter Ich → „Hilfe & Regeln“ den Punkt **„Konto und Daten löschen“**: Er erklärt, dass die Mitgliedschaft über den Verein läuft, schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Glocke und Mail, Audit-Log) und verlinkt `legal.account_deletion` aus dem Manifest. Für Google Play gibt es zusätzlich eine öffentliche Webseite zur Kontolöschung beim Projekt. |
| Datenschutz-Angaben | „App Privacy“ (Apple) und „Data Safety“ (Google): Name, E-Mail, Fotos, Nutzerinhalte, Kennungen, jeweils mit der Person verknüpft, **kein Tracking**, keine Werbung. Die Telemetrie nach § 9.3 enthält keine Inhalte und wird so angegeben. Vollständige Liste: [App Store](../../app-store.md). |
| Privacy Manifest (iOS) | `PrivacyInfo.xcprivacy` über die App-Konfiguration; begründete Nutzung bestimmter Systemfunktionen (z. B. `UserDefaults`, Datei-Zeitstempel) laut der eingesetzten Bibliotheken |
| Berechtigungen | Mitteilungen (im Onboarding, F-AUTH-04 AK4), Kamera und Fotos (Profilbild, Anhänge) mit deutschen und englischen Begründungstexten. Standort nur „beim Verwenden der App“ und nur für den Live-Standort im Chat (F-CHAT-10, Modul, standardmäßig aus); nie im Hintergrund. |
| Exportkontrolle | nur Standardverschlüsselung (HTTPS, Web Push): befreit, `ITSAppUsesNonExemptEncryption = false` |
| Store-Prüfung | Testzugang auf der Demo-Instanz (SPEC-plattform § 7) mit fiktiven Daten; auf dem Startbildschirm „Demo ansehen“ |
| Altersfreigabe | Fragebogen nach Chat-Funktion beantworten; Ergebnis im Umsetzungsplan festhalten |

### 3.8 Plattformen, Mindestversionen, Entwicklung

- **Mindestversionen** (Entscheidung B7, entschieden): **iOS/iPadOS 16.4** und **Android 10** (API 29). Die iOS-Grenze gibt das Expo SDK vor (`expo-modules-core` in SDK 57: 16.4; React Native 0.86 allein bräuchte 15.1) und kann mit jedem SDK-Update steigen; vor einem SDK-Update prüfen ([`docs/versionen.md`](../../versionen.md)). Android legt das Projekt selbst fest (`expo-build-properties`, `minSdkVersion` 29; Standard von Expo wäre API 24). Abgedeckt sind iPhone 8/X und neuer sowie iPads ab der 5. Generation, Air 3, mini 5 und alle iPad Pro, sofern auf 16.4 aktualisiert. Web wie SPEC.md NF-COMP-01; Push im Web auf iOS weiterhin nur als installierte PWA.
- In B ersetzt die Store-App die Installationsanleitung der PWA: F-AUTH-04 AK4 fragt nativ nach der Mitteilungs-Erlaubnis, F-AUTH-05 gilt nur noch für das Web.
- **Entwicklung**: Expo Go reicht nicht, weil PowerSync (OP-SQLite), MapLibre und das Push-Modul nativen Code brauchen. Es wird mit **Development Builds** (`expo-dev-client`) gearbeitet. `ios/` und `android/` entstehen beim Build aus der Konfiguration (`expo prebuild`) und werden nicht eingecheckt.
- **Hardware**: Android-Emulator und Web laufen auf jedem Rechner. iOS-Simulator, Xcode und die Arbeit an der Notification Service Extension brauchen einen **Mac**; mindestens eine Person im Team braucht deshalb einen. Ohne Mac geht iOS nur auf einem echten iPhone mit einem Development Build aus der Expo-Cloud (EAS); das Gerät muss im Apple-Konto des Vereins registriert sein.
- **Testgeräte** des Projekts: je ein älteres iPhone mit der Mindestversion und ein günstiges Android-Gerät, um Sync, lange Listen und Speicherbedarf realistisch zu prüfen.

---

## 4. Backend: Commands, Outbox, RLS

### 4.1 API-Form (ersetzt SPEC.md § 7.2/7.3)

- **Schreiben**: `POST /api/v1/commands/{command}` mit typisierten Pydantic-Modellen, z. B.:
  - `commitment.set`, `occurrence.cancel`, `event.create`, `event.update` (mit `scope`), `event.preview_change`
  - `ride.offer`, `ride.join`
  - `message.send`, `message.edit`, `reaction.toggle`
  - `poll.vote`
  - `rudel.join`, `profile.set_field`

  Antwort: `202 Accepted` mit dem Ergebnis (z. B. `{status: "waitlist", position: 2}`) oder ein RFC-9457-Fehler. Der vollständige Katalog steht in § 4.5.
- **Lesen über REST** nur für das, was nicht synchronisiert wird: ältere Nachrichten, Suche, Admin-Ansichten, Exporte, iCal, Datei-Downloads.
- **Echtzeit** über PowerSync. Ein eigener WebSocket wird nur noch für flüchtige Signale gebraucht („tippt gerade …“, optional, Phase 3+).

### 4.2 Transaktionale Outbox

- Jeder Command schreibt **in derselben Transaktion** wie die Fachdaten ein oder mehrere **Domain Events** in die Tabelle `domain_event`. Spalten: `id` UUIDv7, `type` (z. B. `OccurrenceCancelled`, `CommitmentChanged`, `WaitlistPromoted`, `MessagePosted`, `RideCancelled`, `MemberDeactivated` …), `aggregate_type`, `aggregate_id`, `actor_id`, `payload` (jsonb, versioniert), `occurred_at`.
- **Verteilung**:
  - Ein Dispatcher im Worker liest neue Ereignisse, angestoßen per `NOTIFY` und abgesichert durch Polling. **Lückenlos** statt `SKIP LOCKED`: `domain_event.txid xid8 DEFAULT pg_current_xact_id()`; verarbeitet wird nur, was älter ist als die älteste noch offene Transaktion (`txid < pg_snapshot_xmin(pg_current_snapshot())`), in der Reihenfolge `(txid, seq)`. Eine Sequenznummer allein reicht nicht, weil eine später committete Transaktion eine kleinere Nummer haben kann und sonst übersprungen würde.
  - Er reicht sie an **Consumer** mit eigener **Watermark** weiter (Tabelle `event_consumer_offset`, Startwert explizit, siehe Hinweis unten).
  - Consumer:
    - `notifications`: Regeln aus SPEC.md § 5, Bündelung, Ruhezeiten, Digest-Sammlung
    - `history`: Änderungsverlauf je Event bzw. Termin und Audit-Log
    - `timeline`: optionaler Aktivitäts-Feed pro Rudel, wie die Timeline mancher Vereins-Apps, aber abschaltbar
    - `embeddings`: Vektoren für die semantische Suche (umgesetzt als Trigger-Schlange statt als Consumer, § 6.2)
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
- Hilfs-SQL-Funktionen spiegeln die Regeln aus SPEC.md § 4 und werden von RLS **und** von der Suche (§ 6) verwendet. Sie sind **mengenbasiert** (im Spike gemessen): `cf_visible_event_ids()`, `cf_my_conversation_ids()` usw. liefern einmal pro Abfrage die Menge der sichtbaren IDs; die Policy lautet `id = ANY (ARRAY(SELECT cf_visible_event_ids()))`. Prüffunktionen pro Zeile (`cf_can_see_message(m, id)`) brauchten bei 100.000 Nachrichten Sekunden pro Abfrage, die Mengenform unter 10 ms. Die Form `= ANY (ARRAY(…))` ist Absicht: Nur sie nutzt den B-Tree-Index, bei `IN (SELECT …)` wählte der Planer den BM25-Index als Vollscan.
- **Ohne Mitglieds-Kontext sieht die API-Rolle nichts** (fail closed): Auch Vereinstermine verlangen `cf_member() IS NOT NULL`.
- Die Python-Policy-Schicht (`authz.py`) bleibt die **erste** Prüfung mit verständlichen Fehlermeldungen. RLS fängt Programmierfehler ab: Ein vergessener Filter führt zu „keine Zeilen“ statt zu einem Datenleck.
- **Ausnahmen** mit eigenen DB-Rollen: der Worker (braucht Lesezugriff über alle Mitglieder für Benachrichtigungen) und die Replikation für PowerSync (liest das WAL, RLS greift dort nicht, deshalb Contract-Tests nach § 5.3).

### 4.5 Command-Katalog

Er ersetzt die schreibenden Endpunkte aus SPEC.md § 7.2. Die Rechte prüft `authz.py` nach SPEC.md § 4. **Offline** heißt: Der Command darf in der Queue warten (§ 2.5). Alle anderen Commands schickt die App nur online ab und zeigt ohne Netz „Dafür brauchst du eine Verbindung“.

**Ich, Profil, Einstellungen**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `profile.update` (Anzeigename) | F-MEM-05 | ✓ | letzte Änderung gewinnt |
| `profile.set_field` (Feld, Wert, Sichtbarkeit) | F-MEM-03 | ✓ | letzte Änderung gewinnt; jede Änderung der Sichtbarkeit in `consent_log` |
| `profile.set_avatar` (`file_id`) | F-MEM-04 | ✓ nach Upload | Upload läuft fortsetzbar (tus), der Command folgt danach |
| `notification_pref.set` | F-NOT-02 | ✓ | letzte Änderung gewinnt |
| `conversation.set_notify_level`, `conversation.archive_for_me` | F-NOT-02 AK2, F-CHAT-02 AK3 | ✓ | letzte Änderung gewinnt |
| `conversation.mark_read` (`last_read_message_id`) | F-CHAT-04 | ✓ | Maximum gewinnt, Lesestand geht nie zurück |
| `command.seen` (`ids`: Idempotency-Keys eigener Commands) | F-NOT-01, Issue #7 | ✓ | Hinweis zum Ergebnis (Toast) bei geöffneter App gesehen: setzt `command_log.seen_at`, die Glocke dazu gilt als gelesen, Push und Mail zum Ergebnis entfallen; fremde IDs ändern nichts, idempotent |
| `member.block`, `member.unblock` | F-CHAT-06 AK3 | ✓ | idempotent |
| `rules.accept` (`version`) | F-CHAT-08 AK10 | ✓ | abgelehnt, wenn inzwischen eine neuere Version gilt; die App zeigt dann die neue Fassung |
| `account.request_deletion` | § 3.7 | – | |
| `session.revoke` | F-AUTH-03 AK3 | – | |

**Rudel**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `rudel.join`, `rudel.leave`, `rudel.hide` | F-RUD-01/03 | ✓ | bei „auf Anfrage“ entsteht eine Anfrage; abgelehnt bei privaten bzw. automatischen Rudeln |
| `rudel.decide_join_request` | F-RUD-03 AK1 | – | |
| `rudel.add_member`, `rudel.remove_member`, `rudel.set_role` | F-RUD-03 AK2 | – | letzter Admin bleibt |
| `rudel.add_members` | F-ADM-05 | – | höchstens 200 Personen; wer schon drin ist, wird übersprungen; Vereins-Admins auch nie Angemeldete |
| `rudel.update`, `rudel.set_capabilities` | F-RUD-05/06 | – | |
| `rudel.create`, `rudel.archive` (Vereins-Admins) | F-ADM-01 | – | |

**Termine, Zusagen, Strecken**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `event.preview_change` (Abfrage, ändert nichts) | F-EVT-05 AK4 | – | liefert die Folgen („3 Termine entfallen …“) |
| `event.create`, `event.update` (`scope`: `all`/`this_and_following`), `event.delete`, `event.end_series`, `event.set_visibility`, `event.set_responsibles` | F-EVT-03/05/07/08 | – | Serienlogik nur auf dem Server; `event.update` verlangt die `generation` aus der Vorschau, sonst `conflict` |
| `occurrence.update`, `occurrence.cancel`, `occurrence.uncancel`, `occurrence.delete`, `occurrence.set_responsibles` | F-EVT-04, F-EVT-08 | – | |
| `commitment.set` (Status, Kommentar, Gäste) | F-RSVP-01/03/04 | ✓ | **Plätze und Warteliste**: Zeilensperre auf dem Termin; „Dabei“ kann zu „Warteliste Platz n“ werden. **Frist**: Es zählt der Eingang beim Server; „Nicht dabei“ wird nach Schluss angenommen, wenn „Absage nach Schluss“ erlaubt ist |
| `commitment.set_bulk` (mehrere Termine einer Serie) | F-RSVP-01 AK4 | – | Ergebnis pro Termin |
| `commitment.set_for` (für andere) | F-RSVP-05 | – | |
| `attachment.add` (Event, Termin, Nachricht, Neuigkeit) | F-EVT-10, F-CHAT-03 AK7 | ✓ nach Upload | GPX legt automatisch eine `route` an (F-EVT-11) |
| `attachment.remove` | F-EVT-10 | – | |
| `route.update` (Name, Start/Ziel ausblenden) | F-EVT-11 AK5 | – | |

**Mitfahrten**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `ride.offer` | F-RIDE-01 | ✓ | abgelehnt, wenn schon eine aktive Fahrt derselben Person zum Termin besteht |
| `ride.update` | F-RIDE-03 AK1 | ✓ | abgelehnt, wenn die Plätze unter die Zahl der Mitfahrenden fallen würden |
| `ride.cancel` | F-RIDE-03 AK2 | ✓ | |
| `ride.join` | F-RIDE-02 AK2 | ✓ | **Platzvergabe nur auf dem Server**; ist die Fahrt inzwischen voll: abgelehnt mit „Fahrt ist inzwischen voll“ |
| `ride.leave`, `ride.remove_passenger` | F-RIDE-02 AK3/4 | ✓ | idempotent |

**Unterhaltungen**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `conversation.create_topic` | F-CHAT-01 | ✓ | Capability `TOPIC_CREATE` |
| `conversation.create_dm` | F-CHAT-06 | ✓ | 1:1 mit deterministischer ID (§ 2.6) |
| `conversation.update` (Betreff, sperren, „nur Admins schreiben“, verschieben) | F-CHAT-07 AK2 | – | |
| `conversation.set_message_ttl` | F-CHAT-09 | – | Rechte nach F-CHAT-09 AK2; schreibt die Systemnachricht; gilt nur für danach eingehende Nachrichten |
| `conversation.add_participants`, `conversation.leave` | F-CHAT-06 AK2 | `leave` ✓ | |
| `message.send` (Text, Antwort auf, Erwähnungen, Anhänge, optional Termin- bzw. Fahrt-Kontext) | F-CHAT-03, F-CHAT-05, F-RIDE-04 | ✓ | erzeugt Event- bzw. Fahrt-Chat beim ersten Mal; abgelehnt bei gesperrtem Thema, Schreibsperre oder fehlender Bestätigung der Verhaltensregeln |
| `message.edit` | F-CHAT-03 AK5 | ✓ | abgelehnt, wenn die Nachricht inzwischen gelöscht ist; sonst gewinnt die zuletzt eingegangene Bearbeitung, der Verlauf bleibt in `message_edit` |
| `message.delete` (eigene) | F-CHAT-03 AK6 | ✓ | idempotent |
| `reaction.set` (`emoji`, `on`: true/false) | F-CHAT-03 AK3 | ✓ | **kein Umschalten**, damit Wiederholungen nichts verdrehen |
| `message.pin`, `message.unpin` | F-CHAT-03 AK8 | – | höchstens 5 |

**Umfragen und Neuigkeiten**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `poll.create` (als Nachricht) | F-POLL-01/02 | ✓ | Schreibrecht in der Unterhaltung; in Kanal und Thema zusätzlich Capability `POLL_CREATE`; nicht in Kommentaren zu Neuigkeiten |
| `poll.vote` (vollständige Auswahl) | F-POLL-01 AK4, F-POLL-02 AK2 | ✓ | abgelehnt nach Frist bzw. Ende, im gesperrten Thema und in einer 1:1-Unterhaltung mit Blockade; Stimmen derselben Umfrage nacheinander (Sperre) |
| `poll.add_option` | F-POLL-01 AK1 | ✓ | Regeln wie `poll.vote` |
| `poll.close`, `poll.reopen` | F-POLL-01 AK5 | – | |
| `news.create`, `news.update`, `news.publish`, `news.delete` | F-NEWS-01 | – | „Wichtig“ verlangt die Bestätigung mit Empfängerzahl |
| `news.set_reaction` | F-NEWS-02 | ✓ | |

**Moderation und Verwaltung**

| Command | Bezug | Offline | Server entscheidet / Konflikt |
|---|---|---|---|
| `report.create` (Ziel, Grund, Kommentar, „außerdem blockieren“) | F-CHAT-08 AK2 | ✓ | eine Meldung pro Person und Inhalt (Wiederholung = Erfolg); höchstens 10 pro Tag |
| `report.decide` (Entscheidungen inkl. Sanktionen) | F-CHAT-08 AK6 | – | |
| `sanction.lift` | F-CHAT-08 AK6 | – | |
| `admin.*`: Rollen, Orte, Synonyme, Systemhinweis, Verhaltensregeln, App-Zugang sperren, Abgleich starten, Konflikt auflösen | F-ADM | – | Admin-Bereich zunächst nur im Web (Entscheidung B6) |

**Weiter über REST** (lesend bzw. technisch): ältere Nachrichten (`GET /conversations/{id}/messages?before`), Vorschau offener Rudel, Suche, Ortssuche, Link-Vorschau, Änderungsverlauf, Meldungs-Warteschlange und Prüfansicht, Admin-Ansichten, Exporte (DSGVO, CSV), iCal, Datei- und Bild-URLs, Push-Geräte und Sitzungen, Login und Token (§ 3.5).

### 4.6 Ereignis-Katalog (Outbox)

Jeder Command schreibt seine Ereignisse in `domain_event` (§ 4.2). Die Nutzdaten sind versionierte Pydantic-Modelle (`server/clubforge/events/`). Daraus wird ein JSON-Schema erzeugt, und Consumer ignorieren unbekannte Felder. Spalte „Benachrichtigung“ verweist auf die Zeile in SPEC.md § 5.

| Ereignis | Ausgelöst durch | Consumer | Benachrichtigung (SPEC.md § 5) |
|---|---|---|---|
| `MemberProvisioned`, `MemberUpdated`, `MemberDeactivated`, `MemberReactivated`, `MemberAccessLocked` | Abgleich, `admin.*` | zitadel, history, search | Abgleich-Konflikt bzw. -Fehler (Admins) |
| `RudelCreated`, `RudelUpdated`, `RudelVisibilityChanged`, `RudelArchived` | `rudel.*` | history, search | – |
| `RudelJoinRequested` / `RudelJoinDecided` / `RudelMemberAdded` | `rudel.join`, `rudel.decide_join_request`, `rudel.add_member`, `rudel.add_members` | notifications | Beitrittsanfrage; Beitritt bestätigt / abgelehnt, ins Rudel geholt |
| `RudelMemberJoined`, `RudelMemberLeft` | `rudel.join`, `rudel.leave`, Abgleich | history | – |
| `EventCreated` | `event.create` | notifications, gcal, history, search, timeline | Neuer Termin im Rudel |
| `EventUpdated` (mit `scope`), `OccurrencesRegenerated` | `event.update`, Materialisierung | gcal, history, search | über die Folge-Ereignisse je Termin |
| `OccurrenceChanged` (Zeit oder Ort) | `occurrence.update`, Serienänderung | notifications, gcal, history | Termin geändert |
| `OccurrenceCancelled`, `OccurrenceUncancelled`, `OccurrenceDeleted` | `occurrence.*`, Serienänderung | notifications, gcal, history | Termin abgesagt; Absage zurückgenommen |
| `ResponsibleAssigned` | `*.set_responsibles` | notifications, history | Als Verantwortliche:r eingetragen |
| `CommitmentChanged` | `commitment.set*` | history, timeline | Zusage für mich gesetzt (wenn `set_by` ≠ ich) |
| `WaitlistPromoted` | Nachrücken im selben Command | notifications | Nachgerückt (hoch) |
| `CommitmentRejected` (`outcome`: `capacity_full`, `rsvp_closed`, `rsvp_not_open`, `occurrence_cancelled`, `not_found`, `guests_full`, `guests_not_allowed`, `maybe_not_allowed`, `waitlist`; `command_id`) | eigene Zusage mit `commitment.set`: Ablehnung (nach dem Zurückrollen, in der Transaktion von `command_log`) oder „Warteliste“ statt „Dabei“; nicht für Zusagen durch Verantwortliche | notifications | Zusage hat nicht geklappt (an die Person selbst; Push und Mail nach 2 min, nur wenn das Gerät das Ergebnis nicht als gesehen gemeldet hat) |
| `RouteAdded`, `RouteChanged` | `attachment.add`, `route.update` | notifications, search | Strecke hinzugefügt oder geändert |
| `RideOffered`, `RideUpdated`, `RideCancelled` | `ride.*` | notifications, search | Neue Mitfahrt; Fahrt geändert; Fahrt abgesagt |
| `RidePassengerJoined`, `RidePassengerLeft`, `RidePassengerRemoved` | `ride.*` | notifications | Jemand fährt mit / steigt aus; ich wurde entfernt |
| `MessagePosted` | `message.send` | notifications, search, embeddings | Neue Nachricht, Direktnachricht, @Erwähnung, Antwort |
| `MessageEdited`, `MessageDeleted` | `message.edit`, `message.delete` | search, embeddings | – |
| `MessagesExpired` | Löschjob für selbstlöschende Nachrichten (F-CHAT-09 AK5), stündlich | search, embeddings | – |
| `ReactionAdded` | `reaction.set` | notifications | Reaktion auf meine Nachricht (gebündelt) |
| `PollCreated`, `PollClosed` | `poll.*` | notifications, search | Neue Umfrage |
| `NewsPublished`, `NewsUpdated` | `news.*`, zeitgesteuerte Veröffentlichung | notifications, search, timeline | Neue Neuigkeit, „Wichtig“ |
| `NewsPublishFailed`, `NewsDeleted` | zeitgesteuerte Veröffentlichung ohne Recht, `news.delete` | notifications | Hinweis an Autor:in; Glocke und offene Zustellungen der Neuigkeit abräumen |
| `ReportCreated`, `ReportEscalated` | `report.create`, Eskalationsjob | notifications | Neue Meldung; Eskalation 24 h |
| `ReportDecided`, `ContentModerated`, `SanctionImposed`, `SanctionLifted` | `report.decide`, `sanction.lift` | notifications, history | Ergebnis meiner Meldung; Moderation betrifft mich |
| `RulesUpdated` | `admin.*` | notifications | Hinweis „Regeln geändert“ beim nächsten Öffnen |
| `AccountDeletionRequested` | `account.request_deletion` | notifications, history | Vereins-Admins (Glocke, Mail) |

**Zeitgesteuert statt Ereignis**: Erinnerungen vor Terminen, Mindestteilnehmer-Hinweis, Umfrage-Erinnerung, Mail-Digest, Eskalation nach 24 h, Materialisierung von Serien und das `in_window`-Fenster sind periodische Worker-Jobs. Wenn sie etwas ändern, schreiben sie ihrerseits Ereignisse (z. B. `ReportEscalated`).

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
- `pg_search` braucht den Suchbegriff beim Planen als Konstante. Treiber mit serverseitig vorbereiteten Anweisungen (psycopg ab der fünften Ausführung) bekommen sonst einen generischen Plan und einen Fehler; die Suche setzt deshalb `SET LOCAL plan_cache_mode = force_custom_plan`.
- Synonyme (Rad = Radsport = Velo …) als Erweiterung der Anfrage im Backend, gepflegt über `search_synonym` (SPEC.md F-ADM-08).
- **Semantik** (umgesetzt nach 0.2.3, Migration `0038`, optional):
  - Embeddings über ein mehrsprachiges Modell (`multilingual-e5-small`, 384 Dimensionen), **lokal** im Dienst `embeddings` (CPU). Es werden keine Chatinhalte an Dritte geschickt. Der Dienst ist kein `text-embeddings-inference`-Container, sondern ein eigener mit derselben Schnittstelle (ONNX Runtime im clubforge-Image), weil es TEI für die CPU nur für amd64 gibt. Eingerichtet wird er mit `deploy/embeddings.sh` (Modell in einem Volume, mit Prüfsumme).
  - Die Vektoren rechnet der Worker aus einer **Trigger-Schlange** (`embedding_queue`), nicht als Outbox-Consumer: Auch Änderungen ohne Domain Event (Bearbeiten, Moderation, Ablauf, Absage) ändern den Text. Die Vektoren liegen in eigenen Tabellen (`*_vector`, nicht im Sync); die API liest sie nur über `cf_semantic_candidates` und verbindet das Ergebnis unter RLS mit der jeweiligen Tabelle, die Rechte prüft also dieselbe Stelle wie bei der Stichwortsuche.
  - Die Ergebnisse werden per Reciprocal Rank Fusion kombiniert. Treffer nur nach Bedeutung kennzeichnet die Antwort (`match`), die App zeigt sie als „ähnlich“.
  - Der Anteil der Semantik lässt sich je Verein abschalten (Verwaltung › Suche). Antwortet der Dienst nicht binnen 2 s, gilt nur die Stichwortsuche.
- **Ausweichweg**: Erreicht `pg_search` die Ziele für Tippfehler und Suche beim Tippen nicht (gemessen im Spike, Ziel: p95 < 100 ms, „schwimen“ findet „Schwimmtraining“), wird für die Server-Suche Meilisearch wie in SPEC.md § 8.5 verwendet. Die lokale Suche bleibt in beiden Fällen.

---

## 7. Identität: easyVerein → Zitadel-Provisionierung

> **Abgelöst (0.7.0):** Dieser Abschnitt beschreibt den Stand mit Zitadel als einzigem Anmeldedienst. Anmeldewege, Login-Vermittlung,
> Link per Mail und optionales Zitadel: [SPEC-anmeldung](SPEC-anmeldung.md). Sitzungen und Mitglieds-Prüfung gelten weiter.

- Der easyVerein-Abgleich (SPEC.md § 8.2) **legt die Mitglieder vorab in Zitadel an** (Zitadel User API v2):
  - Benutzer mit bestätigter **Login-E-Mail**, d. h. der easyVerein-Adresse mit der höchsten Priorität;
  - Metadaten `easyverein_id` und `member_id`.
- **Austritt** (Status inaktiv) führt sofort zu `DeactivateUser` in Zitadel und widerruft alle Sitzungen. **Wiedereintritt** führt zu `ReactivateUser`.
- **Selbstregistrierung aus**: Wer nicht in easyVerein steht, kann sich gar nicht erst anmelden. Das ist eine klarere Botschaft als die Seite „Kein aktives Mitglied“. Die App-Prüfung aus SPEC.md F-AUTH-02 bleibt als zweite Prüfung bestehen.
- **Google-Login**:
  - Automatische Verknüpfung über die E-Mail, wenn das Google-Konto dieselbe Adresse hat. Das betrifft insbesondere die Workspace-Konten `@verein.example.org`, deren Adresse der Abgleich als Workspace-Adresse kennt.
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

- **VPS**: 8 vCPU / 16 GB RAM / 160 GB SSD, z. B. Hetzner CX42/CCX23, ca. 20–30 €/Monat. Nutzdaten auf einem LUKS2-verschlüsselten Datenträger, Entsperren per Clevis/Tang (SPEC.md NF-SEC-04).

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
| `embeddings` | eigener Dienst mit der Schnittstelle von `text-embeddings-inference` (ONNX Runtime, CPU, § 6.2), optional | 1 GB |
| `otel-collector` + `openobserve` | Traces, Logs, Metriken | 1 GB |
| `glitchtip` | optional: Fehler-Tracking nur für das Backend (Sentry-SDK-kompatibel); App und Web melden dorthin nichts (§ 9.3) | 500 MB |

### 9.2 Backups mit Point-in-Time-Recovery

- **WAL-G** im Postgres-Container:
  - kontinuierliche WAL-Archivierung nach S3 (separater Backup-Bucket, vor dem Hochladen mit libsodium verschlüsselt, Schlüssel und Ablage nach SPEC.md NF-SEC-04);
  - Basis-Backup nächtlich, aufbewahrt 30 Tage.
- **Wiederherstellung auf eine beliebige Minute** der letzten 30 Tage, z. B. „vor dem fehlerhaften Abgleich um 14:03“. Restore-Übung vierteljährlich auf Staging (Protokoll führt der Verein, [Backups](../../betrieb/backups.md)).
- **Zusätzlich** einmal pro Woche `pg_dump` als zweites, unabhängiges Format.
- **PowerSync-Bucket-Speicher** wird nicht gesichert, er wird aus Postgres neu aufgebaut. Nach einem Restore müssen die Clients neu synchronisieren; das passiert automatisch über die Erkennung durch die Sync-Version.

### 9.3 Beobachtbarkeit

- **OpenTelemetry** von Ende zu Ende:
  - API-Aufrufe mit `traceparent`;
  - FastAPI, SQLAlchemy und Worker-Jobs über die OTel-Instrumentierung;
  - Collector → **OpenObserve** (ein Container, Speicher in S3, AGPL).
- **App und Web senden nichts von selbst.** Kein Sentry-SDK im Client: Fehler hält ein Protokoll auf dem Gerät fest, das nur
  feste Ereigniscodes kennt; es verlässt das Gerät nur mit einem Bericht, den die Person unter „Fehler melden“ vollständig
  sieht und selbst abschickt, an die Vereins-Admins und nicht an Dritte (Entwurf 2026-12-22 § 3.2/3.3).
- Damit lässt sich verfolgen: „Mia tippt auf Zusagen am iPhone → Command → Transaktion → Outbox → Push an Tom“.
- **Dashboards**: Länge der Upload-Queue und Sync-Rückstand (PowerSync-Metriken), Rückstand der Outbox-Consumer, Push-Fehlerquote, Abgleich-Heartbeat, Backup-Alter.
- **Alarme** per Mail an die Admins; externer Uptime-Check wie in SPEC.md § 11.4.
- **Datenschutz**: Telemetrie ohne Inhalte (keine Nachrichtentexte, keine Namen); Mitglieds-IDs sind pseudonymisiert; Aufbewahrung 14 Tage.

### 9.4 Deployment

- Unverändert Compose mit GHCR-Images und Deployment per Release-Tag (SPEC.md § 11.2). Dazu kommen Sync-Regeln und Zitadel-Konfiguration als Dateien im Repo.
- **App-Releases**: Store-Builds über GitHub Actions; JavaScript-Korrekturen per OTA-Update.
- **Schema-Änderungen** nach dem Expand-Contract-Muster, weil alte App-Versionen im Feld noch alte Spalten bzw. Sync-Schemata erwarten. Das Sync-Schema ist versioniert, und der Client fordert bei Bedarf ein Update an („Bitte App aktualisieren“). Der Ablauf steht in § 9.5.

### 9.5 Versionen und Release-Ablauf

**Drei Versionen**, die zusammenpassen müssen:

| Version | Wo | Wer erhöht sie |
|---|---|---|
| Server (Semver) | Image-Tag, Manifest `server_version` | Release des Servers |
| App (Semver) und **Runtime-Version** | Store-Build; `runtimeVersion` nach der Fingerprint-Methode von Expo, die sich ändert, sobald sich nativer Code ändert | Release der App |
| Mindest-App-Version | Manifest `min_app_version` (SPEC-plattform § 5.1) | Contract-Schritt, s. u. |

**Regeln für Änderungen**:
- **Sync-Schema**: Neue Tabellen und Spalten sind für alte Apps unschädlich (§ 2.3, lokales Schema). **Umbenennen oder Entfernen** nur über Expand-Contract: neue Spalte zusätzlich befüllen → App-Release, das die neue Spalte nutzt → warten → alte Spalte entfernen.
- **Commands**: Neue Felder nur optional. Inkompatible Änderungen bekommen einen neuen Namen (`message.send.v2`). Der alte bleibt, bis `min_app_version` darüber liegt.
- **Warten heißt**: ≥ 95 % der aktiven Sitzungen der letzten 14 Tage laufen mit der neuen App-Version (`session.app_version`), höchstens aber 60 Tage. Danach wird `min_app_version` angehoben, und ältere Apps zeigen „Bitte App aktualisieren“ mit Store-Link. Ein Server-Endpunkt antwortet alten Apps mit `426 Upgrade Required`.
- **OTA-Updates** (`expo-updates`) erreichen nur Builds mit gleicher Runtime-Version und dienen für Korrekturen am JavaScript. Neue Funktionen, die neue Server-Fähigkeiten brauchen, fragen das Manifest (`modules`, Server-Version) ab, statt sie vorauszusetzen.

**Ablauf eines Releases**:
1. **Expand**: Migration und Server-Release (rückwärtskompatibel), auf Staging und dann Produktion.
2. **App**: Build in der CI, Verteilung über TestFlight bzw. internen Test in Google Play und den OTA-Kanal `preview` gegen Staging. Danach Store-Freigabe bzw. OTA-Kanal `production`.
3. **Contract**: frühestens nach der Wartezeit; alte Spalten bzw. Commands entfernen, `min_app_version` anheben.

**Staging**: eine zweite Instanz mit eigener Datenbank und generierten, fiktiven Daten. Sie dient auch als Demo-Instanz für die Store-Prüfung (SPEC-plattform § 7).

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
| Beobachtbarkeit | OpenTelemetry, OpenObserve; im Client nur „Fehler melden“ |
| Tests | pytest, **Hypothesis**, testcontainers; Jest/Vitest für `packages/core`; **Maestro** (native E2E) und Playwright (Web-E2E) |
| Betrieb | Docker Compose, Caddy, GitHub Actions → GHCR, EAS bzw. Fastlane für Store-Builds |

**Repo-Layout (Monorepo mit pnpm-Workspaces und uv)**:

```
clubforge/
├─ apps/mobile/          # Expo-App (iOS, Android, Web) – app/ = Expo-Router-Routen
├─ packages/core/        # Sync-Schema, Domänen-Hilfen, zod, i18n, API-Client
├─ backend/              # FastAPI, Worker, Alembic, authz.py, recurrence.py, outbox/
├─ infra/                # compose.yaml, Caddyfile, powersync/sync-rules.yaml, zitadel/, walg/, otel/
└─ docs/                 # SPEC.md, SPEC-v2-architektur.md, mockup/, adr/, ops/
```

Mit der Plattform-Entscheidung gilt die Aufteilung in Produkt-Repo `clubforge` (mit `server/` statt `backend/` und `deploy/` statt `infra/`) und Instanz-Repo des Vereins (z. B. `<org>/beispiel-instanz`) nach SPEC-plattform § 8.

---

## 11. Phasen (Anpassung von SPEC.md § 13.1)

| Phase | Variante B: was sich ändert |
|---|---|
| **0 – Spec & Mockup** | unverändert |
| **0b – Spike (2–3 Wochen bei drei Personen in Vollzeit)** | **neu**. Aufgaben S0–S15 und Messprotokoll in [`UMSETZUNG-B.md`](UMSETZUNG-B.md). Prototyp mit Expo-App (iOS, Android, Web), Zitadel-Login, PowerSync mit zwei Tabellen (Termine und Zusagen) und einem Chat; Commands über FastAPI; Offline-Test (Flugmodus); Web-Desktop-Kalender; Web Push; Suche mit `pg_search` („schwimen“). **Go/No-go-Kriterien**: Sync < 1 s, Offline-Zusage funktioniert, die Web-Desktop-Ansicht ist akzeptabel, die Sync-Regeln lassen sich mit Contract-Tests abbilden, das Team traut sich Expo zu. **Bei No-go** gilt Variante A (SPEC.md) mit B-Vorbereitung (§ 13.2); Outbox, PITR, Zitadel-Provisionierung, imgproxy und OpenTelemetry übernimmt sie trotzdem (siehe § 12) |
| **1 – Fundament** | zusätzlich: Outbox mit Dispatcher, RLS-Grundgerüst, PowerSync-Dienst, WAL-G, OTel; Zitadel-Provisionierung statt Prüfung nach dem Login |
| **2 – Pilot-Kern** | Funktionsumfang wie SPEC.md. Der Pilot läuft **direkt mit den nativen Apps** (TestFlight bzw. interner Test in Google Play) plus Web |
| **3 – Ausbau** | wie SPEC.md, dazu semantische Suche (Embeddings) und das Widget „Nächster Termin“ |
| **4 – Umstieg** | Veröffentlichung in den Stores vor dem Umstieg des ganzen Vereins |
| **5 – Später** | Anwesenheit (erledigt, Modul `attendance`), öffentlicher Kalender; die Capacitor-Phase entfällt |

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
| OpenTelemetry (§ 9.3), „Fehler melden“ in der App | Fehler auf Mitglieder-Handys werden nachvollziehbar, wenn die Person sie meldet | gering |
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
| B6 | Admin-Bereich (F-ADM) in allen Apps oder zunächst nur im Web | **zunächst nur im Web**; Rudel-Admin-Funktionen (Mitglieder, Beitrittsanfragen, Meldungen im eigenen Rudel) auch in den Apps |
| B7 | Mindestversionen der Apps | **entschieden: iOS/iPadOS 16.4, Android 10 (API 29)** nach § 3.8; iOS folgt dem Expo SDK (`expo-modules-core`), Android über `expo-build-properties` |
| B8 | PowerSync *Sync Rules* oder die neueren *Sync Streams* | **Sync Streams** (`edition: 3`) mit Zielgruppen-Spalten nach § 2.3; im Spike umgesetzt, Contract-Test grün, 12–57 Buckets pro Person |
| B9 | Umsetzung der Push-Entschlüsselung | eigenes Expo-Modul nach § 3.6; Fallback: neutraler Platzhalter ohne Inhalt, bis das Modul fertig ist |

---

## 15. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.12 | 2026-10-24 | B7 entschieden (§ 3.8, § 14): iOS/iPadOS 16.4 (Vorgabe von `expo-modules-core` in Expo SDK 57) statt iOS 16, Android 10 (API 29) |
| 0.11 | 2026-10-24 | Semantische Suche wie umgesetzt (§ 6.2, § 4.2, § 9.1): Vektoren über eine Trigger-Schlange statt über den Outbox-Consumer, eigener Dienst mit TEI-Schnittstelle statt TEI, je Verein abschaltbar, Ausweichen auf die Stichwortsuche nach 2 s |
| 0.10 | 2026-10-24 | § 13 gekürzt |
| 0.9 | 2026-10-15 | Ereignis-Katalog (§ 4.6): `NewsPublishFailed`, `NewsDeleted` |
| 0.8 | 2026-10-15 | Mitfahrten wie umgesetzt (§ 2.3): Fahrt-Chat über `participant_ids` pro Person statt Bucket pro Fahrt; eigene Fahrten und Mitfahrten halten den Termin wie eine Zusage; Mitfahrende bei eingeschränkter Teilnehmerliste wie Zusagen |
| 0.7 | 2026-10-15 | Command-Katalog (§ 4.5): Rechte von `poll.create` wie umgesetzt (Schreibrecht, `POLL_CREATE` nur in Kanal und Thema), `poll.vote` und `poll.add_option` wie Schreiben (gesperrtes Thema, Blockade) |
| 0.6 | 2026-10-12 | Selbstlöschende Nachrichten (SPEC.md F-CHAT-09): Command `conversation.set_message_ttl`, Ereignis `MessagesExpired`; verschlüsselte Datenträger und Backups (SPEC.md NF-SEC-04) in § 9.1 und § 9.2 |
| 0.5 | 2026-10-12 | Befunde aus dem Spike: Zielgruppen-Spalten für Sync Streams (§ 2.3, B8 entschieden), lückenloser Outbox-Dispatcher über `txid` (§ 4.2), mengenbasierte RLS und fail closed (§ 4.4), `pg_search` mit individuellen Abfrageplänen (§ 6.2) |
| 0.4 | 2026-10-12 | Lücken für die Umsetzung geschlossen: Sync-Regeln vollständig inkl. Strecken, Meldungen, Sanktionen, Grenzen von PowerSync und lokalem Schema (§ 2.3); Command-Queue und stabile IDs (§ 2.5, § 2.6); Login und Sitzungen in der App (§ 3.5); Push-Entschlüsselung (§ 3.6); Store-Vorgaben (§ 3.7); Mindestversionen und Entwicklung (§ 3.8); Command-Katalog mit Offline-Regeln (§ 4.5); Ereignis-Katalog (§ 4.6); Versionen und Release-Ablauf (§ 9.5); offene Entscheidungen B6–B9; Umsetzungsplan [`UMSETZUNG-B.md`](UMSETZUNG-B.md) |
| 0.3 | 2026-10-11 | Strecken und Karten in Variante B (MapLibre, PMTiles); Tabelle in § 13.4 vereinfacht |
| 0.2 | 2026-10-10 | § 13 Umstiegspfad A → B (Aufwand, verbindliche B-Vorbereitung für A, Reihenfolge A → A+ → B, Einordnung der bisherigen App) |
| 0.1 | 2026-10-08 | Erster Entwurf Variante B (local-first mit PowerSync, Expo, Outbox, RLS, pg_search/pgvector, Zitadel-Provisionierung, tus/imgproxy, WAL-G/PITR, OpenTelemetry); ohne k3s/GitOps und ReBAC |
