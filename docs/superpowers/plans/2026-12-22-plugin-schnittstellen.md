# Schnittstellen der Plugin-Wellen 1 bis 3

Für alle Stränge verbindlich: Namen, Tabellen, Endpunkte und Signaturen, die Nachbarn voneinander brauchen. Grundlage:
[Entwurf](../specs/2026-12-22-plugin-system-design.md), [ADR 0004](../../adr/0004-plugin-system.md). Bei Widerspruch gilt der ADR vor dem Entwurf.
Wer hier etwas ändern muss, ändert zuerst dieses Dokument und sagt es der Koordination.

**Offen gelassen:** Layout als Konfiguration (Entwurf § 4.1) und die Navigation. Dazu entsteht ein eigener Entwurf. Dieses Dokument legt nur fest, was
der Server für die Stellen liefert (`GET /api/v1/plugins`), nicht, wo die App es zeigt.

## 1. Was schon steht (Welle 0)

| Vertrag | Ort | Benutzen |
|---|---|---|
| Manifest | `clubforge/plugins/manifest.py` | `parse_manifest(raw: bytes) -> Manifest`, wirft `ManifestError(issues)`; `Manifest.has_package`, `SLOTS`, `RESERVED_IDS`, `FILENAME` |
| Rechte, Webhook-Rechte | `clubforge/plugins/scopes.py` | `SCOPES`, `get(key)`, `ACT_COMMANDS`, `WEBHOOKS`, `ALWAYS_SENT` |
| Schema der Sammlungen | `clubforge/plugins/record_schema.py` | `check_schema(schema)`, `validate(schema, value, max_bytes) -> list[Issue]`, `SYNC_BYTES`, `ONLINE_BYTES` |
| Kopfzeilen der Pakete | `clubforge/plugins/headers.py`, `headers.v1.json` | `package_headers(app_origin, plugin_id, version, own_service=, connect_hosts=) -> dict` |
| Brücke | `packages/plugin-sdk` | `connect()`, `METHODS`, `ERROR_CODES`, `Params<M>`, `Result<M>` |
| Host-Teil | `packages/plugin-host` | `openPlugin(HostOptions) -> PluginHost`, `Handlers` |
| Erzeugte Schemas | `docs/plugins/schema/`, Kopie in `clubforge/plugins/schema/` | nach jeder Änderung `scripts/plugin-schema.sh` |
| Sandbox-Versuch | `e2e/plugin-sandbox/run.sh` | nach jeder Änderung an Kopfzeilen, Host oder CSP der App |

`Issue.message` ist ein fester deutscher Satz; Englisch steht in `locales/en/problems.json` (`test_plugin_contracts.py` prüft es). In einer Antwort
der API übersetzt `errors.phrase`.

## 2. Migrationen

Kette `0051 → 0052 → … → 0057`. Jede Nummer hat genau einen Strang. **`0052` zuerst:** Der Strang Registrierung committet sie als Erstes, die anderen
Stränge der Welle 1 holen diesen Commit mit `git merge`, bevor sie ihre Migration schreiben.
Das weicht bewusst von Regel 2 der Koordination ab (`down_revision` ist sonst in jedem Strang dieselbe): `0053` und `0054` verweisen auf `plugin`.

| Nummer | Strang | Inhalt |
|---|---|---|
| `0052_plugins` | 1a Registrierung | `service_namespace`, `plugin`, `plugin_version`, `plugin_role`, `plugin_group`, `plugin_setting`, `plugin_subject` |
| `0053_plugin_records` | 1c Sammlungen | `plugin_record`, Spalten an `extension_record` |
| `0054_plugin_web` | 1d Paket und Brücke | `plugin_file`, `plugin_consent`, `plugin_session`, `login_ticket.kind = 'plugin'` |
| `0055_plugin_bot` | 2a Bot | `source_plugin_id` und `external_key` an `event`, `news_post` |
| `0056_plugin_stats` | 3c Statistik | nur Funktionen |
| `0057_plugin_chat` | 3d Bot im Chat | `source_plugin_id` an `message` |

„Im Namen von“, Handy-Übergabe und Container-Rezept brauchen keine eigene Migration; ihre Tabellen liegen in `0054`.

Für alle gilt: RLS an, Verwaltung nur `cf_is_club_admin()`; DEFINER-Funktionen mit `SET search_path = public, pg_temp`, `REVOKE … FROM PUBLIC` und
Eintrag in `API_MAY_EXECUTE`, wenn die API sie ruft. Keine der neuen Tabellen kommt in den Sync.

### 0052

