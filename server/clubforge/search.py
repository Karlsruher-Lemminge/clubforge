"""Server-Suche mit pg_search (SPEC-v2 § 6). Berechtigungen per RLS: die Abfrage läuft im Kontext des
suchenden Mitglieds, unsichtbare Zeilen fallen heraus, ohne eigenen Filter. Mit Embedding-Dienst kommen Treffer nach
Bedeutung dazu (F-SRCH-02, `embeddings.py`), je Art mit dem Volltext zusammengeführt. Zeitraum, Person, Gruppe und die
Sortierung nach Datum kommen aus der Filterleiste der App (`Filters`)."""

import re
import time
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import text

from . import app_limits, club_config, embeddings
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .markdown import to_plain

router = APIRouter(prefix="/api/v1")
# Bedeutung in eigener Verbindung neben dem Volltext: beide brauchen etwa gleich lang, nacheinander lag p95 über 300 ms
_SEMANTIC = ThreadPoolExecutor(max_workers=4, thread_name_prefix="search-semantic")


class Hit(BaseModel):
    type: str
    id: str
    title: str
    snippet: str
    score: float
    # Sprungziele (F-SRCH-01 AK5): Termin bzw. Unterhaltung oder Neuigkeit, zu der der Treffer gehört
    occurrence_id: str | None = None
    conversation_id: str | None = None
    news_id: str | None = None
    kind: str | None = None  # Dateien: image, file, gpx, video
    # Zeitpunkt (ISO): Abfahrt der Mitfahrt, Nachricht geschrieben, Neuigkeit veröffentlicht
    at: str | None = None
    author_id: str | None = None  # Nachrichten und Neuigkeiten; den Namen kennt die App
    source_name: str | None = None  # Nachricht eines Plugins: sein Name statt einer Person
    # Woher der Treffer kommt: Wort (Volltext), Bedeutung (Vektor) oder beides; die App kennzeichnet „nur Bedeutung“
    match: Literal["word", "meaning", "both"] = "word"
    # Ein Suchwort steht nur mitten in einem Wort („training“ in „Schwimmtraining“); solche Treffer stehen hinten
    inside: bool = False
    # Warum der Treffer dasteht, wenn das Suchwort nicht vorkommt: über ein Synonym oder ähnlich geschrieben
    reason: Literal["synonym", "typo"] | None = None
    # Wörter des Textes, die zählen, obwohl sie nicht mit einem Suchwort beginnen (gebeugt, ähnlich); die App markiert
    # sie
    marks: list[str] = []


class SearchOut(BaseModel):
    query: str
    took_ms: float
    hits: list[Hit]
    semantic: bool = False  # Treffer nach Bedeutung waren dabei
    # Suchwörter samt Synonymen: die App markiert sie in Titel und Ausschnitt (Positionen vom Server zählten
    # Codepunkte, JavaScript zählt UTF-16)
    terms: list[str] = []


def _terms(q: str) -> str:
    """Höchstens zehn verschiedene Wörter: Jedes wird zu einer eigenen Bedingung über alle Spalten."""
    return " ".join(list(dict.fromkeys(re.findall(r"[\wäöüß]+", q.lower())))[:10])[:200]


Mode = Literal["exact", "inside", "typo"]
# Mitten im Wort erst ab so vielen Buchstaben („rad“ in „Rennrad“), sonst passt fast alles („to“ in „Protokoll“)
INSIDE_MIN = 3
# Der Wortstamm nur am Wortende und etwas länger: „zeiten“ findet „Schwimmzeit“
INSIDE_STEM_MIN = 4


