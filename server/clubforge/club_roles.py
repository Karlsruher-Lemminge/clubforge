"""Vereinsrollen und Vereins-Admins auf eigener Verwaltungsseite (F-ADM-02, F-ADM-11, Migration 0103): Reihenfolge,
Personen einer Rolle, „Was darf diese Rolle?“ und wer unter „Hilfe zur App“ steht (F-MEM-06).

Anlegen, Ändern und Löschen der Rollen sowie das Recht „Vereins-Admin“ bleiben in `club_admin.py`. Hier wird kein Recht
vergeben: Die Übersicht liest nur, was in Gruppen, Apps und Plugins eingestellt ist.
"""

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from . import club_config
from .auth import CurrentPrincipal
from .club_admin import MemberRoles, _admin, _member, member_set_roles
from .club_config import audit
from .db import tx
from .errors import Problem
from .rudel import CAPABILITIES

router = APIRouter(prefix="/api/v1")


# ---------------------------------------------------------------- Commands

class RoleSort(BaseModel):
    ids: list[UUID] = Field(min_length=1, max_length=200)


class RoleMembers(BaseModel):
    id: UUID
    add: list[UUID] = Field(default_factory=list, max_length=200)
    remove: list[UUID] = Field(default_factory=list, max_length=200)


class AppHelp(BaseModel):
    member_id: UUID
    show: bool


def role_sort(conn: Connection, actor: UUID, cmd: RoleSort) -> dict:
    """Reihenfolge wie übergeben; nicht genannte Rollen kommen danach."""
    _admin(conn, actor)
    before = [str(i) for i in conn.execute(text("SELECT id FROM club_role ORDER BY sort, name FOR UPDATE")).scalars()]
    wanted = [i for i in dict.fromkeys(str(i) for i in cmd.ids) if i in before]
    order = wanted + [i for i in before if i not in wanted]
    for pos, rid in enumerate(order, start=1):
        conn.execute(text("UPDATE club_role SET sort = :s, updated_at = now() WHERE id = :id AND sort <> :s"),
                     {"id": rid, "s": pos})
    if order != before:
        audit(conn, actor, "club_role.sort", "club_role", None, before=before, after=order)
    return {"ids": order}


def role_members(conn: Connection, actor: UUID, cmd: RoleMembers) -> dict:
    """Personen einer Rolle dazunehmen oder wegnehmen, ohne ihre übrigen Rollen zu kennen: `member.set_roles` ersetzt
    alle und nähme eine gleichzeitig vergebene wieder weg. Im Audit-Log steht je Person derselbe Eintrag wie dort."""
    _admin(conn, actor)
    if conn.execute(text("SELECT 1 FROM club_role WHERE id = :id FOR KEY SHARE"), {"id": cmd.id}).first() is None:
        raise Problem(404, "not_found", "Vereinsrolle nicht gefunden")
    changed = 0
    for mid in sorted({*cmd.add, *cmd.remove}):
        _member(conn, mid)
        conn.execute(text("SELECT 1 FROM member WHERE id = :m FOR NO KEY UPDATE"), {"m": mid})
        has = set(conn.execute(text("SELECT club_role_id FROM cf_admin_member_roles() WHERE member_id = :m"),
                               {"m": mid}).scalars())
        want = has | {cmd.id} if mid in cmd.add else has - {cmd.id}
        if want != has:
            member_set_roles(conn, actor, MemberRoles(member_id=mid, role_ids=sorted(want)))
            changed += 1
    return {"id": str(cmd.id), "changed": changed}


def member_set_app_help(conn: Connection, actor: UUID, cmd: AppHelp) -> dict:
    """Vereins-Admin unter „Hilfe zur App“ zeigen oder nicht. Mindestens eine Person, die andere auch sehen, bleibt
    dort; die Sperre auf allen Admin-Zeilen verhindert, dass sich zwei gleichzeitig ausblenden."""
    _admin(conn, actor)
    admins = {r.id: r for r in conn.execute(text("""SELECT id, app_help, listed FROM member
                                                    WHERE is_club_admin AND status = 'active'
                                                    ORDER BY id FOR NO KEY UPDATE"""))}
    if cmd.member_id not in admins:
        raise Problem(409, "not_club_admin", "Diese Person ist kein Vereins-Admin")
    if admins[cmd.member_id].app_help != cmd.show:
        if not cmd.show and not any(r.app_help and r.listed for i, r in admins.items() if i != cmd.member_id):
            raise Problem(409, "last_app_help", "Mindestens eine Person muss unter „Hilfe zur App“ stehen")
        conn.execute(text("UPDATE member SET app_help = :s, updated_at = now() WHERE id = :m"),
                     {"m": cmd.member_id, "s": cmd.show})
        audit(conn, actor, "member.set_app_help", "member", cmd.member_id, before={"app_help": not cmd.show},
              after={"app_help": cmd.show})
    return {"member_id": str(cmd.member_id), "show": cmd.show}


