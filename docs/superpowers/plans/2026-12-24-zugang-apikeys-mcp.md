# 0.9: Freigabe, API-Keys, MCP – Plan und Schnittstellen

**Ziel:** Der Verein legt fest, wer Plugins, persönliche Keys und MCP nutzen darf; Programme und Assistenten handeln als die Person.

**Spec:** [Entwurf](../specs/2026-12-24-zugang-apikeys-mcp-design.md) (freigegeben). Bei Widerspruch gilt der Entwurf.

## Verbindlich für alle Pakete

- Rechteprüfung nur auf dem Server, bei **jeder** Anfrage; die App blendet nur aus.
- Private Gruppen und Termine kommen in keiner Antwort und keinem Ziel vor.
- Neue DEFINER-Funktionen: `SET search_path = public, pg_temp`, `REVOKE … FROM PUBLIC, cf_api, cf_worker`, Eintrag in `API_MAY_EXECUTE`.
- Neue Tabellen mit `member_id` in `lifecycle.OWN_ROWS` und `build_export` (ohne Hash). Keine der neuen Tabellen geht in den Sync.
- Texte in beiden Katalogen, Fehler als `Problem`. Nutzersichtbares ins CHANGELOG unter „Unveröffentlicht“.
- Migrationen linear gekettet: `0054` → `0063` (Videos, #28) → `0055` Z0 → `0056` Z1 → `0057` K2 → `0062` M2 → `0068` Serien (`0058` bis `0061` sind vergeben
  und liegen in der Kette vor `0054`). Teil 2 der Plugins nimmt `0064` und folgende und hängt sich dahinter.
- Vor jedem Abschluss: ruff, `pnpm typecheck`, `pnpm -r test`, betroffene Servertests; pytest und E2E nie gleichzeitig.

## Schnittstellen

```sql
-- 0055 (Z0)
CREATE TABLE access_grant (
  id uuid PRIMARY KEY,
  target text NOT NULL CHECK (target IN ('plugin','personal:read','personal:write','personal:people','personal:publish')),
  plugin_id uuid REFERENCES plugin(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('everyone','club_admins','club_role','rudel','member')),
  club_role uuid REFERENCES club_role(id) ON DELETE CASCADE,
  rudel_id uuid REFERENCES rudel(id) ON DELETE CASCADE,
  member_id uuid REFERENCES member(id) ON DELETE CASCADE,
  CHECK ((target = 'plugin') = (plugin_id IS NOT NULL)));
cf_may_use(p_target text, p_plugin uuid, p_member uuid) RETURNS boolean   -- cf_api, cf_worker
```

```python
# server/clubforge/access.py
class Access(BaseModel): everyone: bool; club_admins: bool; club_roles: list[UUID]; rudel_ids: list[UUID]; member_ids: list[UUID]
def read(conn, target: str, plugin: UUID | None = None) -> Access
def write(conn, actor: UUID, target: str, access: Access, plugin: UUID | None = None) -> None   # Audit access.set
def may_use(conn, target: str, member: UUID, plugin: UUID | None = None) -> bool

# server/clubforge/personal/principal.py
@dataclass(frozen=True)
class Personal: member_id: UUID; rights: frozenset[str]; via: Literal["key","oauth"]; credential_id: UUID; label: str
CurrentPersonal  # Dependency für /api/v1/personal und /mcp; rights = Zugang ∩ Freigabe

# server/clubforge/personal/operations.py
@dataclass(frozen=True)
class Operation: name: str; right: str; input: type[BaseModel]; output: type[BaseModel]; text: Label; run: Callable; preview: Callable | None
OPERATIONS: dict[str, Operation]
```

`apps/mobile/src/ui/access-picker.tsx`: `<AccessPicker value onChange testID />`, von Plugins und `personal:*` benutzt.

## Pakete

### Z0 – Freigabe (zuerst, allein)

- [ ] Test `test_access.py`: jede Art von Eintrag; Rolle entzogen, Gruppe privat oder archiviert, App-Sperre, gelöschtes App-Konto → `may_use` falsch; keine Zeile → falsch;
  Nicht-Admin schreibt → 403; private Gruppe wählen → 422; Audit mit Stand vorher und nachher.
- [ ] Migration `0055` mit Tabelle, Funktion, Policies; bestehende Plugins bekommen `everyone`. Downgrade.
- [ ] `access.py`; `club_role.delete` nennt betroffene Plugins in der Antwort.
- [ ] `AccessPicker` mit Vitest für die Zusammenfassung („Vereins-Admins, Sportwart“).

### Z1 – Plugins (nach Z0)

- [ ] Tests: ohne Freigabe fehlt das Plugin in der Liste und **jeder** Endpunkt unter `/api/v1/plugins/{slug}/` antwortet 404 (Routen aus der App aufzählen, nicht von Hand);
  `cfp_`-Sitzung endet; `ext.submit` und `ext.action` 403 und kein Datensatz; Rollen und Benachrichtigungen ohne Wirkung; `identity: none` in `/access`; `public` mit
  Beschränkung → 422.