```text
service_namespace  namespace text PK, account_id uuid NULL → service_account ON DELETE SET NULL (nur indiziert), created_at
plugin             id uuid PK, slug text UNIQUE → service_namespace, account_id uuid UNIQUE → service_account,
                   status text ('enabled','disabled','removing'), active_version uuid NULL → plugin_version,
                   pending_version uuid NULL → plugin_version, scopes text[] (erteilt), connect_hosts text[] (bestätigt),
                   service_url text NULL, installed_by uuid NULL → member, created_at, updated_at
plugin_version     id uuid PK, plugin_id → plugin ON DELETE CASCADE, version text, manifest jsonb, sha256 text,
                   uploaded_by uuid NULL → member, created_at, UNIQUE (plugin_id, version)
plugin_role        plugin_id, role text, club_role text NULL, member_id uuid NULL → member; genau eins von beiden gesetzt
plugin_group       plugin_id, rudel_id → rudel ON DELETE CASCADE, PK (plugin_id, rudel_id)
plugin_setting     plugin_id, key text, value jsonb NULL, secret_enc text NULL, updated_at, PK (plugin_id, key)
plugin_subject     plugin_id, member_id → member, subject uuid UNIQUE (zufällig), stats_subject uuid UNIQUE (zufällig, nur für
                   stats:pseudonymous), created_at, PK (plugin_id, member_id)
```

- **Namespace:** Die Migration bindet jeden vorhandenen Namespace an das Konto, das zuletzt geschrieben hat, und schreibt bei Doppelungen einen Eintrag
  ins Audit-Log (`integration.namespace.bound`). `cf_integration_may_write(ns)` verlangt danach **zusätzlich** die Bindung. Ein Dienstkonto ohne Manifest
  darf mehrere Namespaces besitzen, wenn seine Rechte sie nennen; deshalb ist `account_id` nicht `UNIQUE`. Ein freier Namespace gehört dem Ersten, der darin schreibt, außer ein Plugin trägt ihn schon.
- **Dienstkonto:** Jedes Plugin bekommt eins, auch ohne Dienst. Seine `scopes` sind die erteilten Rechte plus `ext:write:<slug>`. Webhooks laufen über
  ein `webhook_subscription` dieses Kontos mit `Manifest.webhooks` und `ALWAYS_SENT`. Die alten Endpunkte `/admin/integrations/accounts/…` lehnen
  Änderungen an Konten eines Plugins mit `409 plugin_account` ab.
- **`plugin_subject` ist zufällig**, nicht abgeleitet: Aus einer abgeleiteten Kennung ließe sich mit einer Mitgliederliste die Person zurückrechnen.
  Die Zeile bleibt nach der Anonymisierung, bis `MemberAnonymized` zugestellt oder endgültig gescheitert ist, dann löscht sie der Worker. Deshalb
  **nicht** in `lifecycle.OWN_ROWS`, sondern in `lifecycle.retention`.
- **`stats_subject`** steht nur in Antworten der Statistik und kommt nie zusammen mit `subject` vor, auch nicht in Fehlern oder Protokollen, die das Plugin
  sieht. Sonst ließe sich der Verlauf über `members:read` benennen.
- `plugin_setting.secret_enc` mit eigenem Schlüssel (`keys.derived_fernet_key`), nie in Antworten der Verwaltung, nur „gesetzt“.

### 0053

```text
plugin_record      id uuid PK, plugin_id → plugin ON DELETE CASCADE, collection text, owner_type text, owner_id uuid NULL,
                   author_id uuid NULL → member, data jsonb, version integer DEFAULT 1, bytes integer, created_at, updated_at
                   Index (plugin_id, collection, created_at, id), (owner_type, owner_id), (author_id)
extension_record   + author_id uuid NULL → member, + version integer DEFAULT 1
```

- Funktionen: `cf_plugin_roles(p_plugin uuid) → text[]` (Rollen der handelnden Person, enthält `club_admin`), `cf_plugin_may(p_plugin uuid, p_collection text,
  p_right text, p_owner_type text, p_owner_id uuid, p_author uuid) → boolean`. Beide liest die RLS von `plugin_record`.
- **`viewers`** an `member` ist nur die Person selbst (so wie die Zielgruppe von `extension_record`), an `club` jedes aktive Mitglied.
- **`extension_record` misst Zeichen von `data::text`** (höchstens 16384), `validate(…, SYNC_BYTES)` misst kompaktes JSON in Bytes. `jsonb` setzt
  Leerzeichen, ein knapp gültiger Datensatz kann also am CHECK scheitern. Den Fehler als `422 invalid_record` melden, nicht als 500.
- `author_id` nicht in die Streams aufnehmen, die an andere gehen. Braucht die App „mein Datensatz“, prüft sie es über REST.
- Anonymisierung: Zeilen beider Tabellen mit `author_id` oder `owner_type = 'member'` der Person löschen. `lifecycle.OWN_ROWS` passt nicht, die Schleife
  erwartet eine Spalte `member_id`; also eigene Anweisung daneben. Dieselben Zeilen in `build_export`.

