# clubforge – Umsetzungsplan Variante B

> Status: **Entwurf v0.10** · Stand: 2026-10-23 (Umsetzung: Version 0.2.3)
>
> Grundlage: [`SPEC.md`](SPEC.md) v0.5 (Fachlichkeit), [`SPEC-v2-architektur.md`](SPEC-v2-architektur.md) v0.4 (Variante B), [`SPEC-plattform.md`](SPEC-plattform.md) v0.2 (clubforge)

Dieses Dokument sagt, **in welcher Reihenfolge** Variante B gebaut wird, **was vorher organisiert sein muss** und **woran wir merken, dass ein Schritt fertig ist**. Die Fachlichkeit steht in den Specs. Hier stehen nur Verweise darauf.

---

## 0. Überblick

| Phase | Inhalt | Meilenstein |
|---|---|---|
| **0a – Vorbereitung** | Konten, Geräte, Server; läuft parallel zu allem anderen (§ 1) | Apple-, Google- und Expo-Konto des Vereins nutzbar |
| **0b – Spike** | Prototyp mit Messprotokoll und Go/No-go (§ 3) | **Go/No-go-Entscheidung**, ADR 0001 |
| **1 – Fundament** | Repo, CI, Datenmodell, Rechte in drei Schichten, Outbox, Login, Medien, Betrieb, Push-Gateway (§ 4) | **M1**: Ein echtes Mitglied meldet sich auf iPhone, Android und im Web an |
| **2 – Pilot-Kern** | zwölf fachliche Scheiben (§ 5) | **M2**: Pilot-Rudel startet mit TestFlight, internem Test in Google Play und Web |
| **3 – Ausbau** | Mitfahrten, Umfragen, Neuigkeiten, Strecken, Moderation vollständig … (§ 6) | **M3**: alle Funktionen der ersten Version |
| **4 – Veröffentlichung und Umstieg** | Store-Freigabe, Onboarding des Vereins (§ 7) | **M4**: bisherige App abgeschaltet |

Die **Kalenderzeit** hängt davon ab, wie viele Freiwillige wie viel Zeit haben. Deshalb stehen hier Größen statt Termine. Nach dem Spike wird aus der dort gemessenen Geschwindigkeit eine Terminplanung für Phase 1 und 2 (Aufgabe S15).

**Größen**: S ≈ 1–2 Personentage, M ≈ 3–5, L ≈ 6–10.

---

## 1. Vorbereitung ohne Code (Phase 0a, sofort starten)

Einige Konten haben Wochen Vorlauf und blockieren sonst den Spike. Anders als in SPEC.md § 13.5 Punkt 10 (Apple und Google erst in Phase 5) werden sie in Variante B **sofort** gebraucht.

| # | Aufgabe | Wer | Vorlauf | Gebraucht für |
|---|---|---|---|---|
| V1 | **D-U-N-S-Nummer** für den Verein beantragen (kostenlos) | Vorstand | Tage bis Wochen | V2, V3 |
| V2 | **Apple Developer Program als Organisation** (99 $/Jahr); Gebührenbefreiung für Gemeinnützige prüfen (SPEC-plattform P4); zwei Personen mit Zugang (B5) | Vorstand + Store-Verantwortliche | Wochen | iPhone-Tests ohne Mac, TestFlight, APNs-Schlüssel (S8, S14) |
| V3 | **Google Play Console als Organisationskonto** (25 $ einmalig) | Store-Verantwortliche | Tage | interner Test (S14). Die Pflicht zum geschlossenen Test vor der Veröffentlichung gilt nach unserem Stand nur für neue **private** Konten; bei der Anmeldung bestätigen |
| V4 | **Expo-Konto** als Organisation (EAS, anfangs kostenloser Tarif, B4) | Admin | sofort | Builds (S14) |
| V5 | **Firebase-Projekt** (Spark-Tarif) für FCM | Admin | sofort | Android-Push (S8) |
| V6 | **Hetzner-Projekt** auf den Verein, kleiner Testserver und Object Storage (SPEC.md offener Punkt 1) | Admin | sofort | S1, Staging |
| V7 | **Domain** für zentrale Dienste: Arbeitstitel `clubforge.org` oder vorläufige Subdomain bis zur Namensentscheidung (SPEC-plattform P1) | Vorstand | sofort | Push-Gateway, Links, Demo |
| V8 | **GitHub-Organisation** für das Produkt mit zwei Owner:innen (SPEC-plattform § 8) | Owner | sofort | S1 |
| V9 | **Geräte**: mindestens ein Mac im Team; Projekt-Testgeräte: älteres iPhone mit iOS 16.4, günstiges Android-Gerät mit Android 10–12 | Team | – | S8, S13, S14 |
| V10 | Google-Workspace-Admin: OAuth-Client für den Google-Login in Zitadel (SPEC.md offener Punkt 5) | GWS-Admin | Tage | Phase 1 (im Spike reichen Testnutzer mit Passwort) |
| V11 | easyVerein-Lese-Token für die Beispiel-Instanz (SPEC.md offener Punkt 6) | Mitgliederverwaltung | Tage | Phase 1 |

---

## 2. Arbeitsweise

### 2.1 Vertikale Scheiben

Gebaut wird in **fachlichen Scheiben**, nicht in Schichten. Eine Scheibe ist erst fertig, wenn alle Punkte der Definition of Done erfüllt sind:

- [ ] **Commands** nach SPEC-v2 § 4.5 mit Pydantic-Schema, idempotent, Fehler mit stabilem `code`
- [ ] **Rechte** in drei Schichten: Regel in `authz.py`, RLS-Policy, Sync-Regel bzw. Zielgruppen-Spalten (SPEC-v2 § 2.3)
- [ ] **Contract-Test** (SPEC-v2 § 5.3) für die neuen Tabellen grün
- [ ] **Ereignisse** nach SPEC-v2 § 4.6 und die dazugehörigen Benachrichtigungsregeln
- [ ] **Tests**: pytest für Services, bei Serien Hypothesis, bei Plätzen der Nebenläufigkeitstest (SPEC-v2 § 5.2)
- [ ] **Domänen-Hooks** in `packages/core`, Bildschirme in `apps/mobile`; geprüft auf iOS, Android und Web
- [ ] **Offline-Verhalten** wie in der Spalte „Offline“ des Command-Katalogs, inkl. Ablehnung und Rücknahme
- [ ] **i18n** Deutsch und Englisch, Dark Mode, Screenreader-Labels, Touch-Ziele ≥ 44 px
- [ ] **E2E**: Maestro-Flow (App) bzw. Playwright (Web) für den Hauptablauf
- [ ] Changelog-Eintrag; bei Architekturentscheidungen ein ADR in `docs/adr/`

### 2.2 Rollen

| Rolle | Aufgabe | Personen |
|---|---|---|
| Produkt | Specs pflegen, Scheiben schneiden, abnehmen, Pilot betreuen | 1 |
| Server | FastAPI, Datenmodell, Rechte, Outbox, Sync-Regeln | 1–2 |
| App | Expo, `packages/core`, Bildschirme, natives Push-Modul (braucht Mac) | 1–2 |
| Betrieb | Server, Backups, Beobachtbarkeit, Push-Gateway | 1 |
| Store | Konten, Builds, Store-Einträge, Prüfungen (B5) | 2 (Vertretung) |
| Moderation | Verhaltensregeln, Meldungen im Pilot | Vorstand bzw. Rudel-Admins |

Rollen dürfen sich überschneiden. Wichtig ist, dass **jede Rolle eine Vertretung hat**.

