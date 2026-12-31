"""Verwaltung der Plugins (Schnittstellen § 4): installieren, freigeben, aktualisieren, zurückdrehen, abschalten,
entfernen.

Vereins-Admins und, mit engeren Rechten, wer Plugins betreut (Migration 0118). Betreuer aktualisieren ein Plugin,
schalten es ab und stellen es ein. Hat ein Vereins-Admin abgeschaltet, bleibt es für sie aus. Was es darf, wer es
nutzt, sein Dienst und das Entfernen bleiben bei den Vereins-Admins. Policies und Trigger in der Datenbank sichern das
ein zweites Mal.

Nur online, nie als Command: Token, Webhook-Geheimnis und geheime Einstellungen stünden sonst in
`command_log`. Geheimnisse zeigt die Antwort genau einmal; Audit und Ereignisse nennen nur, dass sich etwas änderte.

Der Admin stimmt einer bestimmten Fassung zu. Was danach mehr darf oder ein nicht erteiltes Pflichtrecht braucht, wartet
als `pending_version`, auch beim Zurückdrehen. Was aus der aktiven Fassung folgt (Rechte und Name des Dienstkontos,
Webhook-Abo, `public`), schreibt allein `_sync` in derselben Transaktion."""

import hashlib
import json
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from .. import access, audit, authz, club_config, service_events, webhooks
from ..access import Access
from ..auth import CurrentPrincipal
from ..config import SERVER_VERSION, plugin_internal_hosts, settings
from ..db import tx
from ..errors import Problem, current_locale, phrase, say, say_group
from ..ids import uuid7
from ..integrations import admin_tx, new_token, no_store
from ..keys import derived_fernet_key
from ..outbox import emit
from ..terms import fmt
from . import public_form, updates
from .changes import conflicts, effective_hosts, effective_scopes, widened
from .headers import own_hosts
from .manifest import MAX_BYTES, Manifest, ManifestError, Setting, parse_manifest
from .package import MAX_ZIP, check_pages, read_zip, store
from .registry import read_manifest
from .scopes import ALWAYS_SENT, EVENTS, LAST_SENT, SCOPES, Label

router = APIRouter(prefix="/api/v1/admin/plugins",
                   dependencies=[club_config.module_gate("integrations"), Depends(no_store)])

TOKEN_DAYS = 365
TOKEN_GRACE = timedelta(hours=24)  # so lange gelten bisherige Tokens nach einem Wechsel weiter
TOKEN_WARN = timedelta(days=30)
MAX_TEXT = 4000
LIMITS = {"application/json": MAX_BYTES, "application/zip": MAX_ZIP}

Key = Annotated[str, StringConstraints(max_length=80)]


# ---------------------------------------------------------------- Lesen


@contextmanager
def _open(p, slug: str) -> Iterator[tuple[Connection, Any]]:
    """Transaktion als Vereins-Admin mit gesperrtem Plugin: Zwei Vorgänge am selben Plugin laufen nacheinander."""
    with admin_tx(p) as conn:
        yield conn, _row(conn, slug)


@contextmanager
def _manage_tx(p) -> Iterator[tuple[Connection, bool]]:
    """Transaktion für Vereins-Admins und alle, die mindestens ein Plugin betreuen; dazu, ob es ein Vereins-Admin ist"""
    with tx(p.member_id) as conn:
        full = authz.db_is_club_admin(conn, p.member_id)
        if not full and not conn.execute(text("SELECT cf_manages_any_plugin()")).scalar_one():
            raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
        yield conn, full


@contextmanager
def _open_managed(p, slug: str) -> Iterator[tuple[Connection, Any, bool]]:
    """Wie `_open`, auch für Betreuer dieses Plugins. Ob es ein fremdes gibt, erfahren sie nicht."""
    with _manage_tx(p) as (conn, full):
        if not full and not conn.execute(text("""SELECT 1 FROM plugin WHERE slug = :s AND status <> 'removing'
                                                   AND cf_manages_plugin(id)"""), {"s": slug}).first():
            raise Problem(403, "forbidden", "Dieses Plugin darfst du nicht verwalten")
        yield conn, _row(conn, slug), full


def _row(conn: Connection, slug: str) -> Any:
    row = conn.execute(text("SELECT * FROM plugin WHERE slug = :s FOR UPDATE"), {"s": slug}).one_or_none()
    if row is None:
        raise Problem(404, "plugin_not_found", "Dieses Plugin ist nicht installiert")
    return row


def _manifest(conn: Connection, version_id: UUID) -> Manifest:
    return read_manifest(version_id, conn.execute(
        text("SELECT manifest::text FROM plugin_version WHERE id = :v"), {"v": version_id}).scalar_one())


def _active(conn: Connection, row) -> Manifest:
    if row.active_version is None:
        raise Problem(409, "not_approved", "Bitte das Plugin zuerst freigeben")
    return _manifest(conn, row.active_version)


def _dump(m: Manifest) -> str:
    return m.model_dump_json(by_alias=True, exclude_none=True)


def _public(m: Manifest) -> dict:
    return m.model_dump(mode="json", by_alias=True, exclude_none=True)


def _iso(v: datetime | None) -> str | None:
    return None if v is None else v.astimezone(UTC).isoformat()


def fernet() -> Fernet:
    """Eigener Schlüssel für geheime Einstellungen; auch `integrations.own_plugin` liest damit."""
    return Fernet(derived_fernet_key("plugin-setting"))


# ---------------------------------------------------------------- Hochladen


async def _body(request: Request, limit: int) -> bytes:
    size, parts = 0, []
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise Problem(413, "too_large", "Die Datei ist zu groß")
        parts.append(chunk)
    return b"".join(parts)


def _parse(raw: bytes) -> Manifest:
    with _issues():
        m = parse_manifest(raw)
    if updates.number(m.min_clubforge) > updates.number(SERVER_VERSION):
        raise Problem(422, "clubforge_too_old",
                      say("detail.plugin_needs_version", "Dieses Plugin braucht clubforge {version} oder neuer",
                          version=m.min_clubforge))
    return m


@router.post("", status_code=201)
async def upload(request: Request, p: CurrentPrincipal) -> dict:
    """Neues Plugin oder neue Fassung. `active` nur, wenn nichts dazukommt und alle Pflichtrechte erteilt sind."""
    kind = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if kind not in LIMITS:
        raise Problem(415, "unsupported_type", "Bitte das Manifest als JSON-Datei oder das Paket als ZIP hochladen")
    await run_in_threadpool(_check_manager, p)  # vor dem Lesen: Wer nicht darf, lässt hier keine 12 MB entpacken
    raw = await _body(request, LIMITS[kind])
    return await run_in_threadpool(_upload, p, raw, kind == "application/zip")


def _check_manager(p) -> None:
    with _manage_tx(p):
        pass


@contextmanager
def _issues() -> Iterator[None]:
    try:
        yield
    except ManifestError as e:  # auch PackageError
        raise Problem(422, "invalid_manifest", "Das Manifest ist ungültig",
                      issues=[{"path": i.path, "message": phrase(i.message)} for i in e.issues]) from None


