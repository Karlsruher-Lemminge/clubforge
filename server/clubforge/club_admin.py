"""Verwaltung für Vereins-Admins (SPEC.md § 3.14): Abteilungen (F-ADM-01), Vereinsrollen (F-ADM-02), Mitglieder
(F-ADM-05), Orte (F-ADM-07), Neuindizierung der Suche (F-ADM-08), Audit-Log (F-ADM-09) und Logos (Marke im
Admin-Bereich).

Schreiben über Commands, nur Vereins-Admins; jede Aktion schreibt einen Audit-Eintrag (`club_config.audit`). Was nicht
alle Mitglieder sehen dürfen (E-Mail-Adressen, letzte Anmeldung, Sitzungen), liefert REST nur online an Admins
(`/api/v1/admin/members`). Rudel selbst verwalten die vorhandenen `rudel.*`-Commands (Vereins-Admins dürfen dort alles).
"""

import hashlib
import io
import re
from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Request, Response
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

from . import access, authz, club_config, files, svg
from .auth import CurrentPrincipal, end_login_tickets
from .auth_providers import keeps_login, login_ways, unlink_own
from .club_config import audit
from .config import settings
from .db import engine, tx
from .errors import Problem, phrase, say
from .ids import stable, uuid7
from .outbox import emit

router = APIRouter(prefix="/api/v1")

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


def _admin(conn: Connection, actor: UUID) -> None:
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Nur Vereins-Admins dürfen das")


def _row(conn: Connection, table: str, rid: UUID, cols: str) -> dict:
    row = conn.execute(text(f"SELECT {cols} FROM {table} WHERE id = :id FOR UPDATE"), {"id": rid}).mappings().first()
    if row is None:
        raise Problem(404, "not_found", "Nicht gefunden")
    return {k: (str(v) if isinstance(v, UUID) else v) for k, v in row.items()}


def _unique(conn: Connection, table: str, name: str, rid: UUID) -> None:
    if conn.execute(text(f"SELECT 1 FROM {table} WHERE lower(name) = lower(:n) AND id <> :id"),
                    {"n": name, "id": rid}).first():
        raise Problem(409, "name_taken", say("detail.name_taken", "„{name}“ gibt es schon", name=name))


# ---------------------------------------------------------------- Abteilungen (F-ADM-01)

class DepartmentCreate(BaseModel):
    id: UUID
    name: Name


class DepartmentUpdate(BaseModel):
    id: UUID
    name: Name


class DepartmentSort(BaseModel):
    ids: list[UUID] = Field(min_length=1, max_length=100)


def department_create(conn: Connection, actor: UUID, cmd: DepartmentCreate) -> dict:
    _admin(conn, actor)
    if conn.execute(text("SELECT 1 FROM department WHERE id = :id"), {"id": cmd.id}).first():
        return {"id": str(cmd.id)}
    _unique(conn, "department", cmd.name, cmd.id)
    sort = conn.execute(text("SELECT coalesce(max(sort), 0) + 1 FROM department")).scalar()
    conn.execute(text("INSERT INTO department (id, name, sort) VALUES (:id, :n, :s)"),
                 {"id": cmd.id, "n": cmd.name, "s": sort})
    audit(conn, actor, "department.create", "department", cmd.id, after={"name": cmd.name})
    return {"id": str(cmd.id)}


def department_update(conn: Connection, actor: UUID, cmd: DepartmentUpdate) -> dict:
    _admin(conn, actor)
    before = _row(conn, "department", cmd.id, "name")
    _unique(conn, "department", cmd.name, cmd.id)
    conn.execute(text("UPDATE department SET name = :n, updated_at = now() WHERE id = :id"),
                 {"id": cmd.id, "n": cmd.name})
    audit(conn, actor, "department.update", "department", cmd.id, before=before, after={"name": cmd.name})
    return {"id": str(cmd.id)}


def department_sort(conn: Connection, actor: UUID, cmd: DepartmentSort) -> dict:
    """Reihenfolge wie übergeben; nicht genannte Abteilungen kommen danach."""
    _admin(conn, actor)
    before = [str(i) for i in conn.execute(text("SELECT id FROM department ORDER BY sort, name")).scalars()]
    order = list(dict.fromkeys(str(i) for i in cmd.ids)) + [i for i in before if i not in {str(x) for x in cmd.ids}]
    for pos, did in enumerate(order, start=1):
        conn.execute(text("UPDATE department SET sort = :s, updated_at = now() WHERE id = :id AND sort <> :s"),
                     {"id": did, "s": pos})
    audit(conn, actor, "department.sort", "department", None, before=before, after=order)
    return {"ids": order}


# ---------------------------------------------------------------- Vereinsrollen (F-ADM-02)

class RoleCreate(BaseModel):
    id: UUID
    name: Name
    description: Text | None = None
    show_in_profile: bool = True
    show_as_contact: bool = True  # steht unter „Ansprechpersonen“, wenn auch im Profil sichtbar (F-MEM-06)
    may_send_important: bool = False  # darf Neuigkeiten als „Wichtig“ senden (F-NEWS-01)


class RoleUpdate(BaseModel):
    id: UUID
    name: Name
    description: Text | None = None
    show_in_profile: bool
    show_as_contact: bool | None = None  # ältere Apps kennen es nicht: bleibt, wie es ist
    may_send_important: bool


class RoleRef(BaseModel):
    id: UUID


