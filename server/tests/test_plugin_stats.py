"""Statistik für Plugins (`plugins/stats.py`, Migration 0085). Die Rechnung und ihre Grenzen ohne Datenbank, danach wer
sie sieht und was die Funktionen liefern."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.plugins import stats

from .conftest import PERSONAS
from .test_plugin_bridge import api as api
from .test_plugin_bridge import code
from .test_plugin_bridge import web as web
from .test_plugins_registry import _clean as _clean
from .test_plugins_registry import ctx as ctx
from .test_plugins_registry import example, insert, one
from .test_plugins_registry import slug as slug

ADA, TOM, MIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole"))
SCHWIMMEN = stable("rudel", "schwimmen")
NOW = datetime(2026, 12, 10, tzinfo=UTC)
A, B = uuid7(), uuid7()


# ---------------------------------------------------------------- Rechnung


def occ(event: UUID, year: int, month: int, day: int = 10, **kw) -> NS:
    return NS(**{"id": uuid7(), "event_id": event, "title": "A" if event == A else "B", "rudel_ids": [],
                 "start_at": datetime(year, month, day, 17, tzinfo=UTC), "cancelled": False, "capacity": None,
                 "taken": False, "present": 0, "absent": 0, **kw})


def who(o: NS, people, status: str | None = "going", **kw) -> list[NS]:
    return [NS(**{"occurrence_id": o.id, "person": p, "status": status, "present": None, "going_at": None,
                  "declined_at": None, "was_going": False, **kw}) for p in people]


def run(facts: list[tuple[NS, list[NS]]], period: str = "month", attendance: bool = True, now: datetime = NOW):
    return stats.evaluate([o for o, _ in facts], [p for _, ps in facts for p in ps], period, attendance, now)


def simple(event: UUID, month: int, people) -> tuple[NS, list[NS]]:
    o = occ(event, 2026, month)
    return o, who(o, people)


def test_unter_fuenf_personen_fehlt_der_wert():
    rows, totals = run([simple(A, 10, range(4)), simple(B, 10, range(5))])
    assert [(r["title"], r["going"], r["people"]) for r in rows] == [("A", None, None), ("B", 5, 5)]
    assert totals[0]["going"] == 5 and totals[0]["occurrences"] == 2 and totals[0]["omitted"] == 1
    # viele Zusagen derselben vier Personen helfen nicht
    many = [occ(A, 2026, 10, d) for d in range(1, 9)]
    rows, _ = run([(o, who(o, range(4))) for o in many])
    assert rows[0]["going"] is None and rows[0]["occurrences"] == 8
    rows, _ = run([(occ(A, 2026, 10), [])])
    assert rows[0]["going"] is None  # auch „niemand“ steht nicht da


def test_quartal_und_jahr_verraten_den_verdeckten_monat_nicht():
    facts = [simple(A, 7, range(8)), simple(A, 8, range(3)), simple(A, 9, range(6))]
    assert run(facts, "quarter")[0][0]["going"] == 14 == run(facts, "year")[0][0]["going"]
    assert sum(r["going"] or 0 for r in run(facts)[0]) == 14
    assert run(facts, "quarter")[1][0]["going"] == 14 and run(facts, "quarter")[1][0]["omitted"] == 1


def test_eine_person_nur_in_einem_monat_faellt_nicht_auf():
    base = [simple(A, 7, range(11)), simple(A, 8, range(11))]
    more = [simple(A, 7, range(11)), simple(A, 8, range(12))]
    assert run(base, "quarter")[0][0]["people"] == run(more, "quarter")[0][0]["people"] == 10


def test_summe_minus_zeilen_ergibt_die_verdeckte_serie_nicht():
    rows, totals = run([simple(A, 10, range(4)), simple(B, 10, range(20, 27))])
    assert totals[0]["going"] == sum(r["going"] or 0 for r in rows) == 7 and totals[0]["people"] == 5


def test_quoten_in_zehnern_und_nur_mit_genug_personen_auf_beiden_seiten():
    o = occ(A, 2026, 10, capacity=30)
    rows, _ = run([(o, who(o, range(17)) + who(o, range(20, 24), "declined"))])
    assert rows[0]["decline_rate"] is None and rows[0]["occupancy"] == 60
    rows, _ = run([(o, who(o, range(17)) + who(o, range(20, 26), "declined"))])
    assert rows[0]["decline_rate"] == 30
    o = occ(A, 2026, 10)
    came = who(o, range(12), present=True)
    assert run([(o, came + who(o, range(20, 23), present=False))])[0][0]["attendance_rate"] is None
    row = run([(o, came + who(o, range(20, 26), present=False))])[0][0]
    assert (row["attended"], row["attendance_rate"], row["occupancy"]) == (12, 70, None)
    row = run([(o, came)], attendance=False)[0][0]
    assert row["attended"] is None


def test_anwesenheit_ohne_namen_zaehlt_mit():
    o = occ(A, 2026, 10, taken=True, present=9, absent=6)
    row = run([(o, who(o, [1, 2], None, present=True))])[0][0]
    assert row["attended"] == 11 and row["attendance_rate"] == 60 and row["going"] is None


def test_vorlauf_und_spaete_absagen():
    o = occ(A, 2026, 10)
    ahead = [timedelta(days=d, hours=1) for d in (1, 2, 3, 9, 20)]
    going = [p for i, d in enumerate(ahead) for p in who(o, [i], going_at=o.start_at - d)]
    late = who(o, range(10, 15), "declined", declined_at=o.start_at - timedelta(hours=3), was_going=True)
    never = who(o, range(20, 23), "declined", declined_at=o.start_at - timedelta(hours=3))
    row = run([(o, going + late + never)])[0][0]
    assert (row["lead_going"], row["lead_declined"], row["declined_late"]) == (3, 0, 5)
    assert run([(o, going + late[:4] + never)])[0][0]["declined_late"] is None


def test_abgesagt_monatsgrenze_und_frist():
    gone = occ(A, 2026, 10, cancelled=True)
    # 31.10. 23:30 UTC ist in Berlin schon November
    edge = occ(A, 2026, 10, start_at=datetime(2026, 10, 31, 23, 30, tzinfo=UTC))
    rows, _ = run([(gone, []), (edge, who(edge, range(5)))])
    assert [(r["period"], r["occurrences"], r["cancelled"]) for r in rows] == [("2026-10", 0, 1), ("2026-11", 1, 0)]
    old = occ(A, 2024, 11)
    rows, totals = run([(old, who(old, range(9)))])
    assert rows[0]["going"] is None and rows[0]["occurrences"] == 1 and totals[0]["omitted"] == 0


@pytest.mark.parametrize("period, a, b, code_", [
    ("month", "2026-12", "2026-12", "period_open"), ("quarter", "2026-Q4", "2026-Q4", "period_open"),
    ("year", "2026", "2026", "period_open"), ("month", "2026-Q1", "2026-Q1", "invalid_query"),
    ("quarter", "2026-01", "2026-01", "invalid_query"), ("year", "2026-01", "2026", "invalid_query"),
    ("month", "2026-13", "2026-13", "invalid_query"), ("month", "2026-10", "2026-09", "invalid_query"),
    ("month", "2023-01", "2026-01", "invalid_query"), ("year", "0000", "0000", "invalid_query")])
def test_zeitraum(period, a, b, code_):
    with pytest.raises(Problem) as e:
        start, end = stats.span(period, a, b, NOW)
        stats._start(start), stats._start(end)
    assert (e.value.status, e.value.code) == (422, code_)


def test_abgeschlossen_erst_nach_mitternacht_im_verein():
    end = datetime(2026, 11, 30, 23, tzinfo=UTC)  # Mitternacht in Berlin
    assert stats.span("month", "2026-11", "2026-11", end) == (2026 * 12 + 10, 2026 * 12 + 11)
    with pytest.raises(Problem):
        stats.span("month", "2026-11", "2026-11", end - timedelta(seconds=1))


# ---------------------------------------------------------------- Rechte und Datenbank


START = datetime(2025, 3, 11, 17, tzinfo=UTC)
WHEN = datetime(2025, 12, 1, tzinfo=UTC)
MARCH = {"period": "month", "from": "2025-03", "to": "2025-03"}


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    doc = example("auslagen", slug)
    doc["scopes"] = ["stats:read"]
    doc["optional_scopes"] = ["stats:pseudonymous"]
    doc["stats"], doc["webhooks"] = {"visible_to": ["kasse"]}, []
    return insert(owner, doc, ["stats:read", "stats:pseudonymous"], roles=(("kasse", None, TOM),))[0]


@pytest.fixture
def series(owner):
    """Ein Termin im März 2025 mit sieben Mitgliedern, der Verlauf ihrer Antworten dazu"""
    made: list[UUID] = []

    def make(visibility: str = "rudel", rudel: UUID = SCHWIMMEN, participants: str = "all") -> UUID:
        eid, oid = uuid7(), uuid7()
        made.append(eid)
        with owner.begin() as c:
            c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by,
                                                 participants_visibility)
                              VALUES (:e, 'Pytest-Statistik', :s, 60, :v, :by, :pv)"""),
                      {"e": eid, "s": START.replace(tzinfo=None), "v": visibility, "by": TOM, "pv": participants})
            if visibility == "rudel":
                c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                          {"i": uuid7(), "e": eid, "r": rudel})
            c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                              VALUES (:o, :e, :d, :s, :t)"""),
                      {"o": oid, "e": eid, "d": START.date(), "s": START, "t": START + timedelta(hours=1)})
            people = c.execute(text("""SELECT id FROM member WHERE listed AND id <> :t ORDER BY id LIMIT 7"""),
                               {"t": TOM}).scalars().all()
            for i, m in enumerate(people):
                c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                                  VALUES (:i, :o, :m, 'going', :m)"""), {"i": uuid7(), "o": oid, "m": m})
                kind = "WaitlistPromoted" if i == 0 else "CommitmentChanged"
                payload = {"member_id": str(m)} | ({} if i == 0 else {"status": "going", "previous": None})
                c.execute(text("""INSERT INTO domain_event
                                    (id, type, aggregate_type, aggregate_id, payload, occurred_at)
                                  VALUES (:i, :k, 'occurrence', :o, CAST(:p AS jsonb), :at)"""),
                          {"i": uuid7(), "k": kind, "o": oid, "p": json.dumps(payload),
                           "at": START - timedelta(days=i + 1)})
        return eid

    yield make
    with owner.begin() as c:
        own = "(SELECT id FROM occurrence WHERE event_id = ANY(:e))"
        for sql in (f"DELETE FROM domain_event WHERE aggregate_id IN {own}",
                    f"DELETE FROM commitment WHERE occurrence_id IN {own}",
                    f"DELETE FROM occurrence_stats WHERE id IN {own}",
                    "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)"):
            c.execute(text(sql), {"e": made})