### 2.3 Mit Claude Code arbeiten

- `AGENTS.md` (mit `CLAUDE.md` als Verweis) im Produkt-Repo: Prüf-Schritte, Architekturregeln, Fallstricke (NF-MAINT-01). Insbesondere: keine Datenzugriffe an den Domänen-Hooks vorbei, keine Rechteprüfung außerhalb von `authz.py`, jede Tabelle braucht Zielgruppen-Spalten oder einen Grund, warum sie nicht synchronisiert wird.
- Jede Scheibe ist ein GitHub-Issue mit der Checkliste aus § 2.1 und den Spec-IDs (z. B. F-RSVP-03). Commits und PRs nennen die IDs.
- Jeder PR braucht die Freigabe einer zweiten Person, und die CI muss grün sein.

---

## 3. Phase 0b – Spike

**Ziel**: Mit möglichst wenig Code herausfinden, ob Variante B für dieses Team trägt. Der Code des Spikes darf weggeworfen werden; die Erkenntnisse, das Repo-Gerüst und die Testwerkzeuge bleiben.

**Ausschnitt**: `member`, `rudel`, `rudel_membership`, `event` (nur Einzeltermine und eine wöchentliche Serie), `occurrence`, `commitment`, `occurrence_stats`, `conversation` (Kanal, Event-Chat), `message`, `message_reaction`, `notification`, `session`, `domain_event`.

### 3.1 Aufgaben

**Pflicht** = nötig für die Go/No-go-Entscheidung. **Kann** = prüft Plattform-Aspekte (SPEC-plattform § 9) und darf in Phase 1 rutschen.

| ID | Aufgabe | Fertig, wenn | Größe | Art |
|---|---|---|---|---|
| S0 | Vorbereitung prüfen | V2–V6 und V9 erledigt oder mit Datum zugesagt; sonst Ersatz festgelegt (z. B. iOS nur im Simulator auf dem Mac) | S | Pflicht |
| S1 | **Repo-Gerüst** `clubforge`: pnpm-Workspaces und uv, `apps/mobile` (Expo Router, `expo-dev-client`), `packages/core`, `server/` (FastAPI, Alembic), `deploy/compose.yaml` mit ParadeDB-Postgres (`wal_level=logical`), PowerSync, Zitadel und Caddy; CI mit Lint und Tests; `AGENTS.md`. **Alles läuft in Docker-Containern** (Abhängigkeiten installieren, Tests, Web-Export, E2E); lokal braucht es nur Docker. Ausnahme: native iOS- und Android-Builds (Xcode bzw. EAS) | `deploy/gen-env.sh` und `docker compose up` starten alles auf einem frischen Rechner nach README; Tests laufen per `docker compose --profile tools run --rm tests` | M | Pflicht |
| S2 | **Datenmodell-Ausschnitt** mit Zielgruppen-Spalten und `in_window`; **Testverein-Generator** (fiktive Daten: 400 Mitglieder, 100 Rudel aller Sichtbarkeiten, Serien, 100.000 Nachrichten) | Migration läuft; Generator erzeugt reproduzierbar denselben Verein aus einem Seed | M | Pflicht |
| S3 | **Login** nach SPEC-v2 § 3.5: Zitadel-Init (Organisation, Projekt, Native- und Web-App, Testnutzer), PKCE in der App, `/auth/native/session`, Refresh mit Rotation, Cookie-Sitzung im Web, Access-Token für PowerSync | Anmelden, App beenden, nach 10 min wieder öffnen ohne erneuten Login; Sitzung im Backend beenden → App zeigt „Zugang beendet“ und löscht die lokalen Daten | L | Pflicht |
| S4 | **Vereinswahl** mit Instanz-Manifest und dynamischem Theme (SPEC-plattform § 5) | App verbindet sich per Adresse mit zwei lokalen Instanzen mit unterschiedlichen Farben und Begriffen; Daten bleiben getrennt | M | Kann |
| S5 | **Sync**: Regeln für `me`, Verein, Rudel und Person nach SPEC-v2 § 2.3 (keine Buckets pro Termin, siehe Befund dort); lokales Schema; Bildschirme Kalenderliste, Termin-Detail mit Zusage, Kanal-Chat (nach Mockup, ohne Feinschliff); **Sync Rules und Sync Streams vergleichen (B8)** | Termin für zwei Rudel erscheint bei Mitgliedern beider Rudel und bei niemandem sonst; privater Termin nur bei Eingeladenen | L | Pflicht |
| S6 | **Commands** `commitment.set` (mit Limit, Warteliste, Zeilensperre), `message.send`, `reaction.set`; Command-Queue und Connector nach SPEC-v2 § 2.5; Rücknahme bei Ablehnung | Offline zugesagt, Limit inzwischen voll → nach Wiederverbinden steht „Warteliste Platz n“ mit Hinweis; abgelehnter Command blockiert die Queue nicht | M | Pflicht |
| S7 | **Outbox** mit Dispatcher, Watermark und einem Consumer `notifications`, der nur die Glocke befüllt | Zusage durch Verantwortliche:n erscheint in der Glocke der betroffenen Person; Consumer neu abspielen erzeugt keine Dubletten | S | Kann |
| S8 | **Push über das Gateway**: minimales Gateway (`services/push-gateway`), Registrierung in der App, Versand als Web Push; (a) Anzeige mit neutralem Platzhalter, (b) Entschlüsselung nach SPEC-v2 § 3.6 | (a) **Pflicht**: Push kommt bei beendeter App auf iPhone und Android an. (b) **Kann**: Klartext erscheint, Testvektoren in Swift, Kotlin und Python grün | L | Pflicht (a) / Kann (b) |
| S9 | **Web am Desktop**: Wochenansicht des Kalenders, Chat mit Seitenleiste, Web Push über eigenen Service Worker, Tastatur und Screenreader-Stichprobe (VoiceOver, NVDA) | Drei Personen aus dem Verein bewerten die Desktop-Ansicht als „akzeptabel“; keine Blocker in der Barrierefreiheit | M | Pflicht |
| S10 | **Suche**: `pg_search` mit deutschem Stemmer, Tippfehlern und Präfix; Berechtigung per SQL; lokale FTS5-Suche im Gerät | Kriterien aus § 3.2 erfüllt oder Ausweichweg Meilisearch begründet (B3) | M | Pflicht |
| S11 | **Contract-Test-Prototyp**: für den Testverein pro Mitglied die Mengen aus `authz.py`, RLS, Sync-Regeln und Suche vergleichen | Test läuft in der CI und findet einen absichtlich eingebauten Fehler in einer Sync-Regel | M | Pflicht |
| S12 | **Integrationen von außen** (SPEC-plattform § 4.4; ersetzt seit SPEC-plattform v0.3 das Beispiel-Plugin der Stufe 4): Dienstkonten mit eng begrenzten, widerrufbaren Tokens, signierte Webhooks aus der Outbox, Erweiterungsdaten (`extension_record` mit Zielgruppe vom Besitzer) und feste Anzeige-Bausteine (Karte auf der Startseite, Abschnitt im Termin, Menüeintrag). **Stand: umgesetzt in 0.2.0 (Web), siehe § 5** | Eine externe Integration schreibt über ein Dienstkonto Erweiterungsdaten zu einem Termin; sie erscheinen als Abschnitt im Termin bei genau den Personen, die den Termin sehen, ohne neuen App-Build; ein Webhook zu `CommitmentChanged` kommt signiert beim Ziel an | M | Kann |
| S13 | **Messungen** nach § 3.2 auf den Testgeräten | Protokoll in `docs/adr/0001-variante-b.md` | S | Pflicht |
| S14 | **Builds und Verteilung**: Development Builds über EAS für iOS und Android; je einmal TestFlight (intern) und interner Test in Google Play | Zwei Personen ohne Mac installieren die App auf ihrem iPhone bzw. Android-Gerät | M | Pflicht |
| S15 | **Auswertung**: Go/No-go, ADR 0001, Entscheidungen B1–B4 und B7–B9, Schätzung und Terminplanung für Phase 1 und 2 aus der gemessenen Geschwindigkeit | Vorstand ist informiert, Entscheidung protokolliert | S | Pflicht |

