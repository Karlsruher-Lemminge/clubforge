"""Google-Gruppen (Verwaltung › Google-Gruppen, Standard aus): Wer in einer Google-Gruppe des Vereins-Workspace ist,
kommt in die zugeordneten Gruppen, auch in private, und bekommt die zugeordneten Vereinsrollen.

- Zugang: ein Dienstkonto mit der Admin-Rolle „Groups Reader“ im Workspace, ohne domainweite Delegierung. Gelesen werden
  nur Gruppen und die Mitglieder der zugeordneten (Directory API); geschrieben wird dort nie.
- Verschachtelte Gruppen liest `collect` selbst, Ebene für Ebene: Was `includeDerivedMembership` bei nicht lesbaren
  inneren Gruppen liefert, ist nicht dokumentiert, und eine stille Lücke hieße hier, dass Leute hinausfliegen.
- Zuordnung einer Person wie bei der Anmeldung (`cf_match_identity`): bekannte Kennung eines Google-Anmeldewegs, sonst
  eine Adresse aus der Mitgliederquelle. Passt sie auf mehrere oder ist eine andere Google-Kennung hinterlegt, zählt die
  Person als mehrdeutig: Sie kommt nicht dazu, und wer es sein könnte, fliegt deshalb auch nicht hinaus.
- Der Abgleich legt nur `source = google` mit Rolle „member“ an und entfernt nur solche. Wer schon drin ist, bleibt
  unverändert. Zur Admin der Gruppe Ernannte bleiben auch ohne Google, sonst stünde sie womöglich ohne Admin da.
- Vereinsrollen ebenso (`member_role.source`), nur ohne Admins. Vereins-Admin wird über Google niemand.
- Die Liste der Google-Gruppen (`directory`) liest die API auf Anfrage der Verwaltung mit demselben Dienstkonto.
- Entfernt wird nur nach einer vollständigen Antwort. Die Bremse (`too_many`) hält auffällige Läufe an, bis ein
  Vereins-Admin genau diese Menge bestätigt.
- Ablauf: eigener Faden im Worker (`loop`), stündlich, nach „Jetzt abgleichen“ und nach einer Anmeldung. Die Anmeldung
  weiß davon nichts: Der Worker sieht die neue Sitzung (`_due`). Google wird nie innerhalb einer Transaktion gerufen.
- Abteilungs-Gruppen (`member_sync.sync_department_rudel`) übergeben sich Personen, statt sie zu entfernen: Wer nur noch
  auf einer Seite dazugehört, wechselt die Herkunft.
"""

import hashlib
import json
import logging
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import quote, urlencode
from uuid import UUID

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Connection, text

from . import audit, authz, gcal, keys
from .auth import CurrentPrincipal
from .db import engine, tx
from .errors import Problem, say_group
from .ids import stable, uuid7
from .member_source import normalize_email
from .outbox import emit

log = logging.getLogger("clubforge.google_groups")

API_BASE = "https://admin.googleapis.com/admin/directory/v1"
GOOGLE = "https://accounts.google.com"
CONFIG_ID = stable("google_groups_config")
EVERY = timedelta(hours=1)
RETRY = timedelta(minutes=10)  # Google oder Zugang gestört
AFTER_LOGIN = timedelta(minutes=2)  # höchstens so oft wegen Anmeldungen
PAGE_SIZE = 200  # Höchstwert von members.list
MAX_MEMBERS, MAX_GROUPS = 10_000, 100  # je Zuordnung, mit den inneren Gruppen
MAX_LISTED = 2_000  # Google-Gruppen in der Auswahl
FREE_REMOVALS, REMOVAL_SHARE = 2, 4  # ohne Rückfrage: zwei Personen oder ein Viertel
QUOTA = {"quotaExceeded", "rateLimitExceeded", "userRateLimitExceeded"}
API_OFF = {"accessNotConfigured", "SERVICE_DISABLED"}


class GroupError(Exception):
    """Diese eine Google-Gruppe lässt sich nicht lesen; `code` übersetzt die App."""

    def __init__(self, code: str, detail: str | None = None) -> None:
        super().__init__(f"{code}: {detail}")
        self.code, self.detail = code, detail


def _fernet() -> Fernet:
    return Fernet(keys.derived_fernet_key("google-groups"))


# ---------------------------------------------------------------- Lesen bei Google