class MemberRoles(BaseModel):
    member_id: UUID
    role_ids: list[UUID] = Field(max_length=50)


ROLE_COLS = "name, description, show_in_profile, show_as_contact, may_send_important"


def role_create(conn: Connection, actor: UUID, cmd: RoleCreate) -> dict:
    _admin(conn, actor)
    if conn.execute(text("SELECT 1 FROM club_role WHERE id = :id"), {"id": cmd.id}).first():
        return {"id": str(cmd.id)}
    _unique(conn, "club_role", cmd.name, cmd.id)
    conn.execute(text("""INSERT INTO club_role (id, name, description, show_in_profile, show_as_contact,
                                                may_send_important, sort)
                         SELECT :id, :n, :d, :p, :c, :i, coalesce(max(sort), 0) + 1 FROM club_role"""),
                 {"id": cmd.id, "n": cmd.name, "d": cmd.description or None, "p": cmd.show_in_profile,
                  "c": cmd.show_as_contact, "i": cmd.may_send_important})
    audit(conn, actor, "club_role.create", "club_role", cmd.id, after=cmd.model_dump(mode="json", exclude={"id"}))
    return {"id": str(cmd.id)}


def role_update(conn: Connection, actor: UUID, cmd: RoleUpdate) -> dict:
    _admin(conn, actor)
    before = _row(conn, "club_role", cmd.id, ROLE_COLS)
    if cmd.show_as_contact is None:
        cmd = cmd.model_copy(update={"show_as_contact": before["show_as_contact"]})
    _unique(conn, "club_role", cmd.name, cmd.id)
    conn.execute(text("""UPDATE club_role SET name = :n, description = :d, show_in_profile = :p,
                                              show_as_contact = :c, may_send_important = :i, updated_at = now()
                         WHERE id = :id"""),
                 {"id": cmd.id, "n": cmd.name, "d": cmd.description or None, "p": cmd.show_in_profile,
                  "c": cmd.show_as_contact, "i": cmd.may_send_important})
    audit(conn, actor, "club_role.update", "club_role", cmd.id, before=before,
          after=cmd.model_dump(mode="json", exclude={"id"}))
    return {"id": str(cmd.id)}


def role_delete(conn: Connection, actor: UUID, cmd: RoleRef) -> dict:
    _admin(conn, actor)
    before = conn.execute(text(f"SELECT {ROLE_COLS} FROM club_role WHERE id = :id"), {"id": cmd.id}).mappings().first()
    if before is None:
        return {"id": str(cmd.id), "plugins": []}  # schon gelöscht
    plugins = access.plugins_of_role(conn, cmd.id)  # vor dem Löschen: Die Zeilen der Freigabe gehen mit
    holders = conn.execute(text("SELECT count(*) FROM cf_admin_member_roles() WHERE club_role_id = :id"),
                           {"id": cmd.id}).scalar()
    conn.execute(text("SELECT cf_delete_club_role(:id)"), {"id": cmd.id})
    audit(conn, actor, "club_role.delete", "club_role", cmd.id, before={**before, "members": holders})
    return {"id": str(cmd.id), "plugins": plugins}


def member_set_roles(conn: Connection, actor: UUID, cmd: MemberRoles) -> dict:
    _admin(conn, actor)
    _member(conn, cmd.member_id)
    roles = sorted({str(r) for r in cmd.role_ids})
    known = {str(r) for r in conn.execute(text("SELECT id FROM club_role WHERE id = ANY(:r)"),
                                          {"r": roles}).scalars()}
    if missing := [r for r in roles if r not in known]:
        raise Problem(422, "invalid_command", say("detail.unknown_role", "Unbekannte Rolle {role}", role=missing[0]))
    before = sorted(str(r) for r in conn.execute(
        text("SELECT club_role_id FROM cf_admin_member_roles() WHERE member_id = :m"), {"m": cmd.member_id}).scalars())
    if before != roles:
        google = conn.execute(text("SELECT cf_google_roles(:m)"), {"m": cmd.member_id}).scalars()
        if {str(r) for r in google} - {*roles}:
            raise Problem(409, "google_managed", "Diese Vereinsrolle kommt aus einer Google-Gruppe des Vereins. Ändern "
                                                 "lässt sie sich nur dort.")
        conn.execute(text("SELECT cf_set_member_roles(:m, CAST(:r AS uuid[]))"), {"m": cmd.member_id, "r": roles})
        audit(conn, actor, "member.set_roles", "member", cmd.member_id, before=before, after=roles)
    return {"member_id": str(cmd.member_id), "role_ids": roles}


# ---------------------------------------------------------------- Mitglieder (F-ADM-05)

class MemberAdmin(BaseModel):
    member_id: UUID
    admin: bool


class MemberRef(BaseModel):
    member_id: UUID


def _member(conn: Connection, mid: UUID):
    row = conn.execute(text("SELECT id, status, is_club_admin, app_blocked_at, app_deletion_at FROM member "
                            "WHERE id = :id"), {"id": mid}).first()
    if row is None:
        raise Problem(404, "not_found", "Mitglied nicht gefunden")
    return row


