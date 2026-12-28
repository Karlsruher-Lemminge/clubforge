"""Datensätze der Sammlungen (Schnittstellen § 2 bis 5, Migration 0054).

Wo sie liegen, entscheidet das Manifest: ohne `sync` in `plugin_record`, nur online über REST; mit `sync: true` in
`extension_record` (`namespace` = Plugin, `type` = Sammlung, `key` = `id`), also auch auf den Geräten. Wer lesen und
schreiben darf, prüft `cf_plugin_may` in der Datenbank.

**Personen:** Gespeichert sind Mitglieds-IDs, die Funktionen hier arbeiten nur mit ihnen. Das Plugin kennt Personen nur
als Kennung, und nur mit deren Zustimmung; übersetzt wird am Rand (`incoming`, `outgoing`). Wer ein Formular der App
abschickt, nennt sich damit dem Dienst selbst (`from_form`). Die App fragt für ihre eigenen Blöcke mit `ids=member`:
Die Brücke benutzt dieselben Endpunkte mit derselben Anmeldung, deshalb sind Kennungen der Standard."""

import base64
import binascii
import hashlib
import hmac
import json
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Path, Query, Response
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from .. import audit, conduct, wordfilter
from ..config import settings
from ..errors import Problem, phrase, say
from ..ids import uuid7
from ..outbox import emit
from . import registry
from .manifest import Collection, FormBlock
from .record_schema import ONLINE_BYTES, SYNC_BYTES, Issue, file_ids, free_texts, validate
from .registry import Plugin
from .session import CurrentPluginUser, PluginUser, plugin_tx

MAX_ROWS = 50_000  # je Plugin in plugin_record
MAX_BYTES = 100_000_000
# je Plugin, vorhandene und in 30 Tagen gelöschte: Kein Mitglied sperrt es allein für alle. Was jemand über eine Rolle
# oder als Admin angelegt hat, zählt nie (Spalte `official`)
MAX_PER_PERSON = 500
# Über Seiten ohne Zustimmung gibt es keine Grenze je Person, sie wäre eine Markierung. Alle zusammen dürfen dort
# höchstens diesen Teil des Plugins füllen
PAGES_SHARE = 2
MAX_FILES = 20  # je Datensatz
PERSON_SHARE = 4  # Bytes je Mitglied, Dienstliches ausgenommen: höchstens dieser Teil des Plugins
OwnerType = Literal["club", "rudel", "event", "occurrence", "member"]
Ids = Literal["member", "subject"]


@dataclass(frozen=True)
class Service:
    """Der Dienst des Plugins (`app.integration_id`)"""

    plugin: Plugin
    member_id: None = None


Who = PluginUser | Service


@dataclass(frozen=True)
class Owner:
    type: OwnerType
    id: UUID | None = None  # None nur beim Verein


@dataclass(frozen=True)
class Record:
    id: UUID
    collection: str
    owner: Owner
    author: UUID | None  # None: der Dienst
    data: dict
    version: int
    created_at: datetime
    updated_at: datetime
    from_form: bool = False  # von der verfassenden Person selbst über ein Formular der App


def _dump(v) -> str:
    return json.dumps(v, default=str, separators=(",", ":"), ensure_ascii=False)


# ---------------------------------------------------------------- Lesen


ONLINE = """SELECT id, collection, owner_type, owner_id, author_id, data, version, from_form, created_at,
              updated_at FROM plugin_record WHERE plugin_id = :p AND collection = :c"""
# Die RLS dieser Tabelle kennt nur die Zielgruppe; Privates blendet erst cf_plugin_may für Plugins aus
SYNCED = """SELECT id, type AS collection, owner_type, owner_id, author_id, data, version, from_form,
              created_at, updated_at
            FROM extension_record WHERE namespace = :s AND type = :c AND key = id::text AND deleted_at IS NULL
              AND cf_plugin_may(:p, :c, 'read', owner_type, owner_id, author_id)"""


def _collection(who: Who, name: str) -> Collection:
    c = who.plugin.manifest.collections.get(name)
    if c is None:
        raise Problem(404, "collection_not_found", "Diese Sammlung gibt es im Plugin nicht")
    return c


def _record(r) -> Record:
    return Record(r.id, r.collection, Owner(r.owner_type, r.owner_id), r.author_id, r.data, r.version, r.created_at,
                  r.updated_at, r.from_form)


def _params(who: Who, collection: str) -> dict:
    return {"p": who.plugin.id, "s": who.plugin.slug, "c": collection}


def _find(conn: Connection, who: Who, collection: str, id_: UUID) -> Record | None:
    sql = SYNCED if _collection(who, collection).sync else ONLINE
    r = conn.execute(text(f"{sql} AND id = :i"), {**_params(who, collection), "i": id_}).one_or_none()
    return None if r is None else _record(r)


def _known(conn: Connection, who: Who, owner: Owner) -> bool:
    """Sieht die Person diesen Besitzer, und ist er nicht privat? Nur dann sagt der Fehler, dass es ihn gibt."""
    if owner.id is None or owner.type == "member":
        return owner.id is not None and owner.id == who.member_id
    return conn.execute(
        text(f"""SELECT EXISTS (SELECT 1 FROM {owner.type} WHERE id = :o)
                    AND cf_plugin_owner_ok(:p, :t, :o, false)"""),
        {"p": who.plugin.id, "t": owner.type, "o": owner.id}).scalar_one()


def _missing() -> Problem:
    return Problem(404, "not_found", "Datensatz nicht gefunden")


def _unnamed_page(conn: Connection, who: Who) -> bool:
    """Plugin-Seite ohne Zustimmung der Person: Nichts darf ihr sagen, was von dieser Person ist (0054)"""
    return conn.execute(text("SELECT cf_plugin_unnamed(:p)"), {"p": who.plugin.id}).scalar_one()


def _consent_required() -> Problem:
    return Problem(403, "consent_required", "Dafür fehlt noch deine Zustimmung", missing=["identity"])


def _need_name(conn: Connection, who: Who, collection: str) -> None:
    """Sammlungen, die die Person nur als sie selbst liest, bleiben der Seite ohne Zustimmung verschlossen. Das hängt an
    Sammlung und Rolle, nie daran, ob es etwas gibt."""
    c = _collection(who, collection)
    personal = "author" in c.read or (c.owner == "member" and "viewers" in c.read)
    if personal and _unnamed_page(conn, who) and not _may(conn, who, collection, "read", Owner(c.owner), None):
        raise _consent_required()


