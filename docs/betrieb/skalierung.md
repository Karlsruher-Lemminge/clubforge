# Skalierung: Lasttest mit 100, 250 und 500 Mitgliedern

Stand 04.11.2026, Version 0.6.1; Patch für den Postgres-Speicher 05.11.2026. Rohwerte lokal in `reports/server/lasttest.json` (nicht eingecheckt), Werkzeug:
`server/tests/lasttest.py`.

## Kurzfassung

Hauptergebnis ist die Messung auf Hetzner Cloud (CAX11, CAX21, CAX31, eigene Lastmaschinen, TLS über Caddy):

- **CAX21 mit MongoDB-Speicher** trägt 250 Mitglieder: Nachricht bis aufs Gerät 0,3 s (p50), API p95 305 ms (Ziel
  300 ms). Die Suche verfehlt ihr Ziel (p95 553 ms statt 150 ms). Mit Postgres-Speicher dauert die Zustellung auf
  derselben Maschine 13 s.
- **CAX11 reicht nicht**, auch nicht bei 100 Mitgliedern: API p95 2,4–2,6 s, Suche über 1 s. Bei 500 Mitgliedern mit
  MongoDB läuft der Speicher voll, der Kernel beendet PowerSync und MongoDB.
- **500 Mitglieder** brauchen MongoDB, einen CAX31 und PowerSync aufgeteilt in einen Replikations- und drei
  API-Prozesse mit gleichmäßiger Verteilung in Caddy: dann 0,6 s statt 18 s.
- **Postgres-Speicher skaliert nicht mit Hardware:** Der CAX31 (8 Kerne) ist bei 250 Mitgliedern kaum schneller als der
  CAX21 (12 s gegen 13 s) und belegt nur 3,7 Kerne. Bei 500 gehen auf jeder Maschine Nachrichten verloren.

Aus den Vorab-Messungen (Mac, Xeon):

- **Bis etwa 100 Mitglieder** läuft der Standardaufbau auf 2 schnellen Kernen (M4) ordentlich; Nachrichten kommen unter Schreiblast aber
  schon nach 2,7 s (p50) statt nach 0,2 s an.
- **Ab 200 gleichzeitig verbundenen Geräten** ist Schluss: PowerSync nimmt je Prozess nur 200 Sync-Verbindungen an,
  jedes weitere Gerät bekommt `429` und kommt nie herein, solange die anderen verbunden bleiben (Desktop-App, offene Tabs).
- **Der eigentliche Engpass ist der Postgres-Speicher von PowerSync.** Er merkt sich nicht, was sich je Checkpoint
  geändert hat, und lässt bei *jedem* Schreibvorgang *jedes* verbundene Gerät seine Parameterabfragen neu ausführen. Die
  Last wächst mit Geräten × Schreibrate: bei 500 Mitgliedern brauchen Nachrichten **58 s** bis aufs Gerät.
- **Mit MongoDB als PowerSync-Speicher** sind es bei 500 Mitgliedern auf derselben Hardware **0,5 s** (p50); API und
  Rundruf werden ebenfalls schnell. Offen bleiben dann der Speicherbedarf von PowerSync und die Größe des Erstsyncs.
- **Ohne MongoDB** lässt sich der Postgres-Speicher über die Sync-Konfiguration etwa um den Faktor 10 entlasten
  (58 s → 6 s), mit Abstrichen bei der sofortigen App-Sperre. Die Arbeit wächst aber weiter mit Geräten × Schreibrate.
- **Mit eigenem Patch für PowerSync** verfolgt auch der Postgres-Speicher die Änderungen je Checkpoint
  ([PowerSync-Patch](powersync-patch.md), noch nicht eingeschaltet): 250 Mitglieder 98 ms statt 7,7 s (MongoDB 58 ms),
  500 Mitglieder 3,0 s statt 58 s (MongoDB 0,48 s), ohne Abstriche bei der Sperre.
- **Auf langsamen Kernen** (Xeon-VM, 1,9 GHz, ebenfalls 2 Kerne) hält kein Aufbau die 50 ständig Schreibenden
  aus NF-PERF-01, auch nicht bei 100 Mitgliedern: Nachrichten brauchen 28 s (MongoDB) bzw. 51 s (Postgres), die API
  hat bei p95 3,7–4,6 s. Dort begrenzen zusätzlich der Schreibpfad der Commands (RLS), die Suche und der eine
  PowerSync-Prozess. Die Kernleistung zählt mehr als die Vereinsgröße.

## Aufbau

