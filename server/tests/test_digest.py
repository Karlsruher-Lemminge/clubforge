"""Mail-Digest (SPEC.md F-NOT-01/03): Zeitpunkte, Inhalt nur aus Sichtbarem, genau einmal je Person und Zeitraum,
leere Zusammenfassung ohne Mail, gesperrte und inaktive Personen ohne, Abmeldung mit einem Klick, Versand über die
Zustellung.

Die Uhr ist vorgegeben: nächster Montag 07:05 (Wochen-Zeitraum, der gerade läuft). Den legt der Worker des Stacks noch
nicht an, er kennt nur fällige Zeiträume. Die Daten sind direkt eingefügt (ohne Ereignisse), bis auf die Umfrage.
"""

import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import digest
from clubforge.delivery import deliver_due
from clubforge.ids import stable, uuid7
from clubforge.mail import build_digest_mail, unsubscribe_token
from clubforge.notify_model import TZ

from .conftest import PERSONAS
from .test_chats import cmd, ok
from .test_delivery import find_mail, headers_of

ADA, TOM, PIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["pia"]
SCHWIMMEN, KASSE = stable("rudel", "schwimmen"), stable("rudel", "kasse")
STARTED = datetime.now(UTC)
EVENTS: list[UUID] = []
NEWS: list[UUID] = []
MESSAGES: list[UUID] = []
CONVS: list[UUID] = []
EXTRA: list[UUID] = []  # weitere Personen mit Digest-Zeilen (Stücke)


def next_monday(hour: int = 7, minute: int = 5) -> datetime:
    local = datetime.now(TZ).replace(hour=hour, minute=minute, second=0, microsecond=0)
    return (local + timedelta(days=7 - local.weekday())).astimezone(UTC)


NOW = next_monday()
# Frühester Beginn, den der Digest noch zeigt (Termine ab Ende des Zeitraums, sortiert nach Beginn, höchstens LIMIT):
# Die Termine dieser Datei beginnen genau dann und stehen so vor allen fremden (crowd).
FIRST = NOW


@pytest.fixture(scope="module")
def member(owner) -> UUID:
    """Aktives Mitglied im Rudel Schwimmen ohne Persona, nicht im Rudel Kasse."""
    with owner.connect() as c:
        return c.execute(text("""SELECT m.id FROM member m JOIN rudel_membership rm ON rm.member_id = m.id
                                 WHERE rm.rudel_id = :s AND m.status = 'active' AND m.app_blocked_at IS NULL
                                   AND m.email IS NOT NULL AND NOT (m.id = ANY(:p))
                                   AND NOT EXISTS (SELECT 1 FROM rudel_membership k WHERE k.member_id = m.id
                                                   AND k.rudel_id = :k)
                                 ORDER BY m.id OFFSET 3 LIMIT 1"""),
                         {"s": SCHWIMMEN, "k": KASSE, "p": list(PERSONAS.values())}).scalar_one()


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner, member):
    yield
    with owner.begin() as c:
        occs = list(c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS}).scalars())
        p = {"e": EVENTS, "o": occs, "n": NEWS, "msg": MESSAGES, "m": member, "s": STARTED, "cv": CONVS, "x": EXTRA}
        for sql in ("DELETE FROM notification_delivery WHERE rule_key = 'digest' AND member_id = :m",
                    "DELETE FROM notification_delivery WHERE rule_key = 'digest' AND member_id = ANY(:x) "
                    "AND created_at >= :s",
                    "DELETE FROM report WHERE target_id = ANY(:msg)",
                    "DELETE FROM message WHERE conversation_id = ANY(:cv)",
                    "DELETE FROM conversation_participant WHERE conversation_id = ANY(:cv)",
                    "DELETE FROM conversation WHERE id = ANY(:cv)",
                    "DELETE FROM notification_delivery WHERE message_id = ANY(:msg)",
                    "DELETE FROM notification WHERE message_id = ANY(:msg)",
                    "DELETE FROM poll_vote WHERE poll_id = ANY(:msg)",
                    "DELETE FROM poll_option WHERE poll_id = ANY(:msg)",
                    "DELETE FROM poll_result WHERE id = ANY(:msg)", "DELETE FROM poll WHERE id = ANY(:msg)",
                    "DELETE FROM message WHERE id = ANY(:msg)",
                    "DELETE FROM ride_passenger WHERE ride_id IN (SELECT id FROM ride WHERE occurrence_id = ANY(:o))",
                    "DELETE FROM ride WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)", "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_invitee WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM news_post_rudel WHERE news_post_id = ANY(:n)",
                    "DELETE FROM news_post WHERE id = ANY(:n)",
                    "DELETE FROM member_block WHERE member_id = :m",
                    "UPDATE member_setting SET digest = 'weekly' WHERE member_id = :m",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:msg) AND occurred_at >= :s"):
            c.execute(text(sql), p)