def get(conn: Connection, who: Who, collection: str, id_: UUID) -> Record:
    _need_name(conn, who, collection)
    r = _find(conn, who, collection, id_)
    if r is None:
        raise _missing()
    return r


def _own(conn: Connection, who: Who, id_: UUID) -> Record | None:
    """Selbst angelegter Datensatz, auch ohne Leserecht; für eine Seite ohne Zustimmung keiner"""
    r = conn.execute(text("SELECT CAST(:i AS uuid) AS id, r.* FROM cf_plugin_own_record(:p, :i) r"),
                     {"p": who.plugin.id, "i": id_}).one_or_none()
    return None if r is None else _record(r)


def _to_change(conn: Connection, who: Who, collection: str, id_: UUID) -> Record | None:
    """Mit `sync` darf der Dienst nie lesen (nur `viewers`), seine eigenen Datensätze aber ersetzen und löschen. Ohne
    `sync` geht das nicht: Die RLS von `plugin_record` lässt nur ändern, was man auch lesen darf."""
    r = _find(conn, who, collection, id_)
    if r is None and _collection(who, collection).sync:
        r = _own(conn, who, id_)
    return r if r is not None and r.collection == collection else None


def _may(conn: Connection, who: Who, collection: str, right: str, owner: Owner, author: UUID | None) -> bool:
    return conn.execute(text("SELECT cf_plugin_may(:p, :c, :r, :t, :o, :a)"),
                        {"p": who.plugin.id, "c": collection, "r": right, "t": owner.type, "o": owner.id,
                         "a": author}).scalar_one()


def _cursor(r: Record) -> str:
    return base64.urlsafe_b64encode(f"{r.created_at.astimezone(UTC).isoformat()}|{r.id}".encode()).decode().rstrip("=")


def _read_cursor(raw: str) -> tuple[datetime, UUID]:
    try:
        at, id_ = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode().split("|")
        when = datetime.fromisoformat(at)
        if when.tzinfo is None:
            raise ValueError
        return when, UUID(id_)
    except (ValueError, binascii.Error):  # auch UnicodeDecodeError
        raise Problem(422, "invalid_cursor", "Diese Fortsetzung gilt hier nicht") from None


def list_records(conn: Connection, who: Who, collection: str, *, owner: Owner | None = None, mine: bool = False,
                 cursor: str | None = None, limit: int = 50) -> tuple[list[Record], str | None]:
    """Neueste zuerst. Was die Person nicht lesen darf, fehlt ohne Hinweis."""
    c = _collection(who, collection)
    unnamed = _unnamed_page(conn, who)
    if mine and unnamed:
        raise _consent_required()
    _need_name(conn, who, collection)
    sql, p = (SYNCED if c.sync else ONLINE), {**_params(who, collection), "n": limit + 1,
                                              "me": None if unnamed else who.member_id}
    if owner is not None:
        if owner.type != c.owner:
            raise _invalid_owner()
        sql += " AND owner_id IS NOT DISTINCT FROM CAST(:o AS uuid)"
        p["o"] = owner.id
    if mine:
        sql += " AND author_id IS NOT DISTINCT FROM CAST(:me AS uuid)"
    elif not c.sync:
        # Die Policy prüft jede Zeile einzeln; vorher eingrenzen, sonst dauert eine volle Sammlung Sekunden
        one = owner or (Owner("club") if c.owner == "club" else None)
        if one is None:
            sql += " AND (author_id = CAST(:me AS uuid) OR owner_id = ANY(CAST(:readable AS uuid[])))"
            p["readable"] = list(conn.execute(text("SELECT cf_plugin_owners(:p, :c)"), p).scalars())
        elif not _may(conn, who, collection, "read", one, None):
            sql += " AND author_id = CAST(:me AS uuid)"
    if cursor is not None:
        p["at"], p["after"] = _read_cursor(cursor)
        sql += " AND (created_at, id) < (:at, :after)"
    rows = [_record(r) for r in conn.execute(text(f"{sql} ORDER BY created_at DESC, id DESC LIMIT :n"), p)]
    return rows[:limit], _cursor(rows[limit - 1]) if len(rows) > limit else None


# ---------------------------------------------------------------- Schreiben


def _invalid_owner() -> Problem:
    return Problem(422, "invalid_owner", "Dieser Besitzer ist unbekannt oder hier nicht erlaubt")


def _forbidden() -> Problem:
    return Problem(403, "forbidden", "In diese Sammlung darfst du hier nicht schreiben")


def _limited() -> Problem:
    return Problem(403, "limited_to_groups", "Dieses Plugin ist nur für einzelne Gruppen freigegeben. Für den ganzen "
                   "Verein kann hier deshalb niemand etwas speichern")


def _no_write(conn: Connection, who: Who, owner: Owner) -> Problem:
    """Am Verein schreibt mit einer Freigabe nur für Gruppen niemand, auch nicht mit Rolle. Das soll die Seite
    sagen können, statt die Person nach einem Recht suchen zu lassen."""
    limited = owner.type == "club" and conn.execute(text("SELECT NOT cf_plugin_owner_ok(:p, 'club', NULL, true)"),
                                                    {"p": who.plugin.id}).scalar_one()
    return _limited() if limited else _forbidden()


def _taken() -> Problem:
    return Problem(409, "record_id_taken", "Unter dieser Kennung gibt es schon einen anderen Datensatz")


def _key_used() -> Problem:
    return Problem(409, "record_key_used",
                   "Diesen Schlüssel hast du schon für einen Eintrag mit anderem Inhalt oder einen gelöschten benutzt")


def _key_id(who: PluginUser, collection: str, key: str) -> UUID:
    """ID eines Datensatzes, den die Person unter `key` anlegt: dieselbe bei jeder Wiederholung. Mit Geheimnis, denn
    andere sehen die ID: Sonst ließe sich mit Mitglieds-ID und erratenem Schlüssel nachrechnen, wer ihn angelegt hat.
    UUIDv8, damit sie niemand über `id` (nur UUIDv7) vorher belegt."""
    what = _dump([str(who.plugin.id), str(who.member_id), collection, key]).encode()
    raw = bytearray(hmac.new(settings.secret_key.encode(), b"plugin-record-key|" + what, hashlib.sha256).digest()[:16])
    raw[6], raw[8] = raw[6] & 0x0F | 0x80, raw[8] & 0x3F | 0x80
    return UUID(bytes=bytes(raw))


def _stale() -> Problem:
    return Problem(409, "version_conflict", "Der Datensatz wurde inzwischen geändert")