def matcher(groups: list[list[str]], mode: Mode = "exact",
            stem: Mapping[str, str] | None = None) -> tuple[Callable[..., str], dict[str, str]]:
    """Bedingung über die Spalten eines Treffers und ihre Parameter. Jedes Suchwort muss vorkommen (in irgendeiner der
    Spalten, auch als eines seiner Synonyme), wie in der Suche auf dem Gerät (`ALL_WORDS`). Bis 0.4.1 reichte eines:
    „baden marathon“ fand alles mit „baden“ oder „marathon“.

    Zuerst genau (`exact`): das Wort wie im Index gestemmt (`|||`, „läufe“ → „lauf“) oder als
    Wortanfang (`pdb.regex`, „schwimm“; Suchwörter bestehen nur aus Buchstaben und Ziffern, siehe `_terms`).
    Daneben mit Wortteilen (`inside`), wie auf dem Gerät: „training“ findet auch „Schwimmtraining“, `stem` ergänzt die
    Grundform am Wortende. Das liest nur die Wortliste des Index (bei 100.000 Nachrichten wenige Millisekunden).
    Synonyme zählen nur am Wortanfang.

    Erst wenn beides nichts findet, mit Tippfehlern je Wortlänge (SPEC.md § 8.5, F-SRCH-01 AK3): bis 5 Zeichen keiner,
    bis 9 einer, darüber zwei. Tippfehler immer zuzulassen machte die Suche unscharf: Der Index stemmt auch die Anfrage,
    „baden“ wird zu „bad“, und mit einem Fehler als Wortanfang traf das jede „Radausfahrt“; deshalb eine Stelle später
    als bei Meilisearch."""
    params: dict[str, str] = {}
    alts: list[list[str]] = []
    for i, words in enumerate(groups):
        ops = []
        for j, w in enumerate(words):
            k = f"{i}_{j}"
            params[f"r{k}"] = f"{w}.*"
            ops.append(f"@@@ pdb.regex(CAST(:r{k} AS text))")
            if mode == "inside" and j == 0 and len(w) >= INSIDE_MIN:
                params[f"i{k}"] = f".+{w}.*"
                ops.append(f"@@@ pdb.regex(CAST(:i{k} AS text))")
                base = (stem or {}).get(w, w)
                if base != w and len(base) >= INSIDE_STEM_MIN:
                    params[f"s{k}"] = f".+{base}"
                    ops.append(f"@@@ pdb.regex(CAST(:s{k} AS text))")
            if mode == "typo" and len(w) >= 6:
                params[f"f{k}"] = w
                ops.append(f"||| CAST(CAST(:f{k} AS text) AS pdb.fuzzy({1 if len(w) <= 9 else 2}, t))")
            elif mode != "typo":
                params[f"e{k}"] = w
                ops.append(f"||| CAST(:e{k} AS text)")
        alts.append(ops)

    def cond(*cols: str) -> str:
        each = ["(" + " OR ".join(f"{c} {op}" for c in cols for op in ops) + ")" for ops in alts]
        return "(" + " AND ".join(each) + ")"

    return cond, params


def alternatives(terms: str, groups: list[list[str]]) -> list[list[str]]:
    """Je Suchwort das Wort und seine Synonyme (F-ADM-08); eines davon muss vorkommen."""
    return [list(dict.fromkeys([w] + [s for g in groups if w in g for s in g])) for w in terms.split()]


def _stems(conn, words: set[str]) -> dict[str, str]:
    """Grundform je Wort, wie der Index sie bildet (derselbe Tokenizer, keine zweite Fassung in Python)."""
    if not words:
        return {}
    return {r.w: r.s for r in conn.execute(text("""
        SELECT w, (CAST(w AS pdb.simple('stemmer=german'))::text[])[1] AS s FROM unnest(CAST(:w AS text[])) w"""),
        {"w": list(words)}) if r.s}


WORD = re.compile(r"[\wäöüß]+")


def _typos(word: str) -> int:
    """Wie viele Tippfehler `matcher` für ein Wort dieser Länge zulässt."""
    return 0 if len(word) < 6 else 1 if len(word) <= 9 else 2


