"""Serie ändern oder Termin löschen, ohne die Zusagen zu sehen (Teilnehmerliste nur für Verantwortliche), und einzeln
gelöschte Termine einer Serie (Migration 0068)."""

import time
from datetime import datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.events import materialize
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_events import (  # noqa: F401  (Fixtures)
    BERLIN,
    _own_series,
    cmd,
    create,
    fields,
    generation,
    next_weekday,
    occurrences,
    schwimmen,
)
from .test_privacy import make_member

MIA = PERSONAS["mia"]


@pytest.fixture(scope="module")
def leitung(owner, schwimmen) -> UUID:  # noqa: F811
    """Gruppen-Admin: darf die Termine der Gruppe bearbeiten, ist aber nicht verantwortlich"""
    m = make_member(owner, "serie-leitung")
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'admin')"),
                  {"i": uuid7(), "r": schwimmen, "m": m})
    return m


@pytest.fixture(params=["commitment", "ride", "attendance"])
def answered(request, client, owner, schwimmen):  # noqa: F811
    """Serie mit verdeckter Teilnehmerliste; am vierten Termin hängt etwas. → Event, Termin"""
    eid, ada = create(client, owner, schwimmen, participants_visibility="responsible")
    occ = occurrences(owner, eid)[3]
    if request.param == "commitment":
        r = cmd(client, token_for(MIA), "commitment.set", {"occurrence_id": str(occ.id), "status": "going"})
        assert r.status_code == 202, r.text
    elif request.param == "ride":
        r = cmd(client, token_for(MIA), "ride.offer", {
            "id": str(uuid7()), "occurrence_id": str(occ.id), "seats": 2, "meeting_point": "Bad",
            "depart_at": (occ.start_at - timedelta(hours=1)).isoformat()})
        assert r.status_code == 202, r.text
    else:
        with owner.begin() as c:
            c.execute(text("""INSERT INTO attendance (id, occurrence_id, member_id, present, set_by, marked_at)
                              VALUES (:i, :o, :m, true, :a, now())"""),
                      {"i": uuid7(), "o": occ.id, "m": MIA, "a": PERSONAS["ada"]})
    yield eid, occ
    with owner.begin() as c:
        c.execute(text("DELETE FROM attendance WHERE occurrence_id = :o"), {"o": occ.id})


def happened(owner, aggregate) -> list[str]:
    with owner.connect() as c:
        return list(c.execute(text("SELECT type FROM domain_event WHERE aggregate_id = :a"),
                              {"a": aggregate}).scalars())


def test_group_admin_shortens_the_series(client, owner, schwimmen, leitung, answered):  # noqa: F811
    eid, occ = answered
    f = fields(schwimmen, next_weekday(2), participants_visibility="responsible",
               until_local=(occ.original_local_date - timedelta(days=1)).isoformat())
    ask = {"scope": "all", "fields": f}
    r = client.post(f"/api/v1/events/{eid}/preview-change", json=ask,
                    headers={"Authorization": f"Bearer {token_for(leitung)}"})
    assert r.status_code == 200 and r.json()["abgesagt_wegen_zusagen"] == 1, r.text
    r = cmd(client, token_for(leitung), "event.update",
            {"event_id": str(eid), "generation": generation(owner, eid), **ask})
    assert r.status_code == 202, r.text
    left = {o.id: o for o in occurrences(owner, eid)}
    assert len(left) == 4 and left[occ.id].cancel_reason == "Serie geändert"
    assert "OccurrenceCancelled" in happened(owner, occ.id)


@pytest.mark.parametrize("who", ["Gruppen-Admin", "wer sie angelegt hat"])
def test_deleting_event_or_date(client, owner, leitung, answered, who):
    eid, occ = answered
    actor = leitung if who == "Gruppen-Admin" else PERSONAS["ada"]
    for name, payload in (("occurrence.delete", {"occurrence_id": str(occ.id)}),
                          ("event.delete", {"event_id": str(eid)})):
        r = cmd(client, token_for(actor), name, payload)
        assert (r.status_code, r.json().get("code")) == (409, "has_dependencies"), (name, r.text)
    with owner.connect() as c:
        assert c.execute(text("SELECT deleted_at FROM event WHERE id = :e"), {"e": eid}).scalar_one() is None


