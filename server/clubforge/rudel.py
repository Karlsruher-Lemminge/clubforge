"""Rudel-Commands (SPEC.md § 3.3 F-RUD-01…06, SPEC-v2 § 4.5): beitreten, verlassen, Anfragen, Verwaltung.

Namen und Ereignisse nach dem Katalog (SPEC-v2 § 4.5/§ 4.6). Registriert werden die Handler in commands.HANDLERS.
Rechte: Rudel-Admins verwalten ihr Rudel, Vereins-Admins zusätzlich Name, Sichtbarkeit, Abteilung, Anlage und
Archivierung. Beide sehen private Rudel nur als Mitglied (RLS) – für nicht sichtbare Rudel antwortet der Server 404.
"""

import re
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Connection, text

from . import audit, authz, google_groups
from .authz import CAPABILITIES
from .errors import Problem, say, say_group
from .ids import stable
from .outbox import emit

# Nur die Form: Welche Symbole es gibt, weiß die App (packages/core/src/group-icons.ts), Unbekanntes zeigt sie als
# Buchstaben
ICON = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
Visibility = Literal["open", "request", "private"]


def _color(v: str | None) -> str | None:
    if v is not None and not COLOR.match(v):
        raise ValueError("Farbe als #RRGGBB angeben")
    return v


def _icon(v: str | None) -> str | None:
    if v is not None and not (len(v) <= 40 and ICON.fullmatch(v)):
        raise ValueError("Unbekanntes Symbol")
    return v


class RudelCreate(BaseModel):
    id: UUID
    name: str = Field(min_length=2, max_length=80)
    description: str | None = Field(default=None, max_length=2000)
    department_id: UUID | None = None
    icon: str = "allgemein"
    color: str = "#095291"
    visibility: Visibility = "open"
    kind: Literal["normal", "department_auto"] = "normal"

    _v_color = field_validator("color")(_color)
    _v_icon = field_validator("icon")(_icon)


class RudelUpdate(BaseModel):
    rudel_id: UUID
    name: str | None = Field(default=None, min_length=2, max_length=80)
    description: str | None = Field(default=None, max_length=2000)
    icon: str | None = None
    color: str | None = None
    visibility: Visibility | None = None
    department_id: UUID | None = None
    preview_events: bool | None = None  # Terminvorschau für Nicht-Mitglieder (Migration 0032)

    _v_color = field_validator("color")(_color)
    _v_icon = field_validator("icon")(_icon)


class RudelRef(BaseModel):
    rudel_id: UUID


class RudelHide(BaseModel):
    rudel_id: UUID
    hidden: bool


class DecideJoinRequest(BaseModel):
    request_id: UUID
    approve: bool


class MemberAdd(BaseModel):
    rudel_id: UUID
    member_id: UUID
    role: Literal["member", "admin"] = "member"


class MembersAdd(BaseModel):
    rudel_id: UUID
    member_ids: list[UUID] = Field(min_length=1, max_length=200)


class MemberRef(BaseModel):
    rudel_id: UUID
    member_id: UUID


class SetRole(BaseModel):
    rudel_id: UUID
    member_id: UUID
    role: Literal["member", "admin"]


class Subject(BaseModel):
    type: Literal["all_members", "admins", "role", "member"]
    id: UUID | None = None


class SetCapabilities(BaseModel):
    rudel_id: UUID
    capability: Literal["EVENT_CREATE", "TOPIC_CREATE", "CHANNEL_POST", "POLL_CREATE", "NEWS_POST", "MENTION_ALL"]
    subjects: list[Subject] = Field(max_length=50)


# ---------------------------------------------------------------- Hilfen


def _rudel(conn: Connection, rudel_id: UUID, lock: bool = False):
    row = conn.execute(
        text(f"""SELECT id, name, visibility, kind, archived_at, department_id FROM rudel
                 WHERE id = :r {'FOR UPDATE' if lock else ''}"""), {"r": rudel_id}).one_or_none()
    if row is None:  # unbekannt oder (private) nicht sichtbar
        raise Problem(404, "not_found", say_group("detail.group_not_found", "{one} nicht gefunden"))
    return row