**Umfang**: Pflichtteil rund 40–45 Personentage, mit den Kann-Aufgaben rund 55–60. Das entspricht den 2–3 Wochen aus SPEC-v2 § 11 nur bei etwa drei Personen in Vollzeit; in Freizeit entsprechend länger.

### 3.2 Messprotokoll und Go/No-go

| Kriterium | Messung | Go, wenn | Bei Verfehlen |
|---|---|---|---|
| Sync-Latenz | Zusage auf Gerät A bis Anzeige auf Gerät B, 50 Versuche, WLAN und Mobilfunk | p95 < 1 s | **No-go** |
| Offline-Zusage | Flugmodus, zusagen, App beenden, neu starten, Netz an | 10 von 10 übertragen, keine Dublette | **No-go** |
| Ablehnung | offline zusagen, während ein anderes Gerät den letzten Platz belegt | richtiger Endzustand mit Hinweis, Queue läuft weiter | **No-go** |
| Rechte im Sync | Contract-Test (S11) mit Termin für zwei Rudel, privatem Termin, privatem Rudel, Austritt | alle vier Mengen gleich | **No-go**, wenn nur mit Umbauten am Fachmodell lösbar |
| App-Start offline | Kaltstart bis nutzbare Startseite auf dem älteren Testgerät | < 1 s (NF-OFF-B4) | Optimieren; No-go erst ab > 3 s |
| Lokale Datenbank | Person in 8 Rudeln im generierten Testverein | < 50 MB | Fenster verkleinern |
| Suche | „schwimen“ findet „Schwimmtraining“; p95 bei 100.000 Nachrichten | p95 < 100 ms | Ausweichweg Meilisearch (B3) |
| Web am Desktop | Bewertung aus S9 | „akzeptabel“ | Ausweichweg eigene React-DOM-Oberfläche (SPEC-v2 § 3.2, B2) |
| Push | S8 (a) | kommt an | ohne Push kein Pilot; Aufwand neu schätzen |
| Team | mindestens zwei Personen haben selbstständig einen Bildschirm in Expo gebaut | ja | **No-go** |

**Bei No-go** gilt Variante A mit B-Vorbereitung (SPEC-v2 § 13.2). Repo-Gerüst, Datenmodell, Outbox, Login und Contract-Tests aus dem Spike werden weiterverwendet.

---

## 4. Phase 1 – Fundament

| ID | Inhalt | Fertig, wenn |
|---|---|---|
| F1 | **CI und Builds**: Lint, Typprüfung, pytest mit Postgres, Contract-Tests, Vitest für `packages/core`, Maestro-Flows im Android-Emulator (jeder PR) und im iOS-Simulator (nächtlich), Playwright für Web, EAS-Builds bei Release-Tags, Images nach GHCR, Renovate, Trivy | ein PR durchläuft alles in < 20 min |
| F2 | **Datenmodell vollständig** nach SPEC.md § 6.2 mit den Ergänzungen aus SPEC-v2 (Zielgruppen-Spalten, `in_window`, `occurrence_stats`, `poll_result`, `moderation_state`, `domain_event`, `event_consumer_offset`, `command_log`, Sitzungsfelder) | Migrationen mit Downgrade; Testverein-Generator deckt alle Tabellen ab |
| F3 | **Rechte in drei Schichten**: `authz.py`, SQL-Hilfsfunktionen und RLS, Sync-Regeln; Contract-Test-Rahmen für alle Tabellen | SPEC.md § 4.3 als Testmatrix vollständig grün |
| F4 | **Outbox**: Dispatcher, Consumer-Rahmen, Wiederabspielen, Metriken | Ausfall des Workers verliert keine Ereignisse (Test) |
| F5 | **Identität**: easyVerein-Adapter, Zitadel-Provisionierung (SPEC-v2 § 7), Sitzungen für Web und App (§ 3.5), Sitzungsliste, App-Zugang sperren | Austritt in easyVerein sperrt binnen 1 h und beendet den Sync binnen 5 min danach |
| F6 | **App-Rahmen**: Navigation nach Mockup, Design-Tokens aus dem Manifest, i18n de/en, Vereinswahl, Onboarding-Gerüst, Fehler an GlitchTip, OTA-Kanäle | App sieht auf allen drei Plattformen aus wie das Mockup (leere Zustände) |
| F7 | **Medien**: tusd mit Rechte-Hooks, imgproxy mit signierten URLs, `file`/`attachment`, Bild-Cache in der App | Bild-Upload setzt nach Funkloch fort (NF-OFF-B3) |
| F8 | **Betrieb**: Compose für Produktion und Staging, verschlüsselte Datenträger mit Clevis/Tang, WAL-G mit PITR und verschlüsselten Backups (SPEC.md NF-SEC-04), OpenTelemetry und OpenObserve, Alarme, Restore-Übung | erste Restore-Übung mit dem Schlüssel aus dem Passwortmanager protokolliert; Neustart entsperrt automatisch |
| F9 | **Zentrale Dienste**: Push-Gateway produktiv, Link-Weiterleitung `join.`/`open.` mit `apple-app-site-association` und `assetlinks.json`, Demo-Instanz mit nächtlichem Zurücksetzen | Einladungslink öffnet die App im richtigen Verein |
| F10 | **Push-Entschlüsselung** nach SPEC-v2 § 3.6, falls im Spike nur Teil (a) fertig wurde | Klartext-Push auf beiden Plattformen |

**M1**: Ein echtes Mitglied meldet sich auf iPhone, Android und im Web an und sieht das leere Gerüst. Ausgetretene kommen nicht hinein.

---

## 5. Phase 2 – Pilot-Kern

Reihenfolge so, dass jede Scheibe auf der vorigen aufbaut und früh etwas Benutzbares entsteht.

Die Stand-Zeilen geben den Stand ihres Datums wieder. Wo sich ein „Offen“ seitdem erledigt hat, steht das in einem
**Nachtrag 0.2.3**; was heute noch offen ist, fasst die Liste unter der Tabelle zusammen.

