"""Termine von Dienstkonten und Plugins (`events:write`, Migration 0074): Abgleich, „Hand gewinnt“, Rechte, Notbremse,
gebündelte Meldungen, Entfernen und Übernehmen."""

import json
import threading
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import service_events
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for
from .test_chats import wait_dispatched
from .test_events import BERLIN, cmd, generation, next_weekday, schwimmen  # noqa: F401
from .test_integrations import (  # noqa: F401  (Fixtures)
    _cleanup,
    _module_on,
    account,
    admin,
    api,
    as_member,
)
from .test_plugin_records_db import consent
from .test_plugins_admin import PLAIN, calendar, call, install, ok, one, problem, slug, upload  # noqa: F401
from .test_privacy import EVENTS, make_member

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
KASSE = stable("rudel", "kasse")  # privat
WRITE = ["events:write"]
LAST = (datetime.now(BERLIN).date() + timedelta(days=70)).isoformat()


@pytest.fixture(scope="module", autouse=True)
def _own_events(owner, schwimmen):  # noqa: F811
    """Ada leitet hier die Gruppe: Auch Vereins-Admins sehen Termine einer Gruppe nur als deren Mitglied."""
    mid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'admin')"""),
                  {"i": mid, "r": schwimmen, "m": ADA})
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE id = :i"), {"i": mid})
        EVENTS.extend(c.execute(text("SELECT id FROM event WHERE title LIKE 'Dienst%'")).scalars())
        c.execute(text("""DELETE FROM audit_log WHERE action LIKE 'integration.event%'
                          OR action = 'event.follow_source'"""))


@pytest.fixture
def svc(client, owner, schwimmen):  # noqa: F811
    return Svc(client, owner, schwimmen, *account(client, [*WRITE, "members:read"]))


class Svc:
    def __init__(self, client, owner, rudel, aid, token):
        self.client, self.owner, self.rudel, self.aid, self.token = client, owner, rudel, aid, token

    def body(self, **kw) -> dict:
        return {"title": "Dienst-Serie", "local_start": next_weekday(2).isoformat(), "duration_min": 60,
                "rrule": "FREQ=WEEKLY;BYDAY=WE", "until_local": LAST, "visibility": "rudel",
                "rudel_ids": [str(self.rudel)], **kw}

    def single(self, **kw) -> dict:
        return self.body(rrule=None, until_local=None, **kw)

    def put(self, key: str, body: dict, q: str = ""):
        return api(self.client, self.token, "PUT", f"/events/{key}{q}", json=body)

    def ok(self, key: str, body: dict, q: str = "") -> dict:
        r = self.put(key, body, q)
        assert r.status_code == 200, r.text
        return r.json()

    def delete(self, key: str, q: str = ""):
        return api(self.client, self.token, "DELETE", f"/events/{key}{q}")

    def date(self, key: str, day: date, body: dict, q: str = ""):
        return api(self.client, self.token, "PUT", f"/events/{key}/dates/{day}{q}", json=body)

    def own(self) -> dict:
        r = api(self.client, self.token, "GET", "/events/own")
        assert r.status_code == 200, r.text
        return {(e["key"], e["from_date"]): e for e in r.json()["events"]}

    def occ(self, eid) -> list:
        with self.owner.connect() as c:
            return c.execute(text("""SELECT o.*, o.original_local_date AS day FROM occurrence o WHERE event_id = :e
                                     ORDER BY start_at"""), {"e": eid}).all()

    def event(self, eid):
        return one(self.owner, "SELECT * FROM event WHERE id = :e", e=eid)

    def said(self, eid) -> int:
        """Ereignisse zum Event und seinen Terminen"""
        return one(self.owner, """SELECT count(*) FROM domain_event WHERE aggregate_id = :e
                                  OR aggregate_id IN (SELECT id FROM occurrence WHERE event_id = :e)""", e=eid)[0]

    def person(self, name: str, payload: dict, who: UUID = ADA):
        r = cmd(self.client, token_for(who), name, payload)
        assert r.status_code == 202, r.text
        return r.json()["result"]

    def edit(self, eid, scope: str = "all", occ=None, **changes) -> dict:
        """Bearbeiten wie im Formular: den gelesenen Stand mit Änderungen zurückschicken"""
        ev = self.client.get(f"/api/v1/events/{eid}", headers={"Authorization": f"Bearer {token_for(ADA)}"}).json()
        names = ("title", "description", "location", "place_id", "local_start", "duration_min", "rrule", "until_local",
                 "visibility", "rudel_ids", "invitee_ids", "responsible_ids", "capacity", "min_participants",
                 "waitlist", "allow_maybe", "rsvp_deadline_min", "participants_visibility", "allow_guests",
                 "max_guests", "color", "allow_decline_after_deadline")
        return self.person("event.update", {
            "event_id": str(eid), "generation": generation(self.owner, eid), "scope": scope,
            **({"occurrence_id": str(occ)} if occ else {}), "fields": {**{n: ev[n] for n in names}, **changes}})

    def answer(self, occ, who: UUID = MIA, status: str = "going"):
        self.person("commitment.set", {"occurrence_id": str(occ), "status": status}, who)


# ---------------------------------------------------------------- Abgleich


def test_create_update_unchanged(svc):
    r = svc.ok("a", svc.body())
    eid = r["event_id"]
    assert r["result"] == "created" and r["occurrences"] == r["changes"]["new"] == len(svc.occ(eid)) >= 9
    ev = svc.event(eid)
    assert ev.created_by is None and ev.source_name.startswith("Pytest")
    assert {o.start_at.astimezone(BERLIN).strftime("%H:%M") for o in svc.occ(eid)} == {"19:30"}
    said = svc.said(eid)
    r = svc.ok("a", svc.body())
    assert (r["event_id"], r["result"], r["skipped_fields"]) == (eid, "unchanged", [])
    after = svc.event(eid)
    assert (after.updated_at, after.generation, svc.said(eid)) == (ev.updated_at, ev.generation, said)
    r = svc.ok("a", svc.body(title="Dienst neu", location="Halle"))
    assert (r["result"], r["heavy"]) == ("updated", 0)
    assert (svc.event(eid).title, svc.event(eid).hand) == ("Dienst neu", [])
    seen = one(svc.owner, "SELECT payload FROM domain_event WHERE aggregate_id = :e AND type = 'EventUpdated'", e=eid)
    assert seen[0]["via"]["id"] == str(svc.aid)


def test_wall_time_survives_dst(svc):
    """Eine Serie über die nächste Umstellung bleibt bei der Uhrzeit, auch nach einer Verlegung."""
    until = (datetime.now(BERLIN).date() + timedelta(days=200)).isoformat()
    eid = svc.ok("dst", svc.body(until_local=until))["event_id"]
    moved = svc.ok("dst", svc.body(until_local=until, local_start=next_weekday(2, 7, 15).isoformat()))
    rows = svc.occ(eid)
    assert moved["changes"]["moved"] == len(rows)
    assert len({o.start_at.astimezone(BERLIN).utcoffset() for o in rows}) == 2
    assert {o.start_at.astimezone(BERLIN).strftime("%H:%M") for o in rows} == {"07:15"}


def test_answers_survive_and_are_no_hand_edit(svc):
    """Zusagen schreiben über Trigger in Event und Termin; das ist keine Änderung von Hand. Fällt ein Termin weg, für
    den es Antworten gibt, wird er abgesagt, nicht gelöscht: Der Dienst sieht sie unter RLS nicht."""
    eid = svc.ok("b", svc.body())["event_id"]
    occ = svc.occ(eid)[2]
    svc.answer(occ.id)
    r = svc.ok("b", svc.body(title="Dienst anders"))
    assert (r["result"], r["skipped_fields"]) == ("updated", [])
    r = svc.ok("b", svc.body(title="Dienst anders", local_start=next_weekday(3).isoformat(),
                             rrule="FREQ=WEEKLY;BYDAY=TH"))
    kept = next(o for o in svc.occ(eid) if o.id == occ.id)
    assert kept.cancelled_at and kept.cancel_reason == "Serie geändert"
    assert one(svc.owner, "SELECT status FROM commitment WHERE occurrence_id = :o", o=occ.id)[0] == "going"
    assert r["changes"]["cancelled"] == 1


def test_dry_run_writes_nothing(svc):
    r = svc.ok("dry", svc.body(), "?dry_run=true")
    assert r["result"] == "created" and svc.event(r["event_id"]) is None and svc.own() == {}
    eid = svc.ok("dry", svc.body())["event_id"]
    r = svc.ok("dry", svc.body(local_start=next_weekday(2, 8).isoformat()), "?dry_run=true")
    assert r["changes"]["moved"] and svc.occ(eid)[0].start_at.astimezone(BERLIN).hour == 19
    assert svc.delete("dry", "?dry_run=true").json()["result"] == "deleted" and svc.event(eid).deleted_at is None


def test_parallel_calls_make_one_event(svc):
    got = []
    threads = [threading.Thread(target=lambda: got.append(svc.put("p", svc.single()).json())) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(g["result"] for g in got) == ["created", *["unchanged"] * 5]
    assert len({g["event_id"] for g in got}) == 1


@pytest.mark.parametrize(("change", "code"), [
    ({"until_local": None}, "invalid_input"), ({"extra": 1}, "invalid_input"),
    ({"visibility": "private"}, "invalid_input"),
    ({"rudel_ids": [str(KASSE)]}, "invalid_rudel"), ({"rudel_ids": [str(uuid7())]}, "invalid_rudel"),
    ({"rrule": None, "until_local": None, "local_start": "2024-01-10T19:00:00"}, "event_past"),
    ({"visibility": "club", "rudel_ids": []}, "missing_scope")])
def test_refused(svc, change, code):
    r = svc.put("x", svc.body(**change))
    assert r.status_code in (403, 422) and r.json()["code"] == code, r.text


def test_scopes_and_group(client, owner, schwimmen):  # noqa: F811
    s = Svc(client, owner, schwimmen, *account(client, ["events:read"]))
    assert s.put("x", s.body()).status_code == 403
    s = Svc(client, owner, schwimmen, *account(client, [*WRITE, "events:write:club"]))
    r = s.ok("x", s.single(visibility="club", rudel_ids=[]))
    assert s.event(r["event_id"]).visibility == "club"
    s = Svc(client, owner, schwimmen, *account(client, [*WRITE, "events:write:club"], schwimmen))
    assert s.put("x", s.single(visibility="club", rudel_ids=[])).json()["code"] == "forbidden"
    assert s.put("x", s.single()).status_code == 200


def test_service_sees_no_answers_and_no_foreign_events(svc, api_engine):
    eid = svc.ok("rls", svc.body())["event_id"]
    svc.answer(svc.occ(eid)[0].id)
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.integration_id', :a, true)"), {"a": str(svc.aid)})
        for table in ("commitment", "ride", "conversation", "message", "commitment_guest"):
            assert c.execute(text(f"SELECT count(*) FROM {table}")).scalar_one() == 0, table
        assert c.execute(text("SELECT id FROM event")).scalars().all() == [UUID(eid)]
        assert c.execute(text("UPDATE event SET title = 'fremd' WHERE id <> :e"), {"e": eid}).rowcount == 0
        assert c.execute(text("DELETE FROM occurrence WHERE event_id <> :e"), {"e": eid}).rowcount == 0


def test_two_accounts_share_no_keys(svc, client, owner, schwimmen):  # noqa: F811
    eid = svc.ok("same", svc.single())["event_id"]
    other = Svc(client, owner, schwimmen, *account(client, WRITE))
    assert other.delete("same").status_code == 404
    assert other.ok("same", other.single())["event_id"] != eid


# ---------------------------------------------------------------- Hand gewinnt


def test_hand_wins_per_field_until_handed_back(svc):
    eid = svc.ok("h", svc.body())["event_id"]
    # wie das Formular: gleiche Regel, anders geschrieben
    svc.edit(eid, title="Dienst von Hand", rrule="FREQ=WEEKLY;INTERVAL=1;BYDAY=WE")
    assert svc.event(eid).hand == ["title"]
    r = svc.ok("h", svc.body(title="Dienst v2", location="Bad"))
    assert (r["result"], r["skipped_fields"]) == ("updated", ["title"])
    assert (svc.event(eid).title, svc.event(eid).location) == ("Dienst von Hand", "Bad")
    assert svc.own()[("h", None)]["hand"] == ["title"]
    ev = svc.client.get(f"/api/v1/events/{eid}", headers={"Authorization": f"Bearer {token_for(ADA)}"}).json()
    assert ev["source"] == {"name": svc.event(eid).source_name, "active": True, "hand": ["title"]}
    svc.person("event.follow_source", {"event_id": eid})
    assert svc.ok("h", svc.body(title="Dienst v2", location="Bad"))["skipped_fields"] == []
    assert svc.event(eid).title == "Dienst v2"
    r = cmd(svc.client, token_for(MIA), "event.follow_source", {"event_id": eid})
    assert r.status_code == 403


def test_single_event_changed_at_its_date(svc):
    """Ohne Serie schreibt die App Abweichungen an den Einzeltermin; der Abgleich darf sie nicht zurücksetzen."""
    eid = svc.ok("e1", svc.single())["event_id"]
    occ = svc.occ(eid)[0]
    at = (occ.start_at + timedelta(days=1)).astimezone(BERLIN).replace(tzinfo=None)
    svc.person("occurrence.update", {"occurrence_id": str(occ.id), "title": "Dienst Bus",
                                      "local_start": at.isoformat()})
    r = svc.ok("e1", svc.single(location="Bad"))
    assert (r["result"], r["changes"]["moved"], r["skipped_fields"]) == ("updated", 0, ["local_start", "title"])

    def shown():
        with svc.owner.connect() as c:
            return tuple(c.execute(text("""SELECT coalesce(o.title_override, e.title), e.location, o.start_at
                                           FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o"""),
                                   {"o": occ.id}).one())

    assert shown() == ("Dienst Bus", "Bad", occ.start_at + timedelta(days=1))
    svc.person("event.follow_source", {"event_id": eid})
    assert shown()[0] == "Dienst Bus", "bis zum nächsten Abgleich"
    assert svc.ok("e1", svc.single(location="Bad"))["skipped_fields"] == []
    assert shown() == ("Dienst-Serie", "Bad", occ.start_at)


def test_handed_back_dates_follow_the_series(svc):
    eid = svc.ok("hb", svc.body())["event_id"]
    moved, cancelled = svc.occ(eid)[1:3]
    at = (moved.start_at + timedelta(hours=2)).astimezone(BERLIN).replace(tzinfo=None)
    svc.person("occurrence.update", {"occurrence_id": str(moved.id), "title": "Dienst x",
                                      "local_start": at.isoformat()})
    svc.person("occurrence.set_responsibles", {"occurrence_id": str(moved.id), "member_ids": [str(TOM)]})
    svc.person("occurrence.cancel", {"occurrence_id": str(cancelled.id), "reason": "Sturm"})
    svc.person("event.follow_source", {"event_id": eid})
    now = {o.id: o for o in svc.occ(eid)}
    assert (now[moved.id].start_at, now[moved.id].title_override, now[moved.id].hand) == (moved.start_at, None, [])
    assert one(svc.owner, "SELECT count(*) FROM occurrence_responsible WHERE occurrence_id = :o", o=moved.id)[0] == 0
    assert (now[cancelled.id].cancel_reason, now[cancelled.id].hand) == ("Sturm", ["cancelled"])


def test_series_fields_go_together(svc):
    eid = svc.ok("g", svc.body())["event_id"]
    svc.edit(eid, local_start=next_weekday(2, 18).isoformat())
    r = svc.ok("g", svc.body(rrule="FREQ=WEEKLY;BYDAY=TH", local_start=next_weekday(3).isoformat()))
    assert set(r["skipped_fields"]) == {"local_start", "rrule"}
    assert {o.start_at.astimezone(BERLIN).strftime("%a %H") for o in svc.occ(eid)} == {"Wed 18"}


def test_single_date_by_hand_and_deleted(svc):
    """Verlegt, abgesagt, gelöscht: Der Dienst ändert daran nichts, und der nächtliche Lauf legt nichts wieder an."""
    eid = svc.ok("d", svc.body())["event_id"]
    moved, cancelled, gone = svc.occ(eid)[1:4]
    at = (moved.start_at + timedelta(hours=1)).astimezone(BERLIN).replace(tzinfo=None)
    svc.person("occurrence.update", {"occurrence_id": str(moved.id), "local_start": at.isoformat()})
    svc.person("occurrence.cancel", {"occurrence_id": str(cancelled.id), "reason": "Sturm"})
    svc.person("occurrence.delete", {"occurrence_id": str(gone.id)})
    svc.ok("d", svc.body(local_start=next_weekday(2, 8).isoformat()))
    now = {o.day: o for o in svc.occ(eid)}
    assert now[moved.day].start_at == moved.start_at + timedelta(hours=1)
    assert now[cancelled.day].cancel_reason == "Sturm" and gone.day not in now
    assert svc.date("d", cancelled.day, {}).json()["skipped_fields"] == ["cancelled"]
    assert svc.date("d", gone.day, {}).json()["code"] == "removed_by_club"
    own = svc.own()[("d", None)]
    assert own["removed_dates"] == [gone.day.isoformat()]
    assert {(d["date"], *d["hand"]) for d in own["dates"]} == {(moved.day.isoformat(), "time"),
                                                               (cancelled.day.isoformat(), "cancelled")}


def test_split_keeps_the_key_on_both_parts(svc):
    eid = svc.ok("s", svc.body())["event_id"]
    cut = svc.occ(eid)[4]
    new = svc.edit(eid, "this_and_following", cut.id, title="Dienst Teil 2",
                   local_start=f"{cut.day}T18:00:00")["event_id"]
    assert new != eid and svc.event(new).source_name == svc.event(eid).source_name
    assert set(svc.event(new).hand) == {"title", "local_start", "rrule", "until_local"}
    r = svc.ok("s", svc.body(title="Dienst alle", location="Bad"))
    assert r["result"] == "updated" and "title" in r["skipped_fields"]
    assert [(svc.event(e).title, svc.event(e).location) for e in (eid, new)] == [("Dienst alle", "Bad"),
                                                                                ("Dienst Teil 2", "Bad")]
    days = [o.day for e in (eid, new) for o in svc.occ(e)]
    assert len(days) == len(set(days)), "kein Tag doppelt"
    assert {o.start_at.astimezone(BERLIN).hour for o in svc.occ(new)} == {18}
    assert svc.own()[("s", cut.day.isoformat())]["event_id"] == new


def test_club_deleted_or_moved_to_private(svc):
    eid = svc.ok("weg", svc.body())["event_id"]
    svc.person("event.delete", {"event_id": eid})
    for r in (svc.put("weg", svc.body()), svc.delete("weg")):
        assert (r.status_code, r.json()["code"]) == (409, "removed_by_club")
    assert svc.own()[("weg", None)]["state"] == "removed_by_club"
    eid = svc.ok("privat", svc.single())["event_id"]
    svc.edit(eid, visibility="private", rudel_ids=[], responsible_ids=[str(ADA)], title="Dienst geheim")
    assert svc.put("privat", svc.single()).json()["code"] == "removed_by_club"
    assert "geheim" not in json.dumps(list(svc.own().values()))
    svc.person("event.delete", {"event_id": eid})
    assert "geheim" not in json.dumps(list(svc.own().values())), "auch nach dem Löschen nicht"


# ---------------------------------------------------------------- Zurückziehen


def test_withdraw_and_come_back(svc):
    eid = svc.ok("w", svc.single())["event_id"]
    assert svc.delete("w").json()["result"] == "deleted"
    assert svc.event(eid).deleted_at and svc.own()[("w", None)]["state"] == "withdrawn"
    again = svc.ok("w", svc.single())
    assert again["result"] == "created" and again["event_id"] != eid
    occ = svc.occ(again["event_id"])[0]
    svc.answer(occ.id)
    assert svc.delete("w").json()["result"] == "cancelled"
    assert svc.occ(again["event_id"])[0].cancelled_at
    r = svc.ok("w", svc.single())
    assert (r["result"], r["event_id"], r["changes"]["restored"]) == ("updated", again["event_id"], 1)
    assert svc.occ(again["event_id"])[0].cancelled_at is None


def test_withdrawn_series_ends(svc):
    eid = svc.ok("ws", svc.body())["event_id"]
    svc.answer(svc.occ(eid)[1].id)
    assert svc.delete("ws").json()["result"] == "cancelled"
    rows = svc.occ(eid)
    assert len(rows) == 1 and rows[0].cancelled_at, "nur der Termin mit Antwort bleibt, abgesagt"
    assert svc.delete("ws").json()["result"] == "unchanged"
    r = svc.ok("ws", svc.body())
    assert r["result"] == "updated" and r["occurrences"] >= 9


def test_club_cancellation_is_not_taken_back(svc):
    eid = svc.ok("c", svc.single())["event_id"]
    occ = svc.occ(eid)[0]
    svc.person("occurrence.cancel", {"occurrence_id": str(occ.id), "reason": "Bad zu"})
    svc.ok("c", svc.single(title="Dienst c2"))
    assert svc.occ(eid)[0].cancel_reason == "Bad zu"


# ---------------------------------------------------------------- Einzelne Termine, Verantwortliche


def test_dates_follow_the_series_again(svc):
    eid = svc.ok("t", svc.body())["event_id"]
    day = svc.occ(eid)[1].day
    r = svc.date("t", day, {"title": "Dienst Test", "local_start": f"{day}T20:15:00", "duration_min": 30,
                            "responsible_ids": [str(TOM)]})
    assert r.status_code == 200 and r.json()["result"] == "updated", r.text
    o = svc.occ(eid)[1]
    assert (o.title_override, o.start_at.astimezone(BERLIN).strftime("%H:%M"), o.hand) == ("Dienst Test", "20:15", [])
    assert (o.end_at - o.start_at) == timedelta(minutes=30)
    svc.ok("t", svc.body(local_start=next_weekday(2, 9).isoformat()))
    assert svc.occ(eid)[1].start_at == o.start_at, "ein eigens verlegter Termin zieht nicht mit"
    assert svc.date("t", day, {"cancelled": True, "reason": "Wettkampf"}).json()["result"] == "updated"
    assert svc.date("t", day, {"cancelled": True, "reason": "Wettkampf"}).json()["result"] == "unchanged"
    assert svc.date("t", day, {}).json()["result"] == "updated"
    o = next(x for x in svc.occ(eid) if x.day == day)
    assert (o.title_override, o.cancelled_at, o.start_at.astimezone(BERLIN).hour) == (None, None, 9)
    assert svc.date("t", day + timedelta(days=1), {}).status_code == 404
    svc.ok("t1", svc.single())
    one_day = next_weekday(2).date()
    assert svc.date("t1", one_day, {"title": "Dienst"}).json()["code"] == "single_event"
    assert svc.date("t1", one_day, {"cancelled": True, "reason": "fällt aus"}).json()["result"] == "updated"


def test_responsible_only_from_the_audience(svc, owner, client, schwimmen):  # noqa: F811
    outside = make_member(owner, "dienst-aussen")
    r = svc.ok("v", svc.single(responsible_ids=[str(MIA), str(outside), str(uuid7())]))
    assert len(r["unknown_people"]) == 2 and str(outside) in r["unknown_people"]
    with owner.connect() as c:
        assert c.execute(text("SELECT member_id FROM event_responsible WHERE event_id = :e"),
                         {"e": r["event_id"]}).scalars().all() == [MIA]
    s = Svc(client, owner, schwimmen, *account(client, WRITE))
    assert s.put("v", s.single(responsible_ids=[str(MIA)])).json()["code"] == "missing_scope"


def test_responsible_notices_are_bundled(svc, owner):
    eid = svc.ok("n", svc.body())["event_id"]
    for o in svc.occ(eid)[:3]:
        assert svc.date("n", o.day, {"responsible_ids": [str(MIA)]}).status_code == 200
        wait_dispatched(owner, o.id)
    alone = svc.ok("n1", svc.single(title="Dienst einzeln", responsible_ids=[str(TOM)]))
    wait_dispatched(owner, UUID(alone["event_id"]))
    assert service_events.bundle_once(datetime.now(UTC), svc.aid) == 0, "erst nach zehn ruhigen Minuten"
    assert service_events.bundle_once(datetime.now(UTC) + timedelta(minutes=11), svc.aid) == 2
    assert service_events.bundle_once(datetime.now(UTC) + timedelta(minutes=11), svc.aid) == 0
    with owner.connect() as c:
        made = {str(r.payload["member_id"]): r for r in c.execute(text("""
            SELECT aggregate_id, payload FROM domain_event WHERE type = 'ResponsiblesBundled'
              AND payload->>'name' = :n"""), {"n": svc.event(eid).source_name})}
    assert (made[str(MIA)].payload["count"], made[str(TOM)].payload["count"]) == (3, 1)
    for r in made.values():
        wait_dispatched(owner, r.aggregate_id)
    with owner.connect() as c:
        bell = c.execute(text("""SELECT member_id, body, target_url AS url FROM notification
                                 WHERE type = 'responsible_assigned'
                                 AND created_at > now() - interval '2 minutes' AND member_id = ANY(:m)"""),
                         {"m": [MIA, TOM]}).all()
    mine = [b for b in bell if b.member_id == MIA and "3 Terminen" in (b.body or "")]
    assert len(mine) == 1 and mine[0].url == "/kalender"
    assert any(b.member_id == TOM and "Dienst einzeln" in (b.body or "") for b in bell)


def test_quiet_creation_tells_nobody(svc, owner):
    quiet = svc.ok("q", svc.single(title="Dienst leise", quiet=True, responsible_ids=[str(TOM)]))["event_id"]
    loud = svc.ok("l", svc.single(title="Dienst laut"))["event_id"]
    for e in (quiet, loud):
        wait_dispatched(owner, UUID(e))
    with owner.connect() as c:
        told = {e: c.execute(text("SELECT count(*) FROM notification WHERE target_url LIKE '%' || :o || '%'"),
                             {"o": str(svc.occ(e)[0].id)}).scalar_one() for e in (quiet, loud)}
    assert told[quiet] == 0 < told[loud]


# ---------------------------------------------------------------- Notbremse, Mengen, Widerruf


def test_brake_counts_calls_and_answers(svc):
    eid = svc.ok("k", svc.body())["event_id"]
    assert svc.ok("k", svc.body(local_start=next_weekday(2, 8).isoformat()))["heavy"] == 1
    for o in svc.occ(eid)[:3]:
        svc.answer(o.id)
    assert svc.ok("k", svc.body(local_start=next_weekday(2, 9).isoformat()))["heavy"] == 3


def test_brake_stops_until_released(svc, client, owner):
    def seed(n: int) -> None:
        with owner.begin() as c:
            c.execute(text("INSERT INTO event_source_write (account_id, created, heavy) VALUES (:a, false, :n)"),
                      {"a": svc.aid, "n": n})

    eid = svc.ok("br", svc.single())["event_id"]
    seed(29)
    assert svc.put("br", svc.single(title="Dienst sanft")).status_code == 200, "Titel zählt nicht"
    r = svc.put("br", svc.single(local_start=next_weekday(2, 8).isoformat()), "?dry_run=true")
    assert r.json()["code"] == "bulk_change"
    assert one(owner, "SELECT events_blocked_at FROM service_account WHERE id = :a", a=svc.aid)[0] is None
    r = svc.put("br", svc.single(local_start=next_weekday(2, 8).isoformat()))
    assert (r.status_code, r.json()["code"]) == (429, "bulk_change")
    assert svc.occ(eid)[0].start_at.astimezone(BERLIN).hour == 19, "nichts davon gilt"
    assert svc.put("br", svc.single(title="Dienst egal")).json()["code"] == "bulk_change"
    assert one(owner, "SELECT count(*) FROM domain_event WHERE type = 'ServiceEventsBlocked' AND aggregate_id = :a",
               a=svc.aid)[0] == 1
    wait_dispatched(owner, svc.aid)
    name = one(owner, "SELECT name FROM service_account WHERE id = :a", a=svc.aid)[0]
    assert one(owner, """SELECT count(*) FROM notification WHERE type = 'service_events_blocked' AND member_id = :m
                         AND title LIKE :n || '%'""", m=ADA, n=name)[0] == 1
    shown = next(a for a in admin(client, "GET", "").json()["accounts"] if a["id"] == str(svc.aid))
    assert shown["events_blocked_at"] and shown["events"] == 1
    assert admin(client, "POST", f"/accounts/{svc.aid}/release-events", who=MIA).status_code == 403
    assert admin(client, "POST", f"/accounts/{svc.aid}/release-events").json()["released"] is True
    seed(50)
    assert svc.put("br", svc.single(local_start=next_weekday(2, 8).isoformat())).status_code == 200


def test_limits(svc, owner):
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event_source_write (account_id, created, heavy)
                          SELECT :a, false, 0 FROM generate_series(1, 60)"""), {"a": svc.aid})
    r = svc.put("m", svc.single())
    assert (r.status_code, r.json()["code"], r.headers["Retry-After"]) == (429, "event_limit", "60")


