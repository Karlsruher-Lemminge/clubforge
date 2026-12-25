"""Abmelden aus der Ferne (OpenID Connect Back-Channel Logout 1.0, Migration 0071). Läuft im Worker, eigener Faden.

- Was den Zugang ändern kann, trägt ein Trigger in `oidc_recheck` ein. Geprüft wird dann der Stand, nicht das Ereignis:
  App noch da, Freigabe noch da, ausgestellte Rollen noch da, Sitzung bei clubforge nicht beendet. Alle fünf Minuten
  kommt jede offene Anmeldung dran, falls einmal ein Eintrag fehlt.
- Ein Eintrag bleibt zehn Sekunden stehen und wird so lange wieder geprüft: Eine Anmeldung, die im selben Augenblick
  entsteht, ist beim ersten Mal womöglich noch nicht zu sehen.
- Die App bekommt ein signiertes Token mit ihrer Kennung der Person und der Anmeldung (`sid`), sonst nichts. Zugestellt
  wird nur durch `netguard`. Jeder Versuch hat ein eigenes, kurzes Token.
- Das Modul spielt hier keine Rolle: Wer austritt, muss auch dann hinaus, wenn „Apps“ gerade ausgeschaltet ist."""

import logging
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpcore
import httpx
import jwt
from sqlalchemy import Connection, text

from .. import keys, netguard
from ..config import oidc_extra_hosts
from ..db import engine
from ..ids import uuid7
from . import issuer

log = logging.getLogger("clubforge.oidc")

EVENT = "http://schemas.openid.net/event/backchannel-logout"
TOKEN_TTL_S = 120
BACKOFF = [timedelta(seconds=10), timedelta(seconds=30), timedelta(minutes=1), timedelta(minutes=5),
           timedelta(minutes=30), timedelta(hours=2), timedelta(hours=12)]
MAX_ATTEMPTS = len(BACKOFF) + 1
LEASE = timedelta(minutes=2)
SETTLE = timedelta(seconds=10)
SWEEP_S = 300
TOTAL_S = 10.0

END = """
WITH ended AS (
  UPDATE oidc_login l SET ended_at = now(), ended_reason = x.reason
  FROM (SELECT o.id, CASE
          WHEN NOT a.enabled OR a.deleted_at IS NOT NULL THEN 'app_off'
          WHEN NOT cf_may_use('app', a.id, o.member_id) THEN 'not_allowed'
          WHEN s.revoked_at IS NOT NULL THEN 'session'
          WHEN NOT o.roles <@ cf_oidc_roles(a.id, o.member_id) THEN 'role_lost' END AS reason
        FROM oidc_login o JOIN oidc_app a ON a.id = o.app_id LEFT JOIN session s ON s.id = o.session_id
        WHERE o.ended_at IS NULL AND (:all OR o.member_id = ANY(:m))) x
  WHERE l.id = x.id AND x.reason IS NOT NULL AND l.ended_at IS NULL
  RETURNING l.id, l.app_id, l.member_id)
INSERT INTO oidc_logout (id, app_id, subject, login_id)
SELECT gen_random_uuid(), e.app_id, s.subject, e.id FROM ended e
JOIN oidc_app a ON a.id = e.app_id AND a.backchannel_logout_uri IS NOT NULL
JOIN oidc_subject s ON s.app_id = e.app_id AND s.member_id = e.member_id
"""


def end_lost(conn: Connection, members: list[UUID] | None = None) -> int:
    """Beendet Anmeldungen, die nicht mehr sein dürfen, und legt Aufträge für die Apps an. Rückgabe: Zahl der
    Aufträge."""
    return conn.execute(text(END), {"all": members is None, "m": members or []}).rowcount


def recheck_once(now: datetime | None = None) -> int:
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        rows = conn.execute(text("SELECT id, member_id, created_at FROM oidc_recheck ORDER BY id LIMIT 1000 "
                                 "FOR UPDATE SKIP LOCKED")).all()
        if not rows:
            return 0
        everyone = any(r.member_id is None for r in rows)
        n = end_lost(conn, None if everyone else list({r.member_id for r in rows}))
        conn.execute(text("DELETE FROM oidc_recheck WHERE id = ANY(:i) AND created_at < :t"),
                     {"i": [r.id for r in rows], "t": now - SETTLE})
    return n