def _require_open(rudel) -> None:
    if rudel.archived_at is not None:  # F-RUD-05 AK3
        raise Problem(409, "rudel_archived", say_group("detail.group_archived", "{^the.nom} ist archiviert"))


def _require_admin(conn: Connection, actor: UUID, rudel_id: UUID) -> bool:
    """Rudel-Admin oder Vereins-Admin; liefert, ob der Akteur Vereins-Admin ist."""
    club = authz.db_is_club_admin(conn, actor)
    if not (club or authz.db_is_rudel_admin(conn, actor, rudel_id)):
        raise Problem(403, "forbidden", say_group("detail.group_admins_only", "Nur {compound}-Admins dürfen das"))
    return club


def _require_club_admin(conn: Connection, actor: UUID) -> None:
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Nur Vereins-Admins dürfen das")


def _lock_admins(conn: Connection, rudel_id: UUID) -> None:
    """Austreten, Entfernen und Herabstufen nacheinander: sonst sehen zwei gleichzeitige beide noch eine zweite Admin
    und das Rudel bleibt ohne (F-RUD-03 AK2). Advisory Lock statt FOR UPDATE: die Zeile sperren dürfen unter RLS nicht
    alle, die austreten."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('rudel_admins'), hashtext(:r))"), {"r": str(rudel_id)})


def _admin_count(conn: Connection, rudel_id: UUID) -> int:
    return conn.execute(text("SELECT count(*) FROM rudel_membership WHERE rudel_id = :r AND role = 'admin'"),
                        {"r": rudel_id}).scalar_one()


def _membership(conn: Connection, rudel_id: UUID, member_id: UUID):
    return conn.execute(text("SELECT id, role, source FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"),
                        {"r": rudel_id, "m": member_id}).one_or_none()


def _insert_membership(conn: Connection, rudel_id: UUID, member_id: UUID, role: str = "member") -> bool:
    inserted = conn.execute(
        text("""INSERT INTO rudel_membership (id, rudel_id, member_id, role)
                VALUES (:id, :r, :m, :role) ON CONFLICT (rudel_id, member_id) DO NOTHING RETURNING id"""),
        {"id": stable("rudel_membership", rudel_id, member_id), "r": rudel_id, "m": member_id, "role": role}).first()
    return inserted is not None


def _close_requests(conn: Connection, rudel_id: UUID, member_id: UUID, actor: UUID) -> None:
    conn.execute(text("""UPDATE rudel_join_request SET status = 'approved', decided_by = :a, decided_at = now(),
                           updated_at = now()
                         WHERE rudel_id = :r AND member_id = :m AND status = 'pending'"""),
                 {"a": actor, "r": rudel_id, "m": member_id})


# ---------------------------------------------------------------- Beitreten und Verlassen


def rudel_join(conn: Connection, actor: UUID, cmd: RudelRef) -> dict:
    r = _rudel(conn, cmd.rudel_id)
    if _membership(conn, r.id, actor):
        return {"status": "member"}
    _require_open(r)
    if r.visibility == "private" or r.kind != "normal":
        raise Problem(403, "forbidden",
                      say_group("detail.group_invite_only", "{^this.nom} ist nur auf Einladung zugänglich"))
    if r.visibility == "open":
        _insert_membership(conn, r.id, actor)
        emit(conn, "RudelMemberJoined", "rudel", r.id, actor, {"member_id": actor})
        return {"status": "joined"}
    # „auf Anfrage“: höchstens eine offene Anfrage; nach Ablehnung ist eine neue möglich
    rid = stable("rudel_join_request", r.id, actor)
    started = conn.execute(
        text("""INSERT INTO rudel_join_request (id, rudel_id, member_id) VALUES (:id, :r, :m)
                ON CONFLICT (id) DO UPDATE SET status = 'pending', decided_by = NULL, decided_at = NULL,
                  created_at = now(), updated_at = now() WHERE rudel_join_request.status <> 'pending'
                RETURNING id"""), {"id": rid, "r": r.id, "m": actor}).first()
    if started is None:
        return {"status": "requested", "request_id": str(rid), "duplicate": True}
    emit(conn, "RudelJoinRequested", "rudel", r.id, actor, {"request_id": rid, "member_id": actor})
    return {"status": "requested", "request_id": str(rid)}


def rudel_leave(conn: Connection, actor: UUID, cmd: RudelRef) -> dict:
    r = _rudel(conn, cmd.rudel_id)
    _lock_admins(conn, r.id)
    ms = _membership(conn, r.id, actor)
    if ms is None:
        return {"status": "not_member"}
    if r.kind != "normal" or ms.source == "auto":  # F-RUD-04: kein Austritt aus automatischen Rudeln
        raise Problem(409, "cannot_leave",
                      say_group("detail.cannot_leave_group", "Aus {this.dat} kann man nicht austreten"))
    google_groups.refuse_if_managed(conn, r.id, ms.source)
    if ms.role == "admin" and _admin_count(conn, r.id) <= 1:
        raise Problem(409, "last_admin",
                      say_group("detail.last_admin_self",
                                "Du bist die letzte Admin {the.gen} – ernenne zuerst jemand anderen"))
    conn.execute(text("DELETE FROM rudel_membership WHERE id = :id"), {"id": ms.id})
    emit(conn, "RudelMemberLeft", "rudel", r.id, actor, {"member_id": actor, "removed_by": actor})
    return {"status": "left"}


def rudel_hide(conn: Connection, actor: UUID, cmd: RudelHide) -> dict:
    ms = _membership(conn, cmd.rudel_id, actor)
    if ms is None:
        raise Problem(404, "not_found", say_group("detail.not_member_in", "Du bist in {this.dat} nicht Mitglied"))
    conn.execute(text("UPDATE rudel_membership SET hidden = :h, updated_at = now() WHERE id = :id"),
                 {"h": cmd.hidden, "id": ms.id})
    return {"hidden": cmd.hidden}


# ---------------------------------------------------------------- Anfragen und Mitglieder


def rudel_decide_join_request(conn: Connection, actor: UUID, cmd: DecideJoinRequest) -> dict:
    req = conn.execute(text("SELECT id, rudel_id, member_id, status FROM rudel_join_request WHERE id = :id "
                            "FOR UPDATE"), {"id": cmd.request_id}).one_or_none()
    if req is None:
        raise Problem(404, "not_found", "Anfrage nicht gefunden")
    r = _rudel(conn, req.rudel_id)
    _require_admin(conn, actor, r.id)
    if req.status != "pending":
        raise Problem(409, "already_decided", "Die Anfrage ist schon entschieden")
    if cmd.approve:
        _require_open(r)
        if _insert_membership(conn, r.id, req.member_id):
            emit(conn, "RudelMemberJoined", "rudel", r.id, actor, {"member_id": req.member_id})
    conn.execute(text("""UPDATE rudel_join_request SET status = :s, decided_by = :a, decided_at = now(),
                           updated_at = now() WHERE id = :id"""),
                 {"s": "approved" if cmd.approve else "rejected", "a": actor, "id": req.id})
    emit(conn, "RudelJoinDecided", "rudel", r.id, actor,
         {"request_id": req.id, "member_id": req.member_id, "approved": cmd.approve})
    return {"status": "approved" if cmd.approve else "rejected"}


def rudel_add_member(conn: Connection, actor: UUID, cmd: MemberAdd) -> dict:
    r = _rudel(conn, cmd.rudel_id)
    _require_admin(conn, actor, r.id)
    _require_open(r)
    target = conn.execute(text("SELECT listed FROM member WHERE id = :m"), {"m": cmd.member_id}).one_or_none()
    if target is None or not target.listed:  # aktiv und für andere sichtbar (Migration 0047)
        raise Problem(404, "not_found", "Mitglied nicht gefunden")
    if not _insert_membership(conn, r.id, cmd.member_id, cmd.role):
        return {"status": "member", "duplicate": True}
    _close_requests(conn, r.id, cmd.member_id, actor)
    emit(conn, "RudelMemberAdded", "rudel", r.id, actor, {"member_id": cmd.member_id, "added_by": actor})
    emit(conn, "RudelMemberJoined", "rudel", r.id, actor, {"member_id": cmd.member_id})
    return {"status": "added"}


def rudel_add_members(conn: Connection, actor: UUID, cmd: MembersAdd) -> dict:
    """Mehrere Personen auf einmal (Verwaltung › Mitglieder): je Person dieselben Folgen wie `rudel_add_member`. Wer
    schon drin ist, zählt als `already`; wer nicht (mehr) hinzugefügt werden kann, als `skipped`, statt alles scheitern
    zu lassen."""
    r = _rudel(conn, cmd.rudel_id)
    _require_admin(conn, actor, r.id)
    _require_open(r)
    ids = sorted(set(cmd.member_ids))
    addable = set(conn.execute(
        text("SELECT id FROM member WHERE id = ANY(:m) AND status = 'active' AND (listed OR :a)"),
        {"m": ids, "a": authz.db_is_club_admin(conn, actor)}).scalars())
    # über die Funktion: Zeilen von Personen, die sich noch nie angemeldet haben, sieht die API unter RLS nicht
    added = sorted(conn.execute(text("SELECT cf_add_rudel_members(:r, CAST(:m AS uuid[]), CAST(:i AS uuid[]))"),
                                {"r": r.id, "m": ids,
                                 "i": [stable("rudel_membership", r.id, m) for m in ids]}).scalars())
    for m in added:
        emit(conn, "RudelMemberAdded", "rudel", r.id, actor, {"member_id": m, "added_by": actor})
        emit(conn, "RudelMemberJoined", "rudel", r.id, actor, {"member_id": m})
    if added:
        audit.write(conn, actor, "rudel.add_members", "rudel", r.id, rudel_id=r.id,
                    after={"name": r.name, "member_ids": [str(m) for m in added]})
    return {"added": len(added), "already": len(addable) - len(added), "skipped": len(ids) - len(addable)}


def rudel_remove_member(conn: Connection, actor: UUID, cmd: MemberRef) -> dict:
    r = _rudel(conn, cmd.rudel_id)
    _lock_admins(conn, r.id)
    _require_admin(conn, actor, r.id)
    ms = _membership(conn, r.id, cmd.member_id)
    if ms is None:
        return {"status": "not_member"}
    if r.kind == "all_members":
        raise Problem(409, "cannot_leave",
                      say_group("detail.cannot_remove_group", "Aus {this.dat} kann niemand entfernt werden"))
    google_groups.refuse_if_managed(conn, r.id, ms.source)
    if ms.role == "admin" and _admin_count(conn, r.id) <= 1:
        raise Problem(409, "last_admin", say_group("detail.last_admin", "Das ist die letzte Admin {the.gen}"))
    conn.execute(text("DELETE FROM rudel_membership WHERE id = :id"), {"id": ms.id})
    emit(conn, "RudelMemberLeft", "rudel", r.id, actor, {"member_id": cmd.member_id, "removed_by": actor})
    return {"status": "removed"}


def rudel_set_role(conn: Connection, actor: UUID, cmd: SetRole) -> dict:
    r = _rudel(conn, cmd.rudel_id)
    _lock_admins(conn, r.id)
    _require_admin(conn, actor, r.id)
    _require_open(r)
    ms = _membership(conn, r.id, cmd.member_id)
    if ms is None:
        raise Problem(404, "not_found", say_group("detail.member_not_in_group", "Mitglied nicht {in}"))
    if ms.role == cmd.role:
        return {"role": cmd.role, "duplicate": True}
    if ms.role == "admin" and _admin_count(conn, r.id) <= 1:  # F-RUD-03 AK2
        raise Problem(409, "last_admin", "Es muss mindestens eine Admin bleiben")
    conn.execute(text("UPDATE rudel_membership SET role = :role, updated_at = now() WHERE id = :id"),
                 {"role": cmd.role, "id": ms.id})
    emit(conn, "RudelUpdated", "rudel", r.id, actor,
         {"fields": ["role"], "member_id": cmd.member_id, "role": cmd.role})
    return {"role": cmd.role}


# ---------------------------------------------------------------- Anlegen und Verwalten


def _slug(conn: Connection, name: str, rudel_id: UUID) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.lower().translate(str.maketrans("äöüß", "aous"))).strip("-") or "rudel"
    taken = conn.execute(text("SELECT 1 FROM rudel WHERE slug = :s"), {"s": base}).first()
    return f"{base}-{str(rudel_id)[:6]}" if taken else base


def rudel_create(conn: Connection, actor: UUID, cmd: RudelCreate) -> dict:
    _require_club_admin(conn, actor)
    if cmd.department_id and not conn.execute(text("SELECT 1 FROM department WHERE id = :d"),
                                              {"d": cmd.department_id}).first():
        raise Problem(404, "not_found", "Abteilung nicht gefunden")
    # Reihenfolge: erst die Mitgliedschaft der Anlegerin, dann ist das Rudel (auch privat) für sie sichtbar
    conn.execute(
        text("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind, department_id)
                VALUES (:id, :n, :s, :d, :c, :i, :v, :k, :dep)"""),
        {"id": cmd.id, "n": cmd.name, "s": _slug(conn, cmd.name, cmd.id), "d": cmd.description, "c": cmd.color,
         "i": cmd.icon, "v": cmd.visibility, "k": cmd.kind, "dep": cmd.department_id})
    _insert_membership(conn, cmd.id, actor, "admin")
    # F-RUD-05 AK4: jedes Rudel hat genau einen Kanal
    conn.execute(text("INSERT INTO conversation (id, kind, rudel_id) VALUES (:id, 'channel', :r)"),
                 {"id": stable("channel", cmd.id), "r": cmd.id})
    conn.execute(text("SELECT cf_default_grants(:r)"), {"r": cmd.id})
    emit(conn, "RudelCreated", "rudel", cmd.id, actor, {"name": cmd.name, "visibility": cmd.visibility})
    return {"id": str(cmd.id), "conversation_id": str(stable("channel", cmd.id))}