@pytest.fixture(scope="module", autouse=True)
def crowd(owner, _cleanup):
    """So viele fremde Termine im selben Rudel, wie der Digest zeigt, kurz nach FIRST (wie die anderer Testdateien,
    z. B. test_commands): Die eigenen Termine müssen trotzdem darin stehen."""
    for i in range(digest.LIMIT):
        event(owner, "Pytest-Termin", FIRST + timedelta(minutes=1 + i))


def event(owner, title: str, start: datetime, rudel: UUID | None = SCHWIMMEN, invitee: UUID | None = None) -> UUID:
    """Termin von Tom mit einem Einzeltermin; ohne Rudel privat mit einer eingeladenen Person."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    local = start.astimezone(TZ).replace(tzinfo=None)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                          VALUES (:e, :t, :s, 60, :v, :tom)"""),
                  {"e": eid, "t": title, "s": local, "v": "rudel" if rudel else "private", "tom": TOM})
        if rudel:
            c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                      {"i": uuid7(), "e": eid, "r": rudel})
        else:
            c.execute(text("INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": invitee})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": local.date(), "s": start, "end": start + timedelta(hours=1)})
    return oid


def news(owner, title: str, audience: str, rudel: UUID | None = None) -> UUID:
    nid = uuid7()
    NEWS.append(nid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
                          VALUES (:id, :t, '**Wichtig:** Hallenschuhe (fiktiv)', :a, true, now(), :by)"""),
                  {"id": nid, "t": title, "a": audience, "by": ADA})
        if rudel:
            c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:i, :n, :r)"),
                      {"i": uuid7(), "n": nid, "r": rudel})
    return nid


def message(owner, conv: UUID, author: UUID, body: str) -> UUID:
    mid = uuid7()
    MESSAGES.append(mid)
    with owner.begin() as c:
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :a, :b)"),
                  {"id": mid, "c": conv, "a": author, "b": body})
    return mid


def sections(owner, member: UUID, now: datetime = NOW) -> dict:
    _, start, end = digest.period("weekly", now)
    with owner.connect() as c:
        return digest.collect(c, member, start, end)


def titles(sec: dict, key: str) -> list[str]:
    return [x["title"] for x in sec.get(key, [])]


def test_periods_in_club_time():
    mon = datetime(2026, 10, 12, 7, 5, tzinfo=TZ)  # Montag
    assert digest.period("weekly", mon)[0] == "weekly:2026-W42"
    assert digest.period("weekly", mon - timedelta(minutes=10)) is None  # Sonntag-Zeitraum ist länger als 24 h her
    assert digest.period("weekly", mon + timedelta(days=1, minutes=-10))[0] == "weekly:2026-W42"  # nachholen
    assert digest.period("weekly", mon + timedelta(days=2)) is None
    key, start, end = digest.period("daily", datetime(2026, 10, 15, 6, 59, tzinfo=TZ))
    assert key == "daily:2026-10-14" and end == datetime(2026, 10, 14, 7, tzinfo=TZ)
    assert end - start == timedelta(days=1)
    assert digest.period("daily", datetime(2026, 10, 15, 7, 0, tzinfo=TZ))[0] == "daily:2026-10-15"
    # Winterzeit: 07:00 bleibt 07:00 Ortszeit
    assert digest.period("daily", datetime(2026, 10, 26, 7, 1, tzinfo=TZ))[2].astimezone(UTC).hour == 6
    assert digest.period("off", mon) is None


def test_content_is_only_what_the_member_sees(owner, client, member):
    soon = FIRST
    mine = event(owner, "Pytest-Digest Training", soon)
    event(owner, "Pytest-Digest Kasse", soon, rudel=KASSE)
    event(owner, "Pytest-Digest Privat", soon, rudel=None, invitee=PIA)
    news(owner, "Pytest-Digest Verein", "club")
    news(owner, "Pytest-Digest Kassenbericht", "rudel", KASSE)
    sec = sections(owner, member)
    assert "Pytest-Digest Training" in titles(sec, "new_events")
    shown = titles(sec, "new_events") + titles(sec, "upcoming")
    assert {"Pytest-Digest Kasse", "Pytest-Digest Privat"}.isdisjoint(shown)
    up = next(x for x in sec["upcoming"] if x["title"] == "Pytest-Digest Training")
    assert (up["status"], up["open"], up["url"]) == ("Noch keine Antwort", True, f"/events/{mine}")
    assert "Pytest-Digest Verein" in titles(sec, "news") and "Pytest-Digest Kassenbericht" not in titles(sec, "news")
    verein = next(x for x in sec["news"] if x["title"] == "Pytest-Digest Verein")
    assert verein["text"] == "Wichtig: Hallenschuhe (fiktiv)"

    # Zusage dabei, dann bietet Tom eine Fahrt an: Status und neue Mitfahrt
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:id, :o, :m, 'going', :m)"""), {"id": uuid7(), "o": mine, "m": member})
        c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                          VALUES (:id, :o, :t, :d, 'Parkplatz (fiktiv)', 3)"""),
                  {"id": uuid7(), "o": mine, "t": TOM, "d": soon - timedelta(hours=1)})
    sec = sections(owner, member)
    assert next(x for x in sec["upcoming"] if x["title"] == "Pytest-Digest Training")["status"] == "Dabei"
    ride = next(x for x in sec["rides"] if x["title"] == "Pytest-Digest Training")
    assert ride["free"] == 3 and ride["driver"]

    # Blockiert: keine Fahrt dieser Person
    with owner.begin() as c:
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :t)"),
                  {"i": uuid7(), "m": member, "t": TOM})
    assert "Pytest-Digest Training" not in titles(sections(owner, member), "rides")
    with owner.begin() as c:
        c.execute(text("DELETE FROM member_block WHERE member_id = :m"), {"m": member})


def test_news_of_blocked_author_only_if_important(owner, member):
    plain, important = news(owner, "Pytest-Blockiert", "club"), news(owner, "Pytest-Blockiert-Wichtig", "club")
    with owner.begin() as c:
        c.execute(text("UPDATE news_post SET important = true WHERE id = :n"), {"n": important})
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :a)"),
                  {"i": uuid7(), "m": member, "a": ADA})
    try:
        got = titles(sections(owner, member), "news")
        assert "Pytest-Blockiert-Wichtig" in got and "Pytest-Blockiert" not in got
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_block WHERE member_id = :m"), {"m": member})
            c.execute(text("DELETE FROM news_post WHERE id = ANY(:n)"), {"n": [plain, important]})


def test_unread_counts_per_conversation_without_expiring_text(owner, member):
    with owner.connect() as c:
        conv = c.execute(text("""SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'topic' AND NOT locked
                                 ORDER BY id LIMIT 1"""), {"r": SCHWIMMEN}).scalar_one()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at)
                          VALUES (:id, :c, :m, now() - interval '1 minute')
                          ON CONFLICT (conversation_id, member_id) DO UPDATE SET last_read_at = excluded.last_read_at,
                            notify_level = NULL, archived = false"""),
                  {"id": stable("conversation_participant", conv, member), "c": conv, "m": member})
    message(owner, conv, TOM, "Pytest-Digest erste Nachricht")
    message(owner, conv, TOM, "Pytest-Digest *zweite* Nachricht\nmit zweiter Zeile")
    entry = next(x for x in sections(owner, member)["unread"] if x["url"] == f"/chats/{conv}")
    assert (entry["count"], entry["text"]) == (2, "Pytest-Digest zweite Nachricht")
    # Nachrichten blockierter Personen zählen nicht
    with owner.begin() as c:
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :p)"),
                  {"i": uuid7(), "m": member, "p": PIA})
    message(owner, conv, PIA, "Pytest-Digest von Pia")
    assert next(x for x in sections(owner, member)["unread"] if x["url"] == f"/chats/{conv}")["count"] == 2
    # selbstlöschend (Frist an der Unterhaltung, der Trigger setzt expires_at): Zahl ja, Text nein
    with owner.begin() as c:
        c.execute(text("UPDATE conversation SET message_ttl = interval '30 days' WHERE id = :c"), {"c": conv})
    try:
        message(owner, conv, TOM, "Pytest-Digest geheim")
        entry = next(x for x in sections(owner, member)["unread"] if x["url"] == f"/chats/{conv}")
        assert (entry["count"], entry["text"]) == (3, None)
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE conversation SET message_ttl = NULL WHERE id = :c"), {"c": conv})
    # stumm: gar nicht
    with owner.begin() as c:
        c.execute(text("UPDATE conversation_participant SET notify_level = 'muted' WHERE conversation_id = :c "
                       "AND member_id = :m"), {"c": conv, "m": member})
    assert all(x["url"] != f"/chats/{conv}" for x in sections(owner, member).get("unread", []))
    with owner.begin() as c:
        c.execute(text("UPDATE conversation_participant SET notify_level = NULL WHERE conversation_id = :c "
                       "AND member_id = :m"), {"c": conv, "m": member})