### 0054

```text
plugin_file        version_id → plugin_version ON DELETE CASCADE, path text, content bytea, sha256 text, mime text, PK (version_id, path)
plugin_consent     plugin_id, member_id → member, kind text ('identity','act'), scope text, background boolean, expires_at timestamptz NULL,
                   granted_at, PK (plugin_id, member_id, kind, scope)
plugin_session     id uuid PK, token_hash text UNIQUE, plugin_id, member_id → member, page text, expires_at, created_at, revoked_at
login_ticket       kind + 'plugin', + plugin_id uuid NULL → plugin ON DELETE CASCADE, + page text NULL
domain_event       + via_plugin_id uuid NULL   (für „über Plugin ‹Name›“)
```

`plugin_consent` und `plugin_session` in `lifecycle.OWN_ROWS`, Zustimmungen auch in den Export.

### 0055 bis 0057

- `0055`: Funktion `cf_integration_commitments` (§ 8.1); `event.source_plugin_id`, `event.external_key`, `event.manual_fields text[]`, UNIQUE `(source_plugin_id, external_key)`; dasselbe an `news_post`.
  `news_post.author_id` darf leer sein, wenn `source_plugin_id` gesetzt ist (CHECK). `event.created_by` ist schon heute NULL-fähig. Betroffen sind
  `cf_refresh_news_row` (baut `aud_members` aus `author_id`), `news.publish_due` und der Contract-Test.
- `0056`: `cf_plugin_stats_series(p_plugin, p_from, p_to, p_period, p_rudel)` und `cf_plugin_stats_commitments(p_plugin, p_from, p_to, …)`, beide DEFINER, prüfen
  Recht und Rolle selbst. `…_commitments` nennt Personen nur als `stats_subject` und lässt Termine mit `participants_visibility = 'responsible'` aus.
- `0057`: `message.source_plugin_id`, `message.author_id` NULL-fähig mit CHECK. Trigger, Zustellung (`delivery._precheck`), Suche und Moderation lesen
  `author_id`; jede Stelle einzeln prüfen.

## 3. Gemeinsame Python-Funktionen

```python
# plugins/registry.py (1a)
@dataclass(frozen=True)
class Plugin:
    id: UUID; slug: str; version: str; name: Text; status: str; account_id: UUID
    scopes: frozenset[str]            # erteilt
    group_ids: frozenset[UUID]        # freigegeben, ohne inzwischen private Gruppen
    manifest: Manifest                # der aktiven Fassung

def load(conn: Connection, slug: str) -> Plugin | None            # nur 'enabled' und Modul an
def require(conn: Connection, slug: str, *scopes: str) -> Plugin  # sonst Problem 404 plugin_not_found, 403 missing_scope
def by_account(conn: Connection, account_id: UUID) -> Plugin | None
def subject(conn: Connection, plugin: UUID, member: UUID) -> UUID          # legt beide Kennungen bei Bedarf an
def stats_subject(conn: Connection, plugin: UUID, member: UUID) -> UUID    # nur für die Statistik (3c)
def member_of(conn: Connection, plugin: UUID, subject: UUID) -> UUID | None
def roles(conn: Connection, plugin: UUID, member: UUID) -> frozenset[str]  # wie cf_plugin_roles

# plugins/session.py (1d): wer eine Plugin-Seite benutzt
@dataclass(frozen=True)
class PluginUser:
    plugin: Plugin; member_id: UUID; via: Literal["app", "handoff"]
def current_plugin_user(slug: str, …) -> PluginUser      # FastAPI-Dependency: Sitzung/Token der App oder Plugin-Sitzung
def plugin_tx(u: PluginUser) -> Iterator[Connection]     # app.member_id und app.plugin_id gesetzt

# plugins/tokens.py (1d)
def issue(conn: Connection, u: PluginUser) -> tuple[str, datetime]

# plugins/consent.py (1d)
def granted(conn: Connection, plugin: UUID, member: UUID, scope: str, *, background: bool = False) -> bool
def grant(…) -> None; def revoke(conn: Connection, plugin: UUID, member: UUID) -> None  # emittiert ConsentRevoked

# plugins/records.py (1c)
def put(conn: Connection, u: PluginUser, collection: str, owner: Owner, data: dict, *, id: UUID | None, version: int | None) -> Record

# plugins/act.py (2b)
def precheck(conn: Connection, plugin: Plugin, member: UUID, command: str, payload: dict) -> None   # private Ziele, fremde Personen → 403
def run(plugin: Plugin, member: UUID, command: str, payload: dict, key: UUID) -> tuple[int, dict]   # ruft commands.run
```

