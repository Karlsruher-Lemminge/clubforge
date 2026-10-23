"""Semantische Suche (F-SRCH-02, SPEC-v2 § 6, A9): Vektoren rechnen und die Treffer mit der Volltextsuche verbinden.

Rechnen: Trigger stellen neue und geänderte Termine, Nachrichten, Neuigkeiten und Mitfahrten in `embedding_queue`
(Migration 0038). Der Worker holt in einem eigenen Faden (`loop`) einen Stapel, schließt die Transaktion, fragt den
Dienst (`POST /embed`, wie text-embeddings-inference) und schreibt die Vektoren in einer zweiten Transaktion. Was nicht
(mehr) in die Suche gehört, verliert seinen Vektor: gelöschte, selbstlöschende, System- und von der Moderation
entfernte bzw. geprüfte Nachrichten, abgesagte Fahrten. Stündlich holt `catch_up` nach, was fehlt (Daten aus der Zeit
ohne Dienst, anderes Modell), das Neueste zuerst; hat ein Durchlauf etwas vorgemerkt, folgt der nächste, sobald die
Schlange leer ist (bis nichts mehr fehlt). Ohne Dienst leert der Worker die Schlange nur.

Suchen: `query_vector` vor der Transaktion der Suche (kein Warten auf HTTP mit offener Verbindung); die Kandidaten
liefert `cf_semantic_candidates` ohne Rechte, die Suche verbindet sie unter RLS mit der Tabelle. Volltext- und
Vektorliste werden je Art über Reciprocal Rank Fusion zusammengeführt (die Punkte beider sind nicht vergleichbar).

multilingual-e5 erwartet „query: “ vor Suchanfragen und „passage: “ vor Inhalten.
"""

import logging
import sys
import time
from collections.abc import Callable, Sequence
from typing import Any

import httpx
from sqlalchemy import Connection, text

from .config import settings
from .db import engine

log = logging.getLogger(__name__)

KINDS = ("event", "message", "news", "ride")
TABLE = {"event": "event", "message": "message", "news": "news_post", "ride": "ride"}
QUERY, PASSAGE = "query: ", "passage: "
DIM = 384  # vector(384) in Migration 0038: multilingual-e5-small; ein anderes Modell braucht dieselbe Länge
BATCH = 32
BATCH_CHARS = 6000  # je Anfrage an den Dienst: kurze Nachrichten bis zu BATCH, lange Texte zu wenigen
BATCH_TIMEOUT_S = 120.0  # ein Stapel langer Texte braucht auf 2 vCPU Sekunden; die Suchanfrage hat `timeout_s`
MAX_CHARS = 2000  # das Modell liest ohnehin nur 512 Token
CATCH_UP_LIMIT = 5000
RRF_K = 60

# Was in die Suche gehört, mit dem Text für den Vektor; `{ids}` schränkt auf einen Stapel ein, sonst alle
ELIGIBLE = {
    "message": """SELECT t.id, t.body AS txt FROM message t
                  WHERE t.deleted_at IS NULL AND t.system_type IS NULL AND t.expires_at IS NULL
                    AND t.moderation_state = 'none' AND length(btrim(t.body)) >= 3{ids}""",
    "event": """SELECT t.id, concat_ws(E'\\n', t.title, t.location, t.description) AS txt FROM event t
                WHERE t.deleted_at IS NULL{ids}""",
    "news": """SELECT t.id, concat_ws(E'\\n', t.title, t.body) AS txt FROM news_post t
               WHERE length(btrim(t.title || t.body)) >= 3{ids}""",
    # Inhalt, kein Text der Oberfläche: „Mitfahrt“ bindet die Fahrt an Fragen wie „Wer fährt zum Langlauf?“
    "ride": """SELECT t.id, concat_ws(E'\\n', 'Mitfahrt zu ' || coalesce(o.title_override, e.title),
                                     t.meeting_point, t.note) AS txt
               FROM ride t JOIN occurrence o ON o.id = t.occurrence_id JOIN event e ON e.id = o.event_id
               WHERE t.status = 'active'{ids}""",
}

Embed = Callable[[list[str]], list[list[float]]]


class ServiceError(ValueError):
    """Antwort des Embedding-Dienstes passt nicht; landet nur im Log, nie bei Personen."""


def embed(texts: list[str], timeout: float | None = None) -> list[list[float]]:
    """Normierte Vektoren vom Dienst; wirft bei Fehlern (der Aufrufer entscheidet, ob es weitergeht)."""
    e = settings.embeddings
    r = httpx.post(f"{e.url}/embed", json={"inputs": texts, "normalize": True, "truncate": True},
                   timeout=timeout or e.timeout_s)
    r.raise_for_status()
    out = r.json()
    if not isinstance(out, list) or len(out) != len(texts):
        raise ServiceError("unerwartete Antwort des Embedding-Dienstes")
    if any(len(v) != DIM for v in out):
        raise ServiceError(f"Embedding-Dienst liefert Vektoren mit {len(out[0])} statt {DIM} Werten (anderes Modell?)")
    return out


