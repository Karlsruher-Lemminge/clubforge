"""Termine und Serien gegen die Datenbank (SPEC.md F-EVT-03…08; Logik selbst: test_series.py)."""

from datetime import date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7

from . import test_privacy as privacy
from .conftest import PERSONAS, token_for

BERLIN = ZoneInfo("Europe/Berlin")
MADE: list[UUID] = []


def cmd(client, token, name, payload, key=None):
    r = client.post(f"/api/v1/commands/{name}", json=payload,
                    headers={"Authorization": f"Bearer {token}", "Idempotency-Key": str(key or uuid7())})
    if name == "event.create" and r.status_code == 202:
        MADE.append(UUID(payload["id"]))
    return r


@pytest.fixture(scope="module", autouse=True)
def _own_series(owner):
    """Jede Serie hat rund 80 Termine: Blieben sie liegen, stießen andere Tests nach einigen Läufen im selben Stack an
    Seitengrenzen. `conftest._made_here` entfernt sie danach samt den beim Teilen entstandenen."""
    yield
    with owner.connect() as c:
        privacy.EVENTS.extend(c.execute(text("SELECT id FROM event WHERE id = ANY(:e) OR series_parent_id = ANY(:e)"),
                                        {"e": MADE}).scalars())


def next_weekday(wd: int, hh: int = 19, mm: int = 30) -> datetime:
    d = datetime.now(BERLIN).date() + timedelta(days=1)
    while d.weekday() != wd:
        d += timedelta(days=1)
    return datetime(d.year, d.month, d.day, hh, mm)


@pytest.fixture(scope="module")
def schwimmen(owner):
    """Rudel „Schwimmen“; Mia ist Mitglied, damit sie den Rudel-Terminen zusagen kann."""
    with owner.begin() as c:
        rid = c.execute(text("SELECT id FROM rudel WHERE slug = 'schwimmen'")).scalar_one()
        c.execute(text("""INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :m)
                          ON CONFLICT DO NOTHING"""), {"i": uuid7(), "r": rid, "m": PERSONAS["mia"]})
    return rid


def fields(rudel, start: datetime, **kw) -> dict:
    return {"title": "Pytest-Serie", "local_start": start.isoformat(), "duration_min": 60,
            "rrule": "FREQ=WEEKLY;BYDAY=WE", "visibility": "rudel", "rudel_ids": [str(rudel)], **kw}


def occurrences(owner, event_id):
    with owner.connect() as c:
        return c.execute(text("""SELECT id, original_local_date, start_at, cancelled_at, cancel_reason, event_id
                                 FROM occurrence WHERE event_id = :e ORDER BY original_local_date"""),
                         {"e": event_id}).all()


def generation(owner, event_id) -> int:
    with owner.connect() as c:
        return c.execute(text("SELECT generation FROM event WHERE id = :e"), {"e": event_id}).scalar_one()


def create(client, owner, rudel, **kw):
    ada = token_for(PERSONAS["ada"])
    eid = uuid7()
    r = cmd(client, ada, "event.create", {"id": str(eid), **fields(rudel, next_weekday(2), **kw)})
    assert r.status_code == 202, r.text
    return eid, ada


def test_create_materializes_and_needs_capability(client, owner, schwimmen):
    eid, _ = create(client, owner, schwimmen)
    occs = occurrences(owner, eid)
    assert len(occs) > 70  # 18 Monate wöchentlich
    assert all(o.original_local_date.weekday() == 2 for o in occs)
    assert all(o.start_at.astimezone(BERLIN).strftime("%H:%M") == "19:30" for o in occs)
    # Vereinstermin ohne Capability in „Alle“: abgelehnt
    mia = token_for(PERSONAS["mia"])
    r = cmd(client, mia, "event.create", {"id": str(uuid7()), **fields(schwimmen, next_weekday(2), visibility="club",
                                                                         rudel_ids=[])})
    assert r.status_code == 403


def test_rudel_ids_zeigen_die_ziel_rudel_nur_bei_rudel_sichtbarkeit(client, owner, schwimmen):
    """Anzeige-Kopie der Zielgruppe für den Gruppen-Chip (Migration 0012): folgt event_rudel und der Sichtbarkeit."""
    eid, ada = create(client, owner, schwimmen)

    def rudel_ids():
        with owner.connect() as c:
            return c.execute(text("SELECT rudel_ids FROM event WHERE id = :e"), {"e": eid}).scalar_one()

    assert rudel_ids() == [str(schwimmen)]
    new = fields(schwimmen, next_weekday(2), visibility="club", rudel_ids=[])
    assert cmd(client, ada, "event.update", {"event_id": str(eid), "generation": generation(owner, eid),
                                             "fields": new}).status_code == 202
    assert rudel_ids() == []