| | |
|---|---|
| Rechner | Mac mini M4, OrbStack; separater Stack `clubforge-last` (eigene Volumes und Ports, nicht der Teststack). Zweite Messreihe auf einer Xeon-VM, siehe unten |
| Begrenzung | alle Serverdienste (Postgres, PowerSync, API, Worker, Zitadel, Caddy …) teilen sich eine Cgroup mit **2 CPU und 4 GB** wie Hetzner CAX11; der Lastgenerator läuft außerhalb |
| Daten | Standard-Seed mit `CF_SEED_MEMBERS=100/250/500`; Gruppen und Nachrichten wachsen mit (400 : 100 : 100.000), also 25.000 bis 125.000 Nachrichten |
| Geräte | jedes aktive Mitglied ein Gerät mit offener Verbindung zu `/sync/stream` (wie App/Desktop-App), bei Abweisung neuer Versuch nach 5 s wie das SDK |
| Schreibende | 50 Personen (NF-PERF-01), im Mittel alle 6 s eine Aktion: 40 % Nachricht in einen Kanal, 25 % Zusage, 15 % Lesestand, 10 % Reaktion, 10 % Suche; zusammen ≈ 8,5 Anfragen/s über 3 Minuten |
| Phasen | 1. Kaltstart: alle Geräte gleichzeitig ohne lokalen Stand · 2. Dauerbetrieb · 3. Rundruf: @alle in „Alle Mitglieder“ · 4. Wiederverbinden: alle Geräte gleichzeitig mit ihrem Stand |
| Nicht gemessen | Caddy/TLS (Generator spricht API und PowerSync im Docker-Netz direkt an), Push und Mail (kein SMTP, keine Abos), Anhänge |

Die beiden Messreihen klammern den CAX11 ein: Ein M4-Kern ist deutlich schneller als ein Kern des CAX11 (Ampere
Neoverse N1, 3,0 GHz), dieser schneller als ein Kern der Xeon-VM (Xeon E5-2609 v3, 1,9 GHz ohne Turbo). Der Mac
ist die günstige Grenze, die Xeon-VM die ungünstige. Das Lastmodell ist bewusst ungünstig: alle Mitglieder
gleichzeitig verbunden, 50 davon ständig aktiv.

## Ergebnisse

PS = PowerSync, Speicher Postgres (wie ausgeliefert) oder MongoDB. Zeiten in Millisekunden, sofern nicht anders angegeben.

| | 100, PS-Postgres | 250, PS-Postgres | 250, PS-Postgres, Limit 1000 | 500, PS-Postgres, Limit 1000 | 500, PS-MongoDB, Limit 1000 |
|---|---|---|---|---|---|
| Geräte verbunden | 99 / 99 | **200 / 246** (46 × `429`) | 246 / 246 | 493 / 493 | 493 / 493 |
| Kaltstart aller Geräte (p50 / max) | 6,2 s / 6,8 s | 20,9 s / 22,2 s | 25,4 s / 26,9 s | 73 s / 77 s | 76 s / 77 s |
| Erstsync je Gerät (p50 / max) | 3,3 MB / 5,7 MB | 5,0 MB / 6,9 MB | 5,0 MB / 6,9 MB | 7,4 MB / 9,4 MB | 7,2 MB / 9,2 MB |
| Wiederverbinden (p50 / max) | 0,6 s / 0,9 s | 1,2 s / 2,6 s | 1,4 s / 2,3 s | 3,7 s / 6,7 s | 8,6 s / 8,7 s |
| API alle Anfragen p50 / p95 / p99 | 58 / 178 / 271 | 96 / 365 / 589 | 76 / 355 / 693 | 135 / 763 / 1248 | **26 / 247 / 468** |
| Suche serverseitig p50 / p95 | 112 / 221 | 267 / 521 | 228 / 612 | 584 / 1624 | 192 / 512 |
| **Nachricht bis Gerät** p50 / p95 / max | 2,7 s / 5,3 s / 7,6 s | 8,5 s / 15 s / 262 s¹ | 7,7 s / 12,5 s / 15,9 s | **58 s / 79 s / 86 s** | **0,48 s** / 8,1 s / 13 s |
| Rundruf an alle (nach dem Dauerbetrieb) | 0,85 s | 1,9 s, 207 von 246 | 2,6 s | 11 s | 0,4 s |
| CPU der Cgroup im Dauerbetrieb (Ø, Grenze 2) | 1,67 | 1,73 | 1,73 | 1,98 | 1,17 |
| Postgres / PowerSync CPU Ø | 99 % / 56 % | 110 % / 49 % | 110 % / 52 % | 125 % / 61 % | 23 % / 62 % (+ Mongo 19 %) |
| PowerSync RAM max | 480 MiB | 580 MiB | 630 MiB | 1050 MiB | **1530 MiB** (Grenze 1536 MiB) |
| Parameterabfragen von PS (Zeit in Postgres) | 124 s | 288 s | 296 s | 542 s | – |

¹ Kein Laufzeitwert, sondern Folge der 200er-Grenze: 46 Geräte kamen im Kaltstart nicht herein; beim Wiederverbinden
gewannen andere 200 das Rennen, und Geräte bekamen dann drei Minuten alte Nachrichten nachgeliefert. 15 % der erwarteten
Zustellungen kamen nie an, der Rundruf erreichte 207 von 246 Geräten.