def mine(r, eid: UUID) -> list[dict]:
    assert r.status_code == 200, r.text
    return [x for x in r.json()["rows"] if x["event_id"] == str(eid)]


def period() -> dict:
    return {"from": (START - timedelta(days=1)).isoformat(), "to": (START + timedelta(days=1)).isoformat()}


def subjects(owner) -> int:
    return one(owner, "SELECT count(*) FROM plugin_subject")[0]


def test_nur_freigegebene_rollen(owner, api, plugin):  # noqa: F811
    for path, params in (("/stats/series", MARCH), ("/stats/commitments", period())):
        assert api("GET", path, TOM, params=params).status_code == 200
        for member in (MIA, ADA):  # auch ein Vereins-Admin nur mit der Rolle aus `visible_to`
            assert code(api("GET", path, member, params=params)) == (403, "stats_forbidden")
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET scopes = '{}' WHERE id = :p"), {"p": plugin})
    assert code(api("GET", "/stats/series", TOM, params=MARCH)) == (403, "missing_scope")


def test_funktionen_pruefen_selbst(owner, ctx, plugin, series):  # noqa: F811
    series()
    q = {"p": plugin, "f": START - timedelta(days=1), "t": START + timedelta(days=1)}
    calls = ("SELECT count(*) FROM cf_plugin_stats_occurrences(:p, :f, :t, NULL)",
             "SELECT count(*) FROM cf_plugin_stats_people(:p, :f, :t, NULL)",
             "SELECT count(*) FROM cf_plugin_stats_commitments(:p, :f, :t, NULL, NULL, 100)")
    for sql in calls:
        for context, some in (({"app.member_id": str(TOM)}, True), ({"app.member_id": str(MIA)}, False),
                              ("keiner", False)):
            assert bool(ctx(context).execute(text(sql), q).scalar_one()) is some, (sql, context)
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": plugin})
    assert ctx({"app.member_id": str(TOM)}).execute(text(calls[1]), q).scalar_one() == 0