HANDLERS: dict = {
    "club_role.sort": (RoleSort, role_sort),
    "club_role.set_members": (RoleMembers, role_members),
    "member.set_app_help": (AppHelp, member_set_app_help),
}


# ---------------------------------------------------------------- Was darf diese Rolle?

class RightGroup(BaseModel):
    # leer bei einer privaten Gruppe, in der die Admin-Person nicht ist
    id: UUID | None
    name: str | None
    mine: bool  # nur dort zeigt die Gruppenseite die Rechte


class RoleRight(BaseModel):
    """Eine Zeile in „Was darf diese Rolle?“; `key` ist das Recht, das Ziel der Freigabe oder die Kennung."""

    kind: Literal["important", "group", "app", "plugin", "plugin_manage", "personal"]
    key: str  # bei `plugin_manage` der Kurzname oder „*“ für alle
    name: str | dict[str, Any] | None = None  # Plugins deutsch und, wenn vorhanden, englisch
    groups: list[RightGroup] = []
    use: bool = False  # darf App oder Plugin nutzen
    roles: list[str | dict[str, Any]] = []  # Rollen darin


class RoleInfo(BaseModel):
    id: UUID
    people: int
    rights: list[RoleRight]


class RoleOverview(BaseModel):
    roles: list[RoleInfo]
    admins: int


class RolePerson(BaseModel):
    id: UUID
    display_name: str
    first_name: str | None
    last_name: str | None
    avatar_color: str | None
    listed: bool  # für andere sichtbar
    google: bool = False  # vergibt der Abgleich mit Google-Gruppen


class ClubAdminPerson(RolePerson):
    app_help: bool
    roles: list[str]


def rights(conn: Connection) -> dict[UUID, list[RoleRight]]:
    """Rechte je Rolle, nur im Kontext eines Vereins-Admins. Was in einem ausgeschalteten Modul steckt, wirkt nicht und
    fehlt."""
    on = club_config.modules(club_config.load(conn))
    out: dict[UUID, list[RoleRight]] = {}
    for rid in conn.execute(text("SELECT id FROM club_role WHERE may_send_important")).scalars():
        out.setdefault(rid, []).append(RoleRight(kind="important", key="important"))

    groups: dict[tuple[UUID, str], RoleRight] = {}
    for r in conn.execute(text("SELECT * FROM cf_admin_role_grants() ORDER BY name NULLS LAST")):
        right = groups.setdefault((r.club_role_id, r.capability), RoleRight(kind="group", key=r.capability))
        right.groups.append(RightGroup(id=r.rudel_id, name=r.name, mine=r.mine))
    for (rid, _), right in sorted(groups.items(), key=lambda x: CAPABILITIES.index(x[0][1])):
        out.setdefault(rid, []).append(right)

    items: dict[tuple[UUID, str, str], RoleRight] = {}

    def add(rid: UUID, kind: Literal["app", "plugin", "plugin_manage"], key: str, name: Any, role: Any) -> None:
        right = items.setdefault((rid, kind, key), RoleRight(kind=kind, key=key, name=name))
        if role is None:
            right.use = True
        else:
            right.roles.append(role)

    if on["apps"]:
        for r in conn.execute(text("""
                SELECT g.club_role, a.id, a.name, r.label FROM access_grant g
                LEFT JOIN oidc_app_role r ON r.id = g.app_role_id
                JOIN oidc_app a ON a.id = coalesce(g.app_id, r.app_id)
                WHERE g.club_role IS NOT NULL AND a.deleted_at IS NULL ORDER BY a.name, r.label""")):
            add(r.club_role, "app", str(r.id), r.name, r.label)
    if on["integrations"]:
        for r in conn.execute(text("""
                WITH x AS (SELECT plugin_id, club_role, NULL AS role FROM access_grant
                           WHERE target = 'plugin' AND club_role IS NOT NULL
                           UNION ALL SELECT plugin_id, club_role, role FROM plugin_role WHERE club_role IS NOT NULL)
                SELECT x.club_role, x.role, p.slug, v.manifest->'name' AS name,
                       (SELECT m->'label' FROM jsonb_array_elements(v.manifest->'roles') m WHERE m->>'id' = x.role)
                         AS label
                FROM x JOIN plugin p ON p.id = x.plugin_id AND p.status <> 'removing'
                JOIN plugin_version v ON v.id = coalesce(p.active_version, p.pending_version)
                ORDER BY p.slug, x.role""")):
            add(r.club_role, "plugin", r.slug, r.name, r.label or r.role)
        for r in conn.execute(text("""
                SELECT g.club_role, p.slug, v.manifest->'name' AS name FROM access_grant g
                LEFT JOIN plugin p ON p.id = g.plugin_id
                LEFT JOIN plugin_version v ON v.id = coalesce(p.active_version, p.pending_version)
                WHERE g.target IN ('plugin_manage', 'plugins_manage') AND g.club_role IS NOT NULL
                  AND p.status IS DISTINCT FROM 'removing' ORDER BY p.slug NULLS FIRST""")):
            add(r.club_role, "plugin_manage", r.slug or "*", r.name, None)
    for (rid, _, _), right in items.items():
        out.setdefault(rid, []).append(right)

    if on["personal_api"]:
        for r in conn.execute(text("""SELECT club_role, target FROM access_grant
                                      WHERE club_role IS NOT NULL AND target LIKE 'personal:%' ORDER BY target""")):
            out.setdefault(r.club_role, []).append(RoleRight(kind="personal", key=r.target))
    return out