def _invalid(issues: list[Issue]) -> Problem:
    return Problem(422, "invalid_record", "Der Datensatz passt nicht zur Sammlung",
                   issues=[{"path": i.path, "message": phrase(i.message)} for i in issues])


def _person_fields(p: Plugin, collection: str) -> set[str]:
    return {f.field for b in p.manifest.blocks if isinstance(b, FormBlock) and b.collection == collection
            for f in b.fields if f.kind == "member"}


def _check(conn: Connection, who: Who, collection: str, c: Collection, data: dict, old: Record | None) -> int:
    """Schema, Größe und genannte Personen. Rückgabe: Größe in Bytes, wie `cf_plugin_usage` sie zählt."""
    issues = validate(c.schema_, data, SYNC_BYTES if c.sync else ONLINE_BYTES)
    if issues:
        raise _invalid(issues)
    if c.files is not None and len(file_ids(c.schema_, data)) > MAX_FILES:
        raise _invalid([Issue("", "Der Datensatz nennt zu viele Dateien")])
    raw = _dump(data)
    bytes_ = len(raw.encode())
    if c.sync:
        # Der CHECK der Tabelle misst jsonb als Text mit Leerzeichen, mehr als das kompakte JSON eben
        size, bytes_ = conn.execute(text("""SELECT length(d::text), octet_length(d::text)
                                            FROM (SELECT CAST(:d AS jsonb) AS d) x"""), {"d": raw}).one()
        if size > SYNC_BYTES:
            raise _invalid([Issue("", "Der Datensatz ist zu groß")])
    named = {}
    for f in _person_fields(who.plugin, collection):
        # Wer schon drinsteht, darf bleiben, auch nach dem Austritt
        if data.get(f) is not None and (old is None or old.data.get(f) != data[f]):
            named[f] = UUID(data[f])
    if named:
        listed = set(conn.execute(text("SELECT cf_plugin_listed(:i)"), {"i": list(set(named.values()))}).scalars())
        if any(m not in listed for m in named.values()):
            raise _unknown_person()
    return bytes_


def _unknown_person() -> Problem:
    return Problem(422, "unknown_person", "Eine genannte Person gibt es nicht")


# Python nimmt mehr Schreibweisen als Postgres (Wochendatum, ohne Trenner); was dort nicht lesbar ist, zählte nicht mit
_INSTANT = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,6})?)?(Z|[+-](0\d|1[0-4]):[0-5]\d)")


def _limit_issues(c: Collection, data: dict, old: dict | None) -> list[Issue]:
    """Was das Schema an Zeitfeldern einer Grenze nicht prüft. Unverändertes aus einer früheren Fassung bleibt."""
    out, fields = [], c.schema_["properties"]
    for x in c.limits:
        ends = [] if x.overlap is None else [x.overlap.from_, x.overlap.to]
        used = [f for f in [*x.by, *ends] if fields[f].get("format") in ("date", "date-time")]
        if not used or (old is not None and all(old.get(f) == data[f] for f in used)):
            continue
        wrong = [f for f in used if fields[f]["format"] == "date-time" and not _INSTANT.fullmatch(data[f])]
        out += [Issue(f"/{f}", "Der Zeitpunkt braucht die Form 2027-05-01T18:00:00Z") for f in wrong]
        if ends and not wrong:
            start, end = (datetime.fromisoformat(data[f]) for f in ends)
            if end < start or (end == start and fields[ends[0]]["format"] == "date-time"):
                out.append(Issue(f"/{ends[1]}", "Das Ende liegt vor dem Beginn"))
    return list(dict.fromkeys(out))


def _need_name_for_limits(conn: Connection, who: Who, c: Collection) -> None:
    """Eine Grenze je Person sagte der Seite ohne Zustimmung, dass diese Person schon etwas angelegt hat. Deshalb immer,
    nicht erst, wenn die Grenze erreicht ist."""
    if any(x.author for x in c.limits) and _unnamed_page(conn, who):
        raise _consent_required()


def _check_limits(conn: Connection, who: Who, collection: str, id_: UUID, owner: Owner, author: UUID | None,
                  data: dict, old: Record | None) -> None:
    """`limits` der Sammlung, unter dem Lock aus `create` und `update` (Migration 0067). Die Antwort nennt nur die
    Regel: Wer oder was den Platz belegt, darf die Person vielleicht nicht lesen."""
    c = _collection(who, collection)
    if not c.limits:
        return
    if issues := _limit_issues(c, data, old and old.data):
        raise _invalid(issues)
    broken = conn.execute(text("SELECT cf_plugin_limit(:p, :c, :i, :o, :a, CAST(:d AS jsonb), CAST(:old AS jsonb))"),
                          {"p": who.plugin.id, "c": collection, "i": id_, "o": owner.id, "a": author, "d": _dump(data),
                           "old": None if old is None else _dump(old.data)}).scalar_one()
    if broken is not None:
        raise Problem(409, "limit_reached", "Hier ist nichts mehr frei oder es gibt den Eintrag schon", limit=broken)


