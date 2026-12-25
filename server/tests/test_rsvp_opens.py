"""Zusagebeginn (Migration 0073): Regel am Event, Zeitpunkt am Einzeltermin, Prüfung in `commitment.set`."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7
from clubforge.recurrence import to_utc

from .conftest import PERSONAS, token_for
from .test_events import (  # noqa: F401  (Fixtures)
    BERLIN,
    _own_series,
    cmd,
    create,
    fields,
    generation,
    next_weekday,
    schwimmen,
)

MIA, TOM, ADA = PERSONAS["mia"], PERSONAS["tom"], PERSONAS["ada"]
WEEK = 7 * 1440


def opens(owner, eid) -> list:
    with owner.connect() as c:
        return c.execute(text("""SELECT id, original_local_date AS day, start_at, rsvp_opens_at FROM occurrence
                                 WHERE event_id = :e ORDER BY start_at"""), {"e": eid}).all()


def answer(client, who: UUID, occ: UUID, status: str, **kw):
    return cmd(client, token_for(who), "commitment.set", {"occurrence_id": str(occ), "status": status, **kw})


def update(client, owner, eid, f: dict, **kw):
    return cmd(client, token_for(ADA), "event.update",
               {"event_id": str(eid), "generation": generation(owner, eid), "fields": f, **kw})


@pytest.mark.parametrize("day", ["2026-03-29", "2026-10-25", "2026-06-10"])
@pytest.mark.parametrize("clock", ["01:30", "02:00", "02:30", "03:00", "20:00"])
def test_sql_and_python_read_wall_time_alike(owner, day, clock):
    """Auch in der fehlenden Stunde im März und der doppelten im Oktober"""
    local = datetime.fromisoformat(f"{day}T{clock}")
    with owner.connect() as c:
        assert c.execute(text("SELECT cf_wall_time(:t, 'Europe/Berlin')"), {"t": local}).scalar_one() == \
            to_utc(local, BERLIN)


def test_day_rule_keeps_the_clock_across_dst(client, owner, schwimmen):  # noqa: F811
    eid, _ = create(client, owner, schwimmen, rsvp_opens={"days_before": 3, "time": "20:00"})
    rows = opens(owner, eid)
    offsets = {r.rsvp_opens_at.astimezone(BERLIN).utcoffset() for r in rows}
    assert len(offsets) == 2, "die Serie muss über eine Umstellung laufen"
    for r in rows:
        at = r.rsvp_opens_at.astimezone(BERLIN)
        assert (at.date(), at.strftime("%H:%M")) == (r.day - timedelta(days=3), "20:00")


def test_minutes_rule_moves_with_the_date(client, owner, schwimmen):  # noqa: F811
    eid, ada = create(client, owner, schwimmen, rsvp_opens={"minutes_before": WEEK - 60})
    first = opens(owner, eid)[0]
    assert first.rsvp_opens_at == first.start_at - timedelta(minutes=WEEK - 60)
    moved = (first.start_at + timedelta(days=1)).astimezone(BERLIN).replace(tzinfo=None)
    r = cmd(client, ada, "occurrence.update", {"occurrence_id": str(first.id), "local_start": moved.isoformat()})
    assert r.status_code == 202, r.text
    now = next(r for r in opens(owner, eid) if r.id == first.id)
    assert now.rsvp_opens_at == now.start_at - timedelta(minutes=WEEK - 60) != first.rsvp_opens_at


def test_older_apps_keep_the_rule_and_null_removes_it(client, owner, schwimmen):  # noqa: F811
    eid, _ = create(client, owner, schwimmen, rsvp_opens={"minutes_before": WEEK})
    f = fields(schwimmen, next_weekday(2), title="Ohne das Feld")
    assert update(client, owner, eid, f).status_code == 202
    assert all(r.rsvp_opens_at for r in opens(owner, eid))
    assert client.get(f"/api/v1/events/{eid}", headers={"Authorization": f"Bearer {token_for(ADA)}"}
                      ).json()["rsvp_opens"] == {"minutes_before": WEEK}
    assert update(client, owner, eid, {**f, "rsvp_opens": None}).status_code == 202
    assert not any(r.rsvp_opens_at for r in opens(owner, eid))


def test_split_takes_the_rule_along(client, owner, schwimmen):  # noqa: F811
    eid, _ = create(client, owner, schwimmen, rsvp_opens={"days_before": 1, "time": "08:00"})
    cut = opens(owner, eid)[3]
    f = fields(schwimmen, next_weekday(2, 18), title="Neuer Teil")
    r = update(client, owner, eid, f, scope="this_and_following", occurrence_id=str(cut.id))
    assert r.status_code == 202, r.text
    new = UUID(r.json()["result"]["event_id"])
    assert new != eid
    for e in (eid, new):
        rows = opens(owner, e)
        assert rows and all(r.rsvp_opens_at.astimezone(BERLIN).strftime("%H:%M") == "08:00" for r in rows)


def test_not_open_yet(client, owner, schwimmen):  # noqa: F811
    """Zusagen erst ab dem Beginn, absagen immer, Verantwortliche tragen andere schon ein"""
    start = (datetime.now(BERLIN) + timedelta(days=5)).replace(tzinfo=None, second=0, microsecond=0)
    eid, _ = create(client, owner, schwimmen, rrule=None, local_start=start.isoformat(), responsible_ids=[str(TOM)],
                    rsvp_opens={"minutes_before": 1440})
    occ = opens(owner, eid)[0]
    for status in ("going", "maybe"):
        r = answer(client, MIA, occ.id, status)
        assert (r.status_code, r.json()["code"]) == (409, "rsvp_not_open"), r.text
        assert datetime.fromisoformat(r.json()["opens_at"]) == occ.rsvp_opens_at
        assert occ.rsvp_opens_at.astimezone(BERLIN).strftime("%d.%m., %H:%M") in r.json()["detail"]
    assert answer(client, MIA, occ.id, "declined").status_code == 202
    assert answer(client, TOM, occ.id, "going", member_id=str(MIA)).status_code == 202
    assert answer(client, TOM, occ.id, "going").status_code == 409, "auch Verantwortliche sagen für sich erst ab dann zu"
    with owner.connect() as c:  # die Glocke erfährt es wie bei abgelaufener Frist
        assert c.execute(text("""SELECT count(*) FROM domain_event WHERE type = 'CommitmentRejected'
                                 AND aggregate_id = :o AND payload->>'outcome' = 'rsvp_not_open'"""),
                         {"o": occ.id}).scalar_one() == 3
    with owner.begin() as c:
        c.execute(text("UPDATE event SET rsvp_open_min = 5 * 1440 + 60 WHERE id = :e"), {"e": eid})
    assert opens(owner, eid)[0].rsvp_opens_at < datetime.now(UTC)
    assert answer(client, TOM, occ.id, "going").status_code == 202


def test_start_must_be_before_the_deadline(client, owner, schwimmen):  # noqa: F811
    ada, start = token_for(ADA), next_weekday(2)
    for bad in ({"rsvp_opens": {"minutes_before": 120}, "rsvp_deadline_min": 120},
                {"rsvp_opens": {"days_before": 0, "time": "20:00"}}):
        r = cmd(client, ada, "event.create", {"id": str(uuid7()), **fields(schwimmen, start, **bad)})
        assert (r.status_code, r.json()["code"]) == (422, "invalid_command"), r.text
    for bad in ({}, {"minutes_before": 5, "days_before": 1, "time": "20:00"}, {"days_before": 1}, {"time": "20:00"},
                {"days_before": 1, "time": "25:00"}, {"minutes_before": 0}):
        r = cmd(client, ada, "event.create", {"id": str(uuid7()), **fields(schwimmen, start, rsvp_opens=bad)})
        assert r.status_code == 422, (bad, r.text)


def test_moved_before_its_start_means_open(client, owner, schwimmen):  # noqa: F811
    """Ein einzeln vorverlegter Termin, dessen Beginn nach dem Anmeldeschluss läge, wäre sonst nie zu beantworten"""
    eid, ada = create(client, owner, schwimmen, rsvp_opens={"days_before": 0, "time": "12:00"})
    occ = opens(owner, eid)[1]
    early = datetime.combine(occ.day, datetime.min.time()).replace(hour=9)
    assert cmd(client, ada, "occurrence.update",
               {"occurrence_id": str(occ.id), "local_start": early.isoformat()}).status_code == 202
    rows = {r.id: r.rsvp_opens_at for r in opens(owner, eid)}
    assert rows.pop(occ.id) is None and all(rows.values())
