# Schnittstellen der Plugin-Wellen 1 bis 3

Für alle Stränge verbindlich: Namen, Tabellen, Endpunkte und Signaturen, die Nachbarn voneinander brauchen. Grundlage:
[Entwurf](../specs/2026-12-22-plugin-system-design.md), [ADR 0004](../../adr/0004-plugin-system.md). Bei Widerspruch gilt der ADR vor dem Entwurf.
Wer hier etwas ändern muss, ändert zuerst dieses Dokument und sagt es der Koordination.
Pflichtaufgaben aus der unabhängigen Prüfung stehen je Strang mit Test in § 9.

**Offen gelassen:** Layout als Konfiguration (Entwurf § 4.1) und die Navigation. Dazu entsteht ein eigener Entwurf. Dieses Dokument legt nur fest, was
der Server für die Stellen liefert (`GET /api/v1/plugins`), nicht, wo die App es zeigt.

## 1. Was schon steht (Welle 0)

| Vertrag | Ort | Benutzen |
|---|---|---|
| Manifest | `clubforge/plugins/manifest.py` | `parse_manifest(raw: bytes) -> Manifest`, wirft `ManifestError(issues)`; `Manifest.has_package`, `SLOTS`, `RESERVED_IDS`, `FILENAME` |
| Ausweitung, wirksame Rechte | `clubforge/plugins/changes.py` | `widened(old, new) -> list[str]`, `conflicts(ever_granted, wanted) -> list[str]`, `effective_scopes(granted, active)`, `effective_hosts(confirmed, active)` |
| Rechte, Webhook-Rechte | `clubforge/plugins/scopes.py` | `SCOPES`, `get(key)`, `ACT_COMMANDS`, `WEBHOOKS`, `EVENTS` (in Worten), `ALWAYS_SENT`, `LAST_SENT` |
| Schema der Sammlungen | `clubforge/plugins/record_schema.py` | `check_schema(schema)`, `validate(schema, value, max_bytes) -> list[Issue]`, `SYNC_BYTES`, `ONLINE_BYTES` |
| Kopfzeilen der Pakete | `clubforge/plugins/headers.py`, `headers.v1.json` | `package_headers(app_origin, sync_origin, plugin_id, version, own_service=, connect_hosts=) -> dict`, `etag(content, headers)`, `own_hosts(*origins)` |
| Brücke | `packages/plugin-sdk` | `connect()`, `METHODS`, `ERROR_CODES`, `Params<M>`, `Result<M>` |
| Host-Teil | `packages/plugin-host` | `openPlugin(HostOptions) -> PluginHost`, `Handlers` |
| Erzeugte Schemas | `docs/plugins/schema/`, Kopie in `clubforge/plugins/schema/` | nach jeder Änderung `scripts/plugin-schema.sh` |
| Sandbox-Versuch | `e2e/plugin-sandbox/run.sh` | nach jeder Änderung an Kopfzeilen, Host oder CSP der App |

`Issue.message` ist ein fester deutscher Satz; Englisch steht in `locales/en/problems.json` (`test_plugin_contracts.py` prüft es). In einer Antwort
der API übersetzt `errors.phrase`.

**Eingefroren sind Manifest und Brücke ab dem ersten Release mit Plugins (0.9.0).** Bis dahin hat die Prüfung `stats.series`, `ui.navigate` und das Manifest noch
geändert; danach kommen nur Ergänzungen.

### Feste Adressen

| Was | Adresse |
|---|---|
| Plugin-Seite in der App | `/erweiterung/<slug>/<seite>`, wahlweise `?ziel=<id>` (`[A-Za-z0-9_-]{1,100}`), das als `context.target` ankommt. Datei `apps/mobile/app/erweiterung/[slug]/[seite].tsx` (1d). **Nie unter `/plugins/`:** Das leitet Caddy zur API, und der Service Worker lässt es durch |
| Paketdateien, Dienst, Handy-Übergabe | `/plugins/<id>/<version>/…`, `/plugins/<id>/api/…`, `/plugins/open` |
| Dienst | `service_url` ist eine **Basisadresse** ohne `/` am Ende. Webhooks gehen an `<service_url>/webhook`. Bei `external` aus dem Manifest oder vom Admin; bei `proxied` setzt sie clubforge auf `http://plugin-<slug>:8080` |
| Container von außen | Caddy leitet `/plugins/<id>/api/x` als `/api/x` weiter. `/webhook` ist von außen damit nicht erreichbar |

`url` bei `POST /notify` folgt der Regel von `ui.navigate` (`APP_PATH` in `protocol.ts`). Eine Benachrichtigung zu einem einzelnen Datensatz
zeigt auf `/erweiterung/<slug>/<seite>?ziel=<id>`.

## 2. Migrationen

Kette `0051 → 0052 → … → 0057`. Jede Nummer hat genau einen Strang. `0052` committet 1a zuerst, `0053`
danach 1d, dann erst schreibt 1c `0054`. Jede verweist mit `down_revision` auf die vorige; wer wartet, holt den Commit mit `git merge`. Sonst hätte ein Zweig zwei Köpfe oder keine Vorgängerin.
Das weicht bewusst von Regel 2 der Koordination ab. `0052` selbst verweist bis zum Zusammenführen auf die letzte Migration seines Zweigs. Seit dem Stand von feat/0.8 mit `0048` und
`0058` ist das `0058`; kommen weitere Nummern hinzu, hängt die Koordination um.

| Nummer | Strang | Inhalt |
|---|---|---|
| `0052_plugins` | 1a Registrierung | `service_namespace`, `plugin`, `plugin_version`, `plugin_role`, `plugin_group`, `plugin_setting`, `plugin_subject` |
| `0053_plugin_web` | 1d Paket und Brücke | `plugin_file`, `plugin_consent`, `plugin_session`, `login_ticket.kind = 'plugin'` |
| `0054_plugin_records` | 1c Sammlungen | `plugin_record`, Spalten an `extension_record` |
| `0055_plugin_bot` | 2a Bot | `source_plugin_id` und `external_key` an `event`, `news_post` |
| `0056_plugin_stats` | 3c Statistik | nur Funktionen |
| `0057_plugin_chat` | 3d Bot im Chat | `source_plugin_id` an `message` |

„Im Namen von“, Handy-Übergabe und Container-Rezept brauchen keine eigene Migration; ihre Tabellen liegen in `0053`.

Für alle gilt: RLS an, Verwaltung nur `cf_is_club_admin()`; DEFINER-Funktionen mit `SET search_path = public, pg_temp`, `REVOKE … FROM PUBLIC` und
Eintrag in `API_MAY_EXECUTE`, wenn die API sie ruft. Keine der neuen Tabellen kommt in den Sync.

### 0052

```text
service_namespace  namespace text PK, account_id uuid NULL → service_account ON DELETE SET NULL (nur indiziert), created_at
plugin             id uuid PK, slug text NULL UNIQUE → service_namespace (leer genau bei `removing`), account_id uuid UNIQUE → service_account,
                   status text ('enabled','disabled','removing'), active_version uuid NULL → plugin_version,
                   previous_version uuid NULL → plugin_version, pending_version uuid NULL → plugin_version, scopes text[] (erteilt), scopes_ever text[] (je erteilt, wächst nur), connect_hosts text[] (bestätigt),
                   service_url text NULL, public boolean DEFAULT false (nur bei `identity: none`), installed_by uuid NULL → member, created_at, updated_at
plugin_version     id uuid PK, plugin_id → plugin ON DELETE CASCADE, version text, manifest jsonb, sha256 text,
                   uploaded_by uuid NULL → member, created_at, UNIQUE (plugin_id, version)
plugin_role        plugin_id, role text, club_role uuid NULL → club_role ON DELETE CASCADE, member_id uuid NULL → member; genau eins von beiden gesetzt
plugin_group       plugin_id, rudel_id → rudel ON DELETE CASCADE, PK (plugin_id, rudel_id)
                   begrenzt Rechte mit `Scope.groups` und das Anlegen und Ändern von Datensätzen; ob beschränkt ist, steht in `plugin.groups_bound` (0054).
                   Wird eine ausgewählte Gruppe privat, bleibt ihre Zeile: Sie zählt nicht mehr als Freigabe, aber die Beschränkung bleibt
plugin_setting     plugin_id, key text, value jsonb NULL, secret_enc text NULL, updated_at, PK (plugin_id, key)
plugin_subject     plugin_id, member_id → member, subject uuid UNIQUE (zufällig), stats_subject uuid UNIQUE (zufällig, nur für
                   stats:pseudonymous), created_at, PK (plugin_id, member_id)
```

- **Namespace:** Die Migration bindet jeden vorhandenen Namespace an das Konto, das zuletzt geschrieben hat, und schreibt bei Doppelungen einen Eintrag
  ins Audit-Log (`integration.namespace.bound`). `cf_integration_may_write(ns)` verlangt danach **zusätzlich** die Bindung. Ein Dienstkonto ohne Manifest
  darf mehrere Namespaces besitzen, wenn seine Rechte sie nennen; deshalb ist `account_id` nicht `UNIQUE`. Ein freier Namespace gehört dem Ersten, der darin schreibt, außer ein Plugin trägt ihn schon.
- **Lesen nur über Funktionen:** Die Tabellen sieht per RLS nur ein Vereins-Admin, `plugin_subject` niemand. Mitglied, Dienst und Aufrufe ohne Kontext lesen über `registry.py`
  (`cf_plugins`, `cf_plugins_off`, `cf_plugin_subject`, `cf_plugin_member`, `cf_plugin_member_roles`, `cf_plugin_page_settings`); ein direktes `SELECT` liefert dort still nichts.
  `status = 'enabled'` ohne `active_version` heißt: installiert, aber noch nie freigegeben. `registry` kennt es dann nicht.
- **`previous_version`** ist das Ziel des Zurückrollens. Gespeichert bleiben höchstens drei Fassungen: aktive, vorherige, wartende.
- **Entfernen** (`cf_plugin_remove`) löscht jede Zeile, die mit `ON DELETE CASCADE` direkt an `plugin` hängt, auch in Tabellen späterer Migrationen; `SET NULL` heißt: bleibt stehen, solange
  das Konto noch auf seine letzte Zustellung wartet, und verliert danach den Verweis. Der Name ist sofort wieder frei.
- **Dienstkonto:** Jedes Plugin bekommt eins, auch ohne Dienst. Seine `scopes` sind die erteilten Rechte plus `ext:write:<slug>`. Webhooks laufen über
  ein `webhook_subscription` dieses Kontos mit `Manifest.webhooks` und `ALWAYS_SENT`. Die alten Endpunkte `/admin/integrations/accounts/…` lehnen
  Änderungen an Konten eines Plugins mit `409 plugin_account` ab.
- **Name des Kontos:** `name.de` des Manifests (höchstens 60 Zeichen, wie `service_account.name`). Ist er ohne Rücksicht auf Groß- und Kleinschreibung vergeben,
  heißt es `<slug>`, sonst `<slug>-2` und so weiter. Angezeigt wird überall `Plugin.name`, nie der Kontoname.
- **Wirksame Rechte:** `plugin.scopes` und `plugin.connect_hosts` sind das Erteilte. Jede Prüfung nimmt `effective_scopes`/`effective_hosts` mit dem Manifest der
  aktiven Fassung. `service_account.scopes` trägt deshalb das Wirksame und wird beim Aktivieren und Zurückrollen in derselben Transaktion neu geschrieben.
- **Ausschluss über Fassungen hinweg:** `approve` und `PATCH` prüfen `conflicts(scopes_ever, neue Rechte)` und antworten mit `409 scope_conflict`. Sonst sammelte eine Fassung
  Zusagen je Person und die nächste holte den Verlauf dazu. Entfernen und neu installieren umgeht das; dafür gilt dieselbe Warnung wie bei zwei Plugins.