def test_open_polls_without_my_vote(owner, client, member):
    with owner.connect() as c:
        conv = c.execute(text("""SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'topic' AND NOT locked
                                 ORDER BY id LIMIT 1"""), {"r": SCHWIMMEN}).scalar_one()
    pid = uuid7()
    MESSAGES.append(pid)
    opts = [{"id": str(uuid7()), "label": x} for x in ("Ja", "Nein")]
    ok(cmd(client, TOM, "poll.create", {"id": str(pid), "conversation_id": str(conv),
                                        "question": "Pytest-Digest Hallenzeit?", "options": opts}))
    assert "Pytest-Digest Hallenzeit?" in titles(sections(owner, member), "polls")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO poll_vote (id, poll_id, option_id, member_id, answer)
                          VALUES (:id, :p, :o, :m, 'yes')"""),
                  {"id": uuid7(), "p": pid, "o": opts[0]["id"], "m": member})
    assert "Pytest-Digest Hallenzeit?" not in titles(sections(owner, member), "polls")


def test_once_per_member_and_period_and_sent_as_mail(owner, member):
    with owner.begin() as c:
        assert digest.create_digests(c, NOW, only=[member]) == 1
        assert digest.create_digests(c, NOW, only=[member]) == 0  # genau einmal
    key = digest.period("weekly", NOW)[0]
    with owner.connect() as c:
        # nur der Zeitraum des Tests: der Worker des Stacks kann für den laufenden Zeitraum eine eigene Zeile anlegen
        rows = c.execute(text("SELECT * FROM notification_delivery WHERE member_id = :m AND rule_key = 'digest' "
                              "AND tag = :k"), {"m": member, "k": key}).all()
    assert len(rows) == 1 and rows[0].id == stable("digest", member, key) and rows[0].status == "pending"
    body = json.loads(rows[0].body)
    assert body["freq"] == "weekly" and "Pytest-Digest Training" in titles(body["sections"], "new_events")
    # Versand über die Zustellung (in die Zukunft verschoben, damit der Worker des Stacks ihn nicht nimmt)
    assert deliver_due(NOW + digest.SPREAD, only=[rows[0].id]) == 1
    with owner.connect() as c:
        assert c.execute(text("SELECT status FROM notification_delivery WHERE id = :i"),
                         {"i": rows[0].id}).scalar() == "sent"
    found = find_mail(rows[0].title)
    h = headers_of(found["ID"])
    assert h["list-unsubscribe-post"] == ["List-Unsubscribe=One-Click"]
    assert "/api/v1/notifications/unsubscribe?t=" in h["list-unsubscribe"][0]


def test_empty_digest_is_not_sent(owner, member):
    long_ago = datetime(2020, 3, 2, 7, 5, tzinfo=TZ)  # Montag ohne Daten
    with owner.begin() as c:
        assert digest.create_digests(c, long_ago, only=[member]) == 0
        row = c.execute(text("""SELECT status, reason FROM notification_delivery WHERE member_id = :m
                                AND tag = 'weekly:2020-W10'"""), {"m": member}).one()
    assert (row.status, row.reason) == ("suppressed", "empty")


def test_blocked_inactive_and_off_get_nothing(owner, member):
    later = (NOW.astimezone(TZ) + timedelta(days=7)).astimezone(UTC)  # Ortszeit, auch über die Zeitumstellung
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_blocked_at = now() WHERE id = :m"), {"m": member})
        assert digest.create_digests(c, later, only=[member]) == 0
        c.execute(text("UPDATE member SET app_blocked_at = NULL WHERE id = :m"), {"m": member})
        c.execute(text("""INSERT INTO member_setting (id, member_id, digest) VALUES (:id, :m, 'off')
                          ON CONFLICT (member_id) DO UPDATE SET digest = 'off'"""),
                  {"id": stable("member_setting", member), "m": member})
        assert digest.create_digests(c, later, only=[member]) == 0
        inactive = c.execute(text("SELECT id FROM member WHERE status <> 'active' LIMIT 1")).scalar()
        if inactive:
            assert digest.create_digests(c, later, only=[inactive]) == 0
        n = c.execute(text("SELECT count(*) FROM notification_delivery WHERE rule_key = 'digest' AND tag = :k"),
                      {"k": digest.period("weekly", later)[0]}).scalar()
    assert n == 0


def setting(c, member: UUID) -> str:
    return c.execute(text("SELECT digest FROM member_setting WHERE member_id = :m"), {"m": member}).scalar()


def test_setting_command_and_one_click_unsubscribe(client, owner, member):
    ok(cmd(client, member, "notification_digest.set", {"frequency": "daily"}))
    with owner.connect() as c:
        assert setting(c, member) == "daily"
    r = client.post("/api/v1/notifications/unsubscribe", params={"t": unsubscribe_token(member, "digest")})
    assert r.status_code == 200 and "Mail-Zusammenfassung" in r.text
    with owner.connect() as c:
        assert setting(c, member) == "off"
    page = client.get("/api/v1/notifications/unsubscribe", params={"t": unsubscribe_token(member, "digest")})
    assert page.status_code == 200 and "Mail-Zusammenfassung" in page.text
    assert cmd(client, member, "notification_digest.set", {"frequency": "hourly"}).status_code == 422


def test_mail_layout_and_escaping(member):
    m = build_digest_mail(to="x@example.org", member_id=member, title="Deine Wochenzusammenfassung, KW 42",
                          sections={"unread": [{"title": "<b>Thema</b>", "count": 2, "author": "Tom", "text": None,
                                                "url": "/chats/x"}],
                                    "news": [{"title": "Neu\r\nBcc: x@example.org", "text": "kurz", "author": "Ada",
                                              "url": "https://evil.example/"}]})
    html = m.get_body(("html",)).get_content()
    plain = m.get_body(("plain",)).get_content()
    assert "&lt;b&gt;Thema&lt;/b&gt;" in html and "2 neue Nachrichten" in plain and "Tom:" not in plain
    assert "evil.example" not in html  # nur Pfade in die App
    assert "Bcc" not in m and m["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    assert m["Subject"] == ("Deine Wochenzusammenfassung, KW 42")


# ---------------------------------------------------------------- Nacharbeiten aus dem Review


def conversation(owner, **cols) -> UUID:
    cid = uuid7()
    CONVS.append(cid)
    keys = ", ".join(cols)
    vals = ", ".join(f"CAST(:{k} AS jsonb)" if k == "participant_ids" else f":{k}" for k in cols)
    with owner.begin() as c:
        c.execute(text(f"INSERT INTO conversation (id, {keys}) VALUES (:id, {vals})"),
                  {"id": cid, **{k: json.dumps(v) if k == "participant_ids" else v for k, v in cols.items()}})
    return cid


def unread_urls(owner, member: UUID) -> dict[str, int]:
    return {x["url"]: x["count"] for x in sections(owner, member).get("unread", [])}


def test_unread_in_dm_event_and_ride_chats(owner, member):
    """Auch Direktnachrichten, Event- und Fahrt-Chats (vorher nur Rudel-Unterhaltungen); ohne Lesestand ist alles neu,
    wie in der Chat-Liste der App. Im Fahrt-Chat nur, was die Person lesen darf (nach dem Aussteigen nichts mehr)."""
    dm = conversation(owner, kind="dm", participant_ids=sorted([str(member), str(TOM)]))
    message(owner, dm, TOM, "Pytest-Digest DM")
    occ = event(owner, "Pytest-Digest Chat-Termin", NOW + timedelta(days=3))
    ev = conversation(owner, kind="event", occurrence_id=occ)
    message(owner, ev, TOM, "Pytest-Digest Event-Chat")
    ride = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                          VALUES (:id, :o, :t, :d, 'Parkplatz (fiktiv)', 3)"""),
                  {"id": ride, "o": occ, "t": TOM, "d": NOW + timedelta(days=3)})
        c.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:i, :r, :m)"),
                  {"i": uuid7(), "r": ride, "m": member})
    rc = conversation(owner, kind="ride", ride_id=ride, participant_ids=sorted([str(member), str(TOM)]))
    message(owner, rc, TOM, "Pytest-Digest Fahrt 1")  # der Trigger setzt participant_ids = Fahrer und Mitfahrende
    with owner.begin() as c:  # ausgestiegen: die Unterhaltung bleibt, spätere Nachrichten sind nicht mehr lesbar
        c.execute(text("DELETE FROM ride_passenger WHERE ride_id = :r AND member_id = :m"), {"r": ride, "m": member})
    message(owner, rc, TOM, "Pytest-Digest Fahrt 2")
    got = unread_urls(owner, member)
    assert got.get(f"/chats/{dm}") == 1 and got.get(f"/chats/{ev}") == 1
    assert got.get(f"/chats/{rc}") == 1, got