def check_not_last_admin(conn: Connection, member_id: UUID) -> None:
    """Auch vor dem Löschen des eigenen App-Kontos (app_account.py); wer das schon getan hat, zählt nicht mehr.
    NO KEY, weil FOR UPDATE auch Fremdschlüssel aufhält: Der Trigger der Anwesenheit sperrt danach Termine, während
    eine gleichzeitige Zusage den Termin schon hält und auf die Admin-Zeile wartet (Verklemmung)."""
    admins = conn.execute(text("""SELECT id FROM member WHERE is_club_admin AND status = 'active'
                                    AND app_blocked_at IS NULL AND app_deletion_at IS NULL
                                  ORDER BY id FOR NO KEY UPDATE""")).scalars().all()
    if admins == [member_id]:
        raise Problem(409, "last_admin", "Das ist die letzte Vereins-Admin-Person")


def member_set_club_admin(conn: Connection, actor: UUID, cmd: MemberAdmin) -> dict:
    """Vereins-Admin ja/nein. Die letzte aktive, nicht gesperrte Admin-Person kann das Recht nicht abgeben (sonst kann
    niemand mehr verwalten); die Sperre auf allen Admin-Zeilen verhindert, dass sich zwei gleichzeitig entziehen."""
    _admin(conn, actor)
    m = _member(conn, cmd.member_id)
    if m.is_club_admin == cmd.admin:
        return {"member_id": str(cmd.member_id), "admin": cmd.admin}
    if cmd.admin and m.status != "active":
        raise Problem(409, "member_inactive", "Nur aktive Mitglieder können Vereins-Admin werden")
    if cmd.admin and m.app_blocked_at is not None:
        raise Problem(409, "member_blocked", "Gesperrte Personen können nicht Vereins-Admin werden")
    if cmd.admin and m.app_deletion_at is not None:
        raise Problem(409, "app_deletion_pending", "Diese Person hat ihr App-Konto gelöscht")
    if not cmd.admin:
        check_not_last_admin(conn, cmd.member_id)
    # neu ernannt steht jede Person zuerst unter „Hilfe zur App“ (club_roles.member_set_app_help)
    conn.execute(text("UPDATE member SET is_club_admin = :a, app_help = true, updated_at = now() WHERE id = :id"),
                 {"id": cmd.member_id, "a": cmd.admin})
    audit(conn, actor, "member.set_club_admin", "member", cmd.member_id, before={"admin": not cmd.admin},
          after={"admin": cmd.admin})
    return {"member_id": str(cmd.member_id), "admin": cmd.admin}


class EndSessions(MemberRef):
    unlink_identities: bool = False


def member_end_sessions(conn: Connection, actor: UUID, cmd: EndSessions) -> dict:
    """Alle Sitzungen beenden: Refresh scheitert sofort, Zugriffstoken prüft die Sitzung bei jedem Aufruf (auth.py);
    der Sync läuft höchstens bis zum Ablauf des Tokens (5 Minuten) weiter. Mitteilungen enden mit: Die Abos hängen an
    keiner Sitzung und brächten sonst weiter Inhalte auf ein verlorenes Gerät. Ebenso die persönlichen Keys und
    verbundene Assistenten: Wer das Gerät hatte, könnte damit einen angelegt haben. Auch angefangene
    Anmeldungen (Einmal-Code, Link per Mail) gelten nicht mehr. Selbst verknüpfte Anmeldewege bleiben, außer mit
    `unlink_identities`: Über einen fremden käme man sofort wieder hinein, meist gehören sie aber der Person. Der
    Kalender-Link (iCal) bleibt gültig."""
    _admin(conn, actor)
    _member(conn, cmd.member_id)
    # wartet auf Anmeldungen, die gerade laufen (login_broker.check_member_may_login), und hält neue auf
    conn.execute(text("SELECT 1 FROM member WHERE id = :m FOR NO KEY UPDATE"), {"m": cmd.member_id})
    n = conn.execute(text("""UPDATE session SET revoked_at = now(), revoked_reason = 'admin'
                             WHERE member_id = :m AND revoked_at IS NULL"""), {"m": cmd.member_id}).rowcount
    devices = conn.execute(text("SELECT cf_end_push(:m)"), {"m": cmd.member_id}).scalar_one()
    keys = conn.execute(text("""UPDATE personal_key SET revoked_at = now(), revoked_reason = 'club_admin'
                                WHERE member_id = :m AND revoked_at IS NULL AND expires_at > now()"""),
                        {"m": cmd.member_id}).rowcount
    assistants = conn.execute(text("SELECT cf_oauth_end(:m)"), {"m": cmd.member_id}).scalar_one()
    unlinked = unlink_own(conn, actor, cmd.member_id) if cmd.unlink_identities else 0
    codes = end_login_tickets(conn, cmd.member_id)
    if n or devices or keys or assistants or unlinked or codes:
        audit(conn, actor, "member.end_sessions", "member", cmd.member_id,
              after={"sessions": n, "push_devices": devices, "keys": keys, "connections": assistants,
                     "identities": unlinked, "login_codes": codes})
    return {"member_id": str(cmd.member_id), "ended": n, "keys": keys, "assistants": assistants,
            "unlinked": unlinked}


class MemberAppAccess(BaseModel):
    member_id: UUID
    blocked: bool
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)] | None = None


