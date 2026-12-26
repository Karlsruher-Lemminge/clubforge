"""Apps an der persönlichen API, im Namen der angemeldeten Person (docs/apps, Migration 0077).

- Die App fragt mit `api:read`, `api:write`, `api:people`, `api:publish`. Es zählt, was die Verwaltung ihr erlaubt;
  den Rest lässt clubforge weg, wie OpenID Connect es für Unbekanntes vorsieht. `scope` in der Antwort sagt, was gilt.
- Die Freigaben unter „Zugriff für Programme“ gelten hier nicht: Sie sagen, wer sich selbst Keys und Assistenten holen
  darf. Das Modul muss trotzdem an sein, damit der Verein alles auf einmal anhalten kann.
- Token wie bei Assistenten (`cf_oauth_refresh`, `cf_oauth_login`), aber für ein anderes Ziel: An `/mcp` gelten sie
  nicht, und Token von Assistenten gelten hier nicht. Erneuern kann nur, wer das Geheimnis der App hat.
- Das erste Zugangstoken ist dasselbe wie das für `userinfo`: Bibliotheken kennen nur eines."""

import secrets
from datetime import timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from .. import audit, club_config
from ..config import settings
from ..ids import uuid7
from ..integrations import token_hash
from ..outbox import emit
from ..personal import MODULE as PERSONAL
from ..personal import RIGHTS

PREFIX = "api:"
SCOPES = tuple(PREFIX + r for r in RIGHTS)
REFRESH_PREFIX = "cfr_"
ACCESS_TTL, REFRESH_TTL = timedelta(hours=1), timedelta(days=30)


def resource() -> str:
    return f"{settings.public_url}/api/v1/personal"


def on(conn: Connection) -> bool:
    return club_config.modules(club_config.load(conn))[PERSONAL]


def wanted(conn: Connection, app: UUID, scope: str) -> list[str]:
    """Rechte, um die die App bittet und die sie haben darf"""
    asked = scope.split()
    if not any(s in asked for s in SCOPES) or not on(conn):
        return []
    most = conn.execute(text("SELECT cf_oidc_api_rights(:a)"), {"a": app}).scalar() or []
    return [r for r in RIGHTS if PREFIX + r in asked and r in most]


def _scope(rights: list[str]) -> str:
    return " ".join(PREFIX + r for r in RIGHTS if r in rights)


def connect(conn: Connection, login: UUID, access: str) -> dict | None:
    """Zugriff zur Anmeldung, in der Transaktion von `cf_oidc_connect`. `access` gilt damit auch an der API."""
    if not on(conn):
        return None
    refresh, cid = REFRESH_PREFIX + secrets.token_urlsafe(32), uuid7()
    made = conn.execute(text("SELECT * FROM cf_oidc_api_connect(:l, :c, :res, :a, :r, :ttl)"),
                        {"l": login, "c": cid, "res": resource(), "a": token_hash(access), "r": token_hash(refresh),
                         "ttl": ACCESS_TTL}).one_or_none()
    if made is None:
        return None
    if made.first:  # nur nach einer Zustimmung, nicht bei jeder Anmeldung
        conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(made.member_id)})
        emit(conn, "AssistantConnected", "oauth_connection", cid, made.member_id, {"member_id": made.member_id})
    return {"refresh_token": refresh, "expires_in": int(ACCESS_TTL.total_seconds()), "scope": _scope(made.rights)}


def renew(conn: Connection, app: UUID, client_id: str, raw: str, access: str) -> tuple[str, UUID | None, dict]:
    """(Ergebnis von `cf_oauth_refresh` oder `unknown`, Verbindung, Antwort). Die Antwort gilt nur bei `ok`."""
    refresh = REFRESH_PREFIX + secrets.token_urlsafe(32)
    t = conn.execute(text("SELECT * FROM cf_oauth_refresh(:h, :c, :res, :a, :r, :at, :rt)"),
                     {"h": token_hash(raw), "c": client_id, "res": resource(), "a": token_hash(access),
                      "r": token_hash(refresh), "at": ACCESS_TTL, "rt": REFRESH_TTL}).one_or_none()
    if t is None:
        return "unknown", None, {}
    if t.state == "reused":
        audit.write(conn, None, "app.api_reuse", "oidc_app", app, before={"member_id": t.member_id})
    return t.state, t.connection_id, {"access_token": access, "token_type": "Bearer", "refresh_token": refresh,
                                      "expires_in": int(ACCESS_TTL.total_seconds()), "scope": _scope(t.rights)}
