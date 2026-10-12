# ADR 0001 – Variante B (local-first mit PowerSync und Expo)

- Status: **vorläufig angenommen** (technischer Teil des Spikes), endgültig nach den offenen Punkten unten
- Datum: 2026-10-12
- Bezug: SPEC-v2 § 11 (Phase 0b), UMSETZUNG-B § 3 (Aufgaben S0–S15, Messprotokoll § 3.2)

## Kontext

Variante B baut die Vereins-App local-first: PowerSync synchronisiert eine Teilmenge von Postgres auf jedes
Gerät, geschrieben wird über eine Command-Queue an FastAPI, die Oberfläche ist eine Expo-App für iOS, Android
und Web. Der Spike sollte zeigen, ob das mit unseren Rechte-Regeln, unseren Datenmengen und unserer
Betriebsform trägt, bevor Phase 1 beginnt.

## Aufbau des Spikes

Alles läuft in Docker auf einem Raspberry Pi 5 (8 GB, arm64), Compose-Stack aus `deploy/compose.yaml`:
ParadeDB 0.26.1 (Postgres 17 mit pg_search), Zitadel v4.19.4 mit Login v2, PowerSync 1.26.1 (Sync Streams,
`edition: 3`), FastAPI-API und Worker, Caddy; Expo SDK 57 als Web-Export. Testverein aus dem Generator
(Seed 42): 400 Mitglieder, 100 Rudel, 185 Events, 8.457 Termine, 7.881 Zusagen, 100.000 Nachrichten.

Abgedeckt: S1 (Docker-only), S2, S3 (Web vollständig; App-Login geschrieben, nicht auf Geräten getestet),
S5, S6, S7 (Glocke), S9 teilweise (Wochenansicht, Seitenleiste), S10 (Server-Suche), S11, S13 (Web).

## Messprotokoll

Alle Zeiten auf dem Pi in Docker, Browser Chromium im Container. Sie sind **Richtwerte**; der Zielserver
(Hetzner) und echte Telefone verhalten sich anders.

| Kriterium (UMSETZUNG-B § 3.2) | Messung | Ergebnis | Bewertung |
|---|---|---|---|
| Sync-Latenz Zusage A → B | 20 Versuche, LAN | p50 284 ms, p95 356 ms | **Go** (Ziel p95 < 1 s) |
| Sync-Latenz Chat A → B | 10 Versuche, LAN | p50 725 ms, p95 992 ms (vor P5a); danach p50 380 ms, p95 790 ms (gleiche Methode) | Ursache und Behebung: Befund 5 |
| Offline-Zusage | Verbindung gekappt, zusagen, wieder verbinden | übertragen, keine Dublette; Queue leer | **Go** (Web; „App beenden“ nicht geprüft) |
| Ablehnung | offline zusagen, Platz inzwischen weg, ohne Warteliste | Hinweis „voll“, Zustand zurückgenommen, Queue läuft weiter | **Go** |
| Warteliste | zwei Personen, Kapazität 1 | eine dabei, eine Warteliste mit Hinweis | **Go** |
| Rechte im Sync | Contract-Test: authz.py = RLS = PowerSync = Suche, 20 Mitglieder | alle Mengen gleich | **Go** (mit Zielgruppen-Spalten, Befund 2) |
| Buckets pro Person | PowerSync-Log | 12–57 (Limit 1.000) | **Go** |
| Lokale Datenbank | Person in 8 Rudeln, `navigator.storage.estimate()` | 4,3 MB | **Go** (Ziel < 50 MB) |
| Erste Synchronisation | frischer Browser | Kalender 1,6 s, erste Karte 5,8 s, vollständig 6,4 s | ok |
| App-Start mit lokaler DB | Web-Neuladen bis erste Terminkarte, 3 Versuche | p50 2,4 s | nicht vergleichbar mit dem Ziel „Kaltstart Telefon < 1 s“; auf Geräten messen |
| Suche | „schwimen“ findet „Schwimmtraining“; 64 Anfragen über die API, 100.000 Nachrichten | p50 33 ms, p95 40 ms | **Go** (Ziel p95 < 100 ms) |
| Schwarm-Test | 50 gleichzeitige Zusagen auf 16 Plätze | 16 dabei, 34 Warteliste, lückenlos | **Go** |
| Web am Desktop | Wochenansicht, Seitenleiste ab 900 px | vorhanden | Bewertung durch drei Vereinsmitglieder steht aus |

Rohdaten: `reports/server/*.json`, `e2e/reports/measurements.json` (nicht eingecheckt, entstehen bei jedem Lauf).

## Befunde

1. **RLS mit Prüffunktion pro Zeile ist zu langsam.** Bei 100.000 Nachrichten brauchte eine Abfrage mehrere
   Sekunden. Lösung (Migration 0002): Funktionen liefern die Menge sichtbarer IDs einmal pro Abfrage,
   Policies in der Form `id = ANY (ARRAY(SELECT f()))`; jetzt 4–10 ms. Mit `IN (SELECT f())` nahm der Planer
   den BM25-Index als Vollscan (2,2 s). Außerdem sieht die API-Rolle ohne Mitglieds-Kontext nichts mehr
   (vorher waren Vereinstermine sichtbar).
