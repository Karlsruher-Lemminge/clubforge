"""Wer eine Plugin-Seite benutzt (Schnittstellen § 3): in der App mit der gewöhnlichen Anmeldung, im System-Browser des
Handys mit einer Plugin-Sitzung.

Eine Plugin-Sitzung (`cfp_…`) ist keine Anmeldung an clubforge: Sie öffnet nur die Endpunkte ihres Plugins unter
`/api/v1/plugins/<slug>/`, die `CurrentPluginUser` verwenden. `auth.current` kennt sie nicht und lehnt sie überall sonst
ab. Plugins ohne Identität haben nie einen `PluginUser`: Sonst entstünden Zeilen mit `member_id`."""

import hashlib
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, Header, Request
from sqlalchemy import Connection, text

from .. import auth
from ..db import tx
from ..errors import Problem
from ..ids import uuid7
from . import registry
from .registry import Plugin

SESSION_PREFIX = "cfp_"
SESSION_TTL = timedelta(minutes=60)


@dataclass(frozen=True)
class PluginUser:
    plugin: Plugin
    member_id: UUID
    via: Literal["app", "handoff"]


def token_hash(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def create_session(conn: Connection, plugin: Plugin, member_id: UUID, page: str) -> tuple[str, datetime]:
    """Plugin-Sitzung für den System-Browser, im Kontext der Person. `page` ist nur die Startseite."""
    if plugin.manifest.identity == "none":
        raise identity_none()
    raw, expires = SESSION_PREFIX + secrets.token_urlsafe(32), datetime.now(UTC) + SESSION_TTL
    conn.execute(text("""INSERT INTO plugin_session (id, token_hash, plugin_id, member_id, page, expires_at)
                         VALUES (:i, :h, :p, :m, :s, :e)"""),
                 {"i": uuid7(), "h": token_hash(raw), "p": plugin.id, "m": member_id, "s": page, "e": expires})
    return raw, expires


def identity_none() -> Problem:
    return Problem(409, "identity_none", "Dieses Plugin läuft ohne Identität und erfährt nie, wer es benutzt")


def current_plugin_user(slug: str, request: Request, authorization: Annotated[str | None, Header()] = None,
                        x_cf_csrf: Annotated[str | None, Header()] = None) -> PluginUser:
    """FastAPI-Dependency für `/api/v1/plugins/{slug}/…`."""
    via: Literal["app", "handoff"] = "app"
    if authorization and authorization[:7].lower() == "bearer " and authorization[7:].startswith(SESSION_PREFIX):
        via = "handoff"
        with tx() as conn:
            s = conn.execute(text("SELECT slug, member_id FROM cf_plugin_session(:h)"),
                             {"h": token_hash(authorization[7:])}).one_or_none()
        if s is None or s.slug != slug:
            raise Problem(401, "invalid_session", "Diese Sitzung gilt hier nicht oder ist abgelaufen")
        member_id = s.member_id
    else:
        member_id = auth.current(auth.current_any(request, authorization, x_cf_csrf)).member_id
    with tx(member_id) as conn:
        plugin = registry.require_for(conn, slug, member_id)
    if plugin.manifest.identity == "none":
        raise identity_none()
    return PluginUser(plugin, member_id, via)


CurrentPluginUser = Annotated[PluginUser, Depends(current_plugin_user)]


@contextmanager
def plugin_tx(u: PluginUser) -> Iterator[Connection]:
    """Transaktion im Kontext der Person **und** des Plugins (`cf_member()`, `cf_plugin()`)."""
    with tx(u.member_id) as conn:
        conn.execute(text("SELECT set_config('app.plugin_id', :p, true)"), {"p": str(u.plugin.id)})
        yield conn