def member_set_app_access(conn: Connection, actor: UUID, cmd: MemberAppAccess) -> dict:
    """App sperren oder entsperren (F-ADM-05) über `cf_set_app_access` aus der Moderation: gesperrt heißt keine
    Anmeldung, keine Sitzung, kein Sync. Die Sperre steht wie bei der Moderation als Maßnahme `block` (ohne Meldung)
    in member_sanction. Vereins-Admins lassen sich nicht sperren (erst das Recht entziehen). Entsperren hebt alle
    offenen Sperren auf, auch die aus Meldungen, und auch dann, wenn `app_blocked_at` schon leer ist."""
    _admin(conn, actor)
    if cmd.member_id == actor:
        raise Problem(403, "forbidden", "Dich selbst kannst du nicht sperren")
    m = conn.execute(text("SELECT app_blocked_at, is_club_admin FROM member WHERE id = :id FOR UPDATE"),
                     {"id": cmd.member_id}).one_or_none()
    if m is None:
        raise Problem(404, "not_found", "Mitglied nicht gefunden")
    if cmd.blocked:
        if m.app_blocked_at is not None:
            return {"member_id": str(cmd.member_id), "blocked": True}
        if m.is_club_admin:
            raise Problem(409, "member_is_admin", "Vereins-Admins lassen sich nicht sperren; erst das Recht entziehen")
        if not cmd.reason:
            raise Problem(422, "invalid_command", "Bitte einen Grund angeben")
        sid = uuid7()
        conn.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, created_by)
                             VALUES (:id, :m, 'block', :r, :a)"""),
                     {"id": sid, "m": cmd.member_id, "r": cmd.reason, "a": actor})
        emit(conn, "SanctionImposed", "member_sanction", sid, actor,
             {"id": sid, "member_id": cmd.member_id, "kind": "block", "rudel_id": None, "until": None,
              "reason": cmd.reason})
        after: dict = {"blocked": True, "reason": cmd.reason, "sanction": str(sid)}
    else:
        lifted = conn.execute(text("""UPDATE member_sanction SET lifted_at = now(), lifted_by = :a, updated_at = now()
                                      WHERE member_id = :m AND kind = 'block' AND lifted_at IS NULL RETURNING id"""),
                              {"m": cmd.member_id, "a": actor}).scalars().all()
        if m.app_blocked_at is None and not lifted:
            return {"member_id": str(cmd.member_id), "blocked": False}
        for sid in lifted:
            emit(conn, "SanctionLifted", "member_sanction", sid, actor, {"member_id": cmd.member_id, "kind": "block"})
        after = {"blocked": False, "lifted": [str(x) for x in lifted]}
    if not conn.execute(text("SELECT cf_set_app_access(:m, :b, :r)"),
                        {"m": cmd.member_id, "b": cmd.blocked, "r": cmd.reason if cmd.blocked else None}).scalar():
        raise Problem(403, "forbidden", "Nur Vereins-Admins dürfen das")
    if cmd.blocked:
        end_login_tickets(conn, cmd.member_id)
    audit(conn, actor, "member.set_app_access", "member", cmd.member_id,
          before={"blocked": m.app_blocked_at is not None}, after=after)
    return {"member_id": str(cmd.member_id), "blocked": cmd.blocked}


# ---------------------------------------------------------------- Orte (F-ADM-07)

class PlaceCreate(BaseModel):
    id: UUID
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    address: Text | None = None
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)


class PlaceUpdate(PlaceCreate):
    pass


class PlaceRef(BaseModel):
    id: UUID


PLACE_COLS = "name, address, lat, lon, archived_at"


def _place_values(cmd: PlaceCreate) -> dict:
    return {"id": cmd.id, "n": cmd.name, "a": cmd.address or None, "lat": cmd.lat, "lon": cmd.lon}


def place_create(conn: Connection, actor: UUID, cmd: PlaceCreate) -> dict:
    _admin(conn, actor)
    if conn.execute(text("SELECT 1 FROM place WHERE id = :id"), {"id": cmd.id}).first():
        return {"id": str(cmd.id)}
    conn.execute(text("""INSERT INTO place (id, name, address, lat, lon, created_by)
                         VALUES (:id, :n, :a, :lat, :lon, :by)"""), {**_place_values(cmd), "by": actor})
    audit(conn, actor, "place.create", "place", cmd.id, after=cmd.model_dump(mode="json", exclude={"id"}))
    return {"id": str(cmd.id)}


def place_update(conn: Connection, actor: UUID, cmd: PlaceUpdate) -> dict:
    _admin(conn, actor)
    before = _row(conn, "place", cmd.id, PLACE_COLS)
    conn.execute(text("""UPDATE place SET name = :n, address = :a, lat = :lat, lon = :lon, updated_at = now()
                         WHERE id = :id"""), _place_values(cmd))
    audit(conn, actor, "place.update", "place", cmd.id, before=_jsonable(before),
          after=cmd.model_dump(mode="json", exclude={"id"}))
    return {"id": str(cmd.id)}


def place_delete(conn: Connection, actor: UUID, cmd: PlaceRef) -> dict:
    """Löschen nur, wenn kein Event und keine Fahrt den Ort nutzt; sonst archivieren (bleibt an alten Terminen)."""
    _admin(conn, actor)
    if not conn.execute(text("SELECT 1 FROM place WHERE id = :id"), {"id": cmd.id}).first():
        return {"id": str(cmd.id)}
    before = _row(conn, "place", cmd.id, PLACE_COLS)
    used = conn.execute(text("""SELECT EXISTS (SELECT 1 FROM event WHERE place_id = :id)
                                    OR EXISTS (SELECT 1 FROM ride WHERE place_id = :id)"""), {"id": cmd.id}).scalar()
    if used:
        raise Problem(409, "place_in_use", "Der Ort wird verwendet; archivieren statt löschen")
    try:
        with conn.begin_nested():
            conn.execute(text("DELETE FROM place WHERE id = :id"), {"id": cmd.id})
    except IntegrityError:
        # Die Prüfung oben sieht nur Termine, die der Admin sehen darf (RLS); den Rest hält der Fremdschlüssel auf
        raise Problem(409, "place_in_use", "Der Ort wird verwendet; archivieren statt löschen") from None
    audit(conn, actor, "place.delete", "place", cmd.id, before=_jsonable(before))
    return {"id": str(cmd.id)}


def place_archive(conn: Connection, actor: UUID, cmd: PlaceRef) -> dict:
    _admin(conn, actor)
    before = _row(conn, "place", cmd.id, PLACE_COLS)
    if before["archived_at"] is None:
        conn.execute(text("UPDATE place SET archived_at = now(), updated_at = now() WHERE id = :id"), {"id": cmd.id})
        audit(conn, actor, "place.archive", "place", cmd.id, before=_jsonable(before))
    return {"id": str(cmd.id)}


def place_unarchive(conn: Connection, actor: UUID, cmd: PlaceRef) -> dict:
    _admin(conn, actor)
    before = _row(conn, "place", cmd.id, PLACE_COLS)
    if before["archived_at"] is not None:
        conn.execute(text("UPDATE place SET archived_at = NULL, updated_at = now() WHERE id = :id"), {"id": cmd.id})
        audit(conn, actor, "place.unarchive", "place", cmd.id, before=_jsonable(before))
    return {"id": str(cmd.id)}


def _jsonable(d: dict) -> dict:
    return {k: v.isoformat() if isinstance(v, datetime) else v for k, v in d.items()}


# ---------------------------------------------------------------- Suche (F-ADM-08)

class Empty(BaseModel):
    pass


def search_reindex(conn: Connection, actor: UUID, cmd: Empty) -> dict:
    """Auftrag an den Worker (reindex.py); der Eintrag im Audit-Log ist der Auftrag selbst."""
    _admin(conn, actor)
    audit(conn, actor, "search.reindex", "search", None)
    return {"queued": True}


HANDLERS: dict = {
    "department.create": (DepartmentCreate, department_create),
    "department.update": (DepartmentUpdate, department_update),
    "department.sort": (DepartmentSort, department_sort),
    "club_role.create": (RoleCreate, role_create),
    "club_role.update": (RoleUpdate, role_update),
    "club_role.delete": (RoleRef, role_delete),
    "member.set_roles": (MemberRoles, member_set_roles),
    "member.set_club_admin": (MemberAdmin, member_set_club_admin),
    "member.end_sessions": (EndSessions, member_end_sessions),
    "member.set_app_access": (MemberAppAccess, member_set_app_access),
    "place.create": (PlaceCreate, place_create),
    "place.update": (PlaceUpdate, place_update),
    "place.delete": (PlaceRef, place_delete),
    "place.archive": (PlaceRef, place_archive),
    "place.unarchive": (PlaceRef, place_unarchive),
    "search.reindex": (Empty, search_reindex),
}


# ---------------------------------------------------------------- REST: Freigaben

@router.get("/admin/club-roles/{role_id}/access")
def role_access(role_id: UUID, p: CurrentPrincipal) -> dict:
    """Was an dieser Vereinsrolle hängt, für die Rückfrage vor dem Löschen: Danach sind die Zeilen weg."""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        return {"plugins": access.plugins_of_role(conn, role_id), "personal": access.personal_of_role(conn, role_id),
                "apps": access.apps_of_role(conn, role_id)}


@router.post("/admin/access/count")
def access_count(body: access.Access, p: CurrentPrincipal) -> dict[str, int]:
    """Personen in einer Auswahl, die noch nicht gespeichert ist (Warnung bei wenigen, Plugins ohne Identität)"""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        return {"people": access.count(conn, body)}


# ---------------------------------------------------------------- REST: Mitglieder

class AdminMember(BaseModel):
    id: str
    display_name: str
    full_name: str
    email: str | None
    status: str
    is_club_admin: bool
    role_ids: list[str]
    rudel: list[str]
    grouped: bool  # auch bei privaten Gruppen, die `rudel` nicht nennt
    last_login_at: datetime | None
    # erste Anmeldung und Sichtbarkeit für andere (Migration 0047, `members.hidden_until_login`)
    first_login_at: datetime | None
    listed: bool
    sessions: int
    keys: int  # gültige persönliche Keys
    assistants: int  # verbundene Assistenten
    # selbst verknüpfte Anmeldewege [{label, created_at}] und ob die Person ohne sie noch hineinkommt
    own_identities: list[dict]
    own_identities_removable: bool
    # Arten des zweiten Schritts („passkey“, „totp“) und ob die Person einen braucht
    second_factor: list[str]
    second_factor_required: bool
    app_blocked_at: datetime | None
    app_blocked_reason: str | None
    app_deletion_at: datetime | None  # App-Konto gelöscht, 30 Tage Bedenkzeit (Migration 0050)
    # offene Sperren (Maßnahme `block`), für die Rückfrage beim Entsperren
    blocks: list[dict]


@router.get("/admin/members")
def admin_members(p: CurrentPrincipal, q: str = "", limit: int = 50, offset: int = 0, never: bool = False,
                  ungrouped: bool = False) -> dict:
    """Mitgliederliste für Admins (F-ADM-05): Suche über Name und E-Mail, Status (nur lesbar), Rollen, Gruppen
    (private nur als `grouped`, wenn die Admin-Person nicht darin ist), letzte Anmeldung und offene Sitzungen.
    `active_admins` zählt die aktiven, nicht gesperrten Vereins-Admins (wie der Schutz in `member_set_club_admin`);
    ist es nur eine, warnt der Admin-Bereich, weil Meldungen gegen sie sonst niemand prüft.
    `never`: nur aktive Mitglieder, die sich noch nie angemeldet haben; `ungrouped`: nur aktive ohne Gruppe
    („Alle Mitglieder“ und archivierte zählen nicht). `counts` gilt ohne Suche."""
    limit = max(1, min(limit, 200))
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        pattern = f"%{q.strip().lower()}%"
        # E-Mail und Sperrgrund nur über cf_member_private (Spaltenrechte auf member, Migration 0043)
        flt = """(lower(m.display_name) LIKE :q OR lower(coalesce(pv.email, '')) LIKE :q)
                 AND (NOT :never OR (m.status = 'active' AND m.first_login_at IS NULL))
                 AND (NOT :ungrouped OR (m.status = 'active'
                      AND NOT EXISTS (SELECT 1 FROM grp WHERE grp.member_id = m.id)))"""
        cte = "WITH grp AS MATERIALIZED (SELECT member_id, name FROM cf_admin_memberships())"
        params = {"q": pattern, "never": never, "ungrouped": ungrouped}
        total = conn.execute(text(f"""{cte} SELECT count(*) FROM member m
                                      LEFT JOIN cf_member_private() pv ON pv.id = m.id WHERE {flt}"""), params).scalar()
        counts = conn.execute(text(f"""{cte}
            SELECT count(*) AS "all",
                   count(*) FILTER (WHERE m.status = 'active' AND m.first_login_at IS NULL) AS never,
                   count(*) FILTER (WHERE m.status = 'active' AND m.id NOT IN (SELECT member_id FROM grp)) AS ungrouped
            FROM member m""")).mappings().one()
        rows = conn.execute(
            text(f"""{cte}
                    SELECT m.id, m.display_name,
                           concat_ws(' ', nullif(m.first_name, ''), nullif(m.last_name, '')) AS full_name,
                           pv.email, m.status, m.is_club_admin, m.app_blocked_at,
                           m.app_deletion_at,
                           m.first_login_at, m.listed,
                           pv.app_blocked_reason,
                           coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'reason', b.reason,
                                                                         'report_id', b.report_id,
                                                                         'created_at', b.created_at)
                                                      ORDER BY b.created_at)
                                     FROM member_sanction b WHERE b.member_id = m.id AND b.kind = 'block'
                                       AND b.lifted_at IS NULL), '[]'::jsonb) AS blocks,
                           (SELECT max(s.last_used_at) FROM session s WHERE s.member_id = m.id) AS last_login_at,
                           (SELECT count(*) FROM session s WHERE s.member_id = m.id AND s.revoked_at IS NULL
                              AND s.expires_at > now()) AS sessions,
                           (SELECT count(*) FROM personal_key k WHERE k.member_id = m.id AND k.revoked_at IS NULL
                              AND k.expires_at > now()) AS keys,
                           (SELECT count(*) FROM oauth_connection o WHERE o.member_id = m.id AND o.app_id IS NULL
                              AND o.revoked_at IS NULL AND o.expires_at > now()) AS assistants,
                           coalesce((SELECT jsonb_agg(jsonb_build_object('label', a.label, 'created_at', i.created_at)
                                                      ORDER BY i.created_at)
                                     FROM member_identity i JOIN auth_provider a ON a.id = i.provider
                                     WHERE i.member_id = m.id AND i.origin = 'login'), '[]'::jsonb) AS own_identities,
                           {keeps_login("m.id", "i.origin = 'login'")} AS own_identities_removable,
                           ARRAY(SELECT DISTINCT f.kind FROM second_factor f WHERE f.member_id = m.id
                                 AND f.confirmed_at IS NOT NULL ORDER BY 1) AS second_factor,
                           cf_second_factor_required(m.id) AS second_factor_required,
                           ARRAY(SELECT r.club_role_id::text FROM cf_admin_member_roles() r
                                 WHERE r.member_id = m.id ORDER BY 1) AS role_ids,
                           ARRAY(SELECT g.name FROM grp g WHERE g.member_id = m.id AND g.name IS NOT NULL
                                 ORDER BY g.name) AS rudel,
                           EXISTS (SELECT 1 FROM grp g WHERE g.member_id = m.id) AS grouped
                    FROM member m LEFT JOIN cf_member_private() pv ON pv.id = m.id
                    WHERE {flt}
                    ORDER BY m.status <> 'active', lower(m.display_name), m.id
                    LIMIT :n OFFSET :o"""),
            {**params, "n": limit, "o": max(0, offset), **login_ways()}).mappings().all()
        active_admins = conn.execute(text("""SELECT count(*) FROM member WHERE is_club_admin AND status = 'active'
                                             AND app_blocked_at IS NULL AND app_deletion_at IS NULL""")).scalar()
    return {"total": total, "active_admins": active_admins, "counts": dict(counts),
            "members": [AdminMember(**{**r, "id": str(r["id"]), "role_ids": list(r["role_ids"]),
                                       "rudel": list(r["rudel"])}) for r in rows]}


# ---------------------------------------------------------------- REST: Noch einzurichten

@router.get("/admin/setup")
def admin_setup(p: CurrentPrincipal) -> dict:
    """Was vor dem Start noch fehlt (Übersicht) und welche Pflichtangaben die öffentliche Datenschutzseite noch als
    Platzhalter zeigt. Hier und nicht in der App, weil Startwerte (`CF_*`, `CLUB_*`) nur der Server kennt."""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        cfg = club_config.load(conn)
        admins = conn.execute(text("""SELECT count(*) FROM member WHERE is_club_admin AND status = 'active'
                                      AND app_blocked_at IS NULL AND app_deletion_at IS NULL""")).scalar()
        stuck = club_config.modules(cfg)["drive"] and conn.execute(text("""
            SELECT EXISTS (SELECT 1 FROM drive_account WHERE last_error IS NOT NULL) OR EXISTS (
              SELECT 1 FROM drive_account, document JOIN document_target USING (plugin_id, kind)
              WHERE document.error IS NOT NULL)""")).scalar()
        # erst, wenn auch die Glocke es gemeldet hat: Eine kurze Störung ist nichts zu erledigen
        backup = conn.execute(text("SELECT noticed_at IS NULL FROM config_backup")).scalar()
    legal = club_config.legal(cfg)
    # eine eigene Datenschutzseite ersetzt den Standardtext samt Platzhaltern
    missing = [] if legal["privacy_url"] else [k for k in ("address", "contact", "hosting") if not legal[k].strip()]
    brand, start = cfg.get("brand") or {}, settings.club.logo
    logo = bool(brand.get("logo") or brand.get("logo_light") or (start and not start.endswith("/clubforge-logo.svg")))
    return {"second_admin": admins > 1, "logo": logo, "drive": not stuck, "config_backup": backup,
            "mail": bool(settings.smtp_host), "legal": not missing, "legal_missing": missing}


# ---------------------------------------------------------------- REST: Audit-Log (F-ADM-09)

class AuditEntry(BaseModel):
    id: str
    at: datetime
    actor_id: str | None
    actor_name: str | None
    action: str
    target_type: str | None
    target_id: str | None
    rudel_id: str | None
    before: Any
    after: Any
    note: str | None


@router.get("/admin/audit")
def admin_audit(p: CurrentPrincipal, action: str = "", actor_id: UUID | None = None, target_type: str = "",
                target_id: UUID | None = None, since: datetime | None = None, until: datetime | None = None,
                limit: int = 50, offset: int = 0) -> dict:
    """Audit-Log für Vereins-Admins, neueste zuerst. `action` filtert per Präfix („member.“, „report.decide“); Lesen
    erlaubt RLS nur Vereins-Admins. Aufbewahrung 2 Jahre (moderation.housekeeping)."""
    limit = max(1, min(limit, 200))
    where = ["(:act = '' OR a.action LIKE :act || '%')", "(CAST(:actor AS uuid) IS NULL OR a.actor_id = :actor)",
             "(:tt = '' OR a.target_type = :tt)", "(CAST(:tid AS uuid) IS NULL OR a.target_id = :tid)",
             "(CAST(:since AS timestamptz) IS NULL OR a.at >= :since)",
             "(CAST(:until AS timestamptz) IS NULL OR a.at < :until)"]
    params = {"act": action.strip(), "actor": actor_id, "tt": target_type.strip(), "tid": target_id,
              "since": since, "until": until}
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        cond = " AND ".join(where)
        total = conn.execute(text(f"SELECT count(*) FROM audit_log a WHERE {cond}"), params).scalar()
        rows = conn.execute(
            text(f"""SELECT a.id, a.at, a.actor_id, m.display_name AS actor_name, a.action, a.target_type,
                            a.target_id, a.rudel_id, a.before, a.after, a.note
                     FROM audit_log a LEFT JOIN member m ON m.id = a.actor_id
                     WHERE {cond} ORDER BY a.at DESC, a.id DESC LIMIT :n OFFSET :o"""),
            {**params, "n": limit, "o": max(0, offset)}).mappings().all()
        actions = conn.execute(text("SELECT DISTINCT action FROM audit_log ORDER BY 1")).scalars().all()
        actors = conn.execute(text("""SELECT m.id, m.display_name AS name FROM member m
                                      WHERE m.id IN (SELECT actor_id FROM audit_log)
                                      ORDER BY lower(m.display_name), m.id""")).mappings().all()
    ids = ("id", "actor_id", "target_id", "rudel_id")
    return {"total": total, "actions": actions, "actors": [{"id": str(a["id"]), "name": a["name"]} for a in actors],
            "entries": [AuditEntry(**{**r, **{k: None if r[k] is None else str(r[k]) for k in ids}}) for r in rows]}


# ---------------------------------------------------------------- REST: Logos

MAX_ASSET = 512 * 1024


def sniff(data: bytes) -> str | None:
    """Dateityp nach Inhalt (nicht nach Angabe des Browsers); SVG nur nach der Positivliste in svg.py."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"\x00\x00\x01\x00"):
        return "image/x-icon"
    head = data[:1024].lstrip(b"\xef\xbb\xbf \t\r\n").lower()
    if (head.startswith(b"<svg") or head.startswith(b"<?xml")) and b"<svg" in data[:4096].lower():
        return None if svg.check(data) else "image/svg+xml"
    return None


