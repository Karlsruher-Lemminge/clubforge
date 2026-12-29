"""iCal-Abo (SPEC.md F-CAL-01, Prüfschritt 7 aus SPEC.md § 13)."""

from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace

import pytest
from icalendar import Calendar
from sqlalchemy import text

from clubforge import gcal, ical
from clubforge.recurrence import expand

from .conftest import PERSONAS, token_for
from .test_commands import commit, make_occurrence


def _feed_path(url: str) -> str:
    return "/api/v1/ical/" + url.rsplit("/", 1)[1]


def _uids(body: bytes) -> dict[str, object]:
    return {str(e["uid"]).split("@")[0]: e for e in Calendar.from_ical(body).walk("VEVENT")}


def test_feed_mine_cancelled_etag_and_rotation(owner, client):
    mia = PERSONAS["mia"]
    t = token_for(mia)
    auth = {"Authorization": f"Bearer {t}"}
    oid = make_occurrence(owner, None, [mia])
    assert commit(client, t, oid, "going").status_code == 202

    # Scope explizit: Ein Rotieren ohne Body übernimmt den alten, und die DB überlebt Testläufe
    tok = client.post("/api/v1/me/ical-token", json={"mode": "mine"}, headers=auth).json()
    assert tok["scope"]["mode"] == "mine" and tok["webcal_url"].startswith("webcal://")
    assert client.get("/api/v1/me/ical-token", headers=auth).json()["url"] == tok["url"]

    r = client.get(_feed_path(tok["url"]))
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    ev = _uids(r.content)[str(oid)]
    assert str(ev["status"]) == "CONFIRMED" and "/events/" in str(ev["description"])
    assert client.get(_feed_path(tok["url"]), headers={"If-None-Match": r.headers["etag"]}).status_code == 304

    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Bad gesperrt' WHERE id = :o"),
                  {"o": oid})
    ev = _uids(client.get(_feed_path(tok["url"])).content)[str(oid)]
    assert str(ev["status"]) == "CANCELLED" and str(ev["summary"]).startswith("ABGESAGT: ")
    assert "Bad gesperrt" in str(ev["summary"])

    new = client.post("/api/v1/me/ical-token", headers=auth).json()
    assert new["url"] != tok["url"] and new["scope"]["mode"] == "mine"  # Rotieren behält den Scope
    assert client.get(_feed_path(tok["url"])).status_code == 404  # alter Link sofort ungültig (AK5)
    assert client.get(_feed_path(new["url"])).status_code == 200


def test_end_subscription(client):
    auth = {"Authorization": f"Bearer {token_for(PERSONAS['mia'])}"}
    url = client.post("/api/v1/me/ical-token", json={"mode": "all"}, headers=auth).json()["url"]
    other = {"Authorization": f"Bearer {token_for(PERSONAS['ole'])}"}
    kept = client.post("/api/v1/me/ical-token", headers=other).json()["url"]
    assert client.delete("/api/v1/me/ical-token", headers=auth).status_code == 204
    assert client.get("/api/v1/me/ical-token", headers=auth).json() is None
    assert client.get(_feed_path(url)).status_code == 404
    assert client.get(_feed_path(kept)).status_code == 200  # nur das eigene
    assert client.delete("/api/v1/me/ical-token", headers=auth).status_code == 204
    assert client.delete("/api/v1/me/ical-token").status_code == 401


def test_feed_all_respects_visibility_and_prefix(owner, client):
    mia = PERSONAS["mia"]
    with owner.connect() as c:
        outsider = c.execute(text("""SELECT id FROM member m WHERE status = 'active' AND NOT EXISTS (
            SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
            WHERE rm.member_id = m.id AND r.slug = 'schwimmen') ORDER BY id LIMIT 1""")).scalar_one()
    oid = make_occurrence(owner, None, [mia])  # Rudel-Termin „Schwimmen“
    tm = token_for(mia)
    assert commit(client, tm, oid, "maybe").status_code == 202

    def feed(member, token):
        url = client.post("/api/v1/me/ical-token", json={"mode": "all"},
                          headers={"Authorization": f"Bearer {token}"}).json()["url"]
        return _uids(client.get(_feed_path(url)).content)

    mine = feed(mia, tm)
    assert str(mine[str(oid)]["summary"]).startswith("? ")
    assert str(oid) not in feed(outsider, token_for(outsider))  # RLS gilt auch im Feed


def test_feed_invalid_after_exit(owner, client):
    with owner.connect() as c:
        m = c.execute(text("SELECT id FROM member WHERE status = 'active' ORDER BY id DESC LIMIT 1")).scalar_one()
    url = client.post("/api/v1/me/ical-token", headers={"Authorization": f"Bearer {token_for(m)}"}).json()["url"]
    assert client.get(_feed_path(url)).status_code == 200
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": m})
    try:
        assert client.get(_feed_path(url)).status_code == 404
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": m})


def test_unknown_feed_is_plain_text_404(client):
    r = client.get("/api/v1/ical/gibt-es-nicht.ics")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("text/plain")  # ein Mensch im Browser liest einen Satz, kein JSON
    assert "Kalender-Abo" in r.text


# ---------------------------------------------------------------- Ganztägig