- **Update und Zurückrollen:** Ist `widened(aktiv, neu)` nicht leer oder ein Pflichtrecht nicht erteilt, bleibt die Fassung `pending_version` mit `state = review`;
  die aktive läuft weiter. Beim Zurückrollen gilt dasselbe. Dieselbe Versionsnummer mit anderem Inhalt: `409 version_exists`. Nach dem Entfernen
  darf dieselbe Nummer wiederkommen; vor alten Dateien schützt dann `no-cache`.
- **`plugin_subject` ist zufällig**, nicht abgeleitet: Aus einer abgeleiteten Kennung ließe sich mit einer Mitgliederliste die Person zurückrechnen.
  Die Zeile bleibt nach der Anonymisierung, bis `MemberAnonymized` zugestellt oder endgültig gescheitert ist, dann löscht sie der Worker. Deshalb
  **nicht** in `lifecycle.OWN_ROWS`, sondern in `lifecycle.retention`.
- **`stats_subject`** steht nur in Antworten der Statistik und kommt nie zusammen mit `subject` vor, auch nicht in Fehlern oder Protokollen, die das Plugin
  sieht. Sonst ließe sich der Verlauf über `members:read` benennen.
- `plugin_setting.secret_enc` mit eigenem Schlüssel (`keys.derived_fernet_key`), nie in Antworten der Verwaltung, nur „gesetzt“.

### 0053

```text
plugin_file        version_id → plugin_version ON DELETE CASCADE, path text, content bytea, sha256 text, mime text, PK (version_id, path)
plugin_consent     plugin_id, member_id → member, kind text ('identity','act'), scope text (Recht), background boolean, expires_at timestamptz NULL,
                   granted_at, PK (plugin_id, member_id, kind, scope)
plugin_session     id uuid PK, token_hash text UNIQUE, plugin_id, member_id → member, page text, expires_at, created_at, revoked_at
login_ticket       kind + 'plugin', + plugin_id uuid NULL → plugin ON DELETE CASCADE, + page text NULL
domain_event       + via_plugin_id uuid NULL   (für „über Plugin ‹Name›“)
```

`plugin_consent` und `plugin_session` in `lifecycle.OWN_ROWS`, Zustimmungen auch in den Export.

### 0054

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

### 0055 bis 0057

`plugin_session.page` ist nur die Startseite; die Sitzung gilt für alle Seiten des Plugins, sonst käme man auf dem Handy nicht von einer zur anderen.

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
    scopes: frozenset[str]            # wirksam: effective_scopes(erteilt, manifest)
    connect_hosts: frozenset[str]     # ebenso
    group_ids: frozenset[UUID] | None # None = nicht beschränkt, leer = nirgends
    manifest: Manifest                # der aktiven Fassung
    version_id: UUID                  # plugin_version.id, für plugin_file
    service_url: str | None; public: bool
    def need(self, *scopes: str) -> None                          # 403 missing_scope

def load(conn: Connection, slug: str) -> Plugin | None            # nur 'enabled' und Modul an
def require(conn: Connection, slug: str, *scopes: str) -> Plugin  # sonst Problem 404 plugin_not_found, 403 missing_scope
def by_account(conn: Connection, account_id: UUID) -> Plugin | None
def subject(conn: Connection, plugin: UUID, member: UUID) -> UUID          # legt beide Kennungen bei Bedarf an
def stats_subject(conn: Connection, plugin: UUID, member: UUID) -> UUID    # nur für die Statistik (3c)
# beide: 409 no_subject bei identity: none, abgeschaltetem Plugin und (sofern noch keine da ist) anonymisierter Person
def member_of(conn: Connection, plugin: UUID, subject: UUID) -> UUID | None
def load_all(conn: Connection) -> list[Plugin]
def page_settings(conn: Connection, plugin: UUID) -> dict                  # nur page: true, nie Geheimnisse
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
def grant(…) -> None
def revoke(conn: Connection, plugin: UUID, member: UUID, kind: str | None, scope: str | None) -> None  # None: alles; emittiert ConsentRevoked

# plugins/records.py (1c)
def put(conn: Connection, u: PluginUser, collection: str, owner: Owner, data: dict, *, id: UUID | None, version: int | None) -> Record

# plugins/act.py (2b)
def precheck(conn: Connection, plugin: Plugin, member: UUID, command: str, payload: dict) -> None   # private Ziele, fremde Personen → 403
def run(plugin: Plugin, member: UUID, command: str, payload: dict, key: UUID) -> tuple[int, dict]   # ruft commands.run_for_plugin

# commands.py (2b): Einstieg nur für act.run, nicht über REST erreichbar
def run_for_plugin(name: str, actor: UUID, payload: dict, key: UUID, *, plugin_id: UUID) -> tuple[int, dict]
```

- `app.plugin_id` ist ein neuer Kontext neben `app.member_id` und `app.integration_id`. Eine Plugin-Sitzung öffnet **nur** die Endpunkte unter
  `/api/v1/plugins/{slug}/`; jeder andere Router lehnt ihr Token ab.
- **`act` und die Schlüssel:** `commands.run` nimmt nur UUIDv7 an, und das bleibt für Geräte so. `run_for_plugin` verlangt vom Plugin ebenfalls eine UUIDv7, prüft
  Version und Alter daran (`410 command_expired`) und benutzt für `command_log` den abgeleiteten Schlüssel `stable("plugin-act", plugin, member, key)`. Sonst könnte ein
  Plugin Antworten fremder Commands abfragen. Den gemeinsamen Rest teilen sich beide Einstiege. `outbox.emit` schreibt dabei `via_plugin_id`.
- **`act` und die IDs:** Ein Plugin kennt nur Kennungen. `act.py` übersetzt je Command in beide Richtungen, vor dem Aufruf mit `member_of`, danach mit `subject`. Eine
  unbekannte Kennung ist `422 unknown_person`. In `command_log` stehen Mitglieds-IDs, übersetzt wird bei jeder Antwort, auch bei einer Wiederholung.

| Command | hinein | zurück |
|---|---|---|
| `commitment.set` | `member_id` nicht erlaubt (nur für sich selbst) | keine Personen |
| `event.create`, `event.update` | `responsible_ids` (bei `update` in `fields`) als Kennungen; `invitee_ids` muss leer sein, `visibility = private` abgelehnt | keine Personen |
| `occurrence.set_responsibles` | `member_ids` als Kennungen | `responsibles` als Kennungen |
| `occurrence.update`, `occurrence.cancel`, `news.create`, `news.publish` | keine Personen | keine Personen |

Ein neues Command auf der Positivliste braucht zuerst eine Zeile hier. Von einem Fehler gibt `act` nur Code und festen Text weiter, nie `details`.

## 4. Endpunkte

### Verwaltung (1a), `/api/v1/admin/plugins`, nur Vereins-Admin, `module_gate("integrations")`

| Endpunkt | Zweck |
|---|---|
| `GET ""` | Liste mit Status, Fassung, Rechten, offenen Löschungen, Ablauf des Tokens und Zustand des Webhooks |
| `POST ""` | Upload (`application/json` oder `application/zip`, Rohdaten) → `201 {id, slug, version, state, manifest, widened}`; `widened` aus `changes.widened`, `state` ist `review` oder `active` |
| `POST /{slug}/approve` | `{scopes, connect_hosts, roles, group_ids, groups_bound?, service_url?, version?, updated_at?}` → Token und Webhook-Geheimnis einmalig, wenn ein Dienst da ist. `connect_hosts` mit einem Host aus `own_hosts` → 422 |
| `DELETE /{slug}/pending?version=` | wartende Fassung nicht übernehmen, Audit `plugin.reject`; die aktive läuft weiter. Vor der ersten Freigabe `409 not_approved` (dann entfernen) |
| `PATCH /{slug}` | `{status?, roles?, group_ids?, groups_bound?, scopes?, connect_hosts?, service_url?, public?, updated_at?}`; Rechte und Hosts nur, soweit das aktive Manifest sie nennt |
| `POST /{slug}/token` | neues Token, einmalig in der Antwort; bisherige gelten noch 24 Stunden, mit `{revoke: true}` sofort nicht mehr |
| `POST /{slug}/webhook-secret` | neues Geheimnis, einmalig in der Antwort, gilt sofort |
| `POST /{slug}/webhook/enable` | nach Fehlern abgeschaltetes Abo wieder einschalten, Zähler auf 0 |
| `GET, PUT /{slug}/settings` | Geheimnisse nur schreibend. `PUT {"values": {"<key>": Wert oder null}}` ändert nur die genannten, `null` löscht; Antwort beider `{"settings": [Eintrag des Manifests + set, value]}` |
| `POST /{slug}/rollback` | vorherige Fassung |
| `DELETE /{slug}` | Entfernen samt Daten, zuletzt `PluginUninstalled` |

- `approve` nimmt zusätzlich `version` (die angesehene Fassung; wartet inzwischen eine andere: `409 version_changed`). `roles` hat die Form
  `{"<rolle>": {"club_roles": [uuid], "member_ids": [uuid]}}`. Fehlen `roles` oder `group_ids`, bleibt der bisherige Stand.
- **Beschränkung auf Gruppen** (`plugin.groups_bound`): Nur `groups_bound: false` hebt sie auf, nie eine leere Auswahl. Mit einem wirksamen Recht mit `Scope.groups`: `422
  restriction_required`; zusammen mit `group_ids`: `422 invalid_restriction`. Die erste Freigabe einer Installation verlangt die Angabe (`true` oder `false`), sobald ein erteiltes
  Recht mit `Scope.groups` oder eine Sammlung dabei ist oder das Plugin einen Dienst hat (Karten, `ext:write:<ns>`), sonst `422 restriction_choice`; eine Auswahl allein genügt nicht.
- **Veralteter Stand:** `updated_at` aus `GET ""` mitschicken; hat sich das Plugin seither geändert, `409 stale`.
- **Neu installiert:** Datensätze einer früheren Installation unter demselben Namen zählen nicht gegen die Grenzen. Synchronisierte bleiben 30 Tage als gelöscht stehen, damit die
  Geräte es erfahren; `cf_plugin_usage` erkennt sie am früheren Dienstkonto.
- **Adresse des Dienstes:** Ohne `service_url` bleibt beim Freigeben die gespeicherte. Nennt das neue Manifest eine andere als das aktive und als die gespeicherte: `422
  service_url_choice` mit `current` und `suggested`. Auf einem anderen Host gelten Token und Webhook-Geheimnis sofort nicht mehr; `approve` und `PATCH` antworten mit neuen. Offene
  Webhooks gehen an die neue Adresse. Der bisherige Dienst erfährt nichts; bei jeder geänderten Adresse bittet die Verwaltung den Admin,
  dessen Betreiber selbst um Löschung zu bitten. Auf demselben Host bleiben Token und Geheimnis; dort rät sie bei einem anderen Betreiber, das alte Token sofort zu
  sperren und ein neues Geheimnis zu erzeugen.
- **Fassung ohne Dienst** (`service/removed` in `widened`) wartet auf die Freigabe. Das Token gilt danach nicht mehr. Das Abo bekommt nur noch `LAST_SENT` und endet, wenn nichts mehr
  aussteht (`jobs.end_hooks`). Kommt vorher wieder ein Dienst, bleibt das Abo mit neuem Geheimnis: An derselben Adresse werden offene Löschhinweise noch zugestellt, an einer
  anderen stehen sie als `failed` mit `service_replaced` da und zählen in `deletions.failed`. **Bekannte Grenze:** Eine Löschung, die beim Wechsel auf eine andere Adresse noch nicht
  verteilt ist (normal unter einer Sekunde), geht nur an den neuen Dienst und steht nicht als gescheitert da.
- Alle erfolgreichen Antworten unter `/api/v1/admin/plugins` und `/api/v1/admin/integrations` tragen `Cache-Control: no-store`, weil einige Token und Geheimnis zeigen.
- `widened` nennt auch `name` und `publisher`. `status` in den Antworten von Upload, Freigabe und Zurückdrehen sagt, ob das Plugin eingeschaltet ist.
- Ein Token stellen nur `approve` und `/token` aus, `PATCH` nur beim Wechsel auf einen anderen Host. Sonst ersetzen `PATCH`, Zurückdrehen und Update ein abgelaufenes nicht.
- `POST /{slug}/token` und `/webhook-secret` antworten `409 no_service`, wenn das Plugin keinen Dienst hat; vor der ersten Freigabe antwortet alles außer `approve` und `DELETE` mit `409 not_approved`.
- **`sync` einer Sammlung geht nie von `true` auf `false`**: `409 sync_fixed` beim Hochladen, Freigeben und Zurückdrehen. Was schon verteilt ist, bliebe sonst auf den Geräten,
  obwohl das Manifest Vertraulichkeit verspricht. Dafür eine neue Sammlung anlegen. Verglichen wird mit der aktiven und der vorherigen Fassung und mit den vorhandenen Datensätzen
  (`cf_plugin_synced`). Entfernen leert alle Datensätze; danach ist jede Fassung wieder möglich.
- Name, Herausgeber und `id` dürfen nicht „clubforge“ enthalten, auch nicht mit Leerzeichen oder ähnlichen Zeichen (`422 invalid_manifest`): Dialoge der App nennen beide.
- Name schon an ein Dienstkonto vergeben oder noch mit Daten belegt: `409 namespace_taken`. `min_clubforge` neuer als der Server: `422 clubforge_too_old`.

Fehler im Manifest: `422 invalid_manifest` mit `issues: [{path, message}]`. Audit-Schlüssel `plugin.*` mit Beschriftung im Katalog.
Das ZIP prüft 1d: `plugins/package.py: read_zip(raw: bytes) -> tuple[bytes, dict[str, bytes]]` (Manifest, Dateien); höchstens 10 MB entpackt, 500 Dateien, keine
Verweise, Pfade ohne `..`. 1a ruft sie; bis sie da ist, nimmt 1a nur JSON an.

### Für die App (1a und 1d), `/api/v1/plugins`

| Endpunkt | Brücke | Strang |
|---|---|---|
| `GET ""` | – | 1a: je Plugin `slug, version, name, identity, scopes, pages, blocks, slots, collections, group_ids, consent, settings` (nur die mit `page: true`); `slots` schon nach `visible_to` gefiltert; `collections` als `{<name>: {schema, owner, sync, write, write_by_role, write_needs_edit}}` und `group_ids`, siehe unten |
| `GET /off` | – | 1a: `{slugs: [...]}` der abgeschalteten Plugins. Die App blendet deren Karten (`namespace`) aus; dass ein Name in `GET ""` fehlt, reicht nicht, denn auch Integrationen ohne Plugin fehlen dort. `ext.action` antwortet für sie `409 plugin_disabled`, die Endpunkte für Datensätze `404 plugin_not_found` |
| `POST /{slug}/token` | `identity.token` | 1d; ohne Zustimmung `403 consent_required` |
| `GET, PUT, DELETE /{slug}/consent` | – | 1d. `GET`/`PUT` → `{possible, missing, grants: [{kind, scope, background, granted_at, expires_at}]}`; `PUT {grants: [{scope, background?}]}` ergänzt, `422 invalid_scope`. `DELETE ?scope=` → `{}`; ohne `scope` oder mit `identity` alles. Geht auch bei abgeschaltetem Plugin |
| `GET /api/v1/me/plugins` | – | 1d, Profil › Plugins: `[{slug, name, enabled, identity, possible, grants}]`, auch abgeschaltete, solange noch etwas über die Person da ist |
| `POST /{slug}/open` | – | 1d legt den Einmal-Code an, 2c benutzt ihn: `{page, target?}` → `{url}` mit `#<code>`. Bei `identity: none` `409 identity_none`, ohne eine Zeile zu schreiben |
| `GET /{slug}/access` | `access.token` | 1d, angemeldet, nur bei `identity: none`, sonst `409 identity_required`: `{token, expires_at}` ohne Personenbezug |
| `GET /{slug}/public?page=` | – | 1d, nur bei `identity: none`, sonst 404. Verlangt den Zugang aus `/access`, sonst `401 access_required`; ohne ihn nur, wenn der Admin das Plugin öffentlich geschaltet hat. `slug, version, name, page {title, path}, settings, access?`; liest und setzt kein Cookie |
| `POST /{slug}/session` | – | 2c: `{code}` → `{token, expires_at, display_name}` |
| `GET /{slug}/records/{collection}` | `records.list` | 1c. Die Handler (`packages/plugin-host/src/handlers.ts`) schicken `?owner_type=&owner_id=&mine=&cursor=&limit=`, beim Löschen `?version=`, nie `ids`. Anlegen: `POST {id, owner, data}` mit einer UUIDv7, die der Handler erzeugt; nach einem Netzfehler höchstens eine Wiederholung mit derselben `id`. Nennt das Plugin eine `id`, ist es `PUT {owner, data, version?}` |
| `GET, PUT, DELETE /{slug}/records/{collection}/{id}`, `POST /{slug}/records/{collection}` | `records.get/put/delete` | 1c |
| `GET /{slug}/events`, `/members`, `/groups` | `events.list`, `members.search`, `groups.list` | 1d: Schnittmenge aus Plugin **und** Person |
| `POST /{slug}/act` | `act.run` | 2b |
| `GET /{slug}/stats/series`, `/stats/commitments` | `stats.*` | 3c, nur für `Manifest.stats.visible_to` |