MAX_ASSET_PIXELS = 16_000_000  # Logos und Favicon: Schutz vor Dekompressionsbomben, geprüft vor dem Dekodieren
_PIL_FORMAT = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP", "image/x-icon": "ICO"}


def reencode(data: bytes, ctype: str) -> bytes:
    """Rasterbilder neu kodieren (gleiches Format, ohne Metadaten): Die Datei geht unverändert an Zitadel und liegt
    öffentlich unter /branding; neu kodiert trägt sie keine angehängten Fremdinhalte (Polyglott) mehr."""
    fmt = _PIL_FORMAT[ctype]
    bad = Problem(415, "unsupported_type", "Das Bild lässt sich nicht lesen")
    try:
        im = Image.open(io.BytesIO(data))
        if im.format != fmt:
            raise bad
        if im.width * im.height > MAX_ASSET_PIXELS:
            raise Problem(413, "too_large", "Das Bild ist zu groß")
        if fmt == "JPEG" and files.endless_scans(data):
            raise bad
        sizes = sorted(im.info.get("sizes") or {im.size}) if fmt == "ICO" else None
        im.load()
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise Problem(413, "too_large", "Das Bild ist zu groß") from None
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise bad from None
    if fmt == "JPEG":
        im = im.convert("RGB")
    elif im.mode not in ("RGB", "RGBA", "L", "LA", "P"):
        im = im.convert("RGBA")
    out = io.BytesIO()
    match fmt:
        case "PNG":
            im.save(out, "PNG", optimize=True)
        case "JPEG":
            im.save(out, "JPEG", quality=90, exif=b"")
        case "WEBP":
            im.save(out, "WEBP", lossless=True, exif=b"", xmp=b"")
        case _:
            im.save(out, "ICO", sizes=sizes)
    return out.getvalue()


