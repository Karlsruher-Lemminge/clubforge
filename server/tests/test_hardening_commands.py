"""Härtung der Commands nach dem Review (2026-10): Zielgruppe beim Bearbeiten, Schreibsperre auf allen Textpfaden,
Wiederholungsregeln ohne Treffer, Eingaben, die früher 500 ergaben, Idempotency-Key, Zusagen für Dritte, Reaktionen.
"""

import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import text

from clubforge.chats import _emoji
from clubforge.events import OccurrenceUpdate, check_rrule
from clubforge.ids import uuid7
from clubforge.polls import _check_option_time

from .conftest import PERSONAS, token_for
from .test_commands import commit, make_occurrence

ADA, TOM, MIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole"))
OCCURRENCES: list[UUID] = []
EVENTS: list[UUID] = []
KEYS: list[UUID] = []
SANCTIONS: list[UUID] = []
MEMBERS: list[UUID] = []
NEWS: list[UUID] = []


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        events = list(c.execute(text("SELECT event_id FROM occurrence WHERE id = ANY(:o)"),
                                {"o": OCCURRENCES}).scalars()) + EVENTS
        occs = list(c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": events}).scalars())
        p = {"o": occs + OCCURRENCES, "e": events, "k": KEYS, "s": SANCTIONS, "m": MEMBERS, "n": NEWS}
        for sql in ("DELETE FROM member_sanction WHERE id = ANY(:s)",
                    "DELETE FROM command_log WHERE id = ANY(:k)",
                    "DELETE FROM news_post WHERE id = ANY(:n)",
                    "DELETE FROM ride WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_membership WHERE member_id = ANY(:m)",
                    "DELETE FROM sync_member_rudel_field WHERE member_id = ANY(:m)",
                    "DELETE FROM sync_member_public WHERE id = ANY(:m)",
                    "DELETE FROM session WHERE member_id = ANY(:m)",
                    "DELETE FROM member WHERE id = ANY(:m)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:o) OR aggregate_id = ANY(:e)"):
            c.execute(text(sql), p)


def cmd(client, who: UUID, name: str, payload: dict, key: UUID | None = None):
    key = key or uuid7()
    KEYS.append(key)
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key)})


def code(r) -> str:
    return r.json().get("code") or r.json().get("result", {}).get("code", "")


def occurrence(owner, members: list[UUID]) -> UUID:
    OCCURRENCES.append(make_occurrence(owner, None, members))
    return OCCURRENCES[-1]