def _upload(p, raw: bytes, zipped: bool, slug: str | None = None) -> dict:
    files: dict[str, bytes] = {}
    with _issues():
        source, files = read_zip(raw) if zipped else (raw, files)
    m = _parse(source)
    if slug is not None and m.id != slug:  # ein Update darf nie ein anderes Plugin installieren
        raise Problem(502, "update_mismatch", "Unter der Adresse für Updates liegt ein anderes Plugin")
    if zipped:
        with _issues():
            check_pages(m, files)
    elif m.has_package:
        raise Problem(422, "package_required",
                      "Dieses Plugin hat eigene Seiten und muss als ZIP-Datei hochgeladen werden")
    digest = hashlib.sha256(raw).hexdigest()
    with _manage_tx(p) as (conn, full):
        # Namen von Plugins, Konten und Namespaces vergibt immer nur einer zugleich
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('cf_plugin_install', 0))"))
        row = conn.execute(text("SELECT * FROM plugin WHERE slug = :s FOR UPDATE"), {"s": m.id}).one_or_none()
        if row is None:
            if not full and not conn.execute(text("SELECT cf_manages_plugins()")).scalar_one():
                raise Problem(403, "forbidden", "Dieses Plugin darfst du nicht verwalten")
            _install(conn, p.member_id, m, full)
            row = _row(conn, m.id)
        known = conn.execute(text("SELECT id, sha256 FROM plugin_version WHERE plugin_id = :p AND version = :v"),
                             {"p": row.id, "v": m.version}).one_or_none()
        if known is not None and known.sha256 != digest:
            raise Problem(409, "version_exists",
                          "Diese Fassung gibt es schon mit anderem Inhalt. Bitte die Versionsnummer erhöhen")
        vid = known.id if known else uuid7()
        if known is None:
            conn.execute(text("""INSERT INTO plugin_version (id, plugin_id, version, manifest, sha256, uploaded_by)
                                 VALUES (:i, :p, :v, CAST(:m AS jsonb), :h, :by)"""),
                         {"i": vid, "p": row.id, "v": m.version, "m": _dump(m), "h": digest, "by": p.member_id})
            store(conn, vid, files)
            audit.write(conn, p.member_id, "plugin.upload", "plugin", row.id, note=m.id,
                        after={"slug": m.id, "version": m.version, "sha256": digest})
        state, wider = _propose(conn, p.member_id, row, vid, m)
    return {"id": str(row.id), "slug": m.id, "version": m.version, "state": state, "status": row.status,
            "manifest": _public(m), "widened": wider}


def _install(conn: Connection, actor: UUID, m: Manifest, full: bool) -> None:
    owner = conn.execute(text("SELECT account_id FROM service_namespace WHERE namespace = :n"), {"n": m.id}).scalar()
    if owner is not None:
        raise Problem(409, "namespace_taken", "Dieser Name gehört schon einem Dienstkonto")
    if conn.execute(text("SELECT 1 FROM cf_ext_namespaces() WHERE namespace = :n"), {"n": m.id}).first():
        raise Problem(409, "namespace_taken", "Unter diesem Namen liegen noch Daten einer früheren Integration")
    pid, aid = uuid7(), uuid7()
    conn.execute(text("INSERT INTO service_account (id, name, scopes, created_by) VALUES (:i, :n, '{}', :by)"),
                 {"i": aid, "n": _account_name(conn, m, aid), "by": actor})
    bound = conn.execute(text("UPDATE service_namespace SET account_id = :a WHERE namespace = :n"),
                         {"a": aid, "n": m.id}).rowcount
    if not bound:
        conn.execute(text("INSERT INTO service_namespace (namespace, account_id) VALUES (:n, :a)"),
                     {"n": m.id, "a": aid})
    conn.execute(text("INSERT INTO plugin (id, slug, account_id, installed_by) VALUES (:i, :s, :a, :by)"),
                 {"i": pid, "s": m.id, "a": aid, "by": actor})
    if full:  # ohne Eintrag dürfte es niemand nutzen; bei Betreuern trägt ihn die erste Freigabe nach
        access.write(conn, actor, access.PLUGIN, access.EVERYONE, pid)


def _account_name(conn: Connection, m: Manifest, account: UUID) -> str:
    """Kontonamen sind eindeutig. Angezeigt wird überall der Name aus dem Manifest."""
    taken = {n for (n,) in conn.execute(text("SELECT lower(name) FROM service_account WHERE id <> :a"), {"a": account})}
    n = 1
    name = m.name.de
    while name.lower() in taken:
        name = m.id if n == 1 else f"{m.id}-{n}"
        n += 1
    return name


def _check_sync(conn: Connection, row, m: Manifest) -> None:
    """Was einmal verteilt ist, holt `sync: false` nicht zurück: Die alten Datensätze blieben auf den Geräten, während
    das Manifest Vertraulichkeit verspricht."""
    shared = {name for v in (row.active_version, row.previous_version) if v
              for name, c in _manifest(conn, v).collections.items() if c.sync}
    # auch eine Sammlung, die inzwischen keine der beiden Fassungen mehr nennt: Ihre Datensätze gibt es noch
    shared |= set(conn.execute(text("SELECT cf_plugin_synced(:p)"), {"p": row.id}).scalar() or [])
    if fixed := sorted(name for name, c in m.collections.items() if name in shared and not c.sync):
        raise Problem(409, "sync_fixed", say(
            "detail.plugin_sync_fixed", "Diese Sammlungen sind schon auf den Geräten der Mitglieder und lassen sich "
            "nicht auf sync: false umstellen: {names}. Bitte dafür eine neue Sammlung anlegen", names=", ".join(fixed)))


def _propose(conn: Connection, actor: UUID, row, vid: UUID, m: Manifest) -> tuple[str, list[str]]:
    """Fassung aktivieren, wenn der Admin nichts Neues entscheiden muss, sonst vormerken."""
    if row.active_version == vid:
        return "active", []
    _check_sync(conn, row, m)
    wider = widened(_manifest(conn, row.active_version), m) if row.active_version else []
    open_ = set(m.scopes) - set(row.scopes)
    clash = conflicts(row.scopes_ever, effective_scopes(row.scopes, m))
    if row.active_version is None or wider or open_ or clash:
        conn.execute(text("UPDATE plugin SET pending_version = :v, updated_at = now() WHERE id = :p"),
                     {"v": vid, "p": row.id})
        _prune(conn, row.id)
        if row.pending_version != vid and not authz.db_is_club_admin(conn, actor):
            emit(conn, "PluginReviewWaiting", "plugin", row.id, actor,
                 {"slug": row.slug, "name": m.name.model_dump(exclude_none=True), "version": m.version})
        return "review", wider
    _activate(conn, actor, row, vid, m)
    return "active", []


def _activate(conn: Connection, actor: UUID, row, vid: UUID, m: Manifest, *, issue: bool = False) -> dict:
    conn.execute(text("""UPDATE plugin SET previous_version = coalesce(active_version, previous_version),
                           active_version = :v, pending_version = nullif(pending_version, :v), updated_at = now()
                         WHERE id = :p AND active_version IS DISTINCT FROM :v"""), {"v": vid, "p": row.id})
    _drop_settings(conn, row.id, m)
    # Der Hinweis galt der alten Fassung. Nennt die neue eine andere Adresse, entscheidet der Admin neu über die Suche
    conn.execute(text("""UPDATE plugin SET update_found = NULL, update_error = NULL,
                           update_check = update_check AND :same WHERE id = :p"""),
                 {"p": row.id, "same": row.active_version is not None
                  and _manifest(conn, row.active_version).update_url == m.update_url})
    _prune(conn, row.id)
    created = _sync(conn, actor, row.slug, m, row.service_url, issue=issue)
    audit.write(conn, actor, "plugin.activate", "plugin", row.id, note=row.slug,
                after={"slug": row.slug, "version": m.version})
    return created


def _prune(conn: Connection, plugin: UUID) -> None:
    """Es bleiben die aktive, die vorherige und die wartende Fassung."""
    conn.execute(text("""DELETE FROM plugin_version v USING plugin p WHERE p.id = :p AND v.plugin_id = p.id
                           AND v.id IS DISTINCT FROM p.active_version AND v.id IS DISTINCT FROM p.previous_version
                           AND v.id IS DISTINCT FROM p.pending_version"""), {"p": plugin})


