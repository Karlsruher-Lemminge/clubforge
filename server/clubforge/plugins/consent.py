"""Zustimmung einer Person zu einem Plugin (Entwurf Plugin-System § 6.2, § 6.3).

Eine Zeile je Weitergabe oder Handlung. `identity` steht für die Weitergabe der Kennung selbst; ohne sie gibt es kein
Token. Die übrigen Schlüssel sind Rechte: was über die Person ins Token kommt, Zu- und Absagen für den Dienst
(`commitments:read`), Anwesenheit (`attendance:read`) und das Handeln in ihrem Namen (`act:…`). Zustimmen lässt sich nur
zu dem, was der Admin erteilt hat.

„Im Hintergrund“ heißt: Der Dienst darf es ohne offene Seite. Das gilt höchstens ein Jahr, dann fragt die App neu."""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from ..errors import Problem
from ..outbox import emit
from .registry import Plugin

IDENTITY = "identity"
# Rechte, die etwas über die Person verraten: im Token (`tokens.issue`), bei `members:checks` über die Brücke
DISCLOSING = ("identity:name", "identity:roles", "members:read", "members:external_id", "members:checks")
# Nutzt nur ein Dienst, also ohne offene Seite: Die Zustimmung gilt immer auch im Hintergrund
SERVICE_ONLY = ("commitments:read", "attendance:read")
BACKGROUND_FOR = timedelta(days=365)


@dataclass(frozen=True)
class Grant:
    scope: str
    background: bool = False


def kind_of(scope: str) -> str:
    return "act" if scope.startswith("act:") else "identity"


def required(plugin: Plugin) -> list[str]:
    """Wozu die Person zustimmen muss, bevor das Plugin ein Token bekommt."""
    return [IDENTITY, *(s for s in DISCLOSING if s in plugin.scopes)]


def possible(plugin: Plugin) -> list[str]:
    """Wozu sie überhaupt zustimmen kann, in fester Reihenfolge."""
    if plugin.manifest.identity == "none":
        return []
    return [*required(plugin), *(s for s in SERVICE_ONLY if s in plugin.scopes),
            *sorted(s for s in plugin.scopes if s.startswith("act:"))]


def granted(conn: Connection, plugin: UUID, member: UUID, scope: str, *, background: bool = False) -> bool:
    return bool(conn.execute(text("SELECT cf_plugin_consent(:p, :m, :s, :b)"),
                             {"p": plugin, "m": member, "s": scope, "b": background}).scalar())


def valid(conn: Connection, plugin: UUID) -> list[str]:
    """Gültige Zustimmungen der handelnden Person, für die Anzeige."""
    return list(conn.execute(text("""SELECT scope FROM plugin_consent WHERE plugin_id = :p AND member_id = cf_member()
                                     AND (expires_at IS NULL OR expires_at > now()) ORDER BY kind DESC, scope"""),
                             {"p": plugin}).scalars())


def missing(conn: Connection, plugin: Plugin, member: UUID) -> list[str]:
    return [s for s in required(plugin) if not granted(conn, plugin.id, member, s)]


def grant(conn: Connection, plugin: Plugin, member: UUID, grants: Collection[Grant]) -> None:
    """Zustimmungen setzen, im Kontext der Person. Eine vorhandene gilt danach so, wie sie jetzt gegeben wird."""
    allowed = possible(plugin)
    now = datetime.now(UTC)
    for g in grants:
        if g.scope not in allowed:
            raise Problem(422, "invalid_scope", "Dieses Recht hat das Plugin nicht oder es braucht keine Zustimmung")
        background = g.background or g.scope in SERVICE_ONLY
        if background and g.scope not in SERVICE_ONLY and not g.scope.startswith("act:"):
            raise Problem(422, "invalid_scope",
                          "Im Hintergrund gibt es nur Handeln und das Lesen von Zusagen und Anwesenheit")
        conn.execute(text("""INSERT INTO plugin_consent (plugin_id, member_id, kind, scope, background, expires_at)
                             VALUES (:p, :m, :k, :s, :b, :e)
                             ON CONFLICT (plugin_id, member_id, kind, scope) DO UPDATE
                             SET background = excluded.background, expires_at = excluded.expires_at,
                                 granted_at = now()"""),
                     {"p": plugin.id, "m": member, "k": kind_of(g.scope), "s": g.scope, "b": background,
                      "e": now + BACKGROUND_FOR if background else None})


def revoke(conn: Connection, plugin: UUID, member: UUID, kind: str | None, scope: str | None) -> None:
    """Widerrufen und dem Dienst melden, was entfällt (`ConsentRevoked`); ohne `kind` und `scope` alles. Ohne Kennung
    ist der Rest der Weitergabe hinfällig: `identity` zu entziehen, entzieht alles dieser Art.

    Alles zu entziehen, wird auch dann gemeldet, wenn keine Zeile mehr da ist: Der Dienst kann die Person noch kennen,
    und genau diese Meldung lässt ihn löschen. Plugin-Sitzungen enden mit."""
    if scope == IDENTITY:
        scope = None
    where, values = "plugin_id = :p AND member_id = :m", {"p": plugin, "m": member}
    if kind is not None:
        where, values = f"{where} AND kind = :k", {**values, "k": kind}
    if scope is not None:
        where, values = f"{where} AND scope = :s", {**values, "s": scope}
    gone = conn.execute(text(f"DELETE FROM plugin_consent WHERE {where}"), values).rowcount
    if scope is None and kind != "act":
        conn.execute(text("""UPDATE plugin_session SET revoked_at = now()
                             WHERE plugin_id = :p AND member_id = :m AND revoked_at IS NULL"""), values)
    if gone or kind is None:
        emit(conn, "ConsentRevoked", "member", member, member,
             {"plugin_id": plugin, "member_id": member, "kind": kind, "scope": scope})