def mute(owner, member: UUID) -> None:
    sid = uuid7()
    SANCTIONS.append(sid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, rudel_id, until, reason, created_by)
                          VALUES (:id, :m, 'mute', NULL, now() + interval '1 day', 'Pytest-Härtung', :a)"""),
                  {"id": sid, "m": member, "a": ADA})


def lift_all(owner) -> None:
    with owner.begin() as c:
        c.execute(text("DELETE FROM member_sanction WHERE id = ANY(:s)"), {"s": SANCTIONS})


# ---------------------------------------------------------------- Zielgruppe beim Bearbeiten (D1)


def _event_fields(owner, eid: UUID, **kw) -> dict:
    with owner.connect() as c:
        ev = c.execute(text("SELECT title, local_start, duration_min FROM event WHERE id = :e"), {"e": eid}).one()
        rudel = c.execute(text("SELECT rudel_id FROM event_rudel WHERE event_id = :e"), {"e": eid}).scalars().all()
    return {"title": ev.title, "local_start": ev.local_start.isoformat(), "duration_min": ev.duration_min,
            "visibility": "rudel", "rudel_ids": [str(r) for r in rudel], **kw}


def _update(client, owner, who: UUID, eid: UUID, fields: dict):
    with owner.connect() as c:
        gen = c.execute(text("SELECT generation FROM event WHERE id = :e"), {"e": eid}).scalar_one()
    return cmd(client, who, "event.update", {"event_id": str(eid), "generation": gen, "fields": fields})


def test_update_cannot_widen_the_audience(client, owner):
    """Ein Mitglied ohne EVENT_CREATE in „Alle Mitglieder“ macht seinen Rudel-Termin nicht zum Vereinstermin; eine
    verantwortliche Person ändert die Ziele nicht. Titel ändern geht weiter."""
    oid = occurrence(owner, [MIA, OLE])
    with owner.begin() as c:
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
        c.execute(text("UPDATE event SET created_by = :m WHERE id = :e"), {"m": MIA, "e": eid})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": OLE})
        other = c.execute(text("""SELECT id FROM rudel WHERE kind = 'normal' AND slug <> 'schwimmen'
                                  ORDER BY slug LIMIT 1""")).scalar_one()
    r = _update(client, owner, MIA, eid, _event_fields(owner, eid, visibility="club", rudel_ids=[]))
    assert r.status_code == 403 and r.json()["code"] == "forbidden", r.text
    widened = _event_fields(owner, eid)
    widened["rudel_ids"].append(str(other))
    r = _update(client, owner, OLE, eid, widened)
    assert r.status_code == 403 and r.json()["code"] == "forbidden", r.text
    r = _update(client, owner, OLE, eid, _event_fields(owner, eid, title="Pytest-Härtung umbenannt"))
    assert r.status_code == 202, r.text


def test_create_targets_only_own_groups(client, owner):
    """F-EVT-07 AK4 (Entscheidung 2026-10-27): EVENT_CREATE in einem Ziel genügt, weitere Ziele nur, wenn die Person
    dort Mitglied ist; Ziele, die schon dran sind, bleiben beim Bearbeiten erlaubt."""
    with owner.connect() as c:
        mine = c.execute(text("""SELECT r.id FROM rudel r JOIN rudel_membership m ON m.rudel_id = r.id
                                 WHERE m.member_id = :m AND r.kind = 'normal' AND r.archived_at IS NULL
                                   AND cf_has_capability(:m, r.id, 'EVENT_CREATE') ORDER BY r.id LIMIT 2"""),
                         {"m": MIA}).scalars().all()
        foreign = c.execute(text("""SELECT r.id FROM rudel r WHERE r.kind = 'normal' AND r.archived_at IS NULL
                                      AND NOT EXISTS (SELECT 1 FROM rudel_membership m
                                                      WHERE m.rudel_id = r.id AND m.member_id = :m)
                                    ORDER BY r.visibility = 'private' DESC, r.id LIMIT 1"""), {"m": MIA}).scalar_one()
    assert len(mine) == 2

    def create(targets):
        eid = uuid7()
        EVENTS.append(eid)
        return eid, cmd(client, MIA, "event.create", {
            "id": str(eid), "title": "Pytest-Ziele", "local_start": "2031-05-07T19:30:00", "duration_min": 60,
            "visibility": "rudel", "rudel_ids": [str(r) for r in targets]})

    _, r = create([mine[0], foreign])
    assert r.status_code == 403 and r.json()["code"] == "forbidden", r.text
    eid, r = create(mine)
    assert r.status_code == 202, r.text
    # fremdes Ziel dazu: abgelehnt; als Admin angelegt, darf Mia es behalten und den Titel ändern
    r = _update(client, owner, MIA, eid, _event_fields(owner, eid, rudel_ids=[str(x) for x in [*mine, foreign]]))
    assert r.status_code == 403, r.text
    with owner.begin() as c:
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": foreign})
    r = _update(client, owner, MIA, eid, _event_fields(owner, eid, title="Pytest-Ziele umbenannt", rudel_ids=[
        str(x) for x in [mine[0], foreign]]))
    assert r.status_code == 202, r.text


# ---------------------------------------------------------------- Wiederholungsregeln (D3)


@pytest.mark.parametrize("rule", ["FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30", "FREQ=DAILY;BYSETPOS=5",
                                  "FREQ=MONTHLY;BYMONTHDAY=31;BYMONTH=4", "FREQ=DAILY;INTERVAL=0",
                                  "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYSETPOS=32"])
def test_rule_without_hits_is_rejected_quickly(rule):
    t = time.perf_counter()
    with pytest.raises(ValueError):
        check_rrule(rule)
    assert time.perf_counter() - t < 0.1  # früher bis ins Jahr 9999 gerechnet (Sekunden je Anfrage)


@pytest.mark.parametrize("rule", ["FREQ=WEEKLY;BYDAY=WE", "FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO",
                                  "FREQ=MONTHLY;BYDAY=-1FR", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29",
                                  "FREQ=WEEKLY;COUNT=4", "FREQ=MONTHLY;BYMONTHDAY=13;BYDAY=FR"])
def test_usual_rules_still_pass(rule):
    assert check_rrule(rule) == rule


def test_preview_rule_rejects_far_dates_and_empty_rules(client):
    headers = {"Authorization": f"Bearer {token_for(MIA)}"}
    t = time.perf_counter()
    r = client.post("/api/v1/events/preview-rule", headers=headers,
                    json={"local_start": "2026-11-02T18:00:00", "duration_min": 60,
                          "rrule": "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30"})
    assert r.status_code == 422 and time.perf_counter() - t < 2
    r = client.post("/api/v1/events/preview-rule", headers=headers,
                    json={"local_start": "0001-01-01T18:00:00", "duration_min": 60, "rrule": "FREQ=DAILY"})
    assert r.status_code == 422


def test_occurrence_time_is_wall_time():
    with pytest.raises(ValidationError):
        OccurrenceUpdate(occurrence_id=uuid7(), local_start="2026-11-02T18:00:00Z")
    assert OccurrenceUpdate(occurrence_id=uuid7(), local_start="2026-11-02T18:00:00").local_start.hour == 18


# ---------------------------------------------------------------- Eingaben ohne 500 (D4), Schlüssel (D5, D13)


def test_nul_bytes_and_huge_numbers_are_422(client):
    r = cmd(client, MIA, "commitment.set", {"occurrence_id": str(uuid7()), "status": "going", "comment": "a\x00b"})
    assert r.status_code == 422 and r.json()["code"] == "invalid_command", r.text
    r = cmd(client, MIA, "profile.set_field", {"field": "birthday", "value": {"day": 10**30, "month": 1}})
    assert r.status_code == 422, r.text
    r = cmd(client, MIA, "event.create", {"id": str(uuid7()), "title": "Pytest", "local_start": "9999-12-31T23:00:00",
                                          "duration_min": 20_160, "visibility": "private"})
    assert r.status_code == 422, r.text


def test_idempotency_key_belongs_to_person_and_command(client):
    key = uuid7()
    payload = {"member_id": str(uuid7())}
    first = cmd(client, MIA, "member.unblock", payload, key)
    assert first.status_code == 202, first.text
    assert cmd(client, MIA, "member.unblock", payload, key).json() == first.json()
    r = cmd(client, TOM, "member.unblock", payload, key)
    assert r.status_code == 409 and r.json()["code"] == "idempotency_conflict"
    r = cmd(client, MIA, "conversation.archive_for_me", {"conversation_id": str(uuid7()), "archived": True}, key)
    assert r.status_code == 409 and r.json()["code"] == "idempotency_conflict"
    r = cmd(client, MIA, "member.unblock", payload, uuid4())
    assert r.status_code == 422 and r.json()["code"] == "invalid_key"


def test_command_names_the_owner_of_the_device_data(client):
    """Personenwechsel im selben Browser: Nennt die App (X-CF-Member) eine andere Person als die Sitzung, passiert
    nichts, auch der Schlüssel bleibt frei. Ohne Kopfzeile (ältere Apps) wie bisher."""
    key, payload = uuid7(), {"member_id": str(uuid7())}
    KEYS.append(key)

    def send(who: UUID, owner: str | None):
        head = {"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key)}
        return client.post("/api/v1/commands/member.unblock", json=payload,
                           headers=head | ({"X-CF-Member": owner} if owner else {}))

    for owner in (str(MIA), "keine-id"):
        r = send(TOM, owner)
        assert r.status_code == 409 and r.json()["code"] == "wrong_member", r.text
    assert send(MIA, str(MIA).upper()).status_code == 202
    assert send(MIA, None).status_code == 202


def test_every_endpoint_checks_the_person_the_tab_shows(client, owner):
    """Der Tab zeigt noch Mia, das Cookie gehört inzwischen Ada: 409 auf jedem Weg, und nichts ist geschehen."""
    session = {"Authorization": f"Bearer {token_for(ADA)}"}
    calls = [("POST", "/api/v1/me/app-deletion", {"json": {}}),
             ("POST", "/api/v1/me/app-deletion/restore", {}),
             ("POST", "/api/v1/admin/auth-providers", {"json": {}}),
             ("POST", "/api/v1/admin/assets", {"content": b"x"}),
             ("POST", "/api/v1/files?name=a.png&purpose=attachment", {"content": b"x"}),
             ("POST", "/api/v1/me/identities/link", {"json": {"provider": "email", "client": "web"}}),
             ("POST", "/api/v1/commands/member.unblock", {"json": {}, "headers": {"Idempotency-Key": str(uuid7())}}),
             ("GET", "/api/v1/search?q=training", {}),
             ("GET", "/api/v1/me/plugins", {}),
             ("PUT", "/api/v1/plugins/probe/consent", {"json": {"grants": [{"scope": "identity"}]}}),
             ("DELETE", "/api/v1/plugins/probe/consent", {}),
             ("POST", "/api/v1/plugins/probe/token", {}),
             ("GET", "/api/v1/plugins/probe/access", {}),
             ("GET", "/api/v1/plugins/probe/records/liste", {}),
             ("POST", "/api/v1/auth/logout", {})]

    def state():
        with owner.begin() as conn:
            return conn.execute(text("""SELECT m.app_deletion_at, (SELECT count(*) FROM file WHERE uploaded_by = m.id),
                (SELECT count(*) FROM audit_log), (SELECT count(*) FROM session s
                    WHERE s.member_id = m.id AND s.revoked_at IS NOT NULL)
                FROM member m WHERE m.id = :m"""), {"m": ADA}).one()

    before = state()
    for method, path, kw in calls:
        headers = session | kw.get("headers", {}) | {"X-CF-Member": str(MIA)}
        r = client.request(method, path, **kw | {"headers": headers})
        assert r.status_code == 409 and r.json()["code"] == "wrong_member", (path, r.text)
    assert state() == before
    assert client.get("/api/v1/me", headers=session | {"X-CF-Member": str(ADA)}).status_code == 200
    assert client.get("/api/v1/me", headers=session).status_code == 200


# ---------------------------------------------------------------- Zusagen für Dritte (D6)


def test_responsible_cannot_commit_outsiders(client, owner):
    oid = occurrence(owner, [MIA])
    outsider = uuid7()
    MEMBERS.append(outsider)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email)
                          VALUES (:id, 'Pytest Außen', 'Pytest', 'Außen', :e)"""),
                  {"id": outsider, "e": f"pytest-aussen-{str(outsider)[-8:]}@example.org"})
    r = commit(client, token_for(TOM), oid, "going", member=outsider)
    assert r.status_code == 422 and r.json()["code"] == "not_in_audience", r.text
    r = commit(client, token_for(TOM), oid, "going", member=MIA)
    assert r.status_code == 202, r.text