> **Stand 2026-10-12** (Repo `clubforge`): P2, P3 und P9 sind im Web umgesetzt und durch Server-, Contract- und E2E-Tests abgedeckt. Noch offen sind bei allen dreien die Prüfung auf iOS und Android, i18n (Englisch) und die Maestro-Flows. **Nachtrag 0.2.3**: Englisch gibt es seit 0.2.2. iOS, Android und Maestro: siehe die Liste unter der Tabelle.
>
> **Stand 2026-10-15**: Aus Phase 3 ist A1 (Mitfahrten mit Fahrt-Chat, F-RIDE-01…04) im Web umgesetzt: Anbieten, Zusteigen und Aussteigen offline über die Command-Queue, Plätze serverseitig unter Sperre geprüft, Fahrt-Chat mit Lesegrenze für Ausgestiegene, Benachrichtigungen nach der Matrix, Hinweis in der Terminliste; abgedeckt durch Server-, Contract- und E2E-Tests (`20-mitfahrten`). Offen: Mitfahrten in der Suche (F-SRCH-01), iOS/Android, i18n, Maestro. **Nachtrag 0.2.3**: i18n erledigt (0.2.2); Mitfahrten in der Suche weiter offen.
>
> **Stand 2026-10-15**: A2 (Umfragen und Terminfindung, F-POLL-01…03, dazu F-HOME AK5 „Offene Umfragen“) ist vorgezogen und im Web umgesetzt, abgedeckt durch Server-, Contract- und E2E-Tests (`21-umfragen`). Bewusste Abweichung: „Ergebnis nach eigener Stimme“ setzt nur die App durch. Offen wie oben: iOS/Android, i18n, Maestro. **Nachtrag 0.2.3**: i18n erledigt (0.2.2).
>
> **Stand 2026-10-15**: P6 (Melden, Moderation und Verhaltensregeln, F-CHAT-08 AK1–11, F-ADM-06) ist im Web umgesetzt: Melden offline, Zuständigkeit Rudel-/Vereins-Admins mit Eskalation nach 48 h, Prüfansicht und Warteschlange online (Vereins-Admins unter `/admin/meldungen`, Rudel-Admins auf der Rudel-Seite), Entscheidungen mit Verwarnung, Schreibsperre und App-Sperre, Verhaltensregeln mit Bestätigung, Audit-Log (`audit_log`, Migration `0021`); abgedeckt durch Server-, Contract- und E2E-Tests (`24-moderation`). Abweichungen: kein Bearbeitungsverlauf in der Prüfansicht (es gibt noch keine `message_edit`-Tabelle), Profile entfernen den Text „Über mich“ und, seit den Anhängen, das Profilbild, Event-Chats von Terminen mehrerer Rudel prüfen die Vereins-Admins. Neuigkeiten sind Meldeziel (Entfernen zieht sie zurück und leert den Text, ohne „Wird geprüft“); Anhänge kommen mit ihrer Funktion dazu. Offen wie oben: iOS/Android, i18n, Maestro. **Nachtrag 0.2.3**: i18n erledigt (0.2.2), Anhänge sind seit 0.2.0 Meldeziel; der Bearbeitungsverlauf fehlt weiter. **Nachtrag nach 0.3.0**: Bearbeitungsverlauf in der Prüfansicht (`message_edit`, Migration 0039, nur über `cf_reported_message_edits`).

> **Stand 2026-10-15, A3 Neuigkeiten** (F-NEWS-01/02, Migration 0016): im Web umgesetzt mit Server-, Contract- und E2E-Test (`23-neuigkeiten`). Schreiben an Verein oder Rudel, Entwurf, zeitgesteuert (Worker-Job), Anheften, „Wichtig“ mit bestätigter Empfängerzahl und erzwungener Mail, Reaktionen, Kommentare als Unterhaltung `news`, Suche. Offen: Bilder und Anhänge (kommen mit „Anhänge“), Mail-Digest (A5, gibt es noch nicht), Karte im Rudel-Kanal (F-RUD-02 AK3), Prüfung auf iOS und Android. **Nachtrag 0.2.3**: Anhänge und Mail-Digest kamen noch in 0.2.0. F-RUD-02 AK3 ist mit Abweichung umgesetzt: Neuigkeiten einer Gruppe stehen auf der Gruppenseite im Reiter „Infos“ (mit „Schreiben“ für Berechtigte), nicht als Karte oben im Kanal. **Nachtrag nach 0.3.0**: Dazu steht die angeheftete oder neueste Neuigkeit der letzten 14 Tage als Karte oben im Kanal (auf dem Gerät wegklickbar).

> **Stand 2026-10-15 (Wartung)**: F-ADM-10 (Systemhinweise) und Wartungsfenster (NF-AVAIL-01) sind umgesetzt: Banner aus dem Sync, ohne Server entschieden (vorher, während, überzogen), Admin-Seite im Web, `deploy/maintenance.sh`, `update.sh --announce`, 503 mit `Retry-After` über Caddy. Aus Phase 3 ist A4 (Gäste, F-RSVP-04) umgesetzt, mit Nachrücken nach Platzbedarf. Server-, Contract- und E2E-Tests (`22-wartung-gaeste`). Offen: Gäste je Termin abweichend einstellen, CSV-Export der Teilnehmerliste (F-RSVP-05), übriger Admin-Bereich (P11). **Nachtrag 0.2.3**: CSV-Export und Admin-Bereich kamen noch in 0.2.0. Gäste lassen sich weiter nur am Event einstellen (`event.allow_guests`/`max_guests`), nicht je Termin.

> **Stand 2026-10-15 (Integrationen)**: SPEC-plattform § 4.4 ist im Web umgesetzt: Dienstkonten mit Rechten, Rudel-Beschränkung, Tokens (Hash, Ablauf, Widerruf, Rate-Limit), Integrations-API mit OpenAPI, Erweiterungsdaten mit Sichtbarkeit vom Besitzer und Sync, Anzeige-Bausteine (Karte, Abschnitt, Menü, Knopf als Webhook), Benachrichtigungen, Webhooks mit Signatur, Wiederholung, SSRF-Schutz und Zustell-Log, Admin-Seite, Doku mit Beispiel (Migration `0026`); Server-, Contract-, Vitest- und E2E-Tests (`29-integrationen`). Offen: Einhängen in den Admin-Bereich und Modulschalter, iOS/Android, i18n. **Nachtrag 0.2.3**: Admin-Bereich und Modulschalter `integrations` (standardmäßig aus) seit 0.2.0, i18n seit 0.2.2; seit 0.2.1 zeigen Integrationen den Namen des Dienstkontos.

> **Stand 2026-10-15 (Digest, Onboarding, Export, Google-Kalender)**: A5 Mail-Digest (F-NOT-01/03, SPEC § 5 Spalte D) ist umgesetzt: täglich 07:00 oder wöchentlich montags (Europe/Berlin), je Person einstellbar (Standard wöchentlich), gruppiert nach nächsten Terminen, neuen Terminen, Neuigkeiten, Mitfahrten, offenen Umfragen und ungelesenen Nachrichten; leer wird nichts verschickt, Texte selbstlöschender Nachrichten nie, `List-Unsubscribe` setzt auf „aus“ (Worker-Job, Zeile in `notification_delivery`, Migration 0029). Aus P10 ist das Onboarding (F-AUTH-04) umgesetzt: Begrüßung, Rudel entdecken, Mitteilungen, Verhaltensregeln, Mail-Zusammenfassung; einmalig, überspringbar, im Profil erneut aufrufbar (E2E `31-onboarding`). F-RSVP-05 AK2 (CSV-Export für Verantwortliche und Rudel-Admins, Audit) mit E2E `32-teilnehmer-export`. A6 Google-Kalender (F-CAL-02) als optionales Modul `gcal`: Service Account verschlüsselt in der DB, Kalender je Rudel/Abteilung/gemeinsam, nur Vereins- und offene Rudel-Termine, Verwaltung unter `/admin/google-kalender`, Anleitung `docs/betrieb/google-kalender.md`; getestet gegen ein gemocktes Google. Abweichungen: im Onboarding nur der Anzeigename, Freigaben je Feld über den Link „Profil bearbeiten“, kein Profilbild (AK2, gibt es noch nicht); der Modul-Schalter kommt mit dem Admin-Bereich (P11); bis dahin ist `gcal` aus, solange nichts eingerichtet ist. Offen wie oben: iOS/Android, i18n, Maestro. **Nachtrag 0.2.3**: Modulschalter `gcal` (standardmäßig aus) seit 0.2.0, i18n seit 0.2.2. Profilbilder gibt es seit 0.2.0, im Onboarding aber weiterhin nicht (F-AUTH-04 AK2). Google-Kalender ist weiter nur gegen den Mock getestet.