- [ ] Migration `0056` für die geänderten SQL-Funktionen, mit Downgrade.
- [ ] Prüfung an den gemeinsamen Stellen: `session.current_plugin_user`, `bridge.access`, `api.installed`, in SQL `cf_plugin_member_roles`, `cf_plugin_session`,
  `cf_plugin_may`, `cf_ext_submit` (Körper aus 0052–0054 übernehmen, nur die Bedingung ergänzen).
- [ ] `access` in `ApproveIn` und `PatchIn`, Verwaltung und Installationsdialog, Hinweis bei `sync: true` und bei unter zehn Personen.
- [ ] Vereinsrolle löschen: Abfrage vor dem Löschen (nur Vereins-Admins, `access.plugins_of_role`), der Dialog nennt die betroffenen Plugins. `access_grant`
  liegt nicht im Sync; die Antwort von `club_role.delete` (Z0) kommt dafür zu spät.
- [ ] `pages` nach `visible_to` filtern; `/open` und `/token` mit Seite prüfen.
- [ ] E2E: Sportwart sieht das Plugin, ein anderes Mitglied nicht, auch nicht über den Link.

### K1 – Funktionen, Lesen (nach Z0)

- [ ] Tests je Funktion gegen `Visibility` aus `authz.py`; private Gruppe nirgends; `my_agenda.hidden_private` stimmt; eingeschränkte Teilnehmerliste bleibt eingeschränkt.
- [ ] `operations.py`, Router `/api/v1/personal/{name}`, OpenAPI und Doku-Tabelle daraus erzeugt (Test hält sie gleich).

### K2 – Keys (nach Z0)

- [ ] Tests: Key gilt nur unter `/api/v1/personal` und `/mcp`, an **allen** übrigen Routen 401; Ablauf, Widerruf, Sperre; Grenzen (60/min, 10 Keys); Anmeldung älter als 10 Minuten
  → 403 `login_required`; Hash nie in Antwort, Log oder Export.
- [ ] Migration `0057` `personal_key`, Modul `personal_api` in `MODULES` und `DEFAULT_OFF` (Server und core).
- [ ] Ich › Zugriff für Programme; Verwaltung mit den vier Rechten; Mail bei neuem Key.

### K3 – Schreiben (nach K1 und K2)

- [ ] Tests: gleicher Schlüssel → eine Änderung; Vorschau ändert nichts, Code gilt 5 Minuten, einmal und nur für dieselbe Eingabe; Schreibsperre; Person ohne Recht; Modul
  Neuigkeiten aus; `publish_news` ohne `publish` → 403, nie „Wichtig“.
- [ ] Schreiben über `commands.run`, Herkunft im Ereignis und im Audit.

### M1 – MCP mit Keys (nach K2, Schreiben kommt mit K3 dazu)

- [ ] Tests: `initialize` (2025-11-25) und zustandslos (2026-07-28), `tools/list` nur mit eigenen Rechten, falscher `Origin` 403, unbekannte Version 400, Fehler als
  Werkzeug-Ergebnis mit Klartext.
- [ ] `POST /mcp` in der API, Route in beiden Caddyfiles, Service Worker lässt `/mcp` durch. Erst prüfen, ob das offizielle Python-SDK (mindestens 7 Tage alt) beide Fassungen
  zustandslos kann; sonst die drei Methoden selbst.
- [ ] Probe mit Claude Code gegen `rcb`.

### M2 – OAuth (nach M1)

- [x] Tests: Metadaten, PKCE Pflicht, fremde `resource`, fremder Client-Host, Rückleitung nur exakt aus dem Client-Dokument, SSRF beim Holen, Erneuerungstoken doppelt → Verbindung
  beendet, Zustimmung nicht einbettbar und mit CSRF-Schutz.
- [x] Migration `0062`, `/api/v1/oauth/authorize`, `/api/v1/oauth/token` (unter `/api/`, weil ältere Service Worker nur das durchlassen), `/.well-known/…`,
  Zustimmungsseite, Liste erlaubter Assistenten.
- [ ] Probe mit Claude im Browser gegen `rcb` (öffentlich erreichbar).

### D – Abschluss

- [ ] `docs/integrationen.md`, neue Seite für Mitglieder, Datenschutz-Textvorschlag, AGENTS.md.
- [ ] Sicherheitsprüfung von Z1, K2, M2 durch jemanden, der sie nicht geschrieben hat. Danach pytest und E2E vollständig.

## Worauf zu achten ist

1. Rolle entzogen, während eine Seite offen ist: nächste Anfrage 404 mit verständlichem Hinweis, keine Endlosschleife.
2. `ext.submit` liegt offline, inzwischen fehlt die Freigabe: Ablehnung sichtbar, Entwurf kommt zurück (wie bei anderen Ablehnungen).
3. Vereins-Admin sperrt sich selbst aus: Plugin bleibt in der Verwaltung bedienbar.
4. Zeitangaben vom Assistenten ohne Zeitzone: als Vereinszeit lesen und in der Vorschau ausschreiben.
5. Serien: `respond_to_event` und `update_event` nennen immer, ob ein Einzeltermin oder die Serie gemeint ist.
