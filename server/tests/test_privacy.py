"""Datenschutz (SPEC.md § 10.4/10.5, SPEC-v2 § 3.7): Anonymisierung nach Austritt, Aufbewahrung, Datenexport,
Löschanfrage, öffentliche Seiten.

Die Anonymisierung läuft an einer eigens angelegten Person (nie an den Testpersonen) und direkt über
`lifecycle.anonymize_member`; der laufende Worker fasst sie nicht an, solange `deactivated_at` jünger als 30 Tage ist.
Zitadel ist das lokale (Volume zitadel-bootstrap im Test-Container)."""

import dataclasses
import io
import json
import os
import time
import zipfile
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError

from clubforge import club_config, files, lifecycle, markdown, member_sync, privacy, push
from clubforge.auth import Principal, create_session
from clubforge.config import settings
from clubforge.ids import stable, uuid7
from clubforge.member_source import SourceRecord
from clubforge.storage import Client
from clubforge.zitadel import Zitadel, ZitadelError, ZitadelMissing

from .conftest import PERSONAS, token_for
from .test_attachments import wait_gone
from .test_attendance import lock, race
from .test_chats import cmd, code, ok, one, wait_dispatched

ADA, TOM, MIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole", "eva"))
SCHWIMMEN = stable("rudel", "schwimmen")
EVENTS: list[UUID] = []
MEMBERS: list[UUID] = []


def q(owner, sql: str, **p) -> list:
    with owner.connect() as c:
        return c.execute(text(sql), p).all()


def auth(m: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(m)}"}


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    def clean():
        with owner.begin() as c:
            c.execute(text("DELETE FROM export_job WHERE member_id = ANY(:m)"), {"m": [MIA, EVA]})
            c.execute(text("DELETE FROM deletion_request WHERE member_id = ANY(:m)"), {"m": [MIA, EVA]})
            c.execute(text("""DELETE FROM notification
                              WHERE target_url IN ('/admin/deletion-requests', '/profile/data')"""))
            c.execute(text("""DELETE FROM notification_delivery
                              WHERE target_url IN ('/admin/deletion-requests', '/profile/data')"""))
    clean()
    yield
    clean()


def beside_worker(clean) -> None:
    """Aufräumen in einer Transaktion, während der Worker weiterläuft: Schreibt er noch etwas dazu oder verklemmen sich
    beide, von vorn."""
    for left in (2, 1, 0):
        try:
            return clean()
        except (IntegrityError, OperationalError):
            if not left:
                raise
            time.sleep(1)


def purge(owner) -> None:
    """Personen aus `make_member` und Termine aus `make_occurrence` entfernen, samt allem, was an ihnen hängt. Läuft
    nach jeder Testdatei (`conftest._made_here`): Eine übrige aktive Person verschiebt die Stichprobe
    `sample_members`."""
    if not EVENTS and not MEMBERS:
        return
    beside_worker(lambda: _purge(owner))
    EVENTS.clear()
    MEMBERS.clear()


def _purge(owner) -> None:
    with owner.begin() as c:
        occs = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS})]
        rides = [r[0] for r in c.execute(text("SELECT id FROM ride WHERE occurrence_id = ANY(:o)"), {"o": occs})]
        urls = [f"/events/{o}" for o in occs]
        p = {"e": EVENTS, "o": occs, "r": rides, "u": urls, "m": MEMBERS, "ms": [str(m) for m in MEMBERS]}
        for sql in ("DELETE FROM notification WHERE target_url = ANY(:u)",
                    "DELETE FROM notification_delivery WHERE target_url = ANY(:u)",
                    "DELETE FROM attachment WHERE created_by = ANY(:m)",
                    "DELETE FROM file WHERE uploaded_by = ANY(:m)",
                    "DELETE FROM member_sanction WHERE member_id = ANY(:m)",
                    "DELETE FROM report WHERE reporter_id = ANY(:m) OR target_author_id = ANY(:m)",
                    "DELETE FROM rules_acceptance WHERE member_id = ANY(:m)",
                    "DELETE FROM command_log WHERE member_id = ANY(:m)",
                    "DELETE FROM extension_record WHERE owner_type = 'member' AND owner_id = ANY(:m)",
                    "DELETE FROM message WHERE author_id = ANY(:m)",
                    "DELETE FROM conversation WHERE ride_id = ANY(:r)",
                    "DELETE FROM ride_passenger WHERE ride_id = ANY(:r)",
                    "DELETE FROM ride WHERE id = ANY(:r)",
                    "DELETE FROM commitment_guest WHERE occurrence_id = ANY(:o)",
                    # test_commands meldet alle Aktiven an, auch die Personen von hier
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o) OR member_id = ANY(:m)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM deletion_request WHERE member_id = ANY(:m)",
                    *(f"DELETE FROM {t} WHERE member_id = ANY(:m)" for t in lifecycle.OWN_ROWS),
                    "DELETE FROM rudel_membership WHERE member_id = ANY(:m)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:e) OR aggregate_id = ANY(:o) "
                    "OR aggregate_id = ANY(:r) OR aggregate_id = ANY(:m) OR payload->>'member_id' = ANY(:ms)",
                    "DELETE FROM audit_log WHERE actor_id = ANY(:m)",
                    "DELETE FROM sync_conflict WHERE member_ids && CAST(:m AS uuid[])",
                    "DELETE FROM member WHERE id = ANY(:m)"):
            c.execute(text(sql), p)


def make_occurrence(owner, hours: float, capacity: int | None = None) -> UUID:
    """Termin im Rudel „schwimmen“, Beginn in `hours` Stunden (negativ: vorbei), Tom verantwortlich."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC) + timedelta(hours=hours)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by, capacity,
                                             waitlist)
                          VALUES (:e, 'Pytest-Datenschutz', :s, 60, 'rudel', :tom, :cap, true)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "tom": TOM, "cap": capacity})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": SCHWIMMEN})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": TOM})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    return oid


def commit(owner, oid: UUID, m: UUID, status: str, pos: int | None = None) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, waitlist_pos, set_by)
                          VALUES (:id, :o, :m, :s, :p, :m)"""),
                  {"id": stable("commitment", oid, m), "o": oid, "m": m, "s": status, "p": pos})


def attach(c, who: UUID, owner_type: str, owner_id: UUID, purpose: str = "attachment") -> tuple[UUID, UUID]:
    """Datei mit Anhang wie nach Upload und attachment.add (ohne S3)."""
    fid, aid = uuid7(), uuid7()
    c.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, key_base)
                      VALUES (:id, :by, 'file', :p, 'application/pdf', 1234, :n, :kb)"""),
              {"id": fid, "by": who, "p": purpose, "n": f"pytest-{fid.hex[-6:]}.pdf", "kb": f"pytest/{fid}"})
    c.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name, created_by)
                      VALUES (:id, :f, :t, :o, 'file', 'application/pdf', 1234, 'Plan.pdf', :by)"""),
              {"id": aid, "f": fid, "t": owner_type, "o": owner_id, "by": who})
    return fid, aid


def make_member(owner, tag: str, *, inactive_days: float | None = None) -> UUID:
    mid = uuid7()
    MEMBERS.append(mid)
    mail = f"pytest.{tag}.{str(mid)[-8:]}@example.net"
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status, joined_year,
                                              external_id, avatar_color)
                          VALUES (:id, :d, 'Paula', 'Beispiel', :e, 'active', 2019, :x, '#123456')"""),
                  {"id": mid, "d": f"Paula {tag}", "e": mail, "x": f"PY-{mid}"})
        c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                          VALUES (:id, :m, :e, 'primary', 1)"""), {"id": uuid7(), "m": mid, "e": mail})
        if inactive_days is not None:
            c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = :d WHERE id = :m"),
                      {"d": datetime.now(UTC) - timedelta(days=inactive_days), "m": mid})
    return mid


def overdue(c, mid: UUID) -> None:
    """Austritt vor 31 Tagen, in der Transaktion des Tests (der laufende Worker sieht es nicht vor dem Commit)."""
    c.execute(text("UPDATE member SET deactivated_at = now() - interval '31 days' WHERE id = :m"), {"m": mid})


# ---------------------------------------------------------------- Anonymisierung


