"""Verantwortliche sind Co-Hosts ihres Google-Meet-Treffens (F-EVT-19 AK7).

Ein Abgleich statt einzelner Ereignisse: Soll sind die Verantwortlichen kommender Termine mit Meet-Link, Ist steht in
`meet_cohost`. So stimmen auch geteilte Serien, Vertretungen, Austritte und neue Adressen, und nach einem Ausfall von
Google holt der nächste Lauf auf.

- Den Raum hinter einem Link nennt Google nur dem Konto, das ihn angelegt hat. Fremde Links bleiben unberührt.
- Co-Hosts gehören bei Google zur Moderation des Raums. Sie wird deshalb ohne Einschränkung eingeschaltet:
  Chat, Reaktionen und Bildschirm bleiben für alle frei.
- An Google geht nur die Adresse, am liebsten die der Google-Anmeldung. Einen Tag nach dem letzten Termin trägt der
  Worker alle wieder aus.
- Google wird nie innerhalb einer Datenbank-Transaktion gerufen.
"""

import logging
import time
from collections.abc import Callable

import httpx
from sqlalchemy import text

from . import meet
from .db import engine
from .ids import stable

log = logging.getLogger(__name__)
PER_RUN = 25  # Aufrufe je Lauf, damit eine lange Liste nicht am Kontingent von Google scheitert
MODERATION = {"config": {"moderation": "ON", "moderationRestrictions": {
    "chatRestriction": "NO_RESTRICTION", "reactionRestriction": "NO_RESTRICTION",
    "presentRestriction": "NO_RESTRICTION", "defaultJoinAsViewerType": "OFF"}}}

WANTED = text(r"""
WITH link AS (
  SELECT DISTINCT o.id AS occurrence_id, o.event_id,
         substring(coalesce(o.meeting_override, e.meeting)->>'url'
                   FROM '^https://meet\.google\.com/([a-z]+-[a-z]+-[a-z]+)') AS code
  FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE e.deleted_at IS NULL AND o.cancelled_at IS NULL AND o.end_at > now() - interval '1 day'
    AND (e.meeting IS NOT NULL OR o.meeting_override IS NOT NULL)
), who AS (
  SELECT l.code, r.member_id FROM link l JOIN event_responsible r ON r.event_id = l.event_id
  UNION
  SELECT l.code, r.member_id FROM link l JOIN occurrence_responsible r ON r.occurrence_id = l.occurrence_id
)
SELECT w.code, m.id AS member_id, lower(coalesce(
  (SELECT i.email FROM member_identity i JOIN auth_provider p ON p.id = i.provider
   WHERE i.member_id = m.id AND p.issuer = :google AND i.email <> '' ORDER BY i.last_used_at DESC NULLS LAST LIMIT 1),
  (SELECT x.email_normalized FROM member_email x WHERE x.member_id = m.id
   ORDER BY split_part(x.email_normalized, '@', 2) = split_part(lower(:account), '@', 2) DESC, x.priority LIMIT 1),
  m.email)) AS email
FROM who w JOIN member m ON m.id = w.member_id
WHERE w.code IS NOT NULL AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
ORDER BY w.code, m.id""")


class Unavailable(Exception):
    """Google ist gestört oder bremst: später weiter"""


def _call(h: httpx.Client, a, method: str, path: str, **kw) -> httpx.Response:
    r = meet.call(h, a, method, f"{meet.SPACES_URL}/{path}", **kw)
    if r.status_code in (401, 429) or r.status_code >= 500:
        raise Unavailable(meet._reason(r))
    return r


def _room(h: httpx.Client, a, code: str) -> str | None:
    """Googles Kennung zum Link; None, wenn der Raum nicht vom Konto des Vereins ist"""
    r = _call(h, a, "GET", code)
    if r.status_code != 200:
        return None
    space = str(r.json()["name"]).removeprefix("spaces/")
    r = _call(h, a, "PATCH", space, params={"updateMask": "config.moderation,config.moderationRestrictions"},
              json=MODERATION)
    if r.status_code != 200:  # Regel der Organisation: Eintragen trotzdem versuchen
        log.warning("Google Meet: Moderation nicht eingeschaltet: %s", meet._reason(r))
    return space


def _add(h: httpx.Client, a, space: str, email: str) -> tuple[str | None, str | None]:
    """(Kennung des Eintrags, Fehler)"""
    r = _call(h, a, "POST", f"{space}/members", json={"email": email, "role": "COHOST"})
    if r.status_code == 200:
        return str(r.json()["name"]), None
    error = meet._reason(r)
    if r.status_code in (400, 409):  # steht vielleicht schon drin, etwa nach einem Abbruch vor dem Speichern
        found = _call(h, a, "GET", f"{space}/members", params={"pageSize": 500})
        for x in found.json().get("members", []) if found.status_code == 200 else []:
            if str(x.get("email", "")).lower() == email and x.get("role") == "COHOST":
                return str(x["name"]), None
    return None, error


