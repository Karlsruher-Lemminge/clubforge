"""Terminvorschau offener Gruppen (Migration 0032): opt-in je Gruppe, nur Titel und Zeit, Fenster heute … +90 Tage.

Ein gemeinsamer Bucket für alle Mitglieder; dass Mitglieder ihre eigene Gruppe nicht als Vorschau sehen und nach dem
Beitritt keine Dubletten entstehen, regelt die App (Abfrage Q_EVENT_PREVIEWS, E2E 34).
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
import yaml
from sqlalchemy import text

from clubforge.authz import preview_id
from clubforge.ids import uuid7

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import sync_until
from .test_chats import cmd, code, ok

ADA, TOM, MIA, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "eva"))
# Was eine Vorschau enthalten darf (Brief/SPEC F-EVT-07): Titel, Zeit, Absage und die Gruppe (als ID; Name, Farbe und
# Sichtbarkeit kommen aus dem Stream rudel_public). Kein Ort, keine Beschreibung, keine Personen.
ALLOWED = {"id", "occurrence_id", "rudel_id", "title", "all_day", "start_at", "end_at", "cancelled_at", "updated_at"}
SYNC_CONFIG = Path("/app/sync-config.yaml")
PLACE = "Geheimer Steg (fiktiv)"
RUDEL: list[UUID] = []
EVENTS: list[UUID] = []


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        p = {"r": RUDEL, "e": EVENTS}
        for sql in ("DELETE FROM occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",
                    "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e) OR rudel_id = ANY(:r)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_membership WHERE rudel_id = ANY(:r)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:r)",
                    "DELETE FROM rudel WHERE id = ANY(:r)"):
            c.execute(text(sql), p)


def group(owner, preview: bool = False, visibility: str = "open") -> UUID:
    """Gruppe mit Tom als Admin (Mia, Eva und Ada sind nicht Mitglied)."""
    rid = uuid7()
    RUDEL.append(rid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel (id, name, slug, color, icon, visibility, preview_events)
                          VALUES (:r, :n, :s, '#0f8b8d', 'schwimmen', :v, :p)"""),
                  {"r": rid, "n": f"Pytest Vorschau {str(rid)[-6:]}", "s": f"pytest-vorschau-{rid}", "v": visibility,
                   "p": preview})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'admin')"),
                  {"i": uuid7(), "r": rid, "m": TOM})
    return rid


def occurrences(owner, rid: UUID, starts: list[datetime], visibility: str = "rudel") -> tuple[UUID, list[UUID]]:
    """Ein Termin an die Gruppe mit Ort und Beschreibung und je Beginn ein Einzeltermin."""
    eid = uuid7()
    EVENTS.append(eid)
    oids = []
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, description, location, local_start, duration_min, visibility,
                                             created_by)
                          VALUES (:e, 'Pytest-Vorschau', 'Nur für Mitglieder', :loc, :s, 60, :v, :tom)"""),
                  {"e": eid, "loc": PLACE, "s": starts[0].replace(tzinfo=None), "v": visibility, "tom": TOM})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": rid})
        for s in starts:
            oid = uuid7()
            oids.append(oid)
            c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                              VALUES (:o, :e, :d, :s, :end)"""),
                      {"o": oid, "e": eid, "d": s.date(), "s": s, "end": s + timedelta(hours=1)})
    return eid, oids


def previews(owner, rid: UUID) -> dict[UUID, dict]:
    with owner.connect() as c:
        return {r["occurrence_id"]: dict(r) for r in c.execute(
            text("SELECT * FROM event_preview WHERE rudel_id = :r"), {"r": rid}).mappings()}


def set_preview(client, who: UUID, rid: UUID, on: bool):
    return cmd(client, who, "rudel.update", {"rudel_id": str(rid), "preview_events": on})


def soon(days: float = 3) -> datetime:
    return datetime.now(UTC) + timedelta(days=days)


def test_preview_only_with_opt_in_and_never_private(client, owner):
    rid = group(owner)
    _, (oid,) = occurrences(owner, rid, [soon()])
    assert previews(owner, rid) == {}  # Standard aus
    assert code(set_preview(client, MIA, rid, True)) == "forbidden"  # nur Gruppen- und Vereins-Admins
    ok(set_preview(client, TOM, rid, True))
    rows = previews(owner, rid)
    assert set(rows) == {oid} and rows[oid]["id"] == preview_id(oid, rid)
    # privat: Vorschau geht aus und lässt sich nicht wieder einschalten (Ada als Mitglied, sonst sähe sie die nun
    # private Gruppe nicht mehr)
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :m)"),
                  {"i": uuid7(), "r": rid, "m": ADA})
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "private"}))
    with owner.connect() as c:
        assert c.execute(text("SELECT preview_events FROM rudel WHERE id = :r"), {"r": rid}).scalar() is False
    assert previews(owner, rid) == {}
    r = set_preview(client, TOM, rid, True)
    assert r.status_code == 422 and "Private" in r.json()["detail"]
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "request"}))  # auf Anfrage geht
    ok(set_preview(client, TOM, rid, True))
    assert set(previews(owner, rid)) == {oid}
    ok(set_preview(client, TOM, rid, False))
    assert previews(owner, rid) == {}