def test_no_deadlock_with_anonymization(owner):
    """Die Anonymisierung sperrt die Person, dann die Termine ihrer Zusagen. Wer den Termin schon hält, braucht für
    einen Fremdschlüssel noch die Zeile der Person (KEY SHARE), die darf dafür nicht gesperrt sein."""
    mid, oid = make_member(owner, "verklemmt", inactive_days=0), make_occurrence(owner, 24 * 60)
    commit(owner, oid, mid, "going")
    race(owner, lambda c: lock(c, oid),
         lambda c: lifecycle.anonymize_member(c, mid, datetime.now(UTC) + timedelta(days=31)),
         lambda c: c.execute(text("SELECT 1 FROM member WHERE id = :m FOR KEY SHARE"), {"m": mid}))
    assert q(owner, "SELECT 1 FROM member WHERE id = :m AND anonymized_at IS NOT NULL", m=mid)
    assert not q(owner, "SELECT 1 FROM commitment WHERE occurrence_id = :o", o=oid)


def source_record(ext: str, first: str = "Paula") -> SourceRecord:
    return SourceRecord(ext, first, "Wieder", True, 2019, (("primary", f"pytest.{ext.lower()}@example.net"),))


def sync(c, records: list[SourceRecord], only: list[UUID]) -> dict:
    """Plan und Übernahme wie im Abgleich, aber nur mit diesen Personen als Bestand (sonst deaktivierte er alle)."""
    current = {k: v for k, v in member_sync.load_current(c).items() if k in only}
    return member_sync.apply(c, member_sync.plan(current, records, {}), uuid7())


def test_reentry_after_anonymization_gets_a_new_member(owner):
    """H1: Tritt eine anonymisierte Person über die Quelle wieder ein, entsteht eine neue Person (die alte ID ist
    vergeben); der Abgleich läuft durch. Alles in einer Transaktion, die am Ende zurückgerollt wird."""
    ext = f"PY-H1-{str(uuid7())[-8:]}"
    old = stable("member_ext", ext)
    with owner.connect() as c:
        t = c.begin()
        try:
            sync(c, [source_record(ext)], [])
            c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days' "
                           "WHERE id = :m"), {"m": old})
            assert lifecycle.anonymize_member(c, old) is not None
            sync(c, [source_record(ext)], [old])
            rows = c.execute(text("SELECT id, status, anonymized_at FROM member WHERE external_id = :x"),
                             {"x": ext}).all()
            assert len(rows) == 1 and rows[0].id != old and rows[0].status == "active"
            assert rows[0].anonymized_at is None
        finally:
            t.rollback()


def test_unexpected_error_for_one_person_becomes_a_conflict(owner, monkeypatch):
    """H1: Ein unerwarteter Fehler bei einer Person hält die anderen nicht auf; Admins sehen einen Konflikt mit Person
    und Fehlerart."""
    good, bad = f"PY-OK-{str(uuid7())[-8:]}", f"PY-KO-{str(uuid7())[-8:]}"
    real = member_sync._set_departments

    def broken(conn, member_id, departments):
        if member_id == stable("member_ext", bad):
            raise ValueError("kaputt")
        real(conn, member_id, departments)

    monkeypatch.setattr(member_sync, "_set_departments", broken)
    with owner.connect() as c:
        t = c.begin()
        try:
            stats = sync(c, [source_record(good), source_record(bad, "Karl")], [])
            assert stats["new_conflicts"] >= 1
            assert c.execute(text("SELECT count(*) FROM member WHERE external_id = :x"), {"x": good}).scalar_one() == 1
            assert c.execute(text("SELECT count(*) FROM member WHERE external_id = :x"), {"x": bad}).scalar_one() == 0
            conflict = c.execute(text("SELECT member_ids, detail FROM sync_conflict WHERE kind = 'apply_error' "
                                      "AND key = :k"), {"k": f"ext:{bad}"}).one()
            assert conflict.member_ids == [stable("member_ext", bad)]
            assert "Karl Wieder" in conflict.detail and "ValueError" in conflict.detail
        finally:
            t.rollback()


def test_deactivated_at_follows_status(owner):
    mid = make_member(owner, "status")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": mid})
    assert q(owner, "SELECT deactivated_at FROM member WHERE id = :m", m=mid)[0][0] is not None
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": mid})
    assert q(owner, "SELECT deactivated_at FROM member WHERE id = :m", m=mid)[0][0] is None


def test_due_only_after_30_days_and_not_after_reentry(owner):
    early = make_member(owner, "frueh", inactive_days=29)
    late = make_member(owner, "spaet", inactive_days=31)
    back = make_member(owner, "zurueck", inactive_days=31)
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": back})  # Wiedereintritt
        ids = lifecycle.due(c, datetime.now(UTC))
    assert late in ids and early not in ids and back not in ids
    assert q(owner, "SELECT deactivated_at FROM member WHERE id = :m", m=back)[0][0] is None
    # in 2 Tagen ist auch die frühe Person dran
    with owner.connect() as c:
        assert early in lifecycle.due(c, datetime.now(UTC) + timedelta(days=2))


