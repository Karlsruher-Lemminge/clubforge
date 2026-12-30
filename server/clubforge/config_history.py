"""Verlauf der Einstellungen: täglicher Stand, Vergleich, Zurücknehmen und verschlüsselte Kopie (Migration 0119).

- `SECTIONS` nennt, was zu den Einstellungen zählt. Personen stehen darin nur als ID, private Gruppen ohne Namen,
  Geheimnisse nur als „gesetzt“ mit Prüfmarke. `tests/test_config_history.py` verlangt für jede Tabelle eine Zuordnung.
- Der Worker hält nachts ab 3 Uhr den Stand fest, aber nur, wenn er sich geändert hat. Verglichen wird beim Lesen.
- Zurücknehmen läuft über die vorhandenen Commands: gleiche Prüfung, eigener Eintrag im Audit-Log. Der Server verlangt
  den Bestätigungswert der Vorschau; hat sich der Stand seitdem geändert, gilt er nicht mehr.
- Die Kopie verschlüsselt das Programm `age` für öffentliche Schlüssel des Vereins. Lesen kann sie der Server nicht.
"""

import hashlib
import hmac
import json
import logging
import re
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Connection, text

from . import audit, club_admin, club_config, drive, google_account, google_groups, rudel, storage
from .auth import CurrentPrincipal
from .config import SERVER_VERSION, backup_s3, backup_s3_on, settings
from .db import engine, tx
from .errors import Problem, phrase
from .google_account import Refused
from .ids import uuid7
from .maintenance import TZ
from .outbox import emit

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/admin/config-history")

HOUR = 3  # nachts, Ortszeit
KEEP = timedelta(days=730)
# Das Audit-Log trägt den Beginn der Transaktion: Was beim Festhalten gerade gespeichert wurde, zählt erst zum nächsten
# Stand, sein Eintrag liegt aber davor
SLACK = timedelta(minutes=5)
FAILING = timedelta(days=2)  # so lange darf die Ablage scheitern, bevor die Vereins-Admins einen Hinweis bekommen
PER_RUN = 20
MAX_LISTED = 1000


# ---------------------------------------------------------------- Was zu den Einstellungen zählt


@dataclass(frozen=True)
class Section:
    sql: str  # `_key` und je Feld eine Spalte
    name: tuple[str, ...] = ("name",)
    # Ziel im Audit-Log, wenn jede Änderung dort steht; sonst sagt der Verlauf nichts dazu
    logged: str | None = None


def _mark(col: str) -> str:
    """Geheimnis als {"set", "mark"}: Der Vergleich erkennt eine Änderung, zurückrechnen lässt sich nichts."""
    return f"""CASE WHEN {col} IS NULL THEN jsonb_build_object('set', false) ELSE jsonb_build_object('set', true,
               'mark', left(encode(sha256(convert_to({col}, 'UTF8')), 'hex'), 8)) END"""


