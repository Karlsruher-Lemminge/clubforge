"""Ältere Termine online (archive.py): sichtbar ist, was die RLS erlaubt, auch vor dem Sync-Fenster; Zeitraum
begrenzt."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for

ADA, MIA, EVA = (PERSONAS[k] for k in ("ada", "mia", "eva"))
START = (datetime.now(UTC) - timedelta(days=200)).replace(hour=17, minute=0, second=0, microsecond=0)
EVENTS: list[UUID] = []
RUDEL: list[UUID] = []


def auth(who: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(who)}"}


def _event(c, title: str, visibility: str, start: datetime, rudel: UUID | None = None) -> UUID:
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    c.execute(text("""INSERT INTO event (id, title, description, local_start, duration_min, visibility, created_by)
                      VALUES (:e, :t, 'Rückblick', :s, 90, :v, :a)"""),
              {"e": eid, "t": title, "s": start.replace(tzinfo=None), "v": visibility, "a": ADA})
    if rudel:
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": rudel})
    c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                      VALUES (:o, :e, :d, :s, :end)"""),
              {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(minutes=90)})
    return oid


@pytest.fixture(scope="module")
def past(owner):
    """Ein Vereinstermin und ein Termin einer Gruppe nur mit Ada, beide 200 Tage alt (weit vor dem Sync-Fenster)."""
    rid = uuid7()
    RUDEL.append(rid)
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel (id, name, slug, visibility) VALUES (:r, :n, :n, 'private')"),
                  {"r": rid, "n": f"Pytest Archiv {str(rid)[-6:]}"})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'admin')"),
                  {"i": uuid7(), "r": rid, "m": ADA})
        club = _event(c, "Pytest-Archiv Verein", "club", START)
        group = _event(c, "Pytest-Archiv Gruppe", "rudel", START + timedelta(hours=2), rid)
        # Teilnehmerliste nur für Verantwortliche: Ada ist verantwortlich, Mia und Eva haben zugesagt
        closed = _event(c, "Pytest-Archiv Vorstand", "club", START + timedelta(hours=4))
        c.execute(text("UPDATE event SET participants_visibility = 'responsible' WHERE id = :e"), {"e": EVENTS[-1]})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": EVENTS[-1], "m": ADA})
        for oid in (club, closed):
            for m, status in ((ADA, "going"), (MIA, "going"), (EVA, "maybe")):
                c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                                  VALUES (:id, :o, :m, :st, :m)"""),
                          {"id": stable("commitment", oid, m), "o": oid, "m": m, "st": status})
        c.execute(text("""INSERT INTO commitment_guest (id, occurrence_id, commitment_id, host_member_id, pos, name)
                          VALUES (:id, :o, :c, :m, 0, 'Robin (fiktiv)')"""),
                  {"id": uuid7(), "o": club, "c": stable("commitment", club, MIA), "m": MIA})
    yield {"club": club, "group": group, "closed": closed, "rudel": rid}
    with owner.begin() as c:
        p = {"e": EVENTS, "r": RUDEL}
        occ = "(SELECT id FROM occurrence WHERE event_id = ANY(:e))"
        for sql in (f"DELETE FROM commitment_guest WHERE occurrence_id IN {occ}",
                    f"DELETE FROM commitment WHERE occurrence_id IN {occ}",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    f"DELETE FROM occurrence_stats WHERE id IN {occ}",
                    "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM conversation WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel_membership WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel WHERE id = ANY(:r)"):
            c.execute(text(sql), p)


def _range(client, who: UUID, start: datetime, end: datetime):
    return client.get("/api/v1/calendar/past", params={"from": start.isoformat(), "to": end.isoformat()},
                      headers=auth(who))


def test_past_range_follows_visibility(client, past):
    day = START.replace(hour=0)
    ids = {who: [o["id"] for o in _range(client, who, day, day + timedelta(days=1)).json()["occurrences"]]
           for who in (ADA, MIA)}
    assert ids[ADA] == [str(past["club"]), str(past["group"]), str(past["closed"])]
    assert ids[MIA] == [str(past["club"]), str(past["closed"])]  # nicht in der Gruppe
    body = _range(client, ADA, day, day + timedelta(days=1)).json()
    row = body["occurrences"][1]
    assert row["title"] == "Pytest-Archiv Gruppe" and row["groups"][0]["id"] == str(past["rudel"])
    assert row["start_at"].endswith("Z") and row["my_status"] is None
    assert "aud_club" not in row and "aud_members" not in row
    first = client.get("/api/v1/calendar/earliest", headers=auth(ADA)).json()["earliest"]
    assert first.endswith("Z") and first <= row["start_at"]


def test_past_range_names_responsibles(client, owner, past):
    """Für den Filter „Meine“: abweichende Verantwortliche des Einzeltermins vor denen des Events, dazu `created_by`."""
    def rows() -> dict:
        day = START.replace(hour=0)
        got = _range(client, MIA, day, day + timedelta(days=1)).json()["occurrences"]
        return {o["id"]: (o["responsible_ids"], o["created_by"]) for o in got}

    assert rows() == {str(past["club"]): ([], str(ADA)), str(past["closed"]): ([str(ADA)], str(ADA))}
    with owner.begin() as c:
        c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                  {"i": uuid7(), "o": past["closed"], "m": EVA})
    try:
        assert rows()[str(past["closed"])] == ([str(EVA)], str(ADA))
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM occurrence_responsible WHERE occurrence_id = :o"), {"o": past["closed"]})


def test_past_range_is_limited(client):
    now = datetime.now(UTC)
    assert _range(client, MIA, now - timedelta(days=63), now - timedelta(days=0.5)).status_code == 422
    assert _range(client, MIA, now + timedelta(days=5), now + timedelta(days=6)).status_code == 422
    assert _range(client, MIA, now - timedelta(days=2), now - timedelta(days=3)).status_code == 422
    naive = client.get("/api/v1/calendar/past", params={"from": "2026-01-01T00:00:00", "to": "2026-01-02T00:00:00"},
                       headers=auth(MIA))
    assert naive.status_code == 422
    assert client.get("/api/v1/calendar/past", params={"from": (now - timedelta(days=1)).isoformat(),
                                                        "to": now.isoformat()}).status_code == 401


def test_past_occurrence_detail(client, past):
    r = client.get(f"/api/v1/calendar/occurrences/{past['group']}", headers=auth(ADA))
    assert r.status_code == 200, r.text
    o = r.json()
    assert (o["title"], o["description"], o["going"]) == ("Pytest-Archiv Gruppe", "Rückblick", 0)
    assert client.get(f"/api/v1/calendar/occurrences/{past['group']}", headers=auth(EVA)).status_code == 404
    assert client.get(f"/api/v1/calendar/occurrences/{past['club']}", headers=auth(EVA)).status_code == 200
    assert client.get(f"/api/v1/calendar/occurrences/{uuid7()}", headers=auth(ADA)).status_code == 404


def test_past_occurrence_lists_participants(client, past):
    """Wer zugesagt hat, steht auch bei älteren Terminen mit Namen da (wie im Termin auf dem Gerät)."""
    o = client.get(f"/api/v1/calendar/occurrences/{past['club']}", headers=auth(EVA)).json()
    assert o["participants_hidden"] is False
    people = [(x["member_id"], x["status"]) for x in o["participants"]]
    assert sorted(people[:2]) == sorted([(str(ADA), "going"), (str(MIA), "going")])
    assert people[2] == (str(EVA), "maybe")
    assert all(x["display_name"] for x in o["participants"])
    assert [g["name"] for g in o["guest_list"]] == ["Robin (fiktiv)"]
    assert o["guest_list"][0]["host_status"] == "going" and o["guest_list"][0]["host_name"]
    assert (o["going"], o["maybe"], o["guests"]) == (2, 1, 1)


def test_past_occurrence_hides_restricted_list(client, past):
    """„Teilnehmerliste nur für Verantwortliche“: andere sehen nur die Zahlen, Verantwortliche die Liste."""
    mia = client.get(f"/api/v1/calendar/occurrences/{past['closed']}", headers=auth(MIA)).json()
    assert (mia["participants_hidden"], mia["participants"], mia["guest_list"]) == (True, [], [])
    assert (mia["going"], mia["maybe"], mia["my_status"]) == (2, 1, "going")
    ada = client.get(f"/api/v1/calendar/occurrences/{past['closed']}", headers=auth(ADA)).json()
    assert ada["participants_hidden"] is False and len(ada["participants"]) == 3