@pytest.fixture(scope="module")
def leaver(owner):
    """Person mit allem, was die Anonymisierung betrifft; deaktiviert vor 1 Tag (der Worker fasst sie nicht an)."""
    mid = make_member(owner, "weg", inactive_days=1)
    future = make_occurrence(owner, 72, capacity=1)
    past = make_occurrence(owner, -48)
    driven, passenger_of = make_occurrence(owner, 96), make_occurrence(owner, 120)
    commit(owner, future, mid, "going")
    commit(owner, future, MIA, "waitlist", 1)
    commit(owner, past, mid, "going")
    rid_own, rid_other = uuid7(), uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel_membership (id, rudel_id, member_id, role, source)
                          VALUES (:id, :r, :m, 'member', 'manual')"""),
                  {"id": stable("rudel_membership", SCHWIMMEN, mid), "r": SCHWIMMEN, "m": mid})
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
                          VALUES (:id, :m, 'phone', '"0123 456"', 'members')"""), {"id": uuid7(), "m": mid})
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, origin) VALUES (:id, :m,
                            'address', '{"street": "Musterweg 1", "zip": "12345", "city": "Musterstadt"}',
                            'source')"""), {"id": uuid7(), "m": mid})
        c.execute(text("INSERT INTO notification_pref (id, member_id, event_type, push) "
                       "VALUES (:id, :m, 'reaction', false)"), {"id": uuid7(), "m": mid})
        c.execute(text("""INSERT INTO ical_token (id, member_id, token_hash, token_enc) VALUES (:id, :m, :h, 'x')"""),
                  {"id": uuid7(), "m": mid, "h": f"h-{mid}"})
        c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth)
                          VALUES (:id, :m, 'https://push.example.org/x', :k, :a)"""),
                  {"id": uuid7(), "m": mid, "k": "k" * 87, "a": "a" * 22})
        for rid, occ, driver in ((rid_own, driven, mid), (rid_other, passenger_of, TOM)):
            c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                              VALUES (:r, :o, :d, now() + interval '3 days', 'Parkplatz', 3)"""),
                      {"r": rid, "o": occ, "d": driver})
        c.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:id, :r, :m)"),
                  {"id": stable("ride_passenger", rid_own, OLE), "r": rid_own, "m": OLE})
        c.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:id, :r, :m)"),
                  {"id": stable("ride_passenger", rid_other, mid), "r": rid_other, "m": mid})
        msgs = []
        for body in ("Hallo zusammen", "Ich bin raus"):
            msgs.append(uuid7())
            c.execute(text("""INSERT INTO message (id, conversation_id, author_id, body)
                              VALUES (:id, :c, :m, :b)"""),
                      {"id": msgs[-1], "c": stable("channel", SCHWIMMEN), "m": mid, "b": body})
        # Moderation (0021): eigene Meldung mit Kommentar, Meldung gegen sie, Verwarnung, angenommene Regeln
        rep_by, rep_against = uuid7(), uuid7()
        for rid_, reporter, author, comment in ((rep_by, mid, TOM, "Ton gegen Paula"), (rep_against, TOM, mid, None)):
            c.execute(text("""INSERT INTO report (id, target_type, target_id, target_author_id, reporter_id, reason,
                                                  comment, scope, snapshot)
                              VALUES (:id, 'message', :t, :a, :r, 'insult', :c, 'club', '{"body": "Beleg"}')"""),
                      {"id": rid_, "t": msgs[0], "a": author, "r": reporter, "c": comment})
        c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, report_id, created_by)
                          VALUES (:id, :m, 'warning', 'Ton', :r, :ada)"""),
                  {"id": uuid7(), "m": mid, "r": rep_against, "ada": ADA})
        c.execute(text("INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (:id, :m, 1)"),
                  {"id": uuid7(), "m": mid})
        c.execute(text("""INSERT INTO command_log (id, member_id, name, status_code, result)
                          VALUES (:id, :m, 'profile.set_display_name', 202, '{"display_name": "Paula"}')"""),
                  {"id": uuid7(), "m": mid})
        avatar =attach(c, mid, "member", mid, purpose="avatar")
        ext = uuid7()
        c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, owner_id, data)
                          VALUES (:id, 'pytest-ext', 'lizenz', :k, 'member', :m, '{"nr": "L-123"}')"""),
                  {"id": ext, "k": f"lizenz-{mid}", "m": mid})
    create_session(mid, "native", device="Telefon von Paula", platform="test")
    return {"id": mid, "future": future, "past": past, "ride_own": rid_own, "ride_other": rid_other, "msgs": msgs,
            "rep_by": rep_by, "rep_against": rep_against, "avatar": avatar, "ext": ext}


def test_anonymize_member_applies_every_rule(owner, leaver, monkeypatch):
    calls = []
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: calls.append((a, k)))
    mid = leaver["id"]
    with owner.begin() as c:
        overdue(c, mid)
        out = lifecycle.anonymize_member(c, mid)
    # Rudel: „schwimmen“ und „Alle Mitglieder“ (automatisch beim Anlegen)
    assert out == {"commitments": 1, "rides_cancelled": 1, "rides_left": 1, "rudel": 2, "messages_erased": 0}
    m = q(owner, "SELECT * FROM member WHERE id = :m", m=mid)[0]
    assert (m.display_name, m.first_name, m.last_name) == ("Ehemaliges Mitglied", "Ehemaliges", "Mitglied")
    assert (m.email, m.external_id, m.zitadel_sub, m.joined_year, m.avatar_color) == (None,) * 5
    assert m.anonymized_at is not None and m.status == "inactive"
    for t in lifecycle.OWN_ROWS:
        assert q(owner, f"SELECT count(*) FROM {t} WHERE member_id = :m", m=mid)[0][0] == 0, t
    assert "command_log" in lifecycle.OWN_ROWS  # Protokoll der Commands (Antworten mit Profilangaben)
    assert q(owner, "SELECT count(*) FROM rudel_membership WHERE member_id = :m", m=mid)[0][0] == 0
    # künftige Zusage weg, Mia rückt nach; vergangene bleibt (wird erst nach 24 Monaten aggregiert)
    assert q(owner, "SELECT member_id, status FROM commitment WHERE occurrence_id = :o", o=leaver["future"]) == [
        (MIA, "going")]
    assert q(owner, "SELECT count(*) FROM commitment WHERE occurrence_id = :o AND member_id = :m",
             o=leaver["past"], m=mid)[0][0] == 1
    # eigene Fahrt abgesagt (Ole erfährt es), aus Toms Fahrt ausgestiegen (Tom erfährt es)
    assert q(owner, "SELECT status FROM ride WHERE id = :r", r=leaver["ride_own"])[0][0] == "cancelled"
    assert q(owner, "SELECT count(*) FROM ride_passenger WHERE ride_id = :r", r=leaver["ride_other"])[0][0] == 0
    types = {r[0] for r in q(owner, """SELECT type FROM domain_event WHERE aggregate_id = ANY(:a)
                                      OR (type = 'RudelMemberLeft' AND payload->>'member_id' = :m)""",
                             a=[leaver["ride_own"], leaver["ride_other"], leaver["future"], mid], m=str(mid))}
    assert {"RideCancelled", "RidePassengerLeft", "WaitlistPromoted", "CommitmentChanged", "MemberAnonymized",
            "RudelMemberLeft"} <= types
    # Nachrichten bleiben mit Inhalt (ohne Art.-17-Wunsch), Autor ist jetzt „Ehemaliges Mitglied“
    assert {r[0] for r in q(owner, "SELECT body FROM message WHERE author_id = :m", m=mid)} == {
        "Hallo zusammen", "Ich bin raus"}
    assert calls and calls[0][0][2] == "member.anonymize"
    # öffentliches Profil weg
    assert q(owner, "SELECT count(*) FROM sync_member_public WHERE id = :m", m=mid)[0][0] == 0
    # Moderation: eigene Meldung bleibt ohne Kommentar, die gegen sie mit Beleg bis zur Frist; Sanktionen und
    # angenommene Regeln weg
    assert q(owner, "SELECT reporter_id, comment FROM report WHERE id = :r", r=leaver["rep_by"]) == [(mid, None)]
    assert q(owner, "SELECT snapshot FROM report WHERE id = :r", r=leaver["rep_against"])[0][0] == {"body": "Beleg"}
    assert q(owner, "SELECT count(*) FROM member_sanction WHERE member_id = :m", m=mid)[0][0] == 0
    assert q(owner, "SELECT count(*) FROM rules_acceptance WHERE member_id = :m", m=mid)[0][0] == 0
    # Erweiterungsdaten an der Person (0026): weich gelöscht und ohne Inhalt
    assert q(owner, "SELECT deleted_at IS NOT NULL, data FROM extension_record WHERE id = :x",
             x=leaver["ext"]) == [(True, {})]
    # Profilbild: Anhang weg, Datei zum Löschen vorgemerkt
    fid, aid = leaver["avatar"]
    assert q(owner, "SELECT count(*) FROM attachment WHERE id = :a", a=aid)[0][0] == 0
    # Der Worker räumt vorgemerkte Dateien laufend weg (files.purge_files): vorgemerkt oder schon entfernt
    assert q(owner, "SELECT purge_after <= now() FROM file WHERE id = :f", f=fid) in ([(True,)], [])
    # idempotent
    with owner.begin() as c:
        assert lifecycle.anonymize_member(c, mid) is None


def test_anonymize_with_erase_request_deletes_message_contents(owner, monkeypatch):
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = make_member(owner, "art17", inactive_days=1)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO deletion_request (id, member_id, erase_messages) VALUES (:id, :m, true)"""),
                  {"id": uuid7(), "m": mid})
        mids = []
        for body in ("Erste", "Zweite"):
            mids.append(uuid7())
            c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :m, :b)"),
                      {"id": mids[-1], "c": stable("channel", SCHWIMMEN), "m": mid, "b": body})
        live = attach(c, mid, "message", mids[0])
        gone = attach(c, mid, "message", mids[1])
        # Bearbeitet (0039): die frühere Fassung liegt im Verlauf der Moderation
        c.execute(text("UPDATE message SET body = 'Erste, bearbeitet', edited_at = now() WHERE id = :i"),
                  {"i": mids[0]})
        c.execute(text("""UPDATE message SET deleted_at = now(), deleted_by = author_id, deleted_body = body, body = ''
                          WHERE id = :i"""), {"i": mids[1]})  # schon gelöscht: auch der vorgehaltene Text geht
        overdue(c, mid)
        out = lifecycle.anonymize_member(c, mid)
    assert out["messages_erased"] == 2
    # Anhänge eigener Nachrichten sofort weg, auch die einer schon gelöschten Nachricht (sonst erst nach 30 Tagen)
    for fid, aid in (live, gone):
        assert q(owner, "SELECT count(*) FROM attachment WHERE id = :a", a=aid)[0][0] == 0
        assert q(owner, "SELECT purge_after <= now() FROM file WHERE id = :f", f=fid)[0][0], fid
    rows = q(owner, "SELECT body, deleted_body, deleted_at FROM message WHERE id = ANY(:i)", i=mids)
    assert all(r.body == "" and r.deleted_body is None and r.deleted_at is not None for r in rows)
    assert q(owner, "SELECT count(*) FROM message_edit WHERE message_id = ANY(:i)", i=mids)[0][0] == 0
    assert q(owner, "SELECT status FROM deletion_request WHERE member_id = :m", m=mid)[0][0] == "done"