SECTIONS: dict[str, Section] = {
    "settings": Section("SELECT key AS _key, value FROM club_setting", (), "club_setting"),
    "roles": Section("""SELECT id AS _key, name, description, show_in_profile, show_as_contact, may_send_important, sort
                        FROM club_role""", logged="club_role"),
    "departments": Section("SELECT id AS _key, name, sort, easyverein_key FROM department"),
    # Private Gruppen kennt auch ein Vereins-Admin nur als Mitglied, deshalb ohne Namen und Angaben
    "groups": Section("""
        SELECT id AS _key, visibility, archived_at IS NOT NULL AS archived, kind,
               CASE WHEN visibility <> 'private' THEN name END AS name,
               CASE WHEN visibility <> 'private' THEN description END AS description,
               CASE WHEN visibility <> 'private' THEN color END AS color,
               CASE WHEN visibility <> 'private' THEN icon END AS icon,
               CASE WHEN visibility <> 'private' THEN department_id END AS department_id, preview_events FROM rudel"""),
    "group_rights": Section("""
        SELECT concat_ws('/', rudel_id, capability, subject_type, subject_id) AS _key, rudel_id, capability,
               subject_type, CASE WHEN subject_type = 'role' THEN subject_id END AS club_role,
               CASE WHEN subject_type = 'member' THEN subject_id END AS member_id FROM rudel_capability_grant""",
                            ("rudel_id", "capability")),
    "google_groups": Section("""
        SELECT id AS _key, enabled, domain, to_jsonb(hidden) AS hidden, client_email, """
                             + _mark("service_account_enc") + """ AS service_account FROM google_groups_config""", (),
                             "google_groups_config"),
    "google_group_map": Section("""
        SELECT concat_ws('/', google_email, coalesce(rudel_id, club_role_id)) AS _key, google_email, rudel_id,
               club_role_id FROM google_group_map""", ("google_email", "rudel_id", "club_role_id"), "google_group_map"),
    "auth_providers": Section("""
        SELECT id AS _key, type, template, label, icon, issuer, client_id, scopes, extra_params, link_by_email,
               to_jsonb(allowed_domains) AS allowed_domains, required_claims, settings, enabled, position, """
                              + _mark("client_secret_enc") + " AS client_secret FROM auth_provider", ("label",),
                              "auth_provider"),
    # Der Zugang erneuert sich bei manchen Quellen selbst; gesetzt hat ihn jemand nur zu `secret_set_at`
    "member_source": Section("""
        SELECT id AS _key, kind, enabled, config, CASE WHEN secret_enc IS NULL THEN jsonb_build_object('set', false)
          ELSE jsonb_build_object('set', true, 'mark', secret_set_at::text) END AS secret FROM member_source""",
                             ("kind",)),
    "access": Section("""
        SELECT concat_ws('/', target, coalesce(plugin_id, app_id, app_role_id), subject_type,
                         coalesce(club_role, rudel_id, member_id)) AS _key,
               target, plugin_id, app_id, app_role_id, subject_type, club_role, rudel_id, member_id
        FROM access_grant""", ("target", "plugin_id", "app_id", "app_role_id")),
    "plugins": Section("""
        SELECT p.id AS _key, coalesce(v.manifest, w.manifest)->'name'->>'de' AS name, p.slug,
               CASE WHEN p.status = 'removing' THEN 'disabled' ELSE p.status END AS status, v.version,
               to_jsonb(p.scopes) AS scopes, to_jsonb(p.connect_hosts) AS connect_hosts, p.service_url, p.public,
               p.groups_bound, p.show_entries, p.update_check, p.assistant, p.public_forms,
               p.private_group AS rudel_id
        FROM plugin p LEFT JOIN plugin_version v ON v.id = p.active_version
        LEFT JOIN plugin_version w ON w.id = p.pending_version"""),
    "plugin_settings": Section("""
        SELECT concat_ws('/', plugin_id, key) AS _key, plugin_id, key, value,
               CASE WHEN secret_enc IS NOT NULL THEN """ + _mark("secret_enc") + """ END AS secret
        FROM plugin_setting""", ("plugin_id", "key")),
    "plugin_groups": Section("""SELECT concat_ws('/', plugin_id, rudel_id) AS _key, plugin_id, rudel_id
                                FROM plugin_group""", ("plugin_id", "rudel_id")),
    "plugin_roles": Section("""SELECT concat_ws('/', plugin_id, role, coalesce(club_role, member_id)) AS _key,
                                      plugin_id, role, club_role, member_id FROM plugin_role""", ("plugin_id", "role")),
    "places": Section("SELECT id AS _key, name, address, lat, lon, archived_at IS NOT NULL AS archived FROM place",
                      logged="place"),
    "screens": Section("SELECT id AS _key, name, to_jsonb(rudel_ids) AS rudel_ids, days, show_location, show_news, "
                       + _mark("token_hash") + " AS link FROM screen", logged="screen"),
    "web_calendars": Section("""
        SELECT id AS _key, name, active, to_jsonb(rudel_ids) AS rudel_ids, groups_only, days, show_location, theme,
               to_jsonb(domains) AS domains, """ + _mark("token_hash") + " AS link FROM web_calendar",
                             logged="web_calendar"),
    "gcal": Section("""SELECT id AS _key, enabled, client_email, default_calendar_id, meeting_links, """
                    + _mark("service_account_enc") + " AS service_account FROM gcal_config", ()),
    "gcal_targets": Section("SELECT id AS _key, department_id, rudel_id, calendar_id FROM gcal_target",
                            ("department_id", "rudel_id")),
    "meet": Section("SELECT id AS _key, true AS connected FROM meet_account", ()),
    "drive": Section("SELECT id AS _key, true AS connected FROM drive_account", ()),
    "drive_targets": Section("""SELECT concat_ws('/', plugin_id, kind) AS _key, plugin_id, kind, folder_id, folder_name,
                                       subfolder FROM document_target""", ("plugin_id", "kind")),
    "group_folders": Section("SELECT rudel_id AS _key, rudel_id, folder_id, folder_name FROM rudel_folder",
                             ("rudel_id",)),
    "service_accounts": Section("""SELECT id AS _key, name, to_jsonb(scopes) AS scopes, rudel_id,
                                          disabled_at IS NOT NULL AS disabled FROM service_account"""),
    # Die Adresse kann selbst ein Geheimnis tragen (…/hooks/<Token>): nur der Server, der Rest als Prüfmarke
    "webhooks": Section("""SELECT id AS _key, account_id, url AS _url, """ + _mark("url") + """ AS address, """
                        + _mark("secret_enc") + """ AS secret, to_jsonb(event_types) AS event_types,
                               disabled_at IS NOT NULL AS disabled FROM webhook_subscription""", ("host",)),
    "apps": Section("""
        SELECT id AS _key, client_id, name, description, icon, start_url, to_jsonb(redirect_uris) AS redirect_uris,
               to_jsonb(post_logout_redirect_uris) AS post_logout_redirect_uris, backchannel_logout_uri, require_pkce,
               to_jsonb(claims) AS claims, unconfirmed_email, enabled, to_jsonb(api_rights) AS api_rights, """
                    + _mark("secret_hash") + " AS client_secret FROM oidc_app WHERE deleted_at IS NULL",
                    logged="oidc_app"),
    "app_roles": Section("""SELECT r.id AS _key, r.app_id, r.key, r.label FROM oidc_app_role r
                            JOIN oidc_app a ON a.id = r.app_id AND a.deleted_at IS NULL""", ("app_id", "label"),
                         "oidc_app"),
    "rules": Section("""SELECT 'rules' AS _key, version, body, contact FROM club_rules
                        ORDER BY version DESC LIMIT 1""", ()),
    "word_filter": Section("SELECT id AS _key, enabled, extra, disabled FROM word_filter", (), "word_filter"),
}