Die Kaltstartzeiten sind nicht durch den Seed verfälscht (Replikation vor Beginn abgeschlossen) und nicht durch den
Lastgenerator begrenzt (höchstens 60 % eines Kerns).

Ziele aus NF-PERF-01 (API p95 < 300 ms, p99 < 1 s; Suche p95 < 150 ms): bei 100 erfüllt bis auf die Suche (p95 221 ms,
weil sie sich die 2 Kerne mit PowerSync teilt); mit PS-Postgres bei 250 und 500 verfehlt; mit MongoDB bei 500 erfüllt
bis auf die Suche (p95 512 ms).

API, Worker und Zitadel sind in keinem Lauf ein Engpass (API höchstens 15 % eines Kerns, Rückstau der Consumer höchstens
20 Ereignisse).

## Messung auf Hetzner Cloud (04.11.2026)

Projekt „Perftest“, Standort Falkenstein, Ubuntu 24.04, Docker 29.9. Drei Testsysteme (Ampere Altra, ARM): **CAX11**
(2 Kerne, 4 GB), **CAX21** (4 Kerne, 8 GB), **CAX31** (8 Kerne, 16 GB). Zu jedem eine eigene Lastmaschine (CAX21), die
über das private Netz und Caddy mit TLS spricht wie echte Geräte (`lasttest.py --prepare` auf dem Testsystem, `--from`
auf der Lastmaschine, `scripts/lasttest/remote/`). Konfiguration wie ausgeliefert bis auf die Verbindungsgrenze 1000
(PowerSync mit 768 MB Heap und `mem_limit` 1536 MB). Die Lastmaschinen lagen bei höchstens 38 % CPU.

Nachricht bis aufs Gerät, Median (p95):

| | 100 Postgres | 100 MongoDB | 250 Postgres | 250 MongoDB | 500 Postgres | 500 MongoDB |
|---|---|---|---|---|---|---|
| CAX11 | 14 s (19 s) | 3,0 s (6,1 s) | 53 s (80 s) | 5,6 s (15 s) | 81 % nie angekommen | Speicher voll, OOM |
| CAX21 | 6,4 s (8,7 s) | **0,2 s** (1,2 s) | 13 s (21 s) | **0,3 s** (2,2 s) | 51 % nie angekommen | 64 s (82 s) |
| CAX31 | 5,0 s (6,7 s) | **0,2 s** (0,8 s) | 12 s (22 s) | **0,2 s** (1,6 s) | 30 % nie angekommen | 18 s (46 s) |

API p50 / p95 und Suche p50 (serverseitig):

| | 100 Postgres | 100 MongoDB | 250 Postgres | 250 MongoDB | 500 Postgres | 500 MongoDB |
|---|---|---|---|---|---|---|
| CAX11 | 1,2 s / 2,6 s · 2,3 s | 0,5 s / 2,4 s · 1,1 s | 1,2 s / 4,4 s · 4,4 s | 0,7 s / 3,3 s · 3,0 s | 1,1 s / 6,9 s · 6,9 s | – |
| CAX21 | 114 / 371 ms · 266 ms | 76 / 185 ms · 134 ms | 178 / 821 ms · 768 ms | 78 / 305 ms · 237 ms | 248 ms / 1,9 s · 1,9 s | 92 / 571 ms · 535 ms |
| CAX31 | 71 / 134 ms · 118 ms | 66 / 127 ms · 113 ms | 72 / 214 ms · 199 ms | 65 / 202 ms · 189 ms | 76 / 376 ms · 358 ms | 69 / 354 ms · 343 ms |

Erstsync aller Geräte gleichzeitig (max): 20–31 s bei 100, 58–97 s bei 250, 157–300 s bei 500 Mitgliedern. Rundruf an alle
nach dem Dauerbetrieb mit MongoDB 0,2–0,6 s bis 250 Mitglieder; mit Postgres 1,6–11 s, bei 500 erreichte er kein Gerät.

**PowerSync aufgeteilt** (500 Mitglieder, MongoDB, `deploy/compose.psscale.yaml`: ein Prozess `-r sync`, drei `-r api`):

| | ein Prozess | aufgeteilt, Dockers DNS verteilt | aufgeteilt, Caddy `least_conn` |
|---|---|---|---|
| CAX21 Nachricht p50 (p95) | 64 s (82 s) | 22 s (38 s) | 31 s (44 s) |
| CAX31 Nachricht p50 (p95) | 18 s (46 s) | 5,0 s (13 s) | **0,6 s** (7,8 s) |
| CAX31 Erstsync aller Geräte | 157 s | 102 s | 58 s |
| CAX31 Rundruf | 14 s | 0,4 s | 0,4 s |

- **Postgres-Speicher:** Mehr Kerne helfen ab 250 Mitgliedern kaum (CAX21 13 s, CAX31 12 s); der CAX31 belegt dabei
  nur 3,7 von 8 Kernen. Die Arbeit hängt an der Zahl der Parameter-Abfragen und an PowerSync, nicht an freier CPU.