**`collections` und `group_ids` in `GET /plugins`** (1a) sagen der App, was sie anbietet; entschieden wird beim Datensatz (`cf_plugin_may`):

- Nur Sammlungen, die die Person an irgendeinem Besitzer lesen oder schreiben darf (`rights.json`). Alle Angaben zu `write` gelten für sie und sind boolesch; Rollenlisten
  und fremde Rechte nennt die Antwort nicht.
- `write`: Sie darf irgendwo schreiben, ohne die Freigabe.
- `write_by_role`: Sie schreibt über eine Rolle des Plugins, als Vereins-Admin nur, wenn die Sammlung `role:club_admin` nennt. Das ersetzt die Mitgliedschaft in einer
  freigegebenen Gruppe, nie die Freigabe selbst: `group_ids` gilt auch dann.
- `write_needs_edit`: Sie schreibt nur, wo sie den Besitzer bearbeiten darf (`editors`, weder `author` noch `viewers` noch eine ihrer Rollen).
- `group_ids: uuid[] | null`, aus `cf_plugin_groups`: `null` heißt nicht beschränkt (`plugin.groups_bound` falsch). Sonst die
  freigegebenen Gruppen, die die Person selbst sieht, private nie. `[]` heißt **nirgends**, auch wenn alle ausgewählten inzwischen privat sind, und ist nie dasselbe wie `null`.
- Gemeinsame Fälle je Besitzer: `server/tests/plugin_records/owners.json`.

**Datensätze für Bausteine der App** (`ui.form`, `ui.table`; 1c auf dem Server, 1b in der App):

- **IDs:** In App und Sync gelten Mitglieds-IDs, das Plugin sieht nur Kennungen. Übersetzt wird ausschließlich auf dem Server, auch in Feldern mit `kind: member`. Die Bausteine rufen
  `/{slug}/records/…` mit `?ids=member` auf; ohne den Parameter gelten Kennungen (Brücke).
- **Besitzer:** `{type: "member"}` ohne `id` heißt „ich selbst“, ebenso `owner_type=member` ohne `owner_id` in der Liste. Bei `club` fehlt die `id`.
- **Liste:** `limit` (1 bis 200), `cursor`, `owner_type`, `owner_id`, `mine`; neueste zuerst, Antwort `{records, next_cursor}`.
- **Anlegen:** `POST` mit `{id, owner, data}`, `id` ist eine UUIDv7 vom Gerät. Dieselbe `id` von derselben Person mit gleichem Inhalt liefert in der App und mit Zustimmung den vorhandenen Datensatz (200 statt 201). Anderer
  Inhalt oder eine fremde `id`: `409 record_id_taken`, ohne Hinweis, wem sie gehört. Browser wiederholen einen POST nach einem Verbindungsabriss auch von selbst.
- **Private Gruppen und Termine** lehnt der Server als Besitzer mit `422 invalid_owner` ab; die App zeigt Formular und Tabelle dort nicht.
- **Freigegebene Gruppen:** Sie begrenzen Anlegen und Ändern, nicht das Lesen. Regel und gemeinsame Fälle: `server/tests/plugin_records/owners.json` (`Q_PLUGIN_OWNER` in core, `cf_plugin_may`).

**Ohne Identität (`identity: none`)** entsteht nirgends eine Zeile mit `member_id`: kein Einmal-Code, keine Plugin-Sitzung, keine Zustimmung, kein `plugin_subject`.

**Zugang ohne Person** (`plugins/anonymous.py`, 1d), damit nur Mitglieder ein anonymes Plugin benutzen:

- JWT mit dem Schlüssel des vorhandenen JWKS (EdDSA), Inhalt **nur** `aud = "plugin-anonym:<slug>"` und `exp`. Kein `sub`, `iat`, `jti` und keine Fassung.
- **Festes Zeitraster:** `exp = (jetzt // 3600) * 3600 + 7200`, gilt also ein bis zwei Stunden. Ed25519 signiert gleiche Daten gleich, alle im selben Fenster bekommen Byte für Byte denselben Wert.
  Kürzer wäre schlechter: Weniger Personen teilten ihn, und eine lange Nachricht überlebte ihn nicht.
- `GET /{slug}/access` prüft Anmeldung und App-Sperre und gibt ihn aus. Keine Zeile, kein Audit-Eintrag, keine eigene Protokollzeile; `Cache-Control: no-store`.
  Auch `session.last_used_at` und `expires_at` schreibt diese Anfrage **nicht** fort (`_load_session(…, touch=False)`), sonst stünde der Zeitpunkt neben der Sitzung der Person.
- **Handy:** Die App öffnet `/plugins/open#anonym/<slug>/<seite>/<zugang>`. Das Fragment erreicht keinen Server. Die Host-Seite entfernt es aus der Adresse und holt
  `GET /{slug}/public` mit `Authorization: Bearer <zugang>` und `credentials: 'omit'`. Erneuern kann sie ihn nicht: nach Ablauf antwortet `access.token` mit
  `unavailable`, der eingegebene Text bleibt stehen und die Seite bittet, das Plugin aus der App neu zu öffnen. Im Web erneuert ihn die App.
- Die Host-Seite zeigt „Du benutzt ‹Plugin› ohne Namen“ statt „Weiter als ‹Name›“ und kennt keine Sitzung.
- **Dienst:** Das Paket holt den Zugang mit `access.token` und schickt ihn als `Authorization: Bearer`. Der Dienst prüft Signatur, `aud` und `exp`. Er weiß dann, dass jemand aus dem
  Verein schreibt, nicht wer. Der Zugang ist kein Einmal-Wert, Grenzen für die Menge setzt der Dienst also für alle zusammen.
- Jeder andere Endpunkt, der Sync und ein Dienst mit `aud = "plugin:<slug>"` lehnen ihn ab.
- **Öffentlich schalten:** `plugin.public` (Standard aus), nur bei `identity: none`, sonst 422; Audit `plugin.public`. Dann antwortet `GET /{slug}/public` auch ohne Zugang und legt einen
  frischen bei; der Dienst prüft unverändert. Die Verwaltung warnt: „Jede Person mit dem Link kann schreiben“. Wechselt das Plugin zu `identity: required`, geht der Schalter aus.

**Grenze, so auch in der Oberfläche und in `docs/plugins/`:** Die Anfrage an `GET /{slug}/access` ist angemeldet. Zugriffsprotokolle des Webservers können zeigen, wann welche IP-Adresse
sie gestellt hat, und die Betriebsperson könnte das mit der Zeit einer Einsendung vergleichen. clubforge speichert dazu nichts, verspricht aber keine Anonymität gegenüber dem Betrieb.
`exp` verrät dem Dienst außerdem die Stunde, in der der Zugang geholt wurde; benutzt in dieser Stunde nur eine Person die App, schützt der gemeinsame Wert sie nicht.