def semantic_on(cfg: dict[str, dict], available: bool | None = None) -> bool:
    """Dienst eingerichtet (bzw. `available`) und vom Verein nicht abgeschaltet (Verwaltung › Suche,
    `search.semantic`)."""
    on = settings.embeddings.enabled if available is None else available
    return on and (cfg.get("search") or {}).get("semantic") is not False


def query_vector(q: str, fn: Embed | None = None) -> list[float] | None:
    """Vektor der Suchanfrage; ohne Dienst oder bei einem Fehler None (dann sucht nur der Volltext)."""
    try:
        return (fn or embed)([QUERY + q[:MAX_CHARS]])[0]
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        log.warning("Semantische Suche nicht verfügbar: %s", e)
        return None


def pg_vector(v: Sequence[float]) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v) + "]"


def fuse(*ranked: Sequence[Any], key: Callable[[Any], Any] = lambda r: r.id) -> list[tuple[Any, float]]:
    """Reciprocal Rank Fusion: je Liste 1/(k + Rang); die erste Zeile zu einem Schlüssel gewinnt (Volltext vor Vektor,
    damit Ausschnitt und Sprungziel aus der Volltextsuche kommen)."""
    score: dict[Any, float] = {}
    row: dict[Any, Any] = {}
    for rows in ranked:
        for rank, r in enumerate(rows):
            k = key(r)
            score[k] = score.get(k, 0.0) + 1.0 / (RRF_K + rank + 1)
            row.setdefault(k, r)
    return sorted(((row[k], s) for k, s in score.items()), key=lambda x: -x[1])


# ---------------------------------------------------------------- Worker


def _parts(passages: list[str], budget: int = BATCH_CHARS) -> list[list[str]]:
    """Anfragen nach Zeichen statt nach Anzahl bündeln: Das Modell füllt jeden Text auf den längsten im Stapel auf, ein
    langer Text machte sonst 32 kurze so teuer wie 32 lange (gemessen 28 s statt unter einer Sekunde)."""
    parts: list[list[str]] = []
    cur: list[str] = []
    size = 0
    for p in passages:
        if cur and size + len(p) > budget:
            parts.append(cur)
            cur, size = [], 0
        cur.append(p)
        size += len(p)
    return parts + [cur] if cur else parts


def process_once(fn: Embed | None = None, limit: int = BATCH, ids: Sequence[Any] | None = None) -> int:
    """Einen Stapel der Schlange abarbeiten; liefert die Zahl erledigter Einträge. `ids` nimmt nur diese Zeilen
    (Tests, gezieltes Nachrechnen)."""
    model = settings.embeddings.model
    with engine.begin() as conn:
        only = " WHERE id = ANY(:ids)" if ids is not None else ""
        # Neuestes zuerst: Frisch Geschriebenes wartet nicht hinter einem Nachholdurchlauf von Tausenden Einträgen
        queued = conn.execute(text(f"""SELECT kind, id, queued_at FROM embedding_queue{only}
                                       ORDER BY queued_at DESC LIMIT :n"""),
                              {"n": limit, "ids": list(ids or [])}).all()
        if not queued:
            return 0
        texts: dict[tuple[str, Any], str] = {}
        for kind in KINDS:
            ids = [q.id for q in queued if q.kind == kind]
            if ids:
                sql = ELIGIBLE[kind].format(ids=" AND t.id = ANY(:ids)")
                texts |= {(kind, r.id): r.txt for r in conn.execute(text(sql), {"ids": ids})}
    keys = sorted(texts, key=lambda k: len(texts[k]))  # ähnlich lange Texte zusammen
    vectors: list[list[float]] = []
    for part in _parts([PASSAGE + texts[k][:MAX_CHARS] for k in keys]):
        vectors += fn(part) if fn else embed(part, BATCH_TIMEOUT_S)
    with engine.begin() as conn:
        for (kind, i), vec in zip(keys, vectors, strict=True):
            conn.execute(text(f"""INSERT INTO {kind}_vector (id, vec, model) VALUES (:i, CAST(:v AS vector), :m)
                                  ON CONFLICT (id) DO UPDATE SET vec = EXCLUDED.vec, model = EXCLUDED.model,
                                                                 updated_at = now()"""),
                         {"i": i, "v": pg_vector(vec), "m": model})
        for kind in KINDS:
            gone = [q.id for q in queued if q.kind == kind and (kind, q.id) not in texts]
            if gone:
                conn.execute(text(f"DELETE FROM {kind}_vector WHERE id = ANY(:ids)"), {"ids": gone})
        # Nur, was seit dem Lesen nicht erneut vorgemerkt wurde (eine Änderung währenddessen rechnet neu)
        for q in queued:
            conn.execute(text("DELETE FROM embedding_queue WHERE kind = :k AND id = :i AND queued_at = :t"),
                         {"k": q.kind, "i": q.id, "t": q.queued_at})
    return len(queued)