def test_place_is_stored_kept_and_checked(client, owner, schwimmen):
    """F-EVT-09: Vereinsort (place_id) neben dem Freitext; Bearbeiten behält ihn, ein unbekannter wird abgelehnt."""
    with owner.connect() as c:
        place = c.execute(text("SELECT id FROM place ORDER BY name LIMIT 1")).scalar_one()

    def stored(eid):
        with owner.connect() as c:
            return c.execute(text("SELECT place_id, location FROM event WHERE id = :e"), {"e": eid}).one()

    eid, ada = create(client, owner, schwimmen, place_id=str(place), location="Halle 2")
    assert tuple(stored(eid)) == (place, "Halle 2")
    new = fields(schwimmen, next_weekday(2), place_id=str(place), title="Pytest-Serie mit Ort")
    assert cmd(client, ada, "event.update", {"event_id": str(eid), "generation": generation(owner, eid),
                                             "fields": new}).status_code == 202
    assert stored(eid).place_id == place
    r = cmd(client, ada, "event.create", {"id": str(uuid7()), **fields(schwimmen, next_weekday(2),
                                                                         place_id=str(uuid7()))})
    assert r.status_code == 422 and r.json()["detail"] == "Unbekannter Vereinsort"


def test_rsvp_deadline_null_means_club_default(client, owner, schwimmen):
    """Ältere Apps schicken `rsvp_deadline_min: null`: Vereinsstandard aus `event_defaults`, ohne ihn 0."""
    def stored(eid):
        with owner.connect() as c:
            return c.execute(text("SELECT rsvp_deadline_min FROM event WHERE id = :e"), {"e": eid}).scalar_one()

    eid, ada = create(client, owner, schwimmen, rsvp_deadline_min=None)
    assert stored(eid) == 0
    assert cmd(client, ada, "config.set", {"key": "event_defaults",
                                           "value": {"rsvp_deadline_min": 120}}).status_code == 202
    try:
        eid, _ = create(client, owner, schwimmen, rsvp_deadline_min=None)
        assert stored(eid) == 120
        eid, _ = create(client, owner, schwimmen, rsvp_deadline_min=30)  # ein Wert gilt wie bisher
        assert stored(eid) == 30
    finally:
        assert cmd(client, ada, "config.unset", {"key": "event_defaults"}).status_code == 202


def test_time_change_for_all_keeps_identity_and_commitments(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen)
    before = occurrences(owner, eid)
    mia = PERSONAS["mia"]
    assert cmd(client, token_for(mia), "commitment.set",
               {"occurrence_id": str(before[1].id), "status": "going"}).status_code == 202
    new = fields(schwimmen, next_weekday(2, 20, 0))
    pv = client.post(f"/api/v1/events/{eid}/preview-change", json={"scope": "all", "fields": new},
                     headers={"Authorization": f"Bearer {ada}"}).json()
    assert pv["mode"] == "all" and pv["verschoben"] == len(before) and pv["entfallen"] == 0
    assert cmd(client, ada, "event.update", {"event_id": str(eid), "generation": pv["generation"], "fields": new}
               ).status_code == 202
    after = occurrences(owner, eid)
    assert [o.id for o in after] == [o.id for o in before]
    assert all(o.start_at.astimezone(BERLIN).strftime("%H:%M") == "20:00" for o in after)
    # veraltete Vorschau: conflict
    r = cmd(client, ada, "event.update", {"event_id": str(eid), "generation": pv["generation"], "fields": new})
    assert r.status_code == 409


def test_weekday_change_cancels_only_dates_with_commitments(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen)
    before = occurrences(owner, eid)
    mia = PERSONAS["mia"]
    assert cmd(client, token_for(mia), "commitment.set",
               {"occurrence_id": str(before[2].id), "status": "going"}).status_code == 202
    thursday = fields(schwimmen, next_weekday(3), rrule="FREQ=WEEKLY;BYDAY=TH")
    pv = client.post(f"/api/v1/events/{eid}/preview-change", json={"scope": "all", "fields": thursday},
                     headers={"Authorization": f"Bearer {ada}"}).json()
    assert pv["abgesagt_wegen_zusagen"] == 1
    assert cmd(client, ada, "event.update",
               {"event_id": str(eid), "generation": pv["generation"], "fields": thursday}).status_code == 202
    after = {o.id: o for o in occurrences(owner, eid)}
    assert after[before[2].id].cancel_reason == "Serie geändert"  # mit Zusage: abgesagt, nicht gelöscht
    assert before[3].id not in after  # ohne Abhängigkeiten: entfällt
    live = [o for o in after.values() if o.cancelled_at is None]
    assert live and all(o.original_local_date.weekday() == 3 for o in live)


def test_split_this_and_following(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen)
    before = occurrences(owner, eid)
    at = before[4]
    new = fields(schwimmen, next_weekday(2, 18, 0), title="Pytest-Serie neu")
    r = cmd(client, ada, "event.update", {"event_id": str(eid), "generation": generation(owner, eid),
                                         "scope": "this_and_following", "occurrence_id": str(at.id), "fields": new})
    assert r.status_code == 202, r.text
    new_eid = r.json()["result"]["event_id"]
    old_part, new_part = occurrences(owner, eid), occurrences(owner, new_eid)
    assert [o.id for o in old_part] == [o.id for o in before[:4]]
    assert new_part[0].id == at.id  # Identität bleibt beim Wechsel in die neue Serie
    assert all(o.start_at.astimezone(BERLIN).strftime("%H:%M") == "18:00" for o in new_part)
    with owner.connect() as c:
        parent = c.execute(text("SELECT series_parent_id, title FROM event WHERE id = :e"), {"e": new_eid}).one()
    assert parent.series_parent_id == eid and parent.title == "Pytest-Serie neu"


