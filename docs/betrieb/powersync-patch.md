# PowerSync: Postgres-Speicher mit Änderungsverfolgung (eigener Patch)

Stand 05.11.2026, PowerSync 1.27.2. Der Patch ist gebaut, getestet und im Lasttest gemessen, **aber nicht eingeschaltet**:
`deploy/compose.yaml` startet weiter das unveränderte Image `journeyapps/powersync-service:1.27.2`. Wer ihn einsetzen will,
folgt [Einsetzen](#einsetzen). Hintergrund und alle übrigen Engpässe: [Skalierung](skalierung.md).

## Kurzfassung

- **Problem:** Der Postgres-Speicher von PowerSync meldet bei jedem Checkpoint „alles hat sich geändert“. Jedes verbundene
  Gerät fragt deshalb bei jedem Schreibvorgang alle seine Parameter neu ab und prüft alle Buckets. Die Arbeit wächst mit
  Geräten × Schreibvorgängen (bei 500 Mitgliedern 58 s, bis eine Nachricht auf dem Gerät ist). Upstream offen:
  [#328](https://github.com/powersync-ja/powersync-service/issues/328),
  [#613](https://github.com/powersync-ja/powersync-service/issues/613).
- **Patch:** Der Postgres-Speicher meldet nur noch die Parameter und Daten-Buckets, die sich zwischen zwei Checkpoints
  geändert haben, wie der MongoDB-Speicher. Zwei Commits, zwei Dateien in `modules/module-postgres-storage`, keine Migration.
- **Wirkung (lokal, 2 Kerne, 50 Schreibende):** 250 Mitglieder 98 ms statt 7,7 s bis aufs Gerät (MongoDB 58 ms);
  500 Mitglieder 3,0 s statt 58 s (MongoDB 0,48 s).
- **Für clubforge** ändert sich am Code nichts: Server, App, Sync-Konfiguration und Migrationen sind dieselben. Mit dem
  Original-Image ist alles richtig, nur langsam. Der MongoDB-Speicher ist vom Patch nicht berührt.

## Was der Patch ändert

Quelle: Fork von `powersync-ja/powersync-service`, Branch `clubforge/pg-checkpoint-changes` auf dem Tag `v1.27.2`. Die
beiden Commits liegen als Patch-Dateien in `scripts/powersync-patch/`:

| Patch | Inhalt |
|---|---|
| `0001-…-track-parameter-lookup-….patch` | Geänderte Parameter je Checkpoint-Paar, Cache, Tests |
| `0002-…-track-changed-data-buck….patch` | Geänderte Daten-Buckets, wenn der optionale Index existiert |

Geändert sind nur `modules/module-postgres-storage/src/storage/PostgresSyncRulesStorage.ts` (+172/−7) und der neue Test
`modules/module-postgres-storage/test/src/checkpoint_changes.test.ts`. Der Patch lässt sich unverändert auf `v1.28.0`
und auf den aktuellen `main` von PowerSync anwenden (geprüft am 04.11.2026; `main` steht inzwischen unter Apache-2.0).

### Vorher

```js
async getCheckpointChanges(options) {
    // We do not track individual changes yet
    return CHECKPOINT_INVALIDATE_ALL;
}
```

`watchCheckpointChanges` gab für jeden Checkpoint `CHECKPOINT_INVALIDATE_ALL` weiter. `BucketChecksumState` im Kern von
PowerSync führt daraufhin für die Verbindung alle Parameter-Abfragen neu aus (eine je Stream, bei uns 21) und berechnet die
Prüfsummen aller ihrer Buckets.

### 1. Geänderte Parameter

`bucket_parameters.id` und `bucket_data.op_id` ziehen ihre Werte aus derselben Sequenz (`op_id_sequence`), und ein
Checkpoint ist die höchste op_id zu seinem Zeitpunkt. Alle Parameter-Zeilen, die zwischen zwei Checkpoints geschrieben
wurden, liegen deshalb genau im Bereich `(letzter, nächster]`:

```sql
SELECT DISTINCT lookup FROM bucket_parameters
WHERE group_id = $1 AND id > $last AND id <= $next
LIMIT 1001
```

- PowerSync schreibt bei jeder Änderung einer Parameter-Zeile eine neue Zeile, auch beim Löschen (leere Bucket-Liste).
  Ein Wechsel von Person A zu Person B erzeugt also Zeilen für beide Lookups; beide Geräte fragen neu ab.
- `lookup` ist BSON (`{l: [werte]}`). Der Patch wandelt es mit `JSONBig.stringify(deserializeBson(lookup).l)` in die Form
  um, die `BucketChecksumState` für die Lookups einer Verbindung speichert (`ScopedParameterLookup.serializedRepresentation`).
  Nur Verbindungen, deren Lookups getroffen sind, fragen neu ab.
- Mehr als 1.000 verschiedene Lookups im Bereich: „alle Parameter geändert“ wie bisher (z. B. Seed, Massenimport).
- Ein Checkpoint, der zurückgeht (`next < last`, z. B. neue Sync-Regeln), und der erste Checkpoint einer Verbindung
  liefern wie bisher `CHECKPOINT_INVALIDATE_ALL`.

### 2. Geänderte Daten-Buckets (mit optionalem Index)

```sql
SELECT bucket_name FROM bucket_data
WHERE group_id = $1 AND op_id > $last AND op_id <= $next
ORDER BY op_id LIMIT 10001
```

- Die Abfrage braucht den Index `bucket_data_op_id_index ON powersync.bucket_data (group_id, op_id)`. Der Primärschlüssel
  beginnt mit `bucket_name` und hilft hier nicht. Ohne Index würde jede Abfrage die Tabelle lesen.
- Der Speicher prüft höchstens einmal je Minute, ob der Index existiert und gültig ist (`pg_index.indisvalid`). Ohne ihn
  meldet er bei den Daten-Buckets weiter „alles geändert“, mit den geänderten Parametern aus 1. Das ist der Zustand des
  Images `…-pgcp` (nur Patch 0001).
- Mehr als 10.000 Zeilen im Bereich (Gerät hat viele Checkpoints übersprungen): „alle Daten-Buckets geändert“.
- Kompaktierung: `compact` behält für jeden Bucket die höchste op_id (MOVE an Ort und Stelle, CLEAR auf der letzten
  entfernten op_id) und läuft in einer Transaktion. Entfernt sie Operationen aus dem Bereich, gibt es eine spätere op_id
  desselben Buckets; das Gerät sieht die Änderung dann einen Checkpoint später, nicht nie.

### 3. Gemeinsamer Cache

`getCheckpointChanges` ist für alle Verbindungen gleich, wenn sie denselben Schritt von Checkpoint zu Checkpoint machen.
Der Patch hält die Ergebnisse in einem LRU-Cache je Paar `letzter__nächster` (50 Einträge, höchstens 12 MB), wie der
MongoDB-Speicher. Bei 500 Geräten läuft die Bereichsabfrage je Checkpoint also einmal, nicht 500-mal.

### Warum keine Migration

PowerSync merkt sich im Speicher, welche Migration zuletzt lief. Eine eigene Migration für den Index würde ein späteres
Zurück auf das Original-Image verhindern: Es kennt die Migration nicht und startet nicht. Der Index ist deshalb ein
Betriebsschritt (`scripts/powersync-patch/index.sh`), und der Patch kommt auch ohne ihn aus. Das Original-Image ignoriert
den Index; er kostet beim Schreiben einen Eintrag je Zeile in `bucket_data` (nicht gesondert gemessen).

### Was nicht geändert ist

- Der MongoDB-Speicher (`module-mongodb-storage`), die Replikation aus Postgres, das Sync-Protokoll und die Clients.
- clubforge: Server, App, `sync-config.yaml`, Migrationen, `deploy/compose.yaml`.
- Je Gerät und Checkpoint bleibt eine Abfrage auf `write_checkpoints` (eigene Schreibvorgänge des Geräts); sie ist billig,
  aber die verbleibende Arbeit je Gerät.

### Annahmen und Grenzen

- **Parameter-Zeilen werden nicht verdichtet.** Heute räumt `compact` sie im Postgres-Speicher nie ab. PR
  [#761](https://github.com/powersync-ja/powersync-service/pull/761) will das ändern. Kommt das, kann eine verdichtete
  Zeile aus dem Bereich fallen; der Patch bräuchte dann eine Schranke wie `parameterChangesInvalidBefore` im
  MongoDB-Speicher. Bei jedem PowerSync-Update prüfen.
- **Ein globaler Engpass bleibt:** Alle Datenabrufe teilen sich 10 Plätze (`api.parameters.max_data_fetch_concurrency`).
  Bei 500 Mitgliedern auf 2 Kernen warten die Geräte jetzt dort (im Log `acquiring_lock`), und die Kerne sind voll.
- **Fork-Pflege:** Bis PowerSync den Patch übernimmt, muss jedes PowerSync-Update neu gebaut werden. Ein vergessenes Update
  ist kein Fehler, nur wieder langsam.

## Einsetzen

1. Image bauen (lokal, keine Actions-Minuten):

   ```bash
   scripts/powersync-patch/build.sh                        # → clubforge/powersync-service:1.27.2-pgcp2
   PLATFORM=linux/amd64 scripts/powersync-patch/build.sh   # für x86-Server
   PS_TAG=v1.28.0 scripts/powersync-patch/build.sh         # neuere PowerSync-Version
   ```

   Das Skript klont den Tag von GitHub, wendet die Patches mit `git am` an (bricht ab, wenn einer nicht passt) und baut
   mit dem `service/Dockerfile` von PowerSync. Für eine Instanz das Image in eine Registry schieben und in
   `deploy/compose.yaml` per Digest eintragen, oder für eine Testinstanz per `docker save | ssh … docker load` laden
   (wie `scripts/ship-image.sh`).
2. PowerSync mit dem neuen Image starten. Der Patch ändert das Schema nicht: PowerSync startet auf dem vorhandenen
   Speicher ohne neue Replikation, die Geräte verbinden sich nur neu.
3. Index anlegen, sobald PowerSync sein Schema hat: `scripts/powersync-patch/index.sh` (idempotent, `CONCURRENTLY`,
   ersetzt einen ungültigen Index aus einem abgebrochenen Lauf, tut nichts bei MongoDB-Speicher). Der Speicher bemerkt
   den Index nach spätestens einer Minute.
4. Zurück: Image wieder auf `journeyapps/powersync-service` stellen. Der Index darf bleiben. Geprüft im Lasttest-Stack:
   Original-Image auf dem Speicher mit Index gestartet (keine Migration, keine neue Replikation), `test_live_sync.py`
   grün, danach zurück auf den Patch, wieder grün.

Im Lasttest-Stack: `COMPOSE_FILE=compose.yaml:compose.last.yaml:compose.pgcp.yaml` in `deploy/.env`, anderes Image über
`PS_PATCHED_IMAGE`, die Tuning-Variante über `PS_CONFIG=service.pgtune.yaml`.

## Getestet

### PowerSync (im Fork)

Neue Tests in `checkpoint_changes.test.ts`, je für die Speicherformate v1 und v2 (8 Tests):

| Test | Prüft |
|---|---|
| only lookups written between two checkpoints are reported | Nur Daten geändert → keine Parameter; Parameter von Person 1 zu 2 → beide Lookups, gleiche Form wie `serializedRepresentation`; Löschen → Lookup; Bereich über mehrere Checkpoints; rückwärts → alles neu |
| too many changed lookups invalidate all parameter buckets | 1.001 Lookups → „alle Parameter geändert“ |
| data bucket changes need the optional op_id index | ohne Index → alle Daten-Buckets; mit Index → genau der eine geänderte Bucket; leerer Bereich → nichts |
| watchCheckpointChanges reports parameter changes after the first checkpoint | erste Meldung alles, dann nur Daten ohne Parameter, dann genau der neue Lookup |

Vorhandene Suiten (in Containern, `node:24.22.1-trixie`, Postgres 17 als Speicher und als Quelle,
`TEST_MONGO_STORAGE=false`):

| Suite | auf v1.27.2 | auf PowerSync-`main` (`ddf748c0`) |
|---|---|---|
| `module-postgres-storage` | 180 bestanden | 220 bestanden, 2 übersprungen |
| dieselbe mit angelegtem Index¹ | – | 209 bestanden, 2 übersprungen |
| `service-core` | 306 bestanden | 462 bestanden |
| `module-postgres` (Replikation) | 167 bestanden, 1 gescheitert² | 171 bestanden, 12 übersprungen, 1 gescheitert² (mit Index) |

¹ Ohne `checkpoint_changes` und `migrations`: Der Migrationstest löscht die Tabellen und damit den Index. Ein früherer
Lauf auf v1.27.2 „mit Index“ hatte das nicht beachtet und zählt deshalb nicht. Dass der Index am Ende noch bestand, ist
geprüft. Den Weg mit Index deckt außerdem der eigene Test der Daten-Buckets ab.
² `pg_test › uses custom lookup` verbindet sich fest mit `localhost`, die Quell-Datenbank lief in einem eigenen Container.
Mit dem Patch nicht verbunden.

Die Suiten des MongoDB-Speichers liefen nicht; sein Code ist unverändert. `build.sh` aus einem frischen Klon ergab dasselbe
Image (gleiche Image-ID) wie der Build aus dem Fork.

### clubforge

- **Server-Tests mit dem gepatchten Image** (`…-pgcp2`, `service.pgtune.yaml`, Standard-Seed, Index angelegt):
  861 bestanden, 29 übersprungen, 0 fehlgeschlagen. Darin `test_contract.py` (Sync gegen Referenzmodell und RLS).
- **Server-Tests auf `main` mit dem Original-Image** (Hauptstack, Standard-Seed, nach dem Merge):
  885 bestanden, 5 übersprungen, 0 fehlgeschlagen, darunter `test_live_sync.py`.
- **Neuer Test `server/tests/test_live_sync.py`:** Hält `/sync/stream` offen wie ein Gerät und führt die Bucket-Liste
  aus `checkpoint` und `checkpoint_diff`. Prüft, dass eine neue Gruppe ankommt, ein Austritt sie wieder entfernt, eine
  App-Sperre alle Buckets entzieht (oder die Verbindung beendet) und eine Verbindung nach dem Entsperren alles
  zurückbekommt. Ohne Neuabfrage der Parameter würde ein Gerät eine neue Gruppe nie sehen; genau das konnte der Lasttest
  nicht erkennen. Grün mit Original- und gepatchtem Image. Er setzt die Sperre direkt auf `member.app_blocked_at`:
  `cf_set_app_access` liefert ohne Admin-Kontext nur `false`.
- Nicht geprüft: der Live-Test gegen MongoDB-Speicher, E2E-Tests mit dem Patch, ein längerer Betrieb mit Kompaktierung
  während der Last, ein amd64-Build und der Patch auf Hetzner.

### Lasttest

Lokal, Mac mini M4, Stack `clubforge-last` in einer Cgroup mit 2 CPU und 4 GB, 50 ständig schreibende Geräte, 180 s
Dauerbetrieb, ein Lauf je Variante, `max_concurrent_connections: 1000`. Werkzeug und Ablauf: [Skalierung](skalierung.md#wiederholen).
„Original“ ist das unveränderte Image mit der ausgelieferten Sync-Konfiguration.

**250 Mitglieder (246 Geräte):**

| | Original | Patch | Patch + Tuning¹ | MongoDB |
|---|---|---|---|---|
| Nachricht → Gerät p50 / p95 | 7,7 s / 12,5 s | **98 ms / 0,67 s** | 92 ms / 0,65 s | 58 ms / 0,36 s |
| Zustellungen | 12.210, 0 fehlen | 12.571, 0 fehlen | 12.919, 0 fehlen | 12.445, 0 fehlen |
| API alle Anfragen p95 | 355 ms | 93 ms | 79 ms | 70 ms |
| Suche serverseitig p95 | 612 ms | 183 ms | 175 ms | 135 ms |
| Rundruf an alle, p50 bis Gerät | 2,6 s | 453 ms | 314 ms | 408 ms |
| Parameter-Abfragen von PowerSync (Aufrufe / Zeit in Postgres) | 529.000 / 296 s | 13.800 / 4,5 s | – | – |

**500 Mitglieder (493 Geräte):**

| | Original | nur Parameter (`…-pgcp`) | Patch | Patch + Tuning¹ | MongoDB |
|---|---|---|---|---|---|
| Nachricht → Gerät p50 / p95 | 58 s / 79 s | 2,7 s / 8,6 s | **3,0 s / 9,2 s** | 1,2 s / 12,4 s | 0,48 s / 8,1 s |
| API alle Anfragen p95 | 763 ms | 259 ms | 268 ms | 216 ms | 247 ms |
| Rundruf an alle, p50 bis Gerät | 11 s | 1,0 s | 0,84 s | 0,94 s | 0,4 s |
| Parameter-Abfragen (Aufrufe / Zeit) | 357.600 / 542 s | 27.600 / 24 s | 27.600 / 29 s | – | – |
| Prüfsummen-Abfragen (Aufrufe) | 12.300 | 127.100 | 18.900 | – | – |

¹ `service.pgtune.yaml`: `storage.max_pool_size: 32`, `max_data_fetch_concurrency: 30`.

- Die verbleibenden Parameter-Abfragen fallen nur beim Erstsync und beim Wiederverbinden an.
- Ohne Index fragen die Geräte nach jedem Checkpoint alle Prüfsummen ab; im Original waren es weniger, weil die Geräte
  die meisten Checkpoints übersprungen haben. Mit Index sinkt die Zahl auf ein Siebtel.
- Bei 500 Mitgliedern verbessert das Tuning den Median, verschlechtert aber p95; bei 250 bringt es nichts. Nicht übernehmen.
- Zwischen „nur Parameter“ und „Patch“ liegt bei 500 der Unterschied im Rauschen eines einzelnen Laufs; der Index senkt vor
  allem die Last in Postgres.
- Speicher: PowerSync mit Patch rund 590 MB bei 250 Mitgliedern; mit MongoDB brauchten PowerSync und mongod zusammen
  rund 1,5 GB.
- Unverändert: Erstsync (7–9 MB je Gerät bei 500) und Kaltstart (73 s für 493 Geräte), die Suche selbst.

## Upstream-Beitrag

Fork: [cygnusb/powersync-service](https://github.com/cygnusb/powersync-service), Branch `postgres-checkpoint-changes`.
Dieselben zwei Commits, auf den aktuellen `main` von PowerSync gesetzt (Stand 03.11.2026, `ddf748c0`), mit Changeset
(`@powersync/service-module-postgres-storage`: minor), Prettier-geprüft und dort erneut getestet. Noch kein Pull Request:
PowerSync verlangt die Zustimmung zur [CLA](https://www.powersync.com/legal/cla) und bittet bei Änderungen an der
Implementierung, das vorher in einem Issue zu besprechen (#328/#613 sind dafür da). Die Patches in
`scripts/powersync-patch/` bleiben auf v1.27.2, weil das die Version im Compose-Setup ist.

## Offene Entscheidungen

1. Eigener Fork pflegen oder den Patch bei PowerSync als PR zu #328/#613 einreichen (mit Changeset), damit er upstream
   gepflegt wird.
2. Wo das Image gebaut wird und ob `deploy/compose.yaml` darauf umstellt; dann gehört `index.sh` in den Ablauf von
   `update.sh` bzw. `check.sh`.
3. Ob MongoDB als Speicher (Empfehlung in [Skalierung](skalierung.md#empfehlung)) damit entfällt. Für 250 Mitglieder
   reicht der Patch; bei 500 ist MongoDB weiter schneller.