2. **Sync Streams brauchen den Bucket-Schlüssel auf der Zeile.** Unterabfragen über Termine erzeugten einen
   Bucket pro Termin und rissen das Limit von 1.000 Parameter-Ergebnissen (`PSYNC_S2305`). Lösung
   (Migration 0003): Zielgruppen-Spalten `aud_club`, `aud_rudel`, `aud_members`, `aud_always`, gepflegt von
   Triggern; die Streams filtern mit `&&` bzw. `auth.user_id() IN …`. Die Spalten gehen nie an Clients
   (explizite Spaltenlisten). Damit ist **B8 entschieden: Sync Streams**.
3. **pg_search und vorbereitete Anweisungen.** Ab der fünften Ausführung bereitet psycopg serverseitig vor;
   der generische Plan scheitert an `|||`. Die Suche setzt `plan_cache_mode = force_custom_plan`.
4. **Upload-Bündelung des Clients.** PowerSync sendet lokale Änderungen standardmäßig höchstens jede Sekunde.
   Mit `crudUploadThrottleMs: 0` sank die Zusage-Latenz von p95 1.017 ms auf 356 ms.
5. **Chat langsamer als Zusagen** (p50 ≈ 0,7 s statt 0,3 s), obwohl der Insert in Postgres < 5 ms dauert.
   Ursache gefunden und behoben (P5a). Die Strecke Postgres → PowerSync ist nicht schuld: Die Sonde
   (`server/tests/latenz_sonde.py`) zeigt Commit bis Auslieferung mit p50 ≈ 40 ms für Nachricht wie Zusage. Je Glied im
   Browser (`e2e/tests/13-latenz-kette.spec.ts`, p50, **vor** der Behebung, erster Messlauf): Klick bis Upload 87 ms
   (Zusage 28), Command beim Server 66 (86), Daten bei B 60 (86), Prüfpunkt angewendet 177 (83), **Prüfpunkt bis DOM
   566 ms (54)**. Das Neuzeichnen der Nachrichtenliste war die Ursache: jede neue Nachricht zeichnete alle sichtbaren
   Zeilen neu (FlatList mit 21 Fenstern, Zeilen ohne Memo), auf dem Pi ~0,5 s bei B und ~0,2 s bei A vor dem Senden
   des Commands. Behoben ohne Architekturänderung: `windowSize` 5, memoisierte Zeilen, Ungelesen-Zähler über den Index,
   „gelesen“ bei Nachrichtenschlägen gebündelt (1,5 s), weil jede Nachricht sonst einen Command samt Rückweg auslöste.
   Gleiche Methode (04-latenz, p50/p95): Chat 725/992 ms → **380/790 ms** (Zusage 293/492). Je Glied nach der
   Behebung (13, mit 1,5 s Pause zwischen den Nachrichten): Chat gesamt **334/378 ms**, Zusage 287/396 ms; Klick→Upload 39,
   Upload→Command 10, Server 62, Daten bei B 68, Prüfpunkt 57, Prüfpunkt→DOM 83. Die Erkennung per `innerText`
   statt `textContent` in 04 ist nicht der Grund (591 vs. 595 ms vor dem Bündeln).
6. **Offline im Browser**: `setOffline` erreicht den Shared Worker von PowerSync nicht; die Tests kappen die
   Verbindung über einen Proxy. Für echte Offline-Tests auf Geräten Maestro bzw. Flugmodus verwenden.
7. **Optimistische Anzeige**: Eine Ablehnung wird erst mit dem nächsten Checkpoint zurückgenommen; kurz ist
   noch „Dabei“ zu sehen. Verbesserung: Ergebnis aus `command_result` sofort anzeigen.
8. **Paketversionen**: Die 7-Tage-Sperre (`minimumReleaseAge`) hält Expo-Pakete einige Patch-Stände hinter den
   empfohlenen Versionen; `react` ist exakt auf die Renderer-Version von React Native gepinnt.

## Nicht geprüft

- Native Apps (S3 auf Geräten, S8 Push, S14 Builds und Verteilung), Kaltstart auf dem Telefon, Mobilfunk.
- Web Push, Barrierefreiheit, Bewertung der Desktop-Ansicht durch Vereinsmitglieder (S9 Rest).
- Vereinswahl (S4), Server-beschriebene Oberfläche (S12).
- Team-Kriterium: zwei Personen bauen selbstständig einen Bildschirm in Expo.
- Lokale FTS5-Suche im Gerät.

## Entscheidung

Der **technische Teil** spricht für Variante B: Latenz, Offline, Ablehnung, Rechte im Sync, Speicher und
Suche erfüllen die Kriterien. Die Befunde 1–4 sind gelöst und in SPEC-v2 v0.5 nachgetragen.

Endgültig wird B1 erst mit den Prüfungen auf echten Geräten (S3, S8 a, S14), der Desktop-Bewertung (S9) und dem
Team-Kriterium entschieden. Bis dahin baut Phase 1 auf dem Spike-Code weiter; nichts davon ist Wegwerfcode.

## Folgen

- Rechte stehen an drei Stellen (`authz.py`, RLS, `sync-config.yaml`) plus Zielgruppen-Trigger; der
  Contract-Test ist Pflicht für jede Änderung daran.
- Jede neue synchronisierte Tabelle braucht eine Bucket-Betrachtung (Schlüssel auf der Zeile).
- Messungen auf dem Zielserver wiederholen, sobald V6 (Hetzner-Projekt) steht.