@router.get("/admin/club-roles")
def overview(p: CurrentPrincipal) -> RoleOverview:
    """Aktive Personen und Rechte je Vereinsrolle; Name und Reihenfolge hat die App aus dem Sync."""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        found = rights(conn)
        rows = conn.execute(text("""
            SELECT c.id, (SELECT count(*) FROM cf_admin_member_roles() r JOIN member m ON m.id = r.member_id
                          WHERE r.club_role_id = c.id AND m.status = 'active') AS people
            FROM club_role c ORDER BY c.sort, c.name"""))
        admins = conn.execute(text("SELECT count(*) FROM member WHERE is_club_admin AND status = 'active'"))
        return RoleOverview(roles=[RoleInfo(id=r.id, people=r.people, rights=found.get(r.id, [])) for r in rows],
                            admins=admins.scalar_one())


@router.get("/admin/club-roles/{role_id}/members")
def members(role_id: UUID, p: CurrentPrincipal) -> list[RolePerson]:
    """Aktive Personen einer Rolle, auch die, die für andere noch nicht sichtbar sind"""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        return [RolePerson(**r) for r in conn.execute(text("""
            SELECT m.id, m.display_name, m.first_name, m.last_name, m.avatar_color, m.listed,
                   :r IN (SELECT cf_google_roles(m.id)) AS google
            FROM cf_admin_member_roles() r JOIN member m ON m.id = r.member_id
            WHERE r.club_role_id = :r AND m.status = 'active'
            ORDER BY lower(coalesce(m.last_name, m.display_name)), lower(m.first_name), m.id"""),
            {"r": role_id}).mappings()]


@router.get("/admin/club-admins")
def club_admins(p: CurrentPrincipal) -> list[ClubAdminPerson]:
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        return [ClubAdminPerson(**r) for r in conn.execute(text("""
            SELECT m.id, m.display_name, m.first_name, m.last_name, m.avatar_color, m.listed, m.app_help,
                   ARRAY(SELECT c.name FROM cf_admin_member_roles() r JOIN club_role c ON c.id = r.club_role_id
                         WHERE r.member_id = m.id ORDER BY c.sort, c.name) AS roles
            FROM member m WHERE m.is_club_admin AND m.status = 'active'
            ORDER BY lower(coalesce(m.last_name, m.display_name)), lower(m.first_name), m.id""")).mappings()]