class Client(gcal.Client):
    """Directory API mit demselben Token-Ablauf wie der Kalender, nur mit Leserecht auf Gruppenmitglieder."""

    scope = "https://www.googleapis.com/auth/admin.directory.group.member.readonly"

    def __init__(self, sa: dict, token_url: str = gcal.TOKEN_URL, api_base: str = API_BASE,
                 http: httpx.Client | None = None) -> None:
        super().__init__(sa, token_url, api_base, http)

    def members(self, group: str) -> list[dict]:
        """Direkte Mitglieder, alle Seiten. Wirft, sobald etwas fehlt oder nicht passt: Eine halbe Liste sähe aus, als
        wären die übrigen ausgetreten."""
        return self._pages(f"/groups/{quote(group, safe='')}/members", "members", MAX_MEMBERS)

    def _pages(self, path: str, what: str, most: int, **params: str) -> list[dict]:
        out: list[dict] = []
        token, seen = None, set()
        while True:
            query = {**params, "maxResults": PAGE_SIZE, **({"pageToken": token} if token else {})}
            body = self._read(self._call("GET", f"{path}?{urlencode(query)}"))
            page = body.get(what, [])
            if body.get("kind") != f"admin#directory#{what}" or not isinstance(page, list) \
                    or not all(isinstance(m, dict) for m in page):
                raise GroupError("bad_response")
            out += page
            token = body.get("nextPageToken")
            if not token:
                return out
            if token in seen or len(out) > most:
                raise GroupError("bad_response" if token in seen else "too_large")
            seen.add(token)

    @staticmethod
    def _read(r: httpx.Response) -> dict:
        try:
            body = r.json()
        except ValueError:
            body = None
        if r.status_code == 200:
            if not isinstance(body, dict):
                raise GroupError("bad_response")
            return body
        err = body.get("error") if isinstance(body, dict) else None
        err = err if isinstance(err, dict) else {}
        reasons = {str(x.get("reason")) for part in ("errors", "details") for x in err.get(part) or []
                   if isinstance(x, dict)}
        detail = str(err.get("message") or f"HTTP {r.status_code}")[:200]
        if r.status_code >= 500 or r.status_code == 429 or reasons & QUOTA:
            raise gcal.GcalUnavailable(detail)
        if reasons & API_OFF:
            raise GroupError("api_disabled", detail)
        raise GroupError({403: "forbidden", 404: "not_found"}.get(r.status_code, "refused"), detail)


class Directory(Client):
    """Nur für die Auswahl in der Verwaltung: Namen und Adressen der Google-Gruppen, keine Mitglieder."""

    scope = "https://www.googleapis.com/auth/admin.directory.group.readonly"

    def groups(self, domain: str) -> list[dict]:
        """`domain` statt `customer=my_customer`: Ein Dienstkonto gehört zu keinem Workspace (404)."""
        out = []
        for g in self._pages("/groups", "groups", MAX_LISTED, domain=domain):
            if email := normalize_email(g.get("email")):
                count = str(g.get("directMembersCount") or "")
                out.append({"email": email, "name": str(g.get("name") or email)[:200],
                            "members": int(count) if count.isdecimal() else None})
        return sorted(out, key=lambda g: g["name"].casefold())


@dataclass
class Listing:
    """Personen einer Google-Gruppe samt inneren Gruppen; `problem` heißt: unvollständig, also niemanden entfernen."""

    people: set[tuple[str, str]] = field(default_factory=set)  # (Google-Kennung, Adresse), je notfalls leer
    problem: GroupError | None = None


def collect(client: Client, email: str, cache: dict[str, list[dict] | GroupError] | None = None) -> Listing:
    """`cache`: schon gelesene Gruppen desselben Laufs. Wirft `GroupError`, wenn schon die äußere Gruppe nicht geht."""
    cache = {} if cache is None else cache
    out, todo, seen = Listing(), [(email, email)], {email}
    while todo:
        key, name = todo.pop()
        if key not in cache:
            try:
                cache[key] = client.members(key)
            except GroupError as e:
                cache[key] = e
        found = cache[key]
        if isinstance(found, GroupError):
            if key == email:
                raise found
            out.problem = GroupError("nested_unreadable", name)
            continue
        for m in found:
            gid, mail = str(m.get("id") or ""), normalize_email(m.get("email")) or ""
            if m.get("type") == "USER" and (gid or mail):
                out.people.add((gid, mail))
            elif m.get("type") == "GROUP" and gid:
                if gid not in seen:  # auch Kreise enden hier
                    seen.add(gid)
                    todo.append((gid, mail or gid))
            elif m.get("type") == "CUSTOMER":
                out.problem = GroupError("whole_domain", name)
            else:
                out.problem = GroupError("unknown_member", name)
        if len(seen) > MAX_GROUPS or len(out.people) > MAX_MEMBERS:
            raise GroupError("too_large")
    return out


# ---------------------------------------------------------------- Zuordnung zu Mitgliedern


@dataclass(frozen=True)
class Match:
    member: UUID | None = None
    doubt: frozenset[UUID] = frozenset()  # wer es sein könnte


def match(conn: Connection, people: set[tuple[str, str]]) -> dict[tuple[str, str], Match]:
    """Wie `login_broker.resolve_member`: Kennung vor Adresse, eine andere hinterlegte Kennung ist ein Konflikt."""
    providers = list(conn.execute(text("SELECT id FROM auth_provider WHERE issuer = :i"), {"i": GOOGLE}).scalars())
    todo = sorted(people)
    rows = conn.execute(text("""
        SELECT g.sub, g.email, m.id, m.status, m.by_email, m.other_subject
        FROM unnest(CAST(:s AS text[]), CAST(:e AS text[])) AS g(sub, email), unnest(CAST(:p AS text[])) AS p(id),
             LATERAL cf_match_identity(p.id, g.sub, g.email, true) m"""),
        {"s": [p[0] for p in todo], "e": [p[1] for p in todo], "p": providers or [""]}).all()
    found: dict[tuple[str, str], list] = {}
    for r in rows:
        found.setdefault((r.sub, r.email), []).append(r)
    return {p: _decide(found.get(p, [])) for p in todo}


