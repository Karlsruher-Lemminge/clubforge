"""Dokumente aus Plugins: Ein Plan kommt als Daten an, clubforge macht daraus ein PDF und legt es auf Wunsch ab.

- Die Daten bleiben hier (`document.content`), das PDF entsteht jedes Mal neu. So lässt es sich auch ohne Google öffnen,
  und Namen gelöschter Personen verschwinden mit dem nächsten Bau.
- Abgelegt wird zehn Minuten nach der letzten Änderung, spätestens nach einer Stunde, eine fertige Fassung sofort. Das
  macht der Worker (`loop`) in einem eigenen Faden, denn Google kann langsam sein oder fehlen.
- Wer schreiben und lesen darf, sagt das Manifest je Art (`documents`); den Ordner bestimmt nur ein Vereins-Admin.
"""

import hashlib
import json
import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Connection, text

from . import club_config, document_pdf, drive, webapp
from .config import settings
from .db import engine
from .errors import Problem, say
from .google_account import Refused
from .ids import stable
from .mail_look import TZ, clock, day
from .plugins import registry
from .plugins.api import allowed
from .plugins.manifest import DocumentKind
from .plugins.session import PluginUser

log = logging.getLogger(__name__)

SETTLE, LATEST = timedelta(minutes=10), timedelta(hours=1)
MAX_DOCUMENTS, MAX_BYTES = 200, 300_000  # je Plugin; je Dokument als JSON
PER_RUN = 10


class DocumentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: document_pdf._text(120, 1)
    year: int | None = Field(default=None, ge=2000, le=2200)
    final: bool = False
    content: document_pdf.Content


def _kind(conn: Connection, u: PluginUser, kind: str) -> tuple[DocumentKind, frozenset[str]]:
    u.plugin.need("documents:write")
    d = next((x for x in u.plugin.manifest.documents if x.id == kind), None)
    if d is None:
        raise Problem(404, "document_not_found", "Diese Art von Dokument gibt es im Plugin nicht")
    return d, registry.roles(conn, u.plugin.id, u.member_id)


def _forbidden() -> Problem:
    return Problem(403, "forbidden", "Das darfst du hier nicht")


def _row(conn: Connection, plugin: UUID, kind: str, key: str):
    return conn.execute(text("SELECT * FROM document WHERE id = :i"),
                        {"i": stable("document", plugin, kind, key)}).one_or_none()


def _state(conn: Connection, plugin: UUID, kind: str, row: Any) -> dict:
    """Was die Seite anzeigt. `off`: Der Verein legt diese Art nicht ab, das PDF gibt es trotzdem."""
    target = conn.execute(text("SELECT * FROM document_target WHERE plugin_id = :p AND kind = :k"),
                          {"p": plugin, "k": kind}).one_or_none()
    on = target is not None and club_config.modules(club_config.load(conn))["drive"] \
        and conn.execute(text("SELECT cf_drive_connected()")).scalar_one()
    out = {"state": "off", "changed_at": row.changed_at if row else None, "stored_at": None, "url": None,
           "folder": None, "access": None}
    if not on:
        return out
    state = "none" if row is None else "failed" if row.error else "waiting" if row.due_at else "stored"
    return {**out, "state": state, "folder": target.folder_name, "access": target.access,
            "stored_at": row.stored_at if row else None, "url": row.url if row else None}


def put(conn: Connection, u: PluginUser, kind: str, key: str, body: DocumentIn) -> dict:
    """Stand übernehmen. Unverändert geschieht nichts: Eine Seite darf bei jedem Öffnen den ganzen Plan schicken."""
    d, roles = _kind(conn, u, kind)
    if not allowed(d.write, roles):
        raise _forbidden()
    ids = {x: registry.known_member(conn, u.plugin.id, x) for x in document_pdf.people(body.content)}
    content = body.content.model_dump(mode="json", exclude_none=True)
    _swap(content, {str(k): str(v) if v else str(UUID(int=0)) for k, v in ids.items()})
    raw = json.dumps(content, sort_keys=True, ensure_ascii=False)
    if len(raw.encode()) > MAX_BYTES:
        raise Problem(413, "document_too_large", "Das Dokument ist zu groß")
    digest = hashlib.sha256(json.dumps([body.title, body.year, raw]).encode()).hexdigest()
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('document'), hashtext(:p))"), {"p": str(u.plugin.id)})
    old = _row(conn, u.plugin.id, kind, key)
    if old is not None and old.digest == digest and (old.final or not body.final):
        return _state(conn, u.plugin.id, kind, old)
    if old is None and conn.execute(text("SELECT count(*) FROM document WHERE plugin_id = :p"),
                                    {"p": u.plugin.id}).scalar_one() >= MAX_DOCUMENTS:
        raise Problem(409, "too_many_documents", say("detail.too_many_documents",
                                                     "Ein Plugin hat höchstens {n} Dokumente", n=MAX_DOCUMENTS))
    now = conn.execute(text("SELECT now()")).scalar_one()
    since = old.waiting_since if old is not None and old.due_at is not None else now
    v = {"i": stable("document", u.plugin.id, kind, key), "p": u.plugin.id, "k": kind, "key": key, "t": body.title,
         "y": body.year, "c": raw, "d": digest, "f": body.final, "s": since,
         "due": now if body.final else min(now + SETTLE, since + LATEST)}
    if old is None:
        conn.execute(text("""INSERT INTO document (id, plugin_id, kind, key, title, year, content, digest, final,
                                                   waiting_since, due_at)
                             VALUES (:i, :p, :k, :key, :t, :y, cast(:c AS jsonb), :d, :f, :s, :due)"""), v)
    else:
        conn.execute(text("""UPDATE document SET title = :t, year = :y, content = cast(:c AS jsonb), digest = :d,
                                    final = :f, changed_at = now(), waiting_since = :s, due_at = :due, tries = 0,
                                    error = NULL WHERE id = :i"""), v)
    return _state(conn, u.plugin.id, kind, _row(conn, u.plugin.id, kind, key))