- `app.plugin_id` ist ein neuer Kontext neben `app.member_id` und `app.integration_id`. Eine Plugin-Sitzung öffnet **nur** die Endpunkte unter
  `/api/v1/plugins/{slug}/`; jeder andere Router lehnt ihr Token ab.
- `act.run` leitet den Schlüssel für `commands.run` aus Plugin, Person und mitgegebenem Schlüssel ab (`stable`), sonst könnte ein Plugin Antworten fremder
  Commands aus `command_log` abfragen. Achtung: `commands.run` lehnt alte **UUIDv7** ab und liest die Zeit aus dem Schlüssel; ein abgeleiteter
  UUIDv5 trägt keine. Das Alter also am mitgegebenen Schlüssel prüfen.

## 4. Endpunkte

### Verwaltung (1a), `/api/v1/admin/plugins`, nur Vereins-Admin, `module_gate("integrations")`

| Endpunkt | Zweck |
|---|---|
| `GET ""` | Liste mit Status, Fassung, Rechten, offenen Löschungen |
| `POST ""` | Upload (`application/json` oder `application/zip`, Rohdaten) → `201 {id, slug, version, state, manifest, new_scopes}`; `state` ist `review` oder `active` |
| `POST /{slug}/approve` | `{scopes, connect_hosts, roles, group_ids, service_url?}` → Token und Webhook-Geheimnis einmalig, wenn ein Dienst da ist |
| `PATCH /{slug}` | `{status?, roles?, group_ids?}` |
| `GET, PUT /{slug}/settings` | Geheimnisse nur schreibend |
| `POST /{slug}/rollback` | vorherige Fassung |
| `DELETE /{slug}` | Entfernen samt Daten, zuletzt `PluginUninstalled` |

Fehler im Manifest: `422 invalid_manifest` mit `issues: [{path, message}]`. Audit-Schlüssel `plugin.*` mit Beschriftung im Katalog.
Das ZIP prüft 1d: `plugins/package.py: read_zip(raw: bytes) -> tuple[bytes, dict[str, bytes]]` (Manifest, Dateien); höchstens 10 MB entpackt, 500 Dateien, keine
Verweise, Pfade ohne `..`. 1a ruft sie; bis sie da ist, nimmt 1a nur JSON an.

### Für die App (1a und 1d), `/api/v1/plugins`

| Endpunkt | Brücke | Strang |
|---|---|---|
| `GET ""` | – | 1a: je Plugin `slug, version, name, identity, scopes, pages, blocks, slots, consent`; `slots` schon nach `visible_to` gefiltert |
| `POST /{slug}/token` | `identity.token` | 1d; ohne Zustimmung `403 consent_required` |
| `GET, PUT, DELETE /{slug}/consent` | – | 1d |
| `POST /{slug}/open` | – | 1d legt den Einmal-Code an, 2c benutzt ihn: `{page}` → `{url}` mit `#<code>` |
| `POST /{slug}/session` | – | 2c: `{code}` → `{token, expires_at, display_name}` |
| `GET /{slug}/records/{collection}` | `records.list` | 1c |
| `GET, PUT, DELETE /{slug}/records/{collection}/{id}`, `POST /{slug}/records/{collection}` | `records.get/put/delete` | 1c |
| `GET /{slug}/events`, `/members`, `/groups` | `events.list`, `members.search`, `groups.list` | 1d: Schnittmenge aus Plugin **und** Person |
| `POST /{slug}/act` | `act.run` | 2b |
| `GET /{slug}/stats/series`, `/stats/commitments` | `stats.*` | 3c, nur für `Manifest.stats.visible_to` |

Felder der Antworten sind die der Brücke (`Result<M>`), Namen in snake_case. Der Host reicht sie unverändert durch; `openPlugin` prüft sie gegen das Schema.
Statt der Mitglieds-ID steht überall die Kennung des Plugins (`subject`, in der Statistik `stats_subject`); einzige Ausnahme ist `member_id` im Plugin-Token mit dem Recht `members:read`. Codes der API übersetzt der Handler in `ERROR_CODES`; unbekannte
werden `rejected` mit `details.problem`.

### Dienste, `/api/v1/integration`

| Endpunkt | Recht | Strang |
|---|---|---|
| `GET /groups` | `groups:read` | 1a |
| `GET /plugin` (Rollen mit Kennungen, Einstellungen samt Geheimnissen) | eigenes Konto | 1a |
| `GET /events` + `cancel_reason`, `responsibles` (nur mit `members:read`) | `events:read` | 2a |
| `PUT, DELETE /plugin/events/{external_key}`, `/plugin/news/{external_key}` → `{id, skipped_fields}` | `events:write`, `news:write` | 2a |
| `GET, PUT, DELETE /plugin/records/{collection}…` | `plugin` in den Rechten der Sammlung | 1c |
| `POST /notify` + `to: {persons: [...]}` oder `{role}` | `notify:member` | 2a |
| `POST /act` `{person, command, payload, key}` | `act:<command>` und Zustimmung mit `background` | 2b |
| `GET /stats/…` | `stats:*`; `stats:pseudonymous` ohne Termine mit eingeschränkter Teilnehmerliste | 3c |
| `GET /commitments` (§ 8.1) | `commitments:read` | 2a |
| `POST /plugin/messages` | `chat:write` | 3d |