def _decide(rows: list) -> Match:
    known = [r for r in rows if not r.by_email]
    active = [r for r in known or rows if r.status == "active"]
    ids = frozenset(r.id for r in active)
    if not ids:
        return Match()
    if len(ids) > 1 or any(r.other_subject for r in active):
        return Match(doubt=ids)
    return Match(member=next(iter(ids)))


# ---------------------------------------------------------------- Abgleich einer Zuordnung


def too_many(leaving: int, from_google: int, matched: int) -> bool:
    """Bremse: Erkennt der Lauf niemanden mehr (leere Gruppe, Adressen weg) oder gingen mehr als zwei Personen und mehr
    als ein Viertel, entscheidet ein Vereins-Admin."""
    return leaving > 0 and (matched == 0 or leaving > max(FREE_REMOVALS, from_google // REMOVAL_SHARE))


def _key(ids: list[UUID]) -> str:
    return hashlib.sha256("/".join(sorted(map(str, ids))).encode()).hexdigest()


def apply(conn: Connection, map_id: UUID, email: str, secret: str, listing: Listing,
          matches: dict[tuple[str, str], Match], now: datetime) -> bool:
    """Ergebnis übernehmen. Zwischen Lesen und Schreiben kann die Verwaltung alles geändert haben: Dann nichts tun."""
    # Reihenfolge wie im Abgleich der Mitgliederquelle, der dieselben Mitgliedschaften umträgt
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_member_sync'))"))
    g = conn.execute(text("""
        SELECT m.rudel_id, m.club_role_id, m.approved_key FROM google_group_map m LEFT JOIN rudel r ON r.id = m.rudel_id
        JOIN google_groups_config c ON c.id = :c AND c.enabled AND c.service_account_enc = :s
        WHERE m.id = :i AND m.google_email = :e
          AND (m.club_role_id IS NOT NULL OR (r.archived_at IS NULL AND r.kind <> 'all_members'))
        FOR UPDATE OF m"""), {"i": map_id, "e": email, "c": CONFIG_ID, "s": secret}).one_or_none()
    if g is None:
        return False
    found = [matches[p] for p in listing.people]
    want = {m.member for m in found if m.member}
    doubt = {i for m in found for i in m.doubt}
    have = conn.execute(text("""
        SELECT x.member_id, x.source, 'member' AS role, m.status, false AS by_department
        FROM member_role x JOIN member m ON m.id = x.member_id WHERE x.club_role_id = :r"""),
        {"r": g.club_role_id}).all() if g.club_role_id else conn.execute(text("""
        SELECT rm.member_id, rm.source, rm.role, m.status, EXISTS (
                 SELECT 1 FROM rudel r JOIN member_department d ON d.department_id = r.department_id
                 WHERE r.id = rm.rudel_id AND r.kind = 'department_auto' AND d.member_id = rm.member_id
                   AND m.status = 'active') AS by_department
        FROM rudel_membership rm JOIN member m ON m.id = rm.member_id WHERE rm.rudel_id = :r"""),
        {"r": g.rudel_id}).all()
    ours = [h for h in have if h.source == "google"]
    gone = [h for h in ours if h.member_id not in want | doubt]
    leaving = [h for h in gone if h.role == "member"]
    # Ausgetretene zählen für die Bremse nicht: Ihr Zugang ist schon beendet
    active = [h.member_id for h in leaving if h.status == "active"]
    base = sum(h.role == "member" and h.status == "active" for h in ours)
    problem, held = listing.problem, None
    if problem is None and too_many(len(active), base, len(want)) and g.approved_key != _key(active):
        held = _key(active)
    new, going = sorted(want - {h.member_id for h in have}), [] if problem or held else leaving
    if g.club_role_id:
        added = _give_role(conn, g.club_role_id, new)
        removed = _take_role(conn, g.club_role_id, [h.member_id for h in going])
    else:
        added = _add(conn, g.rudel_id, new)
        removed = _remove(conn, g.rudel_id, going) if going else 0
    status = "incomplete" if problem else "held" if held else "ok"
    conn.execute(text("""
        UPDATE google_group_map SET status = :st, error_code = :ec, error = :ed, last_run_at = :now, updated_at = now(),
          last_ok_at = CASE WHEN :st = 'ok' THEN :now ELSE last_ok_at END, google_members = :gm, matched = :ma,
          unmatched = :un, ambiguous = :am, added = :ad, removed = :re, kept_admins = :ka, held_count = :hc,
          held_key = :hk, approved_key = CASE WHEN :st = 'incomplete' THEN approved_key END
        WHERE id = :i"""),
        {"i": map_id, "st": status, "ec": problem and problem.code, "ed": problem and problem.detail, "now": now,
         "gm": len(listing.people), "ma": len(want), "am": sum(bool(m.doubt) for m in found),
         "un": sum(m.member is None and not m.doubt for m in found), "ad": added, "re": removed,
         "ka": 0 if problem else sum(h.role == "admin" for h in gone), "hc": len(active) if held else 0, "hk": held})
    if added or removed:  # nur Zahlen: Wer in einer privaten Gruppe ist, geht die übrigen Vereins-Admins nichts an
        audit.write(conn, None, "google_groups.applied", "google_group_map", map_id,
                    after={"google_email": email, "added": added, "removed": removed})
    return True


def _add(conn: Connection, rudel_id: UUID, members: list[UUID]) -> int:
    added = list(conn.execute(text("""
        INSERT INTO rudel_membership (id, rudel_id, member_id, role, source)
        SELECT p.id, :r, m.id, 'member', 'google'
        FROM unnest(CAST(:i AS uuid[]), CAST(:m AS uuid[])) AS p(id, member_id) JOIN member m ON m.id = p.member_id
        WHERE m.status = 'active' AND m.app_deletion_at IS NULL
        ON CONFLICT (rudel_id, member_id) DO NOTHING RETURNING member_id"""),
        {"r": rudel_id, "m": members, "i": [stable("rudel_membership", rudel_id, m) for m in members]}).scalars())
    conn.execute(text("""UPDATE rudel_join_request SET status = 'approved', decided_at = now(), updated_at = now()
                         WHERE rudel_id = :r AND member_id = ANY(:m) AND status = 'pending'"""),
                 {"r": rudel_id, "m": added})
    for m in added:
        emit(conn, "RudelMemberJoined", "rudel", rudel_id, None, {"member_id": m, "source": "google"})
    return len(added)


def _remove(conn: Connection, rudel_id: UUID, leaving: list) -> int:
    """Bedingungen noch einmal in der Anweisung: Inzwischen kann jemand Admin der Gruppe geworden sein."""
    keep = [h.member_id for h in leaving if h.by_department]
    conn.execute(text("""UPDATE rudel_membership SET source = 'auto', updated_at = now()
                         WHERE rudel_id = :r AND member_id = ANY(:m) AND source = 'google'"""),
                 {"r": rudel_id, "m": keep})
    removed = list(conn.execute(text("""
        DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = ANY(:m) AND source = 'google'
          AND role = 'member' RETURNING member_id"""),
        {"r": rudel_id, "m": [h.member_id for h in leaving if not h.by_department]}).scalars())
    for m in removed:
        emit(conn, "RudelMemberLeft", "rudel", rudel_id, None, {"member_id": m, "removed_by": None,
                                                              "source": "google"})
    return len(removed)


def _give_role(conn: Connection, role: UUID, members: list[UUID]) -> int:
    added = conn.execute(text("""
        INSERT INTO member_role (id, member_id, club_role_id, source)
        SELECT md5('member_role/' || m.id || '/' || CAST(:r AS uuid))::uuid, m.id, :r, 'google' FROM member m
        WHERE m.id = ANY(:m) AND m.status = 'active' AND m.app_deletion_at IS NULL
        ON CONFLICT (member_id, club_role_id) DO NOTHING RETURNING member_id"""), {"r": role, "m": members})
    return _log_role(conn, role, list(added.scalars()), given=True)


def _take_role(conn: Connection, role: UUID, members: list[UUID]) -> int:
    gone = conn.execute(text("""DELETE FROM member_role WHERE club_role_id = :r AND member_id = ANY(:m)
                                  AND source = 'google' RETURNING member_id"""), {"r": role, "m": members})
    return _log_role(conn, role, list(gone.scalars()), given=False)


def _log_role(conn: Connection, role: UUID, members: list[UUID], given: bool, actor: UUID | None = None) -> int:
    """Rollen tragen Rechte: je Person ein Eintrag wie bei der Vergabe von Hand (`club_admin.member_set_roles`)."""
    for m in members:
        after = sorted(str(r) for r in conn.execute(
            text("SELECT club_role_id FROM cf_admin_member_roles() WHERE member_id = :m" if actor else
                 "SELECT club_role_id FROM member_role WHERE member_id = :m"), {"m": m}).scalars())
        before = sorted({*after} - {str(role)} if given else {*after, str(role)})
        audit.write(conn, actor, "member.set_roles", "member", m, before=before, after=after)
    return len(members)


# ---------------------------------------------------------------- Lauf


def _due(conn: Connection, c, now: datetime) -> bool:
    if c.next_at is None or c.next_at <= now or c.last_started_at is None:
        return True
    # Wer sich gerade angemeldet hat, wartet nicht bis zur nächsten Stunde. Etwas Überlappung: Die Sitzung trägt den
    # Beginn ihrer Transaktion und kann nach dem Start des letzten Laufs sichtbar geworden sein
    return c.last_started_at <= now - AFTER_LOGIN and bool(conn.execute(
        text("SELECT EXISTS (SELECT 1 FROM session WHERE created_at > :t)"),
        {"t": c.last_started_at - timedelta(seconds=5)}).scalar())


def sync_once(now: datetime | None = None, *, client: Client | None = None) -> int:
    """Ein Lauf über alle Zuordnungen, wenn einer fällig ist; Rückgabe: Zahl der abgeglichenen. `client`: Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        c = conn.execute(text("SELECT * FROM google_groups_config WHERE id = :i AND enabled FOR UPDATE SKIP LOCKED"),
                         {"i": CONFIG_ID}).one_or_none()
        if c is None or not _due(conn, c, now):
            return 0
        conn.execute(text("UPDATE google_groups_config SET last_started_at = :n, next_at = :x WHERE id = :i"),
                     {"n": now, "x": now + EVERY, "i": CONFIG_ID})
        maps = conn.execute(text("""SELECT m.id, m.google_email FROM google_group_map m
                                    LEFT JOIN rudel r ON r.id = m.rudel_id WHERE r.archived_at IS NULL
                                    ORDER BY m.id""")).all()
    own = client is None
    try:
        client = client or Client(json.loads(_fernet().decrypt(c.service_account_enc.encode())))
    except (InvalidToken, ValueError):
        _finish(now, "key_unreadable", None)
        return 0
    listings: dict[UUID, Listing] = {}
    failure = None
    try:
        cache: dict[str, list[dict] | GroupError] = {}
        for m in maps:
            try:
                listings[m.id] = collect(client, m.google_email, cache)
            except GroupError as e:
                _fail(m.id, e, now)
    except gcal.GcalUnavailable as e:  # betrifft alle: Was schon gelesen ist, gilt, der Rest wartet
        # Der Token-Endpunkt lehnt mit 4xx ab, wenn der Schlüssel gelöscht oder das Konto gesperrt ist
        failure = ("access" if str(e).startswith("Token: HTTP 4") else "unreachable", str(e)[:300])
        log.warning("Google-Gruppen: %s", e)
    finally:
        if own:
            client.close()
    done = 0
    if listings:
        with engine.begin() as conn:
            matches = match(conn, set().union(*(x.people for x in listings.values())))
        for m in maps:
            if m.id in listings:
                try:
                    with engine.begin() as conn:
                        done += apply(conn, m.id, m.google_email, c.service_account_enc, listings[m.id], matches, now)
                except Exception as e:  # eine kaputte Zuordnung hält die anderen nicht auf
                    log.exception("Google-Gruppen: Zuordnung %s", m.id)
                    _fail(m.id, GroupError("internal", type(e).__name__), now)
    _finish(now, *(failure or (None, None)))
    return done


def _fail(map_id: UUID, e: GroupError, now: datetime) -> None:
    with engine.begin() as conn:
        conn.execute(text("""UPDATE google_group_map SET status = 'error', error_code = :c, error = :d,
                               last_run_at = :now, added = 0, removed = 0, updated_at = now() WHERE id = :i"""),
                     {"c": e.code, "d": e.detail, "now": now, "i": map_id})


def _finish(now: datetime, code: str | None, detail: str | None) -> None:
    """`next_at` nur vorziehen: „Jetzt abgleichen“ während des Laufs soll gelten."""
    with engine.begin() as conn:
        conn.execute(text("""UPDATE google_groups_config SET last_error_code = :c, last_error = :d, updated_at = now(),
                               last_sync_at = CASE WHEN CAST(:c AS text) IS NULL THEN :now ELSE last_sync_at END,
                               next_at = CASE WHEN CAST(:c AS text) IS NULL THEN next_at ELSE least(next_at, :retry) END
                             WHERE id = :i"""),
                     {"c": code, "d": detail, "now": now, "retry": now + RETRY, "i": CONFIG_ID})


def loop(stop) -> None:
    """Eigener Faden im Worker: Google kann langsam oder weg sein, ohne etwas anderes aufzuhalten."""
    while not stop():
        try:
            sync_once()
        except Exception:
            log.exception("Fehler beim Abgleich der Google-Gruppen")
        time.sleep(10)


def hand_over(conn: Connection) -> set[UUID]:
    """Gruppen, die Google gerade vollständig führt. `member_sync` übergibt ihnen, wer die Abteilung verlässt; der
    nächste Lauf (gleich) entfernt, wer auch in Google fehlt."""
    return set(conn.execute(text("""SELECT g.rudel_id FROM google_group_map g JOIN google_groups_config c ON c.enabled
                                    WHERE g.status = 'ok' AND g.rudel_id IS NOT NULL""")).scalars())


def soon(conn: Connection) -> None:
    conn.execute(text("UPDATE google_groups_config SET next_at = now(), updated_at = now() WHERE id = :i"),
                 {"i": CONFIG_ID})


def refuse_if_managed(conn: Connection, rudel_id: UUID, source: str) -> None:
    """Austreten und Entfernen: Der nächste Abgleich nähme die Person wieder auf, also gleich sagen, wo es geht."""
    if source == "google" and conn.execute(text("SELECT cf_google_managed(:r)"), {"r": rudel_id}).scalar():
        raise Problem(409, "google_managed", "Diese Mitgliedschaft kommt aus einer Google-Gruppe des Vereins. Ändern "
                                             "lässt sie sich nur dort.")


# ---------------------------------------------------------------- Verwaltung (Vereins-Admins, REST)

router = APIRouter(prefix="/api/v1/admin/google-groups")


Email = Annotated[str, StringConstraints(strip_whitespace=True, max_length=320)]


class ConfigIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    service_account: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    domain: Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=253,
                                             pattern=r"^([a-zA-Z0-9-]+\.)+[a-zA-Z0-9-]{2,}$")] | None = None
    hidden: list[Email] | None = Field(default=None, max_length=MAX_LISTED)


class MapIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    google_email: Email
    rudel_id: UUID


class TargetsIn(BaseModel):
    """Ziele einer Google-Gruppe ändern: was dazukommt, und welche Zuordnungen (`mappings[].id`) enden."""
    model_config = ConfigDict(extra="forbid")
    google_email: Email
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=100)
    role_ids: list[UUID] = Field(default_factory=list, max_length=100)
    remove: list[UUID] = Field(default_factory=list, max_length=100)
    members: Literal["keep", "remove"] = "keep"


class PreviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    google_email: Email


class ConfirmIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    held_key: Annotated[str, StringConstraints(max_length=64)]


@contextmanager
def _admin(p) -> Iterator[Connection]:
    with tx(p.member_id) as conn:
        if not authz.db_is_club_admin(conn, p.member_id):
            raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
        yield conn


@router.get("")
def status(p: CurrentPrincipal) -> dict:
    """Stand für die Verwaltung; den Schlüssel gibt es nie zurück. Zur Auswahl stehen nur Gruppen, die die Person selbst
    sieht: Über Google käme sie sonst in private Gruppen, die sie nicht kennen darf."""
    with _admin(p) as conn:
        c = conn.execute(text("SELECT * FROM google_groups_config WHERE id = :i"), {"i": CONFIG_ID}).one_or_none()
        maps = conn.execute(text("""
            SELECT g.*, coalesce(r.name, c.name) AS name, r.visibility, r.archived_at IS NOT NULL AS archived,
                   coalesce(r.id, c.id) AS target_id FROM google_group_map g LEFT JOIN rudel r ON r.id = g.rudel_id
            LEFT JOIN club_role c ON c.id = g.club_role_id
            ORDER BY g.club_role_id IS NOT NULL, coalesce(r.name, c.name), g.google_email""")).all()
        groups = conn.execute(text("""SELECT id, name, visibility FROM rudel WHERE kind <> 'all_members'
                                        AND archived_at IS NULL
                                        AND NOT EXISTS (SELECT 1 FROM google_group_map WHERE rudel_id = rudel.id)
                                        ORDER BY name""")).all()
        roles = conn.execute(text("""SELECT id, name, may_send_important FROM club_role r
                                       WHERE NOT EXISTS (SELECT 1 FROM google_group_map WHERE club_role_id = r.id)
                                       ORDER BY sort, name""")).all()
        important = set(conn.execute(text("SELECT id FROM club_role WHERE may_send_important")).scalars())
    shown = ("status", "error_code", "error", "last_run_at", "last_ok_at", "google_members", "matched", "unmatched",
             "ambiguous", "added", "removed", "kept_admins", "held_count", "held_key", "google_email")
    return {
        "configured": bool(c and c.service_account_enc), "enabled": bool(c and c.enabled),
        "client_email": c.client_email if c else None, "last_sync_at": c.last_sync_at if c else None,
        "last_error_code": c.last_error_code if c else None, "last_error": c.last_error if c else None,
        "running": bool(c and c.enabled and maps and (c.next_at is None or c.next_at <= datetime.now(UTC))),
        "domain": c.domain if c else None, "hidden": list(c.hidden) if c else [],
        "mappings": [{"id": m.id, "name": m.name, "kind": "role" if m.club_role_id else "group",
                      "target_id": m.target_id, "private": m.club_role_id is None and m.visibility != "open",
                      "important": m.club_role_id in important, "archived": bool(m.archived),
                      "approved": m.approved_key is not None and m.approved_key == m.held_key,
                      **{k: getattr(m, k) for k in shown}} for m in maps],
        "groups": [{"id": r.id, "name": r.name, "private": r.visibility == "private"} for r in groups],
        "roles": [{"id": r.id, "name": r.name, "important": r.may_send_important} for r in roles],
    }


@router.put("")
def put_config(body: ConfigIn, p: CurrentPrincipal) -> dict:
    sa = None
    if body.service_account:
        try:
            sa = gcal.parse_service_account(body.service_account)
        except ValueError as e:
            raise Problem(422, "invalid_service_account", str(e)) from None
    with _admin(p) as conn:
        conn.execute(text("INSERT INTO google_groups_config (id, updated_by) VALUES (:i, :m) ON CONFLICT (id) "
                          "DO NOTHING"), {"i": CONFIG_ID, "m": p.member_id})
        before = conn.execute(text("SELECT enabled, client_email FROM google_groups_config WHERE id = :i FOR UPDATE"),
                              {"i": CONFIG_ID}).one()
        if sa is None and body.enabled and before.client_email is None:
            raise Problem(422, "invalid_service_account", "Zum Einschalten fehlt der Service-Account-Schlüssel")
        conn.execute(text("""
            UPDATE google_groups_config SET enabled = coalesce(:en, enabled), updated_by = :m, updated_at = now(),
              service_account_enc = coalesce(:sa, service_account_enc), client_email = coalesce(:ce, client_email),
              domain = coalesce(:do, domain), hidden = coalesce(CAST(:hi AS text[]), hidden),
              next_at = CASE WHEN :run THEN NULL ELSE next_at END,
              last_error_code = CASE WHEN :run THEN NULL ELSE last_error_code END,
              last_error = CASE WHEN :run THEN NULL ELSE last_error END WHERE id = :i"""),
            {"do": body.domain, "run": sa is not None or body.enabled is not None,
             "hi": None if body.hidden is None else sorted({e for x in body.hidden if (e := normalize_email(x))}),
             "i": CONFIG_ID, "m": p.member_id, "en": body.enabled, "ce": sa and sa["client_email"],
             "sa": sa and _fernet().encrypt(json.dumps(sa).encode()).decode()})
        after = conn.execute(text("SELECT enabled, client_email FROM google_groups_config WHERE id = :i"),
                             {"i": CONFIG_ID}).one()
        audit.write(conn, p.member_id, "google_groups.config", "google_groups_config", CONFIG_ID,
                    before=dict(before._mapping), after={**dict(after._mapping), "key_replaced": sa is not None})
    return dict(after._mapping)


@router.delete("/key")
def remove_key(p: CurrentPrincipal) -> dict:
    """Schlüssel löschen und abschalten; Mitgliedschaften bleiben, wie sie sind."""
    with _admin(p) as conn:
        conn.execute(text("""UPDATE google_groups_config SET enabled = false, service_account_enc = NULL,
                               client_email = NULL, last_error_code = NULL, last_error = NULL, updated_by = :m,
                               updated_at = now() WHERE id = :i"""), {"i": CONFIG_ID, "m": p.member_id})
        audit.write(conn, p.member_id, "google_groups.config", "google_groups_config", CONFIG_ID,
                    after={"enabled": False, "client_email": None})
    return {"configured": False}


def _map(conn: Connection, actor: UUID, email: str, rudel_id: UUID | None = None, role_id: UUID | None = None) -> UUID:
    if role_id:
        if conn.execute(text("SELECT 1 FROM club_role WHERE id = :r FOR KEY SHARE"), {"r": role_id}).first() is None:
            raise Problem(404, "not_found", "Vereinsrolle nicht gefunden")
    else:
        r = conn.execute(text("SELECT kind, archived_at FROM rudel WHERE id = :r"), {"r": rudel_id}).one_or_none()
        if r is None:
            raise Problem(404, "not_found", say_group("detail.group_not_found", "{one} nicht gefunden"))
        if r.kind == "all_members" or r.archived_at is not None:
            raise Problem(422, "invalid_target",
                          say_group("detail.google_group_target", "{^this.nom} lässt sich nicht zuordnen"))
    mid = conn.execute(text("""INSERT INTO google_group_map (id, google_email, rudel_id, club_role_id, created_by)
                               VALUES (:i, :e, :r, :c, :m) ON CONFLICT DO NOTHING RETURNING id"""),
                       {"i": uuid7(), "e": email, "r": rudel_id, "c": role_id, "m": actor}).scalar()
    if mid is None:
        raise Problem(409, "google_group_taken", "Diese Vereinsrolle hat schon eine Google-Gruppe" if role_id else
                      say_group("detail.google_group_taken", "{^this.dat} ist schon eine Google-Gruppe zugeordnet"))
    audit.write(conn, actor, "google_groups.map", "google_group_map", mid,
                after={"google_email": email, **({"role_id": role_id} if role_id else {"rudel_id": rudel_id})})
    return mid


def _unmap(conn: Connection, actor: UUID, mid: UUID, members: str, email: str | None = None) -> int:
    """`keep`: Alle bleiben und gelten ab jetzt als von Hand aufgenommen. `remove`: Wer aus Google kam, geht."""
    m = conn.execute(text("SELECT rudel_id, club_role_id, google_email FROM google_group_map WHERE id = :i FOR UPDATE"),
                     {"i": mid}).one_or_none()
    if m is None or email not in (None, m.google_email):
        raise Problem(404, "not_found", "Zuordnung nicht gefunden")
    gone = conn.execute(text("SELECT cf_google_unmap(:i, :r)"), {"i": mid, "r": members == "remove"}).scalars().all()
    if m.club_role_id:
        _log_role(conn, m.club_role_id, gone, given=False, actor=actor)
    else:
        for x in gone:
            emit(conn, "RudelMemberLeft", "rudel", m.rudel_id, actor,
                 {"member_id": x, "removed_by": actor, "source": "google"})
    audit.write(conn, actor, "google_groups.unmap", "google_group_map", mid,
                before={"google_email": m.google_email,
                        **({"role_id": m.club_role_id} if m.club_role_id else {"rudel_id": m.rudel_id})},
                after={"members": members, "removed": len(gone)})
    return len(gone)


def _group_email(raw: str) -> str:
    email = normalize_email(raw)
    if email is None:
        raise Problem(422, "invalid_email", "Keine gültige Mailadresse")
    return email


@router.post("/mappings", status_code=201)
def add_map(body: MapIn, p: CurrentPrincipal) -> dict:
    email = _group_email(body.google_email)
    with _admin(p) as conn:
        mid = _map(conn, p.member_id, email, rudel_id=body.rudel_id)
        soon(conn)
    return {"id": mid}


@router.delete("/mappings/{mid}")
def delete_map(mid: UUID, p: CurrentPrincipal, members: Literal["keep", "remove"] = "keep") -> dict:
    with _admin(p) as conn:
        return {"removed": _unmap(conn, p.member_id, mid, members)}


@router.post("/targets")
def set_targets(body: TargetsIn, p: CurrentPrincipal) -> dict:
    """Alles oder nichts, damit die Seite nie einen halben Stand speichert"""
    email = _group_email(body.google_email)
    with _admin(p) as conn:
        removed = sum(_unmap(conn, p.member_id, i, body.members, email) for i in dict.fromkeys(body.remove))
        for r in dict.fromkeys(body.rudel_ids):
            _map(conn, p.member_id, email, rudel_id=r)
        for r in dict.fromkeys(body.role_ids):
            _map(conn, p.member_id, email, role_id=r)
        soon(conn)
    return {"removed": removed}


def _access(p) -> tuple[dict, str | None]:
    """Schlüssel und Domain; danach ist die Transaktion zu, bevor Google gefragt wird."""
    with _admin(p) as conn:
        c = conn.execute(text("SELECT service_account_enc, domain FROM google_groups_config WHERE id = :i"),
                         {"i": CONFIG_ID}).one_or_none()
    if c is None or c.service_account_enc is None:
        raise Problem(409, "not_configured", "Der Abgleich mit Google-Gruppen ist nicht eingeschaltet")
    try:
        return json.loads(_fernet().decrypt(c.service_account_enc.encode())), c.domain
    except (InvalidToken, ValueError):
        raise Problem(409, "key_unreadable", "Der Schlüssel lässt sich nicht lesen. Bitte neu hinterlegen.") from None


def _asked(e: Exception) -> dict:
    if isinstance(e, GroupError):
        return {"error_code": e.code, "error": e.detail}
    return {"error_code": "access" if str(e).startswith("Token: HTTP 4") else "unreachable", "error": str(e)[:300]}


@router.get("/directory")
def directory(p: CurrentPrincipal) -> dict:
    """Google-Gruppen zur Auswahl. Fehler von Google stehen in der Antwort: Die Seite bleibt damit bedienbar."""
    sa, domain = _access(p)
    if domain is None:
        return {"groups": [], "error_code": None, "error": None}
    client = Directory(sa)
    try:
        return {"groups": client.groups(domain), "error_code": None, "error": None}
    except (GroupError, gcal.GcalUnavailable) as e:
        return {"groups": [], **_asked(e)}
    finally:
        client.close()


@router.post("/preview")
def preview(body: PreviewIn, p: CurrentPrincipal) -> dict:
    """Wie viele Personen einer Google-Gruppe die App erkennt, vor dem Zuordnen. Nur Zahlen, keine Namen."""
    email = _group_email(body.google_email)
    sa, _ = _access(p)
    client = Client(sa)
    try:
        found = collect(client, email)
    except (GroupError, gcal.GcalUnavailable) as e:
        return {"total": 0, "matched": 0, **_asked(e)}
    finally:
        client.close()
    with _admin(p) as conn:
        who = match(conn, found.people)
    return {"total": len(found.people), "matched": len({m.member for m in who.values() if m.member}),
            "error_code": found.problem and found.problem.code, "error": found.problem and found.problem.detail}


@router.post("/mappings/{mid}/confirm", status_code=202)
def confirm(mid: UUID, body: ConfirmIn, p: CurrentPrincipal) -> dict:
    """Angehaltene Entfernung freigeben, genau die gezeigte Menge: Ändert sie sich, fragt der nächste Lauf wieder."""
    with _admin(p) as conn:
        m = conn.execute(text("""UPDATE google_group_map SET approved_key = held_key, updated_at = now()
                                 WHERE id = :i AND status = 'held' AND held_key = :k
                                 RETURNING google_email, held_count"""), {"i": mid, "k": body.held_key}).one_or_none()
        if m is None:
            raise Problem(409, "stale", "Der Stand hat sich geändert. Bitte neu laden.")
        soon(conn)
        audit.write(conn, p.member_id, "google_groups.confirm", "google_group_map", mid,
                    after={"google_email": m.google_email, "removals": m.held_count})
    return {"queued": True}


@router.post("/sync", status_code=202)
def sync_now(p: CurrentPrincipal) -> dict:
    with _admin(p) as conn:
        if not conn.execute(text("SELECT 1 FROM google_groups_config WHERE id = :i AND enabled"),
                            {"i": CONFIG_ID}).first():
            raise Problem(409, "not_configured", "Der Abgleich mit Google-Gruppen ist nicht eingeschaltet")
        soon(conn)
        audit.write(conn, p.member_id, "google_groups.sync", "google_groups_config", CONFIG_ID)
    return {"queued": True}
