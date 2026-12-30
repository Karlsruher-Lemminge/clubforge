"""Freigabe: wer ein Plugin, eine App, persönliche Keys oder MCP nutzen darf (Entwurf 0.9 § 2, Migrationen 0055 und
0070). Eine Rolle in einer App ist ebenfalls eine Freigabe, ebenso die Betreuung von Plugins (0118).

Geprüft wird nur über `may_use` (`cf_may_use`), bei jeder Anfrage: Wer eine Rolle verliert, ist sofort draußen. Keine
Zeile heißt niemand, auch kein Vereins-Admin. Lesen und schreiben darf die Freigabe nur ein Vereins-Admin."""

from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Connection, text

from . import audit, authz
from .errors import Problem, say_group
from .ids import uuid7

PLUGIN, APP, APP_ROLE = "plugin", "app", "app_role"
PLUGIN_MANAGE, PLUGINS_MANAGE = "plugin_manage", "plugins_manage"  # ein Plugin betreuen, alle betreuen
OBJECT = {PLUGIN: "plugin_id", PLUGIN_MANAGE: "plugin_id", APP: "app_id", APP_ROLE: "app_role_id"}  # Ziel → Spalte
_SAME = "target = :t AND coalesce(plugin_id, app_id, app_role_id) IS NOT DISTINCT FROM CAST(:p AS uuid)"
COLUMN = {"club_roles": ("club_role", "club_role"), "rudel_ids": ("rudel", "rudel_id"),
          "member_ids": ("member", "member_id")}  # Feld → Art des Eintrags, Spalte


class Access(BaseModel):
    """Alle oder eine Auswahl; alles leer heißt niemand"""

    model_config = ConfigDict(extra="forbid")
    everyone: bool
    club_admins: bool
    club_roles: Annotated[list[UUID], Field(max_length=50)]
    rudel_ids: Annotated[list[UUID], Field(max_length=500)]
    member_ids: Annotated[list[UUID], Field(max_length=200)]


EVERYONE = Access(everyone=True, club_admins=False, club_roles=[], rudel_ids=[], member_ids=[])
NOBODY = EVERYONE.model_copy(update={"everyone": False})


def read(conn: Connection, target: str, obj: UUID | None = None) -> Access:
    """Gespeicherter Stand, nur im Kontext eines Vereins-Admins: Alle anderen sehen unter RLS keine Zeile."""
    rows = conn.execute(text(f"""SELECT subject_type, coalesce(club_role, rudel_id, member_id) AS id FROM access_grant
                                 WHERE {_SAME} ORDER BY 1, 2"""), {"t": target, "p": obj}).all()
    kinds = {r.subject_type for r in rows}
    return Access(everyone="everyone" in kinds, club_admins="club_admins" in kinds,
                  **{f: [r.id for r in rows if r.subject_type == kind] for f, (kind, _) in COLUMN.items()})


def _object_name(conn: Connection, target: str, obj: UUID) -> str:
    if target in (PLUGIN, PLUGIN_MANAGE):
        name = conn.execute(text("SELECT slug FROM plugin WHERE id = :p"), {"p": obj}).scalar()
        if name is None:  # auch, wenn es gerade entfernt wird
            raise Problem(404, "plugin_not_found", "Dieses Plugin ist nicht installiert")
        return name
    name = conn.execute(text("SELECT name FROM oidc_app WHERE id = :p AND deleted_at IS NULL" if target == APP else
                             "SELECT a.name || ': ' || r.label FROM oidc_app_role r JOIN oidc_app a ON a.id = r.app_id "
                             "WHERE r.id = :p AND a.deleted_at IS NULL"), {"p": obj}).scalar()
    if name is None:
        raise Problem(404, "app_not_found", "Diese App gibt es nicht mehr")
    return name


def write(conn: Connection, actor: UUID, target: str, access: Access, obj: UUID | None = None) -> None:
    """Freigabe ersetzen. „Alle“ verwirft die übrige Auswahl. Was schon ausgewählt war und inzwischen nicht mehr
    wählbar ist, hält das Speichern nicht auf, denn die Verwaltung kann es nicht mehr zeigen: Ausgetretene fallen
    heraus, private und archivierte Gruppen bleiben ohne Wirkung stehen (wie `plugins.admin._set_groups`)."""
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Nur Vereins-Admins dürfen das")
    if target in (PLUGIN_MANAGE, PLUGINS_MANAGE) and (access.everyone or access.club_admins or access.rudel_ids):
        raise Problem(422, "invalid_role", "Plugins betreuen nur Vereinsrollen und einzelne Personen")
    # Zwei Admins zugleich: nacheinander, sonst mischen sich ihre Zeilen
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('cf_access:' || :k, 0))"),
                 {"k": f"{target}:{obj}"})
    name = _object_name(conn, target, obj) if obj is not None else target
    before = read(conn, target, obj)
    after = EVERYONE if access.everyone else _checked(conn, access, before)
    if after == before:
        return
    _store(conn, target, after, obj)
    if target in (PLUGIN_MANAGE, PLUGINS_MANAGE):  # eigene Aktion: „Freigabe geändert“ hieße, wer es nutzen darf
        action, kind, name = "plugin.managers", "plugin", name if obj else None
    else:
        action, kind = "access.set", target if obj else "access"
    audit.write(conn, actor, action, kind, obj, note=name,
                before=before.model_dump(mode="json"), after=after.model_dump(mode="json"))


