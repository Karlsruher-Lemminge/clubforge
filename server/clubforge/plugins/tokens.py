"""Plugin-Token (Entwurf Plugin-System § 6.3): Ausweis einer Person gegenüber dem Dienst eines Plugins.

Signiert mit dem Schlüssel aus dem JWKS der Instanz, `aud = plugin:<slug>`. API (`aud = api`) und PowerSync nehmen es
nicht an. `sub` ist die Kennung für dieses Plugin; alles Weitere steht nur mit Recht **und** Zustimmung darin."""

import time
from datetime import UTC, datetime

import jwt
from sqlalchemy import Connection, text

from .. import keys
from ..config import settings
from ..errors import Problem
from . import consent, registry
from .session import PluginUser

TTL_S = 300


def audience(slug: str) -> str:
    return f"plugin:{slug}"


def issue(conn: Connection, u: PluginUser) -> tuple[str, datetime]:
    """Token für die Person, im Kontext der Person. Fehlt eine Zustimmung: `403 consent_required` mit `missing`."""
    p, m = u.plugin, u.member_id
    now = time.time_ns() // 1_000_000  # vor der Prüfung: Ein Widerruf danach darf nicht älter aussehen als das Token
    if missing := consent.missing(conn, p, m):
        raise Problem(403, "consent_required", "Dafür fehlt noch deine Zustimmung", missing=missing)
    exp = now // 1000 + TTL_S
    claims: dict = {"iss": settings.public_url, "aud": audience(p.slug), "sub": str(registry.subject(conn, p.id, m)),
                    "iat": now / 1000, "exp": exp, "ver": p.version}
    if "identity:name" in p.scopes:
        claims["name"] = conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": m}).scalar_one()
    if "identity:roles" in p.scopes:
        claims["roles"] = sorted(registry.roles(conn, p.id, m))
        claims["groups"] = [str(i) for i in conn.execute(text("""
            SELECT r.id FROM rudel r JOIN rudel_membership rm ON rm.rudel_id = r.id
            WHERE rm.member_id = :m AND r.visibility <> 'private' AND r.kind <> 'all_members' AND r.archived_at IS NULL
            ORDER BY r.id"""), {"m": m}).scalars()]
    if "members:read" in p.scopes:
        claims["member_id"] = str(m)
    if "members:external_id" in p.scopes:
        claims["external_id"] = conn.execute(text("SELECT external_id FROM cf_member_private(ARRAY[CAST(:m AS uuid)])"),
                                             {"m": m}).scalar()
    key, kid = keys.signing_key()
    return jwt.encode(claims, key, algorithm="EdDSA", headers={"kid": kid}), datetime.fromtimestamp(exp, UTC)