def test_revoking_ends_writing_at_once(svc, client):
    svc.ok("r", svc.single())
    assert admin(client, "PATCH", f"/accounts/{svc.aid}", json={"scopes": ["events:read"]}).status_code == 200
    assert svc.put("r", svc.single(title="Dienst zu spät")).status_code == 403
    assert admin(client, "PATCH", f"/accounts/{svc.aid}", json={"scopes": WRITE, "disabled": True}).status_code == 200
    assert svc.put("r", svc.single(title="Dienst zu spät")).status_code in (401, 403)


# ---------------------------------------------------------------- Entfernen und übernehmen


def test_removing_the_account(client, owner, schwimmen):  # noqa: F811
    for how, left in (("keep", True), ("cancel", False)):
        s = Svc(client, owner, schwimmen, *account(client, WRITE))
        eid = s.ok("e", s.single())["event_id"]
        private = s.ok("privat", s.single())["event_id"]
        s.edit(private, visibility="private", rudel_ids=[], responsible_ids=[str(ADA)])
        assert admin(client, "DELETE", f"/accounts/{s.aid}?events={how}").status_code == 200
        assert s.event(private).deleted_at is None, "den hat der Verein übernommen"
        ev = s.event(eid)
        assert (ev.deleted_at is None) is left and ev.source_name
        if left:
            s.edit(eid, title="Dienst gehört dem Verein")
            r = cmd(client, token_for(ADA), "event.follow_source", {"event_id": eid})
            assert (r.status_code, r.json()["code"]) == (409, "no_source")