def _row(start: datetime, end: datetime, **kw) -> SimpleNamespace:
    return SimpleNamespace(**{"id": "o", "title": "T", "start_at": start, "end_at": end, "cancelled_at": None,
                              "cancel_reason": None, "updated_at": start, "location": None, "description": None,
                              "meeting": None,
                              "all_day": True, "tzid": "Europe/Berlin", "my_status": None, **kw})


def _event(row: SimpleNamespace):
    (ev,) = Calendar.from_ical(ical.render([row], ical.Scope())).walk("VEVENT")
    return ev


@pytest.mark.parametrize(("local", "minutes", "first", "until"), [
    (datetime(2027, 7, 10), 1440, date(2027, 7, 10), date(2027, 7, 11)),  # Mitternacht in Berlin ist 22 Uhr UTC
    (datetime(2027, 1, 10), 1439, date(2027, 1, 10), date(2027, 1, 11)),
    (datetime(2027, 7, 10), 3 * 1440, date(2027, 7, 10), date(2027, 7, 13)),
    (datetime(2027, 3, 27), 2 * 1440, date(2027, 3, 27), date(2027, 3, 29)),  # Beginn der Sommerzeit
    (datetime(2027, 10, 30), 2 * 1440, date(2027, 10, 30), date(2027, 11, 1)),  # und ihr Ende
    (datetime(2027, 7, 10, 18), 60, date(2027, 7, 10), date(2027, 7, 11)),  # Mitternacht ist nicht erzwungen
])
def test_all_day_as_dates_like_google(local, minutes, first, until):
    (occ,) = expand(local, minutes, None, "Europe/Berlin", local.date(), local.date())
    row = _row(occ.start_at, occ.end_at)
    ev = _event(row)
    for name, day in (("dtstart", first), ("dtend", until)):
        assert type(ev[name].dt) is date and ev[name].dt == day and ev[name].params["VALUE"] == "DATE"
    body = gcal.payload(row)
    assert (body["start"], body["end"]) == ({"date": first.isoformat()}, {"date": until.isoformat()})


def test_timed_events_keep_their_time():
    start = datetime(2027, 7, 10, 16, tzinfo=UTC)
    ev = _event(_row(start, start + timedelta(hours=1), all_day=False))
    assert (ev["dtstart"].dt, ev["dtend"].dt) == (start, start + timedelta(hours=1))


def test_feed_all_day_series_moved_and_cancelled(owner, client):
    """Ganztägige Termine einer Serie über den echten Feed: Jeder steht an seinem Tag, auch verschoben (hier
    auf zwei Tage) und abgesagt."""
    mia = PERSONAS["mia"]
    ids = [make_occurrence(owner, None, [mia]) for _ in range(3)]
    day = datetime.now(UTC).date() + timedelta(days=10)
    midnight = "(CAST(:d AS date) + make_interval(days => {})) AT TIME ZONE 'Europe/Berlin'"
    with owner.begin() as c:
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": ids[0]}).scalar_one()
        c.execute(text("UPDATE event SET all_day = true WHERE id = :e"), {"e": eid})
        for i, o in enumerate(ids):
            c.execute(text(f"""UPDATE occurrence SET event_id = :e, original_local_date = :d,
                                 start_at = {midnight.format(0)}, end_at = {midnight.format(2 if i == 1 else 1)},
                                 start_overridden = :moved, cancelled_at = CASE WHEN :gone THEN now() END
                               WHERE id = :o"""),
                      {"e": eid, "o": o, "d": day + timedelta(days=7 * i), "moved": i == 1, "gone": i == 2})
    url = client.post("/api/v1/me/ical-token", json={"mode": "all"},
                      headers={"Authorization": f"Bearer {token_for(mia)}"}).json()["url"]
    feed = _uids(client.get(_feed_path(url)).content)
    for i, o in enumerate(ids):
        ev, first = feed[str(o)], day + timedelta(days=7 * i)
        assert (ev["dtstart"].dt, ev["dtend"].dt) == (first, first + timedelta(days=2 if i == 1 else 1))
        assert str(ev["status"]) == ("CANCELLED" if i == 2 else "CONFIRMED")


def test_feed_uses_place_and_text_of_the_single_date(owner, client):
    """Einzeln verlegt: Im Abo stehen Ort und Text dieses Termins, sonst die der Serie."""
    mia = PERSONAS["mia"]
    moved, plain = (make_occurrence(owner, None, [mia]) for _ in range(2))
    with owner.begin() as c:
        c.execute(text("""UPDATE event SET location = 'Halle Nord', description = 'Wie immer'
                          WHERE id IN (SELECT event_id FROM occurrence WHERE id = ANY(:o))"""), {"o": [moved, plain]})
        c.execute(text("""UPDATE occurrence SET location_override = 'Stadion Süd',
                              description_override = 'Heute draußen'
                          WHERE id = :o"""), {"o": moved})
    url = client.post("/api/v1/me/ical-token", json={"mode": "all"},
                      headers={"Authorization": f"Bearer {token_for(mia)}"}).json()["url"]
    feed = _uids(client.get(_feed_path(url)).content)
    for o, place, words in ((moved, "Stadion Süd", "Heute draußen"), (plain, "Halle Nord", "Wie immer")):
        assert str(feed[str(o)]["location"]) == place
        assert str(feed[str(o)]["description"]).startswith(words + "\n\n")