def _swap(node: Any, ids: dict[str, str]) -> None:
    """Kennungen des Plugins durch Mitglieds-IDs ersetzen; unbekannte werden zur leeren ID"""
    if isinstance(node, dict) and "person" in node:
        node["person"] = ids[node["person"]]
    for x in node.values() if isinstance(node, dict) else node if isinstance(node, list) else ():
        _swap(x, ids)


def state(conn: Connection, u: PluginUser, kind: str, key: str) -> dict:
    d, roles = _kind(conn, u, kind)
    if not allowed([*d.read, *d.write], roles):
        raise _forbidden()
    return _state(conn, u.plugin.id, kind, _row(conn, u.plugin.id, kind, key))


def pdf(conn: Connection, u: PluginUser, kind: str, key: str) -> tuple[str, Callable[[], bytes]]:
    """Dateiname und der Bau, den der Aufrufer außerhalb der Transaktion macht"""
    d, roles = _kind(conn, u, kind)
    if not allowed([*d.read, *d.write], roles):
        raise _forbidden()
    row = _row(conn, u.plugin.id, kind, key)
    if row is None:
        raise Problem(404, "document_not_found", "Dieses Dokument gibt es noch nicht")
    return drive.filename(row.title), _builder(conn, row)


def _builder(conn: Connection, row: Any) -> Callable[[], bytes]:
    content = document_pdf.Content.model_validate(row.content)
    names = {r.id: r.display_name for r in conn.execute(
        text("SELECT id, display_name FROM member WHERE id = ANY(:i)"),
        {"i": list(document_pdf.people(content))})}
    cfg = club_config.load(conn)
    return lambda: document_pdf.build(
        row.title, content, club=(cfg.get("brand") or {}).get("name") or settings.club_name,
        stand=f"{day(row.changed_at)}, {clock(row.changed_at)}", names=names, logo=webapp.icon(cfg, "any", 96)[0],
        color=(cfg.get("brand") or {}).get("primary"))


# ---------------------------------------------------------------- Ablage im Worker


DUE = text("""
  SELECT d.*, g.folder_id, g.subfolder, r.name AS group_name FROM document d
  JOIN document_target g ON g.plugin_id = d.plugin_id AND g.kind = d.kind
  JOIN plugin p ON p.id = d.plugin_id AND p.status = 'enabled'
  LEFT JOIN rudel r ON r.id = p.private_group
  WHERE d.due_at <= :now ORDER BY d.due_at LIMIT :n""")
STALE_GROUPS = text("SELECT rudel_id, folder_id FROM rudel_folder WHERE access_at < :t LIMIT 5")
STALE = text("""SELECT plugin_id, kind, folder_id FROM document_target
                WHERE access_at IS NULL OR access_at < :t LIMIT 5""")