def test_only_the_window_from_today(owner):
    rid = group(owner, preview=True)
    berlin = ZoneInfo("Europe/Berlin")
    midnight = datetime.now(berlin).replace(hour=0, minute=0, second=0, microsecond=0)
    starts = [midnight - timedelta(minutes=1), midnight + timedelta(minutes=1), soon(89), soon(91)]
    _, oids = occurrences(owner, rid, starts)
    assert set(previews(owner, rid)) == {oids[1], oids[2]}  # gestern und nach 90 Tagen nicht
    with owner.begin() as c:  # der Worker rückt das Fenster nach: ein Termin, der jetzt in der Vergangenheit liegt
        c.execute(text("UPDATE occurrence SET start_at = start_at - interval '1 day' WHERE id = :o"), {"o": oids[1]})
        c.execute(text("SELECT cf_refresh_event_preview(NULL)"))
    assert set(previews(owner, rid)) == {oids[2]}


def test_preview_follows_changes(client, owner):
    rid = group(owner, preview=True)
    eid, (oid,) = occurrences(owner, rid, [soon()])
    assert previews(owner, rid)[oid]["title"] == "Pytest-Vorschau"
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now(), title_override = 'Neu' WHERE id = :o"), {"o": oid})
    row = previews(owner, rid)[oid]
    assert row["cancelled_at"] is not None and row["title"] == "Neu"
    with owner.begin() as c:  # an den ganzen Verein: alle sehen den echten Termin, keine Vorschau
        c.execute(text("UPDATE event SET visibility = 'club' WHERE id = :e"), {"e": eid})
    assert previews(owner, rid) == {}
    with owner.begin() as c:
        c.execute(text("UPDATE event SET visibility = 'rudel' WHERE id = :e"), {"e": eid})
    assert set(previews(owner, rid)) == {oid}
    with owner.begin() as c:  # gelöscht
        c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": eid})
    assert previews(owner, rid) == {}
    _, (other,) = occurrences(owner, rid, [soon(5)])
    with owner.begin() as c:  # archiviert
        c.execute(text("UPDATE rudel SET archived_at = now() WHERE id = :r"), {"r": rid})
    assert previews(owner, rid) == {}
    with owner.begin() as c:
        c.execute(text("UPDATE rudel SET archived_at = NULL WHERE id = :r"), {"r": rid})
        c.execute(text("DELETE FROM event_rudel WHERE rudel_id = :r AND event_id <> :e"), {"r": rid, "e": eid})
    assert other not in previews(owner, rid)  # Zielgruppe entfernt


def test_only_allowed_fields_reach_the_device(owner):
    """Tabelle, Stream und das, was beim Gerät ankommt: nur die erlaubten Spalten, nie Ort oder Beschreibung."""
    with owner.connect() as c:
        cols = {r[0] for r in c.execute(text("""SELECT column_name FROM information_schema.columns
                                                WHERE table_name = 'event_preview'"""))}
    assert cols <= ALLOWED, cols - ALLOWED
    streams = yaml.safe_load(SYNC_CONFIG.read_text())["streams"]
    query = streams["events_open_preview"]["query"]
    selected = {c.strip() for c in query.split(" FROM ")[0].removeprefix("SELECT ").split(",")}
    assert selected <= ALLOWED and "*" not in selected
    assert query.rstrip().endswith("auth.user_id() IN me_ok")
    rid = group(owner, preview=True)
    _, (oid,) = occurrences(owner, rid, [soon(2)])
    pid = str(preview_id(oid, rid))

    def arrived(rows: dict, data: dict) -> bool:
        return pid in rows["event_preview"]

    rows, data = sync_until(POWERSYNC, token_for(EVA), arrived)
    assert pid in rows["event_preview"], "Vorschau kommt nicht an"
    assert str(oid) not in rows["occurrence"]  # den echten Termin bekommt Eva nicht
    for row in data["event_preview"].values():
        assert set(row) <= ALLOWED, set(row) - ALLOWED
        assert PLACE not in str(row) and "Nur für Mitglieder" not in str(row)


def test_one_shared_bucket_also_for_members(owner):
    """Mitglieder bekommen dieselbe Vorschau wie alle (ein Bucket) und dazu den echten Termin; die App zeigt dann nur
    den echten (Q_EVENT_PREVIEWS schließt eigene Gruppen und bekannte Einzeltermine aus)."""
    rid = group(owner, preview=True)
    _, (oid,) = occurrences(owner, rid, [soon(4)])
    pid = str(preview_id(oid, rid))
    rows, _ = sync_until(POWERSYNC, token_for(TOM),
                         lambda r, d: pid in r["event_preview"] and str(oid) in r["occurrence"])
    assert pid in rows["event_preview"] and str(oid) in rows["occurrence"]