def drop_deleted(now: datetime | None = None) -> int:
    """Gelöschte Apps: weg, sobald alle abgemeldet sind, spätestens nach einem Tag."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        return conn.execute(text("""
            DELETE FROM oidc_app a WHERE a.deleted_at < :settled AND (a.deleted_at < :late OR (
              NOT EXISTS (SELECT 1 FROM oidc_login l WHERE l.app_id = a.id AND l.ended_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM oidc_logout o WHERE o.app_id = a.id AND o.status = 'pending')))"""),
            {"settled": now - SETTLE, "late": now - timedelta(days=1)}).rowcount


# ---------------------------------------------------------------- Zustellung


def logout_token(client_id: str, subject: str, login: UUID) -> str:
    """OpenID Connect Back-Channel Logout 1.0 § 2.4. Ohne `nonce`, damit es nie als ID-Token durchgeht."""
    now, key = int(time.time()), keys.oidc_signing_key()
    return jwt.encode({"iss": issuer(), "aud": client_id, "iat": now, "exp": now + TOKEN_TTL_S, "jti": str(uuid7()),
                       "sub": subject, "sid": str(login), "events": {EVENT: {}}},
                      key.key, algorithm="RS256", headers={"kid": key.kid, "typ": "logout+jwt"})


def _post(http: httpx.Client, url: str, token: str, extra: frozenset[str]) -> str | None:
    """Fehler als kurzer Text ohne Inhalt der Antwort, `None` bei Erfolg."""
    if reason := netguard.url_problem(url, extra):
        return reason
    netguard.deadline.at = time.monotonic() + TOTAL_S
    try:
        with http.stream("POST", url, data={"logout_token": token}) as r:  # der Inhalt interessiert nicht
            return None if r.status_code in (200, 204) else f"HTTP {r.status_code}"
    except netguard.Blocked:
        return "Private oder reservierte Adresse"
    except (httpx.HTTPError, httpx.InvalidURL, httpcore.NetworkError, httpcore.TimeoutException,
            httpcore.ProtocolError, OSError) as e:
        return type(e).__name__
    finally:
        netguard.deadline.at = None


def deliver_once(now: datetime | None = None, *, only: list[UUID] | None = None, limit: int = 10,
                 extra_hosts: frozenset[str] | None = None) -> int:
    """Fällige Aufträge senden; Rückgabe: Zahl bearbeiteter Aufträge. `now`, `only` (Apps), `extra_hosts`: Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        rows = conn.execute(text("""
            WITH due AS (SELECT id FROM oidc_logout WHERE status = 'pending' AND not_before <= :now
                           AND (:all OR app_id = ANY(:only))
                         ORDER BY not_before, id LIMIT :n FOR UPDATE SKIP LOCKED)
            UPDATE oidc_logout o SET attempts = o.attempts + 1, not_before = :lease, updated_at = now()
            FROM due, oidc_app a WHERE o.id = due.id AND a.id = o.app_id
            RETURNING o.id, o.subject, o.login_id, o.attempts, a.client_id, a.backchannel_logout_uri AS url"""),
            {"now": now, "lease": now + LEASE, "n": limit, "all": only is None, "only": only or []}).all()
    if not rows:
        return 0
    extra = oidc_extra_hosts() if extra_hosts is None else extra_hosts
    with netguard.client("clubforge-logout/1", httpx.Timeout(5.0), extra) as http, \
            ThreadPoolExecutor(4, thread_name_prefix="oidc-logout") as pool:  # eine langsame App hält keine andere auf
        list(pool.map(lambda r: _deliver(http, r, now, extra), rows))
    return len(rows)


def _deliver(http: httpx.Client, r, now: datetime, extra: frozenset[str]) -> None:
    error = _post(http, r.url, logout_token(r.client_id, r.subject, r.login_id), extra) if r.url else \
        "keine Abmeldeadresse"
    again = error is not None and r.url is not None and r.attempts < MAX_ATTEMPTS
    with engine.begin() as conn:
        conn.execute(text("""UPDATE oidc_logout SET status = :s, last_error = :e, not_before = :t, updated_at = now()
                             WHERE id = :i"""),
                     {"s": "sent" if error is None else "pending" if again else "failed", "e": error,
                      "t": now + BACKOFF[r.attempts - 1] if again else now, "i": r.id})
    if error is not None:
        log.warning("Abmelden bei %s: %s (Versuch %d)", r.client_id, error, r.attempts)


def loop(stop: Callable[[], bool], pause: float = 1) -> None:
    swept = 0.0
    while not stop():
        try:
            if time.monotonic() - swept > SWEEP_S:
                swept = time.monotonic()
                with engine.begin() as conn:
                    end_lost(conn)
                drop_deleted()
            recheck_once()
            if deliver_once():
                continue
        except Exception:
            log.exception("Fehler beim Abmelden aus Apps")
        time.sleep(pause)