def _drop_settings(conn: Connection, plugin: UUID, m: Manifest) -> None:
    """Gespeicherte Werte verwerfen, die nicht mehr zum Typ passen: Aus einem Geheimnis würde sonst lesbarer Text. Werte
    ohne Eintrag im Manifest bleiben für ein Zurückdrehen, sind aber nirgends zu sehen."""
    kinds = {s.key: s for s in m.settings}
    for r in conn.execute(text("SELECT key, value, secret_enc FROM plugin_setting WHERE plugin_id = :p"),
                          {"p": plugin}).all():
        s = kinds.get(r.key)
        if s is not None and ((r.secret_enc is not None) != (s.type == "secret")
                              or (r.secret_enc is None and not _fits(s, r.value))):
            conn.execute(text("DELETE FROM plugin_setting WHERE plugin_id = :p AND key = :k"),
                         {"p": plugin, "k": r.key})


def _webhook_url(base: str) -> str:
    return f"{base}/webhook"


def _sync(conn: Connection, actor: UUID, slug: str, m: Manifest, before: str | None, *,
          issue: bool = False) -> dict:
    """Dienstkonto und Abo an die aktive Fassung angleichen. Rückgabe: neu entstandene Geheimnisse (einmalig). Ein Token
    stellt nur die Freigabe aus (`issue`), weil nur sie es anzeigt; ein neuer Dienst braucht immer eine Freigabe.
    Ausnahme: Zieht der Dienst von `before` auf einen anderen Host, gelten Token und Geheimnis des bisherigen sofort
    nicht mehr, und beide entstehen neu."""
    row = _row(conn, slug)
    if m.identity != "none" and row.public:
        conn.execute(text("UPDATE plugin SET public = false WHERE id = :p"), {"p": row.id})
    conn.execute(text("""UPDATE service_account SET name = :n, scopes = :s, updated_at = now(),
                           disabled_at = CASE WHEN :on THEN NULL ELSE coalesce(disabled_at, now()) END
                         WHERE id = :a"""),
                 {"n": _account_name(conn, m, row.account_id), "a": row.account_id, "on": row.status == "enabled",
                  "s": [*sorted(effective_scopes(row.scopes, m)), f"ext:write:{slug}"]})
    if m.service is None or row.service_url is None:
        # Das Abo beendet der Worker (`jobs.end_hooks`), wenn die letzten Löschhinweise zugestellt sind
        conn.execute(text("""UPDATE webhook_subscription SET event_types = :e, updated_at = now()
                             WHERE account_id = :a"""), {"e": sorted(LAST_SENT), "a": row.account_id})
        conn.execute(text("UPDATE service_token SET revoked_at = now() WHERE account_id = :a AND revoked_at IS NULL"),
                     {"a": row.account_id})
        return {}
    out: dict = {}
    events = sorted({*m.webhooks, *ALWAYS_SENT, *(["PluginScheduled"] if m.schedule else [])})
    if issue:
        out |= _resume(conn, row.account_id, _webhook_url(row.service_url))
    changed = conn.execute(text("""UPDATE webhook_subscription SET url = :u, event_types = :e, updated_at = now()
                                   WHERE account_id = :a"""),
                           {"u": _webhook_url(row.service_url), "e": events, "a": row.account_id}).rowcount
    if not changed:
        out["webhook_secret"] = secret = _new_secret()
        conn.execute(text("""INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types, created_by)
                             VALUES (:i, :a, :u, :s, :e, :by)"""),
                     {"i": uuid7(), "a": row.account_id, "u": _webhook_url(row.service_url), "e": events, "by": actor,
                      "s": webhooks.encrypt(secret)})
    if moved := before is not None and urlsplit(before).hostname != urlsplit(row.service_url).hostname:
        conn.execute(text("UPDATE service_token SET revoked_at = now() WHERE account_id = :a AND revoked_at IS NULL"),
                     {"a": row.account_id})
        out |= _renew_secret(conn, row.account_id)
    valid = text("SELECT 1 FROM service_token WHERE account_id = :a AND revoked_at IS NULL AND expires_at > now()")
    if (issue or moved) and not conn.execute(valid, {"a": row.account_id}).first():
        out |= _issue(conn, actor, row.account_id)
    return out


def _resume(conn: Connection, account: UUID, url: str) -> dict:
    """Wieder ein Dienst, während das Abo des bisherigen noch ausläuft: gleiches Abo, neues Geheimnis. An derselben
    Adresse kommen offene Löschhinweise noch an. An einer anderen gelten sie als gescheitert, damit die Verwaltung sie
    nennt: Der bisherige Dienst behält sonst unbemerkt Daten gelöschter Personen."""
    old = conn.execute(text("""SELECT id, url FROM webhook_subscription WHERE account_id = :a
                                 AND NOT 'PluginSettingsChanged' = ANY(event_types) FOR UPDATE"""),
                       {"a": account}).one_or_none()
    if old is None:
        return {}
    if old.url != url:
        conn.execute(text("""UPDATE webhook_delivery SET reason = 'service_replaced', updated_at = now(),
                               status = CASE WHEN event_type = ANY(:del) THEN 'failed' ELSE 'cancelled' END
                             WHERE subscription_id = :s AND status = 'pending'"""),
                     {"s": old.id, "del": sorted(webhooks.DELETIONS)})
    conn.execute(text("""UPDATE webhook_subscription SET failures = 0, disabled_at = NULL, disabled_reason = NULL
                         WHERE id = :s"""), {"s": old.id})
    return _renew_secret(conn, account)


def _renew_secret(conn: Connection, account: UUID) -> dict:
    secret = _new_secret()
    conn.execute(text("UPDATE webhook_subscription SET secret_enc = :s, updated_at = now() WHERE account_id = :a"),
                 {"s": webhooks.encrypt(secret), "a": account})
    return {"webhook_secret": secret}


def _new_secret() -> str:
    return "whsec_" + secrets.token_urlsafe(32)


def _issue(conn: Connection, actor: UUID, account: UUID) -> dict:
    raw, digest, prefix = new_token()
    expires = datetime.now(UTC) + timedelta(days=TOKEN_DAYS)
    conn.execute(text("""INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at, created_by)
                         VALUES (:i, :a, :h, :p, :e, :by)"""),
                 {"i": uuid7(), "a": account, "h": digest, "p": prefix, "e": expires, "by": actor})
    return {"token": raw, "token_expires_at": _iso(expires)}


# ---------------------------------------------------------------- Freigeben und Ändern


class RoleIn(BaseModel):
    """Wer im Verein diese Rolle des Plugins hat"""

    model_config = ConfigDict(extra="forbid")
    club_roles: list[UUID] = Field(default_factory=list, max_length=50)
    member_ids: list[UUID] = Field(default_factory=list, max_length=200)


class ApproveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # die Fassung, die der Admin gesehen hat: Lädt währenddessen jemand eine andere hoch, gilt die Zustimmung ihr nicht
    version: str | None = None
    updated_at: str | None = None  # Stand, den der Admin gesehen hat (`GET`); inzwischen geändert: 409
    scopes: list[Key] = Field(max_length=80)
    connect_hosts: list[str] = Field(default_factory=list, max_length=10)
    roles: dict[str, RoleIn] | None = None
    group_ids: list[UUID] | None = Field(default=None, max_length=500)
    private_group: UUID | None = None  # genau dann, wenn das Manifest `private_group` verlangt
    groups_bound: bool | None = None  # nur `false` hebt die Beschränkung auf Gruppen auf, nie eine leere Auswahl
    service_url: str | None = None
    access: Access | None = None  # wer es nutzen darf; ohne Angabe bleibt es, neu installiert sind es alle


class PatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    updated_at: str | None = None
    status: Literal["enabled", "disabled"] | None = None
    scopes: list[Key] | None = Field(default=None, max_length=80)
    connect_hosts: list[str] | None = Field(default=None, max_length=10)
    roles: dict[str, RoleIn] | None = None
    group_ids: list[UUID] | None = Field(default=None, max_length=500)
    private_group: UUID | None = None  # genau dann, wenn das Manifest `private_group` verlangt
    groups_bound: bool | None = None  # nur `false` hebt die Beschränkung auf Gruppen auf, nie eine leere Auswahl
    service_url: str | None = None
    public: bool | None = None
    show_entries: bool | None = None
    update_check: bool | None = None
    assistant: bool | None = None
    public_forms: list[Key] | None = Field(default=None, max_length=10)  # alle, die offen sein sollen
    access: Access | None = None


# Was Betreuer ändern dürfen; alles andere entscheidet ein Vereins-Admin
MANAGER_FIELDS = {"updated_at", "status", "update_check"}


def _check_seen(row, seen: str | None) -> None:
    """Die Seite schickt immer alle Angaben: Ein alter Stand nähme zurück, was ein anderer Admin gerade einstellt."""
    if seen is not None and seen != _iso(row.updated_at):
        raise Problem(409, "stale", "Das Plugin wurde inzwischen geändert. Bitte neu ansehen")


def _check_scopes(row, m: Manifest, wanted: set[str]) -> None:
    def names(keys) -> str:
        return ", ".join(sorted(keys))

    if extra := wanted - {*m.scopes, *m.optional_scopes}:
        raise Problem(422, "invalid_scope", say("detail.plugin_scope_not_wanted",
                                                "Das Manifest verlangt diese Rechte nicht: {scopes}",
                                                scopes=names(extra)))
    if missing := set(m.scopes) - wanted:
        raise Problem(422, "scope_required", say("detail.plugin_scope_required",
                                                 "Ohne diese Rechte läuft das Plugin nicht: {scopes}",
                                                 scopes=names(missing)))
    if alone := {s for s in wanted if not set(SCOPES[s].requires) <= wanted}:
        raise Problem(422, "scope_required", say("detail.plugin_scope_alone",
                                                 "Diese Rechte wirken nur zusammen mit einem weiteren: {scopes}",
                                                 scopes=names(alone)))
    if clash := conflicts(row.scopes_ever, wanted):
        raise Problem(409, "scope_conflict", say(
            "detail.plugin_scope_conflict", "Diese Rechte schließen sich mit früher erteilten aus: {scopes}",
            scopes=names(clash)), scopes=clash)


def _check_hosts(m: Manifest, hosts: set[str]) -> None:
    if hosts - set(m.connect_hosts):
        raise Problem(422, "invalid_host", "Das Manifest nennt diesen Host nicht")
    if hosts & own_hosts(settings.public_url, settings.sync_url):
        raise Problem(422, "own_host", "Die eigene Adresse von clubforge ist als Ziel nicht erlaubt")


def _service_url(row, m: Manifest, given: str | None, old: Manifest | None = None) -> str | None:
    """Basisadresse des Dienstes ohne „/“ am Ende; ein Container neben clubforge hat eine feste. Ohne Angabe gilt beim
    Freigeben die gespeicherte, denn der Admin kann sie geändert haben. Nennt das Manifest eine neue, muss er wählen."""
    if m.service is None:
        if given:
            raise Problem(422, "no_service", "Dieses Plugin hat keinen Dienst")
        return None
    if m.service.mode == "proxied":
        if given:
            raise Problem(422, "invalid_url", "Ein Container neben clubforge hat keine eigene Adresse")
        return webhooks.proxied_url(row.slug)
    kept = row.service_url if row.service_url != webhooks.proxied_url(row.slug) else None
    named = (m.service.url or "").rstrip("/")
    before = ((old.service.url if old and old.service else None) or "").rstrip("/")
    if not given and kept and named not in ("", before, kept):
        raise Problem(422, "service_url_choice", "Das Plugin nennt eine neue Adresse für den Dienst. Bitte die "
                      "bisherige oder die neue wählen", current=kept, suggested=named)
    url = (given or kept or named).strip().rstrip("/")
    if not url:
        raise Problem(422, "service_url_required", "Bitte die Adresse des Dienstes angeben")
    if reason := webhooks.url_problem(_webhook_url(url)):
        raise Problem(422, "invalid_url", reason)
    parts = urlsplit(url)
    if parts.query or "?" in url or len(url) > 500:
        raise Problem(422, "invalid_url", "Ungültige Adresse")
    if parts.hostname in own_hosts(settings.public_url, settings.sync_url):
        raise Problem(422, "own_host", "Die eigene Adresse von clubforge ist als Ziel nicht erlaubt")
    return url


def _set_roles(conn: Connection, plugin: UUID, m: Manifest, roles: dict[str, RoleIn]) -> None:
    if set(roles) - {r.id for r in m.roles}:
        raise Problem(422, "invalid_role", "Diese Rolle gibt es im Plugin nicht")
    club = {x for r in roles.values() for x in r.club_roles}
    # Wer zugeordnet war und ausgetreten ist, fällt still heraus: Die Verwaltung kann diese Person nicht mehr zeigen
    gone = set(conn.execute(text("""SELECT r.member_id FROM plugin_role r JOIN member m ON m.id = r.member_id
                                    WHERE r.plugin_id = :p AND NOT m.listed"""), {"p": plugin}).scalars())
    people = {x for r in roles.values() for x in r.member_ids} - gone
    found = conn.execute(text("""SELECT (SELECT count(*) FROM club_role WHERE id = ANY(:c)) AS club,
                                        (SELECT count(*) FROM member WHERE id = ANY(:m) AND listed) AS people"""),
                         {"c": list(club), "m": list(people)}).one()
    if (found.club, found.people) != (len(club), len(people)):
        raise Problem(422, "invalid_role", "Eine Vereinsrolle oder Person gibt es nicht mehr")
    conn.execute(text("DELETE FROM plugin_role WHERE plugin_id = :p"), {"p": plugin})
    rows = [{"p": plugin, "r": role, "c": c, "m": None} for role, x in roles.items() for c in set(x.club_roles)]
    rows += [{"p": plugin, "r": role, "c": None, "m": i} for role, x in roles.items() for i in set(x.member_ids) - gone]
    if rows:
        conn.execute(text("INSERT INTO plugin_role (plugin_id, role, club_role, member_id) VALUES (:p, :r, :c, :m)"),
                     rows)


def _set_groups(conn: Connection, plugin: UUID, ids: list[UUID]) -> None:
    # Bisher ausgewählt und inzwischen privat oder archiviert: bleibt stehen, bis der Admin es abwählt. Fiele die letzte
    # Zeile still weg, wäre das Plugin plötzlich gar nicht mehr beschränkt (`cf_plugin_groups`).
    before = set(conn.execute(text("SELECT rudel_id FROM plugin_group WHERE plugin_id = :p"), {"p": plugin}).scalars())
    open_ = set(conn.execute(text("""SELECT id FROM rudel WHERE id = ANY(:i) AND visibility <> 'private'
                             AND archived_at IS NULL"""), {"i": ids}).scalars())
    keep = open_ | (set(ids) & before)
    if set(ids) - keep:
        raise Problem(422, "invalid_rudel", say_group("detail.plugin_group_not_allowed",
                                                      "Private und archivierte {other} lassen sich nicht freigeben"))
    conn.execute(text("DELETE FROM plugin_group WHERE plugin_id = :p"), {"p": plugin})
    if keep:
        conn.execute(text("INSERT INTO plugin_group (plugin_id, rudel_id) VALUES (:p, :r)"),
                     [{"p": plugin, "r": r} for r in keep])