- **Ein PowerSync-Prozess** ist bei 500 Geräten der nächste Engpass: Er lag bei 127–160 % CPU, sein Haupt-Thread ist
  voll, während der CAX31 noch 4 Kerne frei hatte. Auf dem Mac (schnellere Kerne) reichte ein Prozess. Aufgeteilt und
  gleichmäßig verteilt (je API-Prozess rund 55 % CPU) kommt der CAX31 auf 0,6 s. Ohne `least_conn` landeten die meisten
  Geräte auf einem Prozess (100 % gegen 10–30 %). Auf dem CAX21 sind vier PowerSync-Prozesse neben Postgres und MongoDB
  zu viel für 4 Kerne.
- **CAX11:** Die API ist schon bei 100 Mitgliedern langsam (p95 2,4–2,6 s), Postgres liegt bei 50–125 % CPU, die Suche
  braucht 1–7 s. Bei 500 Mitgliedern mit MongoDB kam der Erstsync noch durch (493 Geräte in 266 s), im Dauerbetrieb
  stieg die Last auf über 140, der Speicher der Serverdienste auf 3,6 GB; der Kernel beendete PowerSync (1,15 GB) und
  MongoDB. Ohne Swap reicht der CAX11 dafür nicht.
- **Wiederverbinden** dauert mit MongoDB länger als mit Postgres (CAX31 bei 500: 25 s gegen 16 s), wie schon lokal.

## Zweite Messreihe: Xeon-VM (04.11.2026)

Gleicher Aufbau auf der Xeon-VM (KVM, Xeon E5-2609 v3, 4 × 1,9 GHz, 16 GB), Serverdienste in der systemd-Slice
`cflast.slice` mit 2 CPU / 4 GB, Lastgenerator in `cfgen.slice` (1,5 CPU, genutzt im Mittel 0,1–0,2, in 10 s höchstens 0,7). Beide Slices mit
niedrigem `CPUWeight`: Die übrigen Dienste des Hosts blieben unbeeinträchtigt (CPU-Druck
in Stichproben unter 1 %). Alle Läufe mit Limit 1000.

| | 100 PG | 100 Mongo | 250 PG | 250 Mongo | 250 Mongo ohne Suche | 500 PG | 500 Mongo |
|---|---|---|---|---|---|---|---|
| Seed übernommen nach | 62 s | 62 s | 104 s | 114 s | 104 s | 197 s | 217 s |
| Erstsync aller Geräte (max) | 44 s | 49 s | 149 s | 150 s | 138 s | **36 von 493** nach 10 min | 472 s |
| **Nachricht bis Gerät** p50 / p95 | 51 s / 67 s | **28 s** / 39 s | 135 s / 156 s | 54 s / 96 s | 51 s / 74 s | 608 s, 91 % nie | 117 s, 72 % nie |
| Rundruf an alle (nach dem Dauerbetrieb) | 5,3 s | 0,5 s | 36 s | 1,0 s | 1,0 s | 0 von 493 | 0 von 493 |
| API p50 / p95 | 1,1 s / 3,7 s | 1,5 s / 4,6 s | 1,8 s / 6,5 s | 1,4 s / 4,7 s | 0,4 s / 1,7 s | 2,7 s / 9,8 s | 2,7 s / 9,6 s |
| Suche serverseitig p50 / p95 | 2,1 s / 5,0 s | 2,5 s / 5,6 s | 4,4 s / 10,9 s | 3,8 s / 9,0 s | – | 9,1 s / 16 s | 7,7 s / 17 s |
| Wiederverbinden p50 | 4,1 s | 11,7 s | 8,9 s | 29 s | 30 s | 55 von 493 | 82 s |
| CPU der Slice im Dauerbetrieb (Grenze 2) | 1,91 | 1,73 | 1,96 | 1,89 | 1,85 | 1,98 | 1,96 |
| Postgres / PowerSync / Mongo CPU Ø | 111 / 50 % | 72 / 38 / 31 % | 116 / 53 % | 77 / 49 / 33 % | 54 / 60 / 40 % | 117 / 57 % | 86 / 50 / 30 % |

- **In jedem Lauf sind die 2 Kerne voll.** Die 50 Schreibenden allein reichen dafür, unabhängig von der Vereinsgröße.
  Sobald sie aufhören, ist das System schnell: Der Rundruf danach erreicht mit MongoDB alle Geräte in 0,5–1 s.
- **MongoDB halbiert die Wartezeit** bei 100 und 250 Mitgliedern, beseitigt sie auf diesen Kernen aber nicht. Bei 500
  sind beide Varianten überlastet; der Vergleich der Speicher trägt dort nicht mehr.
- **Die Suche bremst die API, nicht die Zustellung.** Ohne Suche sinkt die API-p95 bei 250 von 4,7 s auf 1,7 s, die
  Zustellung bleibt bei rund 50 s.