**Nachwirkung, so auch in der Verwaltung:** Ein ausgegebener Zugang gilt beim Dienst **bis zu zwei Stunden** weiter, auch nach Abschalten, App-Sperre oder Zurücknehmen von „öffentlich“, und wer
ihn weitergibt, öffnet ihn so lange auch anderen. `GET /{slug}/public` prüft dagegen bei jeder Anfrage, ob das Plugin noch eingeschaltet ist.

Felder der Antworten sind die der Brücke (`Result<M>`), Namen in snake_case. Der Host reicht sie unverändert durch, bei `access.token` nur `token` und `expires_at`; `openPlugin` prüft sie gegen das Schema.
Statt der Mitglieds-ID steht überall die Kennung des Plugins (`subject`, in der Statistik `stats_subject`); einzige Ausnahme ist `member_id` im Plugin-Token mit dem Recht `members:read`. Codes der API übersetzt der Handler in `ERROR_CODES`; unbekannte
werden `rejected` mit `details.problem`.

### Datensätze: Regeln des Servers (1c, nachgetragen)

- **`ids=member`** gibt Mitglieds-IDs statt Kennungen, in Antworten, Rumpf und `owner_id`. Nur für die Anmeldung der App selbst und nur mit genau diesem Wert
  (sonst `422`); Plugin-Sitzung und Dienst bekommen `403`, ein Token eines Plugins gilt an diesen Endpunkten nicht. Die Brücke setzt ihn nie. Sammlung, `id` und
  `cursor` prüft der Server gegen feste Muster.
- **Freigegebene Gruppen:** Ob ein Plugin beschränkt ist, steht als eigener Zustand in **`plugin.groups_bound`**. Neue Plugins sind beschränkt, auch neu installiert unter einem alten
  Namen. Aufheben kann es nur ein Vereins-Admin ausdrücklich (1a); ein Trigger lässt es nicht zu, solange eine Gruppe ausgewählt ist oder ein wirksames Recht eine Freigabe verlangt
  (`groups=True` in `scopes.py`), und beschränkt wieder, sobald eines davon dazukommt. Update, Zurückdrehen, ein entzogenes Recht und das Löschen einer Gruppe heben nie etwas auf.
  `cf_plugin_groups(plugin)` liefert `NULL` (nicht beschränkt) oder die freigegebenen, die weder privat noch archiviert sind; `[]` heißt nirgends. `GET /plugins` nennt dasselbe als
  `group_ids` (1a), `registry.Plugin.group_ids` ebenso (`None` oder Menge). Bei einem beschränkten Plugin:
  - Die Freigabe begrenzt nur **Anlegen und Ändern**. Lesen und Löschen richten sich nach den Rechten der Sammlung, Eigenes lässt sich immer löschen, auch ohne Leserecht (auf einer Plugin-Seite nur mit Zustimmung).
  - Gruppe: nur eine freigegebene. Termin: an mindestens eine freigegebene Gruppe oder, wenn es überhaupt eine gibt, an den ganzen Verein. Verein: nie.
  - „Ich selbst“: nur, wer jetzt in einer freigegebenen Gruppe ist oder über eine Plugin-Rolle schreibt. Schreibt der Dienst, zählt die Person, an der der Datensatz hängt.
  - Eine Plugin-Rolle ersetzt die Mitgliedschaft, nie die Freigabe. Ist gar keine Gruppe freigegeben, schreibt niemand irgendwo, auch der Dienst nicht.
  - Private Gruppen und Termine nur für private Gruppen oder Eingeladene sind immer ausgeschlossen, auch beim Lesen und ohne Beschränkung.
  - **Karten** über `/integration/ext/…` folgen für Plugins derselben Regel, beim Anlegen und beim Ändern (`cf_plugin_service_owner`), sonst `422 invalid_owner`. Dienstkonten ohne Plugin bleiben, wie sie sind.
  - Was der Dienst **liest** (`events:read`, `members:read`, Webhooks), begrenzt die Freigabe nicht: Es gilt im Rahmen seiner Rechte vereinsweit, private Gruppen ausgenommen. Die Verwaltung sagt das bei der Freigabe (1a).
  - `groups` in `GET /integration/plugin`, `Plugin.group_ids` und `group_ids` in `GET /plugins` bedeuten dasselbe: `null` unbeschränkt, `[]` nirgends, archivierte und private zählen nicht.
  - Fehler: `403 forbidden`, wenn die Person den Besitzer sieht, sonst `422 invalid_owner`; ein privater klingt immer wie ein unbekannter.
  - Gemeinsame Fälle: `server/tests/plugin_records/owners.json` (`create`, `read`), geprüft gegen `cf_plugin_may` und das Referenzmodell.
- **Kennungen nur mit Zustimmung** (`plugin_consent`, `identity`); sonst steht `null` da, in `author`, `owner.id`, `data` und im Webhook bei `person`.
  - Ausnahme: Wer selbst ein Formular der App abschickt (`ids=member` oder `ext.submit`, gespeichert als `from_form`), nennt damit **sich** dem Dienst und dem Webhook dieses
    Plugins, niemanden sonst. Die App sagt am Formular, an welches Plugin die Angaben gehen (1b).
  - Die Brücke bekommt auch dann keine Kennung ohne Zustimmung. `mine` ist dann `null` (nächster Punkt). **Sie benutzt nie `ids=member` und nie `ext.submit`**, auch nicht offline: Beides
    gilt als Formular der App.
  - **Seite ohne Zustimmung erkennt nichts Eigenes.** Seite heißt: Brücke und Plugin-Sitzung, also jeder Aufruf ohne `ids=member`. Grund: Der Dienst kann zu einem Datensatz die Kennung haben (aus einem
    Formular oder weil er ihn selbst an die Person gehängt hat). Sagte die Seite „der gehört mir“, wüsste er, wer vor ihr sitzt, auch nach Widerruf und `forget_me`. Ohne gültige Zustimmung `identity` gilt deshalb:
    - `mine` ist überall `null`, auch in der Antwort auf das Anlegen.
    - Das Recht `author` und „hängt an mir“ (`viewers` an einer Person) zählen nur beim **Anlegen** an Verein, Gruppe und Termin. Lesen, Ändern und Löschen antworten bei Eigenem genau wie bei Fremdem; was nur deshalb sichtbar wäre,
      fehlt in Listen, auch in `next_cursor`. Über eine Rolle, `viewers` an Verein, Gruppe und Termin oder `editors` geht alles weiter.
    - **`403 consent_required`** (`missing: ["identity"]`) statt einer leeren Liste: beim Filter `mine`, bei `{type: "member"}` ohne `id` („ich selbst“) als Filter oder als Besitzer im `PUT`, und beim Lesen
      (Liste und einzeln) von Sammlungen, die die Person nur als sie selbst lesen dürfte. Das hängt an Sammlung und Rolle, nie daran, ob es Datensätze gibt.
    - **Wiederholtes `POST`** mit vorhandener `id` ist für alle `409 record_id_taken`, auch bei gleichem Inhalt. Bei einer selbst erzeugten UUIDv7 heißt das für die Seite: Der erste Versuch ist angekommen.
    - Bausteine der App brauchen keine Zustimmung: Sie setzen `ids=member`, auch beim `DELETE`. `ext.submit`, `ext.delete` und `extension_record_own` sind nicht betroffen.
    - Durchgesetzt in der Datenbank (`cf_plugin_unnamed`, in `cf_plugin_may` und `cf_plugin_own_record`), im Referenzmodell `plugin_may(…, named=False)`. Wer `app.plugin_id` setzt, gilt als Seite, außer in `records.app_tx`.
    - **„An mir selbst“ anlegen** geht dort auch nicht: `POST` mit `{type: "member"}` ohne `id` ist für jede Person gleich `403 consent_required`, vor jeder anderen Prüfung. Sonst fände der Dienst den Datensatz
      über `owner_id` bei der Person, oder er füllte vorher die 50 Plätze an ihr. An Verein, Gruppe und Termin legt die Seite weiter an.
    - **Grenzen:** Die 500 je Person gelten für Seiten ohne Zustimmung nicht, sie wären eine Markierung (ausschöpfen, später daran wiedererkennen) und verrieten, wie viele Formulare jemand geschickt hat. Stattdessen
      dürfen alle solchen Seiten zusammen höchstens die Hälfte des Plugins füllen (Zeilen beim Anlegen, Bytes auch beim Vergrößern, `records.PAGES_SHARE`), dann `quota_exceeded` für alle, auch mit Rolle. Der Server merkt es am Datensatz
      (`unnamed`, nur per Trigger, nie nach außen; im Datenexport der Person `ohne_zustimmung`). Solche Zeilen zählen nicht gegen die 500.
    - **Schreibsperre und fehlende Verhaltensregeln** klingen dort wie ein fehlendes Recht (`403 forbidden`), nicht wie `muted` oder `rules_not_accepted`.
    - **Formular nach der Seite:** Ändert die Person in der App, was sie ohne Zustimmung über die Seite angelegt hat, bleibt `person` `null`, `from_form` falsch. Der Dienst erfährt nicht rückwirkend, wer vor der Seite saß.
    - **Bekannte Grenzen.** Was eine Seite ohne Zustimmung weiter unterscheiden kann:
      - **Rechte der Person:** Rolle im Plugin, Vereins- und Gruppen-Admin, Gruppen, Verantwortung für einen Termin, Einladung und eigene Zusage. Wer als Einzige eine Rolle oder eine Kombination von Gruppen hat, ist daran
        erkennbar; ein Dienst mit `members:read` oder Schreibrecht an Terminen kann das gezielt ausnutzen. Schließen hieße, Seiten ohne Zustimmung gar keine Rechte der Person zu geben.
      - **Terminliste (`/events`):** zeigt, was Plugin und Person beide sehen, also ihre Gruppen, dazu Termine fremder Gruppen, bei denen sie zugesagt hat, mitfährt, verantwortlich ist oder die sie angelegt hat.
        Private Termine mit Einladung fehlen immer. `/groups` ist für alle gleich, `/members` ohne Zustimmung für alle `403 consent_required`. `context.get` nennt Sprache, Hell/Dunkel und Farben der App.
      - **Schreibsperre:** dass jemand gerade nicht schreiben darf, ohne Grund; das steht der Seite als `403 forbidden` da.
      - **Die gemeinsame Hälfte:** Eine Person allein kann sie füllen. Dann legen Seiten ohne Zustimmung für niemanden mehr etwas an; App, Dienst und Seiten mit Zustimmung haben die andere Hälfte.
      - **Spätere Zustimmung** nennt dem Plugin auch, was die Person vorher ohne Zustimmung angelegt hat, solange sie gilt.
      - **Anonymisierung:** Die Datensätze der Person verschwinden, und `MemberAnonymized` nennt ihre Kennung. Hat sich der Dienst die `id` gemerkt, die seine Seite ohne Zustimmung angelegt hat, kann er sie so
        nachträglich zuordnen. Schließen hieße, den Inhalt der Person zu behalten.
      - Zeitmessung, zeitliche Nähe (ein Formular kurz nach dem Besuch der Seite) und was die Seite selbst im Browser speichert.
  - `person` im Webhook richtet sich nach dem einzelnen Schreiben: Nach einer Änderung über die Brücke ist sie `null`, auch wenn der Datensatz aus einem Formular stammt.
  - **Kennungen, die ein Plugin schickt** (Filter, Besitzer, Personenfelder), gelten nur, solange es die Person nach diesen Regeln kennt, sonst wie eine erfundene: `422 invalid_owner` bzw.
    `unknown_person`, vor jeder Prüfung der Fassung. Seite und Brücke kennen, wer zugestimmt hat (auch die eigene Kennung nur dann; „ich selbst“ geht ohne `id`). Der Dienst kennt dazu, wer selbst
    ein Formular in eine Sammlung geschickt hat, die er liest (solange der Datensatz da ist), und wer einen Knopf gedrückt hat. Ein Widerruf von `identity` nimmt Zustimmung und Knopf zurück.
    **`records.forget_me(conn, plugin) -> bool`** beendet den Bezug aus Formularen und Knöpfen, auch ohne frühere Zustimmung, nur für die handelnde Person: Danach ist ihre Kennung unbekannt
    (außer eine Zustimmung gilt noch), und der Dienst bekommt `ConsentRevoked` mit `kind = actions`. Datensätze bleiben; das nächste Formular oder der nächste Knopf nennt sie wieder. Anzeige: 1d.
    Neue Endpunkte benutzen `registry.known_member`, nicht `member_of`.
  - `/integration/ext/…` nennt eine Person als Besitzer (`owner_id`) nur mit Zustimmung, auch wenn der Dienst sie aus Formular oder Knopf kennt. Dienstkonten ohne Plugin behalten Mitglieds-IDs.