# Verweise auf andere Abschnitte; Personen stehen nur in `member`
REFS = {"rudel_id": "groups", "rudel_ids": "groups", "club_role": "roles", "club_role_id": "roles",
        "department_id": "departments", "plugin_id": "plugins", "app_id": "apps", "app_role_id": "app_roles",
        "account_id": "service_accounts", "member_id": "member"}

# Zurücknehmen lässt sich, was ein vorhandenes Command genauso setzen könnte
ROLE_FIELDS = ("name", "description", "show_in_profile", "show_as_contact", "may_send_important")
GROUP_FIELDS = ("name", "description", "color", "icon", "visibility", "department_id", "preview_events")
PLACE_FIELDS = ("name", "address", "lat", "lon")
FIELDS = {"roles": ROLE_FIELDS, "departments": ("name",), "groups": GROUP_FIELDS, "places": (*PLACE_FIELDS, "archived")}
SIGN_IN = ("auth_providers", "apps", "app_roles")  # daran hängt, wer hineinkommt: nie automatisch zurück

State = dict[str, dict[str, dict]]


def _section(conn: Connection, name: str) -> dict[str, dict]:
    out = {}
    for r in conn.execute(text(SECTIONS[name].sql)).mappings():
        row = dict(r)
        key = str(row.pop("_key"))
        if name == "settings":
            row = row["value"]
        if "_url" in row:
            row["host"] = urlsplit(row.pop("_url")).hostname
        out[key] = json.loads(json.dumps(row, default=str))
    return out


def collect(conn: Connection) -> State:
    """Stand aller Einstellungen. Nur im Worker: Die API sieht unter RLS nicht alles."""
    return {name: _section(conn, name) for name in SECTIONS}