def _set_private(conn: Connection, plugin: UUID, m: Manifest, group: UUID | None) -> None:
    """Die eine Gruppe eines Plugins mit `private_group`; ohne Angabe bleibt sie."""
    now = conn.execute(text("SELECT private_group FROM plugin WHERE id = :p"), {"p": plugin}).scalar()
    if not m.private_group:
        if group is not None:
            raise Problem(422, "invalid_rudel", say_group("detail.plugin_no_private_group",
                                                          "Dieses Plugin gehört nicht zu einer einzelnen {one}"))
        if now is not None:
            conn.execute(text("UPDATE plugin SET private_group = NULL WHERE id = :p"), {"p": plugin})
        return
    if group is None and now is None:
        raise Problem(422, "private_group_required", say_group("detail.plugin_private_group_required",
                                                               "Bitte {the.acc} wählen, zu der das Plugin gehört"))
    if group is None or group == now:
        return
    if not conn.execute(text("""SELECT 1 FROM rudel
                                WHERE id = :r AND archived_at IS NULL AND kind <> 'all_members'"""),
                        {"r": group}).first():
        raise Problem(422, "invalid_rudel", "Bitte wähle etwas, bei dem du selbst Mitglied bist")
    if now is not None and conn.execute(text("""SELECT 1 FROM plugin_record
                                                WHERE plugin_id = :p AND owner_id = :g LIMIT 1"""),
                                        {"p": plugin, "g": now}).first():
        raise Problem(409, "private_group_used", "Das Plugin hat dort schon Daten. Für einen Wechsel neu installieren")
    conn.execute(text("UPDATE plugin SET private_group = :g WHERE id = :p"), {"g": group, "p": plugin})


def _set_bound(conn: Connection, plugin: UUID, body: ApproveIn | PatchIn, scopes: frozenset[str]) -> None:
    """Beschränkung auf Gruppen setzen oder ausdrücklich aufheben; ohne Angabe bleibt sie. Dass sie nie von selbst
    endet, sichern Trigger (0054): Sie ließen ein unerlaubtes Aufheben still liegen, deshalb hier der Fehler."""
    if body.groups_bound is False:
        if body.group_ids:
            raise Problem(422, "invalid_restriction", "Eine Auswahl gibt es nur mit Beschränkung")
        if any(SCOPES[s].groups for s in scopes):
            raise Problem(422, "restriction_required", "Mit den erteilten Rechten geht es nicht ohne Beschränkung")
        conn.execute(text("DELETE FROM plugin_group WHERE plugin_id = :p"), {"p": plugin})
    if body.groups_bound is not None:
        conn.execute(text("UPDATE plugin SET groups_bound = :b WHERE id = :p"), {"b": body.groups_bound, "p": plugin})


def _open_forms(conn: Connection, plugin: UUID, m: Manifest, wanted: set[str]) -> None:
    """Öffentliche Formulare öffnen und schließen. Gemerkt wird, welche Fassung der Admin geöffnet hat."""
    forms = {f.id: f for f in m.public_forms}
    if wanted - set(forms):
        raise Problem(422, "invalid_form", "Dieses Formular gibt es im Plugin nicht")
    if wanted and conn.execute(text("SELECT groups_bound FROM plugin WHERE id = :p"), {"p": plugin}).scalar_one():
        raise Problem(422, "form_restricted", say_group(
            "detail.plugin_form_restricted",
            "Ein öffentliches Formular geht nur, wenn das Plugin nicht auf {other} beschränkt ist"))
    conn.execute(text("UPDATE plugin SET public_forms = CAST(:f AS jsonb) WHERE id = :p"),
                 {"f": json.dumps({i: public_form.fingerprint(m, forms[i]) for i in sorted(wanted)}), "p": plugin})


def _set_access(conn: Connection, actor: UUID, plugin: UUID, wanted: Access | None, m: Manifest) -> None:
    """Freigabe setzen, mit eigenem Eintrag im Audit-Log. Öffentlich heißt ohne Anmeldung: Daran ginge jede Auswahl
    vorbei. Geprüft wird der Stand nach allen Änderungen, `public` steht also schon in der Zeile."""
    if wanted is not None:
        access.write(conn, actor, access.PLUGIN, wanted, plugin)
    public = conn.execute(text("SELECT public FROM plugin WHERE id = :p"), {"p": plugin}).scalar_one()
    if public and m.identity == "none" and not access.read(conn, access.PLUGIN, plugin).everyone:
        raise Problem(422, "public_restricted",
                      "Öffentlich und nur für ausgewählte Personen geht nicht zusammen")


def _check_choice(body: ApproveIn, m: Manifest) -> None:
    """Erste Freigabe: ganzer Verein oder nur ausgewählte Gruppen sagt der Admin selbst, sobald es etwas ausmacht: bei
    Rechten mit Freigabe, Sammlungen und jedem Dienst, denn der darf Karten schreiben (`ext:write:<ns>`). Eine
    Auswahl allein reicht nicht, und nach dem Entfernen lebt die alte Freigabe nicht wieder auf."""
    if m.private_group:  # dort gibt es nur die eine
        return
    if body.groups_bound is None and (m.collections or m.service or any(SCOPES[s].groups for s in body.scopes)):
        raise Problem(422, "restriction_choice", say_group(
            "detail.plugin_restriction_choice",
            "Bitte wählen: Das Plugin darf im ganzen Verein etwas anlegen und ändern oder nur für ausgewählte {other}"))


def _snapshot(conn: Connection, plugin: UUID) -> dict:
    """Stand fürs Audit-Log: alles, was der Admin entscheidet, keine Geheimnisse"""
    r = conn.execute(text("""SELECT p.status, p.scopes, p.connect_hosts, p.service_url, p.public, p.groups_bound,
                               p.private_group, p.show_entries, p.update_check, p.assistant,
                               ARRAY(SELECT jsonb_object_keys(p.public_forms) ORDER BY 1) AS public_forms,
                               ARRAY(SELECT rudel_id FROM plugin_group g WHERE g.plugin_id = p.id ORDER BY 1)
                                 AS group_ids
                             FROM plugin p WHERE p.id = :p"""), {"p": plugin}).mappings().one()
    return {**r, "roles": _roles_of(conn, [plugin]).get(plugin, {})}


def _roles_of(conn: Connection, plugins: list[UUID]) -> dict[UUID, dict[str, dict]]:
    out: dict[UUID, dict[str, dict]] = {}
    for r in conn.execute(text("""SELECT * FROM plugin_role WHERE plugin_id = ANY(:p)
                                  ORDER BY role, club_role, member_id"""), {"p": plugins}):
        entry = out.setdefault(r.plugin_id, {}).setdefault(r.role, {"club_roles": [], "member_ids": []})
        entry["club_roles" if r.club_role else "member_ids"].append(str(r.club_role or r.member_id))
    return out


def _grant(conn: Connection, plugin: UUID, scopes: set[str]) -> None:
    conn.execute(text("""UPDATE plugin SET scopes = :s, updated_at = now(),
                           scopes_ever = ARRAY(SELECT DISTINCT unnest(scopes_ever || CAST(:s AS text[])) ORDER BY 1)
                         WHERE id = :p"""), {"s": sorted(scopes), "p": plugin})