def test_shorten_and_end_series(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen)
    before = occurrences(owner, eid)
    until = before[5].original_local_date
    r = cmd(client, ada, "event.update", {"event_id": str(eid), "generation": generation(owner, eid),
                                         "fields": fields(schwimmen, next_weekday(2), until_local=until.isoformat())})
    assert r.status_code == 202
    assert [o.id for o in occurrences(owner, eid)] == [o.id for o in before[:6]]
    assert cmd(client, ada, "event.end_series", {"event_id": str(eid)}).status_code == 202
    assert all(o.original_local_date <= date.today() + timedelta(days=1) for o in occurrences(owner, eid))


def test_cancel_uncancel_delete_guard_and_override(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen)
    occs = occurrences(owner, eid)
    o = occs[0]
    assert cmd(
        client, ada, "occurrence.cancel", {"occurrence_id": str(o.id), "reason": "Halle belegt"}
    ).status_code == 202
    assert occurrences(owner, eid)[0].cancel_reason == "Halle belegt"
    assert cmd(client, ada, "occurrence.uncancel", {"occurrence_id": str(o.id)}).status_code == 202
    assert occurrences(owner, eid)[0].cancelled_at is None

    mia = PERSONAS["mia"]
    assert cmd(client, token_for(mia), "commitment.set", {"occurrence_id": str(occs[1].id), "status": "going"}
               ).status_code == 202
    assert cmd(client, ada, "occurrence.delete", {"occurrence_id": str(occs[1].id)}).status_code == 409
    assert cmd(client, ada, "occurrence.delete", {"occurrence_id": str(occs[2].id)}).status_code == 202
    assert cmd(client, ada, "event.delete", {"event_id": str(eid)}).status_code == 409

    # Einzeln verschoben: Zeit bleibt bei späterer Serienänderung (F-EVT-04 AK1)
    moved = occs[3]
    local = moved.start_at.astimezone(BERLIN).replace(tzinfo=None, hour=17, minute=0)
    assert cmd(client, ada, "occurrence.update", {"occurrence_id": str(moved.id), "local_start": local.isoformat(),
                                                  "title": "Ausnahmsweise früher"}).status_code == 202
    r = cmd(client, ada, "event.update", {"event_id": str(eid), "generation": generation(owner, eid),
                                         "fields": fields(schwimmen, next_weekday(2, 20, 15))})
    assert r.status_code == 202
    with owner.connect() as c:
        row = c.execute(text("SELECT start_at, title_override, modified FROM occurrence WHERE id = :o"),
                        {"o": moved.id}).one()
    assert row.start_at.astimezone(BERLIN).strftime("%H:%M") == "17:00"
    assert row.title_override == "Ausnahmsweise früher" and row.modified


def test_member_cannot_edit_foreign_event(client, owner, schwimmen):
    eid, _ = create(client, owner, schwimmen)
    o = occurrences(owner, eid)[0]
    with owner.connect() as c:
        outsider = c.execute(text("""SELECT m.id FROM member m WHERE m.status = 'active' AND NOT m.is_club_admin
            AND NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND rm.role = 'admin')
            ORDER BY m.id LIMIT 1""")).scalar_one()
    r = cmd(client, token_for(outsider), "occurrence.cancel", {"occurrence_id": str(o.id), "reason": "x"})
    assert r.status_code in (403, 404)


def test_occurrence_responsible_gets_rights(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen, participants_visibility="responsible")
    o = occurrences(owner, eid)[0]
    pia = PERSONAS["pia"]
    assert cmd(client, ada, "occurrence.set_responsibles", {"occurrence_id": str(o.id), "member_ids": [str(pia)]}
               ).status_code == 202
    assert cmd(client, token_for(pia), "occurrence.update", {"occurrence_id": str(o.id), "location": "Fächerbad"}
               ).status_code == 202
    with owner.connect() as c:
        ids = c.execute(text("SELECT responsible_ids FROM occurrence WHERE id = :o"), {"o": o.id}).scalar_one()
    assert str(pia) in ids


def test_preview_rule_next_five(client):
    ada = token_for(PERSONAS["ada"])
    r = client.post("/api/v1/events/preview-rule", headers={"Authorization": f"Bearer {ada}"},
                    json={"local_start": next_weekday(0, 18, 0).isoformat(), "duration_min": 60,
                          "rrule": "FREQ=MONTHLY;BYDAY=-1FR"})
    nxt = [datetime.fromisoformat(x).astimezone(BERLIN) for x in r.json()["next"]]
    assert len(nxt) == 5 and all(d.weekday() == 4 and (d + timedelta(days=7)).month != d.month for d in nxt)