def test_plugin_uses_its_own_ids_and_can_come_back(client, owner, slug, schwimmen):  # noqa: F811
    doc = calendar(slug, scopes=["events:read", "events:write"], **PLAIN)
    done = install(client, doc, group_ids=[str(schwimmen)])
    pid, aid = one(owner, "SELECT id, account_id FROM plugin WHERE slug = :s", s=slug)
    s = Svc(client, owner, schwimmen, aid, done["token"])
    consent(owner, pid, MIA)
    with owner.connect() as c:
        subject = c.execute(text("SELECT subject FROM plugin_subject WHERE plugin_id = :p AND member_id = :m"),
                            {"p": pid, "m": MIA}).scalar_one_or_none()
    people = [str(subject or uuid7()), str(MIA)]
    r = s.ok("e", s.single(responsible_ids=people))
    assert str(MIA) in r["unknown_people"], "eine Mitglieds-ID ist keine Kennung"
    if subject:
        assert str(subject) not in r["unknown_people"]
    other = one(owner, """SELECT id FROM rudel WHERE visibility <> 'private' AND archived_at IS NULL AND id <> :r
                          LIMIT 1""",
                r=schwimmen)[0]
    assert s.put("f", s.single(rudel_ids=[str(other)])).json()["code"] == "invalid_rudel"
    ok(call(client, "DELETE", f"/{slug}"))
    with owner.begin() as c:
        c.execute(text("DELETE FROM plugin WHERE id = :p"), {"p": pid})
        c.execute(text("DELETE FROM service_account WHERE id = :a"), {"a": aid})
    done = install(client, doc, group_ids=[str(schwimmen)])
    aid = one(owner, "SELECT account_id FROM plugin WHERE slug = :s", s=slug)[0]
    shown = next(p for p in ok(call(client, "GET"))["plugins"] if p["slug"] == slug)
    assert shown["events"]["earlier"] == 1
    assert ok(call(client, "POST", f"/{slug}/adopt-events"))["adopted"] == 1
    s = Svc(client, owner, schwimmen, aid, done["token"])
    assert s.ok("e", s.single(title="Dienst wieder da"))["event_id"] == r["event_id"]