def test_deleted_date_stays_deleted(client, owner, schwimmen):  # noqa: F811
    """Der stündliche Lauf zieht den Horizont nach; einen gelöschten Termin darf er nicht wieder anlegen."""
    eid, ada = create(client, owner, schwimmen)
    before = occurrences(owner, eid)
    gone, later = before[3], before[6]

    def days(e) -> set:
        return {o.original_local_date for o in occurrences(owner, e)}

    for o in (gone, later):
        assert cmd(client, ada, "occurrence.delete", {"occurrence_id": str(o.id)}).status_code == 202
    with owner.begin() as c:
        materialize(c, eid)
    assert not {gone.original_local_date, later.original_local_date} & days(eid)
    # auch nach einer Änderung der ganzen Serie und im neuen Teil einer geteilten
    f = fields(schwimmen, next_weekday(2, 18))
    r = cmd(client, ada, "event.update", {"event_id": str(eid), "generation": generation(owner, eid), "fields": f})
    assert r.status_code == 202, r.text
    assert gone.original_local_date not in days(eid)
    cut = before[5]
    r = cmd(client, ada, "event.update", {
        "event_id": str(eid), "generation": generation(owner, eid), "scope": "this_and_following",
        "occurrence_id": str(cut.id), "fields": {**f, "local_start": datetime.combine(
            cut.original_local_date, next_weekday(2, 17).time()).isoformat()}})
    assert r.status_code == 202, r.text
    new = UUID(r.json()["result"]["event_id"])
    with owner.begin() as c:
        for e in (eid, new):
            materialize(c, e)
    assert new != eid and cut.original_local_date in days(new)
    assert not {gone.original_local_date, later.original_local_date} & (days(eid) | days(new))


def test_date_responsible_deletes_for_good(client, owner, schwimmen):  # noqa: F811
    """Wer nur für den einen Termin verantwortlich ist, verliert mit ihm oft die Sicht auf die Serie."""
    eid, _ = create(client, owner, schwimmen)
    occ = occurrences(owner, eid)[2]
    m = make_member(owner, "serie-vertretung")
    with owner.begin() as c:
        c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                  {"i": uuid7(), "o": occ.id, "m": m})
    r = cmd(client, token_for(m), "occurrence.delete", {"occurrence_id": str(occ.id)})
    assert r.status_code == 202, r.text
    with owner.begin() as c:
        materialize(c, eid)
    assert occ.id not in {o.id for o in occurrences(owner, eid)}


def test_cancelling_instead_tells_who_answered(client, owner, leitung, schwimmen):  # noqa: F811
    """Der Weg, auf den die Ablehnung verweist: absagen, und wer zugesagt hat, erfährt es."""
    eid, _ = create(client, owner, schwimmen, participants_visibility="responsible")
    occ = occurrences(owner, eid)[1]
    assert cmd(client, token_for(MIA), "commitment.set",
               {"occurrence_id": str(occ.id), "status": "going"}).status_code == 202
    r = cmd(client, token_for(leitung), "occurrence.cancel", {"occurrence_id": str(occ.id), "reason": "Bad zu"})
    assert r.status_code == 202, r.text
    for _ in range(40):
        with owner.connect() as c:
            if c.execute(text("SELECT 1 FROM notification WHERE member_id = :m AND target_url LIKE :u"),
                         {"m": MIA, "u": f"%{occ.id}%"}).first():
                return
        time.sleep(0.5)
    pytest.fail("keine Mitteilung über die Absage")


def test_splitting_a_series_of_someone_else(client, owner, leitung, schwimmen):  # noqa: F811
    """Ada hat die Serie angelegt, die Gruppenleitung teilt sie. Der neue Teil ist für sie erst mit seiner Gruppe
    sichtbar; vorher träfe das Schreiben der Stammdaten unter RLS keine Zeile."""
    eid, _ = create(client, owner, schwimmen, location="Bad", capacity=12)
    cut = occurrences(owner, eid)[4]
    f = fields(schwimmen, datetime.combine(cut.original_local_date, next_weekday(2, 18).time()),
               location="Halle", capacity=8, description="Neu ab hier")
    r = cmd(client, token_for(leitung), "event.update", {
        "event_id": str(eid), "generation": generation(owner, eid), "scope": "this_and_following",
        "occurrence_id": str(cut.id), "fields": f})
    assert r.status_code == 202, r.text
    new = UUID(r.json()["result"]["event_id"])
    with owner.connect() as c:
        ev = c.execute(text("SELECT rrule, location, capacity, description FROM event WHERE id = :e"),
                       {"e": new}).one()
    assert tuple(ev) == (f["rrule"], "Halle", 8, "Neu ab hier")
    assert {o.start_at.astimezone(BERLIN).hour for o in occurrences(owner, new)} == {18}
