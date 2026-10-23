"""Server-Suche mit pg_search (SPEC-v2 § 6). Berechtigungen per RLS: die Abfrage läuft im Kontext des
suchenden Mitglieds, unsichtbare Zeilen fallen heraus, ohne eigenen Filter."""

import re
import time
from datetime import UTC

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text

from . import club_config
from .auth import CurrentPrincipal
from .db import tx

router = APIRouter(prefix="/api/v1")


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
    kind: str | None = None  # Dateien: image, file, gpx
    at: str | None = None  # Mitfahrten: Abfahrt (ISO)


class SearchOut(BaseModel):
    query: str
    took_ms: float
    hits: list[Hit]


def _terms(q: str) -> str:
    return " ".join(re.findall(r"[\wäöüß]+", q.lower()))[:200]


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


def _iso(t) -> str:
    """Wie im Sync: UTC mit Millisekunden und Z."""
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


TYPES = ("event", "message", "news", "ride", "file")


def search(member_id, q: str, limit: int = 20, types: set[str] | None = None) -> list[Hit]:
    """`types` schränkt auf einzelne Arten ein (Filter der App, Tests); ohne Angabe alle."""
    want = set(TYPES) if not types else types & set(TYPES)
    terms = _terms(q)
    if len(terms) < 2:
        return []
    # Tippfehler-Toleranz je nach Wortlänge, Präfix für das Weitertippen (F-SRCH-01 AK2/AK3)
    distance = 1 if len(terms) < 6 else 2
    with tx(member_id) as conn:
        # pg_search braucht den Suchbegriff beim Planen als Konstante. psycopg bereitet Anweisungen ab der
        # fünften Ausführung serverseitig vor; ein generischer Plan hätte dort nur einen Parameter.
        conn.execute(text("SET LOCAL plan_cache_mode = force_custom_plan"))
        cfg = club_config.load(conn)
        plain = terms
        terms = expand(terms, club_config.synonyms(cfg))
        # expliziter text-Cast: bei vorbereiteten Anweisungen ist der Parametertyp sonst unbestimmt
        fuzzy = f"CAST(CAST(:q AS text) AS pdb.fuzzy({distance}, t))"
        # Abgeschaltete Module suchen nicht mit (die App blendet sie aus); Anhänge ohne S3 sind immer aus
        mods = club_config.modules(cfg)
        on = {"event": "event" in want, "message": "message" in want, "news": mods["news"] and "news" in want,
              "ride": mods["rides"] and "ride" in want, "file": mods["attachments"] and "file" in want}
        # Das Sprungziel kommt in der äußeren Abfrage dazu, damit die innere nur sucht (siehe Nachrichten)
        events = conn.execute(
            text(f"""SELECT x.*, {NEXT_OCCURRENCE.format(event="x.id")} AS occ FROM (
                         SELECT id, title, coalesce(description, '') AS d, pdb.score(id) AS s FROM event
                         WHERE deleted_at IS NULL AND (title ||| {fuzzy} OR description ||| {fuzzy})
                         ORDER BY s DESC LIMIT :n) x
                     ORDER BY s DESC"""),
            {"q": terms, "n": limit},
        ).all() if on["event"] else []
        # Weitere Filter in derselben Abfrage verdoppeln die Punkte (pg_search wertet jeden Filter mit) und drängten die
        # Termine aus den Treffern. Deshalb sucht die innere Abfrage unverändert (mit Reserve) und die äußere filtert:
        # Systemnachrichten (body = Tage) und abgelaufene Nachrichten vor dem Löschjob (F-CHAT-09 AK5).
        msgs = conn.execute(
            text(f"""SELECT id, conversation_id, body, s FROM (
                         SELECT id, conversation_id, body, system_type, expires_at, pdb.score(id) AS s FROM message
                         WHERE deleted_at IS NULL AND body ||| {fuzzy}
                         ORDER BY s DESC LIMIT :reserve) x
                     WHERE system_type IS NULL AND (expires_at IS NULL OR expires_at > now())
                     ORDER BY s DESC LIMIT :n"""),
            {"q": terms, "n": limit, "reserve": limit * 5},
        ).all() if on["message"] else []
        # Neuigkeiten (F-SRCH-01 AK2): Titel und Text; RLS lässt nur sichtbare durch (eigene Entwürfe eingeschlossen)
        news = conn.execute(
            text(f"""SELECT id, title, body, pdb.score(id) AS s FROM news_post
                     WHERE title ||| {fuzzy} OR body ||| {fuzzy}
                     ORDER BY s DESC LIMIT :n"""),
            {"q": terms, "n": limit},
        ).all() if on["news"] else []
        # Mitfahrten (F-SRCH-01 AK2): Treffpunkt und Hinweis; angezeigt mit dem Termin, abgesagte Fahrten nicht. Wer die
        # Fahrt sieht, sieht ihren Termin (Migration 0014); LEFT JOIN, damit eine Lücke den Treffer nicht verschluckt.
        rides = conn.execute(
            text(f"""SELECT x.id, x.occurrence_id, x.meeting_point, coalesce(x.note, '') AS note, x.s,
                            coalesce(o.title_override, e.title) AS title, x.depart_at FROM (
                         SELECT id, occurrence_id, meeting_point, note, status, depart_at, pdb.score(id) AS s FROM ride
                         WHERE meeting_point ||| {fuzzy} OR note ||| {fuzzy}
                         ORDER BY s DESC LIMIT :reserve) x
                     LEFT JOIN occurrence o ON o.id = x.occurrence_id
                     LEFT JOIN event e ON e.id = o.event_id
                     WHERE x.status = 'active'
                     ORDER BY x.s DESC LIMIT :n"""),
            {"q": terms, "n": limit, "reserve": limit * 3},
        ).all() if on["ride"] else []
        # Dateien (F-SRCH-01 AK2): Name des Anhangs, dazu der Besitzer als Kontext und Sprungziel. Profilbilder nicht;
        # Strecken zählen zum Termin und kommen hier als GPX-Datei. Gesucht wird nach Wortteilen („plan“ findet
        # „Lageplan.png“), ohne BM25: Die RLS von `attachment` (ODER-Zweige je Besitzer) lässt keinen ParadeDB-Scan zu,
        # und als reiner Filter war `|||` hier zehnmal langsamer als alle übrigen Abfragen zusammen.
        like = ["%" + w.replace("_", "\\_") + "%" for w in plain.split()]
        files = conn.execute(
            text(f"""SELECT x.id, x.name, x.kind, x.owner_type, 0.0 AS s, x.conversation_id,
                            CASE x.owner_type WHEN 'news_post' THEN x.owner_id END AS news_id,
                            CASE x.owner_type WHEN 'occurrence' THEN x.owner_id
                                 WHEN 'event' THEN {NEXT_OCCURRENCE.format(event="x.owner_id")} END AS occ,
                            coalesce(e.title, coalesce(o.title_override, oe.title), n.title, m.body, '') AS ctx FROM (
                         SELECT id, name, kind, owner_type, owner_id, conversation_id, created_at FROM attachment
                         WHERE name ILIKE ALL (CAST(:like AS text[])) AND owner_type <> 'member'
                         ORDER BY created_at DESC LIMIT :n) x
                     LEFT JOIN event e ON x.owner_type = 'event' AND e.id = x.owner_id
                     LEFT JOIN occurrence o ON x.owner_type = 'occurrence' AND o.id = x.owner_id
                     LEFT JOIN event oe ON oe.id = o.event_id
                     LEFT JOIN news_post n ON x.owner_type = 'news_post' AND n.id = x.owner_id
                     LEFT JOIN message m ON x.owner_type = 'message' AND m.id = x.owner_id
                     ORDER BY x.created_at DESC"""),
            {"n": limit, "like": like},
        ).all() if on["file"] else []
    hits = [Hit(type="event", id=str(r.id), title=r.title, snippet=r.d[:160], score=r.s, occurrence_id=_id(r.occ))
            for r in events]
    hits += [Hit(type="news", id=str(r.id), title=r.title, snippet=r.body[:160], score=r.s, news_id=str(r.id))
             for r in news]
    hits += [Hit(type="message", id=str(r.id), title="Nachricht", snippet=r.body[:160], score=r.s,
                 conversation_id=str(r.conversation_id)) for r in msgs]
    hits += [Hit(type="ride", id=str(r.id), title=r.title or "", snippet=" · ".join(filter(None, [r.meeting_point,
                 r.note]))[:160], score=r.s, occurrence_id=str(r.occurrence_id), at=_iso(r.depart_at)) for r in rides]
    hits += [Hit(type="file", id=str(r.id), title=r.name, snippet=r.ctx[:160], score=r.s, kind=r.kind,
                 occurrence_id=_id(r.occ), conversation_id=_id(r.conversation_id), news_id=_id(r.news_id))
             for r in files]
    # Je Art höchstens `limit` Treffer: Die App zeigt sie nach Art gruppiert, und die Punkte verschiedener Tabellen
    # (Dateien ganz ohne) sind nicht vergleichbar
    return sorted(hits, key=lambda h: -h.score)


@router.get("/search")
def get_search(p: CurrentPrincipal, q: str, limit: int = 20, types: str | None = None) -> SearchOut:
    t0 = time.perf_counter()
    hits = search(p.member_id, q, min(limit, 50), set(types.split(",")) if types else None)
    return SearchOut(query=q, took_ms=round((time.perf_counter() - t0) * 1000, 1), hits=hits)