def store_once(now: datetime | None = None) -> int:
    """Ein Lauf; Rückgabe: Zahl der abgelegten Dokumente. `Refused` mit `drive_disconnected` geht an den Aufrufer."""
    now = now or datetime.now(UTC)
    with engine.connect() as conn:
        a = drive.account(conn)
        if a is None or not club_config.modules(club_config.load(conn))["drive"]:
            return 0
        jobs = [(r, _builder(conn, r)) for r in conn.execute(DUE, {"now": now, "n": PER_RUN}).all()]
        stale = conn.execute(STALE, {"t": now - timedelta(days=1)}).all()
        groups = conn.execute(STALE_GROUPS, {"t": now - timedelta(days=1)}).all()
    if not jobs and not stale and not groups:
        return 0
    done = 0
    try:
        with drive.http() as h:
            store = drive.Drive(h, a)
            for r, build in jobs:
                done += _store(store, r, build, now)
            for s in stale:
                access = store.access(s.folder_id)
                with engine.begin() as conn:
                    conn.execute(text("""UPDATE document_target SET access = cast(:a AS jsonb), access_at = :now
                                         WHERE plugin_id = :p AND kind = :k AND folder_id = :f"""),
                                 {"a": json.dumps(access) if access is not None else None, "now": now,
                                  "p": s.plugin_id, "k": s.kind, "f": s.folder_id})
            for g in groups:
                access = store.access(g.folder_id)
                with engine.begin() as conn:
                    conn.execute(text("""UPDATE rudel_folder SET access = cast(:a AS jsonb), access_at = :now
                                         WHERE rudel_id = :r AND folder_id = :f"""),
                                 {"a": json.dumps(access) if access is not None else None, "now": now,
                                  "r": g.rudel_id, "f": g.folder_id})
    except Refused as e:
        _note(e.reason)
        raise
    if a.last_error:
        _note(None)
    return done


def _note(error: str | None) -> None:
    with engine.begin() as conn:
        conn.execute(text("UPDATE drive_account SET last_error = :e WHERE id = :i"),
                     {"e": error and error[:300], "i": drive.link.id})


def _store(store: drive.Drive, r: Any, build: Callable[[], bytes], now: datetime) -> bool:
    try:
        data = build()
        local = r.changed_at.astimezone(TZ)
        path = drive.subfolders(r.subfolder, r.year or local.year, r.group_name)
        f = store.put(r.folder_id, path, drive.filename(r.title), data, str(r.id), r.file_id)
        with engine.begin() as conn:  # sofort merken: Scheitert die zweite Datei, entsteht die erste nicht noch einmal
            conn.execute(text("UPDATE document SET file_id = :f, url = :u WHERE id = :i"),
                         {"f": f.file_id, "u": f.url, "i": r.id})
        if r.final and r.final_digest != r.digest:  # unveränderliche Fassung mit Datum daneben
            store.put(r.folder_id, path, drive.filename(r.title, local), data, f"{r.id}:{r.digest[:16]}")
    except Refused as e:
        if e.code == "drive_disconnected":
            raise
        return _failed(r, e.reason, now)
    except httpx.HTTPError as e:
        return _failed(r, f"Google nicht erreichbar ({type(e).__name__})", now)
    except Exception:
        log.exception("Dokument %s nicht abgelegt", r.id)
        return _failed(r, "Das PDF ließ sich nicht erzeugen oder ablegen", now)
    with engine.begin() as conn:
        # Kam inzwischen eine neue Fassung, bleibt sie fällig
        conn.execute(text("""UPDATE document SET stored_at = :now, error = NULL, tries = 0,
                                    final_digest = CASE WHEN :f THEN :d ELSE final_digest END,
                                    due_at = CASE WHEN digest = :d AND due_at = :due THEN NULL ELSE due_at END
                             WHERE id = :i"""),
                     {"now": now, "f": r.final, "d": r.digest, "due": r.due_at, "i": r.id})
    return True


def _failed(r: Any, why: str, now: datetime) -> bool:
    wait = min(timedelta(minutes=5) * 2 ** min(r.tries, 10), timedelta(hours=6))
    with engine.begin() as conn:
        conn.execute(text("""UPDATE document SET error = :e, tries = tries + 1, due_at = :n
                             WHERE id = :i AND digest = :d AND due_at = :due"""),
                     {"e": why[:300], "n": now + wait, "i": r.id, "d": r.digest, "due": r.due_at})
    return False


def loop(stop: Callable[[], bool]) -> None:
    """Eigener Faden im Worker. Die Sperre hält einen zweiten Worker (und in Tests den des Stacks) heraus."""
    while not stop():
        pause = 20
        try:
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
                if lock.execute(text("SELECT pg_try_advisory_lock(hashtext('documents'))")).scalar_one():
                    try:
                        store_once()
                    finally:
                        lock.execute(text("SELECT pg_advisory_unlock(hashtext('documents'))"))
        except (Refused, httpx.HTTPError) as e:
            log.warning("Google Drive: Ablage später: %s", getattr(e, "reason", None) or type(e).__name__)
            pause = 300
        except Exception:
            log.exception("Fehler beim Ablegen von Dokumenten")
            pause = 60
        until = time.monotonic() + pause
        while not stop() and time.monotonic() < until:
            time.sleep(1)