def test_zahlen_aus_der_datenbank(owner, ctx, plugin, series):  # noqa: F811
    eid = series()
    c = ctx({"app.member_id": str(TOM)})
    p = NS(id=plugin, manifest=NS(stats=NS(visible_to=["kasse"])))
    out = stats.read_series(c, p, TOM, "month", "2025-03", "2025-03", SCHWIMMEN, WHEN)
    row = next(r for r in out.rows if r.event_id == eid)
    assert (row.going, row.people, row.lead_going, row.rudel_ids) == (7, 5, 4, [SCHWIMMEN])
    assert out.members == one(owner, "SELECT member_count FROM rudel WHERE id = :r", r=SCHWIMMEN)[0]


def test_private_termine_kommen_nirgends_vor(owner, api, plugin, series):  # noqa: F811
    private = one(owner, "SELECT id FROM rudel WHERE visibility = 'private' LIMIT 1")[0]
    shown, hidden = series(), series(rudel=private)
    r = api("GET", "/stats/series", TOM, params=MARCH)
    assert mine(r, shown) and not mine(r, hidden)
    r = api("GET", "/stats/commitments", TOM, params=period())
    assert mine(r, shown) and not mine(r, hidden) and r.json()["restricted"] == 0
    assert code(api("GET", "/stats/series", TOM, params={**MARCH, "rudel_id": str(private)})) == (422, "invalid_query")


