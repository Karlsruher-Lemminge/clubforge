"""Server-Suche mit pg_search (SPEC-v2 § 6). Berechtigungen per RLS: die Abfrage läuft im Kontext des
suchenden Mitglieds, unsichtbare Zeilen fallen heraus, ohne eigenen Filter."""

import re
import time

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


def search(member_id, q: str, limit: int = 20) -> list[Hit]:
    terms = _terms(q)
    if len(terms) < 2:
        return []
    # Tippfehler-Toleranz je nach Wortlänge, Präfix für das Weitertippen (F-SRCH-01 AK2/AK3)
    distance = 1 if len(terms) < 6 else 2
    with tx(member_id) as conn:
        # pg_search braucht den Suchbegriff beim Planen als Konstante. psycopg bereitet Anweisungen ab der
        # fünften Ausführung serverseitig vor; ein generischer Plan hätte dort nur einen Parameter.
        conn.execute(text("SET LOCAL plan_cache_mode = force_custom_plan"))
        terms = expand(terms, club_config.synonyms(club_config.load(conn)))
        # expliziter text-Cast: bei vorbereiteten Anweisungen ist der Parametertyp sonst unbestimmt
        fuzzy = f"CAST(CAST(:q AS text) AS pdb.fuzzy({distance}, t))"
        events = conn.execute(
            text(f"""SELECT id, title, coalesce(description, '') AS d, pdb.score(id) AS s FROM event
                     WHERE deleted_at IS NULL AND (title ||| {fuzzy} OR description ||| {fuzzy})
                     ORDER BY s DESC LIMIT :n"""),
            {"q": terms, "n": limit},
        ).all()
        # Weitere Filter in derselben Abfrage verdoppeln die Punkte (pg_search wertet jeden Filter mit) und drängten die
        # Termine aus den Treffern. Deshalb sucht die innere Abfrage unverändert (mit Reserve) und die äußere filtert:
        # Systemnachrichten (body = Tage) und abgelaufene Nachrichten vor dem Löschjob (F-CHAT-09 AK5).
        msgs = conn.execute(
            text(f"""SELECT id, body, s FROM (
                         SELECT id, body, system_type, expires_at, pdb.score(id) AS s FROM message
                         WHERE deleted_at IS NULL AND body ||| {fuzzy}
                         ORDER BY s DESC LIMIT :reserve) x
                     WHERE system_type IS NULL AND (expires_at IS NULL OR expires_at > now())
                     ORDER BY s DESC LIMIT :n"""),
            {"q": terms, "n": limit, "reserve": limit * 5},
        ).all()
        # Neuigkeiten (F-SRCH-01 AK2): Titel und Text; RLS lässt nur sichtbare durch (eigene Entwürfe eingeschlossen)
        news = conn.execute(
            text(f"""SELECT id, title, body, pdb.score(id) AS s FROM news_post
                     WHERE title ||| {fuzzy} OR body ||| {fuzzy}
                     ORDER BY s DESC LIMIT :n"""),
            {"q": terms, "n": limit},
        ).all()
    hits = [Hit(type="event", id=str(r.id), title=r.title, snippet=r.d[:160], score=r.s) for r in events]
    hits += [Hit(type="news", id=str(r.id), title=r.title, snippet=r.body[:160], score=r.s) for r in news]
    hits += [Hit(type="message", id=str(r.id), title="Nachricht", snippet=r.body[:160], score=r.s) for r in msgs]
    return sorted(hits, key=lambda h: -h.score)[:limit]


@router.get("/search")
def get_search(p: CurrentPrincipal, q: str, limit: int = 20) -> SearchOut:
    t0 = time.perf_counter()
    hits = search(p.member_id, q, min(limit, 50))
    return SearchOut(query=q, took_ms=round((time.perf_counter() - t0) * 1000, 1), hits=hits)