def _near(a: str, b: str, most: int) -> bool:
    """Ist `a` bis auf `most` Tippfehler ein Anfang von `b`? Nur zum Markieren; gefunden hat den Treffer der Index."""
    prev = list(range(len(a) + 1))
    for y in b[:len(a) + most]:
        row = [prev[0] + 1]
        for j, x in enumerate(a, 1):
            row.append(min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = row
        if prev[-1] <= most:
            return True
    return False


@dataclass
class Why:
    """Womit ein Text die Suchwörter enthält, die nicht am Wortanfang darin stehen (`Hit.reason`, `Hit.marks`)."""

    marks: list[str]
    reason: Literal["synonym", "typo"] | None = None


def explain(body: str, groups: list[list[str]], stem: Mapping[str, str]) -> Why:
    found = dict.fromkeys(WORD.findall(body.lower()))
    out = Why([])
    for w, *synonyms in groups:
        if any(t.startswith(w) for t in found):
            continue
        base = stem.get(w)
        if same := [t for t in found if base and stem.get(t) == base]:
            out.marks += same
        elif other := [t for t in found if any(t.startswith(x) or stem.get(x, x) == stem.get(t) for x in synonyms)]:
            out.marks += other
            out.reason = out.reason or "synonym"
        elif part := [t for t in found if w in t or base and len(base) >= INSIDE_STEM_MIN
                      and stem.get(t, t).endswith(base)]:
            out.marks += [t for t in part if w not in t]  # sonst markiert die App den Wortteil selbst
        elif near := [t for t in found if (n := _typos(w)) and (_near(w, t, n) or base and _near(base, t, n))]:
            out.marks += near
            out.reason = "typo"
    return out


def expand(terms: str, groups: list[list[str]]) -> str:
    """Synonyme des Vereins (F-ADM-08) als weitere Suchwörter: „rad“ findet mit [rad, fahrrad, bike] auch „Fahrrad“."""
    words = terms.split()
    extra = [s for w in words for g in groups if w in g for s in g]
    return " ".join(dict.fromkeys(words + extra))[:400]


# Nächster Termin eines Events als Sprungziel: der kommende, sonst der letzte vergangene (RLS wie der Kalender)
NEXT_OCCURRENCE = """(SELECT o.id FROM occurrence o WHERE o.event_id = {event}
                      ORDER BY o.end_at < now(), CASE WHEN o.end_at >= now() THEN o.start_at END, o.start_at DESC
                      LIMIT 1)"""


def _id(v) -> str | None:
    return str(v) if v is not None else None


def _iso(t) -> str | None:
    """Wie im Sync: UTC mit Millisekunden und Z."""
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z") if t else None


SNIPPET = 160
LEAD = 40


def snippet(body: str, words: list[str], size: int = SNIPPET) -> str:
    """Ausschnitt um die erste Fundstelle eines Suchworts (Wortanfang, sonst mitten im Wort), mit „…“ an den
    Schnitten. Ohne wörtliche Fundstelle (Tippfehler, Treffer nach Bedeutung) der Anfang."""
    text = " ".join(body.split())
    low = text.lower()
    found = [m.start() for w in words if (m := re.search(r"(?<![\wäöüß])" + re.escape(w), low))]
    found = found or [i for w in words if (i := low.find(w)) >= 0]
    first = min(found, default=0)
    if len(text) <= size or first < size - LEAD:
        start = 0
    else:
        start = text.rfind(" ", 0, first - LEAD) + 1
    end = start + size
    if end >= len(text):
        cut = text[start:]
    else:
        stop = text.rfind(" ", start, end)
        cut = text[start:stop if stop > first else end].rstrip() + " …"
    return ("… " if start else "") + cut


TYPES = ("event", "message", "news", "ride", "file")
BERLIN = ZoneInfo("Europe/Berlin")


@dataclass(frozen=True)
class Filters:
    """Filterleiste der App (Entwurf „Suche verfeinern“, A): Zeitraum als Kalendertage im Verein, Person, Gruppe;
    `by_date` sortiert nach Zeitpunkt statt nach Treffergüte (C). Die Filter stehen in der Abfrage selbst, nicht
    danach: Ein enger Filter („von Mia im Mai“) fände unter den besten hundert Treffern sonst oft nichts. pg_search
    zählt jeden weiteren Filter als eigene Klausel mit; das vervielfacht die Punkte aller Treffer einer Art gleich und
    lässt die Reihenfolge stehen (`test_filters_keep_the_ranking`)."""

    since: datetime | None = None  # einschließlich
    until: datetime | None = None  # ausschließlich
    author: UUID | None = None
    rudel: UUID | None = None
    by_date: bool = False

    @classmethod
    def of(cls, start: date | None = None, end: date | None = None, author: UUID | None = None,
           rudel: UUID | None = None, sort: str = "best") -> "Filters":
        if start and end and end < start:
            start, end = end, start

        def day(d: date) -> datetime:
            return datetime.combine(d, datetime.min.time(), BERLIN)

        return cls(day(start) if start else None, day(end + timedelta(days=1)) if end else None, author, rudel,
                   sort == "date")

    def params(self) -> dict:
        return {"since": self.since, "until": self.until, "author": self.author,
                "rudel": str(self.rudel) if self.rudel else None}


# Je Art (Tabelle als `x`): Zeitpunkt, Person und Gruppe eines Treffers. Termine zählen über ihre Einzeltermine,
# Kanäle und Themen über `rudel_id`, Termin-Chats, Fahrten und Dateien über die Zielgruppe ihres Besitzers.
_AT = {"message": "x.created_at", "news": "x.published_at", "ride": "x.depart_at", "file": "x.created_at"}
# ODER nur als ein Ausdruck (`IS TRUE`): sonst sucht ParadeDB je Zweig über alle Zeilen (Migration 0114)
_BY = {"event": "(x.created_by = :author OR x.responsible_ids @> jsonb_build_array(CAST(:author AS text))) IS TRUE",
       "message": "x.author_id = :author", "news": "x.author_id = :author", "ride": "x.driver_id = :author",
       "file": "x.created_by = :author"}
_IN = "jsonb_build_array(CAST(:rudel AS text))"
# Zielgruppe statt Anzeige-Kopie: rudel_ids nennt keine privaten Rudel (0045)
_GROUP = {"event": f"x.aud_rudel @> {_IN}", "news": f"x.aud_rudel @> {_IN}", "ride": f"x.aud_rudel @> {_IN}",
          "message": f"(x.rudel_id = CAST(:rudel AS uuid) OR x.aud_rudel @> {_IN}) IS TRUE",
          "file": f"(x.rudel_id = CAST(:rudel AS uuid) OR x.aud_rudel @> {_IN})"}


def _range(col: str, f: Filters) -> str:
    return (f" AND {col} >= :since" if f.since else "") + (f" AND {col} < :until" if f.until else "")


def _where(kind: str, f: Filters) -> str:
    """Bedingungen der Filter für eine Art, leer ohne Filter."""
    out = []
    if f.since or f.until:
        out.append(f"EXISTS (SELECT 1 FROM occurrence o WHERE o.event_id = x.id{_range('o.start_at', f)})"
                   if kind == "event" else _range(_AT[kind], f).removeprefix(" AND "))
    if f.author:
        out.append(_BY[kind])
    if f.rudel:
        # `rudel` steht unter RLS: Nach einer fremden privaten Gruppe filtern hieße, ihre Ziele zu bestätigen
        out.append(f"{_GROUP[kind]} AND EXISTS (SELECT 1 FROM rudel r WHERE r.id = CAST(:rudel AS uuid))")
    return "".join(f" AND {c}" for c in out)


def _order(col: str, f: Filters, score: str = "s DESC") -> str:
    """Nach Treffergüte oder (C) nach Zeitpunkt: erst Kommendes aufsteigend, dann Vergangenes absteigend."""
    return f"{col} < now(), CASE WHEN {col} >= now() THEN {col} END, {col} DESC" if f.by_date else score


def _event_join(f: Filters) -> str:
    """Sprungziel eines Events wie NEXT_OCCURRENCE, mit Zeitraum nur darin; sein Beginn ist der Zeitpunkt des
    Treffers."""
    return f"""LEFT JOIN LATERAL (
                 SELECT o.id, o.start_at FROM occurrence o WHERE o.event_id = x.id{_range("o.start_at", f)}
                 ORDER BY o.end_at < now(), CASE WHEN o.end_at >= now() THEN o.start_at END, o.start_at DESC
                 LIMIT 1) n ON true"""


# Je Art: Spalten und Quelle der Treffer. Volltext (`lex`) und Vektor (`sem`, Kandidaten aus cf_semantic_candidates in
# `c`) liefern dieselben Spalten, damit die Fusion Zeilen beider Listen gleich behandeln kann.
EVENT_COLS = "x.id, x.title, coalesce(x.description, '') AS d, n.id AS occ, n.start_at AS occ_at"
# Gemeldete, ausgeblendete oder entfernte Nachrichten nicht (wie die Suche auf dem Gerät und der Digest)
MESSAGE_FILTER = ("x.system_type IS NULL AND (x.expires_at IS NULL OR x.expires_at > now()) "
                  "AND x.moderation_state = 'none'")
RIDE_COLS = """x.id, x.occurrence_id, x.meeting_point, coalesce(x.note, '') AS note,
               coalesce(o.title_override, e.title) AS title, x.depart_at"""
RIDE_JOIN = "LEFT JOIN occurrence o ON o.id = x.occurrence_id LEFT JOIN event e ON e.id = o.event_id"


def _lexical(conn, groups: list[list[str]], mode: Mode, limit: int, on: dict[str, bool],
             f: Filters) -> dict[str, list]:
    stem = _stems(conn, {g[0] for g in groups}) if mode == "inside" else None
    m, words = matcher(groups, mode, stem)
    p = {"n": limit, **words, **f.params()}
    out: dict[str, list] = {k: [] for k in TYPES}
    # Die innere Abfrage sucht (mit Reserve für das, was außen wegfällt), die äußere ergänzt Sprungziele. Termine nach
    # Datum: Es zählt der Einzeltermin, den erst die äußere Abfrage kennt, deshalb dort mit großer Reserve.
    if on["event"]:
        out["event"] = conn.execute(text(f"""
            SELECT {EVENT_COLS}, x.s FROM (
              SELECT x.id, x.title, x.description, pdb.score(x.id) AS s FROM event x
              WHERE x.deleted_at IS NULL AND {m("x.title", "x.description")}{_where("event", f)}
              ORDER BY s DESC LIMIT :reserve) x
            {_event_join(f)}
            ORDER BY {_order("n.start_at", f, "x.s DESC")} LIMIT :n"""),
            p | {"reserve": 500 if f.by_date else limit}).all()
    # Systemnachrichten (body = Tage) und abgelaufene Nachrichten vor dem Löschjob (F-CHAT-09 AK5) nicht
    if on["message"]:
        out["message"] = conn.execute(text(f"""
            SELECT x.id, x.conversation_id, x.body, x.author_id, x.source_name, x.created_at, x.s FROM (
              SELECT x.id, x.conversation_id, x.body, x.author_id, x.source_name, x.created_at, x.system_type,
                     x.expires_at, x.moderation_state,
                     pdb.score(x.id) AS s
              FROM message x
              WHERE x.deleted_at IS NULL AND {m("x.body")}{_where("message", f)}
              ORDER BY {_order("x.created_at", f)} LIMIT :reserve) x
            WHERE {MESSAGE_FILTER}
            ORDER BY {_order("x.created_at", f, "x.s DESC")} LIMIT :n"""), p | {"reserve": limit * 5}).all()
    # Neuigkeiten (F-SRCH-01 AK2): Titel und Text; RLS lässt nur sichtbare durch (eigene Entwürfe eingeschlossen)
    if on["news"]:
        out["news"] = conn.execute(text(f"""
            SELECT x.id, x.title, x.body, x.author_id, x.published_at, pdb.score(x.id) AS s FROM news_post x
            WHERE {m("x.title", "x.body")}{_where("news", f)}
            ORDER BY {_order("x.published_at", f)} LIMIT :n"""), p).all()
    # Mitfahrten (F-SRCH-01 AK2): Treffpunkt und Hinweis; angezeigt mit dem Termin, abgesagte Fahrten nicht. Wer die
    # Fahrt sieht, sieht ihren Termin (Migration 0014); LEFT JOIN, damit eine Lücke den Treffer nicht verschluckt.
    if on["ride"]:
        out["ride"] = conn.execute(text(f"""
            SELECT {RIDE_COLS}, x.s FROM (
              SELECT x.id, x.occurrence_id, x.meeting_point, x.note, x.status, x.depart_at, pdb.score(x.id) AS s
              FROM ride x
              WHERE {m("x.meeting_point", "x.note")}{_where("ride", f)}
              ORDER BY {_order("x.depart_at", f)} LIMIT :reserve) x
            {RIDE_JOIN}
            WHERE x.status = 'active'
            ORDER BY {_order("x.depart_at", f, "x.s DESC")} LIMIT :n"""), p | {"reserve": limit * 3}).all()
    return out


def _semantic(conn, vec: list[float], limit: int, on: dict[str, bool], f: Filters) -> dict[str, list]:
    """Nächste Vektoren je Art; erst die Verbindung mit der Tabelle unter RLS entscheidet, was die Person sieht. Die
    Kandidatenzahl liegt deutlich über `limit`, weil Unsichtbares erst danach herausfällt. Abstände sagen bei e5 wenig
    für sich: Es zählt nur, was nahe am besten sichtbaren Treffer aller Arten liegt (sonst füllt Rauschen die Liste)."""
    p = {"v": embeddings.pg_vector(vec), "n": limit, "maxd": settings.embeddings.max_distance, **f.params()}
    cand = "cf_semantic_candidates('{kind}', CAST(:v AS vector), {k}) c"
    out: dict[str, list] = {k: [] for k in TYPES}
    if on["event"]:
        # Sprungziel erst nach dem Limit: sonst sucht die Abfrage den Einzeltermin für jeden der Kandidaten
        out["event"] = conn.execute(text(f"""
            SELECT {EVENT_COLS}, x.distance FROM (
              SELECT x.id, x.title, x.description, c.distance FROM
                {cand.format(kind="event", k=200)} JOIN event x ON x.id = c.id
              WHERE x.deleted_at IS NULL AND c.distance <= :maxd{_where("event", f)}
              ORDER BY c.distance LIMIT :n) x
            {_event_join(f)}
            ORDER BY x.distance"""), p).all()
    if on["message"]:
        out["message"] = conn.execute(text(f"""
            SELECT x.id, x.conversation_id, x.body, x.author_id, x.source_name, x.created_at, c.distance FROM
              {cand.format(kind="message", k=400)} JOIN message x ON x.id = c.id
            WHERE x.deleted_at IS NULL AND {MESSAGE_FILTER} AND c.distance <= :maxd{_where("message", f)}
            ORDER BY c.distance LIMIT :n"""), p).all()
    if on["news"]:
        out["news"] = conn.execute(text(f"""
            SELECT x.id, x.title, x.body, x.author_id, x.published_at, c.distance FROM
              {cand.format(kind="news", k=200)} JOIN news_post x ON x.id = c.id
            WHERE c.distance <= :maxd{_where("news", f)}
            ORDER BY c.distance LIMIT :n"""), p).all()
    if on["ride"]:
        out["ride"] = conn.execute(text(f"""
            SELECT {RIDE_COLS}, c.distance FROM
              {cand.format(kind="ride", k=200)} JOIN ride x ON x.id = c.id
            {RIDE_JOIN}
            WHERE x.status = 'active' AND c.distance <= :maxd{_where("ride", f)}
            ORDER BY c.distance LIMIT :n"""), p).all()
    best = min((rows[0].distance for rows in out.values() if rows), default=None)
    if best is not None:
        cut = best + settings.embeddings.margin
        out = {k: [r for r in rows if r.distance <= cut] for k, rows in out.items()}
    return out


def _semantic_tx(member_id, vec: list[float], limit: int, on: dict[str, bool], f: Filters) -> dict[str, list]:
    with tx(member_id) as conn:  # eigener RLS-Kontext derselben Person
        return _semantic(conn, vec, limit, on, f)


def _files(conn, plain: str, limit: int, f: Filters) -> list:
    """Dateien (F-SRCH-01 AK2): Name des Anhangs, dazu der Besitzer als Kontext und Sprungziel. Profil- und
    Gruppenbilder nicht; Strecken zählen zum Termin und kommen hier als GPX-Datei. Gesucht wird nach Wortteilen („plan“
    findet „Lageplan.png“), ohne BM25: Die RLS von `attachment` (ODER-Zweige je Besitzer) lässt keinen ParadeDB-Scan
    zu, und als reiner Filter war `|||` hier zehnmal langsamer als alle übrigen Abfragen zusammen."""
    like = ["%" + w.replace("_", "\\_") + "%" for w in plain.split()]
    return conn.execute(text(f"""
        SELECT x.id, x.name, x.kind, x.owner_type, x.conversation_id,
               CASE x.owner_type WHEN 'news_post' THEN x.owner_id END AS news_id,
               CASE x.owner_type WHEN 'occurrence' THEN x.owner_id
                    WHEN 'event' THEN {NEXT_OCCURRENCE.format(event="x.owner_id")} END AS occ,
               coalesce(e.title, coalesce(o.title_override, oe.title), n.title, m.body, '') AS ctx FROM (
          SELECT x.id, x.name, x.kind, x.owner_type, x.owner_id, x.conversation_id, x.created_at FROM attachment x
          WHERE x.name ILIKE ALL (CAST(:like AS text[])) AND x.owner_type NOT IN ('member', 'rudel'){_where("file", f)}
          ORDER BY x.created_at DESC LIMIT :n) x
        LEFT JOIN event e ON x.owner_type = 'event' AND e.id = x.owner_id
        LEFT JOIN occurrence o ON x.owner_type = 'occurrence' AND o.id = x.owner_id
        LEFT JOIN event oe ON oe.id = o.event_id
        LEFT JOIN news_post n ON x.owner_type = 'news_post' AND n.id = x.owner_id
        LEFT JOIN message m ON x.owner_type = 'message' AND m.id = x.owner_id
        ORDER BY x.created_at DESC"""), {"n": limit, "like": like, **f.params()}).all()


def _text(kind: str, r) -> tuple[str, str]:
    """Durchsuchter Text eines Treffers ohne Auszeichnung: Titel und Rest (bei Fahrten nur, worin gesucht wird)."""
    match kind:
        case "event":
            return r.title, to_plain(r.d)
        case "news":
            return r.title, to_plain(r.body)
        case "message":
            return "", to_plain(r.body, chat=True)
    return "", " · ".join(filter(None, [r.meeting_point, r.note]))


def _hit(kind: str, r, score: float, words: list[str]) -> Hit:
    if kind != "file":
        body = snippet(_text(kind, r)[1], words)
    match kind:
        case "event":
            return Hit(type="event", id=str(r.id), title=r.title, snippet=body, score=score,
                       occurrence_id=_id(r.occ), at=_iso(r.occ_at))
        case "news":
            return Hit(type="news", id=str(r.id), title=r.title, snippet=body, score=score,
                       news_id=str(r.id), author_id=_id(r.author_id), at=_iso(r.published_at))
        case "message":
            return Hit(type="message", id=str(r.id), title="Nachricht", score=score, snippet=body,
                       conversation_id=str(r.conversation_id), author_id=_id(r.author_id),
                       source_name=r.source_name, at=_iso(r.created_at))
        case "ride":
            return Hit(type="ride", id=str(r.id), title=r.title or "", snippet=body, score=score,
                       occurrence_id=str(r.occurrence_id), at=_iso(r.depart_at))
    ctx = to_plain(r.ctx, chat=True) if r.owner_type == "message" else r.ctx
    # Videos heißen überall nur „Video“ (in beiden Sprachen), gefunden werden sie über den Dateinamen
    title = "Video" if r.kind == "video" else r.name
    return Hit(type="file", id=str(r.id), title=title, snippet=ctx[:SNIPPET], score=score, kind=r.kind,
               occurrence_id=_id(r.occ), conversation_id=_id(r.conversation_id), news_id=_id(r.news_id))


def search(member_id, q: str, limit: int = 20, types: set[str] | None = None,
           embed: embeddings.Embed | None = None, filters: Filters | None = None) -> tuple[list[Hit], bool]:
    """Treffer je Art (höchstens `limit`) und ob die semantische Suche mitgesucht hat. `types` schränkt auf einzelne
    Arten ein (Filter der App, Tests); `embed` ersetzt den Dienst in Tests."""
    f = filters or Filters()
    want = set(TYPES) if not types else types & set(TYPES)
    terms = _terms(q)
    if len(terms) < 2:
        return [], False
    # Vektor der Anfrage vor der Transaktion: nie mit offener Verbindung auf HTTP warten
    available = embed is not None or settings.embeddings.enabled
    vec = embeddings.query_vector(q, embed) if embeddings.semantic_on(club_config.cached(), available) else None
    with tx(member_id) as conn:
        # pg_search braucht den Suchbegriff beim Planen als Konstante. psycopg bereitet Anweisungen ab der
        # fünften Ausführung serverseitig vor; ein generischer Plan hätte dort nur einen Parameter.
        conn.execute(text("SET LOCAL plan_cache_mode = force_custom_plan"))
        cfg = club_config.load(conn)
        plain = terms
        synonyms = club_config.synonyms(cfg)
        groups = alternatives(plain, synonyms)
        terms = expand(terms, synonyms)
        # Abgeschaltete Module suchen nicht mit (die App blendet sie aus); Anhänge ohne S3 sind immer aus
        mods = club_config.modules(cfg)
        on = {"event": "event" in want, "message": "message" in want, "news": mods["news"] and "news" in want,
              "ride": mods["rides"] and "ride" in want, "file": mods["attachments"] and "file" in want}
        sem_job = _SEMANTIC.submit(_semantic_tx, member_id, vec, limit, on, f) if vec is not None else None
        lex = _lexical(conn, groups, "exact", limit, on, f)
        files = _files(conn, plain, limit, f) if on["file"] else []
        exact = {r.id for rows in lex.values() for r in rows}
        # Wortteile ergänzen die genauen Treffer und stehen hinter ihnen: nur für Arten, in denen noch Platz ist (nach
        # Datum immer, dort zählt der Zeitpunkt). Nacheinander statt auf Vorrat daneben: Das hielt bei zehn
        # gleichzeitigen Suchen die Datenbank doppelt so lange auf und sparte einer einzelnen nichts.
        room = {k: v and (f.by_date or len(lex[k]) < limit) for k, v in on.items() if k != "file"} | {"file": False}
        if any(room.values()) and any(len(g[0]) >= INSIDE_MIN for g in groups):
            more = _lexical(conn, groups, "inside", limit, room, f)  # enthält auch die genauen Treffer
            lex = {k: rows + [r for r in more[k] if r.id not in exact] for k, rows in lex.items()}
        # Tippfehler zählen nur, wenn beides nichts findet (siehe `matcher`), und nur bei Wörtern, die sie zulassen
        typo = not files and not any(lex.values())
        if typo and any(_typos(w) for g in groups for w in g):
            lex = _lexical(conn, groups, "typo", limit, on, f)
        whys = _whys(conn, lex, groups)
    sem = sem_job.result() if sem_job is not None else {}
    wanted = terms.split()
    hits: list[Hit] = []
    for kind in ("event", "news", "message", "ride"):
        words, meanings = {r.id for r in lex[kind]}, {r.id for r in sem.get(kind, [])}
        # Volltext zuerst: bei gleichem Rang gewinnt sein Treffer
        scored = [(r, r.s) for r in lex[kind]] if vec is None else embeddings.fuse(lex[kind], sem[kind])
        found = []
        for r, s in scored:
            why = whys.get(r.id)
            h = _hit(kind, r, s, wanted + why.marks if why else wanted)
            if r.id in words:
                h.match = "both" if r.id in meanings else "word"
                h.inside = not typo and r.id not in exact
            else:
                h.match = "meaning"
            if why:
                h.marks, h.reason = why.marks, why.reason
            found.append(h)
        # Treffer mit dem Wort gehen vor: Wortteile und Bedeutung ergänzen, verdrängen aber keinen aus dem Limit
        hits += (_by_date(found) if f.by_date and vec is None else sorted(found, key=_rank))[:limit]
    # Dateien ohne Punkte (siehe _files); je Art höchstens `limit`, die App zeigt sie nach Art gruppiert
    hits += [_hit("file", r, 0.0, wanted) for r in files]
    return (_by_date(hits) if f.by_date else sorted(hits, key=_rank)), vec is not None


def _whys(conn, lex: dict[str, list], groups: list[list[str]]) -> dict[UUID, Why]:
    """Erklärung für Treffer, in denen ein Suchwort nicht am Wortanfang steht; die übrigen brauchen keine."""
    open_: dict[UUID, str] = {}
    for kind, rows in lex.items():
        for r in rows:
            body = " ".join(_text(kind, r))
            low = set(WORD.findall(body.lower()))
            if not all(any(t.startswith(g[0]) for t in low) for g in groups):
                open_[r.id] = body
    if not open_:
        return {}
    stem = _stems(conn, {t for b in open_.values() for t in WORD.findall(b.lower())} | {w for g in groups for w in g})
    return {i: explain(b, groups, stem) for i, b in open_.items()}


def _rank(h: Hit) -> tuple[bool, bool, float]:
    return h.match == "meaning", h.inside, -h.score


def _by_date(hits: list[Hit]) -> list[Hit]:
    """Nach Zeitpunkt (C): Kommendes aufsteigend, dann Vergangenes absteigend, ohne Zeitpunkt zuletzt."""
    now = _iso(datetime.now(UTC)) or ""
    coming = sorted((h for h in hits if h.at and h.at >= now), key=lambda h: h.at or "")
    past = sorted((h for h in hits if h.at and h.at < now), key=lambda h: h.at or "", reverse=True)
    return coming + past + [h for h in hits if not h.at]


# Höchstens so viele Treffer je Art; die App lädt in Schritten von 20 nach („Weitere laden“)
MAX_LIMIT = 100


@router.get("/search")
def get_search(p: CurrentPrincipal, q: str, limit: int = 20, types: str | None = None,
               start: Annotated[date | None, Query(alias="from")] = None,
               end: Annotated[date | None, Query(alias="to")] = None,
               author: UUID | None = None, rudel: UUID | None = None,
               sort: Literal["best", "date"] = "best") -> SearchOut:
    """`from`/`to` sind Kalendertage im Verein (beide eingeschlossen), `author` die Person, `rudel` die Gruppe."""
    app_limits.check("search", p.member_id)
    t0 = time.perf_counter()
    hits, semantic = search(p.member_id, q, min(limit, MAX_LIMIT), set(types.split(",")) if types else None,
                            filters=Filters.of(start, end, author, rudel, sort))
    terms = expand(_terms(q), club_config.synonyms(club_config.cached())).split() if hits else []
    return SearchOut(query=q, took_ms=round((time.perf_counter() - t0) * 1000, 1), hits=hits, semantic=semantic,
                     terms=terms)