@pytest.mark.skipif(not settings.s3.enabled, reason="S3 ist im Stack nicht eingerichtet")
def test_anonymize_with_erase_request_removes_original_images(owner, monkeypatch):
    """Konto gelöscht: Das Original eines Bildes (F-CHAT-03 AK7) geht sofort mit, auch aus dem Speicher."""
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid, msg = make_member(owner, "original", inactive_days=1), uuid7()
    s3, body = Client(timeout=10), (b"x", "image/webp")
    with owner.begin() as c:
        c.execute(text("INSERT INTO deletion_request (id, member_id, erase_messages) VALUES (:id, :m, true)"),
                  {"id": uuid7(), "m": mid})
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :m, 'Foto')"),
                  {"id": msg, "c": stable("channel", SCHWIMMEN), "m": mid})
        fid, aid = attach(c, mid, "message", msg)
        c.execute(text("""UPDATE file SET variants = '["full", "original", "preview"]', original_size = 1,
                                          original_mime = 'image/jpeg' WHERE id = :f"""), {"f": fid})
        files._store(fid, {v: body for v in ("full", "original", "preview")})
        assert s3.exists(files.object_key(fid, "original"))
        overdue(c, mid)
        lifecycle.anonymize_member(c, mid)
    assert q(owner, "SELECT count(*) FROM attachment WHERE id = :a", a=aid)[0][0] == 0
    files.purge_files(only=[fid])  # oder der Worker des Stacks war schneller
    wait_gone(s3, [files.object_key(fid, v) for v in ("full", "original", "preview")])


def test_anonymize_with_erase_request_removes_poll_texts(owner, monkeypatch):
    """Art. 17: eigene Umfragen gehen mit der Nachricht, eigene Optionen in fremden Umfragen verlieren den Text."""
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = make_member(owner, "umfrage", inactive_days=1)
    chan = stable("channel", SCHWIMMEN)
    own, other, opt = uuid7(), uuid7(), uuid7()
    with owner.begin() as c:
        c.execute(text("INSERT INTO deletion_request (id, member_id, erase_messages) VALUES (:id, :m, true)"),
                  {"id": uuid7(), "m": mid})
        for pid, author, question in ((own, mid, "Wohin am Sonntag?"), (other, TOM, "Pytest-Umfrage von Tom")):
            c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :a, :q)"),
                      {"id": pid, "c": chan, "a": author, "q": question})
            c.execute(text("""INSERT INTO poll (id, created_by, question, allow_add_options, conversation_id)
                              VALUES (:id, :a, :q, true, :c)"""), {"id": pid, "a": author, "q": question, "c": chan})
        c.execute(text("""INSERT INTO poll_option (id, poll_id, label, sort, added_by)
                          VALUES (:id, :p, 'Zum See bei Paula', 1, :m), (:id2, :p, 'Halle', 0, :t)"""),
                  {"id": opt, "id2": uuid7(), "p": other, "m": mid, "t": TOM})
        overdue(c, mid)
        lifecycle.anonymize_member(c, mid)
    try:
        assert q(owner, "SELECT count(*) FROM poll WHERE id = :p", p=own)[0][0] == 0
        labels = dict(q(owner, "SELECT added_by, label FROM poll_option WHERE poll_id = :p", p=other))
        assert labels == {mid: "", TOM: "Halle"}
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM message WHERE id = :p"), {"p": other})


def test_anonymize_rechecks_under_the_lock(owner, monkeypatch):
    """M1: Unter der Sperre des Abgleichs prüft die Anonymisierung erneut Status und Frist: Wer inzwischen wieder
    eingetreten ist oder erst seit Kurzem ausgetreten ist, bleibt unberührt."""
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    back, young = make_member(owner, "wieder", inactive_days=1), make_member(owner, "jung", inactive_days=1)
    with owner.begin() as c:
        overdue(c, back)
        c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": back})  # nach der Auswahl zurück
        assert lifecycle.anonymize_member(c, back) is None
        assert lifecycle.anonymize_member(c, young) is None
        assert c.execute(text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' "
                              "AND pid = pg_backend_pid()")).scalar_one() == 1
        overdue(c, young)
        assert lifecycle.anonymize_member(c, young) is not None
    assert q(owner, "SELECT anonymized_at IS NULL FROM member WHERE id = :m", m=back)[0][0]


def test_anonymize_removes_the_person_from_conflicts_and_reports(owner, monkeypatch):
    """M4: Konflikte behalten nur IDs (Text und Adresse weg), Berichte der Abgleiche verlieren die Person."""
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = make_member(owner, "bericht", inactive_days=1)
    cid, rid = uuid7(), uuid7()
    report = {"changes": [{"op": "update", "member_id": str(mid), "name": "Paula bericht"},
                          {"op": "update", "member_id": str(MIA), "name": "Mia"}],
              "conflicts": [{"kind": "no_email", "member_ids": [str(mid)], "detail": "Paula bericht hat keine"}],
              "warnings": [{"external_id": f"PY-{mid}", "warning": "ohne Namen"}],
              "provisioning": {"errors": [{"member_id": str(mid), "name": "Paula bericht", "error": "x"}]}}
    with owner.begin() as c:
        c.execute(text("""INSERT INTO sync_conflict (id, kind, key, member_ids, email, detail)
                          VALUES (:id, 'no_email', :k, ARRAY[CAST(:m AS uuid)], 'paula@example.net', 'Paula …')"""),
                  {"id": cid, "k": f"member:{mid}", "m": str(mid)})
        c.execute(text("""INSERT INTO sync_run (id, source, dry_run, trigger, status, report)
                          VALUES (:id, 'csv', true, 'manual', 'ok', CAST(:r AS jsonb))"""),
                  {"id": rid, "r": json.dumps(report)})
        overdue(c, mid)
        assert lifecycle.anonymize_member(c, mid) is not None
        conflict = c.execute(text("SELECT email, detail, member_ids FROM sync_conflict WHERE id = :i"),
                             {"i": cid}).one()
        rep = c.execute(text("SELECT report FROM sync_run WHERE id = :i"), {"i": rid}).scalar_one()
        c.execute(text("DELETE FROM sync_run WHERE id = :i"), {"i": rid})
        c.execute(text("DELETE FROM sync_conflict WHERE id = :i"), {"i": cid})
    assert conflict == (None, None, [mid])
    assert [x["member_id"] for x in rep["changes"]] == [str(MIA)]
    assert rep["conflicts"] == [] and rep["warnings"] == [] and rep["provisioning"]["errors"] == []


class FakeZitadel:
    def __init__(self, fail: bool) -> None:
        self.fail, self.deleted = fail, []

    def delete(self, sub: str) -> None:
        if self.fail:
            raise ZitadelError("Zitadel → 503")
        self.deleted.append(sub)