@router.post("/{slug}/approve")
def approve(slug: str, body: ApproveIn, p: CurrentPrincipal) -> dict:
    """Der wartenden Fassung zustimmen. Token und Webhook-Geheimnis stehen nur in dieser Antwort, wenn sie entstehen."""
    with _open(p, slug) as (conn, row):
        if row.pending_version is None:
            raise Problem(409, "nothing_to_approve", "Es wartet keine Fassung auf eine Freigabe")
        _check_seen(row, body.updated_at)
        m = _manifest(conn, row.pending_version)
        if body.version is not None and body.version != m.version:
            raise Problem(409, "version_changed", "Inzwischen wartet eine andere Fassung. Bitte neu ansehen")
        _check_sync(conn, row, m)
        _check_scopes(row, m, set(body.scopes))
        _check_hosts(m, set(body.connect_hosts))
        old = _manifest(conn, row.active_version) if row.active_version else None
        url = _service_url(row, m, body.service_url, old)
        if old is None:
            _check_choice(body, m)
        before = _snapshot(conn, row.id)
        _grant(conn, row.id, set(body.scopes))
        conn.execute(text("UPDATE plugin SET connect_hosts = :h, service_url = :u WHERE id = :p"),
                     {"h": sorted(set(body.connect_hosts)), "u": url, "p": row.id})
        if body.roles is not None:
            _set_roles(conn, row.id, m, body.roles)
        if body.group_ids is not None:
            _set_groups(conn, row.id, body.group_ids)
        _set_private(conn, row.id, m, body.private_group)
        _set_bound(conn, row.id, body, effective_scopes(body.scopes, m))
        wanted = body.access
        if old is None and wanted is None and access.read(conn, access.PLUGIN, row.id) == access.NOBODY:
            wanted = access.EVERYONE
        _set_access(conn, p.member_id, row.id, wanted, m)
        audit.write(conn, p.member_id, "plugin.approve", "plugin", row.id, note=slug, before=before,
                    after={**_snapshot(conn, row.id), "version": m.version})
        created = _activate(conn, p.member_id, row, row.pending_version, m, issue=True)
    return {"slug": slug, "version": m.version, "state": "active", "status": row.status, **created}


@router.delete("/{slug}/pending")
def reject(slug: str, p: CurrentPrincipal, version: str | None = None) -> dict:
    """Die wartende Fassung nicht übernehmen; die aktive läuft weiter. Eine nie freigegebene Installation hat keine
    andere Fassung und lässt sich nur entfernen."""
    with _open_managed(p, slug) as (conn, row, _):
        _active(conn, row)
        if row.pending_version is None:
            raise Problem(409, "nothing_to_approve", "Es wartet keine Fassung auf eine Freigabe")
        m = _manifest(conn, row.pending_version)
        if version is not None and version != m.version:
            raise Problem(409, "version_changed", "Inzwischen wartet eine andere Fassung. Bitte neu ansehen")
        conn.execute(text("UPDATE plugin SET pending_version = NULL, updated_at = now() WHERE id = :p"), {"p": row.id})
        _prune(conn, row.id)
        audit.write(conn, p.member_id, "plugin.reject", "plugin", row.id, note=slug, after={"version": m.version})
    return {"slug": slug, "rejected": m.version}


@router.patch("/{slug}")
def change(slug: str, body: PatchIn, p: CurrentPrincipal) -> dict:
    """Zieht der Dienst auf einen anderen Host, stehen neues Token und Geheimnis einmalig in der Antwort."""
    with _open_managed(p, slug) as (conn, row, full):
        if not full and body.model_fields_set - MANAGER_FIELDS:
            raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
        if not full and row.disabled_by_admin and body.status == "enabled":
            raise Problem(403, "disabled_by_admin",
                          "Ein Vereins-Admin hat dieses Plugin abgeschaltet. Nur Vereins-Admins schalten es wieder ein")
        m = _active(conn, row)
        _check_seen(row, body.updated_at)
        before = _snapshot(conn, row.id)
        if body.scopes is not None:
            _check_scopes(row, m, set(body.scopes))
            _grant(conn, row.id, set(body.scopes))
        if body.connect_hosts is not None:
            _check_hosts(m, set(body.connect_hosts))
            conn.execute(text("UPDATE plugin SET connect_hosts = :h WHERE id = :p"),
                         {"h": sorted(set(body.connect_hosts)), "p": row.id})
        if body.service_url is not None:
            conn.execute(text("UPDATE plugin SET service_url = :u WHERE id = :p"),
                         {"u": _service_url(row, m, body.service_url), "p": row.id})
        if body.roles is not None:
            _set_roles(conn, row.id, m, body.roles)
        if body.group_ids is not None:
            _set_groups(conn, row.id, body.group_ids)
        if full:
            _set_private(conn, row.id, m, body.private_group)
        _set_bound(conn, row.id, body, effective_scopes(row.scopes if body.scopes is None else body.scopes, m))
        if body.public is not None and body.public != row.public:
            if body.public and m.identity != "none":
                raise Problem(422, "identity_required", "Öffentlich geht nur ein Plugin, das niemanden erkennt")
            conn.execute(text("UPDATE plugin SET public = :v WHERE id = :p"), {"v": body.public, "p": row.id})
            audit.write(conn, p.member_id, "plugin.public", "plugin", row.id, note=slug,
                        before={"public": row.public}, after={"public": body.public})
        if full:
            _set_access(conn, p.member_id, row.id, body.access, m)
        if body.show_entries is not None:
            conn.execute(text("UPDATE plugin SET show_entries = :v WHERE id = :p"),
                         {"v": body.show_entries, "p": row.id})
        if body.update_check is not None:
            if body.update_check and m.update_url is None:
                raise Problem(409, "no_update_url", "Dieses Plugin nennt keine Adresse für Updates")
            conn.execute(text("UPDATE plugin SET update_check = :v WHERE id = :p"),
                         {"v": body.update_check, "p": row.id})
        if body.assistant is not None:
            conn.execute(text("UPDATE plugin SET assistant = :v WHERE id = :p"), {"v": body.assistant, "p": row.id})
        if body.public_forms is not None:
            _open_forms(conn, row.id, m, set(body.public_forms))
        # Schaltet ein Vereins-Admin ab, was ein Betreuer schon abgeschaltet hat, gilt ab dann die Sperre
        locked = body.status == "disabled" and (full or row.disabled_by_admin)
        if body.status is not None and (body.status, locked) != (row.status, row.disabled_by_admin):
            conn.execute(text("UPDATE plugin SET status = :s, disabled_by_admin = :l WHERE id = :p"),
                         {"s": body.status, "l": locked, "p": row.id})
            audit.write(conn, p.member_id, f"plugin.{'enable' if body.status == 'enabled' else 'disable'}", "plugin",
                        row.id, note=slug)
        conn.execute(text("UPDATE plugin SET updated_at = now() WHERE id = :p"), {"p": row.id})
        created = _sync(conn, p.member_id, slug, m, row.service_url)
        after = _snapshot(conn, row.id)
        own = {"public", "status"}  # haben eigene Einträge
        if {k: v for k, v in before.items() if k not in own} != {k: v for k, v in after.items() if k not in own}:
            audit.write(conn, p.member_id, "plugin.update", "plugin", row.id, note=slug, before=before, after=after)
    return {"slug": slug, "status": after["status"], **created}


def _update_url(p, slug: str) -> tuple[UUID, str, str]:
    with _open_managed(p, slug) as (conn, row, _):
        m = _active(conn, row)
        if m.update_url is None:
            raise Problem(409, "no_update_url", "Dieses Plugin nennt keine Adresse für Updates")
        return row.id, m.update_url, m.version


@router.post("/{slug}/update/check")
def check_update(slug: str, p: CurrentPrincipal) -> dict:
    """Jetzt nach einer neuen Fassung suchen. Installiert nichts."""
    plugin, url, version = _update_url(p, slug)
    result = updates.look(url, version)
    with _open_managed(p, slug) as (conn, _, _):
        updates.note(conn, plugin, url, result)
    return {"found": result["found"], "error": result["error"] and phrase(result["error"])}


class UpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Annotated[str, StringConstraints(max_length=20)]


@router.post("/{slug}/update")
def update(slug: str, body: UpdateIn, p: CurrentPrincipal) -> dict:
    """Die gefundene Fassung holen und wie eine hochgeladene behandeln (`active` oder `review`)."""
    _, url, _ = _update_url(p, slug)
    raw = updates.download(url, body.version)
    return _upload(p, raw, raw[:2] == b"PK", slug)