def dump(state: State) -> str:
    """Gleicher Stand, gleicher Text; sonst wäre jeder Tag eine Änderung"""
    return json.dumps(state, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


# ---------------------------------------------------------------- Vergleich


@dataclass
class Change:
    section: str
    key: str
    kind: Literal["added", "removed", "changed"]
    before: dict
    after: dict
    fields: list[str]


def compare(old: State, new: State) -> list[Change]:
    out = []
    for section in SECTIONS:
        a, b = old.get(section), new.get(section)
        if a is None or b is None:
            continue  # den Abschnitt kannte eine der Fassungen noch nicht: keine Änderung des Vereins
        for key in sorted({*a, *b}):
            x, y = a.get(key), b.get(key)
            if x == y:
                continue
            kind = "changed" if section == "settings" or (x is not None and y is not None) else \
                "added" if x is None else "removed"
            x, y = x or {}, y or {}
            if kind != "changed":
                fields = [f for f, v in (y if kind == "added" else x).items() if v is not None]
            else:
                # neue Spalten einer neuen Fassung sind keine Änderung; bei Einstellungen heißt „fehlt“ dagegen Standard
                fields = [f for f in sorted({*x, *y}) if x.get(f) != y.get(f)
                          and (section == "settings" or (f in x and f in y))]
                if section == "groups" and "private" in (x.get("visibility"), y.get("visibility")):
                    fields = [f for f in fields if f in ("visibility", "archived")]
            if fields:
                out.append(Change(section, key, kind, x, y, fields))
    return out


def _entry(conn: Connection, c: Change, since: datetime, until: datetime) -> Any:
    """Letzter Eintrag im Audit-Log zu dieser Änderung. Die Kennung fehlt dort bei Reihenfolgen, Anmeldewegen und
    Rollen von Apps; dann zählt jeder Eintrag zu dieser Art."""
    target = SECTIONS[c.section].logged
    since, until = since - SLACK, until + SLACK
    if c.section == "settings":
        ident: Any = club_config.setting_id(c.key)
    elif c.section == "google_group_map":
        return conn.execute(text("""SELECT a.at, a.actor_id FROM audit_log a WHERE a.target_type = :t AND a.at > :s
                                    AND a.at <= :u AND :e IN (a.before->>'google_email', a.after->>'google_email')
                                    ORDER BY a.at DESC LIMIT 1"""),
                            {"t": target, "s": since, "u": until,
                             "e": (c.after or c.before)["google_email"]}).one_or_none()
    elif c.section in ("auth_providers", "app_roles"):
        ident = None
    else:
        ident = UUID(c.key)
    return conn.execute(text("""SELECT at, actor_id FROM audit_log WHERE target_type = :t AND at > :s AND at <= :u
                                AND (CAST(:i AS uuid) IS NULL OR target_id IS NULL OR target_id = :i)
                                ORDER BY target_id IS NULL, at DESC LIMIT 1"""),
                        {"t": target, "s": since, "u": until, "i": ident}).one_or_none()


def _judged(c: Change) -> bool:
    """Darf „ohne Eintrag“ dabeistehen? Mit einer gelöschten Rolle gehen ihre Zuordnungen ohne eigenen Eintrag."""
    return SECTIONS[c.section].logged is not None and not (c.kind == "removed" and c.section in
                                                          ("google_group_map", "app_roles"))


# ---------------------------------------------------------------- Festhalten (Worker)


def last_night(now: datetime) -> datetime:
    local = now.astimezone(TZ)
    due = local.replace(hour=HOUR, minute=0, second=0, microsecond=0)
    return due if local >= due else due - timedelta(days=1)


def snapshot_once(now: datetime | None = None) -> UUID | None:
    """Stand festhalten, wenn es Zeit ist oder jemand darum gebeten hat; Rückgabe nur bei einer neuen Fassung"""
    now = now or datetime.now(UTC)
    with engine.connect().execution_options(isolation_level="REPEATABLE READ") as conn, conn.begin():
        b = conn.execute(text("SELECT checked_at, requested_at FROM config_backup")).one()
        if b.requested_at is None and b.checked_at is not None and b.checked_at >= last_night(now):
            return None
        state = collect(conn)
        raw = dump(state)
        digest = hashlib.sha256(raw.encode()).hexdigest()
        old = conn.execute(text("SELECT at, digest, data FROM config_snapshot ORDER BY at DESC LIMIT 1")).one_or_none()
        new = None
        if old is None or old.digest != digest:
            changes = compare(old.data, state) if old else []
            unlogged = sum(_judged(c) and _entry(conn, c, old.at, now) is None for c in changes)
            # Nur eine neue Spalte, nichts geändert: Der Stand wird übernommen, im Verlauf steht er mit null Änderungen
            new = uuid7()
            conn.execute(text("""INSERT INTO config_snapshot (id, at, digest, data, changes, unlogged)
                                 VALUES (:i, :at, :d, cast(:data AS jsonb), :c, :u)"""),
                         {"i": new, "at": now, "d": digest, "data": raw, "u": unlogged,
                          "c": sum(len(c.fields) if c.kind == "changed" else 1 for c in changes)})
        conn.execute(text("""UPDATE config_backup SET checked_at = :n,
                                    requested_at = CASE WHEN requested_at = :r THEN NULL ELSE requested_at END"""),
                     {"n": now, "r": b.requested_at})
        conn.execute(text("""DELETE FROM config_snapshot WHERE at < :t
                               AND id <> (SELECT id FROM config_snapshot ORDER BY at DESC LIMIT 1)"""),
                     {"t": now - KEEP})
    return new


# ---------------------------------------------------------------- Verschlüsselte Kopie (Worker)

RECIPIENT = r"^age1[02-9ac-hj-np-z]{58}$"  # nur X25519: Schlüssel für Zusatzprogramme (age1yubikey1…) startet age nie
MIME = "application/octet-stream"
LAST_STORED = """SELECT id, stored_at, stored_name, stored_ref FROM config_snapshot WHERE stored_at >= :u
                 ORDER BY at DESC LIMIT 1"""


class CopyFailed(Exception):
    """Fester deutscher Satz (Englisch in locales/en/problems.json)"""


def encrypt(data: bytes, recipients: list[str]) -> bytes:
    if not recipients or not all(re.fullmatch(RECIPIENT, r) for r in recipients):
        raise CopyFailed("Der öffentliche Schlüssel ist ungültig")
    args = ["age", "--encrypt", *(x for r in recipients for x in ("--recipient", r))]
    try:
        p = subprocess.run(args, input=data, capture_output=True, timeout=30, env={"PATH": "/usr/bin:/bin"})
    except (OSError, subprocess.TimeoutExpired):
        raise CopyFailed("Das Programm zum Verschlüsseln läuft nicht") from None
    if p.returncode or not p.stdout:
        raise CopyFailed("Der öffentliche Schlüssel ist ungültig")
    return p.stdout


def document(row: Any) -> dict:
    """Inhalt der Datei, verschlüsselt in der Kopie und offen beim Herunterladen durch einen Vereins-Admin"""
    return {"format": 1, "clubforge": SERVER_VERSION, "at": row.at.isoformat(), "settings": row.data}


def filename(at: datetime) -> str:
    return f"clubforge-einstellungen-{at.astimezone(TZ):%Y-%m-%dT%H%M%S}.json"


def _file(row: Any) -> bytes:
    return (json.dumps(document(row), sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode()


class _Store:
    """Ablage der Kopie: `put` legt immer eine neue Datei an, `there` sagt, ob die letzte noch da ist"""

    def __init__(self, conf: Any, h: httpx.Client, account: Any) -> None:
        self.conf = conf
        self.drive = drive.Drive(h, account) if conf.target == "drive" else None
        self.s3 = storage.Client(backup_s3()) if conf.target == "s3" else None

    def put(self, snapshot: UUID, name: str, data: bytes) -> str:
        if self.drive:
            return self.drive.add(self.conf.folder_id, name, data, MIME, f"config:{snapshot}").file_id
        self.s3.put(name, data, MIME)
        return name

    def there(self, ref: str) -> bool:
        return self.drive._file(ref) is not None if self.drive else self.s3.exists(ref)

    def access(self) -> tuple[dict | None, bool | None]:
        if not self.drive:
            return None, None
        f = self.drive.folder(self.conf.folder_id)
        return self.drive.access(self.conf.folder_id), (f.get("capabilities") or {}).get("canTrashChildren")


def _account(conn: Connection) -> Any:
    return drive.account(conn) if club_config.modules(club_config.load(conn))["drive"] else None


def store_once(now: datetime | None = None) -> int:
    """Neue Fassungen verschlüsselt ablegen und einmal am Tag nachsehen, ob die letzte noch da ist"""
    now = now or datetime.now(UTC)
    with engine.connect() as conn:
        b = conn.execute(text("SELECT * FROM config_backup")).one()
        if b.target == "none" or (b.next_at is not None and b.next_at > now):
            return 0
        # Was vor der letzten Einstellung abgelegt wurde, liegt woanders oder für andere Schlüssel
        rows = conn.execute(text("""SELECT id, at, data FROM config_snapshot WHERE at >= :s
                                      AND (stored_at IS NULL OR stored_at < :u) ORDER BY at LIMIT :n"""),
                            {"s": b.since, "u": b.updated_at, "n": PER_RUN}).all()
        verify = b.verified_at is None or b.verified_at < now - timedelta(days=1)
        last = conn.execute(text(LAST_STORED), {"u": b.updated_at}).one_or_none()
        account = _account(conn)
    if not rows and not verify:
        return 0
    done, error = 0, None
    try:
        if b.target == "drive" and account is None:
            raise CopyFailed("Google Drive ist nicht verbunden")
        with drive.http() as h:
            store = _Store(b, h, account)
            if verify:
                access, can_delete = store.access()
                gone = last is not None and not store.there(last.stored_ref)
                with engine.begin() as conn:
                    conn.execute(text("""UPDATE config_backup SET verified_at = :n, access = cast(:a AS jsonb),
                                                can_delete = :d WHERE folder_id IS NOT DISTINCT FROM :f"""),
                                 {"n": now, "a": json.dumps(access) if access is not None else None, "d": can_delete,
                                  "f": b.folder_id})
                    if gone:  # im nächsten Lauf neu ablegen
                        conn.execute(text("""UPDATE config_snapshot SET stored_at = NULL, stored_name = NULL,
                                                    stored_ref = NULL WHERE id = :i"""), {"i": last.id})
            for r in rows:
                name = filename(r.at) + ".age"
                ref = store.put(r.id, name, encrypt(_file(r), list(b.recipients)))
                with engine.begin() as conn:
                    # Gilt inzwischen ein anderes Ziel, zählt diese Datei dort nicht
                    done += conn.execute(text("""
                        UPDATE config_snapshot SET stored_at = :n, stored_name = :name, stored_ref = :ref WHERE id = :i
                          AND EXISTS (SELECT 1 FROM config_backup WHERE updated_at = :u)"""),
                        {"n": now, "name": name, "ref": ref, "i": r.id, "u": b.updated_at}).rowcount
    except (CopyFailed, storage.StorageError) as e:
        error = str(e) if isinstance(e, CopyFailed) else "Der Speicher für Sicherungen nimmt die Datei nicht an"
    except Refused as e:
        error = drive.MESSAGES.get(e.code, "Google hat die Anfrage abgelehnt")
    except (httpx.HTTPError, ValueError, KeyError):
        error = "Der Ort für die Kopie antwortet nicht"
    if error:
        log.warning("Kopie der Einstellungen nicht abgelegt: %s", error)
    _result(b, error, now)
    return done


def _result(b: Any, error: str | None, now: datetime) -> None:
    with engine.begin() as conn:
        if error is None:
            conn.execute(text("""UPDATE config_backup SET error = NULL, failing_since = NULL, noticed_at = NULL,
                                        next_at = NULL WHERE updated_at = :u"""), {"u": b.updated_at})
            return
        r = conn.execute(text("""UPDATE config_backup SET error = :e, failing_since = coalesce(failing_since, :n),
                                        next_at = :x WHERE updated_at = :u RETURNING failing_since, noticed_at"""),
                         {"e": error, "n": now, "x": now + timedelta(minutes=30), "u": b.updated_at}).one_or_none()
        if r and r.noticed_at is None and r.failing_since <= now - FAILING:
            conn.execute(text("UPDATE config_backup SET noticed_at = :n"), {"n": now})
            emit(conn, "ConfigBackupFailing", "config_backup", uuid7(), None, {"since": r.failing_since.isoformat()})


def loop(stop: Callable[[], bool]) -> None:
    """Eigener Faden im Worker; die Sperre hält einen zweiten Worker (und in Tests den des Stacks) heraus."""
    while not stop():
        try:
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
                if lock.execute(text("SELECT pg_try_advisory_lock(hashtext('config_history'))")).scalar_one():
                    try:
                        snapshot_once()
                        store_once()
                    finally:
                        lock.execute(text("SELECT pg_advisory_unlock(hashtext('config_history'))"))
        except Exception:
            log.exception("Fehler beim Festhalten der Einstellungen")
        until = time.monotonic() + 5
        while not stop() and time.monotonic() < until:
            time.sleep(1)


# ---------------------------------------------------------------- Anzeige


def _name(state: State, people: dict[str, str], kind: str, i: str) -> str | None:
    if kind == "member":
        return people.get(i)
    row = state.get(kind, {}).get(i) or {}
    return row.get("label") if kind == "app_roles" else row.get("name")


def _shown(field: str, value: Any, named: Callable[[str, str], str | None]) -> Any:
    """IDs als Name, Geheimnisse ohne Prüfmarke"""
    if isinstance(value, dict) and isinstance(value.get("set"), bool):
        return {"secret": value["set"]}
    kind = REFS.get(field)
    if kind and isinstance(value, str):
        return {"ref": kind, "name": named(kind, value)}
    if kind and isinstance(value, list):
        return [{"ref": kind, "name": named(kind, x)} for x in value]
    return value


def _people(conn: Connection, changes: list[Change]) -> dict[str, str]:
    ids = {v for c in changes for side in (c.before, c.after) if (v := side.get("member_id"))}
    return {str(r.id): r.display_name for r in conn.execute(
        text("SELECT id, display_name FROM member WHERE id = ANY(CAST(:i AS uuid[]))"), {"i": sorted(ids)})}


def revertable(c: Change, field: str | None) -> str:
    """`yes` oder warum nicht: `sign_in`, `secret`, `manual` (dort ändern, wo die Einstellung steht)"""
    if c.section in SIGN_IN or (c.section == "settings" and c.key == "sign_in"):
        return "sign_in"
    if field and any(isinstance(v, dict) and isinstance(v.get("set"), bool)
                     for v in (c.before.get(field), c.after.get(field))):
        return "secret"
    if c.section == "settings":
        return "yes"
    if c.kind == "changed":
        if c.section == "groups" and "private" in (c.before.get("visibility"), c.after.get("visibility")):
            return "manual"
        return "yes" if field in FIELDS.get(c.section, ()) else "manual"
    if c.section == "google_group_map" or (c.section, c.kind) in {("roles", "removed"), ("places", "removed"),
                                                                  ("places", "added")}:
        return "yes"
    return "manual"


def _admin(conn: Connection, member: UUID) -> None:
    google_account.require_admin(conn, member)


def _pair(conn: Connection, snapshot: UUID) -> tuple[Any, Any]:
    new = conn.execute(text("SELECT * FROM config_snapshot WHERE id = :i"), {"i": snapshot}).one_or_none()
    if new is None:
        raise Problem(404, "not_found", "Diesen Stand gibt es nicht mehr")
    old = conn.execute(text("SELECT * FROM config_snapshot WHERE at < :a ORDER BY at DESC LIMIT 1"),
                       {"a": new.at}).one_or_none()
    return old, new


def _backup(conn: Connection) -> dict:
    b = conn.execute(text("SELECT * FROM config_backup")).one()
    last = conn.execute(text(LAST_STORED), {"u": b.updated_at}).one_or_none()
    return {"target": b.target, "recipients": list(b.recipients), "folder_id": b.folder_id,
            "folder_name": b.folder_name, "access": b.access, "can_delete": b.can_delete,
            "error": phrase(b.error) if b.error else None, "failing_since": b.failing_since, "checked_at": b.checked_at,
            "pending": b.requested_at is not None, "stored_at": last.stored_at if last else None,
            "stored_name": last.stored_name if last else None, "s3": backup_s3_on(),
            "drive": _account(conn) is not None}


@router.get("")
def overview(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        rows = conn.execute(text("""SELECT id, at, changes, unlogged, stored_at FROM config_snapshot
                                    ORDER BY at DESC LIMIT :n"""), {"n": MAX_LISTED}).mappings().all()
        first = conn.execute(text("SELECT id FROM config_snapshot ORDER BY at LIMIT 1")).scalar()
        # Fassungen ohne Änderung (neue Version von clubforge) bleiben im Verlauf unsichtbar, die neueste gibt es immer
        shown = [dict(r) | {"first": r["id"] == first} for r in rows if r["changes"] or r["id"] == first]
        return {"snapshots": shown, "latest": rows[0]["id"] if rows else None, "backup": _backup(conn)}


@router.post("/now", status_code=202)
def now(p: CurrentPrincipal) -> dict:
    """Stand gleich festhalten. Das macht der Worker, weil die API unter RLS nicht alles sieht."""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        _ask_worker(conn)
    return {"queued": True}


def _ask_worker(conn: Connection) -> None:
    conn.execute(text("UPDATE config_backup SET requested_at = clock_timestamp()"))


class CopyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target: Literal["none", "drive", "s3"]
    recipients: list[Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]] = Field(
        default_factory=list, max_length=10)
    folder_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{5,200}$")] | None = None


@router.put("/backup")
def set_backup(body: CopyIn, p: CurrentPrincipal) -> dict:
    """Ziel und öffentliche Schlüssel. Der aktuelle Stand geht danach gleich dorthin, ältere nicht."""
    keys = list(dict.fromkeys(body.recipients))
    if any(k.upper().startswith("AGE-SECRET-KEY-") for k in keys):
        raise Problem(422, "secret_key_given", "Das ist der geheime Schlüssel. Hierher gehört nur der öffentliche, er "
                                               "beginnt mit age1. Bitte erzeuge ein neues Paar.")
    if body.target != "none":
        if not keys:
            raise Problem(422, "invalid_recipient", "Zum Verschlüsseln fehlt der öffentliche Schlüssel")
        try:
            encrypt(b"clubforge", keys)
        except CopyFailed as e:
            raise Problem(422, "invalid_recipient", str(e)) from None
    if body.target == "s3" and not backup_s3_on():
        raise Problem(422, "no_backup_storage", "Auf diesem Server ist kein Speicher für Sicherungen eingerichtet")
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        if body.target == "drive":
            club_config.require_module(conn, "drive")
    folder, access, can_delete = None, None, None
    if body.target == "drive":
        if body.folder_id is None:
            raise Problem(422, "drive_folder_missing", "Bitte einen Ordner wählen")

        def look(d: drive.Drive) -> tuple[dict, dict | None]:
            f = d.folder(body.folder_id)
            return f, d.access(f["id"])

        folder, access = drive._ask(p, look)
        caps = folder.get("capabilities") or {}
        if not caps.get("canAddChildren"):
            raise Problem(422, "drive_read_only", "Das verbundene Konto darf in diesem Ordner nichts ablegen")
        can_delete = caps.get("canTrashChildren")
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        old = conn.execute(text("""SELECT target, recipients, folder_id, folder_name FROM config_backup
                                   FOR UPDATE""")).one()
        new = {"target": body.target, "recipients": keys, "folder_id": folder["id"] if folder else None,
               "folder_name": folder["name"][:300] if folder else None}
        if dict(old._mapping) | {"recipients": list(old.recipients)} != new:
            conn.execute(text("""
                UPDATE config_backup SET target = :target, recipients = :recipients, folder_id = :folder_id,
                  folder_name = :folder_name, access = cast(:a AS jsonb), can_delete = :d, error = NULL,
                  failing_since = NULL, noticed_at = NULL, next_at = NULL, verified_at = now(), updated_at = now(),
                  since = coalesce((SELECT max(at) FROM config_snapshot), now()), requested_at = clock_timestamp()"""),
                {**new, "a": json.dumps(access) if access is not None else None, "d": can_delete})
            audit.write(conn, p.member_id, "config.backup", "config_backup", None,
                        before=dict(old._mapping), after=new)
        return _backup(conn)


@router.get("/{snapshot}")
def detail(snapshot: UUID, p: CurrentPrincipal) -> dict:
    """Änderungen gegenüber dem Stand davor"""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        old, new = _pair(conn, snapshot)
        changes = compare(old.data, new.data) if old else []
        people = _people(conn, changes)

        def named(kind: str, i: str) -> str | None:
            return _name(new.data, people, kind, i) or _name(old.data, people, kind, i)

        out = []
        for c in changes:
            entry = _entry(conn, c, old.at, new.at) if SECTIONS[c.section].logged else None
            row = c.after or c.before
            parts = [_shown(f, row.get(f), named) for f in SECTIONS[c.section].name]
            out.append({
                "section": c.section, "key": c.key, "kind": c.kind,
                "name": [x for x in parts if x is not None],
                "revert": revertable(c, None) if c.kind != "changed" else None,
                "unlogged": _judged(c) and entry is None,
                "at": entry.at if entry else None,
                "actor": conn.execute(text("SELECT display_name FROM member WHERE id = :i"),
                                      {"i": entry.actor_id}).scalar() if entry and entry.actor_id else None,
                "fields": [{"field": f, "before": _shown(f, c.before.get(f), named),
                            "after": _shown(f, c.after.get(f), named),
                            "revert": revertable(c, f) if c.kind == "changed" else None} for f in c.fields]})
        return {"id": new.id, "at": new.at, "previous_at": old.at if old else None, "changes": out}


@router.get("/{snapshot}/file")
def download(snapshot: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        _, new = _pair(conn, snapshot)
        audit.write(conn, p.member_id, "config.download", "config_snapshot", new.id)
    return Response(_file(new), media_type="application/json", headers={
        "Content-Disposition": f'attachment; filename="{filename(new.at)}"', "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"})


# ---------------------------------------------------------------- Zurücknehmen


class Undo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    section: Annotated[str, StringConstraints(max_length=40)]
    key: Annotated[str, StringConstraints(max_length=500)]
    field: Annotated[str, StringConstraints(max_length=100)] | None = None


class UndoConfirmed(Undo):
    confirm: Annotated[str, StringConstraints(min_length=64, max_length=64)]


def _find(conn: Connection, snapshot: UUID, u: Undo) -> tuple[Change, State, State]:
    old, new = _pair(conn, snapshot)
    changes = compare(old.data, new.data) if old else []
    c = next((c for c in changes if (c.section, c.key) == (u.section, u.key)), None)
    if c is None or (u.field is None) != (c.kind != "changed") or (u.field and u.field not in c.fields):
        raise Problem(404, "not_found", "Diese Änderung gibt es nicht")
    if (why := revertable(c, u.field)) != "yes":
        raise Problem(409, "not_revertable", {
            "sign_in": "Einstellungen der Anmeldung nimmt clubforge nicht zurück, damit sich niemand aussperrt",
            "secret": "Zugänge lassen sich nicht zurückholen, der Verlauf kennt sie nicht",
        }.get(why, "Diese Änderung lässt sich hier nicht zurücknehmen. Bitte ändere sie dort, wo sie eingestellt "
                   "wird."))
    return c, old.data, new.data


def _plan(conn: Connection, actor: UUID, snapshot: UUID, u: Undo) -> dict:
    """Was jetzt gilt und was danach gelten würde. Der Bestätigungswert gilt nur für genau dieses Paar."""
    c, old, new = _find(conn, snapshot, u)
    row = _section(conn, c.section).get(c.key)
    if c.kind == "changed":
        if row is None and c.section != "settings":
            raise Problem(404, "not_found", "Das gibt es inzwischen nicht mehr")
        have, target, then = (row or {}).get(u.field), c.before.get(u.field), c.after.get(u.field)
    else:
        have, then, target = row, c.after or None, c.before or None
        if c.kind == "removed" and row is not None or c.kind == "added" and row is None:
            have = target
    raw = json.dumps([str(actor), str(snapshot), u.section, u.key, u.field, have, target], sort_keys=True)
    confirm = hmac.new(settings.secret_key.encode(), b"config-undo:" + raw.encode(), hashlib.sha256).hexdigest()
    return {"change": c, "now": have, "target": target, "done": have == target,
            # Ein angelegter Ort heißt inzwischen anders: Er würde trotzdem gelöscht, das muss vorher dastehen
            "changed_since": have != then and have != target, "old": old, "new": new, "row": row,
            "confirm": confirm}


@router.post("/{snapshot}/preview")
def preview(snapshot: UUID, body: Undo, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        x = _plan(conn, p.member_id, snapshot, body)
        people = _people(conn, [x["change"]])

        def named(kind: str, i: str) -> str | None:
            return _name(x["new"], people, kind, i) or _name(x["old"], people, kind, i) or \
                (_section(conn, kind).get(i) or {}).get("name" if kind != "app_roles" else "label")

        show = (lambda v: _shown(body.field, v, named)) if body.field else (lambda v: v is not None)
        return {"now": show(x["now"]), "target": show(x["target"]), "done": x["done"],
                "changed_since": x["changed_since"], "confirm": x["confirm"]}


def _apply(conn: Connection, actor: UUID, u: Undo, x: dict) -> None:
    c, row, target = x["change"], x["row"] or {}, x["target"]
    match c.section, c.kind:
        case "settings", _:
            value = {k: v for k, v in row.items() if k != u.field} | ({} if target is None else {u.field: target})
            if value:
                club_config.config_set(conn, actor, club_config.ConfigSet(key=c.key, value=value))
            else:
                club_config.config_unset(conn, actor, club_config.ConfigUnset(key=c.key))
        case "roles", "changed":
            club_admin.role_update(conn, actor, club_admin.RoleUpdate(
                id=c.key, **{f: row[f] for f in ROLE_FIELDS} | {u.field: target}))
        case "roles", "removed":
            club_admin.role_create(conn, actor, club_admin.RoleCreate(id=c.key, **{f: target[f] for f in ROLE_FIELDS}))
        case "departments", "changed":
            club_admin.department_update(conn, actor, club_admin.DepartmentUpdate(id=c.key, name=target))
        case "groups", "changed":
            rudel.rudel_update(conn, actor, rudel.RudelUpdate(rudel_id=c.key, **{u.field: target}))
        case "places", "changed" if u.field == "archived":
            (club_admin.place_archive if target else club_admin.place_unarchive)(
                conn, actor, club_admin.PlaceRef(id=c.key))
        case "places", "changed":
            club_admin.place_update(conn, actor, club_admin.PlaceUpdate(
                id=c.key, **{f: row[f] for f in PLACE_FIELDS} | {u.field: target}))
        case "places", "removed":
            club_admin.place_create(conn, actor, club_admin.PlaceCreate(id=c.key,
                                                                        **{f: target[f] for f in PLACE_FIELDS}))
        case "places", "added":
            club_admin.place_delete(conn, actor, club_admin.PlaceRef(id=c.key))
        case "google_group_map", kind:
            m = c.before or c.after
            if kind == "removed":
                google_groups._map(conn, actor, m["google_email"], rudel_id=m["rudel_id"], role_id=m["club_role_id"])
            else:
                mid = conn.execute(text("""SELECT id FROM google_group_map WHERE google_email = :e
                                             AND coalesce(rudel_id, club_role_id) = CAST(:t AS uuid)"""),
                                   {"e": m["google_email"], "t": m["rudel_id"] or m["club_role_id"]}).scalar_one()
                google_groups._unmap(conn, actor, mid, "keep")
            google_groups.soon(conn)


@router.post("/{snapshot}/undo")
def undo(snapshot: UUID, body: UndoConfirmed, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        # Zwei zugleich: Der zweite sieht den neuen Stand, seine Bestätigung gilt dann nicht mehr
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('config_undo'))"))
        if body.section == "settings":
            conn.execute(text("SELECT 1 FROM club_setting WHERE key = :k FOR UPDATE"), {"k": body.key})
        x = _plan(conn, p.member_id, snapshot, body)
        if x["done"] or not hmac.compare_digest(x["confirm"], body.confirm):
            raise Problem(409, "stale", "Der Stand hat sich geändert. Bitte sieh dir die Änderung noch einmal an.")
        try:
            _apply(conn, p.member_id, body, x)
        except ValueError:  # was damals galt, lässt die heutige Prüfung nicht mehr zu
            raise Problem(422, "invalid_config", "Der frühere Wert ist nicht mehr erlaubt") from None
        audit.write(conn, p.member_id, "config.undo", "config_snapshot", snapshot,
                    note="/".join(filter(None, (body.section, body.key if body.section == "settings" else None,
                                                body.field))))
        _ask_worker(conn)
    club_config.forget()
    return {"undone": True}