> **Stand 2026-10-15, Anhänge** (F-EVT-10/11, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04, SPEC.md § 8.7, Migration 0022): im Web umgesetzt mit Server-, Contract- und E2E-Test (`25-anhaenge`). Upload über REST mit Prüfung per Magic Bytes, Bilder als WebP ohne EXIF, Download über kurzlebige URL nach der Rechteprüfung, Löschen per Worker, GPX-Auswertung mit Höhenprofil und „Start und Ziel ausblenden“, Benachrichtigung „Strecke hinzugefügt oder geändert“, Profilbild. S3 ist optional (Hetzner produktiv, VaultS3 im Testsystem); ohne S3 meldet das Manifest `attachments: false`. Abweichungen: GPX wird beim Upload ausgewertet statt im Worker, Profilbilder werden auf dem Server mittig zugeschnitten; F-EVT-11 AK6 enger: wohlgeformtes GPX ohne Strecke bleibt Anhang (neu geschrieben, nie roh), Dateien ohne GPX-Inhalt und Strecken über 100.000 Punkte werden abgelehnt (Review: XSS über roh ausgelieferte „GPX“). Nach dem Review außerdem: nur WebP inline, sonst Download mit `nosniff`/CSP bzw. mitsignierten Antwort-Headern, 25 Megapixel, zwei Bilder gleichzeitig, Upload-Kontingent (50 Dateien/200 MB in 24 h), verwaiste Uploads nach 7 Tagen, Anhänge im Snapshot und in der Prüfansicht gemeldeter Nachrichten, Profil entfernen nimmt das Profilbild mit, Profilbilder nur aktiver Mitglieder. Nachrichten dürfen nur aus Anhängen bestehen (Vorschau „📷 Foto“ bzw. „📎 Datei“). Anhänge sind Meldeziel der Moderation (zuständig wie ihr Besitzer); entfernte Neuigkeiten und Nachrichten nehmen ihre Anhänge mit. Nativ wählt die App über expo-image-picker (Kamera, Mediathek; HEIC exportiert iOS dabei als JPEG) und expo-document-picker; geprüft sind dort nur Typecheck und Web. Offen: Kartenkacheln (Karte zeigt nur die Linie), PDF-Vorschau, Suchgruppe „Dateien“, HEIC aus der Dateien-App, Prüfung auf iOS und Android. **Nachtrag 0.2.3**: Kacheln und PDF-Vorschau kamen noch in 0.2.0 (A7). Weiter offen: Suchgruppe „Dateien“, HEIC aus der Dateien-App (aus der Mediathek kommt JPEG), ein Test gegen das echte Hetzner Object Storage.

> **Stand 2026-10-15 (Admin-Bereich, P11)**: Vereinskonfiguration `club_setting` (Migration 0023) mit Begriffen für alle sechs Grundbegriffe, Marke samt Logos in der DB (auch für die Zitadel-Anmeldeseite über einen Worker-Consumer), Modulschaltern (App blendet aus, Server antwortet `module_disabled`), Infoseiten und Links, Standards für Termine und Benachrichtigungen, Profilfeldern und Sportarten. Verwaltung im Web: F-ADM-01, -02, -05 (mit App-Sperre der Moderation), -07, -08, -09 (Protokoll über `audit_log` der Moderation, auch für Wartung und Hinweise); F-ADM-03/04 als Platzhalter. Server-, Contract-, Vitest- und E2E-Tests (`26-admin`). Das Modul „Anhänge“ hängt am Dateispeicher (ohne S3 nicht verfügbar, Manifest `unavailable`). Offen: Logo-Upload nur im Web.

> **Stand 2026-10-15 (Mitgliederquelle)**: Aus Phase 1 ist F5 zum großen Teil umgesetzt, aus P11 F-ADM-03/04: Abgleich mit easyVerein (stündlich, eigener Client für API v2.0, Schlüssel verschlüsselt in der DB und vom Worker erneuert) oder CSV, Probelauf mit Bericht, Löschschutz > 5 %, Konflikte mit Auflösung einer abgelehnten Anmeldung, Login über alle Adressen der Quelle, Provisionierung nach Zitadel (SPEC-v2 § 7, mit Einladung), SMTP für Zitadel im Bootstrap, Admin-Seite im Web (Migration 0024, E2E `27-mitgliederquelle`). Abweichung: Vereins-Admins, die in der Quelle fehlen, werden nicht deaktiviert (Konflikt). Offen: Anonymisieren nach 30 Tagen, Info-Mail bei Adressänderung, Anmeldung nur per Mail-Code (geht mit Login V2 nicht, Skizze in `docs/betrieb/mitgliederquelle.md`), Einhängen in Audit-Log und Admin-Bereich. **Nachtrag 0.2.3**: Die Anonymisierung kam noch in 0.2.0 (Datenschutz), ebenso die Mitgliederquelle in der Admin-Übersicht; das Protokoll benennt Abgleiche seit 0.2.1. Weiter offen: Info-Mail bei Adressänderung, Anmeldung nur per Mail-Code.

> **Stand 2026-10-15, Karten und PDF-Vorschau** (A7, F-EVT-09/10/11, SPEC.md § 8.8, Migration 0025): im Web umgesetzt mit Server-, Vitest- und E2E-Test (`28-karten`). `deploy/maps.sh` lädt einen Ausschnitt der Protomaps-Basemap (Region oder Rechteck) samt Schriften und Sprites in das Volume `maps-data`, Caddy liefert ihn unter `/maps/` mit Range-Requests aus, das Manifest meldet `maps` (sonst `false`). Strecken-Karte mit Start/Ziel (ausgeblendet, wenn gekürzt), Punkt aus dem Höhenprofil, Zoom auf die Strecke, Vollbild; Vereinsort am Termin und Treffpunkt einer Mitfahrt mit kleiner Karte und „Route planen“ (Kartenapp des Systems). Ohne Kacheln, offline oder bei einem Kartenfehler bleibt die Linie ohne Hintergrund. PDF-Vorschau: erst für angehängte Dateien; der Dienst `pdfrender` (dasselbe Image, ohne Netz und Geheimnisse, read-only, eigene UID) rendert die erste Seite mit `pdftoppm` über `prlimit` (Zeit-, CPU-, Speicher- und Ausgabelimit, ohne Shell), der Worker reicht die Datei in eigenem Faden über ein tmpfs-Volume durch und legt die WebP-Variante `preview` in S3 ab. Karten nur vom eigenen Server (volle URLs schalten sie ab). Abweichungen: Kacheln liegen in einem Volume statt im Object Storage (Range-Requests, keine öffentliche Bucket-Freigabe; begründet in `docs/betrieb/karten.md`); die PDF-Vorschau kommt über dieselbe kurzlebige URL wie andere Varianten statt über imgproxy (SPEC-v2 § 9). Nativ nutzt die App `@maplibre/maplibre-react-native` (braucht einen neuen App-Build); geprüft sind dort nur Typecheck und Web. Den Vereinsort wählt das Termin-Formular aus der Liste der Orte (Freitext „Ort“ bleibt daneben). Offen: Prüfung auf iOS und Android, Karte im Rudel-Kanal. **Nachtrag 0.2.3**: „Karte im Rudel-Kanal“ ist F-RUD-02 AK3 (Neuigkeiten, keine Landkarte), siehe A3. Die Karte nativ (MapLibre Native) ist auf Geräten noch nicht geprüft.