@router.post("/{slug}/rollback")
def rollback(slug: str, p: CurrentPrincipal) -> dict:
    """Zur vorherigen Fassung. Darf sie mehr als die aktive, wartet auch sie auf die Freigabe."""
    with _open_managed(p, slug) as (conn, row, _):
        if row.previous_version is None:
            raise Problem(409, "no_previous", "Es gibt keine vorherige Fassung")
        m = _manifest(conn, row.previous_version)
        audit.write(conn, p.member_id, "plugin.rollback", "plugin", row.id, note=slug, after={"version": m.version})
        state, wider = _propose(conn, p.member_id, row, row.previous_version, m)
    return {"id": str(row.id), "slug": slug, "version": m.version, "state": state, "status": row.status,
            "manifest": _public(m), "widened": wider}


@router.delete("/{slug}")
def remove(slug: str, p: CurrentPrincipal, events: Literal["keep", "cancel"] = "keep") -> dict:
    """Entfernen samt Daten. Zuletzt erfährt es der Dienst (`PluginUninstalled`), dann löscht der Worker das Konto.
    Termine bleiben mit dem Namen des Plugins stehen; mit `cancel` entfallen die künftigen."""
    with _open(p, slug) as (conn, row):
        cancelled = service_events.let_go(conn, row.account_id, cancel=events == "cancel")
        emit(conn, "PluginUninstalled", "plugin", row.id, p.member_id, {"slug": slug, "account_id": row.account_id})
        audit.write(conn, p.member_id, "plugin.remove", "plugin", row.id, note=slug,
                    before={**_snapshot(conn, row.id), "slug": slug},
                    after={"events": events, "events_cancelled": cancelled})
        conn.execute(text("SELECT cf_plugin_remove(:p)"), {"p": row.id})
    return {"slug": slug, "removed": True}


@router.post("/{slug}/adopt-events")
def adopt_events(slug: str, p: CurrentPrincipal) -> dict:
    """Termine einer früheren Installation übernehmen. Ohne das legte der Dienst sie ein zweites Mal an."""
    with _open(p, slug) as (conn, row):
        n = service_events.adopt(conn, slug, row.account_id)
        audit.write(conn, p.member_id, "plugin.adopt_events", "plugin", row.id, note=slug, after={"events": n})
    return {"slug": slug, "adopted": n}


# ---------------------------------------------------------------- Zugang des Dienstes


class TokenIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revoke: bool = False


def _need_service(conn: Connection, row) -> None:
    if _active(conn, row).service is None:
        raise Problem(409, "no_service", "Dieses Plugin hat keinen Dienst")


@router.post("/{slug}/token", status_code=201)
def rotate_token(slug: str, p: CurrentPrincipal, body: TokenIn | None = None) -> dict:
    """Neues Token, nur in dieser Antwort. Bisherige gelten noch einen Tag, damit der Dienst in Ruhe umstellen kann."""
    revoke = body is not None and body.revoke
    with _open(p, slug) as (conn, row):
        _need_service(conn, row)
        conn.execute(text("""UPDATE service_token SET revoked_at = CASE WHEN :now THEN now() END,
                               expires_at = CASE WHEN :now THEN expires_at ELSE least(expires_at, :end) END
                             WHERE account_id = :a AND revoked_at IS NULL"""),
                     {"now": revoke, "end": datetime.now(UTC) + TOKEN_GRACE, "a": row.account_id})
        out = _issue(conn, p.member_id, row.account_id)
        audit.write(conn, p.member_id, "plugin.token", "plugin", row.id, note=slug,
                    after={"expires_at": out["token_expires_at"], "revoked": revoke})
    return out


@router.post("/{slug}/webhook-secret", status_code=201)
def rotate_secret(slug: str, p: CurrentPrincipal) -> dict:
    with _open(p, slug) as (conn, row):
        _need_service(conn, row)
        out = _renew_secret(conn, row.account_id)
        audit.write(conn, p.member_id, "plugin.webhook_secret", "plugin", row.id, note=slug)
    return out


@router.post("/{slug}/webhook/enable")
def enable_webhook(slug: str, p: CurrentPrincipal) -> dict:
    with _open_managed(p, slug) as (conn, row, _):
        _need_service(conn, row)
        conn.execute(text("""UPDATE webhook_subscription SET disabled_at = NULL, disabled_reason = NULL, failures = 0,
                               updated_at = now() WHERE account_id = :a"""), {"a": row.account_id})
        audit.write(conn, p.member_id, "plugin.webhook_enable", "plugin", row.id, note=slug)
    return {"slug": slug, "enabled": True}


# ---------------------------------------------------------------- Einstellungen


class SettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    values: dict[Key, bool | int | float | str | None] = Field(max_length=40)  # null: Wert löschen


def _fits(s: Setting, v: object) -> bool:
    if s.type == "boolean":
        return isinstance(v, bool)
    if s.type == "number":
        return isinstance(v, int | float) and not isinstance(v, bool) and abs(v) < 1e15
    if s.type == "select":
        return v in [o.value for o in s.options or []]
    return isinstance(v, str) and 0 < len(v) <= MAX_TEXT and "\x00" not in v


def _settings(conn: Connection, plugin: UUID, m: Manifest) -> list[dict]:
    stored = {r.key: r for r in conn.execute(
        text("SELECT key, value, secret_enc IS NOT NULL AS secret FROM plugin_setting WHERE plugin_id = :p"),
        {"p": plugin})}
    out = []
    for s in m.settings:
        r = stored.get(s.key)
        right_kind = r is not None and r.secret == (s.type == "secret")
        out.append({**s.model_dump(mode="json", exclude_none=True), "set": right_kind,
                    "value": r.value if right_kind and s.type != "secret" else None})
    return out


@router.get("/{slug}/settings")
def get_settings(slug: str, p: CurrentPrincipal) -> dict:
    """Werte; von einem Geheimnis nur, ob es gesetzt ist"""
    with _open_managed(p, slug) as (conn, row, _):
        return {"settings": _settings(conn, row.id, _active(conn, row))}


@router.put("/{slug}/settings")
def put_settings(slug: str, body: SettingsIn, p: CurrentPrincipal) -> dict:
    """Nur die genannten Schlüssel ändern sich."""
    with _open_managed(p, slug) as (conn, row, _):
        m = _active(conn, row)
        kinds = {s.key: s for s in m.settings}
        for key, v in body.values.items():
            s = kinds.get(key)
            if s is None:
                raise Problem(422, "invalid_setting", "Diese Einstellung gibt es nicht")
            if v is None and s.required:
                raise Problem(422, "setting_required", "Diese Einstellung ist Pflicht", key=key)
            if v is not None and not _fits(s, v):  # der Wert selbst steht nie im Fehler
                raise Problem(422, "invalid_setting", "Der Wert passt nicht zu dieser Einstellung", key=key)
            conn.execute(text("DELETE FROM plugin_setting WHERE plugin_id = :p AND key = :k"), {"p": row.id, "k": key})
            if v is not None:
                secret = s.type == "secret"
                conn.execute(text("""INSERT INTO plugin_setting (plugin_id, key, value, secret_enc)
                                     VALUES (:p, :k, CAST(:v AS jsonb), :s)"""),
                             {"p": row.id, "k": key, "v": None if secret else webhooks.dumps(v),
                              "s": fernet().encrypt(str(v).encode()).decode() if secret else None})
        if body.values:
            keys = sorted(body.values)
            audit.write(conn, p.member_id, "plugin.settings", "plugin", row.id, note=slug, after={"keys": keys})
            emit(conn, "PluginSettingsChanged", "plugin", row.id, p.member_id,
                 {"slug": slug, "account_id": row.account_id})  # nie Werte, auch keine Namen
        return {"settings": _settings(conn, row.id, m)}


# ---------------------------------------------------------------- Übersicht