def test_moderated_and_own_reported_messages_left_out(owner, member):
    dm = conversation(owner, kind="dm", participant_ids=sorted([str(member), str(TOM)]))
    message(owner, dm, TOM, "Pytest-Digest normal")
    review = message(owner, dm, TOM, "Pytest-Digest wird geprüft")
    reported = message(owner, dm, TOM, "Pytest-Digest gemeldet")
    with owner.begin() as c:
        c.execute(text("UPDATE message SET moderation_state = 'under_review' WHERE id = :i"), {"i": review})
        c.execute(text("""INSERT INTO report (id, target_type, target_id, reporter_id, reason, scope, status)
                          VALUES (:id, 'message', :t, :m, 'spam', 'club', 'open')"""),
                  {"id": uuid7(), "t": reported, "m": member})
    assert unread_urls(owner, member).get(f"/chats/{dm}") == 1


def test_poll_in_expiring_conversation_without_question(owner, client, member):
    with owner.connect() as c:
        conv = c.execute(text("""SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'topic' AND NOT locked
                                 ORDER BY id LIMIT 1"""), {"r": SCHWIMMEN}).scalar_one()
    with owner.begin() as c:
        c.execute(text("UPDATE conversation SET message_ttl = interval '30 days' WHERE id = :c"), {"c": conv})
    try:
        pid = uuid7()
        MESSAGES.append(pid)
        opts = [{"id": str(uuid7()), "label": x} for x in ("Ja", "Nein")]
        ok(cmd(client, TOM, "poll.create", {"id": str(pid), "conversation_id": str(conv),
                                            "question": "Pytest-Digest geheime Frage?", "options": opts}))
        polls = sections(owner, member).get("polls", [])
        mine = [x for x in polls if x["url"] == f"/chats/{conv}"]
        assert mine and all(x["title"] == "Umfrage" for x in mine)
        assert "Pytest-Digest geheime Frage?" not in json.dumps(polls)
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE conversation SET message_ttl = NULL WHERE id = :c"), {"c": conv})