- **Wiederverbinden ist mit MongoDB langsamer** (auch lokal: 8,6 s statt 3,7 s bei 500); nicht weiter untersucht.
- Die Seed-Übernahme dauert hier bis zu 220 s (lokal unter 30 s). Läufe starten erst, wenn der Replikations-Slot
  aufgeholt hat (`scripts/lasttest/reseed.sh`); vorher bekamen Geräte leere Checkpoints.

## Engpässe, nach Wirkung

### 1. PowerSync mit Postgres-Speicher: Arbeit wächst mit Geräten × Schreibvorgängen

Die teuerste Abfrage in `pg_stat_statements` ist in jedem Lauf die Parameter-Abfrage von PowerSync
(`WITH rows AS (SELECT DISTINCT ON (lookup, …) FROM bucket_parameters …`): bei 500 Mitgliedern 357.000 Aufrufe und
542 s Rechenzeit in Postgres während eines Laufs von gut sechs Minuten. Ursache im Quelltext von PowerSync 1.27.2
(`module-postgres-storage/…/PostgresSyncRulesStorage.js`):

```js
async getCheckpointChanges(options) {
    // We do not track individual changes yet
    return CHECKPOINT_INVALIDATE_ALL;
}
```

Damit gilt für jedes Gerät bei jedem Checkpoint „alle Parameter geändert“: Es fragt `my_rudel`, `me_ok` usw. neu ab
und prüft alle seine Buckets. Jeder Command ist eine Transaktion und damit ein Checkpoint. Die getesteten Commands schreiben
weder `member` noch `rudel_membership`, aus denen die Parameter kommen. Der MongoDB-Speicher verfolgt die Änderungen je Checkpoint und fragt nur nach,
wenn sich ein Parameter des Geräts geändert hat.

Folge: Postgres ist voll ausgelastet, PowerSync fällt mit der Auslieferung zurück, die Suche und alle Commands werden
langsamer, weil sie dieselben Kerne brauchen.

**Abhilfe:** MongoDB als Bucket-Speicher (`storage: type: mongodb`, Replica Set). Im Test bei 500 Mitgliedern
Nachricht→Gerät p50 0,5 s statt 58 s, Postgres 23 % statt 125 % CPU. Zu bedenken: zusätzlicher Dienst mit eigenem RAM;
MongoDB ab 5.0 braucht ARMv8.2 (Hetzner CAX ja, Raspberry Pi 4 nein, Pi 5 ja); der Bucket-Speicher braucht kein
Backup, PowerSync baut ihn aus Postgres neu auf. Mehr CPU allein dürfte die Grenze nur verschieben, weil die Arbeit mit Geräten ×
Schreibrate wächst (Folgerung, ein Lauf mit mehr Kernen fehlt).

#### Warum der Postgres-Speicher so viel langsamer ist

- **Eine SQL-Abfrage je Stream, Gerät und Checkpoint.** PowerSync wertet die Parameter Stream für Stream aus, jeweils
  mit einer Abfrage auf `bucket_parameters`; zwischen Streams und zwischen Geräten wird nichts geteilt
  (`BucketParameterQuerier.ts`, `BucketChecksumState.ts`). Die Sync-Konfiguration hat 21 Streams, alle
  `auto_subscribe`, und jede Abfrage endet auf `auth.user_id() IN me_ok`. Bei 493 Geräten sind das rund 10.000
  Abfragen je Schreibvorgang. Bei 7 Schreibvorgängen je Sekunde wären das 70.000 Abfragen je Sekunde; 2 Kerne schaffen
  etwa 1.000. Die Geräte überspringen deshalb Checkpoints, und die Wartezeit wächst etwa linear mit der Zahl der Geräte.
- **Nicht die Tabelle.** `bucket_parameters` ist klein (2.900 Zeilen bei 500 Mitgliedern), der Index
  `(group_id, lookup, id DESC)` passt. Eine Abfrage kostet 0,7–1,5 ms, fast nur festen Aufwand und Warten auf CPU.
  Alte Parameter-Zeilen räumt der Postgres-Speicher nie ab (`compact` ignoriert sie), oft geänderte Tabellen wie
  `member` lassen sie langsam wachsen. Das ist eine Nebensache.
- **Kein Schalter.** Es gibt keine Einstellung, die Checkpoints bündelt oder Parameter zwischenspeichert. Ein größerer
  Verbindungspool (`storage.max_pool_size`) bringt nichts, weil Postgres die CPU schon voll braucht.