`cancel_reason` und `responsibles` sind neue Spalten von `cf_integration_occurrences`; der Rückgabetyp ändert sich, also `DROP` und neu anlegen samt Rechten.

### Auslieferung (1d)

- `GET /plugins/{id}/{version}/{path}`: Datei aus `plugin_file` der aktiven oder vorherigen Fassung, Kopfzeilen **nur** aus `package_headers`. Unbekannt oder
  abgeschaltet: 404 mit denselben Kopfzeilen. `version` im Pfad, also `Cache-Control: public, max-age=31536000, immutable`; beim Abschalten sperren Token und
  API, die Dateien selbst sind öffentlich.
- `GET /plugins/open`: Host-Seite (2c), eigene CSP mit `frame-src 'self'`, `frame-ancestors 'none'`.
- **Beide Caddyfiles**, Reihenfolge vor dem App-Handler:
  1. `/plugins/<id>/api/*` (2d): `Sec-Fetch-Mode: navigate` → 403. `OPTIONS` → 204 mit `Access-Control-Allow-Origin: *` und
     `Access-Control-Allow-Headers: authorization, content-type`. `Cookie` entfernen, Antwort-Kopfzeilen nur nach Positivliste, `sandbox`-CSP erzwingen.
  2. `/plugins/*` (1d): zur API, ohne `X-Frame-Options` (der Block `(sicherheit)` setzt `DENY`, hier ausdrücklich entfernen).
  3. `/api/v1/admin/plugins`: eigene Größengrenze 12 MB statt 5 MB.
- `/plugins/` in `NETWORK` von `apps/mobile/public/sw.js`.
- `app_origin` für die Kopfzeilen kommt aus der Konfiguration (`CF_PUBLIC_URL`), nie aus `Host` der Anfrage.

## 5. Token und Ereignisse

- **Plugin-Token** (EdDSA, vorhandenes JWKS): `iss`, `aud = "plugin:<slug>"`, `sub` = Kennung, `exp` 5 Minuten, `ver` = Fassung, dazu nur mit Recht `name`, `roles`,
  `groups`, `member_id`, `external_id`. API und PowerSync müssen es ablehnen; Test dafür in 1d.
- **Neue Outbox-Ereignisse** (Emit in derselben Transaktion): `ExtensionSubmitted {plugin_id, collection, record_id, author}` (1c), `PluginSettingsChanged`,
  `PluginUninstalled` (1a), `BotMentioned` (3d), `MemberDeactivated`, `MemberAnonymized` (1a, emittiert von Mitgliederabgleich und `lifecycle`), `ConsentRevoked {plugin_id, member_id}` (1d,
  Auslöser ist der Widerruf unter **Profil › Plugins**; der Webhook trägt `person`).
- **Nutzdaten der Webhooks** eines Plugins nennen Personen als `person` (Kennung), nie als `member_id`; Dienstkonten ohne Manifest behalten `member_id`.
  `CommitmentChanged` nennt `person` und `status` bei Plugins mit Manifest nur mit `commitments:read` und nach den Regeln aus § 8.1, sonst nur Zahlen (2a).
  `webhooks.Account` bekommt dafür `plugin_id: UUID | None`.
- `OccurrenceChanged` kommt auch, wenn die Teilnehmerliste eines Termins nachträglich eingeschränkt oder wieder geöffnet wird (2a).
- `ConsentRevoked` gehört zu `ALWAYS_SENT`.
- `ALWAYS_SENT` geht auch an abgeschaltete Plugins, aber nur für Personen mit Zeile in `plugin_subject`. `MemberAnonymized` und `ConsentRevoked` haben einen
  eigenen Zeitplan über 7 Tage und zählen nicht zum Abschalten des Abos.
- Bei `PluginUninstalled` darf das Konto erst nach der letzten Zustellung verschwinden (`status = 'removing'`): `webhook_delivery` hängt mit `ON DELETE CASCADE` daran.

## 6. Stränge und ihre Dateien

