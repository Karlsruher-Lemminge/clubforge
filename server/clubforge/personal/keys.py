"""Persönliche API-Keys (Entwurf 0.9 § 4): anlegen und widerrufen unter „Ich“, Freigabe in der Verwaltung.

Alles über REST, nie als Command: `command_log` speichert Antworten, und der Key erscheint genau einmal. Anlegen
verlangt eine frische Anmeldung (`auth.login_age`, dort steht auch, was sie nicht leistet). Widerrufen geht immer, auch
bei ausgeschaltetem Modul. Verbundene Assistenten (oauth.py) stehen daneben und enden hier ebenso."""

import secrets
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Connection, text

from .. import access, audit, club_config
from ..access import Access
from ..auth import CurrentPrincipal, hold_account, login_age, require_fresh_login
from ..db import tx
from ..errors import Problem
from ..ids import uuid7
from ..integrations import admin_tx, no_store, token_hash
from ..outbox import emit
from . import MODULE, RIGHTS, Right, oauth, target
from .principal import KEY_PREFIX

MAX_KEYS = 10

me_router = APIRouter(prefix="/api/v1/me/personal-keys", dependencies=[Depends(no_store)])
admin_router = APIRouter(prefix="/api/v1/admin/personal-access", dependencies=[Depends(no_store)])


class KeyOut(BaseModel):
    id: UUID
    name: str
    rights: list[Right]
    created_at: datetime
    expires_at: datetime
    last_used_at: datetime | None


class ConnectionOut(BaseModel):
    id: UUID
    name: str  # wie der Assistent sich nennt
    host: str  # Server, der für ihn bürgt
    rights: list[Right]
    created_at: datetime
    last_used_at: datetime | None


class KeysOut(BaseModel):
    enabled: bool  # Modul an
    allowed: list[Right]  # was der Verein der Person freigibt
    fresh: bool  # Anmeldung neu genug, um einen Key anzulegen
    provider_stale: bool  # nur deshalb nicht, weil der Anbieter zuletzt nicht neu gefragt hat
    max: int
    keys: list[KeyOut]
    mcp_url: str | None  # Adresse für den Assistenten, solange er sich verbinden darf
    connections: list[ConnectionOut]


class KeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    rights: Annotated[set[Right], Field(min_length=1)]
    days: Literal[30, 90, 365]


class NewKey(KeyOut):
    key: str  # nur in dieser Antwort


ACTIVE = "revoked_at IS NULL AND expires_at > now()"
COLS = "id, name, rights, created_at, expires_at, last_used_at"
HOST = "split_part(split_part(c.client_id, '/', 3), ':', 1)"


def _allowed(conn: Connection, member: UUID) -> list[Right]:
    return [r for r in RIGHTS if access.may_use(conn, target(r), member)]


@me_router.get("")
def my_keys(p: CurrentPrincipal) -> KeysOut:
    with tx(p.member_id) as conn:
        rows = conn.execute(text(f"SELECT {COLS} FROM personal_key WHERE member_id = :m AND {ACTIVE} "
                                 "ORDER BY created_at DESC, id DESC"), {"m": p.member_id}).mappings()
        linked = conn.execute(text(f"""SELECT c.id, c.client_name AS name, {HOST} AS host, c.rights, c.created_at,
                                              c.last_used_at FROM oauth_connection c
                                       WHERE c.member_id = :m AND c.app_id IS NULL AND {ACTIVE}
                                       ORDER BY c.created_at DESC, c.id DESC"""),
                              {"m": p.member_id}).mappings()
        cfg = club_config.load(conn)
        age = login_age(conn, p.session_id)
        return KeysOut(enabled=club_config.modules(cfg)[MODULE],
                       mcp_url=oauth.resource() if oauth.available(conn) and club_config.assistants(cfg) else None,
                       connections=[ConnectionOut(**r) for r in linked],
                       allowed=_allowed(conn, p.member_id), fresh=age == "fresh", provider_stale=age == "provider",
                       max=MAX_KEYS,
                       keys=[KeyOut(**r) for r in rows])


@me_router.post("", status_code=201)
def create_key(body: KeyIn, p: CurrentPrincipal) -> NewKey:
    raw, kid = KEY_PREFIX + secrets.token_urlsafe(32), uuid7()
    with tx(p.member_id) as conn:
        club_config.require_module(conn, MODULE)
        hold_account(conn, p.session_id)
        require_fresh_login(conn, p.session_id)
        if not body.rights <= set(_allowed(conn, p.member_id)):
            raise Problem(403, "right_not_granted", "Dieses Recht gibt dir der Verein nicht frei. Wende dich an die "
                                                    "Vereins-Admins.")
        # zwei Anfragen zugleich: nacheinander zählen
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('cf_personal_key:' || :m, 0))"),
                     {"m": str(p.member_id)})
        if conn.execute(text(f"SELECT count(*) FROM personal_key WHERE member_id = :m AND {ACTIVE}"),
                        {"m": p.member_id}).scalar_one() >= MAX_KEYS:
            raise Problem(409, "too_many_keys", "Höchstens 10 Keys je Person. Widerrufe zuerst einen, den du nicht "
                                                "mehr brauchst.")
        rights = [r for r in RIGHTS if r in body.rights]
        conn.execute(text("""INSERT INTO personal_key (id, member_id, name, rights, token_hash, expires_at)
                             VALUES (:i, :m, :n, :r, :h, now() + make_interval(days => :d))"""),
                     {"i": kid, "m": p.member_id, "n": body.name, "r": rights, "h": token_hash(raw), "d": body.days})
        row = conn.execute(text(f"SELECT {COLS} FROM personal_key WHERE id = :i"), {"i": kid}).mappings().one()
        audit.write(conn, p.member_id, "personal_key.create", "personal_key", kid,
                    after={"name": body.name, "rights": rights, "expires_at": row["expires_at"]})
        # Glocke und Mail; Name und Ablauf liest der Consumer aus der Zeile
        emit(conn, "PersonalKeyCreated", "personal_key", kid, p.member_id, {"member_id": p.member_id})
    return NewKey(**row, key=raw)