def test_zitadel_after_the_database_and_retried(owner, monkeypatch):
    """M1: Erst die Datenbank, dann Zitadel (auch Konten aus member_identity). Scheitert Zitadel, ist die Person
    trotzdem anonymisiert; offene Konflikte `provisioning` merken die Konten, ein späterer Lauf löscht sie."""
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = make_member(owner, "zitadel-spaeter", inactive_days=1)
    subs = {f"pytest-sub-{mid}", f"pytest-override-{mid}"}
    with owner.begin() as c:
        c.execute(text("UPDATE member SET zitadel_sub = :s WHERE id = :m"), {"s": f"pytest-sub-{mid}", "m": mid})
        c.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, origin, by_admin)
                          VALUES (gen_random_uuid(), 'zitadel', :s, :m, 'admin', :a)"""),
                  {"s": f"pytest-override-{mid}", "m": mid, "a": ADA})
    later = datetime.now(UTC) + timedelta(days=31)  # der laufende Worker hält die Person noch nicht für fällig
    assert lifecycle.anonymize_due(later, only=[mid], z=FakeZitadel(fail=True)) == 1
    assert q(owner, "SELECT anonymized_at IS NOT NULL FROM member WHERE id = :m", m=mid)[0][0]

    def pending() -> set[str]:
        return {r[0] for r in q(owner, """SELECT zitadel_sub FROM sync_conflict WHERE kind = 'provisioning'
                                          AND resolved_at IS NULL AND zitadel_sub = ANY(:s)""", s=list(subs))}

    assert pending() == subs
    ok = FakeZitadel(fail=False)
    lifecycle.anonymize_due(only=[], z=ok)
    assert pending() == set() and set(ok.deleted) <= subs


def test_without_zitadel_pending_deletions_close(owner, monkeypatch):
    """Instanz ohne Zitadel (Profil aus, SPEC-anmeldung § 7): vorgemerkte Konten gibt es nicht mehr zu löschen; der
    Konflikt schließt, statt stündlich zu warnen. Ein gewöhnlicher Fehler hält ihn dagegen offen (Test oben)."""
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = make_member(owner, "ohne-zitadel", inactive_days=1)
    sub = f"pytest-off-{mid}"
    with owner.begin() as c:
        c.execute(text("UPDATE member SET zitadel_sub = :s WHERE id = :m"), {"s": sub, "m": mid})
    later = datetime.now(UTC) + timedelta(days=31)
    assert lifecycle.anonymize_due(later, only=[mid], z=FakeZitadel(fail=True)) == 1

    def missing():
        raise ZitadelMissing("Zitadel ist aus")

    monkeypatch.setattr(lifecycle, "Zitadel", missing)
    lifecycle.delete_zitadel_accounts()
    row = q(owner, """SELECT resolved_at IS NOT NULL, detail FROM sync_conflict WHERE kind = 'provisioning'
                      AND zitadel_sub = :s""", s=sub)[0]
    assert row[0] and "kein Zitadel" in row[1]


def test_zitadel_off_follows_the_profile_not_the_volume(monkeypatch):
    """Nach dem Abschalten liegen oidc.json und admin.pat noch im Volume; maßgeblich ist das Compose-Profil."""
    from clubforge import auth as auth_mod
    from clubforge import login_branding, login_broker
    from clubforge import zitadel as zitadel_mod

    off = dataclasses.replace(zitadel_mod.settings, compose_profiles="s3")
    for mod in (zitadel_mod, auth_mod, login_branding, login_broker):
        monkeypatch.setattr(mod, "settings", off)
    with pytest.raises(ZitadelMissing):
        Zitadel()
    assert login_broker._zitadel_cfg() is None
    assert login_branding._token() is None
    assert dataclasses.replace(off, compose_profiles="s3,zitadel").zitadel_enabled


def test_anonymize_due_deletes_the_zitadel_account(owner, monkeypatch):
    if not os.path.exists("/zitadel/bootstrap/admin.pat"):
        pytest.skip("ohne Zitadel (Compose-Profil zitadel)")
    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = make_member(owner, "zitadel")
    mail = q(owner, "SELECT email FROM member WHERE id = :m", m=mid)[0][0]
    z = Zitadel()
    uid = z.create(mid, None, mail, "Paula", "Beispiel")
    assert uid
    try:
        with owner.begin() as c:
            c.execute(text("""UPDATE member SET zitadel_sub = :s, status = 'inactive',
                              deactivated_at = now() - interval '31 days' WHERE id = :m"""), {"s": uid, "m": mid})
        lifecycle.anonymize_due(only=[mid], z=z)
        assert q(owner, "SELECT anonymized_at IS NOT NULL, zitadel_sub FROM member WHERE id = :m", m=mid)[0] == (
            True, None)
        with pytest.raises(ZitadelError, match="404"):
            z.call("GET", f"/v2/users/{uid}")
    finally:
        z.delete(uid)


# ---------------------------------------------------------------- Aufbewahrung


def test_retention_rules(owner):
    old, recent = datetime.now(UTC) - timedelta(days=100), datetime.now(UTC) - timedelta(days=10)
    nid_old, nid_new, sid_old = uuid7(), uuid7(), uuid7()
    occ = make_occurrence(owner, -25 * 30 * 24)  # vor gut 24 Monaten
    commit(owner, occ, MIA, "going")
    commit(owner, occ, TOM, "declined")
    req_old = uuid7()
    with owner.begin() as c:
        for nid, at in ((nid_old, old), (nid_new, recent)):
            c.execute(text("""INSERT INTO notification (id, member_id, type, title, target_url, created_at, in_window)
                              VALUES (:id, :m, 'reaction', 'Pytest-Aufbewahrung', '/profile/data', :at, false)"""),
                      {"id": nid, "m": EVA, "at": at})
        c.execute(text("""INSERT INTO session (id, member_id, kind, token_hash, expires_at, max_expires_at, created_at)
                          VALUES (:id, :m, 'native', :h, :e, :e, :e)"""),
                  {"id": sid_old, "m": EVA, "h": f"h-{sid_old}", "e": old})
        c.execute(text("""INSERT INTO deletion_request (id, member_id, status, created_at, done_at)
                          VALUES (:id, :m, 'withdrawn', now() - interval '3 years', now() - interval '3 years')"""),
                  {"id": req_old, "m": EVA})
        out = lifecycle.retention(c)
    assert q(owner, "SELECT id FROM notification WHERE id = ANY(:i)", i=[nid_old, nid_new]) == [(nid_new,)]
    assert q(owner, "SELECT count(*) FROM session WHERE id = :s", s=sid_old)[0][0] == 0
    assert q(owner, "SELECT count(*) FROM commitment WHERE occurrence_id = :o", o=occ)[0][0] == 0
    assert q(owner, "SELECT going, declined FROM occurrence_stats WHERE id = :o", o=occ)[0] == (1, 1)
    assert q(owner, "SELECT count(*) FROM deletion_request WHERE id = :i", i=req_old)[0][0] == 0
    assert out["commitments"] >= 2


def test_retention_deletes_old_events_only_after_every_consumer(owner):
    """Ereignisse 13 Monate (SPEC-v2 § 4.2); was ein Consumer noch nicht verarbeitet hat, bleibt auch danach."""
    old = datetime.now(UTC) - timedelta(days=400)

    def at(t: datetime) -> UUID:  # UUIDv7 mit dem Zeitstempel t, wie outbox.emit sie zu dieser Zeit vergeben hätte
        return UUID(int=(int(t.timestamp() * 1000) << 80) | (uuid7().int & ((1 << 80) - 1)))

    done, pending, recent = at(old), at(old), uuid7()
    ins = """INSERT INTO domain_event (id, txid, type, aggregate_type, aggregate_id, occurred_at)
             VALUES (:id, {txid}, 'PytestRetention', 'member', :a, :at)"""
    with owner.begin() as c:
        c.execute(text(ins.format(txid="'1'::xid8")), {"id": done, "a": EVA, "at": old})
        c.execute(text(ins.format(txid="'1'::xid8")), {"id": recent, "a": EVA, "at": datetime.now(UTC)})
        # eigene Transaktion: liegt hinter allen Offsets, als hätte ein Consumer sie noch vor sich
        c.execute(text(ins.format(txid="pg_current_xact_id()")), {"id": pending, "a": EVA, "at": old})
        out = lifecycle.retention(c)
    try:
        left = {r[0] for r in q(owner, "SELECT id FROM domain_event WHERE id = ANY(:i)", i=[done, pending, recent])}
        assert left == {pending, recent}
        assert out["events"] >= 1
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM domain_event WHERE id = ANY(:i)"), {"i": [done, pending, recent]})


def test_no_commitments_beyond_the_retention(client, owner):
    """Nach 24 Monaten speichert der Server keine Zusagen mehr, auch nicht von Verantwortlichen für andere."""
    occ = make_occurrence(owner, -25 * 30 * 24)
    r = client.post("/api/v1/commands/commitment.set",
                    json={"occurrence_id": str(occ), "status": "going", "member_id": str(MIA)},
                    headers={**auth(TOM), "Idempotency-Key": str(uuid7())})
    assert r.status_code == 409 and r.json()["code"] == "retention_expired", r.text
    assert q(owner, "SELECT count(*) FROM commitment WHERE occurrence_id = :o", o=occ)[0][0] == 0


def test_retention_expires_exports(owner):
    jid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO export_job (id, member_id, status, data, size, finished_at, expires_at)
                          VALUES (:id, :m, 'ready', '\\x00', 1, now() - interval '3 days',
                                  now() - interval '1 day')"""),
                  {"id": jid, "m": EVA})
        lifecycle.retention(c)
    assert q(owner, "SELECT status, data FROM export_job WHERE id = :i", i=jid)[0] == ("expired", None)


# ---------------------------------------------------------------- Datenexport