def _quota(conn: Connection, who: Who, collection: str, owner: Owner, bytes_: int, old: Record | None) -> None:
    """Grenzen je Plugin und Person, unter dem Lock aus `create` und `update`. Kürzen geht immer."""
    from ..integrations import MAX_PER_OWNER, NS_MAX_BYTES, NS_MAX_ROWS  # importiert dieses Modul

    c = _collection(who, collection)
    u = _usage(conn, who, c.sync, collection, owner, old and old.id)
    rows, size = (NS_MAX_ROWS, NS_MAX_BYTES) if c.sync else (MAX_ROWS, MAX_BYTES)
    grows = bytes_ > u.row_bytes
    if (old is None and u.records >= rows) or (grows and u.bytes + bytes_ - u.row_bytes > size):
        if c.sync:
            raise Problem(422, "quota_exceeded",
                          say("detail.plugin_sync_quota", "Höchstens {rows} Datensätze und {mb} MB je Plugin; von "
                              "Mitgliedern gelöschte zählen 30 Tage lang mit", rows=rows, mb=size // 1_000_000))
        raise Problem(422, "quota_exceeded",
                      say("detail.plugin_quota", "Höchstens {rows} Datensätze und {mb} MB je Plugin", rows=rows,
                          mb=size // 1_000_000))
    if c.sync and old is None and u.at_owner >= MAX_PER_OWNER:
        raise Problem(422, "quota_exceeded",
                      say("detail.plugin_owner_quota", "Höchstens {max} Datensätze an derselben Stelle",
                          max=MAX_PER_OWNER))
    if not grows:
        return
    if _unnamed_page(conn, who):  # nichts, was von der Person abhängt
        if (old is None and u.by_pages >= rows // PAGES_SHARE) or u.pages_bytes + bytes_ > size // PAGES_SHARE:
            raise Problem(422, "quota_exceeded",
                          say("detail.plugin_pages_quota", "Über Seiten dieses Plugins geht ohne Zustimmung gerade "
                              "nichts Neues mehr. Stimme zu, dass das Plugin dich kennt, oder benutze ein Formular in "
                              "der App."))
        return
    if who.member_id is None or u.official:
        return
    if u.person_bytes + bytes_ > size // PERSON_SHARE:
        kb = size // PERSON_SHARE // 1000
        raise Problem(422, "quota_exceeded",
                      say("detail.plugin_person_bytes", "Deine Einträge in diesem Plugin belegen zu viel Platz, mehr "
                          "als {kb} KB gehen je Person nicht. Kürze oder lösche Einträge, die du nicht mehr brauchst.",
                          kb=kb))
    if old is None and u.by_person >= MAX_PER_PERSON:
        # `role:club_admin` vergibt niemand im Plugin
        if any(w.startswith("role:") and w != "role:club_admin" for w in c.write):
            raise Problem(422, "quota_exceeded",
                          say("detail.plugin_person_quota_role", "Du hast in diesem Plugin schon {max} Einträge, mehr "
                              "gehen je Person nicht. Lösche Einträge, die du nicht mehr brauchst (manche zählen "
                              "danach noch 30 Tage mit), oder bitte einen Vereins-Admin um eine Rolle im Plugin.",
                              max=MAX_PER_PERSON))
        raise Problem(422, "quota_exceeded",
                      say("detail.plugin_person_quota", "Du hast in diesem Plugin schon {max} Einträge, mehr gehen je "
                          "Person nicht. Lösche Einträge, die du nicht mehr brauchst (manche zählen danach noch "
                          "30 Tage mit).", max=MAX_PER_PERSON))


def _usage(conn: Connection, who: Who, sync: bool, collection: str, owner: Owner, id_: UUID | None = None):
    """Zeilen und Bytes des Plugins, Zeilen am Besitzer, Zeilen der handelnden Person, die zählen, und ob sie
    hier dienstlich anlegt."""
    return conn.execute(text("""SELECT records, bytes, at_owner, by_person, official, by_pages, pages_bytes,
                                       person_bytes, row_bytes
                                FROM cf_plugin_usage(:p, :s, :c, :t, :o, :i)"""),
                        {"p": who.plugin.id, "s": sync, "c": collection, "t": owner.type, "o": owner.id,
                         "i": id_}).one()


def _for_others(who: Who, c: Collection, owner: Owner) -> bool:
    """Schreibt hier eine Person etwas, das andere Mitglieder allgemein lesen?"""
    return who.member_id is not None and "viewers" in c.read and owner.type != "member"


def _check_words(conn: Connection, who: Who, c: Collection, owner: Owner, data: dict, old: Record | None,
                 from_app: bool) -> None:
    """Wortfilter, nur für neue und geänderte Texte: Sonst ließe sich ein alter Eintrag nicht mehr bearbeiten, wenn der
    Verein ein Wort ergänzt. Welches Wort es war, erfährt nur die App, nicht das Plugin und nicht `command_log`."""
    if not _for_others(who, c, owner):
        return
    before = set() if old is None else set(free_texts(c.schema_, old.data))
    try:
        wordfilter.check(conn, *(t for t in free_texts(c.schema_, data) if t not in before))
    except Problem as e:
        if e.code != "blocked_word":
            raise
        bare = Problem(422, "blocked_word", "Der Text enthält ein Wort, das hier nicht erlaubt ist")
        if not from_app:
            raise bare from None
        e.logged = bare
        raise


def _check_conduct(conn: Connection, who: Who, c: Collection, owner: Owner) -> None:
    """Schreibsperre und Verhaltensregeln, wenn andere Mitglieder den Text lesen. Vertrauliches (Kontodaten an die
    Kasse) bleibt möglich."""
    if not _for_others(who, c, owner):
        return
    if owner.type == "rudel":
        group = owner.id
    elif owner.type == "occurrence":
        group = conduct.occurrence_rudel(conn, owner.id)
    elif owner.type == "event":
        r = conn.execute(text("SELECT aud_club, aud_rudel FROM event WHERE id = :e"), {"e": owner.id}).one_or_none()
        group = UUID(str(r.aud_rudel[0])) if r and not r.aud_club and len(r.aud_rudel) == 1 else None
    else:
        group = None
    try:
        conduct.check_can_write(conn, who.member_id, group)
    except Problem:
        if _unnamed_page(conn, who):  # eine Schreibsperre geht das Plugin nichts an
            raise _forbidden() from None
        raise


def put(conn: Connection, u: Who, collection: str, owner: Owner, data: dict, *, id: UUID | None = None,  # noqa: A002
        version: int | None = None, from_form: bool = False) -> Record:
    """Anlegen (`version` leer und die `id` neu oder leer) oder ersetzen. Alle Personen als Mitglieds-IDs. `from_form`:
    Die Person hat selbst ein Formular der App abgeschickt."""
    old = _to_change(conn, u, collection, id) if id is not None else None
    if old is not None:
        return update(conn, u, collection, id, data, owner=owner, version=version, from_form=from_form)
    if version is not None:
        raise _missing()
    return create(conn, u, collection, owner, data, id=id, from_form=from_form)[0]


def _lock(conn: Connection, who: Who) -> None:
    """Ein Schreiber je Plugin: zählt sonst an den Grenzen vorbei. Derselbe Lock wie `PUT /ext/…`."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('extension_record'), hashtext(:s))"),
                 {"s": who.plugin.slug})


def _refused(conn: Connection, who: Who, collection: str, owner: Owner) -> Problem:
    """Warum hier niemand anlegen darf. Ein privater Besitzer klingt wie ein unbekannter."""
    general = "plugin" in _collection(who, collection).write if who.member_id is None else \
        owner.type != "club" and _may(conn, who, collection, "write", Owner(owner.type), who.member_id)
    return _invalid_owner() if general and not (who.member_id and _known(conn, who, owner)) else \
        _no_write(conn, who, owner)


def create(conn: Connection, who: Who, collection: str, owner: Owner, data: dict,
           *, id: UUID | None = None, key: str | None = None,  # noqa: A002
           from_form: bool = False) -> tuple[Record, bool]:
    """Neuer Datensatz; `False`, wenn es genau diesen schon gab (die Antwort war verloren gegangen). Mit `key` findet
    ihn die Person auch unter einer neuen `id` wieder. Auf einer Seite ohne Zustimmung zählt allein die `id`, sonst
    fragte die Seite mit einem Schlüssel ab, ob dieselbe Person schon einmal da war."""
    c = _collection(who, collection)
    if id is not None and id.version != 7:
        # auch wegen extension_record: Dort sind die IDs aus `PUT /ext/…` vorhersagbar (UUIDv5)
        raise _invalid([Issue("/id", "Hier fehlt eine UUIDv7")])
    if owner.type != c.owner or (owner.type == "club") != (owner.id is None):
        raise _invalid_owner()
    _lock(conn, who)
    id = id or uuid7()  # noqa: A001
    r = _own(conn, who, id)
    taken = _taken
    if key is not None and who.member_id is not None and not _unnamed_page(conn, who):
        taken = _key_used
        if r is None:
            id = _key_id(who, collection, key)  # noqa: A001
            r = _own(conn, who, id)
    if r is not None:
        if who.member_id is not None and _find(conn, who, collection, id) is None:
            # Der Vergleich verriete sonst, ob jemand mit Leserecht den Datensatz geändert hat und wie.
            # Ein Dienst, den der Verein eingerichtet hat, wiederholt dagegen nur seine eigene Anfrage
            raise _taken()
        if (r.collection, r.owner, r.data) != (collection, owner, data):
            raise taken()
        return r, False
    if not _may(conn, who, collection, "create", owner, who.member_id):
        raise _refused(conn, who, collection, owner)
    _need_name_for_limits(conn, who, c)
    _check_conduct(conn, who, c, owner)
    size = _check(conn, who, collection, c, data, None)
    _check_words(conn, who, c, owner, data, None, from_form)
    _check_limits(conn, who, collection, id, owner, who.member_id, data, None)
    _quota(conn, who, collection, owner, size, None)
    body = _dump(data)
    if c.sync:
        out = _ext_submit(conn, who, collection, id, owner, body, None, from_form)
        if out == "forbidden":  # seit der Prüfung oben ist z. B. der Termin weggefallen
            raise _refused(conn, who, collection, owner)
        if out == "exists":  # gelöscht; wer nicht lesen darf, erfährt das nicht
            raise taken() if _may(conn, who, collection, "read", owner, who.member_id) else _taken()
    else:
        try:
            with conn.begin_nested():
                conn.execute(text("""INSERT INTO plugin_record (id, plugin_id, collection, owner_type, owner_id,
                                       author_id, data, bytes, from_form)
                                     VALUES (:i, :p, :c, :t, :o, :a, CAST(:d AS jsonb), :b, :f)"""),
                             {"i": id, "p": who.plugin.id, "c": collection, "t": owner.type, "o": owner.id,
                              "a": who.member_id, "d": body, "b": size, "f": from_form})
        except IntegrityError:
            raise taken() from None
        except ProgrammingError as e:
            if getattr(e.orig, "sqlstate", None) != "42501":  # RLS: seit der Prüfung oben weggefallen
                raise
            raise _refused(conn, who, collection, owner) from None
        if c.files is not None:
            _attach(conn, who, c, id, data)
    _emit(conn, who, "ExtensionSubmitted", c, collection, id, from_form)
    now = conn.execute(text("SELECT now()")).scalar_one()
    record = Record(id, collection, owner, who.member_id, data, 1, now, now, from_form)
    _linked(conn, who, collection, c, record, None)
    return record, True


def update(conn: Connection, who: Who, collection: str, id_: UUID, data: dict, *, owner: Owner | None = None,
           version: int | None = None, from_form: bool = False) -> Record:
    c = _collection(who, collection)
    _lock(conn, who)
    old = _to_change(conn, who, collection, id_)
    if old is None:
        raise _missing()
    if owner is not None and owner != old.owner:
        raise _invalid_owner()
    if not _may(conn, who, collection, "write", old.owner, old.author):
        raise _no_write(conn, who, old.owner)
    if version is not None and version != old.version:
        raise _stale()
    _need_name_for_limits(conn, who, c)
    _check_conduct(conn, who, c, old.owner)
    size = _check(conn, who, collection, c, data, old)
    _check_words(conn, who, c, old.owner, data, old, from_form)
    _check_limits(conn, who, collection, id_, old.owner, old.author, data, old)
    _quota(conn, who, collection, old.owner, size, old)
    body = _dump(data)
    form = from_form and who.member_id == old.author  # nur die verfassende Person nennt sich selbst
    if c.sync:
        _submit(conn, who, collection, id_, old.owner, body, old.version, form)
        named = old.from_form or (form and _own(conn, who, id_).from_form)
    else:
        # nie das gelesene `from_form` zurückschreiben: `forget_me` kann es inzwischen beendet haben
        named = conn.execute(text("""UPDATE plugin_record SET data = CAST(:d AS jsonb), bytes = :b,
                                       version = version + 1, from_form = from_form OR :f, updated_at = now()
                                     WHERE id = :i AND version = :v RETURNING from_form"""),
                             {"d": body, "b": size, "f": form, "i": id_, "v": old.version}).scalar()
        if named is None:
            raise _stale()
        _attach(conn, who, c, id_, data)  # auch ohne `files`: Eine neue Fassung hat das Feld vielleicht gestrichen
    # über eine Seite ohne Zustimmung angelegt (`unnamed`): Auch das Formular sagt nicht nachträglich, wer das war
    _emit(conn, who, "ExtensionSubmitted", c, collection, id_, named if form else from_form)
    record = replace(old, data=data, version=old.version + 1, from_form=named,
                     updated_at=conn.execute(text("SELECT now()")).scalar_one())
    _linked(conn, who, collection, c, record, old.data)
    return record


def _linked(conn: Connection, who: Who, name: str, c: Collection, record: Record, before: dict | None) -> None:
    if c.link is not None:
        from . import linked  # importiert über events die halbe API

        linked.written(conn, who, name, c, record, before)


def _attach(conn: Connection, who: Who, c: Collection, id_: UUID, data: dict) -> None:
    from .files import attach  # importiert dieses Modul

    attach(conn, who, id_, file_ids(c.schema_, data))


def delete(conn: Connection, who: Who, collection: str, id_: UUID, *, version: int | None = None) -> None:
    """Eigenes geht immer, auch ohne Leserecht und an einer Gruppe, deren Freigabe weg ist; auf einer Plugin-Seite nur
    mit Zustimmung."""
    c = _collection(who, collection)
    _lock(conn, who)
    old = _find(conn, who, collection, id_) or _own(conn, who, id_)
    if old is None or old.collection != collection:
        raise _missing()
    if not _may(conn, who, collection, "delete", old.owner, old.author):
        raise _forbidden()
    if version is not None and version != old.version:
        raise _stale()
    if c.link is not None:
        from . import linked

        linked.deleting(conn, who, c, old)
    if c.sync:
        _submit(conn, who, collection, id_, old.owner, None, old.version)
    elif not conn.execute(text("SELECT cf_plugin_record_delete(:p, :i)"), {"p": who.plugin.id, "i": id_}).scalar_one():
        raise _forbidden()
    named = old.from_form and old.author == who.member_id
    _emit(conn, who, "ExtensionDeleted", c, collection, id_, named)


def _ext_submit(conn: Connection, who: Who, collection: str, id_: UUID, owner: Owner, body: str | None,
                version: int | None, from_form: bool = False) -> str:
    return conn.execute(text("SELECT cf_ext_submit(:p, :c, :i, :t, :o, CAST(:d AS jsonb), :v, :f)"),
                       {"p": who.plugin.id, "c": collection, "i": id_, "t": owner.type, "o": owner.id, "d": body,
                        "v": version, "f": from_form}).scalar_one()


def _submit(*args) -> None:
    out = _ext_submit(*args)
    if out == "forbidden":
        raise _forbidden()
    if out == "not_found":
        raise _missing()
    if out == "version":
        raise _stale()


def _emit(conn: Connection, who: Who, event: str, c: Collection, collection: str, id_: UUID, from_form: bool) -> None:
    if who.member_id is not None:  # der Dienst weiß selbst, was er schreibt
        emit(conn, event, "extension_record" if c.sync else "plugin_record", id_, who.member_id,
             {"plugin_id": who.plugin.id, "collection": collection, "record_id": id_, "author": who.member_id,
              "from_form": from_form})


# ---------------------------------------------------------------- Personen übersetzen


UUIDS = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)


def hide_members(conn: Connection, plugin: UUID, values: list, senders: list[UUID | None] | None = None) -> list:
    """Jede Mitglieds-ID in `values` durch die Kennung ersetzen, egal in welchem Feld: Nach einer neuen Fassung weiß
    niemand mehr, welche Felder früher Personen nannten. Eine Kennung gibt es nur mit Zustimmung der Person oder, je
    Wert, für die aus `senders`; sonst bleibt `null`, nie die ID."""
    raws, senders = [_dump(v) for v in values], senders or [None] * len(values)
    found = {UUID(x) for raw in raws for x in UUIDS.findall(raw)}
    if not found:
        return values
    names = {str(r.member_id): r for r in conn.execute(
        text("SELECT member_id, subject, consented FROM cf_plugin_subjects(:p, :i, :s)"),
        {"p": plugin, "i": list(found), "s": [s for s in senders if s is not None]})}
    return [_hide(raw, {m: r.subject if r.consented or r.member_id == s else None for m, r in names.items()})
            for raw, s in zip(raws, senders, strict=True)]


def _hide(raw: str, names: dict[str, UUID | None]):
    for m in (m for m, s in names.items() if s is None):
        raw = re.sub(f'"{m}"(?!:)', "null", raw, flags=re.IGNORECASE)
    return json.loads(UUIDS.sub(lambda x: str(names.get(x[0].lower(), x[0]) or ""), raw))


def outgoing(conn: Connection, who: Who, records: list[Record], ids: Ids) -> list[dict]:
    """Der Dienst kennt, wer ein Formular der App abgeschickt hat; eine Plugin-Seite nur, wer zugestimmt hat. Ohne
    Zustimmung erfährt sie auch nicht, was „meins“ ist."""
    unnamed = _unnamed_page(conn, who)
    synced = {n for n, c in who.plugin.manifest.collections.items() if c.sync}
    with_files = {n for n, c in who.plugin.manifest.collections.items() if c.files is not None}
    files = _files(conn, [r.id for r in records if r.collection in with_files])
    more: dict[UUID, dict] = {}
    if any(c.link is not None for c in who.plugin.manifest.collections.values()):
        from . import linked

        more = linked.facts(conn, who.plugin.manifest, records)
    out = []
    for r in records:
        own = r.author == who.member_id
        # wer einen synchronisierten Datensatz verfasst hat, erfahren andere Mitglieder nie (auch nicht im Sync)
        author = r.author if own or r.collection not in synced or who.member_id is None else None
        out.append({"id": str(r.id), "collection": r.collection,
                    "owner": {"type": r.owner.type} | ({} if r.owner.type == "club" else {"id": str(r.owner.id)}),
                    "author": author and str(author), "mine": None if unnamed else own, "data": r.data,
                    "version": r.version, "created_at": _iso(r.created_at), "updated_at": _iso(r.updated_at)}
                   | ({"files": files.get(r.id, [])} if r.collection in with_files else {})
                   | more.get(r.id, {}))
    if ids == "member":
        return out
    return hide_members(conn, who.plugin.id, out,
                        [r.author if r.from_form and who.member_id is None else None for r in records])


def _files(conn: Connection, ids: list[UUID]) -> dict[UUID, list[dict]]:
    from .files import of_records  # importiert dieses Modul

    return of_records(conn, ids) if ids else {}


def _iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class OwnerIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: OwnerType
    id: UUID | None = None


def incoming_owner(conn: Connection, who: Who, owner: OwnerIn, ids: Ids) -> Owner:
    """`{type: "member"}` ohne `id` heißt „ich selbst“."""
    if owner.type != "member":
        return Owner(owner.type, owner.id)
    if owner.id is None:
        if who.member_id is None:
            raise _invalid_owner()
        return Owner("member", who.member_id)
    m = owner.id if ids == "member" else registry.known_member(conn, who.plugin.id, owner.id)
    if m is None:
        raise _invalid_owner()
    return Owner("member", m)


def incoming(conn: Connection, who: Who, collection: str, data: dict, ids: Ids, id_: UUID | None = None) -> dict:
    """Kennungen in den Personenfeldern der Formulare durch Mitglieds-IDs ersetzen. Kommt beim Ändern (`id_`) das `null`
    zurück, das für eine nicht genannte Person stand, bleibt sie; leer wird das Feld, wenn es fehlt."""
    c, out = _collection(who, collection), dict(data)
    fields = _person_fields(who.plugin, collection)
    if ids == "subject" and id_ is not None and any(f in data and data[f] is None for f in fields):
        old = _to_change(conn, who, collection, id_)
        if old is not None:
            shown = outgoing(conn, who, [old], ids)[0]["data"]
            out.update({f: old.data[f] for f in fields if f in data and data[f] is None and old.data.get(f) is not None
                        and shown[f] is None})
    for f in fields:
        v = data.get(f)
        if not isinstance(v, str):
            continue  # Falsches meldet das Schema
        try:
            person = UUID(v)
        except ValueError:
            continue
        m = person if ids == "member" else registry.known_member(conn, who.plugin.id, person)
        if m is None:
            if issues := validate(c.schema_, data, ONLINE_BYTES):
                raise _invalid(issues)
            raise _unknown_person()
        out[f] = str(m)
    return out


# ---------------------------------------------------------------- App und Brücke


@contextmanager
def app_tx(u: PluginUser) -> Iterator[Connection]:
    """Wie `plugin_tx`, für Bausteine der App: Sie erkennt Eigenes auch ohne Zustimmung, das Plugin sieht es nicht."""
    with plugin_tx(u) as conn:
        _as_app(conn)
        yield conn


def _as_app(conn: Connection) -> None:
    conn.execute(text("SELECT set_config('app.plugin_view', 'app', true)"))


def _tx(u: PluginUser, names: Ids):
    return app_tx(u) if names == "member" else plugin_tx(u)


router = APIRouter(prefix="/api/v1/plugins/{slug}/records/{collection}")

def _canonical(v: object) -> object:
    """Nur die übliche Schreibweise, keine `urn:`-, `{…}`- oder verkürzte Form"""
    if isinstance(v, str) and not UUIDS.fullmatch(v):
        raise ValueError("Ungültige Adresse")
    return v


CollectionId = Annotated[str, Path(pattern=r"^[a-z][a-z0-9_-]{0,39}$")]
RecordId = Annotated[UUID, BeforeValidator(_canonical)]
# Kein anderer Wert: Ohne den Parameter gelten Kennungen
IdsQuery = Annotated[Literal["member"] | None, Query(description="Mitglieds-IDs statt Kennungen, nur für die App")]
Limit = Annotated[int, Query(ge=1, le=200)]
Cursor = Annotated[str | None, Query(max_length=200, pattern=r"^[A-Za-z0-9_-]+$")]
Version = Annotated[int | None, Query(ge=1, le=2**31 - 1)]


class RecordNew(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID | None = None
    # dieselbe Person, Sammlung und derselbe `key`: derselbe Datensatz
    key: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")] | None = None
    owner: OwnerIn
    data: dict


class RecordChange(BaseModel):
    """Ohne `owner` nur zum Ersetzen; er ändert sich nie. Personen als Kennung."""

    model_config = ConfigDict(extra="forbid")
    owner: OwnerIn | None = None
    data: dict
    version: Annotated[int, Field(ge=1, le=2**31 - 1)] | None = None


def _new_owner(conn: Connection, who: Who, body: RecordChange, ids: Ids) -> Owner | None:
    """`id: null` an einer Person ist die, die wir nicht genannt haben: unverändert."""
    if body.owner is None or _unnamed(body.owner):
        return None
    _need_self(conn, who, body.owner)
    return incoming_owner(conn, who, body.owner, ids)


def _need_self(conn: Connection, who: Who, o: OwnerIn) -> None:
    """„An mir selbst“ gibt es für eine Seite ohne Zustimmung nicht, auch nicht beim Anlegen: Der Dienst fände den
    Datensatz über `owner_id` bei der Person oder füllte ihre 50 vorher auf."""
    if o.type == "member" and o.id is None and _unnamed_page(conn, who):
        raise _consent_required()


def _unnamed(o: OwnerIn) -> bool:
    return o.type == "member" and o.id is None and "id" in o.model_fields_set


def _names(u: PluginUser, ids: str | None) -> Ids:
    if ids is None:
        return "subject"
    if u.via != "app":
        raise Problem(403, "forbidden", "Eine Plugin-Seite sieht Personen nur als Kennung")
    return "member"


def _filter(conn: Connection, who: Who, owner_type: OwnerType | None, owner_id: UUID | None, ids: Ids) -> Owner | None:
    if owner_type is None:
        if owner_id is not None:
            raise _invalid_owner()
        return None
    asked = OwnerIn(type=owner_type, id=owner_id)
    _need_self(conn, who, asked)
    owner = incoming_owner(conn, who, asked, ids)
    if (owner.type == "club") != (owner.id is None):
        raise _invalid_owner()
    return owner


def page(conn: Connection, who: Who, collection: str, ids: Ids, owner_type: OwnerType | None, owner_id: UUID | None,
         mine: bool, cursor: str | None, limit: int) -> dict:
    rows, after = list_records(conn, who, collection, owner=_filter(conn, who, owner_type, owner_id, ids), mine=mine,
                               cursor=cursor, limit=limit)
    return {"records": outgoing(conn, who, rows, ids), "next_cursor": after}


@router.get("")
def list_endpoint(collection: CollectionId, u: CurrentPluginUser, ids: IdsQuery = None,
                  owner_type: OwnerType | None = None, owner_id: UUID | None = None, mine: bool = False,
                  cursor: Cursor = None, limit: Limit = 50) -> dict:
    names = _names(u, ids)
    with _tx(u, names) as conn:
        return page(conn, u, collection, names, owner_type, owner_id, mine, cursor, limit)


@router.post("", status_code=201)
def create_endpoint(collection: CollectionId, body: RecordNew, u: CurrentPluginUser, response: Response,
                    ids: IdsQuery = None) -> dict:
    names = _names(u, ids)
    if _unnamed(body.owner):
        raise _invalid_owner()  # „ich selbst“ ist `{type: "member"}` ohne `id`
    with _tx(u, names) as conn:
        _need_self(conn, u, body.owner)
        r, new = create(conn, u, collection, incoming_owner(conn, u, body.owner, names),
                        incoming(conn, u, collection, body.data, names), id=body.id, key=body.key,
                        from_form=names == "member")
        if not new:
            response.status_code = 200
        return outgoing(conn, u, [r], names)[0]


@router.get("/{id_}")
def get_endpoint(collection: CollectionId, id_: RecordId, u: CurrentPluginUser, ids: IdsQuery = None) -> dict:
    names = _names(u, ids)
    with _tx(u, names) as conn:
        return outgoing(conn, u, [get(conn, u, collection, id_)], names)[0]


@router.put("/{id_}")
def put_endpoint(collection: CollectionId, id_: RecordId, body: RecordChange, u: CurrentPluginUser,
                 ids: IdsQuery = None) -> dict:
    names = _names(u, ids)
    with _tx(u, names) as conn:
        owner = _new_owner(conn, u, body, names)
        r = update(conn, u, collection, id_, incoming(conn, u, collection, body.data, names, id_), owner=owner,
                   version=body.version, from_form=names == "member")
        return outgoing(conn, u, [r], names)[0]


@router.delete("/{id_}")
def delete_endpoint(collection: CollectionId, id_: RecordId, u: CurrentPluginUser, version: Version = None,
                    ids: IdsQuery = None) -> dict:
    """`ids=member` sagt hier nur, dass ein Baustein der App löscht: Der darf Eigenes auch ohne Zustimmung."""
    with _tx(u, _names(u, ids)) as conn:
        delete(conn, u, collection, id_, version=version)
    return {}


# ---------------------------------------------------------------- Dienst (Endpunkte in integrations.py)


def service_put(conn: Connection, who: Service, collection: str, id_: UUID, body: RecordChange, label: str) -> dict:
    """Ersetzen oder unter dieser `id` anlegen; dann gehört `owner` dazu."""
    data = incoming(conn, who, collection, body.data, "subject", id_)
    owner = _new_owner(conn, who, body, "subject")
    if owner is None:
        r = update(conn, who, collection, id_, data, owner=owner, version=body.version)
    else:
        r = put(conn, who, collection, owner, data, id=id_, version=body.version)
    _audit(conn, who, "integration.ext.put", collection, id_, label)
    return outgoing(conn, who, [r], "subject")[0]


def service_delete(conn: Connection, who: Service, collection: str, id_: UUID, version: int | None, label: str) -> None:
    delete(conn, who, collection, id_, version=version)
    _audit(conn, who, "integration.ext.delete", collection, id_, label)


def _audit(conn: Connection, who: Service, action: str, collection: str, id_: UUID, label: str) -> None:
    target = "extension_record" if _collection(who, collection).sync else "plugin_record"
    audit.write(conn, None, action, target, id_, note=label,
                after={"account_id": who.plugin.account_id, "namespace": who.plugin.slug, "type": collection})


# ---------------------------------------------------------------- Command


class ExtSubmit(BaseModel):
    plugin: Annotated[str, Field(max_length=40)]
    collection: Annotated[str, Field(max_length=40)]
    id: UUID
    owner_type: OwnerType
    owner_id: UUID | None = None
    data: dict


class ExtDelete(BaseModel):
    plugin: Annotated[str, Field(max_length=40)]
    collection: Annotated[str, Field(max_length=40)]
    id: UUID


def _commander(conn: Connection, actor: UUID, plugin: str, collection: str) -> PluginUser:
    who = PluginUser(registry.require(conn, plugin), actor, "app")
    if not registry.may_use(conn, who.plugin, actor):  # vor allem anderen: Die Eingabe wurde vielleicht offline erlaubt
        raise registry.forbidden()
    if who.plugin.manifest.identity == "none":
        raise Problem(409, "identity_none", "Dieses Plugin läuft ohne Identität und erfährt nie, wer es benutzt")
    if not _collection(who, collection).sync:
        raise Problem(422, "online_only", "Diese Sammlung nimmt nur online etwas an")
    conn.execute(text("SELECT set_config('app.plugin_id', :p, true)"), {"p": str(who.plugin.id)})
    _as_app(conn)
    return who


def ext_submit(conn: Connection, actor: UUID, cmd: ExtSubmit) -> dict:
    """Formular an einer Sammlung mit `sync: true`, auch aus der Offline-Warteschlange. Vertrauliches nie: Die
    Warteschlange auf dem Gerät und `command_log` sind dafür nicht gemacht. Personen stehen als Mitglieds-ID da."""
    who = _commander(conn, actor, cmd.plugin, cmd.collection)
    _lock(conn, who)
    if conn.execute(text("SELECT cf_ext_gone(:p, :c, :i)"),
                    {"p": who.plugin.id, "c": cmd.collection, "i": cmd.id}).scalar_one():
        return {"id": str(cmd.id), "version": 0, "deleted": True}
    owner = incoming_owner(conn, who, OwnerIn(type=cmd.owner_type, id=cmd.owner_id), "member")
    data = incoming(conn, who, cmd.collection, cmd.data, "member")
    r, _ = create(conn, who, cmd.collection, owner, data, id=cmd.id, from_form=True)
    return {"id": str(r.id), "version": r.version}


def ext_delete(conn: Connection, actor: UUID, cmd: ExtDelete) -> dict:
    """Rechte wie Löschen über REST. Unbekannt, schon gelöscht und fremd sehen gleich aus; eine unbekannte ID merkt sich
    der Server, falls ihr `ext.submit` erst noch kommt."""
    who = _commander(conn, actor, cmd.plugin, cmd.collection)
    try:
        delete(conn, who, cmd.collection, cmd.id)
    except Problem as e:
        if e.code != "not_found":
            raise
        _lock(conn, who)
        # über der Grenze legt auch das späte `ext.submit` nichts an, die Zeile ist dann unnötig
        used = _usage(conn, who, True, cmd.collection, Owner("club")).by_person
        if cmd.id.version == 7 and used < MAX_PER_PERSON:
            conn.execute(text("SELECT cf_ext_forget(:p, :c, :i)"),
                         {"p": who.plugin.id, "c": cmd.collection, "i": cmd.id})
        return {"id": str(cmd.id), "deleted": False}
    return {"id": str(cmd.id), "deleted": True}


def forget_me(conn: Connection, plugin: UUID) -> bool:
    """Die handelnde Person beendet, dass der Dienst sie aus Formularen und Knöpfen kennt, auch ohne je zugestimmt zu
    haben; er erfährt es als `ConsentRevoked` mit `kind = actions`. Eine Zustimmung bleibt (`consent.revoke`), die
    Datensätze auch. `False`: Es gab nichts zu beenden."""
    if not conn.execute(text("SELECT cf_plugin_forget_me(:p)"), {"p": plugin}).scalar_one():
        return False
    member = conn.execute(text("SELECT cf_member()")).scalar_one()
    emit(conn, "ConsentRevoked", "member", member, member,
         {"plugin_id": plugin, "member_id": member, "kind": "actions", "scope": None})
    return True


HANDLERS = {"ext.submit": (ExtSubmit, ext_submit), "ext.delete": (ExtDelete, ext_delete)}