async def _read_body(request: Request, limit: int) -> bytes:
    """Body höchstens bis `limit` lesen; größere Uploads brechen ab, ohne sie ganz in den Speicher zu holen."""
    try:
        declared = int(request.headers.get("content-length") or 0)
    except ValueError:
        raise Problem(400, "bad_request", "Ungültige Längenangabe") from None
    if declared > limit:
        raise Problem(413, "too_large", "Die Datei darf höchstens 512 KB groß sein")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            raise Problem(413, "too_large", "Die Datei darf höchstens 512 KB groß sein")
    return bytes(buf)


def _svg_reason(why: str) -> str:
    """Grund aus `svg.check` in der Sprache der Anfrage; „Element x“ und „Attribut x“ tragen den Namen."""
    kind, _, name = why.partition(" ")
    if kind == "Element" and name:
        return say("detail.svg_element", "Element {name}", name=name)
    if kind == "Attribut" and name:
        return say("detail.svg_attribute", "Attribut {name}", name=name)
    return phrase(why)


@router.post("/admin/assets", status_code=201)
async def upload_asset(request: Request, p: CurrentPrincipal) -> dict:
    """Logo oder Favicon hochladen (Rohdaten im Body, höchstens 512 KB). Die Marke verweist danach per `sha256` darauf
    (Command `config.set` mit Schlüssel `brand`). Erst das Recht, dann der Body."""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
    data = await _read_body(request, MAX_ASSET)
    if not data:
        raise Problem(415, "unsupported_type", "Die Datei ist leer")
    ctype = sniff(data)
    if ctype is None:
        why = svg.check(data) if b"<svg" in data[:4096].lower() else None
        raise Problem(415, "unsupported_type",
                      say("detail.svg_rejected", "SVG nicht angenommen ({why}); bitte als einfaches SVG ohne Skripte, "
                          "Editor-Daten und Verweise nach außen exportieren oder als PNG",
                          why=_svg_reason(why)) if why else
                      "Bitte ein Bild als PNG, JPEG, WebP, SVG (ohne Skripte) oder ICO")
    if ctype != "image/svg+xml":
        data = await run_in_threadpool(reencode, data, ctype)
        if len(data) > MAX_ASSET:
            raise Problem(413, "too_large", "Die Datei darf höchstens 512 KB groß sein")
    sha = hashlib.sha256(data).hexdigest()
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        if not conn.execute(text("SELECT 1 FROM club_asset WHERE sha256 = :s"), {"s": sha}).first():
            aid = stable("club_asset", sha)
            conn.execute(text("""INSERT INTO club_asset (id, sha256, content_type, data, created_by)
                                 VALUES (:id, :s, :t, :d, :by)"""),
                         {"id": aid, "s": sha, "t": ctype, "d": data, "by": p.member_id})
            audit(conn, p.member_id, "asset.upload", "club_asset", aid, after={"sha256": sha, "type": ctype,
                                                                              "size": len(data)})
    return {"sha256": sha, "content_type": ctype, "url": f"/api/v1/branding/{sha}"}


@router.get("/branding/{sha}", include_in_schema=False)
def branding_asset(sha: str) -> Response:
    """Öffentlich (Manifest, Anmeldeseite, Favicon), unveränderlich: der Name ist der Inhalt."""
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise Problem(404, "not_found", "Nicht gefunden")
    with engine.connect() as conn:
        row = conn.execute(text("SELECT content_type, data FROM cf_club_asset(:s)"), {"s": sha}).first()
    if row is None:
        raise Problem(404, "not_found", "Nicht gefunden")
    return Response(bytes(row.data), media_type=row.content_type, headers={
        "Cache-Control": "public, max-age=31536000, immutable", "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff",
        # hochgeladenes SVG darf nichts nachladen und nichts ausführen, auch direkt geöffnet
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox"})