- **Knöpfe (`ExtensionAction`):** Drücken ist eine bewusste Handlung wie Absenden: Ein Plugin erfährt die Kennung, nie die Mitglieds-ID. Die App sagt das am Knopf, wenn **`extension_record.names_sender`**
  wahr ist (im Sync `1`): Die Zeile stammt von einem Plugin mit `identity: required`. Nur Trigger setzen es, Angaben von Diensten wirken nicht; bei Dienstkonten ohne Plugin und bei
  `identity: none` falsch. Fehlt die Spalte (älterer Server): kein Hinweis.
  - `author: null` heißt also: der Dienst oder eine nicht genannte Person.
  - Schickt ein Plugin beim Ändern das `null` eines Personenfelds zurück, bleibt die Person stehen; leer wird das Feld, wenn es in `data` fehlt.
- **`collections[].write`** ist `cf_plugin_may(plugin, sammlung, 'write', besitzerart, NULL, cf_member())`: ob die Person irgendwo schreiben dürfte, ohne die Freigabe. Ausnahme `club`: Dort
  prüft `cf_plugin_may` sie auch mit `NULL`; `GET /plugins` meldet trotzdem `write: true`, die App blendet über `group_ids` aus. Gemeinsame Fälle:
  `server/tests/plugin_records/rights.json`.
- **Löschen in der App** (Rechte wie `cf_plugin_may 'delete'`: Eigenes immer, außer an privaten Gruppen und Terminen; sonst nach den Schreibrechten der Sammlung):
  - `sync: true`: Command **`ext.delete {plugin, collection, id}`**, auch offline, ohne Fassung. Ergebnis `{id, deleted}`. `deleted: false` heißt: schon gelöscht, unbekannt oder von
    jemand anderem und nicht sichtbar, ohne Unterschied; für die App ist es kein Fehler. `403 forbidden` nur bei Datensätzen, die die Person sieht, aber nicht löschen darf; `422 online_only`
    bei `sync: false`; `404 collection_not_found|plugin_not_found`; Modul `integrations` aus: `module_disabled`.
  - Kommt `ext.delete` vor dem `ext.submit` derselben `id` an, merkt sich der Server die `id` für diese Person 30 Tage. Ein späteres `ext.submit` legt dann nichts an und antwortet
    `{id, version: 0, deleted: true}`, ebenso nach einem gewöhnlichen Löschen. Danach schützt nur noch der Schlüssel des Commands (180 Tage).
  - Von Personen verfasste, gelöschte Zeilen zählen 30 Tage lang in der Grenze je Plugin mit (`sync: true`). Je Person und Plugin sind es höchstens 500 Einträge über alle Sammlungen, vorhandene und so mitzählende zusammen (`records.MAX_PER_PERSON`), damit kein Mitglied allein ein Plugin für alle sperrt; danach legt sie nichts Neues an
    (`422 quota_exceeded`); Löschen und Ändern gehen immer.
  - **Nicht gezählt** wird, was eine Person dienstlich anlegt (`cf_plugin_official`): in Sammlungen, in die sie über eine Rolle schreibt (auch `role:club_admin`), und bei `editors` als Vereins-Admin oder als Admin
    der Gruppe, an der der Datensatz oder sein Termin hängt. Wer einen Termin nur angelegt hat oder für ihn verantwortlich ist, zählt wie alle. Es gilt der Stand beim Anlegen,
    für immer: Der Server merkt ihn am Datensatz (`official`, nur per Trigger). Wer die Rolle abgibt, legt danach an wie alle; eine neue Rolle ändert Früheres nicht. `official` verriete die Rolle und steht in keiner Antwort,
    keinem Webhook und keinem Stream. Der Datenexport nennt es der Person selbst als `im_amt`, an Zeilen anderer steht dort `null`. Von `ext.delete` gemerkte IDs sind nie dienstlich, für sie gilt die 500 auch mit Rolle. Zu einer Rolle rät die Meldung nur, wenn die Sammlung eine Plugin-Rolle in `write` nennt.
  - Für alle gelten die Grenzen je Plugin: `sync: true` 5000 Zeilen, 2 MB und 50 je Besitzer, sonst 50 000 Zeilen und 100 MB; je Sammlung gibt es keine. Eine Rolle kann ein synchronisiertes Plugin also allein füllen. Große Bestände gehören in Sammlungen mit `sync: false`.
  - **Bytes je Person:** höchstens ein Viertel des Plugins (`records.PERSON_SHARE`: 500 KB mit `sync: true`, sonst 25 MB), sonst `quota_exceeded`. Die Bytes eines Datensatzes zählen bei dem, der ihn angelegt oder **zuletzt vergrößert**
    hat, denn wo `write` `viewers` nennt, ließen sich sonst fremde Einträge aufblähen. Dienstliches (wie oben, beurteilt beim Vergrößern) und was der Dienst schreibt, zählt bei niemandem; was eine Seite ohne Zustimmung vergrößert, in
    die gemeinsame Hälfte. Kürzen und Löschen gehen immer und geben sofort frei. Der Server merkt es am Datensatz (`bytes_by`, `bytes_pages`, nur per Trigger, nie nach außen); die Anonymisierung löscht es, der eigene Export nennt es
    (`plugins.json`, `vergroessert`).
  - `sync: false`: `DELETE /{slug}/records/{collection}/{id}?ids=member`, ohne `version`. `ids=member` ist Pflicht für die App: Ohne ihn gilt der Aufruf als Plugin-Seite, und Eigenes sieht ohne Zustimmung aus wie Fremdes. Eine Wiederholung ergibt `404 not_found`, für die App „gelöscht“.
  - **`ExtensionDeleted`** nach jedem Löschen durch eine Person (Command, App, Brücke), genau einmal je Datensatz. Der Webhook trägt `record_id` und `collection`, nie den Inhalt; `person` ist, wer
    gelöscht hat, nach den Regeln von `ExtensionSubmitted`. Er steht in `ALWAYS_SENT`: Der Dienst soll seine Kopie auch löschen, wenn er ihn nicht abonniert hat, aber nur der Dienst des Plugins, dem die Sammlung gehört. Löscht der Dienst selbst oder fällt der
    Besitzer weg, kommt keiner.
  - **Eigene Einträge** erkennt die App bei REST an `mine`, im Sync an der Tabelle **`extension_record_own`** (nur Spalte `id`, gleich `extension_record.id`) aus dem Stream `me`: nur nicht gelöschte Datensätze,
    die die Person selbst verfasst hat. Triggergepflegt, RLS `member_id = cf_member()`. Eine Zeile dort ohne `extension_record` ist möglich (Gruppe verlassen, außerhalb des Fensters).
    „Eigen“ genügt für den Knopf.
- **Nicht genannter Besitzer beim Ändern:** `owner: {type: "member", id: null}` im `PUT` heißt „unverändert“, für App, Brücke und Dienst. Im `POST` ist es `422 invalid_owner`; „ich selbst“ ist dort
  `{type: "member"}` ohne `id`. Bei `ext.submit` bleibt `owner_id: null` „ich selbst“.
- **Schreibsperre und Verhaltensregeln** gelten, wenn Mitglieder allgemein oder Gruppen den Datensatz sehen (`viewers`, außer an einer Person). Sehen ihn nur Rollen, darf
  auch eine gesperrte Person einreichen. App-Gesperrte nie.
- **Wortfilter** unter derselben Bedingung für alles, was Personen schreiben (`ext.submit`, REST, Brücke, Plugin-Sitzung): `422 blocked_word`, in der Brücke `rejected` mit
  `details.problem`. Geprüft werden Texte ohne `enum` und `format`, beim Ändern nur neue. Das Wort nennt nur die Antwort an die App (`ids=member`, `ext.submit`); in `command_log` steht es nicht, eine Wiederholung desselben Commands nennt es also nicht mehr. Bekannte Grenze: Ein Plugin mit Schreibrecht kann durch
  Ausprobieren an `blocked_word` erkennen, welche Wörter gesperrt sind.
- **App-Sperre und Bedenkzeit** nach dem Löschen des App-Kontos (`app_blocked_at`, `app_deletion_at`): Die Person kommt nicht hinein und hat keine Rolle, Plugin-Sitzungen enden. Die Zustimmung ruht, auch im
  Hintergrund; der Dienst sieht überall `null` wie ohne Zustimmung und erfährt keinen Grund. Danach gilt sie mit derselben Kennung weiter, die alten Sitzungen bleiben beendet.
- **Ohne Leserecht** kann man anlegen und Eigenes löschen; ersetzen nur bei `sync: true` und nur Eigenes. Auf einer Plugin-Seite ohne Zustimmung geht nur das Anlegen.
- Fehler: `404 collection_not_found|not_found`, `403 forbidden|muted|rules_not_accepted|consent_required`, `409 record_id_taken|version_conflict`,
  `422 invalid_record` (mit `issues`)`|unknown_person|invalid_owner|quota_exceeded|invalid_cursor|blocked_word`; `ext.submit` dazu `422 online_only`.
- **Dienst:** `/integration/ext/…` nimmt Namen von Sammlungen nicht an (`422 use_records`).

### Dienste, `/api/v1/integration`

| Endpunkt | Recht | Strang |
|---|---|---|
| `GET /groups` | `groups:read` | 1a |
| `GET /plugin` (Rollen mit Kennungen, Einstellungen samt Geheimnissen, freigegebene Gruppen als `[{id, name}]`, `null` = nicht beschränkt, `[]` = nirgends, `token_expires_at`): `{slug, version, identity, scopes, roles: [{role, occupied, unnamed, persons?}], settings: {key: Wert}, groups, token_expires_at}` | eigenes Konto; `persons` nennt nur, wer `identity` gültig zugestimmt hat, für die übrigen entsteht keine Kennung. `unnamed`: wie viele es sind (`0`, `null` = 1 bis 4, ab 5 die Zahl); `occupied`: Die Rolle ist besetzt. Bei `identity: none` fehlt `persons`. An Rollen schreibt der Dienst über `notify:roles`, ohne Kennungen | 1a |
| `GET /events` + `cancel_reason`, `responsibles` (nur mit `members:read`) | `events:read` | 2a |
| `PUT, DELETE /plugin/events/{external_key}`, `/plugin/news/{external_key}` → `{id, skipped_fields}` | `events:write`, `news:write` | 2a |
| `GET, PUT, DELETE /plugin/records/{collection}…` | `plugin` in den Rechten der Sammlung | 1c |
| `POST /notify` mit `to: {persons: [...]}` | `notify:member` | 2a |
| `POST /notify` mit `to: {role}` | `notify:roles`, auch bei `identity: none`. Die Antwort nennt keine Anzahl; eine Rolle ohne Personen ist `422 empty_role` | 2a |
| `POST /act` `{person, command, payload, key}` | `act:<command>` und Zustimmung mit `background` | 2b |
| `GET /stats/…` | `stats:*`; `stats:pseudonymous` ohne Termine mit eingeschränkter Teilnehmerliste | 3c |
| `GET /commitments` (§ 8.1) | `commitments:read` | 2a |
| `POST /plugin/messages` | `chat:write` | 3d |

`cancel_reason` und `responsibles` sind neue Spalten von `cf_integration_occurrences`; der Rückgabetyp ändert sich, also `DROP` und neu anlegen samt Rechten.

### Zustimmung und Handler (1d, nachgetragen)