@router.get("")
def overview(p: CurrentPrincipal) -> dict:
    """Vereins-Admins sehen alle, Betreuer ihre. `all`: darf auch neue hochladen"""
    with _manage_tx(p) as (conn, full):
        rows = conn.execute(text("""
            SELECT p.*, a.name AS account_name, a.events_blocked_at, pv.version AS previous,
              (SELECT count(*) FROM event_source s WHERE s.account_id = a.id AND s.withdrawn_at IS NULL) AS own_events,
              ARRAY(SELECT rudel_id FROM plugin_group g WHERE g.plugin_id = p.id ORDER BY 1) AS group_ids,
              (SELECT max(t.expires_at) FROM service_token t
               WHERE t.account_id = p.account_id AND t.revoked_at IS NULL) AS token_expires_at,
              (SELECT max(t.last_used_at) FROM service_token t WHERE t.account_id = p.account_id) AS token_used_at,
              s.url, s.failures, s.disabled_at AS hook_disabled_at,
              (SELECT count(*) FROM webhook_delivery d WHERE d.account_id = p.account_id AND d.status = 'pending'
                 AND d.event_type = ANY(:del)) AS deletions_open,
              (SELECT count(*) FROM webhook_delivery d WHERE d.account_id = p.account_id AND d.status = 'failed'
                 AND d.event_type = ANY(:del)) AS deletions_failed
            FROM plugin p JOIN service_account a ON a.id = p.account_id
            LEFT JOIN plugin_version pv ON pv.id = p.previous_version
            LEFT JOIN webhook_subscription s ON s.account_id = p.account_id
            ORDER BY lower(a.name)"""), {"del": sorted(webhooks.DELETIONS)}).all()
        roles = _roles_of(conn, [r.id for r in rows])
        plugins = [_out(conn, r, roles.get(r.id, {})) for r in rows if r.status != "removing"]
        rights: dict = {"admin": full, "all": full or conn.execute(text("SELECT cf_manages_plugins()")).scalar_one()}
        if full:
            rights["managers"] = _managers(conn, access.PLUGINS_MANAGE)
            for x in plugins:
                x["managers"] = _managers(conn, access.PLUGIN_MANAGE, UUID(x["id"]))
    return {**rights, "plugins": plugins,
            "removing": [{"id": str(r.id), "name": r.account_name, "since": _iso(r.updated_at)}
                         for r in rows if r.status == "removing"],
            "scopes": _scope_texts(), "events": _event_texts(),
            "own_hosts": sorted(own_hosts(settings.public_url, settings.sync_url))}


def _access_of(conn: Connection, r) -> Access:
    """Vor der ersten Freigabe gilt als Vorschlag „Alle“, auch wenn ein Betreuer das Plugin hochgeladen hat."""
    found = access.read(conn, access.PLUGIN, r.id)
    return access.EVERYONE if r.active_version is None and found == access.NOBODY else found


def _managers(conn: Connection, target: str, plugin: UUID | None = None) -> dict:
    return access.read(conn, target, plugin).model_dump(mode="json", include={"club_roles", "member_ids"})


class ManagersIn(BaseModel):
    """Vereinsrollen und Personen, die Plugins betreuen; Gruppen nicht, denn dort nehmen andere Leute auf"""

    model_config = ConfigDict(extra="forbid")
    club_roles: list[UUID] = Field(max_length=50)
    member_ids: list[UUID] = Field(max_length=200)

    def access(self) -> Access:
        return access.NOBODY.model_copy(update={"club_roles": self.club_roles, "member_ids": self.member_ids})


@router.put("/managers")
def set_managers(body: ManagersIn, p: CurrentPrincipal) -> dict:
    """Wer alle Plugins betreut und neue hochlädt"""
    with admin_tx(p) as conn:
        access.write(conn, p.member_id, access.PLUGINS_MANAGE, body.access())
        return _managers(conn, access.PLUGINS_MANAGE)


@router.put("/{slug}/managers")
def set_plugin_managers(slug: str, body: ManagersIn, p: CurrentPrincipal) -> dict:
    with _open(p, slug) as (conn, row):
        access.write(conn, p.member_id, access.PLUGIN_MANAGE, body.access(), row.id)
        return _managers(conn, access.PLUGIN_MANAGE, row.id)


def _container(slug: str, m: Manifest | None) -> str | None:
    """Dienst neben clubforge: eingerichtet (`ready`) wird er auf dem Server mit deploy/plugin.sh, nie von hier aus. Das
    hieße Docker-Zugriff für die API."""
    if m is None or m.service is None or m.service.mode != "proxied":
        return None
    return "ready" if f"plugin-{slug}:8080" in plugin_internal_hosts() else "missing"


def _out(conn: Connection, r, roles: dict) -> dict:
    active = _manifest(conn, r.active_version) if r.active_version else None
    pending = _manifest(conn, r.pending_version) if r.pending_version else None
    m = active or pending
    assert m is not None  # ohne Fassung entsteht kein Plugin
    service = active is not None and active.service is not None
    return {
        "id": str(r.id), "slug": r.slug, "name": m.name.model_dump(exclude_none=True), "status": r.status,
        "disabled_by_admin": r.disabled_by_admin,
        "version": active.version if active else None, "previous_version": r.previous,
        "manifest": _public(active) if active else None,
        "pending": {"version": pending.version, "manifest": _public(pending),
                    "widened": widened(active, pending) if active else []} if pending else None,
        "scopes": r.scopes, "effective_scopes": sorted(effective_scopes(r.scopes, active)) if active else [],
        "connect_hosts": sorted(effective_hosts(r.connect_hosts, active)) if active else [],
        "service_url": r.service_url, "container": _container(r.slug, active or pending),
        "public": r.public, "show_entries": r.show_entries,
        "assistant": r.assistant,
        "public_forms": [f.id for f in active.public_forms if public_form.is_open(active, f, r.public_forms)]
        if active else [],
        "updates": {"check": r.update_check, "checked_at": _iso(r.update_checked_at), "found": r.update_found,
                    "error": r.update_error and phrase(r.update_error)}
        if active and active.update_url else None,
        "roles": roles, "group_ids": [str(g) for g in r.group_ids],
        "groups_bound": r.groups_bound, "private_group": r.private_group and str(r.private_group),
        "access": _access_of(conn, r).model_dump(mode="json"),
        "settings_missing": [s["key"] for s in _settings(conn, r.id, active) if s.get("required") and not s["set"]]
        if active else [],
        "token": {"expires_at": _iso(r.token_expires_at), "last_used_at": _iso(r.token_used_at),
                  "expires_soon": r.token_expires_at is None or r.token_expires_at < datetime.now(UTC) + TOKEN_WARN}
        if service else None,
        "webhook": {"url": r.url, "failures": r.failures, "disabled_at": _iso(r.hook_disabled_at)}
        if service and r.url else None,
        "events": {"own": r.own_events, "earlier": service_events.unbound(conn, r.slug),
                   "account_id": str(r.account_id), "blocked_at": _iso(r.events_blocked_at)},
        "deletions": {"open": r.deletions_open, "failed": r.deletions_failed},
        "created_at": _iso(r.created_at), "updated_at": _iso(r.updated_at)}


def _say(label: Label | None) -> str | None:
    """Text in der Sprache der Anfrage mit dem Gruppenbegriff des Vereins"""
    en = current_locale() == "en"
    group = club_config.term("group", club_config.cached(), locale="en" if en else "de")
    return None if label is None else fmt(label.en if en else label.de, group)


def _event_texts() -> list[dict]:
    """Ereignisse in Worten; `always` bekommt jeder Dienst, auch wenn das Manifest sie nicht nennt"""
    return [{"type": k, "label": _say(v), "always": k in ALWAYS_SENT} for k, v in EVENTS.items()]


def _scope_texts() -> list[dict]:
    """Rechte in Klartext"""
    return [{"scope": s.key, "kind": s.kind, "label": _say(s.label), "allows": _say(s.allows),
             "warning": _say(s.warning), "requires": list(s.requires), "groups": s.groups}
            for s in SCOPES.values()]