def _missing(kind: str) -> str:
    """Was in die Suche gehört, aber keinen Vektor des aktuellen Modells (`:m`) hat."""
    return ELIGIBLE[kind].format(ids=f""" AND NOT EXISTS (SELECT 1 FROM {kind}_vector v
                                                          WHERE v.id = t.id AND v.model = :m)""")


def catch_up(conn: Connection, limit: int = CATCH_UP_LIMIT) -> int:
    """Fehlende Vektoren vormerken, je Art höchstens `limit`."""
    n = 0
    for kind in KINDS:
        n += conn.execute(text(f"""INSERT INTO embedding_queue (kind, id)
                                   SELECT :k, x.id FROM ({_missing(kind)} ORDER BY t.id DESC LIMIT :n) x
                                   ON CONFLICT DO NOTHING"""),
                          {"k": kind, "m": settings.embeddings.model, "n": limit}).rowcount
    return n


def loop(stop: Callable[[], bool]) -> None:
    """Eigener Faden im Worker: der Dienst kann langsam oder weg sein, ohne Benachrichtigungen aufzuhalten."""
    last_hourly = 0.0
    # Letzter Nachholdurchlauf hat etwas vorgemerkt: weiter, sobald die Schlange leer ist. Nicht „Durchlauf voll“: was
    # noch in der Schlange stand (Neustart mitten im Abarbeiten), zählt `catch_up` nicht mit.
    backlog = False
    idle = True
    while not stop():
        pause = 5.0
        try:
            hourly = time.time() - last_hourly > 3600
            if not settings.embeddings.enabled:
                if hourly:  # ohne Dienst wächst die Schlange sonst mit jeder Nachricht
                    with engine.begin() as conn:
                        conn.execute(text("DELETE FROM embedding_queue"))
                    last_hourly = time.time()
                pause = 60.0
            else:
                if hourly or (backlog and idle):
                    with engine.begin() as conn:
                        if n := catch_up(conn):
                            log.info("%d Einträge für die semantische Suche vorgemerkt", n)
                    backlog = n > 0
                    last_hourly = time.time()
                idle = not process_once()
                if not idle:
                    pause = 0.1
        except httpx.HTTPError as e:
            log.warning("Embedding-Dienst nicht erreichbar: %s", e)
            pause = 60.0
        except Exception:
            log.exception("Fehler bei den Vektoren der semantischen Suche")
            pause = 30.0
        time.sleep(pause)


def check() -> int:
    """Für `deploy/check.sh`: 0 = Dienst rechnet, 1 = Fehler, 2 = nicht eingerichtet. Nennt, was noch ohne Vektor ist
    (nach dem Einrichten rechnet der Worker den Bestand nach und nach)."""
    if not settings.embeddings.enabled:
        print("nicht eingerichtet (CF_EMBEDDINGS_URL leer)")
        return 2
    try:
        embed([QUERY + "Probe"])
    except (httpx.HTTPError, ValueError) as e:
        print(f"Embedding-Dienst unter {settings.embeddings.url}: {e}")
        return 1
    with engine.connect() as conn:
        missing = sum(conn.execute(text(f"SELECT count(*) FROM ({_missing(k)}) x"),
                                   {"m": settings.embeddings.model}).scalar() for k in KINDS)
    print(f"Dienst rechnet ({settings.embeddings.model}), {missing} Einträge noch ohne Vektor")
    return 0


def purge() -> int:
    """Alle Vektoren und die Schlange löschen (`deploy/embeddings.sh --remove`); nur ohne Dienst, sonst rechnet der
    Worker gleich wieder nach."""
    if settings.embeddings.enabled:
        print("Dienst ist noch eingetragen (CF_EMBEDDINGS_URL): erst abschalten")
        return 1
    with engine.begin() as conn:
        n = sum(conn.execute(text(f"DELETE FROM {k}_vector")).rowcount for k in KINDS)
        conn.execute(text("DELETE FROM embedding_queue"))
    print(f"{n} Vektoren gelöscht")
    return 0


if __name__ == "__main__":
    commands = {"check": check, "purge": purge}
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        raise SystemExit("Aufruf: python -m clubforge.embeddings check|purge")
    raise SystemExit(commands[sys.argv[1]]())