- `plugin_consent.scope = 'identity'` steht für die Weitergabe der Kennung selbst. Ein Token braucht sie und je eine Zeile für `identity:name`, `identity:roles`,
  `members:read`, `members:external_id`, soweit erteilt. `commitments:read` gilt immer im Hintergrund, 365 Tage. `background` sonst nur für `act:*`.
- `groups` im Token sind nur IDs, ohne private und ohne „Alle Mitglieder“.
- **Kennungen:** Eine Kennung bekommt ein Plugin nur von Personen mit gültiger Zustimmung `identity`; für alle anderen steht `null` da, auch nach einem Widerruf, und es entsteht keine Zeile in `plugin_subject`.
  `/members` und `responsibles` gibt es nur, wenn die fragende Person selbst zugestimmt hat (`403 consent_required`, in der Brücke ebenso). `/events` und `/groups` gehen ohne
  Zustimmung und enthalten dann keine Personen. Namen in der Suche stehen immer da: Das Recht `members:read` erteilt der Admin.
- In `records.*` betrifft das `owner.id`, `author` und Personenfelder in `data`; `mine` ist `null`, solange die Person selbst nicht zugestimmt hat. Beim Ändern darf das
  Plugin `owner` mit `id: null` zurückschicken: Der Handler lässt ihn dann weg, der Besitzer bleibt. Beim Anlegen und als Filter ist `id: null` `invalid_params`.
- **`consent_required`** heißt in der Brücke: Zustimmung fehlt, gefragt wurde noch nicht. Die Seite ruft dann `identity.token` auf (das fragt) und wiederholt. Betrifft `members.search`, `records.list` mit
  `mine` und Sammlungen, die die Person nur als Autor:in oder Besitzer:in liest, dazu `records.put` mit `{type: "member"}`. Die Brücke fragt dort nie von selbst. Nach einem Nein kommt an denselben Stellen `consent_denied`.
- **Anlegen ohne Zustimmung:** Ging die Antwort verloren, wiederholt die Brücke mit derselben `id` und bekommt `409 record_id_taken`, in der Brücke `rejected` mit `details.problem`. Der Datensatz ist dann
  angelegt; die `id` vergibt die Brücke selbst.
- **Formulare und Knöpfe:** `DELETE /plugins/{slug}/actions` (Antwort `{ended}`) ruft `records.forget_me`, zu bedienen unter Profil › Plugins, auch bei abgeschaltetem Plugin. „Alles widerrufen“ ruft es mit.
- **Nein:** Lehnt die Person ab, antwortet der Handler bis zum Neuladen der Seite ohne Dialog `consent_denied` bzw. bei Links `cancelled` (`wasRefused`, `refuse` in `handlers.ts`, je Person und Plugin). Eine
  verstrichene Frist ist kein Nein.
- **Dialoge:** nur über `AskDialog` (`apps/mobile/src/plugins/ask-dialog.tsx`), auch für `act.run` (2b): `title`, `plugin {name, publisher}`, `confirm`, `cancel`, Angaben als `children`, je Frage ein
  eigener `key`. Der Baustein setzt Fokus, Wartezeit und Tastensperre selbst.
- `ui.openExternal` lehnt die Adresse des Vereins ohne Dialog ab (`HostUi.ownHosts`, `invalid_params`). Texte und Adressen ohne Steuer-, Richtungs- und unsichtbare Zeichen (`HIDDEN` in `protocol.ts`).
- `plugin_not_found` schließt die Brücke (`HostUi.gone`). `Welcome.plugin` nennt `{id, version}`; `connect()` vergleicht sie mit der eigenen Adresse.
- `GET /plugins` liefert `publisher`. Name und Herausgeber dürfen „clubforge“ nicht enthalten (nur beim Hochladen geprüft).
- Plugin-Sitzungen und offene Einmal-Codes enden beim Abschalten des Plugins und mit jeder beendeten App-Sitzung der Person (Trigger `cf_trg_end_plugin_sessions`, in `0053` ergänzt: **Datenbanken
  der Stränge mit altem `0053` neu anlegen**).
- Einmal-Code: `/plugins/open#<slug>.<seite>.<geheim>[.<ziel>]`, 2 Minuten; der Hash des Ganzen steht in `login_ticket`. Eine Übergabe-Sitzung bekommt bei `/open`
  `403 app_required`. 2c meldet seine Route **vor** `plugin_serve.router` an, der unter `/plugins/` sonst alles mit 404 beantwortet.
- `packages/plugin-host`: `pluginHandlers(slug, identity, api, ui)`, `pageContext`, `packageUrl`, ohne React, für Web-App und 2c. Es fehlen `act.run` (2b) und
  `stats.*` (3c); der Host antwortet darauf mit `unavailable`. Fehler der API übersetzt `toBridgeError`.
- App: `apps/mobile/src/plugins/frame.web.tsx`; `frame.native.tsx` und `frame.desktop.tsx` zeigen bis 2c einen Hinweis. Seiten mit `kind: blocks` und
  `external_app` zeigen noch „kann die App noch nicht anzeigen“.

### Auslieferung (1d)

- `GET /plugins/{id}/{version}/{path}`: Datei aus `plugin_file` der aktiven oder vorherigen Fassung, Kopfzeilen **nur** aus `package_headers`. Unbekannt oder
  abgeschaltet: 404 mit denselben Kopfzeilen. `Cache-Control: no-cache` mit `headers.etag(content, headers)`, `If-None-Match` → 304. **Nicht `immutable`:** Die CSP
  hängt an `connect_hosts` und dem Dienst, ein entzogener Host gälte sonst weiter. Beim Abschalten sperren Token und API, die Dateien selbst sind öffentlich.