def test_export_contains_only_own_data_and_is_rate_limited(client, owner):
    r = client.post("/api/v1/me/export", headers=auth(MIA))
    assert r.status_code == 200, r.text
    job = r.json()
    if job["status"] != "ready":  # Worker unter Last: noch einmal nachsehen
        import time
        for _ in range(40):
            time.sleep(0.5)
            job = next(j for j in client.get("/api/v1/me/export", headers=auth(MIA)).json()["exports"]
                       if j["id"] == job["id"])
            if job["status"] == "ready":
                break
    assert job["status"] == "ready" and job["download_url"]
    # Link ohne Anmeldung, aber nur mit Signatur
    dl = client.get(job["download_url"])
    assert dl.status_code == 200 and dl.headers["content-type"] == "application/zip"
    assert client.get(job["download_url"].replace("token=", "token=x")).status_code == 403
    # ein Link gilt nur LINK_TTL_S lang (der Export selbst 48 Stunden)
    old = privacy._sign(UUID(job["id"]), now=datetime.now(UTC).timestamp() - privacy.LINK_TTL_S - 5)
    r = client.get(f"/api/v1/exports/{job['id']}/download?token={old}")
    assert r.status_code == 410 and r.json()["code"] == "link_expired"
    z = zipfile.ZipFile(io.BytesIO(dl.content))
    files = {n: z.read(n) for n in z.namelist()}
    assert "LIESMICH.txt" in files
    data = {n: json.loads(v) for n, v in files.items() if n.endswith(".json")}
    assert data["profil.json"]["mitglied"]["id"] == str(MIA)
    own = {str(r[0]) for r in q(owner, "SELECT id FROM message WHERE author_id = :m", m=MIA)}
    exported = {m["id"] for m in data["nachrichten.json"]}
    assert exported == own and exported
    assert {z["status"] for z in data["zusagen.json"]} <= {"going", "maybe", "declined", "waitlist"}
    # keine fremden Inhalte: kein Text fremder Nachrichten im ganzen Export (der Seed wiederholt Texte, daher nur
    # solche, die in keiner eigenen von Mia stehen, auch nicht als Teil)
    foreign = [r[0] for r in q(owner, """SELECT body FROM message WHERE author_id <> :m AND length(body) > 30
                                         AND conversation_id IN (SELECT conversation_id FROM message
                                                                 WHERE author_id = :m)
                                         AND NOT EXISTS (SELECT 1 FROM message o WHERE o.author_id = :m
                                                         AND position(message.body IN o.body) > 0)""", m=MIA)]
    assert foreign
    blob = b"".join(files.values()).decode()
    assert not any(f in blob for f in foreign)
    # nur die Person selbst sieht ihre Exporte
    assert all(j["id"] != job["id"] for j in client.get("/api/v1/me/export", headers=auth(EVA)).json()["exports"])
    # Rate-Limit: drei in 24 Stunden
    with owner.begin() as c:
        for _ in range(2):
            c.execute(text("INSERT INTO export_job (id, member_id, status) VALUES (:id, :m, 'failed')"),
                      {"id": uuid7(), "m": MIA})
    r = client.post("/api/v1/me/export", headers=auth(MIA))
    assert r.status_code == 429 and r.json()["code"] == "rate_limited"


def test_export_pending_blocks_a_second(client, owner):
    with owner.begin() as c:
        # „running“ fasst der Worker nicht an
        c.execute(text("INSERT INTO export_job (id, member_id, status) VALUES (:id, :m, 'running')"),
                  {"id": uuid7(), "m": EVA})
    r = client.post("/api/v1/me/export", headers=auth(EVA))
    assert r.status_code == 409 and r.json()["code"] == "export_pending"


def test_export_link_with_odd_token_is_403(client):
    assert client.get(f"/api/v1/exports/{uuid7()}/download?token=%C3%A4").status_code == 403


def test_export_wait_does_not_block_a_thread():
    """Das kurze Warten auf den Worker läuft in der Ereignisschleife, nicht in einem Faden des Threadpools."""
    import inspect
    assert inspect.iscoroutinefunction(privacy.request_export)


def test_access_log_hides_tokens():
    import logging

    from clubforge import main
    flt = next(f for f in logging.getLogger("uvicorn.access").filters if isinstance(f, main.RedactTokens))
    rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                            ("10.0.0.1:1", "GET", "/api/v1/exports/abc/download?token=geheim&x=1", "1.1", 200), None)
    assert flt.filter(rec) and "geheim" not in rec.getMessage() and "x=1" in rec.getMessage()
    from urllib.parse import urlsplit

    from clubforge.mail import unsubscribe_token, unsubscribe_url
    real = urlsplit(unsubscribe_url(uuid7(), "chat_mention"))  # der echte Abmelde-Link (`?t=`)
    secret = unsubscribe_token(uuid7(), "chat_mention")
    for path, hidden in ((f"{real.path}?{real.query}", real.query.split("=", 1)[1]), ("/ical/geheim.ics", "geheim"),
                         (f"/api/v1/files/x/raw?v=full&exp=1&sig={secret}", secret),
                         ("/api/v1/auth/callback?code=geheim&state=auch", "geheim")):
        rec.args = ("10.0.0.1:1", "GET", path, "1.1", 200)
        assert flt.filter(rec) and hidden not in rec.getMessage() and "auch" not in rec.getMessage(), path


def test_export_lists_own_files_without_contents(owner):
    mid = make_member(owner, "dateien")
    with owner.begin() as c:
        fid, _ = attach(c, mid, "member", mid, purpose="avatar")
        for key, data, deleted in (("eigen", '{"nr": "L-1"}', None), ("weg", '{"nr": "L-0"}', "now()")):
            c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, owner_id, data,
                                                            deleted_at)
                              VALUES (:id, 'pytest-ext', 'lizenz', :k, 'member', :m, CAST(:d AS jsonb),
                                      CAST(:x AS timestamptz))"""),
                      {"id": uuid7(), "k": f"{key}-{mid}", "m": mid, "d": data,
                       "x": datetime.now(UTC) if deleted else None})
        files = lifecycle.build_export(c, mid)
        readme = lifecycle.README
    assert [(x["namespace"], x["data"]) for x in files["erweiterungen.json"]] == [("pytest-ext", {"nr": "L-1"})]
    assert "erweiterungen.json" in readme
    assert [f["id"] for f in files["dateien.json"]] == [fid]
    entry = files["dateien.json"][0]
    assert entry["name"].startswith("pytest-") and entry["size"] == 1234 and "key_base" not in entry
    assert "dateien.json" in readme and "ohne Inhalt" in readme


def test_export_contains_the_address(owner):
    mid, home = make_member(owner, "adresse"), {"street": "Musterweg 1", "zip": "12345", "city": "Musterstadt"}
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, origin)
                          VALUES (:id, :m, 'address', CAST(:v AS jsonb), 'source')"""),
                  {"id": uuid7(), "m": mid, "v": json.dumps(home)})
        got = lifecycle.build_export(c, mid)["profil.json"]["profilfelder"]
    assert [(f["field"], f["value"], f["visibility"], f["origin"]) for f in got] == [
        ("address", home, "nobody", "source")]