| Strang | Neue Dateien | Ändert |
|---|---|---|
| 1a Registrierung (beide Kennungen) | `plugins/registry.py`, `plugins/admin.py`, `apps/mobile/app/admin/plugins.tsx` | `integrations.py`, `webhooks.py`, `lifecycle.py`, `member_sync.py` |
| 1b Layout und Stellen | wartet auf den Entwurf zur Navigation; Blöcke `ui.form`, `ui.table` als Komponenten gehen vorher | `packages/core/src/extensions.ts` |
| 1c Sammlungen | `plugins/records.py`, Command `ext.submit` | `integrations.py` (Schreibweg), `authz.py`, `commands.py`, `lifecycle.py` |
| 1d Paket und Brücke | `plugins/package.py`, `serve.py`, `session.py`, `tokens.py`, `consent.py` (samt `ConsentRevoked`), `apps/mobile/src/plugins/*` | beide Caddyfiles, `sw.js`, `auth.py` |
| 2a Bot, Zusagen lesen | `plugins/bot.py`, `plugins/commitments.py` | `integrations.py`, `webhooks.py` (`_commitment`), `events.py`, `news.py`, `authz.py`, Streams, `test_contract.py` |
| 2b Im Namen von | `plugins/act.py`, Bestätigungsdialog | – |
| 2c Handy-Übergabe | `/plugins/open` (eigener kleiner Build aus `plugin-host`) | `src/plugins/*` (native Fassung) |
| 2d Container und Ausgang | `deploy/plugin.sh`, `plugins/egress.py`. **Zuerst** Gateway und DNS messen (§ 8.3) | Caddyfiles, `webhooks.py` (`CF_PLUGIN_INTERNAL_HOSTS`), Backup |
| 2e Doku und Vorlagen | `docs/plugins/`, `plugins/vorlagen/`, `scripts/plugin.py` | CI |
| 3a, 3b, 3c Referenz-Plugins | `plugins/beispiele/<id>/`; 3c dazu `plugins/stats.py` | keine Zeile im Kern, die nur sie brauchen |
| 3d Bot im Chat | `plugins/chat.py` | `chats.py`, `delivery.py`, `moderation.py`, Streams |

`ext.submit` (1c): `{plugin, collection, id, owner_type, owner_id, data}`, nur Sammlungen mit `sync: true`; Schreiben über `cf_ext_submit` (DEFINER), die
Policies von `extension_record` bleiben. Vertrauliches (`sync: false`) nie als Command, sonst steht es in `command_log`.

## 7. Prüfungen, die kein Strang allein sieht

1. Token eines Plugins an fremdem Plugin, an der API und an PowerSync.
2. Namespace: Dienstkonto schreibt in den Namespace eines Plugins und umgekehrt.
3. Eine Gruppe wird nach der Freigabe privat: Bot, Statistik und Lesewege sehen sie sofort nicht mehr.
4. App-gesperrte Person: kein Token, keine Übergabe, laufende Plugin-Sitzung endet.
5. Abschalten während einer offenen Seite: nächster Aufruf scheitert mit `unavailable`.
6. Eingeschränkte Teilnehmerliste: keine Person über `GET /commitments`, `CommitmentChanged` oder `stats:pseudonymous`, auch nach nachträglicher Einschränkung.
7. `subject` und `stats_subject` derselben Person lassen sich über keine Antwort verbinden.
8. Plugin mit `identity: none`: kein Endpunkt unter `/{slug}/` außer den statischen Dateien antwortet mit Daten; Server-Protokolle nennen keine Person.

## 8. Ergänzungen für Plugins mit Fremddienst

Stand: **entschieden durch die Koordination am 2026-12-22**, vom Auftraggeber nicht einzeln bestätigt (Übersicht in § 8.4). Anlass war ein Plugin, das Zusagende mit
einem Konto bei einem fremden Dienst verbindet; es ist zurückgestellt. Im Code stehen bisher nur das Recht `commitments:read` und die reservierte ID `return`.
`ConsentRevoked` und `service.egress_hosts` fehlen dort noch und kommen vor Welle 1 in `scopes.py` und `manifest.py`.

### 8.1 Zusagen je Person lesen (Strang 2a)

Webhooks melden nur Änderungen. Wer später installiert oder eine Zustellung verpasst, kennt den Stand nicht.

`GET /api/v1/integration/commitments?from=&to=&occurrence_id=&cursor=`, Recht `commitments:read`, höchstens 62 Tage je Anfrage:
`{rows: [{occurrence_id, event_id, person, status, updated_at}], restricted: [occurrence_id], next_cursor}`. Dahinter eine eigene DEFINER-Funktion
`cf_integration_commitments`, die alles selbst prüft (nur Funktionen, passt in `0055`).