def _revoke(conn: Connection, kid: UUID, actor: UUID, reason: Literal["self", "club_admin"]) -> None:
    own = "AND member_id = :a" if reason == "self" else ""  # Admins sehen unter RLS auch die Keys anderer
    k = conn.execute(text(f"SELECT name, member_id, revoked_at FROM personal_key WHERE id = :i {own} FOR UPDATE"),
                     {"i": kid, **({"a": actor} if own else {})}).one_or_none()
    if k is None:
        raise Problem(404, "key_not_found", "Diesen Key gibt es nicht")
    if k.revoked_at is not None:
        return
    conn.execute(text("UPDATE personal_key SET revoked_at = now(), revoked_reason = :r WHERE id = :i"),
                 {"i": kid, "r": reason})
    audit.write(conn, actor, "personal_key.revoke", "personal_key", kid,
                before={"name": k.name, "member_id": k.member_id})


@me_router.delete("/{key_id}", status_code=204)
def revoke_key(key_id: UUID, p: CurrentPrincipal) -> None:
    with tx(p.member_id) as conn:
        _revoke(conn, key_id, p.member_id, "self")


def _disconnect(conn: Connection, cid: UUID, actor: UUID, reason: Literal["self", "club_admin"]) -> None:
    own = "AND member_id = :a" if reason == "self" else ""
    c = conn.execute(text(f"""SELECT client_name, member_id, revoked_at FROM oauth_connection
                              WHERE id = :i {own} FOR UPDATE"""),
                     {"i": cid, **({"a": actor} if own else {})}).one_or_none()
    if c is None:
        raise Problem(404, "connection_not_found", "Diese Verbindung gibt es nicht")
    if c.revoked_at is not None:
        return
    conn.execute(text("UPDATE oauth_connection SET revoked_at = now(), revoked_reason = :r WHERE id = :i"),
                 {"i": cid, "r": reason})
    audit.write(conn, actor, "assistant.disconnect", "oauth_connection", cid,
                before={"name": c.client_name, "member_id": c.member_id})


@me_router.delete("/connections/{connection_id}", status_code=204)
def disconnect(connection_id: UUID, p: CurrentPrincipal) -> None:
    with tx(p.member_id) as conn:
        _disconnect(conn, connection_id, p.member_id, "self")


# ---------------------------------------------------------------- Verwaltung


class AdminKey(BaseModel):
    """Bewusst wenig: weder Rechte noch Ablauf, nur was zum Widerrufen nötig ist"""

    id: UUID
    name: str
    member_id: UUID
    member: str
    last_used_at: datetime | None


class AdminConnection(AdminKey):
    host: str
    back: str  # wohin es nach der Zustimmung zurückging, bei `local` das eigene Gerät
    local: bool


class AdminOut(BaseModel):
    enabled: bool
    grants: dict[Right, Access]
    keys: list[AdminKey]
    connections: list[AdminConnection]


@admin_router.get("")
def overview(p: CurrentPrincipal) -> AdminOut:
    with admin_tx(p) as conn:
        rows = conn.execute(text(f"""SELECT k.id, k.name, k.member_id, m.display_name AS member, k.last_used_at
                                     FROM personal_key k JOIN member m ON m.id = k.member_id
                                     WHERE {ACTIVE} ORDER BY m.display_name, k.name, k.id""")).mappings()
        linked = conn.execute(text(f"""SELECT c.id, c.client_name AS name, {HOST} AS host, c.member_id,
                                              c.redirect_host AS back, c.redirect_host = ANY(:l) AS local,
                                              m.display_name AS member, c.last_used_at
                                       FROM oauth_connection c JOIN member m ON m.id = c.member_id
                                       WHERE c.app_id IS NULL AND {ACTIVE}
                                       ORDER BY m.display_name, c.client_name, c.id"""),
                              {"l": list(oauth.LOCAL_HOSTS)}).mappings()
        return AdminOut(enabled=club_config.modules(club_config.load(conn))[MODULE],
                        connections=[AdminConnection(**r) for r in linked],
                        grants={r: access.read(conn, target(r)) for r in RIGHTS}, keys=[AdminKey(**r) for r in rows])


@admin_router.put("/grants/{right}")
def set_grant(right: Right, body: Access, p: CurrentPrincipal) -> Access:
    with admin_tx(p) as conn:
        access.write(conn, p.member_id, target(right), body)
        return access.read(conn, target(right))


@admin_router.delete("/keys/{key_id}", status_code=204)
def revoke_any(key_id: UUID, p: CurrentPrincipal) -> None:
    with admin_tx(p) as conn:
        _revoke(conn, key_id, p.member_id, "club_admin")


@admin_router.delete("/connections/{connection_id}", status_code=204)
def disconnect_any(connection_id: UUID, p: CurrentPrincipal) -> None:
    with admin_tx(p) as conn:
        _disconnect(conn, connection_id, p.member_id, "club_admin")