def test_verlauf_ohne_mitglieds_id_und_ohne_neue_kennung(owner, api, plugin, series):  # noqa: F811
    eid, closed = series(), series(participants="responsible")
    before = subjects(owner)
    r = api("GET", "/stats/commitments", TOM, params=period())
    rows = mine(r, eid)
    assert len(rows) == 7 and len({x["person"] for x in rows}) == 7 and not mine(r, closed)
    assert r.json()["restricted"] == 1 and r.json()["next_cursor"] is None
    assert [x["at"] for x in rows] == sorted(x["at"] for x in rows)
    assert rows[-1]["status"] == "going" and rows[-1]["previous"] == "waitlist"  # nachgerückt
    members = {str(m) for m in one(owner, "SELECT array_agg(id) FROM member")[0]}
    assert not members & {x["person"] for x in rows} and subjects(owner) == before
    again = mine(api("GET", "/stats/commitments", TOM, params=period()), eid)
    assert again == rows


def test_verlauf_blaettert(ctx, plugin, series):  # noqa: F811
    series()
    c = ctx({"app.member_id": str(TOM)})
    sql = text("""SELECT id, at FROM cf_plugin_stats_commitments(:p, :f, :t, CAST(:a AS timestamptz),
                                                                 CAST(:i AS uuid), 3)""")
    q = {"p": plugin, "f": START - timedelta(days=1), "t": START + timedelta(days=1)}
    seen, at, last = [], None, None
    while rows := c.execute(sql, {**q, "a": at, "i": last}).all():
        seen += [r.id for r in rows]
        at, last = rows[-1].at, rows[-1].id
    assert len(seen) == len(set(seen)) == 7