- **Upstream ungelöst.** `getCheckpointChanges` liefert auch in 1.28.0 (Vorabversion vom 03.11.2026) und auf `main`
  `CHECKPOINT_INVALIDATE_ALL`. Issue [#328](https://github.com/powersync-ja/powersync-service/issues/328) ist offen. Laut
  Maintainer in [#613](https://github.com/powersync-ja/powersync-service/issues/613) ist der Postgres-Speicher weniger
  optimiert und soll überarbeitet werden, ohne Termin. PR [#761](https://github.com/powersync-ja/powersync-service/pull/761)
  verdichtet nur alte Parameter-Zeilen.

#### Was sich ohne MongoDB verbessern lässt (gemessen)

Lokal wie oben, 500 Mitglieder, Postgres-Speicher, Limit 1000. Die Varianten der Sync-Konfiguration sind Experimente, keine
Vorschläge zum Übernehmen. Sie lagen nur im Worktree (`deploy/powersync/sync-config.{merged,nomeok,both}.yaml`).

| Variante | Streams | Nachricht→Gerät p50 / p95 | Rundruf | API p95 | Parameterabfragen in Postgres |
|---|---|---|---|---|---|
| wie ausgeliefert | 21 | 58 s / 79 s | 11 s | 763 ms | 542 s |
| Streams gleicher Priorität zusammengelegt, `me_ok` bleibt | 3 | 32 s / 51 s | 4,6 s | 732 ms | 412 s |
| ohne `IN me_ok`, 21 Streams | 21 | 11 s / 20 s | 2,5 s | 503 ms | 154 s |
| beides | 3 | 6,0 s / 13 s | 1,6 s | 364 ms | 177 s |
| MongoDB-Speicher, wie ausgeliefert | 21 | **0,48 s** / 8,1 s | 0,4 s | 247 ms | – |

- **`me_ok` ist der größte Einzelposten.** Ohne die Prüfung brauchen Streams ohne weitere Unterabfrage gar keine
  Parameter-Abfrage mehr. Der Preis: Eine App-Sperre (F-CHAT-08 AK6) wirkt dann erst nach höchstens 300 s
  (`access_token_ttl_s`) statt sofort. PowerSync beendet den Stream, wenn das Token abläuft (`sync/util.ts`), und die API
  stellt gesperrten Personen kein neues aus. `test_contract.py` verlangt `me_ok` heute in jeder Abfrage, das wäre eine
  Entscheidung, keine Optimierung.
- **Streams zusammenlegen** behält die Sperre und bringt knapp den Faktor 2. Bucket-Namen ändern sich, alle Geräte laden
  einmal neu. Im Lasttest kamen alle Nachrichten an; andere Funktionen sind mit diesen Varianten nicht geprüft.
- **Auch mit beidem** bleibt die Arbeit proportional zu Geräten × Schreibvorgängen und ist bei 500 Mitgliedern zwölfmal
  langsamer als MongoDB. Die Konfiguration verschiebt die Grenze, MongoDB beseitigt diesen Engpass. Auf langsamen
  Kernen kommen danach der eine PowerSync-Prozess und die Suche (siehe Xeon-VM).
- Ein eigener Patch mit `getCheckpointChanges` für Postgres (Vorlage: MongoDB-Speicher) ist umgesetzt und gemessen:
  [PowerSync-Patch](powersync-patch.md). Er beseitigt diesen Engpass ohne Änderung an der Sync-Konfiguration; bei 500
  Mitgliedern bleibt MongoDB schneller (0,48 s gegen 3,0 s), weil dann die 10 Datenabruf-Plätze und die CPU begrenzen.

### 2. 200 Verbindungen je PowerSync-Prozess

`api.parameters.max_concurrent_connections` steht standardmäßig auf 200 (`max_queue_depth: 0`). Das 201. Gerät bekommt
sofort `429 queue_overflow`. Da Geräte die Verbindung halten (Desktop-App, offener Browser-Tab), kommen die übrigen nie
herein; im Lauf mit 250 Mitgliedern fehlten 46 Geräten alle Nachrichten. PowerSync empfiehlt höchstens etwa 100
Verbindungen je API-Prozess und mehrere Prozesse (`start -r api`) neben einem für die Replikation (`start -r sync`).

**Abhilfe:** Kurzfristig `max_concurrent_connections` anheben (im Test 1000, ein Prozess trug 493 Geräte). Für größere
Vereine PowerSync in Replikation und 2+ API-Prozesse aufteilen; das Compose-Setup startet heute einen Prozess `-r unified`.

### 3. Speicher von PowerSync

Rund 2–3 MiB je verbundenem Gerät. Bei 493 Geräten stand PowerSync mit 1530 MiB am `mem_limit` von 1536m. Mit mehr Geräten
droht der OOM-Kill und damit ein Wiederverbinden aller Geräte. Abhilfe wie bei 2.: Grenze anheben oder auf mehrere
Prozesse verteilen.

### 4. Größe des Erstsyncs

7–9 MB je Gerät bei 500 Mitgliedern, 76 s, bis alle 493 Geräte gleichzeitig fertig sind (PowerSync liefert dabei rund
50 MB/s und ist CPU-gebunden). Die Nutzdaten auf dem Gerät sind deutlich kleiner: Bei Mia kamen 13,7 MB über die Leitung,
die Zeilen am Ende sind rund 2,5 MB. Der Rest ist Historie in den Buckets: dieselbe Zeile von „Alle Mitglieder“ kam 503-mal
im selben Bucket (jede Seed-Änderung ein PUT), Zusagen bis zu 19-mal (Lasttest). `powersync compact` hat daran im Test
nichts geändert. Das betrifft mobile Daten und die Dauer einer Erstanmeldung; als eigener Punkt untersuchen
(Verdichtung, `rudel`-Zeilen bei jeder Mitgliedschaft neu schreiben).

### 5. Suche unter Last

Die Nachrichtensuche (ParadeDB) braucht in Postgres im Mittel 76 ms bei 100 Mitgliedern (25.000 Nachrichten), rund
200 ms bei 500 Mitgliedern mit MongoDB-Speicher und über 500 ms bei 500 Mitgliedern mit Postgres-Speicher (je 125.000
Nachrichten). Sie wächst mit der Zahl der Nachrichten und leidet am stärksten, wenn Postgres die Kerne mit PowerSync
teilt. Auf der Xeon-VM braucht sie 2–9 s (p50) und ist dort der größte Einzelposten in Postgres: Ohne Suche fällt die
API-p95 bei 250 Mitgliedern von 4,7 s auf 1,7 s.

Auffällig: Der BM25-Index von `message` hat bei 125.000 Nachrichten nur 11 MB und 3 Segmente, eine Suche nach
„training“ berührt aber 6.000–13.000 Puffer-Seiten (lokal 55–110 ms im Leerlauf, fast alles unter „Other“ im
ParadeDB-Scan). Sie liest also dieselben Seiten vielfach. Die Sichtbarkeit geht dabei als Filter auf `conversation_id`
in den Index (`cf_my_conversation_ids()`, siehe 6.).

**Ursache und Abhilfe (Migration `0114`):** Schuld war das ODER über `participant_ids` in der Lese-Policy von `message`.
ParadeDB machte daraus zwei Teilabfragen über „all“ und las bei jeder Suche alle Nachrichten, unabhängig vom Suchwort. Als
ein Ausdruck (`IS TRUE`) prüft es nur die Fundstellen. Lokal im Leerlauf mit 100.000 Nachrichten (96 Anfragen
nacheinander, mit semantischer Suche): p50 84 → 31 ms, p95 92 → 35 ms. Der Lasttest ist damit noch nicht wiederholt; die
Zahlen oben stammen von davor. `test_search_plan.py` hält den Plan fest.

### 6. Schreibpfad der Commands: RLS-Funktion je Anweisung neu berechnet

Auf der Xeon-VM dauern einfache Anweisungen der Commands Hunderte Millisekunden, z. B. bei 250 Mitgliedern
`UPDATE conversation SET last_message_at = now() WHERE id = $1` im Mittel 183 ms mit 1.860 Puffer-Seiten, `SELECT … FROM
conversation WHERE id = $1` 118 ms, `INSERT INTO message` 105 ms (lokal 15–40 ms). Ursache ist die Policy über
`cf_my_conversation_ids()`: Postgres berechnet die Funktion für jede Anweisung neu (beim UPDATE zweimal, für USING und
WITH CHECK), und darin kostet `cf_visible_occurrence_ids()` allein 2.700 Puffer-Seiten und 6,5 ms (lokal, 500 Mitglieder).
Ein `message.send` führt mehrere solche Anweisungen aus. Das kostet auf jedem Rechner CPU, auf langsamen Kernen
bestimmt es die API-Zeiten.

**Abhilfe (nicht umgesetzt):** die sichtbaren Unterhaltungen bzw. Termine einmal je Transaktion berechnen und
wiederverwenden, oder die Policy für Anweisungen mit bekannter ID auf einen gezielten Test umstellen (ist *diese*
Unterhaltung sichtbar, statt alle sichtbaren aufzählen). Betrifft die RLS, also die drei Stellen aus AGENTS.md und
`test_contract.py`.

### 7. Ein PowerSync-Prozess und 10 Datenabruf-Plätze

PowerSync läuft als ein Node-Prozess (`-r unified`). Auf der Xeon-VM lag er im Kaltstart und beim Rundruf bei einem
Kern und darüber. Datenabrufe für alle Geräte teilen sich global 10 Plätze (`api.parameters.max_data_fetch_concurrency`,
Standard 10). Wer länger als 30 s auf einen Platz wartet, dem bricht PowerSync die Verbindung ab („Timeout while waiting
for data“, `SyncContext.ts`). Das SDK setzt danach je Bucket fort; der Erstsync aller 493 Geräte gelang so in 472 s.
Nach einem Neustart von PowerSync auf langsamer Hardware heißt das minutenlang wiederholte Verbindungsversuche. Mehrere
API-Prozesse (`-r api`) neben einem für die Replikation verteilen die Arbeit; `max_data_fetch_concurrency` ist ein
weiterer Hebel (nicht getestet).

## Empfehlung

1. PowerSync auf MongoDB-Speicher umstellen (Compose-Dienst `mongo`, Profil oder Standard) – der Schritt mit der größten
   Wirkung, Voraussetzung für mehr als etwa 100 gleichzeitig verbundene Geräte. Betrifft auch `backup.sh`, `restore.sh`,
   `check.sh`, `powersync-compact.sh`, die Betriebsdoku und die Lizenzfrage (MongoDB Community steht unter SSPL).
   Bleibt es bei Postgres: den [PowerSync-Patch](powersync-patch.md) einsetzen (250 Mitglieder 98 ms, nahe an MongoDB),
   sonst Streams zusammenlegen (Faktor 2, ohne Abstriche) und über `me_ok` entscheiden (Faktor 5, Sperre wirkt nach
   höchstens 5 min).
2. `max_concurrent_connections` anheben und `mem_limit` von PowerSync an die Vereinsgröße koppeln. Ab etwa 300 Geräten
   PowerSync aufteilen (ein `-r sync`, mehrere `-r api`) und in Caddy mit `dynamic a` und `lb_policy least_conn`
   verteilen (`deploy/compose.psscale.yaml`, `deploy/caddy/Caddyfile.psscale`); das Compose-Setup kennt heute nur einen
   Prozess.
3. RLS im Schreibpfad entlasten (6.) und die Suche untersuchen (5.): beides kostet unabhängig vom PowerSync-Speicher CPU
   und bestimmt auf langsamen Kernen die API-Zeiten.
4. Größe des Erstsyncs untersuchen (Historie in Buckets, Verdichtung).
5. Hardware (gemessen auf Hetzner, mit MongoDB): CAX21 bis etwa 250 Mitglieder, CAX31 mit aufgeteiltem PowerSync bis
   500. Der CAX11 hält die Zielwerte aus NF-PERF-01 bei 50 ständig Schreibenden auch mit 100 Mitgliedern nicht; für
   kleine Vereine mit wenig gleichzeitiger Aktivität kann er reichen (nicht gemessen).

## Wiederholen

Werkzeug `server/tests/lasttest.py`, Seed-Größe `CF_SEED_MEMBERS`, Overrides `deploy/compose.last.yaml` (Cgroup, Limit
1000), `deploy/compose.mongo.yaml` (MongoDB-Speicher) und `deploy/compose.pgcp.yaml` (gepatchter Postgres-Speicher,
[PowerSync-Patch](powersync-patch.md#einsetzen)), Skripte in `scripts/lasttest/`: `reseed.sh <n>` (frischer Stack,
Seed, Warten auf die Replikation), `run.sh <n>` (lokal, Cgroup `cflast` per `cpu.max 200000 100000` und `memory.max 4G`),
`analyse.py <tag>`, für Linux-Hosts mit systemd `slice/` (`build.sh`, `slices.sh`, `chain.sh 100-pg 250-mongo …`).
Rohwerte landen in `.last/` (nicht eingecheckt). Stack mit eigenem Projektnamen (`clubforge-last`) und Ports, dann

```bash
docker compose --profile tools run --rm -T tests python -m tests.lasttest --clients all --writers 50 --dauer 180
```

`compose.last.yaml` setzt PowerSync auf `service.last.yaml` (Limit 1000); den Lauf mit dem Standardlimit 200 bildet
das Override nicht mehr ab. Auf einem Linux-Host mit systemd als Cgroup-Treiber sind es Slices (`CF_CG=cflast.slice`, `CF_CG_GEN=cfgen.slice` in
`.env`, Grenzen per `[Slice] CPUQuota=200% MemoryMax=4G`). Erst messen, wenn PowerSync den Seed übernommen hat
(Rückstand des Replikations-Slots unter 1 MB). `--ohne-suche` lässt die Suchanfragen weg.

Mit eigener Lastmaschine (Hetzner): Testsystem einmal mit `scripts/lasttest/remote/setup-server.sh <private-ip>`
einrichten (`.env` im Testmodus, Ports 8443–8445 nur am privaten Interface, selbstsigniertes Zertifikat), Images mit
`scripts/lasttest/slice/build.sh` laden; die Lastmaschine braucht das Test-Image, `server/tests` und SSH zum Testsystem.
Dann auf der Lastmaschine `SERVER=<private-ip> PREFIX=cax21 scripts/lasttest/remote/gen.sh 100-pg 100-mongo 500-mongops`;
`scripts/lasttest/table.py <tags…>` fasst die Läufe zusammen.

Seit dem 04.11.2026 setzen die simulierten Geräte nach einem Abbruch je Bucket fort wie das SDK; vorher fingen sie von vorn
an und kamen auf der Xeon-VM nie durch den Erstsync. Die lokalen Werte oben gelten weiter: Dort brauchte kein Gerät im
Kaltstart einen zweiten Versuch. Seitdem zählt „Erstsync je Gerät“ die Bytes aller Versuche zusammen, und Wiederverbinden
nach einem Abbruch schickt die Position je Bucket statt eines gemeinsamen `after`.

Der Lasttest schreibt Nachrichten und ändert Zusagen: nie gegen den Teststack von pytest/E2E oder eine echte Instanz.