- Nur für den Rahmen: `Sec-Fetch-Dest: document` → 404, vor dem 304; dazu `Vary: Sec-Fetch-Dest`. `/plugins/open` ist eine eigene Route und nicht betroffen.
- `GET /plugins/open`: Host-Seite (2c), eigene CSP mit `frame-src 'self'`, `frame-ancestors 'none'`.
- **Beide Caddyfiles**, Reihenfolge vor dem App-Handler:
  0. Kodierte Pfade (1d) → 400, vor jeder Zuordnung, als **erster** `handle`-Block. Solche Pfade bestehen die CSP in allen drei Browsern, auch `/%70lugins/…`:

     ```text
     @kodiert vars_regexp {http.request.orig_uri} `(?i)^/(?:/|[^/?]*%[4-7][0-9a-f]|plugins[^?]*(?:%2e|%2f|%5c|%25|\\|//|/\.{1,2}(?:[/?]|$)))`
     handle @kodiert {
     	respond 400
     }
     ```

     Erfasst sind `%2e`, `%2f`, `%5c`, `%25`, `\`, `//`, `.` und `..` unter `/plugins` sowie jeder kodierte Buchstabe im ersten Pfadteil. Umlaute und `%20` im Weg zum Dienst gehen durch, ebenso
     alles hinter `?`. Paketdateien heißen deshalb nur `[A-Za-z0-9._/-]` (`read_zip`). Gemessen am 2026-12-22 mit Caddy 2.10.2 und `Caddyfile.public`: 17 von 17 Umgehungen 400, 12 von 12 normale
     Adressen unverändert; ohne Regel kamen 9 beim Nachbardienst an. **Zwei Fallen:** `path_regexp` sieht den schon dekodierten Pfad (1 von 17), und ein bloßes
     `respond @kodiert 400` ohne `handle` läuft erst nach den anderen Blöcken (0 von 17).
     `Cookie` für alles unter `/plugins/` entfernen, auch vor den Paketdateien.
  1. `/plugins/<id>/api/*` (2d): `Sec-Fetch-Mode: navigate` → 403. `OPTIONS` → 204 mit `Access-Control-Allow-Origin: *` und
     `Access-Control-Allow-Headers: authorization, content-type`. `Cookie` entfernen, Antwort-Kopfzeilen nur nach Positivliste, `sandbox`-CSP erzwingen.
     Eine 3xx-Antwort des Dienstes wird 502 ohne `Location`. `X-Forwarded-For` und ähnliche Angaben zur Person gehen nicht an den Dienst.
  2. `/plugins/*` (1d): zur API, ohne `X-Frame-Options` (der Block `(sicherheit)` setzt `DENY`, hier ausdrücklich entfernen).
  3. `/api/v1/admin/plugins` (1d, beide Caddyfiles): eigene Größengrenze 12 MB statt 5 MB. Die API bricht zusätzlich selbst beim Lesen ab (`413 too_large`).
- `/plugins/` in `NETWORK` von `apps/mobile/public/sw.js`.
- `app_origin` für die Kopfzeilen kommt aus der Konfiguration (`CF_PUBLIC_URL`), nie aus `Host` der Anfrage.

## 5. Token und Ereignisse

- **Plugin-Token** (EdDSA, vorhandenes JWKS): `iss`, `aud = "plugin:<slug>"`, `sub` = Kennung, `exp` 5 Minuten, `ver` = Fassung, dazu nur mit Recht `name`, `roles`,
  `groups`, `member_id`, `external_id`. API und PowerSync müssen es ablehnen; Test dafür in 1d.
- **Neue Outbox-Ereignisse** (Emit in derselben Transaktion): `ExtensionSubmitted {plugin_id, collection, record_id, author, from_form}` und `ExtensionDeleted` mit denselben Feldern (1c), `PluginSettingsChanged`,
  `PluginUninstalled` (1a), `BotMentioned` (3d), `MemberDeactivated`, `MemberAnonymized` (1a, emittiert von Mitgliederabgleich und `lifecycle`), `ConsentRevoked {plugin_id, member_id, kind, scope}` (1d,
  Auslöser ist der Widerruf unter **Profil › Plugins**; der Webhook trägt `person`, `kind` und `scope`).
- **Nutzdaten der Webhooks** eines Plugins nennen Personen als `person` (Kennung), nie als `member_id`, und nur mit gültiger Zustimmung oder wenn sie
  das Ereignis selbst an das Plugin geschickt hat (Formular, Knopf); sonst `person: null`. `MemberDeactivated`, `MemberAnonymized` und `ConsentRevoked` sind die **Ausnahme** (`webhooks.FAREWELLS`): Sie
  nennen eine für dieses Plugin schon vergebene Kennung auch ohne Zustimmung, denn sonst wüsste der Dienst nicht, wen er löschen oder nicht mehr benutzen soll. Sie vergeben nie eine neue; ohne vergebene
  Kennung geht an dieses Plugin nichts. Dienstkonten ohne Manifest behalten `member_id`.
  `CommitmentChanged` nennt `person` und `status` bei Plugins mit Manifest nur mit `commitments:read` und nach den Regeln aus § 8.1, sonst nur Zahlen (2a).
  `webhooks.Account` bekommt dafür `plugin_id: UUID | None`.
- `OccurrenceChanged` kommt auch, wenn die Teilnehmerliste eines Termins nachträglich eingeschränkt oder wieder geöffnet wird (2a).
- **`ConsentRevoked`** sagt, was entfällt: `kind` `identity`, `act` oder `actions` (Formulare und Knöpfe, ohne `scope`), `scope` das Recht; beide `null` heißt, die Person hat alles entzogen. Nur dann und bei
  `kind = identity` ohne `scope` löscht der Dienst die Person, bei `act` hört er nur auf zu handeln, bei `actions` benutzt er die Kennung aus Formularen und Knöpfen nicht mehr.
- **Sitzung der App nie aus einem Rahmen:** Auch ein freigegebener fremder Host kann auf `/api/…` und auf Nachbardienste zurückleiten, dagegen hilft keine Regel für Dienste. `auth.py`
  nimmt das Sitzungs-Cookie deshalb nicht an, wenn `Origin: null` oder `Sec-Fetch-Site: cross-site` kommt, außer bei `Sec-Fetch-Mode: navigate` **und** `Sec-Fetch-Dest: document` (Links aus Mails); navigiert der Rahmen selbst, steht dort `iframe`. Die Regel gehört
  nur in den Cookie-Zweig von `current()`, nicht in eine Middleware: Die Desktop-App kommt mit Bearer von fremdem Ursprung. Jeder
  Dienst verlangt das Plugin-Token; ohne Token ist er öffentlich, wie im ganzen Internet.
- **Wartende Webhooks** werden vor jedem Senden neu geprüft, auch bei Wiederholungen: Die Nutzdaten entstehen beim Anlegen, danach kann die Liste eingeschränkt, eine Gruppe
  privat oder die Zustimmung entzogen sein. Trägt die Zustellung eines Plugins `person`, baut `_process` (`_rebuild`) die Nutzdaten vor jedem Versuch aus dem Ereignis neu, außer bei `FAREWELLS`. Bei Formular und Knopf zählt **jede**
  Rücknahme seit dem Ereignis: `forget_me` (`kind = actions`), `identity` entzogen, alles entzogen. Danach geht `person: null` hinaus, außer eine neue Zustimmung gilt; sonst legte der Dienst die eben gelöschte Person neu an. Ein Widerruf nur von `act` oder einem einzelnen Recht zählt nicht. `_process` speichert, was hinausgeht, und verwirft sie (`cancelled`, `no_longer_allowed`), wenn nichts
  mehr herauskommt.
- `ALWAYS_SENT` geht auch an abgeschaltete Plugins, aber nur für Personen mit Zeile in `plugin_subject`; `ExtensionDeleted` nennt den Datensatz und kommt immer (`author` ist dort,
  wer gelöscht hat). `MemberAnonymized` und `ConsentRevoked` haben einen
  eigenen Zeitplan über 7 Tage und zählen nicht zum Abschalten des Abos.
- **`ConsentRevoked`** emittiert 1d mit Nutzdaten `{plugin_id, member_id, kind, scope}`; `webhooks.PLUGIN_CATALOG` macht daraus `person`, `kind`, `scope` und lässt es weg, wenn das
  Plugin die Person nicht kennt. `ALWAYS_SENT` steht in `PLUGIN_CATALOG`, nicht in `CATALOG`, und kommt auch bei abgeschaltetem Modul an.
- Bei `PluginUninstalled` darf das Konto erst nach der letzten Zustellung verschwinden (`status = 'removing'`): `webhook_delivery` hängt mit `ON DELETE CASCADE` daran.

## 6. Stränge und ihre Dateien

| Strang | Neue Dateien | Ändert |
|---|---|---|
| 1a Registrierung (beide Kennungen), baut auf 1d Schritt 1 | `plugins/registry.py`, `plugins/admin.py`, `apps/mobile/app/admin/plugins.tsx` | `integrations.py`, `webhooks.py`, `lifecycle.py`, `member_sync.py` |
| 1b Layout und Stellen | wartet auf den Entwurf zur Navigation; Blöcke `ui.form`, `ui.table` als Komponenten gehen vorher | `packages/core/src/extensions.ts` |
| 1c Sammlungen | `plugins/records.py`, Commands `ext.submit`, `ext.delete` | `integrations.py` (Schreibweg), `authz.py`, `commands.py`, `lifecycle.py` |
| 1d Paket und Brücke | `plugins/package.py`, `serve.py`, `session.py`, `tokens.py`, `anonymous.py`, `consent.py` (samt `ConsentRevoked`), `apps/mobile/src/plugins/*`, `apps/mobile/app/erweiterung/[slug]/[seite].tsx` | beide Caddyfiles, `sw.js`, `auth.py` |
| 2a Bot, Zusagen lesen | `plugins/bot.py`, `plugins/commitments.py` | `integrations.py`, `webhooks.py` (`_commitment`), `events.py`, `news.py`, `authz.py`, Streams, `test_contract.py` |
| 2b Im Namen von | `plugins/act.py`, Bestätigungsdialog | `commands.py` (`run_for_plugin`), `outbox.py` (`via_plugin_id`) |
| 2c Handy-Übergabe | `/plugins/open` (eigener kleiner Build aus `plugin-host`) | `src/plugins/*` (native Fassung) |
| 2d Container und Ausgang | `deploy/plugin.sh`, `plugins/egress.py`. **Zuerst** Gateway und DNS messen (§ 8.3) | Caddyfiles, `webhooks.py` (`CF_PLUGIN_INTERNAL_HOSTS`), Backup |
| 2e Doku und Vorlagen. Die Dienst-Vorlage prüft je nach `identity` das Plugin-Token oder den Zugang ohne Person (§ 4) | `docs/plugins/`, `plugins/vorlagen/`, `scripts/plugin.py` | CI |
| 3a, 3b, 3c Referenz-Plugins | `plugins/beispiele/<id>/`; 3c dazu `plugins/stats.py` | keine Zeile im Kern, die nur sie brauchen |
| 3d Bot im Chat | `plugins/chat.py` | `chats.py`, `delivery.py`, `moderation.py`, Streams |

**Reihenfolge in Welle 1:**

1. **1a, erster Commit:** `0052` und `registry.py`.
2. **1d, erster Commit:** `0053`, `session.PluginUser`, `current_plugin_user`, `plugin_tx`, `package.read_zip`, `package.store(conn, version_id, files) -> None`. Braucht 1.
3. **1a, 1c und 1d gleichzeitig.** 1c braucht 2 für `0054` und seine Endpunkte, 1a für den ZIP-Upload.

Ohne Warten möglich: 1d mit Caddy, `auth.py`, `sw.js` und den Handlern im Web, 1a mit der Oberfläche. **1b** baut vorerst nur `ui.form` und `ui.table`; Stellen und der Eintrag für
`admin.page` warten auf den Entwurf zur Navigation.

`ext.submit` (1c): `{plugin, collection, id, owner_type, owner_id, data}`, nur Sammlungen mit `sync: true`; Schreiben über `cf_ext_submit` (DEFINER), die
Policies von `extension_record` bleiben. In der Zeile ist `namespace` = Slug, `type` = Sammlung, `key` = `id`; die `id` ist eine UUIDv7 vom Gerät. `owner_id` und Felder mit `kind: member`
tragen Mitglieds-IDs, `owner_id: null` bei `member` heißt „ich selbst“; für Plugins übersetzt der Server (§ 4). Vertrauliches (`sync: false`) nie als Command, sonst steht es in `command_log`.

## 7. Prüfungen, die kein Strang allein sieht

**Verantwortlich: die Koordination**, nach dem Zusammenführen jeder Welle und vor ihrer Freigabe; 1 bis 5, 8 und 9 nach Welle 1 (soweit vorhanden), 6 nach Welle 2, 7 nach Welle 3. Jeder Strang nennt im Abschlussbericht, welche davon er schon als Test hat.

1. Token eines Plugins an fremdem Plugin, an der API und an PowerSync.
2. Namespace: Dienstkonto schreibt in den Namespace eines Plugins und umgekehrt.
3. Eine Gruppe wird nach der Freigabe privat: Bot, Statistik und Lesewege sehen sie sofort nicht mehr.
4. App-gesperrte Person: kein Token, keine Übergabe, laufende Plugin-Sitzung endet.
5. Abschalten während einer offenen Seite: nächster Aufruf scheitert mit `unavailable`.
6. Eingeschränkte Teilnehmerliste: keine Person über `GET /commitments`, `CommitmentChanged` oder `stats:pseudonymous`, auch nach nachträglicher Einschränkung und bei schon wartenden Webhooks.
7. `subject` und `stats_subject` derselben Person lassen sich über keine Antwort verbinden.
8. Plugin mit `identity: none`: kein Endpunkt unter `/{slug}/` außer `access` und `public` antwortet mit Daten; nach Öffnen und Benutzen steht in keiner Tabelle eine neue Zeile mit
   `member_id`; Server-Protokolle nennen keine Person.
9. Zurückrollen auf eine Fassung mit weniger Rechten: Die übrigen erteilten wirken sofort nicht mehr, auch nicht für das Dienstkonto.

## 8. Ergänzungen für Plugins mit Fremddienst

Stand: **entschieden durch die Koordination am 2026-12-22**, vom Auftraggeber nicht einzeln bestätigt (Übersicht in § 8.4). Anlass war ein Plugin, das Zusagende mit
einem Konto bei einem fremden Dienst verbindet; es ist zurückgestellt. Im Code stehen das Recht `commitments:read`, `ConsentRevoked`, `service.egress_hosts` und die
reservierte ID `return`.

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
| Zustimmung | nur mit gültiger Hintergrund-Zustimmung (`plugin_consent` mit `kind = identity`, `scope = commitments:read`, `background`). Die Person erteilt sie im Zustimmungsdialog beim ersten Öffnen oder unter **Profil › Plugins**, wo auch Plugins ohne eigene Seite stehen (1d). Prüfung: `consent.granted(…, "commitments:read", background=True)`. Nach dem Widerruf fehlt die Person sofort |
| Vollständig | Jeder Abruf **ersetzt** beim Dienst den ganzen Stand seines Zeitraums. Wer die Gruppe verlässt, gesperrt wird oder widerruft, fehlt ohne eigenes Ereignis |
| Protokoll | Audit-Eintrag je Abruf (`integration.commitments.read`), höchstens einer je Stunde und Konto |

**Die Einschränkung gilt auf allen Wegen, sonst ist sie wirkungslos:**

- `CommitmentChanged` nennt heute schon mit `events:read` Person und Status, bei eingeschränkter Liste nur Zahlen. Bei Plugins mit Manifest steht `person` nur mit
  `commitments:read`, mit Zustimmung und nach denselben Gruppenregeln darin, sonst nur Zahlen. **Bei eingeschränkter Liste kommt für sie gar kein `CommitmentChanged`:** Der
  Zeitpunkt der neuen Zahlen verriete über einen zweiten, offenen Termin, wer es war. Die Zahlen stehen in `GET /events`. Dienstkonten ohne Manifest behalten das heutige Verhalten.
- Nachrücken erzeugt `WaitlistPromoted` statt `CommitmentChanged`. Der Webhook meldet es als `CommitmentChanged` mit `previous: "waitlist"`, `status: "going"`, nach denselben Regeln.
- `stats:pseudonymous` lässt Termine mit eingeschränkter Liste ebenfalls aus.
- Wird eine Liste nachträglich eingeschränkt, kennt das Plugin den alten Stand. `OccurrenceChanged` kommt deshalb auch dafür, damit es löschen kann.
  Prüfen kann clubforge das nicht.

**Trennung von `stats:pseudonymous`:** Das eine Recht liefert den aktuellen Stand zum Handeln und nur an Dienste, das andere den Verlauf zum Auswerten. Mit
derselben Kennung ließe sich der Verlauf aber über `members:read` benennen. Die Statistik benutzt deshalb eine **eigene zufällige Kennung**
(`plugin_subject.stats_subject`, in `0052`), eine bewusste Abweichung von der ersten Fassung des Entwurfs (§ 6.3).

**Die eigene Kennung reicht nicht allein:** Zusage und Ereignis entstehen in derselben Transaktion, `updated_at` und `at` sind gleich, und schon das Muster aus Terminen und
Status ist je Person oft eindeutig. `stats:pseudonymous` schließt deshalb `commitments:read` und `act:commitment.set` aus (`Scope.excludes`), auch über `optional_scopes`. **Rest:** Zwei
Plugins desselben Herausgebers können ihre Daten zusammenführen. Die Installation warnt davor, verhindern kann clubforge es nicht.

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
- unter **Profil › Plugins**: Ereignis `ConsentRevoked {person, kind, scope}` (**entschieden, 1d**), wie `MemberAnonymized` immer zugestellt. Jeder Dienst braucht es, um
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

**Kein Mail-Ausgang in v1:** Der Proxy lässt nur Port 443 zu, SMTP geht nicht. Benachrichtigungen laufen über `POST /notify`; wer Mails braucht, nimmt einen Anbieter mit
HTTPS-Schnittstelle als freigegebenes Ziel.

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
| `ConsentRevoked` | ja, mit `kind` und `scope` | 1d |
| `commitments:read` nur mit Hintergrund-Zustimmung | ja | 2a |
| `stats:pseudonymous` nie zusammen mit `commitments:read` oder `act:commitment.set` | ja | erledigt (`manifest.py`) |
| Rollen benachrichtigen ohne Identität | ja, eigenes Recht `notify:roles` | 2a |
| Mail-Ausgang für Dienste | nicht in v1 | keiner |
| Namen in der Statistik für den Vorstand | **offen beim Auftraggeber**, bis dahin ohne Namen (§ 9.3) | 3c |
| Rückleitungsseite und `external.returned` | zurückgestellt, ID `return` bleibt reserviert | keiner |
| Plugin-Netz `internal`, `service.egress_hosts`, Ausgang nur über den Proxy, Freigabe nur durch die Betriebsperson | ja | 2d |
| Eigene Zusagen bei eingeschränkter Liste freigeben | nicht in der ersten Fassung | keiner |

## 9. Pflichtaufgaben aus der Prüfung

Jede Zeile braucht den genannten Test; ohne ihn ist der Strang nicht fertig.

### 9.1 Welle 1

| Strang | Aufgabe | Test |
|---|---|---|
| 1a | `review` bei jeder Ausweitung, wirksam ist nur „erteilt und im aktiven Manifest“ | Update `identity: none` → `required` ohne neue Rechte bleibt `review`; nach Zurückrollen liefert das Dienstkonto `403 missing_scope` |
| 1a | Token und Geheimnis wechseln, Webhook wieder einschalten, `PATCH` für Rechte, Hosts, `service_url` | altes Token gilt nach 24 Stunden nicht mehr; ab 30 Tagen vor Ablauf steht es in der Verwaltung und als Glocke bei Vereins-Admins |
| 1a | Ausschluss gegen `scopes_ever` | Fassung 1 mit `commitments:read`, Fassung 2 mit `stats:pseudonymous` → `409 scope_conflict` |
| 1a | `connect_hosts` mit App- oder Sync-Host ablehnen | `approve` → 422 |
| 1a | erstes Web-Paket ist eine Ausweitung (`widened` → `package`) | Update von Blöcken auf eine App-Seite bleibt `review` |
| 1a | Einstellung wechselt von `secret` zu einem anderen Typ: gespeicherten Wert verwerfen | nach dem Update zeigt die Verwaltung sie leer, nicht im Klartext |
| 1a | Zustellplan über 7 Tage für `MemberAnonymized` und `ConsentRevoked`, Entfernen über `removing` | Dienst antwortet 500: Versuche bis Tag 7, das Abo bleibt an; Konto verschwindet erst nach der letzten Zustellung von `PluginUninstalled` |
| 1a | Verwaltung anonymer Plugins: Hinweis beim Abschalten, beim Schalter „öffentlich“ und auf der Seite des Plugins, dass ein ausgegebener Zugang beim Dienst **bis zu zwei Stunden** weiter gilt, auch nach einer App-Sperre, und sich so lange weitergeben lässt (§ 4) | Hinweis steht an allen drei Stellen, deutsch und englisch, nur bei `identity: none` |
| 1a | Kontoname vergeben | zwei Plugins gleichen Namens lassen sich installieren |
| 1a, 1d | Neuinstallation derselben Version | die neue Datei kommt, nicht die alte |
| 1b | `AdminPage` prüft auf Vereins-Admin (`ui/admin.tsx`). Seiten an `admin.page` laufen unter `/erweiterung/…` und zeigen sich nach `visible_to`; ihr Eintrag braucht einen Ort, den Vorstand und Kasse erreichen | eine Person mit Rolle, aber ohne Vereins-Admin, öffnet die Seite |
| 1d | `no-cache` mit ETag | Host entziehen → 200 mit neuer CSP statt 304 |
| 1d | kodierte Pfade und `//` in **beiden** Caddyfiles | `curl --path-as-is` je Zeichen aus § 4 → 400, auch `/%70lugins/…`; `/plugins/<id>/api/a%20b` und `?x=%2f` gehen durch |
| 1d | `Cookie` vor den Paketdateien entfernen | Anfrage mit Sitzungs-Cookie kommt ohne an |
| 1d | `ConsentRevoked` mit `kind` und `scope` | `act` entziehen → `kind = act` und das Recht; alles entziehen → beide `null`; auch an ein abgeschaltetes Plugin; ohne Zeile in `plugin_subject` keine Zustellung |
| 1d | Sitzungs-Cookie aus fremdem Zusammenhang ablehnen (`auth.py`) | GET mit gültigem Cookie und `Origin: null` bzw. `Sec-Fetch-Site: cross-site` → 401, auch mit `navigate` und `Sec-Fetch-Dest: iframe`; mit `document` → 200; Bearer mit `cross-site` → 200; Rückleitung der Anmeldung geht weiter |
| 1d | Zustimmung zu `commitments:read` unter **Profil › Plugins**, auch ohne Seite | Plugin nur mit Dienst: Person stimmt zu, danach liefert `consent.granted` wahr |
| 1d | Handler von `identity.token` ruft `ui.dialog()` erst vor der Zustimmung | drei Aufrufe zugleich → ein Dialog, drei gleiche Tokens. Der Host bricht nach 15 s ab, mit offenem Dialog nach 10 min (`timeout`); die App schließt den Dialog dann |
| 1d | ohne Identität nichts zur Person speichern | alle Tabellen mit `member_id` samt `session` vor und nach `/access`, Öffnen und Benutzen **mit ganzem Inhalt** vergleichen: keine neue und keine geänderte Zeile |
| 1d | Zugang ohne Person | zwei Personen im selben Fenster bekommen dieselben Bytes, Inhalt genau `aud` und `exp`; die Antwort von `/access` hat genau die Felder `token` und `expires_at`; App-gesperrt → abgelehnt; kein Audit-Eintrag; `session.last_used_at` und `expires_at` unverändert; andere API-Endpunkte und PowerSync lehnen ihn ab |
| 1d | `GET /{slug}/public` nur mit Zugang | ohne, abgelaufen, für ein anderes Plugin → 401; nach dem Öffentlichschalten ohne Zugang → 200 |
| 1d | `context.target` aus `?ziel=`, `context.settings` nur mit `page: true` | Geheimnis und nicht freigegebene Einstellung kommen nie an |
| 1c | knapp gültiger Datensatz mit `sync: true` | `422 invalid_record` statt 500 |
| 1c | Anonymisierung und Export | Zeilen beider Tabellen mit `author_id` oder `owner_type = 'member'` der Person sind weg; eigene stehen im Export, fremde nicht |
| 1c | `author_id` erreicht kein fremdes Gerät | Contract-Test: Spalte in keinem Stream an andere |
| 1c | Rechte der Sammlung gelten in der RLS, nicht nur im Endpunkt | `cf_api` als Person ohne Leserecht sieht direkt in `plugin_record` nichts; Schreiben mit alter `version` → 409 |

### 9.2 Welle 2

| Strang | Aufgabe | Test |
|---|---|---|
| 2a | Zusagen nur mit Hintergrund-Zustimmung, in `GET /commitments` und `CommitmentChanged` | widerrufen → nächster Abruf ohne die Person |
| 2a | wartende Webhooks vor dem Senden neu prüfen | Liste nach dem Anlegen einschränken, dann zustellen → `cancelled`, nichts gesendet |
| 2a | eingeschränkte Liste: kein `CommitmentChanged` für Plugins mit Manifest; Dienstkonten unverändert | je ein Abo, nur das Dienstkonto bekommt eine Zustellung |
| 2a | `WaitlistPromoted` als `waitlist` → `going` | Absage lässt jemanden nachrücken → zwei Meldungen |
| 2a | `notify:roles` ohne Identität; `url` nach `APP_PATH` | Kummerkasten erreicht seine Rolle, Antwort und Fehler nennen keine Person und keine Anzahl; `/.//example.org` → 422 |
| 2b | `run_for_plugin`, Übersetzung je Command | UUIDv4 und zu alter Schlüssel abgelehnt; `/commands` lehnt den abgeleiteten Schlüssel weiter ab; Antwort und Wiederholung von `occurrence.set_responsibles` ohne Mitglieds-IDs |
| 2c | Sitzung für alle Seiten des Plugins; anonyme Übergabe mit Zugang | Wechsel der Seite ohne neuen Code; ohne Identität kein `POST` und kein Cookie in Anfragen der Host-Seite; Zugang fehlt danach in der Adresszeile; nach Ablauf bleibt der Text stehen |
| 2e | Dienst-Vorlage für anonyme Plugins | ohne Zugang, abgelaufen, mit falschem `aud` und mit einem Plugin-Token → 401; Anleitung nennt die Grenze zu Zugriffsprotokollen |
| 2d | 3xx des Dienstes sperren, Cookie und `X-Forwarded-For` entfernen | Testdienst antwortet 302 auf `/api/…` und auf den Nachbarn → 502, dort kommt nichts an |
| 2d | übriger Dienstweg in beiden Caddyfiles | Navigation → 403; `OPTIONS` → 204 mit CORS; `Set-Cookie` und unbekannte Kopfzeilen des Dienstes kommen nicht an, die `sandbox`-CSP immer |
| 2d | nur Port 443, kein SMTP | Verbindung zu `<host>:587` abgelehnt; Rezept nennt die Grenze |

### 9.3 Statistik (3c)

Die Form steht in `protocol.ts` (`stats.series`). Regeln für den Server:

- **Nur ganze, abgeschlossene Zeiträume** in der Zeitzone des Vereins, `from` und `to` in der Form von `period` (`2026-10`, `2026-Q4`, `2026`). Passt die Form nicht oder läuft der
  Zeitraum noch: 422. Tägliches Abfragen eines laufenden Monats zeigte sonst einzelne Personen als Differenz.
  Die Seite der Trainingsstatistik sagt, dass der laufende Zeitraum fehlt und bis wann die Zahlen reichen.
- **Fünf-Personen-Grenze je Serie, Kalendermonat und Wert.** Quartal, Jahr und `totals` sind Summen der veröffentlichten Monatswerte je Serie: Was dort fehlt, fehlt auch hier. Sonst ergäbe
  Quartal minus zwei Monate den verdeckten dritten. Wochen gibt es nicht, sie gehen in Monaten nicht auf. Quoten in Zehnerstufen; `null`, wenn Zähler oder Rest unter fünf Personen liegt.
  Quoten und Mediane größerer Zeiträume rechnet der Server nur über die Monate, deren Werte er veröffentlicht.
- `people` zählt verschiedene Personen und lässt sich nicht addieren; dafür gibt es `totals`. Gezählt wird nur über veröffentlichte Monate, und **jeder** Wert ist auf Fünfer abgerundet. Genau
  angegeben zeigte Quartal minus Monat, dass eine einzelne Person nur einmal da war.
- `members`: heutige Zahl der gelisteten Mitglieder im Verein oder in `rudel_id`. `occupancy` nur über Termine mit Platzgrenze. `lead_*`: Median in ganzen Tagen.
- `omitted` zählt Termine, deren Zahlen wegen der Grenze fehlen, `restricted` die mit eingeschränkter Teilnehmerliste. Private Termine kommen in keiner Zahl vor, auch nicht als ausgelassen.
- `WaitlistPromoted` zählt als Zusage. **Anonymisierte** auslassen: `domain_event` behält ihre `member_id`, `stats_subject()` darf für sie keine neue Kennung anlegen.
- **Namen (offen):** Kommt ein Recht dafür, verlangt es zusätzlich `stats:pseudonymous` und füllt nur das schon vorgesehene Feld `name` in `stats.commitments`; `person` bleibt `stats_subject`. Weder
  Tabelle noch Brücke ändern sich. Bis zur Entscheidung fehlt das Feld immer.

Tests: Quartal minus Monate ergibt den verdeckten Monat nicht, Jahr minus Quartale ebenso wenig; eine Person, die nur in einem Monat kam, ändert `people` im Quartal nicht erkennbar (11 und 12 ergeben beide 10); `totals` minus Zeilen ergibt die verdeckte Serie nicht; ein laufender Monat → 422; Nachgerückte zählen; Anonymisierte erzeugen
keine Zeile in `plugin_subject`; der Vorstand sieht alle Auswertungen des Referenz-Plugins nur mit `stats:read`.