ADMIN_FIELDS = {"description", "icon", "color", "preview_events"}  # Rudel-Admins (F-RUD-05 AK2)
CLUB_FIELDS = {"name", "visibility", "department_id"}  # zusätzlich Vereins-Admins


def rudel_update(conn: Connection, actor: UUID, cmd: RudelUpdate) -> dict:
    r = _rudel(conn, cmd.rudel_id, lock=True)
    club = _require_admin(conn, actor, r.id)
    _require_open(r)
    fields = cmd.model_fields_set - {"rudel_id"}
    if not fields:
        return {"changed": []}
    if fields & CLUB_FIELDS and not club:
        raise Problem(403, "forbidden", "Name, Sichtbarkeit und Abteilung ändern nur Vereins-Admins")
    if "visibility" in fields and r.kind == "all_members" and cmd.visibility != "open":
        raise Problem(422, "invalid_command",
                      say_group("detail.group_must_stay_open", "{^this.nom} muss offen bleiben"))
    if "name" in fields and cmd.name is None:
        raise Problem(422, "invalid_command", "Name darf nicht leer sein")
    if "department_id" in fields and cmd.department_id and not conn.execute(
            text("SELECT 1 FROM department WHERE id = :d"), {"d": cmd.department_id}).first():
        raise Problem(404, "not_found", "Abteilung nicht gefunden")
    values = {f: getattr(cmd, f) for f in fields}
    for f in ("icon", "color", "visibility", "preview_events"):
        if f in values and values[f] is None:
            raise Problem(422, "invalid_command", say("detail.field_empty", "{field} darf nicht leer sein", field=f))
    # Vorschau nur bei offenen und „auf Anfrage“-Gruppen; wird eine privat, setzt der Trigger sie zurück (0032)
    if values.get("preview_events") and values.get("visibility", r.visibility) == "private":
        raise Problem(422, "invalid_command",
                      say_group("detail.private_no_preview", "Private {other} haben keine Terminvorschau"))
    conn.execute(text(f"UPDATE rudel SET {', '.join(f'{f} = :{f}' for f in values)}, updated_at = now() WHERE id = :r"),
                 {**values, "r": r.id})
    emit(conn, "RudelUpdated", "rudel", r.id, actor, {"fields": sorted(fields)})
    if "visibility" in fields and cmd.visibility != r.visibility:
        emit(conn, "RudelVisibilityChanged", "rudel", r.id, actor, {"from": r.visibility, "to": cmd.visibility})
    return {"changed": sorted(fields)}


