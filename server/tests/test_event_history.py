"""Änderungsverlauf am Termin (F-EVT-02 AK6): vorher und nachher aus dem Protokoll der Ereignisse, eine Zeile je
Änderung, nur für Personen, die den Termin bearbeiten dürfen; über geteilte Serien hinweg; Anonymisierte ohne Namen."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle

from .conftest import PERSONAS, token_for
from .test_events import (  # noqa: F401
    _own_series,
    cmd,
    create,
    fields,
    generation,
    next_weekday,
    occurrences,
    schwimmen,
)

ADA, TOM, MIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole"))


def get(client, who: UUID, oid: UUID):
    return client.get(f"/api/v1/occurrences/{oid}/history", headers={"Authorization": f"Bearer {token_for(who)}"})


def history(client, oid: UUID, who: UUID = ADA) -> list[dict]:
    r = get(client, who, oid)
    assert r.status_code == 200, r.text
    return r.json()["entries"]


def done(r) -> None:
    assert r.status_code == 202, r.text


def update(client, owner, eid, who: UUID = ADA, **kw) -> None:
    extra = {k: kw.pop(k) for k in ("scope", "occurrence_id") if k in kw}
    done(cmd(client, token_for(who), "event.update", {
        "event_id": str(eid), "generation": generation(owner, eid),
        "fields": fields(kw.pop("rudel"), kw.pop("start", next_weekday(2)), **kw), **extra}))


def test_single_changes_with_before_and_after(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen, location="Halle 1", capacity=10)
    o = occurrences(owner, eid)[3]
    assert history(client, o.id) == [], "das Anlegen ist keine Änderung"
    with owner.connect() as c:
        name = c.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": ADA}).scalar_one()
    done(cmd(client, ada, "occurrence.update", {"occurrence_id": str(o.id), "title": "Techniktraining",
                                                "location": "Halle 2", "capacity": 8}))
    done(cmd(client, ada, "occurrence.update", {"occurrence_id": str(o.id), "duration_min": 90}))
    done(cmd(client, ada, "occurrence.update", {"occurrence_id": str(o.id), "description": "Nur der Text"}))
    done(cmd(client, ada, "occurrence.cancel", {"occurrence_id": str(o.id), "reason": "Halle gesperrt"}))
    done(cmd(client, ada, "occurrence.uncancel", {"occurrence_id": str(o.id)}))
    h = history(client, o.id)
    assert [(e["cancelled"], e["reason"]) for e in h] == [(False, None), (True, "Halle gesperrt"), (None, None),
                                                         (None, None)]
    assert h[3]["changes"] == {"title": ["Pytest-Serie", "Techniktraining"], "location": ["Halle 1", "Halle 2"],
                               "capacity": [10, 8]}
    old, new = h[2]["changes"]["time"]
    assert old[0] == new[0] and old[1] < new[1]
    assert all(e["by"] == str(ADA) and e["name"] == name and e["service"] is None and not e["series"] for e in h)
    # die anderen Termine der Serie betrifft das nicht
    assert history(client, occurrences(owner, eid)[4].id) == []


def test_series_changes_are_one_entry_and_survive_a_split(client, owner, schwimmen):
    eid, _ = create(client, owner, schwimmen, location="Halle 1", capacity=10)
    update(client, owner, eid, rudel=schwimmen, title="Neuer Titel", location="Freibad", capacity=20,
           start=next_weekday(2, 18, 0))
    before, at = occurrences(owner, eid)[1], occurrences(owner, eid)[5]
    h = history(client, at.id)
    assert len(h) == 1 and h[0]["series"]
    assert {k: v for k, v in h[0]["changes"].items() if k != "time"} == {
        "title": ["Pytest-Serie", "Neuer Titel"], "location": ["Halle 1", "Freibad"], "capacity": [10, 20]}
    assert h[0]["changes"]["time"][0] != h[0]["changes"]["time"][1]
    update(client, owner, eid, rudel=schwimmen, title="Ab hier anders", location="Freibad", capacity=20,
           start=next_weekday(2, 18, 0), scope="this_and_following", occurrence_id=str(at.id))
    with owner.connect() as c:
        assert c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": at.id}).scalar() != eid
        until = c.execute(text("SELECT until_local FROM event WHERE id = :e"), {"e": eid}).scalar_one()
    # danach geht es in der alten Serie weiter: gehört nur noch zu deren Terminen
    update(client, owner, eid, rudel=schwimmen, title="Nur die alte Serie", location="Freibad", capacity=20,
           start=next_weekday(2, 18, 0), until_local=until.isoformat())
    titles = lambda oid: [e["changes"].get("title") for e in history(client, oid)]  # noqa: E731
    assert titles(at.id) == [["Neuer Titel", "Ab hier anders"], ["Pytest-Serie", "Neuer Titel"]]
    assert titles(before.id) == [["Neuer Titel", "Nur die alte Serie"], ["Pytest-Serie", "Neuer Titel"]]


def test_only_who_may_edit(client, owner, schwimmen, api_engine):
    eid, ada = create(client, owner, schwimmen)
    first, second = occurrences(owner, eid)[:2]
    done(cmd(client, ada, "occurrence.update", {"occurrence_id": str(first.id), "title": "Geändert"}))
    assert client.get(f"/api/v1/occurrences/{first.id}/history").status_code == 401
    r = get(client, MIA, first.id)
    assert r.status_code == 403 and r.json()["code"] == "forbidden"
    done(cmd(client, ada, "occurrence.set_responsibles", {"occurrence_id": str(first.id), "member_ids": [str(MIA)]}))
    assert len(history(client, first.id, MIA)) == 1, "verantwortlich nur für diesen Termin"
    assert get(client, MIA, second.id).status_code == 403
    # die Funktion prüft selbst, nicht nur der Endpunkt
    with api_engine.begin() as c:
        def rows(m):
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": m})
            return c.execute(text("SELECT count(*) FROM cf_occurrence_history(:o)"), {"o": first.id}).scalar_one()
        assert rows(str(MIA)) > 0 and rows(str(OLE)) == 0 and rows("") == 0


def test_older_events_name_the_field_and_former_members_nothing(client, owner, schwimmen):
    eid, ada = create(client, owner, schwimmen)
    o = occurrences(owner, eid)[0]
    done(cmd(client, ada, "occurrence.update", {"occurrence_id": str(o.id), "title": "Geändert"}))
    with owner.begin() as c:
        c.execute(text("""UPDATE domain_event SET payload = payload - 'changes',
                            actor_id = (SELECT id FROM member WHERE anonymized_at IS NOT NULL LIMIT 1)
                          WHERE aggregate_id = :o AND type = 'OccurrenceChanged'"""), {"o": o.id})
    (e,) = history(client, o.id)
    assert e["changes"] == {"title": None} and e["name"] is None
    assert lifecycle.EVENT_RETENTION.days >= 365


@pytest.mark.parametrize("path", ["nicht-da", "00000000-0000-7000-8000-000000000000"])
def test_unknown_occurrence(client, path):
    assert get(client, ADA, path).status_code in (404, 422)