> **Stand 2026-10-15 (Datenschutz)**: Aus P12 „Konto und Daten löschen“ (SPEC-v2 § 3.7) und aus SPEC.md § 10.4/10.5 Anonymisierung nach 30 Tagen, Aufbewahrungsfristen, Datenexport und Datenschutzseite (Migration 0027, E2E `30-datenschutz`): Löschanfrage an die Vereins-Admins mit Art.-17-Wunsch, Admin-Liste, öffentliche Seiten `/konto-loeschen` und `/datenschutz` aus der Vereinskonfiguration, Manifest `legal`, Export als ZIP über den Worker mit signiertem Link. Offen: Profilbild und gelöschte Dateien (kommen mit den Anhängen), Frist für `domain_event` (die für `command_log` kam mit 0.2.1: Antwort 30 Tage, Schlüssel 180 Tage), Hinweis an Verantwortliche, wenn eine Zusage durch Anonymisierung entfällt (es gibt dafür keine Regel), Datenschutzseite aus der Info-Seite des Admin-Bereichs, Download in der nativen App über den Browser ungetestet. **Nachtrag 0.2.3**: Noch in 0.2.0 kamen dazu: Profilbild und Anhänge bei der Anonymisierung, die Benachrichtigung der Verantwortlichen, wenn eine Zusage durch die Anonymisierung entfällt, und Erweiterungsdaten in Anonymisierung und Export. Weiter offen: die Angaben der Datenschutzseite kommen noch aus `CF_*` statt aus der Info-Seite der Verwaltung; der Download in der nativen App ist ungetestet. **Nachtrag nach 0.3.0**: Frist für `domain_event` (13 Monate, erst wenn alle Consumer es verarbeitet haben, `lifecycle.retention`).

| # | Scheibe | Spec | Besonderheiten | Stand 0.2.3 (Web) |
|---|---|---|---|---|
| P1 | Verzeichnis und Profil | F-MEM | Projektionen `sync_member_public` und `sync_member_rudel_field`; `consent_log` | seit 0.1.0; Profilbild umgesetzt in 0.2.0; Seite „Darstellung“ im Profil („Gut lesbar“, hell/dunkel) in 0.2.2 |
| P2 | Rudel und Abteilungen | F-RUD | automatische Mitgliedschaft aus dem Abgleich; Capabilities | seit 0.1.0; Mitgliedschaft aus dem Abgleich umgesetzt in 0.2.0 (Mitgliederquelle); „Weitere Gruppen entdecken“ und Beitreten aus dem Kalender in 0.2.1. Neuigkeiten der Gruppe im Reiter „Infos“, die angeheftete oder neueste der letzten 14 Tage nach 0.3.0 auch als Karte oben im Kanal (F-RUD-02 AK3) |
| P3 | Termine und Serien | F-EVT-01…10 | Serienlogik mit Hypothesis-Tests (SPEC-v2 § 5.1); Vorschau der Folgen; Materialisierung; Orte | seit 0.1.0; Anhänge (F-EVT-10), Vereinsort mit Karte im Formular (F-EVT-09) umgesetzt in 0.2.0; Terminvorschau offener Gruppen und Datumsauswahl in 0.2.1; Vorlagen beim Anlegen und Termin teilen in 0.2.2; Filter „Meine Termine“ in 0.2.3; Monatsansicht nach 0.2.3 (unveröffentlicht) |
| P4 | Zusagen, Warteliste, Verantwortliche | F-RSVP-01…03, 05 | Schwarm-Test (SPEC-v2 § 5.2); `occurrence_stats` | seit 0.1.0; CSV-Export der Teilnehmerliste (F-RSVP-05 AK2) umgesetzt in 0.2.0 |
| P5 | Unterhaltungen | F-CHAT-01…07, 09 | Kanal, Themen, Event-Chat, Direktnachrichten; Antworten, Reaktionen, Erwähnungen, Anhänge, Pins; Lesestand; Blockieren; ältere Nachrichten über REST; selbstlöschende Nachrichten mit Löschjob | seit 0.1.0; Anhänge umgesetzt in 0.2.0; höchstens eine Reaktion pro Person in 0.2.1; „Neuer Chat“ mit den häufigsten Kontakten in 0.2.2 |
| P6 | Melden und Verhaltensregeln | F-CHAT-08 AK1–7, AK10 | Prüfansicht nur online; Rudel-Admin-Ansicht auch in der App (B6) | umgesetzt in 0.2.0; Bearbeitungsverlauf in der Prüfansicht nach 0.3.0 (Migration 0039) |
| P7 | Benachrichtigungen | F-NOT, SPEC.md § 5 | Regeln, Bündelung, Ruhezeiten; Glocke, Push, Sofort-Mail | seit 0.1.0 (Push im Browser); Mail-Digest umgesetzt in 0.2.0; Mails und Push auf Englisch in 0.2.2. Offen: nativer Push (APNs/FCM) |
| P8 | Suche | F-SRCH-01 | Server und lokal zusammengeführt | seit 0.1.0; Neuigkeiten in 0.2.0. Nach 0.2.3 (unveröffentlicht): Mitfahrten und Dateien (Dateinamen nach Wortteilen, ohne BM25, weil die RLS von `attachment` keinen ParadeDB-Scan zulässt) und Sprung zum Treffer (AK5: Termin, Unterhaltung, Neuigkeit; noch nicht an die Stelle im Verlauf). Offen: Facetten (AK4), letzte Suchen (AK7) |
| P9 | iCal-Abo | F-CAL-01 | | seit 0.1.0; einzelner Termin als `.ics` im Web in 0.2.2 |
| P10 | Startseite und Onboarding | F-HOME, F-AUTH-04 | Mitteilungs-Erlaubnis nativ (SPEC-v2 § 3.8) | Onboarding umgesetzt in 0.2.0, Startseite um Neuigkeiten und offene Umfragen ergänzt; erster Start ohne Willkommen-Blitzer in 0.2.1. Profilbild im Onboarding (F-AUTH-04 AK2, nur mit Anhängen) nach 0.2.3 (unveröffentlicht). Offen: Mitteilungs-Erlaubnis nativ (nur im Browser) |
| P11 | Admin-Grundfunktionen (Web) | F-ADM-01…05, 07, 09, 10 | Abgleich-Bericht, Konflikte, Rollen, Orte, Audit-Log, Systemhinweis | umgesetzt in 0.2.0, F-ADM-03/04 mit der Mitgliederquelle; Schriftpaar und Farbschema in der Marke in 0.2.2 |
| P12 | Pilot-Vorbereitung | SPEC-v2 § 3.7 | TestFlight- und Play-Testgruppe für das Pilot-Rudel; Datenschutz-Angaben; Hilfeseite; „Konto und Daten löschen“ | „Konto und Daten löschen“, Datenschutzseite und Hilfe & Regeln umgesetzt in 0.2.0. Offen: TestFlight und Play-Testgruppe |

**Stand 0.2.3, offene Punkte über alle Scheiben** (ehrlich, damit niemand sie für erledigt hält):