def sync_once() -> int:
    """Ein Lauf; Rückgabe: Zahl der Änderungen bei Google"""
    with engine.begin() as conn:
        a = conn.execute(text("SELECT * FROM meet_account WHERE id = :i"), {"i": meet.ACCOUNT}).one_or_none()
        if a is None:  # getrennt: Ohne Zugang lässt sich bei Google nichts mehr ändern
            conn.execute(text("DELETE FROM meet_room"))
            return 0
        rows = conn.execute(WANTED, {"google": meet.GOOGLE, "account": a.email or ""}).all()
        # Geteilte Adresse: ein Eintrag bei Google, geführt unter einer der Personen. Das Konto selbst ist schon Host.
        want: dict[tuple[str, str], object] = {}
        for r in rows:
            if r.email and r.email != (a.email or "").lower():
                want.setdefault((r.code, r.email), r.member_id)
        have = {(r.code, r.email): r for r in conn.execute(text("""
            SELECT c.*, r.space, c.tried_at < now() - interval '6 hours' OR c.tried_at < :t AS again
            FROM meet_cohost c JOIN meet_room r ON r.code = c.code"""), {"t": a.connected_at})}
        rooms = {r.code: r.space for r in conn.execute(text("""
            SELECT code, space FROM meet_room WHERE space IS NOT NULL
              OR (checked_at > now() - interval '1 hour' AND checked_at >= :t)"""), {"t": a.connected_at})}
    gone = [c for k, c in have.items() if want.get(k) != c.member_id]
    gone_keys = {(c.code, c.email) for c in gone}
    new = [(k, m) for k, m in want.items()
           if k not in have or k in gone_keys or (have[k].name is None and have[k].again)]
    done = 0
    if not gone and not new:
        return _forget_rooms({k[0] for k in want})
    with meet.http() as h:
        for c in gone[:PER_RUN]:
            if c.name:
                r = _call(h, a, "DELETE", c.name.removeprefix("spaces/"))
                if r.status_code not in (200, 204, 404):
                    log.warning("Google Meet: Co-Host nicht ausgetragen: %s", meet._reason(r))
            with engine.begin() as conn:
                conn.execute(text("DELETE FROM meet_cohost WHERE id = :i"), {"i": c.id})
            done += 1
        for (code, email), member in new:
            if done >= PER_RUN:
                break
            if code not in rooms:
                rooms[code] = _room(h, a, code)
                with engine.begin() as conn:
                    conn.execute(text("""INSERT INTO meet_room (code, space) VALUES (:c, :s) ON CONFLICT (code)
                                         DO UPDATE SET space = excluded.space, checked_at = now()"""),
                                 {"c": code, "s": rooms[code]})
                done += 1
            space = rooms[code]
            if space is None:
                continue
            name, error = _add(h, a, space, email)
            with engine.begin() as conn:
                conn.execute(text("""INSERT INTO meet_cohost (id, code, member_id, email, name, error)
                                     VALUES (:i, :c, :m, :e, :n, :x) ON CONFLICT (code, email) DO UPDATE
                                     SET member_id = excluded.member_id, name = excluded.name, error = excluded.error,
                                         tried_at = now()"""),
                             {"i": stable("meet_cohost", code, email), "c": code, "m": member, "e": email, "n": name,
                              "x": error})
            done += 1
    return done


def _forget_rooms(codes: set[str]) -> int:
    """Räume ohne kommenden Termin; Co-Hosts sind dann schon ausgetragen"""
    with engine.begin() as conn:
        conn.execute(text("""DELETE FROM meet_room r WHERE NOT (r.code = ANY(:c))
                             AND NOT EXISTS (SELECT 1 FROM meet_cohost m WHERE m.code = r.code)"""), {"c": list(codes)})
    return 0


def loop(stop: Callable[[], bool]) -> None:
    """Eigener Faden im Worker. Die Sperre hält einen zweiten Worker (und in Tests den des Stacks) heraus."""
    while not stop():
        pause = 15
        try:
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
                if lock.execute(text("SELECT pg_try_advisory_lock(hashtext('meet_cohosts'))")).scalar_one():
                    try:
                        pause = 1 if sync_once() else 15
                    finally:
                        lock.execute(text("SELECT pg_advisory_unlock(hashtext('meet_cohosts'))"))
        except (Unavailable, meet.Refused, httpx.HTTPError) as e:
            log.warning("Google Meet: Co-Hosts später: %s", getattr(e, "reason", None) or e)
            pause = 300
        except Exception:
            log.exception("Fehler beim Abgleich der Co-Hosts")
            pause = 60
        until = time.monotonic() + pause
        while not stop() and time.monotonic() < until:
            time.sleep(1)
