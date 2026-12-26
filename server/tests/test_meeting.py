"""Videotreffen am Termin (F-EVT-19): speichern, abweichen, und wo der Link stehen darf und wo nie."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import gcal, meeting
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_events import BERLIN, cmd, create, fields, generation, next_weekday, occurrences
from .test_events import _own_series as _own_series
from .test_ical import _feed_path, _uids
from .test_screens import _clean as _clean
from .test_screens import add_event, make, page

MEET = {"url": "https://meet.google.com/abc-defg-hij", "phone": "+49 30 555 0100", "pin": "555 010#"}
MIA = PERSONAS["mia"]


@pytest.fixture(scope="module")
def schwimmen(owner):
    with owner.connect() as c:
        return c.execute(text("SELECT id FROM rudel WHERE name = 'Schwimmen'")).scalar_one()


def stored(owner, eid):
    with owner.connect() as c:
        return c.execute(text("SELECT meeting, location FROM event WHERE id = :e"), {"e": eid}).one()


def update(client, owner, who, eid, new, **kw):
    r = cmd(client, who, "event.update", {"event_id": str(eid), "generation": generation(owner, eid), "fields": new,
                                          **kw})
    assert r.status_code == 202, r.text
    return r.json()


def test_link_wird_geprueft():
    for good in ("https://meet.google.com/x", "https://video.example.org/b/a?x=1#y"):
        assert meeting.Meeting(url=good).url == good
    for bad in ("http://meet.google.com/x", "javascript:alert(1)", "https://a" + "@meet.google.com/x", "https://localhost/x",
                "https://x.example.org/a b", 'https://x.example.org/"><b>', "https://", "meet.google.com/x"):
        with pytest.raises(ValueError):
            meeting.Meeting(url=bad)
    for kw in ({"phone": "ruf an"}, {"pin": "1\n2"}, {"extra": "x"}):
        with pytest.raises(ValueError):
            meeting.Meeting(url=MEET["url"], **kw)


def test_dienst_und_alter_link_im_ort():
    assert meeting.service("https://example.zoom.us/j/1") == "Zoom"
    assert meeting.service("https://zoom.us.example.org/j/1") is None
    legacy = meeting.split(None, "meet.google.com/abc-defg-hij")
    assert legacy == ({"url": MEET["url"]}, None)
    assert meeting.split({}, "meet.google.com/abc-defg-hij") == (None, None)
    assert meeting.split(MEET, "Vereinsheim") == (MEET, "Vereinsheim")
    assert meeting.split(None, "example.org/anfahrt") == (None, "example.org/anfahrt")
    assert [meeting.label(m, p) for m, p in ((MEET, None), (MEET, "Vereinsheim"), (None, None),
                                             ({"url": "https://video.example.org/b"}, None))] \
        == ["Google Meet", "Vereinsheim", None, "Video"]


def test_speichern_behalten_teilen_und_entfernen(client, owner, schwimmen):
    """Apps vor 0.8.7 schicken das Feld nicht: Bearbeiten und Teilen der Serie behalten das Treffen."""
    eid, ada = create(client, owner, schwimmen, meeting=MEET, location="Vereinsheim")
    assert tuple(stored(owner, eid)) == (MEET, "Vereinsheim")
    r = client.get(f"/api/v1/events/{eid}", headers={"Authorization": f"Bearer {ada}"})
    assert r.json()["meeting"] == MEET
    old_app = fields(schwimmen, next_weekday(2), title="Pytest-Serie neu", location="Vereinsheim")
    update(client, owner, ada, eid, old_app)
    assert stored(owner, eid).meeting == MEET
    at = occurrences(owner, eid)[3]
    update(client, owner, ada, eid, {**old_app, "duration_min": 90, "local_start":
                                       at.start_at.astimezone(BERLIN).replace(tzinfo=None).isoformat()},
           scope="this_and_following", occurrence_id=str(at.id))
    with owner.connect() as c:
        new = c.execute(text("SELECT id FROM event WHERE series_parent_id = :e"), {"e": eid}).scalar_one()
    assert stored(owner, new).meeting == MEET
    update(client, owner, ada, eid, {**old_app, "meeting": None})
    assert stored(owner, eid).meeting is None and stored(owner, new).meeting == MEET
    bad = cmd(client, ada, "event.create", {"id": str(uuid7()), **old_app, "meeting": {"url": "http://example.org/x"}})
    assert bad.status_code == 422


def test_einzelner_termin_weicht_ab(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen, meeting=MEET)
    occ = occurrences(owner, eid)[1].id

    def override(value):
        assert cmd(client, ada, "occurrence.update", {"occurrence_id": str(occ), "meeting": value}).status_code == 202
        with owner.connect() as c:
            return c.execute(text("SELECT meeting_override FROM occurrence WHERE id = :o"), {"o": occ}).scalar_one()

    other = {"url": "https://meet.jit.si/Pytest"}
    assert (override(other), override(False), override(None)) == (other, {}, None)
    no = cmd(client, token_for(MIA), "occurrence.update", {"occurrence_id": str(occ), "meeting": other})
    assert no.status_code == 403


def test_umzug_aus_dem_ort_meldet_keinen_neuen_ort(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen, location="https://meet.google.com/abc-defg-hij")

    def moved():
        with owner.connect() as c:
            return c.execute(text("""SELECT count(*) FROM domain_event WHERE aggregate_id = :e
                                     AND type = 'EventLocationChanged'"""), {"e": eid}).scalar_one()

    new = fields(schwimmen, next_weekday(2), location=None, meeting=MEET)
    update(client, owner, ada, eid, new)
    assert moved() == 0
    update(client, owner, ada, eid, {**new, "location": "Vereinsheim"})
    assert moved() == 1


def test_bildschirm_nennt_nur_den_dienst(client, owner):
    with owner.begin() as c:
        for title, place, m in (("Schirm-A", None, '{"url": "https://meet.google.com/abc-defg-hij", "pin": "4711"}'),
                                ("Schirm-B", "https://example.zoom.us/j/5550100100", None)):
            eid, _ = add_event(c, title, "club")
            c.execute(text("UPDATE event SET location = :p, meeting = CAST(:m AS jsonb) WHERE id = :e"),
                      {"p": place, "m": m, "e": eid})
    html = page(client, make(client)["url"])
    assert "Google Meet" in html and "Zoom" in html
    assert not any(x in html for x in ("meet.google.com", "abc-defg-hij", "4711", "zoom.us", "5550100100"))
    assert "Google Meet" not in page(client, make(client, show_location=False)["url"])


def test_kalender_abo_nennt_den_link(client, owner):
    with owner.begin() as c:
        eid, oid = add_event(c, "Schirm-Abo", "club", start=datetime.now(UTC) + timedelta(days=1))
        c.execute(text("""UPDATE event SET location = NULL, description = NULL,
                            meeting = '{"url": "https://meet.google.com/abc-defg-hij", "pin": "4711"}'
                          WHERE id = :e"""), {"e": eid})
    url = client.post("/api/v1/me/ical-token", json={"mode": "all"},
                      headers={"Authorization": f"Bearer {token_for(MIA)}"}).json()["url"]
    ev = _uids(client.get(_feed_path(url)).content)[str(oid)]
    assert str(ev["location"]) == MEET["url"]
    assert str(ev["description"]).startswith(f"Google Meet: {MEET['url']}\nPIN 4711\n\n")


def test_google_kalender_nur_mit_schalter():
    now = datetime.now(UTC)
    o = SimpleNamespace(id=UUID(int=1), title="Orga", description=None, location=None, meeting=MEET, cancelled_at=None,
                        cancel_reason=None, start_at=now, end_at=now + timedelta(hours=1), all_day=False,
                        tzid="Europe/Berlin")
    off, on = gcal.payload(o), gcal.payload(o, links=True)
    assert "Videotreffen, Link in der App" in off["description"] and "location" not in off
    assert "meet.google.com" not in str(off) and "555 010" not in str(off)
    assert on["location"] == MEET["url"] and "PIN 555 010#" in on["description"]
    legacy = SimpleNamespace(**{**vars(o), "meeting": None, "location": MEET["url"]})
    assert "meet.google.com" not in str(gcal.payload(legacy))