> **Nachtrag 0.9.1**: Seitdem erledigt: nativer Push über das Push-Gateway samt Mitteilungs-Erlaubnis in der App (`server/clubforge/pushgw`,
> `expo-notifications`, seit 0.8.0; auf echten Geräten noch nicht abgenommen, [Push in der App](../../betrieb/app-push.md)), Bau und
> Upload für TestFlight (`apps/mobile/scripts/testflight.sh`), in der Suche Mitfahrten, Filter und letzte Suchen. Weiter offen:
> EAS-Profil für den Store und Maestro in der CI.

- **Native Apps**: Alles ist im Web automatisch geprüft (Server-, Contract-, Vitest- und Playwright-Tests). Seit 0.2.2 laufen
  lokale Release-Builds auf einem iPhone (über Xcode) und unter Android; daraus kamen Korrekturen (Rückkehr nach der
  Anmeldung unter Android, abgeschnittene Uhrzeiten, Eingabefelder über der Tastatur). Es fehlen:
  - EAS-Builds für Geräte, TestFlight und der interne Test in Google Play (S14, P12); `eas.json` baut für iOS nur den
    Simulator.
  - Maestro-Flows für die Scheiben und in der CI (F1). Es gibt den Kernablauf und drei Flows zur Vereinswahl
    (`apps/mobile/.maestro/`, [Anleitung](../../app-tests.md)), außerhalb der CI.
  - Nativer Push über das Push-Gateway (S8, F9, F10). `push.py` kann nur Web Push, es gibt kein `services/push-gateway`
    und kein `expo-notifications`; die Mitteilungs-Erlaubnis fragt nur das Web ab.
  - Eine Prüfung auf Geräten für Karten (MapLibre Native), Anhänge (Kamera, Mediathek, Dateien, HEIC-Umwandlung) und
    den Datenexport.
- **Hetzner Object Storage**: Anhänge sind nur gegen VaultS3 getestet, noch nicht live gegen Hetzner.
- **Google-Kalender**: nur gegen ein gemocktes Google getestet.
- **White-Label-Builds**: Entscheidung offen, ob entfernt oder reine Entwickleroption (SPEC-plattform § 4.5, P7).
  Gebaut wird für Geräte nur die Mehrvereins-App.
- **Einzelpunkte**:
  - Anmeldung nur per Mail-Code.

**M2**: Das Pilot-Rudel startet parallel zur bisherigen App. Pilot-Kriterien wie SPEC.md § 13.2, mit einer Änderung: Statt „PWA installiert“ zählt „App installiert und Push aktiviert“ (≥ 60 % der Pilot-Mitglieder).

---

## 6. Phase 3 – Ausbau

| # | Inhalt | Spec | Stand 0.2.3 (Web) |
|---|---|---|---|
| A1 | Mitfahrten mit Fahrt-Chat | F-RIDE | umgesetzt in 0.2.0. Offen: Mitfahrten in der Suche (Nachtrag 0.9.1: erledigt, Migration 0036) |
| A2 | Umfragen und Terminfindung inkl. „Termin daraus anlegen“ | F-POLL | umgesetzt in 0.2.0 |
| A3 | Neuigkeiten (inkl. „Wichtig“-Mail) | F-NEWS | umgesetzt in 0.2.0 |
| A4 | Gäste | F-RSVP-04 | umgesetzt in 0.2.0; Gäste je Termin abweichend (`occurrence.allow_guests_override`/`max_guests_override`, Migration 0037) nach 0.2.3 (unveröffentlicht) |
| A5 | Mail-Digest | F-NOT-01 | umgesetzt in 0.2.0 |
| A6 | Google-Kalender-Abgleich | F-CAL-02 | umgesetzt in 0.2.0 (optionales Modul, gegen gemocktes Google getestet) |
| A7 | Strecken (GPX) mit Karte und Höhenprofil, PMTiles | F-EVT-11, SPEC.md § 8.8, SPEC-v2 § 8 | umgesetzt in 0.2.0; Kacheln im Volume statt im Object Storage |
| A8 | Moderation vollständig: Eskalation, vorläufiges Zuklappen, Schreibsperren | F-CHAT-08 AK8, AK9, AK11 | umgesetzt in 0.2.0 (mit P6) |
| A9 | Semantische Suche und Widget „Nächster Termin“ | F-SRCH-02, SPEC-v2 § 11 | Semantische Suche umgesetzt nach 0.2.3 (unveröffentlicht, Migration 0038, optional über `deploy/embeddings.sh`, je Verein abschaltbar). Abweichend von SPEC-v2 § 6.2: Vektoren über eine Trigger-Schlange (`embedding_queue`) statt über den Outbox-Consumer, weil auch Änderungen ohne Domain Event (Bearbeiten, Moderation, Ablauf) den Vektor ändern; statt eines TEI-Containers ein eigener Dienst mit derselben Schnittstelle (ONNX Runtime im clubforge-Image), weil es TEI für die CPU nur für amd64 gibt. Das Beispiel aus F-SRCH-02 („Langlauf“ ↔ „Waldau“/„Loipe“) schafft multilingual-e5-small nicht, dafür bleiben die Synonyme ([Betrieb: Suche](../../betrieb/suche.md)). Ergebnisansicht nach dem Entwurf „Suchergebnisse“: bester Treffer mit Antwort, Ausschnitt um die Fundstelle, „ähnlich“ für Treffer nur nach Bedeutung; Anzahl je Art zählt, was geliefert wurde (höchstens `limit`), keine eigene Zählung über pg_search. Widget offen |
| A10 | Verbesserungen aus dem Pilot | – | offen; der Pilot hat noch nicht begonnen |
| A11 | Darstellung: Aufbau „Startblock“, Schriftpaar und Farbschema in der Marke, „Gut lesbar“ | [SPEC-darstellung](SPEC-darstellung.md) | umgesetzt in 0.2.2; Start des Farbschemas je Verein („Wie der Verein“, F-DAR-02 AK4) nach 0.2.3 (unveröffentlicht); Wahl zwischen „Standard“ und „Gut lesbar“ beim ersten Start (F-DAR-04) in 0.5.0; die Ansicht „Minimalistisch“ (0.5.0 bis 0.8.9) ist in 0.8.10 entfallen. Schrift der Instanz aus `deploy/branding` in der Verwaltung wählbar (F-DAR-01 AK5) nach 0.6.1 (unveröffentlicht). Offen: eigene Schrift hochladen (F-DAR-01 AK4, nach dem Pilot) |
| A12 | Sportdateien: Strecken aus FIT und TCX, Download als GPX, FIT oder TCX, Trainingseinheiten | [SPEC-sportdateien](SPEC-sportdateien.md) (Entwurf) | offen; noch nicht begonnen, offene Fragen in deren Teil D |

**M3**: alle Funktionen der ersten Version fertig.

---

## 7. Phase 4 – Veröffentlichung und Umstieg

1. **Store-Einträge** auf Deutsch und Englisch: Beschreibung, Screenshots mit fiktiven Daten aus der Demo-Instanz, Datenschutz-Angaben, Support-Kontakt, Altersfreigabe (SPEC-v2 § 3.7).
2. **Store-Prüfung** mit Testzugang zur Demo-Instanz; Zeitpuffer für Rückfragen einplanen (bei Apple oft mehrere Runden).
3. **Markenrecherche** zum Namen vor der ersten öffentlichen Veröffentlichung (SPEC-plattform P1).
4. **Onboarding des Vereins** wie SPEC.md § 13.1 Phase 4: Einladungs-Mail mit Store-Links und Einladungslink, Hilfeseiten, Sprechstunde.
5. **Bisherige App** erst nur lesend, dann gekündigt; bisherigen Abgleich stilllegen.

