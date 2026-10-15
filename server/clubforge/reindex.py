"""Neuindizierung der Suche (F-ADM-08) im Worker statt im Command.

Das Command `search.reindex` schreibt nur den Auftrag ins Audit-Log (`search.reindex`). Der Worker sieht einen Auftrag,
der jünger ist als der zuletzt erledigte, baut die Suchindizes mit `REINDEX INDEX CONCURRENTLY` neu auf (ohne
Schreibsperre auf den Tabellen; Recht MAINTAIN aus 0023) und schreibt `search.reindexed` mit Dauer und dem Zeitpunkt des
erledigten Auftrags ins Audit-Log; was währenddessen kommt, läuft danach. Das Audit-Log ist damit zugleich Warteschlange
und Statusanzeige der Admin-Seite; ein Absturz verliert keinen Auftrag. Mehrere Worker teilen sich die Arbeit über eine
Advisory-Sperre.
"""

import logging
import time

from sqlalchemy import text

from . import audit
from .db import engine

log = logging.getLogger("clubforge.reindex")

LOCK = 0x5EA2C4  # Advisory-Sperre: höchstens ein Lauf gleichzeitig


def pending(conn):
    """Neuester offener Auftrag (actor_id, at) oder None."""
    return conn.execute(text("""
        SELECT r.actor_id, r.at FROM audit_log r
        WHERE r.action = 'search.reindex'
          AND r.at > coalesce((SELECT max((d.after ->> 'requested_at')::timestamptz) FROM audit_log d
                               WHERE d.action = 'search.reindexed'), '-infinity')
        ORDER BY r.at DESC LIMIT 1""")).first()


def indexes(conn) -> list[str]:
    return list(conn.execute(text("""SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
                                     AND indexdef ILIKE '% USING paradedb %' ORDER BY 1""")).scalars())


def reindex_once() -> bool:
    """Einen offenen Auftrag erledigen; True, wenn neu indiziert wurde. REINDEX CONCURRENTLY läuft nicht in einer
    Transaktion, deshalb eine eigene Verbindung im Autocommit."""
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        if not conn.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": LOCK}).scalar():
            return False
        try:
            job = pending(conn)
            if job is None:
                return False
            started, done = time.monotonic(), []
            for ix in indexes(conn):
                conn.execute(text(f'REINDEX INDEX CONCURRENTLY "{ix}"'))
                done.append(ix)
            ms = round((time.monotonic() - started) * 1000)
            audit.write(conn, job.actor_id, "search.reindexed", "search", None,
                        after={"indexes": done, "ms": ms, "requested_at": job.at})
            log.info("Suchindizes neu aufgebaut: %s (%d ms)", ", ".join(done), ms)
            return True
        finally:
            conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": LOCK})