| Regel | Umsetzung |
|---|---|
| Kennung | `person` aus `plugin_subject`, nie Name, Mitglieds-ID, Notiz oder Gäste. Nur für Plugins mit Manifest |
| Private Termine und Gruppen | `cf_integration_audience_ok` wie bei `events:read` |
| Gruppen | nur Personen, die **jetzt** in einer freigegebenen, nicht privaten Gruppe sind, auch bei Terminen an den Verein. Ohne Freigabe leer |
| Eingeschränkte Teilnehmerliste | `participants_visibility = 'responsible'`: keine Zeile, der Termin steht nur in `restricted`. Zahlen gibt es weiter über `events:read` |
| Personen | nur `listed` und nicht App-gesperrt |
| Protokoll | Audit-Eintrag je Abruf (`integration.commitments.read`), höchstens einer je Stunde und Konto |

**Die Einschränkung gilt auf allen Wegen, sonst ist sie wirkungslos:**

- `CommitmentChanged` nennt heute schon mit `events:read` Person und Status, bei eingeschränkter Liste nur Zahlen. Bei Plugins mit Manifest steht `person` nur mit
  `commitments:read` und nach denselben Gruppenregeln darin, sonst nur Zahlen. Dienstkonten ohne Manifest behalten das heutige Verhalten.
- `stats:pseudonymous` lässt Termine mit eingeschränkter Liste ebenfalls aus.
- Wird eine Liste nachträglich eingeschränkt, kennt das Plugin den alten Stand. `OccurrenceChanged` kommt deshalb auch dafür, damit es löschen kann.
  Prüfen kann clubforge das nicht.

**Trennung von `stats:pseudonymous`:** Das eine Recht liefert den aktuellen Stand zum Handeln und nur an Dienste, das andere den Verlauf zum Auswerten. Mit
derselben Kennung ließe sich der Verlauf aber über `members:read` benennen. Die Statistik benutzt deshalb eine **eigene zufällige Kennung**
(`plugin_subject.stats_subject`, in `0052`), eine bewusste Abweichung von der ersten Fassung des Entwurfs (§ 6.3).

**Nicht in der ersten Fassung:** dass eine Person einem Plugin ihre **eigenen** Zusagen auch bei eingeschränkter Liste freigibt. Diese Termine bleiben aus.

### 8.2 Fremdes Konto verknüpfen (Vorschlag für später, kein Strang)

> **Jetzt nicht bauen.** Rückleitungsseite und `external.returned` sind zurückgestellt: Das einzige Plugin dafür ist es auch, und Safari auf iOS ist ungeprüft.
> Nur `/plugins/return` bleibt reserviert. `ConsentRevoked` (unten, „Widerruf“) ist davon ausgenommen und gehört zu 1d.

clubforge vermittelt nur die Rückleitung. Tokens, `state` und PKCE-Prüfwert liegen beim Dienst des Plugins, verschlüsselt; sie stehen nie in clubforge,
auch nicht in Sammlungen oder Einstellungen. Ohne Dienst gibt es keine Verknüpfung.

Hürden: Der Rahmen darf nicht navigieren, eine Rückleitung auf `/plugins/<id>/api/…` lehnt Caddy als Navigation ab (§ 4), und im System-Browser des Handys gibt
es keine Sitzung, nur die Plugin-Sitzung im Speicher des offenen Tabs. Deshalb eine **feste Rückleitungsseite der App**: `https://<app>/plugins/return/<slug>`.

1. Die Plugin-Seite ruft ihren Dienst mit dem Plugin-Token. Er merkt sich `state` (zufällig, einmalig, 10 Minuten) **zur Kennung `sub`** und den
   PKCE-Prüfwert und antwortet mit der Adresse des Anbieters.
2. `ui.openExternal` öffnet sie in einem neuen Tab. Der bisherige Tab bleibt offen.
3. Der Anbieter leitet auf `/plugins/return/<slug>?code=…&state=…`. Die Seite ist statisch, löst nichts ein, entfernt die Angaben sofort aus der Adresszeile und
   gibt sie per `BroadcastChannel` an offene Host-Seiten **desselben Browsers und desselben Plugins**.
4. Die Host-Seite reicht sie als neues Brücken-Ereignis `external.returned {params: {code?, state, error?}}` in den Rahmen (Ergänzung zu v1). Vorher zeigt sie
   „Konto mit ‹Plugin› für ‹Name› verknüpfen?“.
5. Das Plugin schickt sie mit einem **frischen Token** an seinen Dienst. Der verlangt, dass `sub` im Token gleich dem `sub` hinter `state` ist, und tauscht
   erst dann den Code.