def rudel_archive(conn: Connection, actor: UUID, cmd: RudelRef) -> dict:
    r = _rudel(conn, cmd.rudel_id, lock=True)
    _require_club_admin(conn, actor)
    if r.kind == "all_members":
        raise Problem(409, "cannot_archive",
                      say_group("detail.cannot_archive", "{^this.nom} lässt sich nicht archivieren"))
    if r.archived_at is not None:
        return {"status": "archived", "duplicate": True}
    conn.execute(text("UPDATE rudel SET archived_at = now(), updated_at = now() WHERE id = :r"), {"r": r.id})
    # offene Anfragen erledigen sich mit der Archivierung
    conn.execute(text("""UPDATE rudel_join_request SET status = 'rejected', decided_by = :a, decided_at = now(),
                           updated_at = now() WHERE rudel_id = :r AND status = 'pending'"""), {"a": actor, "r": r.id})
    emit(conn, "RudelArchived", "rudel", r.id, actor, {})
    return {"status": "archived"}


def rudel_set_capabilities(conn: Connection, actor: UUID, cmd: SetCapabilities) -> dict:
    r = _rudel(conn, cmd.rudel_id, lock=True)
    _require_admin(conn, actor, r.id)
    _require_open(r)
    assert cmd.capability in CAPABILITIES
    seen: set[tuple[str, UUID | None]] = set()
    for s in cmd.subjects:
        if (s.type in ("role", "member")) != (s.id is not None):
            raise Problem(422, "invalid_command",
                          say("detail.audience_id_mismatch", "Zielgruppe „{type}“: id passt nicht zum Typ",
                              type=s.type))
        if s.type == "role" and not conn.execute(text("SELECT 1 FROM club_role WHERE id = :i"), {"i": s.id}).first():
            raise Problem(404, "not_found", "Vereinsrolle nicht gefunden")
        if s.type == "member" and not conn.execute(text("SELECT 1 FROM member WHERE id = :i"), {"i": s.id}).first():
            raise Problem(404, "not_found", "Mitglied nicht gefunden")
        seen.add((s.type, s.id))
    conn.execute(text("DELETE FROM rudel_capability_grant WHERE rudel_id = :r AND capability = :c"),
                 {"r": r.id, "c": cmd.capability})
    for st, sid in sorted(seen, key=lambda x: (x[0], str(x[1]))):
        conn.execute(
            text("""INSERT INTO rudel_capability_grant (id, rudel_id, capability, subject_type, subject_id)
                    VALUES (:id, :r, :c, :t, :s)"""),
            {"id": stable("capability_grant", r.id, cmd.capability, st, sid), "r": r.id, "c": cmd.capability,
             "t": st, "s": sid})
    emit(conn, "RudelUpdated", "rudel", r.id, actor, {"fields": ["capabilities"], "capability": cmd.capability})
    return {"capability": cmd.capability, "subjects": len(seen)}