---

## 8. Risiken

| Risiko | Wirkung | Gegenmaßnahme |
|---|---|---|
| Sync-Regeln können die Sichtbarkeiten nicht abbilden | Kern von B scheitert | im Spike zuerst prüfen (S5, S11); Zielgruppen-Spalten; Sync Streams als Alternative (B8) |
| Natives Push-Modul ist für das Team zu schwer | keine Inhalte im Push | Platzhalter-Push als Fallback (B9); Arbeit an einer Person mit Mac bündeln |
| Konten (D-U-N-S, Apple) dauern zu lange | keine iPhone-Tests ohne Mac, kein TestFlight | Phase 0a sofort starten; bis dahin Simulator auf dem Mac |
| Store-Prüfung lehnt ab (nutzergenerierte Inhalte, Kontolöschung, Login) | Verzögerung des Umstiegs | Vorgaben aus SPEC-v2 § 3.7 von Anfang an; Pilot über TestFlight und internen Test braucht noch keine öffentliche Freigabe |
| Zu wenige Freiwillige mit Expo-Erfahrung | langsamer Fortschritt | Team-Kriterium im Spike; klare Domänen-Hooks und Scheiben-Checkliste; Claude Code mit `AGENTS.md` |
| Lizenz von PowerSync (FSL, nach 2 Jahren Apache 2.0) ändert sich | Abhängigkeit | Selbstbetrieb, Version festhalten; Client-SDKs sind Apache 2.0 |
| Alte App-Versionen im Feld blockieren Schema-Änderungen | Altlasten | Ablauf nach SPEC-v2 § 9.5, `min_app_version` |
| Ausfall einer Schlüsselperson (Store, Betrieb) | Stillstand | jede Rolle mit Vertretung (§ 2.2), Zugänge im Vereins-Passwortsafe |

---

## 9. Offene Entscheidungen mit Termin

| # | Entscheidung | Quelle | Bis | Stand 0.2.3 |
|---|---|---|---|---|
| B1 | Variante A oder B | SPEC-v2 § 14 | Ende Spike (S15) | B vorläufig angenommen (ADR 0001); endgültig nach den Prüfungen auf Geräten (S3, S8 a, S14) und dem Team-Kriterium |
| B2 | eine UI-Codebasis oder eigene Web-Oberfläche | SPEC-v2 § 14 | Ende Spike | faktisch eine Codebasis: das Web ist der Expo-Web-Export von `apps/mobile`; eine Bewertung durch Vereinsmitglieder (S9) steht aus |
| B3 | `pg_search` oder Meilisearch | SPEC-v2 § 14 | Ende Spike | `pg_search` (Messung in ADR 0001, Server-Suche seit 0.1.0) |
| B4 | EAS oder eigene Builds | SPEC-v2 § 14 | Ende Spike | offen: EAS-Profile bauen für iOS nur den Simulator, Gerätebuilds entstehen lokal über Xcode |
| B5 | Wer betreut die Store-Konten | SPEC-v2 § 14 | **vor dem Spike** (V2, V3) | keine Entscheidung dokumentiert |
| B6 | Admin-Bereich zunächst nur im Web | SPEC-v2 § 14 | Phase 1 | so umgesetzt (`/admin/*`); die Prüfansicht für Gruppen-Admins gibt es auch in der App |
| B7 | Mindestversionen iOS/iPadOS 16.4, Android 10 (API 29) | SPEC-v2 § 14 | Ende Spike | entschieden (SPEC-v2 0.12): iOS gibt expo-modules-core des Expo SDK vor (SDK 57: 16.4), Android über expo-build-properties (minSdkVersion 29); vor SDK-Updates prüfen (docs/versionen.md) |
| B8 | Sync Rules oder Sync Streams | SPEC-v2 § 14 | Ende Spike | Sync Streams (ADR 0001) |
| B9 | Push-Entschlüsselung im Spike oder in Phase 1 | SPEC-v2 § 14 | Ende Spike | offen; nativer Push fehlt noch ganz. Nachtrag 0.9.1: umgesetzt mit nativem Push (0.8.0) |
| P1 | Projektname | SPEC-plattform § 10 | vor Phase 4 (Store) | keine Entscheidung dokumentiert („clubforge“ als Arbeitstitel) |
| P4 | Apple-Gebührenbefreiung, D-U-N-S | SPEC-plattform § 10 | **sofort** (V1, V2) | keine Entscheidung dokumentiert |
| 2 | Pilot-Rudel | SPEC.md § 13.5 | M1 | keine Entscheidung dokumentiert; der Pilot hat nicht begonnen |
| 12 | Verhaltensregeln | SPEC.md § 13.5 | M2 | keine Entscheidung dokumentiert; die Funktion gibt es seit 0.2.0, der Text ist Sache des Vereins |

---

## 10. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.10 | 2026-10-23 | Abgleich mit Code und CHANGELOG bis 0.2.3: Spalten „Stand 0.2.3“ in § 5 und § 6; „Nachtrag 0.2.3“ an den Stand-Zeilen (mehrere „Offen“ waren schon in 0.2.0 erledigt, i18n kam mit 0.2.2); offene Punkte neu gefasst (native Apps mit lokalen Gerätebuilds, aber ohne EAS, TestFlight, Play, nativen Push und Maestro in der CI); F-RUD-02 AK3 als Abweichung; A11 Darstellung und A12 Sportdateien in § 6; Spalte „Stand 0.2.3“ in § 9 (B3 und B8 entschieden, B1 vorläufig) |
| 0.9 | 2026-10-15 | Spalte „Stand 0.2.0“ in den Tabellen von § 5 und § 6, offene Punkte über alle Scheiben (i18n, native Builds und Gerätetests, Hetzner Object Storage, Google-Kalender, White-Label); S12 umgesetzt |
| 0.8 | 2026-10-15 | Stand in § 5 um den Admin-Bereich (P11) ergänzt; S12 von „Beispiel-Plugin“ auf Integrationen von außen (SPEC-plattform § 4.4) umgeschrieben |
| 0.7 | 2026-10-15 | Stand der Umsetzung in § 5 um Anhänge, Integrationen (SPEC-plattform § 4.4), Mail-Digest (A5), Onboarding (P10), Teilnehmer-Export (F-RSVP-05) und Google-Kalender (A6) ergänzt |
| 0.6 | 2026-10-15 | Stand in § 5 um Wartung, Systemhinweise (F-ADM-10) und Gäste (A4) ergänzt |
| 0.5 | 2026-10-15 | Stand der Umsetzung in § 5 um A1 (Mitfahrten) ergänzt |
| 0.4 | 2026-10-12 | P5 um selbstlöschende Nachrichten (F-CHAT-09) ergänzt; F8 um verschlüsselte Datenträger und Backups (NF-SEC-04) |
| 0.3 | 2026-10-12 | Stand der Umsetzung in § 5 (P2, P3, P9) |
| 0.2 | 2026-10-12 | S1 auf Docker-only-Entwicklung umgestellt; S5 an die Bucket-Befunde des Spikes angepasst |
| 0.1 | 2026-10-12 | Erster Entwurf: Vorbereitung, Arbeitsweise mit Definition of Done, Spike-Aufgaben S0–S15 mit Messprotokoll, Phasen 1–4, Risiken, Entscheidungen mit Termin |
