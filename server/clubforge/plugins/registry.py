"""Installierte Plugins lesen (Schnittstellen § 3, Migration 0052).

Die Tabellen sieht per RLS nur ein Vereins-Admin. Gefragt wird aber im Kontext eines Mitglieds, eines Dienstes
(`app.integration_id`) und ohne Kontext (öffentliche Seite, Worker). Deshalb läuft hier alles über DEFINER-Funktionen;
ein direktes SELECT lieferte dort still nichts.

Ein `Plugin` gibt es nur, solange es eingeschaltet, freigegeben und das Modul `integrations` an ist. `scopes` und
`connect_hosts` sind das Wirksame, nie das bloß Erteilte."""

from dataclasses import dataclass
from functools import lru_cache
from uuid import UUID

from sqlalchemy import Connection, text

from .. import access, club_config
from ..errors import Problem, say
from .changes import effective_hosts, effective_scopes
from .manifest import Manifest, Name, Page


@dataclass(frozen=True)
class Plugin:
    id: UUID
    slug: str
    version: str
    name: Name
    status: str
    account_id: UUID
    scopes: frozenset[str]  # erteilt und im aktiven Manifest
    connect_hosts: frozenset[str]  # ebenso
    # freigegeben, ohne inzwischen private und archivierte; None = nicht beschränkt, leer = nirgends
    group_ids: frozenset[UUID] | None
    manifest: Manifest  # der aktiven Fassung
    version_id: UUID  # plugin_version.id, für die Dateien des Pakets
    service_url: str | None  # Basisadresse des Dienstes ohne „/“ am Ende
    public: bool  # nur bei identity: none

    def need(self, *scopes: str) -> None:
        for s in scopes:
            if s not in self.scopes:
                raise Problem(403, "missing_scope",
                              say("detail.plugin_missing_scope", "Dem Plugin fehlt das Recht {scope}", scope=s),
                              scope=s)


@lru_cache(maxsize=256)
def read_manifest(version_id: UUID, dump: str) -> Manifest:
    """Eine Fassung ändert sich nie; geprüft wurde sie beim Hochladen."""
    return Manifest.model_validate_json(dump)


def _select(conn: Connection, slug: str | None = None, account_id: UUID | None = None) -> list[Plugin]:
    if not club_config.modules(club_config.load(conn))["integrations"]:
        return []
    rows = conn.execute(text("""SELECT id, slug, status, account_id, scopes, connect_hosts, service_url, public,
                                       version_id, version, manifest::text AS manifest,
                                       cf_plugin_groups(id) AS group_ids
                                FROM cf_plugins(CAST(:s AS text), CAST(:a AS uuid))"""),
                        {"s": slug, "a": account_id}).all()
    out = []
    for r in rows:
        m = read_manifest(r.version_id, r.manifest)
        out.append(Plugin(
            id=r.id, slug=r.slug, version=r.version, name=m.name, status=r.status, account_id=r.account_id,
            scopes=effective_scopes(r.scopes, m), connect_hosts=effective_hosts(r.connect_hosts, m),
            group_ids=None if r.group_ids is None else frozenset(r.group_ids),
            manifest=m, version_id=r.version_id, service_url=r.service_url,
            public=r.public and m.identity == "none"))
    return out


def load(conn: Connection, slug: str) -> Plugin | None:
    """Das Plugin, wenn es eingeschaltet und das Modul an ist."""
    return next(iter(_select(conn, slug=slug)), None)


def load_all(conn: Connection) -> list[Plugin]:
    return _select(conn)


def own_group(conn: Connection, p: Plugin) -> dict | None:
    """Die Gruppe eines Plugins mit `private_group`; genutzt wird es ohnehin nur von ihren Mitgliedern"""
    if not p.manifest.private_group:
        return None
    r = conn.execute(text("""SELECT r.id, r.name, cf_is_club_admin() OR EXISTS (
                                 SELECT 1 FROM rudel_membership rm
                                 WHERE rm.rudel_id = r.id AND rm.member_id = cf_member() AND rm.role = 'admin') AS admin
                             FROM rudel r WHERE r.id = cf_plugin_own_group(:p)"""), {"p": p.id}).one_or_none()
    return r and {"id": str(r.id), "name": r.name, "admin": r.admin}


