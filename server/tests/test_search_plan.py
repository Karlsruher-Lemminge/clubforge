"""Ausführungsplan der Nachrichtensuche: Kein Filter darf ParadeDB durch den ganzen Index schicken (Migration 0114)."""

import re

import pytest
from sqlalchemy import event, text

from clubforge import search as s

from .conftest import PERSONAS

GROUP = "SELECT r.id FROM rudel r JOIN rudel_membership m ON m.rudel_id = r.id WHERE m.member_id = :m LIMIT 1"


@pytest.mark.parametrize("mode", ["exact", "inside", "typo"])
@pytest.mark.parametrize("by", [None, "group", "author"])
def test_no_filter_scans_every_document(api_engine, by, mode):
    """Ein ODER über Spalten außerhalb des Index wird zu Teilabfragen über „all“: Jede liest alle Nachrichten, egal wie
    selten das Suchwort ist (100.000 Nachrichten: 60 statt 10 ms). Als ein Ausdruck prüft es nur die Fundstellen."""
    mia = PERSONAS["mia"]
    seen: list[tuple] = []

    def note(conn, cursor, statement, parameters, context, executemany):
        if "FROM message x" in statement and "EXPLAIN" not in statement:
            seen.append((statement, parameters))

    with api_engine.begin() as conn:
        conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(mia)})
        conn.execute(text("SET LOCAL plan_cache_mode = force_custom_plan"))
        f = s.Filters(rudel=conn.execute(text(GROUP), {"m": mia}).scalar_one() if by == "group" else None,
                      author=mia if by == "author" else None)
        event.listen(conn, "before_cursor_execute", note)
        s._lexical(conn, [["trainings"]], mode, 20, {k: k == "message" for k in s.TYPES}, f)
        [(statement, parameters)] = seen
        plan = "\n".join(r[0] for r in conn.exec_driver_sql("EXPLAIN " + statement, parameters))
    assert "Tantivy Query" in plan
    assert not re.search(r'"indexed_query":\s*"all"', plan), plan