| Angriff | Warum er scheitert |
|---|---|
| Angreifer schickt seinem Opfer die Anbieter-Adresse, um dessen Konto bei sich zu verknüpfen | Der Code kommt nur im Browser des Opfers an; dort passt `sub` nicht zu `state` |
| Angreifer schiebt dem Opfer seinen eigenen Code unter | `state` gehört zur Kennung des Angreifers, das Token zum Opfer |
| Code aus Verlauf oder Protokoll | PKCE, einmalig; Caddy schreibt die Query von `/plugins/return/` nicht ins Protokoll, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` |
| Anderes Plugin hört mit | Der Rahmen hat keinen Ursprung und kommt nicht an den `BroadcastChannel` |

Der Schutz in Schritt 5 liegt beim Plugin. Wird das gebaut, bringt die Dienst-Vorlage ihn fertig mit, und ihr Test prüft beide Angriffe.

**Widerruf:**
- im Plugin: Der Dienst meldet sich beim Anbieter ab und löscht die Tokens.
- unter **Profil › Plugins**: Ereignis `ConsentRevoked {person}` (**entschieden, 1d**), wie `MemberAnonymized` immer zugestellt. Jeder Dienst braucht es, um
  Personendaten zu löschen, nicht nur einer mit fremden Konten. Dasselbe muss er bei `MemberDeactivated`, `MemberAnonymized` und `PluginUninstalled` tun.

**Grenzen:** Ist der alte Tab geschlossen oder öffnet sich ein anderer Browser, beginnt die Person neu; die Rückleitungsseite sagt das. Anbieter, die nur `form_post`
können, gehen nicht. **Ungeprüft** und vor einem Bau zuerst zu versuchen: Übergabe zwischen Tabs in Safari auf iOS, auch wenn der Anbieter zwischendurch seine App öffnet.

### 8.3 Ausgehendes Internet für Container (Strang 2d)

„Im Netz hängt nur Caddy“ (Entwurf § 8) trennt Container voneinander, **sperrt aber nicht das Internet**: Ein normales Bridge-Netz hat einen Weg nach draußen und
damit auch in das lokale Netz des Servers.

Das Plugin-Netz ist deshalb `internal: true`. Ohne Freigabe kommt der Container nirgends hin, auch nicht zu DNS-Zielen außerhalb.

- **Ziele nennen:** neues Manifestfeld `service.egress_hosts` (genaue Hostnamen, Regeln wie `connect_hosts`, höchstens 10, nur bei `proxied`). Es ist nur eine Bitte und
  erscheint bei der Installation.
- **Ziele freigeben:** nur die Betriebsperson, mit `deploy/plugin.sh add|update <id> --allow-host <host>`, abgelegt neben `CF_PLUGIN_INTERNAL_HOSTS`. Nie aus der
  Web-Verwaltung. Ein Update mit neuen Zielen läuft weiter, die neuen bleiben bis zur Freigabe zu.
- **Ausgang:** ein kleiner Proxy `plugin-egress` je Plugin, der als Einziger zusätzlich in einem Netz mit Ausgang hängt. Der Container bekommt `HTTPS_PROXY`. Der
  Proxy nimmt nur `CONNECT <host>:443`, löst selbst auf, lehnt private und lokale Adressen ab und verbindet zur geprüften IP. Diese Regeln gibt es schon in
  `webhooks.py` (`ip_allowed`, `GuardedBackend`); er läuft wie `pdfrender` aus demselben Image, ohne Geheimnisse. Er protokolliert Ziel und Menge, keine Inhalte.
- **Nicht über Caddy:** Das Standard-Image ist kein Ausgangs-Proxy, und Caddy trägt die Anmeldung aller Mitglieder.

**Grenzen:** Der Proxy prüft Namen, nicht Inhalte. An ein freigegebenes Ziel kann das Plugin alles schicken, was es lesen darf. Software ohne Proxy-Unterstützung läuft
nicht. **Ungeprüft; 2d misst das als Erstes**, je mit Gegenprobe: ob der Container über die Gateway-Adresse Dienste des Hosts erreicht und ob Dockers DNS im internen Netz
Namen nach außen auflöst (möglicher Abfluss).

### 8.4 Entscheidungen

Von der Koordination am 2026-12-22 getroffen, vom Auftraggeber nicht einzeln bestätigt.

| Frage | Entscheidung | Strang |
|---|---|---|
| `commitments:read` mit den Regeln aus 8.1 | ja, samt `person` in `CommitmentChanged` nur mit diesem Recht (Plugins mit Manifest) und `OccurrenceChanged` bei geänderter Einschränkung | 2a |
| `stats:pseudonymous` ohne Termine mit eingeschränkter Liste | ja | 3c |
| Eigene Kennung für die Statistik | ja, `stats_subject` | 1a (`0052`), 3c |
| `ConsentRevoked` | ja | 1d |
| Rückleitungsseite und `external.returned` | zurückgestellt, ID `return` bleibt reserviert | keiner |
| Plugin-Netz `internal`, `service.egress_hosts`, Ausgang nur über den Proxy, Freigabe nur durch die Betriebsperson | ja | 2d |
| Eigene Zusagen bei eingeschränkter Liste freigeben | nicht in der ersten Fassung | keiner |