def not_found() -> Problem:
    return Problem(404, "plugin_not_found", "Dieses Plugin gibt es nicht oder es ist abgeschaltet")


def forbidden() -> Problem:
    """Für Commands: Die App hat die Eingabe schon angenommen und zeigt den Grund bei der abgelehnten Änderung."""
    return Problem(403, "plugin_forbidden", "Dieses Plugin ist für dich nicht freigegeben")


def require(conn: Connection, slug: str, *scopes: str) -> Plugin:
    p = load(conn, slug)
    if p is None:
        raise not_found()
    p.need(*scopes)
    return p


def may_use(conn: Connection, p: Plugin, member: UUID) -> bool:
    return access.may_use(conn, access.PLUGIN, member, p.id)


def require_for(conn: Connection, slug: str, member: UUID) -> Plugin:
    """Für eine Person: Ohne Freigabe gibt es das Plugin nicht. Vor jeder anderen Prüfung fragen, denn auch ein 409
    verriete es."""
    p = require(conn, slug)
    if not may_use(conn, p, member):
        raise not_found()
    return p


def visible_pages(m: Manifest, roles: frozenset[str]) -> list[Page]:
    """Seiten, die an mindestens einer für die Person sichtbaren Stelle stehen oder an gar keiner"""
    placed = [s for s in m.slots if s.page is not None]
    shown = {s.page for s in placed if s.visible_to is None or roles & set(s.visible_to)}
    return [p for p in m.pages if p.id in shown or p.id not in {s.page for s in placed}]


def by_account(conn: Connection, account_id: UUID) -> Plugin | None:
    """Plugin zu einem Dienstkonto; None bei einem Konto ohne Manifest."""
    return next(iter(_select(conn, account_id=account_id)), None)


def subject(conn: Connection, plugin: UUID, member: UUID) -> UUID:
    """Kennung der Person für dieses Plugin; angelegt beim ersten Mal. Nicht für Plugins ohne Identität und nicht neu
    für Anonymisierte (`409 no_subject`). Die Statistik hat eine eigene (`stats.person_id`)."""
    v = conn.execute(text("SELECT cf_plugin_subject(:p, :m, false)"), {"p": plugin, "m": member}).scalar()
    if v is None:
        # ohne IDs im Text: Der Fehler kann beim Plugin ankommen
        raise Problem(409, "no_subject", "Für diese Person gibt es bei diesem Plugin keine Kennung")
    return v


def member_of(conn: Connection, plugin: UUID, subject: UUID) -> UUID | None:
    """Person zu einer Kennung. Ob sie noch aktiv ist, prüft der Aufrufer. Für Angaben des Plugins: `known_member`."""
    return conn.execute(text("SELECT cf_plugin_member(:p, :s)"), {"p": plugin, "s": subject}).scalar()


def known_member(conn: Connection, plugin: UUID, subject: UUID) -> UUID | None:
    """Person zu einer Kennung, die das Plugin schickt, im Kontext der Person oder des Dienstes. Eine ohne gültige
    Zustimmung gilt als unbekannt (Migration 0054)."""
    return conn.execute(text("SELECT cf_plugin_known_member(:p, :s)"), {"p": plugin, "s": subject}).scalar()


def roles(conn: Connection, plugin: UUID, member: UUID) -> frozenset[str]:
    """Rollen der Person im Plugin samt `club_admin`; leer für Ausgetretene und App-Gesperrte."""
    return frozenset(conn.execute(text("SELECT cf_plugin_member_roles(:p, :m)"),
                                  {"p": plugin, "m": member}).scalar() or [])


def shows_entries(conn: Connection, plugin: UUID) -> bool:
    """Zeigt die App die `slots`? Der Admin kann sie ausblenden (Migration 0065). Kein Zugriffsschutz: Welche
    Seiten jemand öffnen darf, sagt allein `visible_pages`."""
    return bool(conn.execute(text("SELECT cf_plugin_entries(:p)"), {"p": plugin}).scalar())


def page_settings(conn: Connection, plugin: UUID) -> dict:
    """Einstellungen mit `page: true`; Geheimnisse nie."""
    return conn.execute(text("SELECT cf_plugin_page_settings(:p)"), {"p": plugin}).scalar_one()