def test_content_cleared_after_sending_and_deleted_after_30_days(owner, member):
    sent, pending, old = uuid7(), uuid7(), uuid7()
    with owner.begin() as c:
        for i, st, age in ((sent, "sent", 1), (pending, "pending", 1), (old, "suppressed", 31)):
            c.execute(text("""INSERT INTO notification_delivery (id, member_id, rule_key, channel, status, title, body,
                                                                 target_url, tag, not_before, created_at)
                              VALUES (:id, :m, 'digest', 'mail', :st, 'Pytest-Digest', '{"sections": {}}', '/', :tag,
                                      now() + interval '1 day', now() - make_interval(days => :a))"""),
                      {"id": i, "m": member, "st": st, "tag": f"pytest:{i}", "a": age})
    with owner.begin() as c:
        digest.housekeeping(c, datetime.now(UTC))
        rows = dict(c.execute(text("SELECT id, body FROM notification_delivery WHERE id = ANY(:i)"),
                              {"i": [sent, pending, old]}).all())
    assert rows == {sent: None, pending: '{"sections": {}}'}


def test_created_in_chunks(owner, member, monkeypatch):
    with owner.connect() as c:
        others = list(c.execute(text("""SELECT m.id FROM member m WHERE m.status = 'active' AND m.app_blocked_at IS NULL
                                         AND m.email IS NOT NULL AND m.id <> :m AND NOT (m.id = ANY(:p))
                                         ORDER BY m.id LIMIT 2"""),
                                {"m": member, "p": list(PERSONAS.values())}).scalars())
    EXTRA.extend(others)
    who = [member, *others]
    later = (NOW.astimezone(TZ) + timedelta(days=14)).astimezone(UTC)
    with owner.begin() as c:
        c.execute(text("UPDATE member_setting SET digest = 'weekly' WHERE member_id = ANY(:w)"), {"w": who})
    calls: list[int] = []
    real = digest.create_digests

    def counting(conn, now, only=None, **kw):
        calls.append(1)
        return real(conn, now, only=only, **kw)

    monkeypatch.setattr(digest, "CHUNK", 1)
    monkeypatch.setattr(digest, "create_digests", counting)
    digest.digest_once(later, only=who)
    with owner.connect() as c:
        n = c.execute(text("SELECT count(*) FROM notification_delivery WHERE rule_key = 'digest' AND tag = :k "
                           "AND member_id = ANY(:w)"), {"k": digest.period("weekly", later)[0], "w": who}).scalar()
    assert n == 3 and len(calls) >= 3