def _store(conn: Connection, target: str, after: Access, obj: UUID | None) -> None:
    conn.execute(text(f"DELETE FROM access_grant WHERE {_SAME}"), {"t": target, "p": obj})
    empty = {"club_role": None, "rudel_id": None, "member_id": None}
    rows = [{"s": s, **empty} for s in ("everyone", "club_admins") if getattr(after, s)]
    rows += [{"s": kind, **empty, col: i} for f, (kind, col) in COLUMN.items() for i in getattr(after, f)]
    if rows:
        conn.execute(text(f"""INSERT INTO access_grant (id, target, {OBJECT.get(target, "plugin_id")}, subject_type,
                                                        club_role, rudel_id, member_id)
                              VALUES (:id, :t, :p, :s, :club_role, :rudel_id, :member_id)"""),
                     [{"id": uuid7(), "t": target, "p": obj, **r} for r in rows])


def count(conn: Connection, access: Access) -> int:
    """Wie viele Personen eine Auswahl umfasst, die noch niemand gespeichert hat. Probeweise eingetragen, gezählt und
    zurückgenommen: So bleibt `cf_may_use` die einzige Fassung der Regel."""
    open_ = conn.execute(text("""SELECT id FROM rudel WHERE id = ANY(:i) AND visibility <> 'private'
                                   AND archived_at IS NULL"""), {"i": access.rudel_ids}).scalars().all()
    known = access.model_copy(update={"rudel_ids": list(open_)})
    trial = conn.begin_nested()
    try:
        _store(conn, "personal:read", EVERYONE if access.everyone else _checked(conn, known, known), None)
        return conn.execute(text("SELECT count(*) FROM member WHERE cf_may_use('personal:read', NULL, id)")).scalar()
    finally:
        trial.rollback()


def _checked(conn: Connection, access: Access, before: Access) -> Access:
    def found(sql: str, ids: list[UUID]) -> set[UUID]:
        return set(conn.execute(text(sql), {"i": ids}).scalars())

    roles, groups, people = set(access.club_roles), set(access.rudel_ids), set(access.member_ids)
    listed = found("SELECT id FROM member WHERE id = ANY(:i) AND listed", access.member_ids)
    if (roles - found("SELECT id FROM club_role WHERE id = ANY(:i)", access.club_roles)
            or people - listed - set(before.member_ids)):
        raise Problem(422, "invalid_role", "Eine Vereinsrolle oder Person gibt es nicht mehr")
    if groups - set(before.rudel_ids) - found(
            "SELECT id FROM rudel WHERE id = ANY(:i) AND visibility <> 'private' AND archived_at IS NULL",
            access.rudel_ids):
        raise Problem(422, "invalid_rudel", say_group("detail.plugin_group_not_allowed",
                                                      "Private und archivierte {other} lassen sich nicht freigeben"))
    return Access(everyone=False, club_admins=access.club_admins, club_roles=sorted(roles), rudel_ids=sorted(groups),
                  member_ids=sorted(people & listed))


def may_use(conn: Connection, target: str, member: UUID, obj: UUID | None = None) -> bool:
    return conn.execute(text("SELECT cf_may_use(:t, :p, :m)"), {"t": target, "p": obj, "m": member}).scalar_one()


def personal_of_role(conn: Connection, role: UUID) -> list[str]:
    """Persönliche Freigaben (`personal:*`), die diese Vereinsrolle nennen"""
    return list(conn.execute(text("""SELECT target FROM access_grant WHERE club_role = :r AND target LIKE 'personal:%'
                                     ORDER BY 1"""), {"r": role}).scalars())


def apps_of_role(conn: Connection, role: UUID) -> list[str]:
    """Namen der Apps, die diese Vereinsrolle freigibt, für sich oder als Rolle in der App"""
    return list(conn.execute(text("""
        SELECT DISTINCT a.name FROM access_grant g LEFT JOIN oidc_app_role r ON r.id = g.app_role_id
        JOIN oidc_app a ON a.id = coalesce(g.app_id, r.app_id)
        WHERE g.club_role = :r AND a.deleted_at IS NULL ORDER BY 1"""), {"r": role}).scalars())


def plugins_of_role(conn: Connection, role: UUID) -> list[dict]:
    """Plugins, die diese Vereinsrolle nutzen oder betreuen darf; `name` deutsch und, wenn vorhanden, englisch"""
    return [dict(r) for r in conn.execute(text("""
        SELECT p.slug, v.manifest->'name' AS name FROM access_grant g JOIN plugin p ON p.id = g.plugin_id
        JOIN plugin_version v ON v.id = coalesce(p.active_version, p.pending_version)
        WHERE g.club_role = :r GROUP BY p.slug, v.manifest->'name' ORDER BY p.slug"""), {"r": role}).mappings()]