# ---------------------------------------------------------------- Schreibsperre auf allen Textpfaden (D2)


def test_muted_member_writes_no_text_anywhere(client, owner):
    oid = occurrence(owner, [MIA])
    mute(owner, MIA)
    mute(owner, ADA)
    try:
        assert code(cmd(client, MIA, "profile.set_display_name", {"display_name": "Pytest Gesperrt"})) == "muted"
        assert code(cmd(client, MIA, "profile.set_field", {"field": "about", "value": "Pytest"})) == "muted"
        r = cmd(client, MIA, "commitment.set", {"occurrence_id": str(oid), "status": "going", "comment": "Pytest"})
        assert code(r) == "muted", r.text
        # Zusagen ohne neuen Text bleiben erlaubt (wie Reagieren und Abstimmen)
        assert cmd(client, MIA, "commitment.set", {"occurrence_id": str(oid), "status": "going"}).status_code == 202
        with owner.connect() as c:
            start = c.execute(text("SELECT start_at FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
        r = cmd(client, MIA, "ride.offer", {"id": str(uuid7()), "occurrence_id": str(oid),
                                            "depart_at": (start - timedelta(hours=1)).isoformat(),
                                            "meeting_point": "Pytest", "seats": 2})
        assert code(r) == "muted", r.text
        nid = uuid7()
        NEWS.append(nid)
        r = cmd(client, ADA, "news.create", {"id": str(nid), "title": "Pytest", "body": "x", "audience": "club"})
        assert code(r) == "muted", r.text
    finally:
        lift_all(owner)


# ---------------------------------------------------------------- Reaktionen, Terminfindung (D12, D13)


@pytest.mark.parametrize("emoji", ["👍", "❤️", "👍🏽", "👨‍👩‍👧", "🇩🇪", "1️⃣"])
def test_emoji_accepted(emoji):
    assert _emoji(emoji) == emoji


@pytest.mark.parametrize("value", ["hi", "+1", "<b>", "1", "\u200b", "👍 gut"])
def test_reaction_text_rejected(value, client):
    with pytest.raises(ValueError):
        _emoji(value)
    r = cmd(client, MIA, "reaction.set", {"message_id": str(uuid7()), "emoji": value, "on": True})
    assert r.status_code == 422


def test_poll_commitments_only_for_the_chosen_time():
    timed = SimpleNamespace(starts_at=datetime(2026, 11, 14, 17, 0, tzinfo=UTC), all_day=False)  # 18:00 in Berlin
    _check_option_time(timed, datetime(2026, 11, 14, 18, 0))
    with pytest.raises(Exception, match="Option"):
        _check_option_time(timed, datetime(2026, 11, 14, 19, 0))
    day = SimpleNamespace(starts_at=datetime(2026, 11, 13, 23, 0, tzinfo=UTC), all_day=True)  # 14.11. in Berlin
    _check_option_time(day, datetime(2026, 11, 14, 10, 0))
    with pytest.raises(Exception, match="Option"):
        _check_option_time(day, datetime(2026, 11, 15, 10, 0))