def test_spike_visibility_functions_are_gone(owner):
    """Die `cf_can_see_*` aus dem Spike kannten nur Rudel-Unterhaltungen; niemand soll sie mehr arglos benutzen."""
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM pg_proc WHERE proname LIKE 'cf_can_see%'")).scalar() == 0


def test_switched_off_modules_left_out(owner, client, member):
    """Ausgeschaltete Module (Verwaltung › Module) fehlen im Digest: Mitfahrten samt Fahrt-Chat, Umfragen, Neuigkeiten
    samt Kommentaren und Direktnachrichten. Termine und andere Unterhaltungen bleiben."""
    occ = event(owner, "Pytest-Digest Modul-Termin", FIRST)
    nid = news(owner, "Pytest-Digest Modul-Neuigkeit", "club")
    ride = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:id, :o, :m, 'going', :m)"""), {"id": uuid7(), "o": occ, "m": member})
        c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                          VALUES (:id, :o, :t, :d, 'Parkplatz (fiktiv)', 3)"""),
                  {"id": ride, "o": occ, "t": TOM, "d": NOW + timedelta(days=2)})
        c.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:i, :r, :m)"),
                  {"i": uuid7(), "r": ride, "m": member})
    dm = conversation(owner, kind="dm", participant_ids=sorted([str(member), str(TOM)]))
    message(owner, dm, TOM, "Pytest-Digest Modul-DM")
    rc = conversation(owner, kind="ride", ride_id=ride, participant_ids=sorted([str(member), str(TOM)]))
    message(owner, rc, TOM, "Pytest-Digest Modul-Fahrt")
    comments = conversation(owner, kind="news", news_post_id=nid)
    with owner.begin() as c:  # die Person folgt den Kommentaren
        c.execute(text("""INSERT INTO conversation_participant (id, conversation_id, member_id)
                          VALUES (:id, :c, :m)"""), {"id": uuid7(), "c": comments, "m": member})
    message(owner, comments, TOM, "Pytest-Digest Modul-Kommentar")
    ev = conversation(owner, kind="event", occurrence_id=occ)
    message(owner, ev, TOM, "Pytest-Digest Modul-Event-Chat")
    pid = uuid7()
    MESSAGES.append(pid)
    opts = [{"id": str(uuid7()), "label": x} for x in ("Ja", "Nein")]
    ok(cmd(client, TOM, "poll.create", {"id": str(pid), "conversation_id": str(ev),
                                        "question": "Pytest-Digest Modul-Umfrage?", "options": opts}))
    _, start, end = digest.period("weekly", NOW)

    def check(on: bool) -> None:
        sec = digest.collect(c, member, start, end)
        urls = {x["url"]: x["count"] for x in sec.get("unread", [])}
        assert ("Pytest-Digest Modul-Termin" in titles(sec, "rides")) is on
        assert ("Pytest-Digest Modul-Neuigkeit" in titles(sec, "news")) is on
        assert ("Pytest-Digest Modul-Umfrage?" in titles(sec, "polls")) is on
        assert (f"/chats/{dm}" in urls) is on and (f"/chats/{rc}" in urls) is on
        assert (f"/news/{nid}" in urls) is on
        # Event-Chat bleibt; die Umfrage zählt dort nur mit eingeschaltetem Modul mit
        assert urls[f"/chats/{ev}"] == (2 if on else 1)
        assert "Pytest-Digest Modul-Termin" in titles(sec, "new_events")

    with owner.connect() as c:  # Schalter nur in dieser Transaktion
        tx = c.begin()
        check(True)
        c.execute(text("""INSERT INTO club_setting (id, key, value) VALUES (:id, 'modules', CAST(:v AS jsonb))
                          ON CONFLICT (key) DO UPDATE SET value = club_setting.value || EXCLUDED.value"""),
                  {"id": stable("club_setting", "modules"),
                   "v": json.dumps({"rides": False, "polls": False, "news": False, "direct_messages": False})})
        check(False)
        tx.rollback()
