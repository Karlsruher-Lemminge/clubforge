"""Teilnehmerliste exportieren (SPEC.md F-RSVP-05 AK2, § 4.3): Rechte, Spalten, Excel-Format, Schutz vor Formeln,
Audit."""

import csv
import io
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import stable, uuid7
from clubforge.participants import HEADER

from .conftest import PERSONAS, token_for

ADA, TOM, MIA, OLE, PIA, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole", "pia", "eva"))
SCHWIMMEN = stable("rudel", "schwimmen")
STARTED = datetime.now(UTC)
EVENTS: list[UUID] = []


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        occs = list(c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS}).scalars())
        p = {"e": EVENTS, "o": occs, "s": STARTED}
        for sql in ("DELETE FROM ride_passenger WHERE ride_id IN (SELECT id FROM ride WHERE occurrence_id = ANY(:o))",
                    "DELETE FROM ride WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM commitment_guest WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_responsible WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)", "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)", "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM audit_log WHERE action = 'participants.export' AND at >= :s"):
            c.execute(text(sql), p)


@pytest.fixture(scope="module")
def occ(owner) -> UUID:
    """Termin im Rudel Schwimmen (Admin: Tom), verantwortlich Ole; Zusagen, Gast, Warteliste, Absage, Fahrt."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC).replace(microsecond=0) + timedelta(days=3)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by, allow_guests,
                                             max_guests)
                          VALUES (:e, 'Pytest-Export Training', :s, 60, 'rudel', :ole, true, 2)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "ole": OLE})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": SCHWIMMEN})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": OLE})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
        commits = [(MIA, "going", None, "=HYPERLINK(\"x\")", MIA),
                   (EVA, "waitlist", 1, "Komme später\nvielleicht", EVA),
                   (PIA, "declined", None, None, OLE), (TOM, "maybe", None, "Bringe Bälle mit; danke", TOM)]
        for m, status, pos, comment, by in commits:
            c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, waitlist_pos, comment,
                                                      set_by)
                              VALUES (:id, :o, :m, :st, :p, :c, :by)"""),
                      {"id": stable("commitment", oid, m), "o": oid, "m": m, "st": status, "p": pos, "c": comment,
                       "by": by})
        c.execute(text("""INSERT INTO commitment_guest (id, occurrence_id, commitment_id, host_member_id, pos, name,
                                                     note)
                          VALUES (:id, :o, :c, :m, 0, 'Robin (fiktiv)', 'Probetraining')"""),
                  {"id": uuid7(), "o": oid, "c": stable("commitment", oid, MIA), "m": MIA})
        rid = uuid7()
        c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                          VALUES (:id, :o, :m, :d, 'Parkplatz (fiktiv)', 3)"""),
                  {"id": rid, "o": oid, "m": MIA, "d": start - timedelta(hours=1)})
        c.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:id, :r, :m)"),
                  {"id": stable("ride_passenger", rid, TOM), "r": rid, "m": TOM})
    return oid


def get(client, who: UUID, oid: UUID):
    return client.get(f"/api/v1/occurrences/{oid}/participants.csv",
                      headers={"Authorization": f"Bearer {token_for(who)}"})


def name_of(owner, m: UUID) -> str:
    with owner.connect() as c:
        return c.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": m}).scalar_one()


def test_rights_follow_the_matrix(client, owner, occ):
    assert get(client, OLE, occ).status_code == 200  # verantwortlich
    assert get(client, TOM, occ).status_code == 200  # Rudel-Admin des Termin-Rudels
    assert get(client, ADA, occ).status_code == 404  # sieht den Termin gar nicht (nicht im Rudel)
    with owner.begin() as c:  # an den Verein: Ada sieht ihn, darf als Vereins-Admin ohne Rolle aber nicht exportieren
        c.execute(text("UPDATE event SET visibility = 'club' WHERE id = :e"), {"e": EVENTS[0]})
    try:
        assert get(client, ADA, occ).status_code == 403
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET visibility = 'rudel' WHERE id = :e"), {"e": EVENTS[0]})
    assert get(client, MIA, occ).status_code == 403  # Mitglied
    with owner.begin() as c:  # abweichende Verantwortliche des Einzeltermins
        c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                  {"i": uuid7(), "o": occ, "m": PIA})
    assert get(client, PIA, occ).status_code == 200
    assert get(client, OLE, uuid7()).status_code == 404
    assert client.get(f"/api/v1/occurrences/{occ}/participants.csv").status_code == 401


def parse(raw: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), delimiter=";"))


def test_csv_for_excel(client, owner, occ):
    r = get(client, OLE, occ)
    assert r.headers["content-type"].startswith("text/csv") and "attachment" in r.headers["content-disposition"]
    assert "pytest-export-training.csv" in r.headers["content-disposition"]
    assert r.content.startswith("\ufeff".encode()) and b"\r\n" in r.content
    header, *rows = parse(r.content)
    assert header == HEADER
    mia, tom, eva, pia = (name_of(owner, m) for m in (MIA, TOM, EVA, PIA))
    # Reihenfolge: dabei, Gast direkt dahinter, vielleicht, Warteliste, abgesagt
    assert [x[0] for x in rows] == [mia, "Robin (fiktiv) (Probetraining)", tom, eva, pia]
    assert rows[0][1:] == ["Dabei", "", "'=HYPERLINK(\"x\")", "", "1", "Fahrer:in"]  # Formel entschärft
    assert rows[1][1] == f"Gast von {mia}"
    assert rows[2][1] == "Vielleicht" and rows[2][3] == "Bringe Bälle mit; danke"
    assert rows[2][6] == f"fährt mit bei {mia}"
    assert rows[3][1:4] == ["Warteliste", "1", "Komme später vielleicht"]  # einzeilig
    assert rows[4][1] == "Abgesagt" and rows[4][4] == name_of(owner, OLE)  # gesetzt von Ole


def test_each_export_is_audited(client, owner, occ):
    get(client, TOM, occ)
    with owner.connect() as c:
        row = c.execute(text("""SELECT actor_id, target_id, after FROM audit_log WHERE action = 'participants.export'
                                AND actor_id = :t ORDER BY at DESC LIMIT 1"""), {"t": TOM}).one()
    assert row.target_id == occ and row.after["rows"] == 5


def test_tab_counts_as_formula_start():
    from clubforge.participants import _cell

    assert _cell("\t=1+1").startswith("'") and _cell("\r=1").startswith("'")


def test_restricted_list_only_for_responsible(client, owner, occ):
    """Teilnehmerliste nur für Verantwortliche: Rudel-Admins ohne diese Rolle bekommen 403 mit Begründung."""
    with owner.begin() as c:
        c.execute(text("UPDATE event SET participants_visibility = 'responsible' WHERE id = :e"), {"e": EVENTS[0]})
    try:
        r = get(client, TOM, occ)
        assert r.status_code == 403 and "nur für Verantwortliche" in r.json()["detail"]
        assert get(client, OLE, occ).status_code == 200
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET participants_visibility = 'all' WHERE id = :e"), {"e": EVENTS[0]})