def test_export_lists_own_login_identities(owner):
    mid = make_member(owner, "anmeldewege")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, email, origin)
                          VALUES (gen_random_uuid(), 'zitadel', :s, :m, 'paula@example.net', 'login')"""),
                  {"s": f"pytest-exp-{mid}", "m": mid})
    with owner.connect() as c:
        files = lifecycle.build_export(c, mid)
    ways = files["profil.json"]["anmeldewege"]
    assert [(w["provider"], w["subject"], w["origin"]) for w in ways] == [("zitadel", f"pytest-exp-{mid}", "login")]
    with owner.connect() as c:
        assert f"pytest-exp-{mid}" not in json.dumps(lifecycle.build_export(c, TOM)["profil.json"], default=str)


def test_export_lists_read_state_meetings_and_roles(owner):
    """Nur der eigene Lesestand und die eigene Rolle, nie die anderer."""
    mid, other = make_member(owner, "beteiligt"), make_member(owner, "andere")
    oid, conv, seen, foreign = make_occurrence(owner, 48), uuid7(), uuid7(), uuid7()
    with owner.connect() as c:
        tx = c.begin()
        c.execute(text("INSERT INTO meet_room (code) VALUES ('abc-defg-hij')"))
        c.execute(text("INSERT INTO conversation (id, kind, rudel_id) VALUES (:c, 'topic', :r)"),
                  {"c": conv, "r": SCHWIMMEN})
        for m, mail, read in ((mid, "paula@example.org", seen), (other, "otto@example.org", foreign)):
            p = {"m": m, "e": mail, "o": oid, "r": read, "c": conv, "s": SCHWIMMEN}
            for sql in ("""INSERT INTO meet_cohost (id, code, member_id, email)
                           VALUES (gen_random_uuid(), 'abc-defg-hij', :m, :e)""",
                        "INSERT INTO meet_space (id, member_id) VALUES (gen_random_uuid(), :m)",
                        """INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_message_id,
                             last_read_at) VALUES (gen_random_uuid(), :c, :m, :r, now())""",
                        """INSERT INTO occurrence_responsible (id, occurrence_id, member_id)
                           VALUES (gen_random_uuid(), :o, :m)""",
                        """INSERT INTO rudel_capability_grant (id, rudel_id, capability, subject_type, subject_id)
                           VALUES (gen_random_uuid(), :s, 'EVENT_CREATE', 'member', :m)""",
                        """INSERT INTO member_sanction (id, member_id, kind, reason, created_by)
                           VALUES (gen_random_uuid(), :m, 'warning', :e, :m)"""):
                c.execute(text(sql), p)
        files = lifecycle.build_export(c, mid)
        tx.rollback()
    assert [x["email"] for x in files["videotreffen.json"]["co_host"]] == ["paula@example.org"]
    assert len(files["videotreffen.json"]["angelegt"]) == 1
    # dazu der Kanal „Alle Mitglieder“, in den jede neue Person von selbst kommt
    talk = {x["conversation_id"]: x["last_read_message_id"] for x in files["einstellungen.json"]["unterhaltungen"]}
    assert talk == {conv: seen, stable("channel", stable("rudel", "alle")): None}
    assert len(files["beteiligung.json"]["verantwortlich"]) == 1
    me = files["profil.json"]
    assert [x["recht"] for x in me["rechte_in_rudeln"]] == ["EVENT_CREATE"]
    assert [x["reason"] for x in me["massnahmen"]] == ["paula@example.org"]
    everything = json.dumps(files, default=str)
    assert not [x for x in ("otto@example.org", str(other), str(foreign)) if x in everything]


def test_export_zip_builds_without_optional_tables(owner):
    with owner.connect() as c:
        files = lifecycle.build_export(c, TOM)
    assert files["profil.json"]["mitglied"]["id"] == TOM
    assert "glocke.json" not in files
    assert ("meldungen.json" in files) == bool(q(owner, "SELECT to_regclass('report') IS NOT NULL")[0][0])


# ---------------------------------------------------------------- Löschanfrage


def test_deletion_request_flow(client, owner, api_engine):
    r = client.post("/api/v1/me/deletion-request", json={"erase_messages": False, "note": "Ich ziehe weg"},
                    headers=auth(MIA))
    assert r.status_code == 200, r.text
    req = r.json()["request"]
    assert req["status"] == "open" and not req["erase_messages"]
    # zweimal: dieselbe offene Anfrage, Wunsch aktualisiert
    r = client.post("/api/v1/me/deletion-request", json={"erase_messages": True}, headers=auth(MIA))
    assert r.json()["request"]["id"] == req["id"] and r.json()["request"]["erase_messages"]
    assert client.get("/api/v1/me/deletion-request", headers=auth(MIA)).json()["request"]["id"] == req["id"]
    # Glocke und Mail an Vereins-Admins (Regel deletion_request)
    wait_dispatched(owner, MIA)
    bells = q(owner, """SELECT member_id, body FROM notification WHERE type = 'deletion_request'
                        AND target_url = '/admin/deletion-requests'""")
    assert ADA in {b.member_id for b in bells} and MIA not in {b.member_id for b in bells}
    # Rechte: nur Admins sehen die Liste
    assert client.get("/api/v1/admin/deletion-requests", headers=auth(TOM)).status_code == 403
    lst = client.get("/api/v1/admin/deletion-requests", headers=auth(ADA)).json()["requests"]
    mine = next(x for x in lst if x["id"] == req["id"])
    assert mine["member_id"] == str(MIA) and mine["erase_messages"]
    # RLS: Tom sieht die Anfrage nicht, Ada schon, Mia ihre eigene
    for who, n in ((TOM, 0), (ADA, 1), (MIA, 1)):
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            assert c.execute(text("SELECT count(*) FROM deletion_request WHERE member_id = :m"),
                             {"m": MIA}).scalar() == n, who
    # erledigt
    assert client.post(f"/api/v1/admin/deletion-requests/{req['id']}/done", json={"note": "in easyVerein"},
                       headers=auth(TOM)).status_code == 403
    assert client.post(f"/api/v1/admin/deletion-requests/{req['id']}/done", json={"note": "in easyVerein"},
                       headers=auth(ADA)).json() == {"done": True}
    assert client.get("/api/v1/me/deletion-request", headers=auth(MIA)).json()["request"]["status"] == "done"


def test_deletion_request_withdraw_and_audit(owner, monkeypatch):
    calls = []
    monkeypatch.setattr(privacy.audit, "write", lambda *a, **k: calls.append(a[2]))
    p = Principal(EVA, uuid7())
    privacy.request_deletion(privacy.DeletionIn(erase_messages=False), p)
    assert privacy.withdraw_deletion(p) == {"withdrawn": True}
    assert calls == ["deletion_request.create", "deletion_request.withdraw"]
    assert q(owner, "SELECT status FROM deletion_request WHERE member_id = :m", m=EVA) == [("withdrawn",)]
    # Gleich noch einmal: Die Liste zeigt die Anfrage, Mail und Glocke gingen schon hinaus
    told = """SELECT count(*) FROM domain_event WHERE type = 'DeletionRequested' AND aggregate_id = :m
                AND occurred_at > now() - interval '1 minute'"""
    before = q(owner, told, m=EVA)
    privacy.request_deletion(privacy.DeletionIn(erase_messages=False), p)
    assert q(owner, told, m=EVA) == before
    assert q(owner, "SELECT count(*) FROM deletion_request WHERE member_id = :m AND status = 'open'", m=EVA) == [(1,)]


def test_api_cannot_insert_a_request_for_someone_else(api_engine):
    with api_engine.connect() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
        with pytest.raises(DBAPIError):  # RLS-Verletzung (WITH CHECK)
            c.execute(text("INSERT INTO deletion_request (id, member_id) VALUES (:id, :m)"), {"id": uuid7(), "m": MIA})
        c.rollback()


# ---------------------------------------------------------------- Öffentliche Seiten und Manifest


def test_public_pages_and_manifest(client):
    for path, needle in (("/delete-account", "Konto und Daten löschen"), ("/privacy", "Deine Rechte")):
        r = client.get(path)
        assert r.status_code == 200 and needle in r.text and "text/html" in r.headers["content-type"]
    legal = client.get("/.well-known/clubforge.json").json()["legal"]
    assert legal["account_deletion"].endswith("/delete-account") and legal["privacy"]["de"].endswith("/privacy")


# ---------------------------------------------------------------- Datenschutzseite aus der Verwaltung (`legal`)

LEGAL = {"address": "Beispielverein e. V.\nBeispielweg 1\n12345 Beispielstadt", "contact": "datenschutz@example.org",
         "hosting": "Beispiel-Hosting GmbH, Rechenzentrum in Deutschland",
         "privacy_text": {"de": "## Fotos bei Terminen\n\nWir **fotografieren** bei Terminen. <script>alert(1)</script>"
                                "\n\n- [Satzung](https://verein.example.org/satzung)\n- [x](javascript:alert(1))"}}


@pytest.fixture
def legal_reset(client, owner):
    """Stand von `legal` vor dem Test über den Command wiederherstellen (leert auch den Zwischenspeicher der API)."""
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'legal'")
    yield
    if before is not None:
        ok(cmd(client, ADA, "config.set", {"key": "legal", "value": before.value}))
    else:
        ok(cmd(client, ADA, "config.unset", {"key": "legal"}))


def test_markdown_light_is_escaped_html():
    """Gleicher Umfang wie packages/core/src/markdown.ts; nie rohes HTML, Links nur http(s) und mailto."""
    html = markdown.to_html("# Titel\n\nHallo **fett** und _kursiv_ <b>x</b> & \"y\"\nZeile 2\n\n- eins\n- [zwei]"
                            "(https://example.org/?a=1&b=2)\n1. drei\n\nsnake_case_name, https://example.org/x. "
                            "[Mail](mailto:info@example.org) [böse](javascript:alert(1)) [d](data:text/html,x)",
                            heading_offset=2)
    assert "<h3>Titel</h3>" in html
    assert "<strong>fett</strong> und <em>kursiv</em> &lt;b&gt;x&lt;/b&gt; &amp; &#34;y&#34;<br>\nZeile 2" in html
    assert '<ul><li>eins</li><li><a href="https://example.org/?a=1&amp;b=2" rel="noopener noreferrer">zwei</a>' in html
    assert "<ol><li>drei</li></ol>" in html
    assert "snake_case_name" in html and '<a href="https://example.org/x" rel="noopener noreferrer">' in html
    assert 'href="mailto:info@example.org"' in html
    assert "javascript:" not in html and "data:" not in html and "<b>" not in html


def test_legal_start_values_come_from_the_environment(monkeypatch):
    """Ohne Eintrag in der Verwaltung gelten die Startwerte CF_*; die Verwaltung gewinnt je Feld."""
    s = dataclasses.replace(privacy.settings, club_address="Startverein\nStartweg 2",
                            privacy_contact="start@example.org", legal_imprint_url="https://start.example.org/impressum",
                            legal_privacy_url="", legal_account_deletion_url="")
    monkeypatch.setattr(privacy, "settings", s)
    assert club_config.legal({}, s)["imprint_url"] == "https://start.example.org/impressum"
    html = privacy._page("datenschutz.html", "de", {}).body.decode()
    assert "Startweg 2<br>" in html and 'href="mailto:start@example.org"' in html
    assert 'href="https://start.example.org/impressum"' in html
    assert "[Name des Hosting-Anbieters, Serverstandort]" in html and "Ergänzungen des Vereins" not in html
    cfg = {"legal": {"address": "Vereinsweg 3", "hosting": "Beispiel-Hosting GmbH"}}
    html = privacy._page("datenschutz.html", "de", cfg).body.decode()
    assert "Vereinsweg 3" in html and "Startweg" not in html and "von Beispiel-Hosting GmbH" in html
    assert 'href="mailto:start@example.org"' in html  # Kontakt nicht gesetzt: Startwert bleibt
    # ohne Angaben überall Platzhalter, auf Englisch englische
    bare = dataclasses.replace(s, club_address="", privacy_contact="")
    monkeypatch.setattr(privacy, "settings", bare)
    en = privacy._page("datenschutz.html", "en", {}).body.decode()
    assert "[address of the club]" in en and "[contact for privacy questions]" in en


def test_privacy_page_names_link_previews_only_while_they_are_on():
    for locale, sentence in (("de", "ruft unser Server die Seite ab"), ("en", "our server fetches the page")):
        for on in (True, False):
            html = privacy._page("datenschutz.html", locale, {"modules": {"link_previews": on}}).body.decode()
            assert (sentence in html) is on


@pytest.mark.parametrize(("module", "de", "en"), [
    ("attendance", "Die Anwesenheit sehen", "Attendance is visible to"),
    ("gcal", "eingerichteten Google-Kalender", "Google calendars set up for them"),
    ("drive", "als PDF in Google Drive", "PDF files in Google Drive")])
def test_privacy_page_names_modules_only_while_they_are_on(monkeypatch, module, de, en):
    connected = [True]
    monkeypatch.setattr(privacy, "_drive_on", lambda on: on["drive"] and connected[0])
    for locale, sentence in (("de", de), ("en", en)):
        for on in (True, False):
            html = privacy._page("datenschutz.html", locale, {"modules": {module: on}}).body.decode()
            assert (sentence in html) is on
    connected[0] = False  # Modul an, aber kein Konto: es geht nichts an Google Drive
    html = privacy._page("datenschutz.html", "de", {"modules": {module: True}}).body.decode()
    assert (de in html) is (module != "drive")


def test_privacy_page_says_push_is_encrypted(monkeypatch):
    for gateway in ("", "https://push.example.org"):
        monkeypatch.setattr(push, "settings", dataclasses.replace(push.settings, push_gateway=gateway))
        for locale, sentence in (("de", "sie können ihn nicht lesen"), ("en", "they cannot read it")):
            html = privacy._page("datenschutz.html", locale, {}).body.decode()
            assert sentence in html and ("push.example.org" in html) is bool(gateway)
            assert "Kurztext" not in html and "short text" not in html


def test_drive_counts_only_when_connected():
    assert privacy._drive_on({"drive": False}) is False
    assert privacy._drive_on({"drive": True}) in (True, False)  # die öffentliche Seite darf die Funktion aufrufen


def test_legal_from_the_administration(client, legal_reset):
    """Vereins-Admins pflegen Anschrift, Kontakt, Hosting und die Ergänzung je Sprache; der eigene Text erscheint
    escaped als Markdown-light auf der öffentlichen Seite."""
    r = cmd(client, MIA, "config.set", {"key": "legal", "value": LEGAL})
    assert r.status_code == 403 and code(r) == "forbidden"
    ok(cmd(client, ADA, "config.set", {"key": "legal", "value": LEGAL}))
    r = client.get("/privacy")
    assert r.status_code == 200
    html = r.text
    assert "Beispielverein e. V.<br>" in html and "Beispielweg 1<br>" in html
    assert '<a href="mailto:datenschutz@example.org">' in html and "von Beispiel-Hosting GmbH" in html
    assert "Ergänzungen des Vereins" in html and "<h4>Fotos bei Terminen</h4>" in html
    assert "<strong>fotografieren</strong>" in html and "&lt;script&gt;" in html and "<script>" not in html
    assert 'href="https://verein.example.org/satzung"' in html and "javascript:" not in html
    assert "[Name des Hosting-Anbieters" not in html
    assert '<a href="mailto:datenschutz@example.org">' in client.get("/delete-account").text
    # Englisch ohne eigenen englischen Text: die deutsche Ergänzung, als Deutsch ausgezeichnet
    en = client.get("/privacy?lang=en").text
    assert "Additional notes from the club" in en and '<div class="own" lang="de">' in en
    with_en = {**LEGAL, "privacy_text": {**LEGAL["privacy_text"], "en": "We take **photos** at events."}}
    ok(cmd(client, ADA, "config.set", {"key": "legal", "value": with_en}))
    en = client.get("/privacy?lang=en").text
    assert "We take <strong>photos</strong>" in en and "fotografieren" not in en and 'lang="de"' not in en


def test_legal_own_pages_redirect_and_reach_the_manifest(client, legal_reset):
    own = {"privacy_url": "https://verein.example.org/privacy",
           "imprint_url": "https://verein.example.org/impressum",
           "account_deletion_url": "https://verein.example.org/delete-account"}
    r = cmd(client, ADA, "config.set", {"key": "legal", "value": {**own, "privacy_url": "http://verein.example.org/x"}})
    assert r.status_code == 422 and code(r) == "invalid_config" and "privacy_url" in r.json()["detail"]
    ok(cmd(client, ADA, "config.set", {"key": "legal", "value": own}))
    for path, target in (("/privacy", own["privacy_url"]), ("/delete-account", own["account_deletion_url"])):
        r = client.get(path, follow_redirects=False)
        assert r.status_code == 302 and r.headers["location"] == target
    legal = client.get("/.well-known/clubforge.json").json()["legal"]
    assert legal == {"privacy": {"de": own["privacy_url"]}, "imprint": own["imprint_url"],
                     "account_deletion": own["account_deletion_url"]}
    ok(cmd(client, ADA, "config.unset", {"key": "legal"}))
    assert client.get("/privacy", follow_redirects=False).status_code == 200
    legal = client.get("/.well-known/clubforge.json").json()["legal"]
    assert legal["privacy"]["de"].endswith("/privacy") and legal["account_deletion"].endswith("/delete-account")
