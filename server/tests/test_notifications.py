"""Benachrichtigungen: Regel-Matrix, Einstellungen, Ruhezeit, Erinnerungen, Glocke (SPEC.md F-NOT-01…05, § 5).

Die Entscheidung `decide` und die Ruhezeit sind reine Funktionen und werden mit vorgegebener Uhr getestet. Die Regeln
laufen gegen die Datenbank mit synthetischen Ereignissen (frische IDs, die nie in der Outbox stehen), damit der laufende
Worker nicht mitzählt; Nachrichten und Zusagen legen die Tests direkt an, damit auch er keine Ereignisse dazu verteilt.
Nur wenige Tests gehen den ganzen Weg über Command und Worker.
"""

# ruff: noqa: F811  (importierte Fixtures aus test_chats werden als Parameter genutzt)

import json
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text

from clubforge import late_decline
from clubforge.ids import stable, uuid7
from clubforge.notify import create_reminders, notifications
from clubforge.notify_model import (
    Notice,
    Pref,
    Quiet,
    Rule,
    decide,
    in_quiet_hours,
    starts_within,
    urgent,
)
from clubforge.notify_rules import BY_EVENT, BY_KEY, PLANNED, RULES
from clubforge.worker import expire_messages

from .conftest import PERSONAS
from .test_chats import (  # noqa: F401
    DMS,
    EVENTS,
    _cleanup,
    channel_of,
    cmd,
    code,
    new_topic,
    ok,
    one,
    rudel,
    send,
    wait_dispatched,
)

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
PERSONA_IDS = list(PERSONAS.values())

# Vorgegebene Uhr: morgen 12:00 bzw. 23:30 Berlin. Immer in der Zukunft der echten Uhr, damit Zusagen und Termine, die
# die Tests mit echter Uhrzeit anlegen, vor den vorgegebenen Zeitpunkten liegen.
BERLIN = ZoneInfo("Europe/Berlin")
_tomorrow = (datetime.now(BERLIN) + timedelta(days=1)).date()
DAY = datetime(_tomorrow.year, _tomorrow.month, _tomorrow.day, 12, 0, tzinfo=BERLIN).astimezone(UTC)
NIGHT = datetime(_tomorrow.year, _tomorrow.month, _tomorrow.day, 23, 30, tzinfo=BERLIN).astimezone(UTC)
URLS: list[str] = []


# ---------------------------------------------------------------- Matrix und reine Entscheidung


def notice(**kw) -> Notice:
    return Notice(**{"member_id": MIA, "title": "t", "body": "b", "url": "/x", **kw})


def test_matrix_defaults_follow_the_spec():
    """Stichprobe der Zeilen aus SPEC.md § 5: (Push, Mail, Glocke, Digest)."""
    want = {
        "event_created": (0, 0, 1, 1), "occurrence_changed": (1, 1, 1, 0), "occurrence_cancelled": (1, 1, 1, 0),
        "occurrence_uncancelled": (1, 0, 1, 0), "waitlist_promoted": (1, 1, 1, 0), "reminder": (1, 0, 0, 0),
        "min_participants": (1, 0, 1, 0), "commitment_set_for_me": (1, 0, 1, 0), "responsible_assigned": (1, 1, 1, 0),
        "commitment_removed": (1, 0, 1, 0), "late_decline": (1, 0, 1, 0), "commitment_rejected": (1, 1, 1, 0),
        "chat_message": (1, 0, 0, 1), "direct_message": (1, 0, 0, 1), "mention": (1, 1, 1, 1), "reaction": (0, 0, 1, 0),
        "rudel_join_request": (1, 0, 1, 0), "rudel_join_decided": (1, 0, 1, 0),
        "carpool_changed": (1, 0, 1, 0), "news_important": (1, 1, 1, 0), "report_result": (0, 0, 1, 0),
    }
    for key, flags in want.items():
        r = BY_KEY[key]
        assert (r.push, r.mail, r.bell, r.digest) == tuple(map(bool, flags)), key


def test_commitment_rejected_rule():
    """Issue #7: an die handelnde Person selbst, Push und Mail verzögert (Rückmeldung des Geräts), Mail < 48 h."""
    from clubforge.notify_model import SEEN_GRACE

    r = BY_KEY["commitment_rejected"]
    assert r.to_actor and r.group == "Zusagen" and r.events == ("CommitmentRejected",)
    assert r.push_delay == r.mail_delay == SEEN_GRACE == timedelta(minutes=2)
    # sonst nur, was den Zugang zum Konto erweitert (wer es nicht selbst war, soll es merken), und die Erinnerung, die
    # sich jemand über ein Plugin selbst schickt
    assert {x.key for x in RULES if x.to_actor} == {"commitment_rejected", "personal_key_created",
                                                       "identity_changed", "assistant_connected", "plugin_message"}
    p = decide(r, notice(starts_at=DAY + timedelta(hours=47)), None, None, DAY)
    assert [(d.channel, d.not_before) for d in p.deliveries] == [("push", DAY + SEEN_GRACE),
                                                                  ("mail", DAY + SEEN_GRACE)]
    assert [d.channel for d in decide(r, notice(starts_at=DAY + timedelta(hours=49)), None, None, DAY).deliveries] \
        == ["push"]


def test_matrix_integrity():
    keys = [r.key for r in RULES + PLANNED]
    assert len(keys) == len(set(keys))
    assert all(r.recipients is None for r in PLANNED), "vorbereitete Zeilen haben noch keine Empfänger-Funktion"
    for r in RULES:
        assert (r.recipients is not None) == bool(r.events), r.key  # Erinnerungen kommen vom Job, nicht von Ereignissen
    handled = {t for r in RULES for t in r.events}
    assert set(BY_EVENT) == handled
    # Alle Ereignisse, die es gibt und in der Matrix vorkommen, sind angebunden
    for t in ("EventCreated", "OccurrencesAdded", "OccurrenceChanged", "OccurrenceRescheduled", "OccurrenceCancelled",
              "OccurrenceUncancelled", "WaitlistPromoted", "CommitmentChanged", "ResponsibleAssigned", "MessagePosted",
              "ReactionAdded", "RudelJoinRequested", "RudelJoinDecided", "RudelMemberAdded", "CommitmentRejected"):
        assert t in BY_EVENT, t


RULE = Rule("t", "t", "g", push=True, mail=True, bell=True)


def test_decide_defaults_and_overrides():
    n = notice()
    p = decide(RULE, n, None, None, DAY)
    assert p.bell and [(d.channel, d.status) for d in p.deliveries] == [("push", "pending"), ("mail", "pending")]
    # Einstellung der Person überschreibt je Kanal; None bleibt Standard
    p = decide(RULE, n, Pref(push=False, mail=None, bell=False), None, DAY)
    assert not p.bell and [d.channel for d in p.deliveries] == ["mail"]
    off = Rule("t", "t", "g")  # Standard: nichts
    p = decide(off, n, Pref(push=True, bell=True), None, DAY)
    assert p.bell and [d.channel for d in p.deliveries] == ["push"]


def test_quiet_hours_with_fake_clock():
    q = Quiet(True, "22:00", "07:00")
    at = lambda h, m, day=14: datetime(2026, 10, day, h, m, tzinfo=UTC)  # noqa: E731  (Berlin = UTC+2 im Oktober)
    assert in_quiet_hours(at(20, 0), q)  # 22:00 Berlin: Beginn gehört dazu
    assert in_quiet_hours(at(21, 30), q) and in_quiet_hours(at(2, 0), q) and in_quiet_hours(at(4, 59), q)
    assert not in_quiet_hours(at(5, 0), q)  # 07:00 Berlin: Ende gehört nicht mehr dazu
    assert not in_quiet_hours(at(10, 0), q) and not in_quiet_hours(at(19, 59), q)
    # Winterzeit (UTC+1): 06:30 UTC ist 07:30 Berlin
    assert not in_quiet_hours(datetime(2026, 12, 1, 6, 30, tzinfo=UTC), q)
    assert in_quiet_hours(datetime(2026, 12, 1, 5, 59, tzinfo=UTC), q)
    # abgeschaltet, Standard ohne Einstellung, Spanne am selben Tag, Beginn = Ende
    assert not in_quiet_hours(at(21, 30), Quiet(False))
    assert in_quiet_hours(at(21, 30), None)
    day = Quiet(True, "13:00", "14:00")
    assert in_quiet_hours(at(11, 30), day)  # 13:30 Berlin
    assert not in_quiet_hours(at(12, 0), day) and not in_quiet_hours(at(21, 30), day)
    assert not in_quiet_hours(at(21, 30), Quiet(True, "08:00", "08:00"))


def test_quiet_hours_exceptions_and_channels():
    n, hi = notice(), notice(priority="high")
    d = decide(RULE, n, None, None, NIGHT).deliveries
    assert (d[0].channel, d[0].status, d[0].reason) == ("push", "suppressed", "quiet_hours")
    assert (d[1].channel, d[1].status) == ("mail", "pending")  # Mail kennt keine Ruhezeit
    assert decide(RULE, n, None, None, NIGHT).bell  # die Glocke auch nicht
    assert decide(RULE, hi, None, None, NIGHT).deliveries[0].status == "pending"  # Priorität hoch bricht durch
    assert decide(RULE, n, None, Quiet(False), NIGHT).deliveries[0].status == "pending"  # abgeschaltet
    assert decide(RULE, n, None, Quiet(True, "23:00", "05:00"), NIGHT).deliveries[0].status == "suppressed"
    assert decide(RULE, n, None, Quiet(True, "00:00", "05:00"), NIGHT).deliveries[0].status == "pending"


def test_conditions_and_priority():
    soon = Rule("t", "t", "g", mail=True, mail_when=starts_within(timedelta(hours=48)),
                mail_delay=timedelta(hours=24), only_if_unread=True)
    near = notice(starts_at=DAY + timedelta(hours=47))
    far = notice(starts_at=DAY + timedelta(hours=49))
    past = notice(starts_at=DAY - timedelta(hours=1))
    assert [d.channel for d in decide(soon, near, None, None, DAY).deliveries] == ["mail"]
    assert decide(soon, near, None, None, DAY).deliveries[0].not_before == DAY + timedelta(hours=24)
    assert not decide(soon, far, None, None, DAY).deliveries
    assert not decide(soon, past, None, None, DAY).deliveries
    assert not decide(soon, notice(), None, None, DAY).deliveries
    assert urgent(DAY + timedelta(hours=11, minutes=59), DAY) == "high"
    assert urgent(DAY + timedelta(hours=12), DAY) == "normal"
    assert urgent(DAY - timedelta(minutes=1), DAY) == "normal"
    assert urgent(None, DAY) == "normal"


# ---------------------------------------------------------------- Datenbank: Hilfen


@pytest.fixture(scope="module", autouse=True)
def _prefs(owner, _cleanup):
    """Die Seed-Einstellungen der Personas (`seed notifications`) würden die Standardfälle verfälschen: wegräumen,
    am Ende wiederherstellen."""
    tables = ("notification_pref", "member_setting", "rudel_notification_pref", "event_notification_pref")
    with owner.begin() as c:
        saved = {t: [dict(r) for r in c.execute(text(f"SELECT * FROM {t} WHERE member_id = ANY(:m)"),
                                                {"m": PERSONA_IDS}).mappings()] for t in tables}
        levels = [dict(r) for r in c.execute(text("""SELECT conversation_id, member_id, notify_level
                                                     FROM conversation_participant
                                                     WHERE member_id = ANY(:m) AND notify_level IS NOT NULL"""),
                                             {"m": PERSONA_IDS}).mappings()]
        for t in tables:
            c.execute(text(f"DELETE FROM {t} WHERE member_id = ANY(:m)"), {"m": PERSONA_IDS})
        c.execute(text("UPDATE conversation_participant SET notify_level = NULL WHERE member_id = ANY(:m)"),
                  {"m": PERSONA_IDS})
    yield
    with owner.begin() as c:
        for t, rows in saved.items():
            c.execute(text(f"DELETE FROM {t} WHERE member_id = ANY(:m)"), {"m": PERSONA_IDS})
            for r in rows:
                cols = ", ".join(r)
                # jsonb-Listen (dismissed_hints) käme sonst als Postgres-Array an
                r = {k: json.dumps(v) if isinstance(v, (list, dict)) else v for k, v in r.items()}
                c.execute(text(f"INSERT INTO {t} ({cols}) VALUES ({', '.join(f':{k}' for k in r)})"), r)
        for r in levels:
            c.execute(text("""UPDATE conversation_participant SET notify_level = :notify_level
                              WHERE conversation_id = :conversation_id AND member_id = :member_id"""), r)
        for url in URLS:
            c.execute(text("DELETE FROM notification WHERE target_url = :u"), {"u": url})
            c.execute(text("DELETE FROM notification_delivery WHERE target_url = :u"), {"u": url})
        if EVENTS:
            c.execute(text("DELETE FROM event_notification_pref WHERE event_id = ANY(:e)"), {"e": EVENTS})
            # Ereignisse der aufgeräumten Termine mitnehmen: Sonst erzeugt das Abspielen der Outbox (test_commands)
            # die gelöschten Glocken-Einträge neu
            ids = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS})]
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:a)"), {"a": [*EVENTS, *ids]})


@pytest.fixture(autouse=True)
def _reset_prefs(owner):
    """Jeder Test beginnt ohne Abweichungen der Personas."""
    with owner.begin() as c:
        for t in ("notification_pref", "member_setting", "rudel_notification_pref", "event_notification_pref"):
            c.execute(text(f"DELETE FROM {t} WHERE member_id = ANY(:m)"), {"m": PERSONA_IDS})
        c.execute(text("UPDATE conversation_participant SET notify_level = NULL WHERE member_id = ANY(:m)"),
                  {"m": PERSONA_IDS})


def run(owner, type_: str, aggregate_id: UUID, payload: dict, actor: UUID | None = None, now: datetime = DAY,
        ev_id: UUID | None = None):
    """Ein synthetisches Ereignis durch den Consumer schicken (Rückgabe: das Ereignis, für Wiederholungen)."""
    ev = SimpleNamespace(id=ev_id or uuid7(), type=type_, aggregate_type="x", aggregate_id=aggregate_id,
                         actor_id=actor, payload=payload)
    with owner.begin() as c:
        notifications(c, ev, now)
    return ev


def bells(owner, url: str) -> dict[UUID, list[str]]:
    out: dict[UUID, list[str]] = {}
    with owner.connect() as c:
        for r in c.execute(text("SELECT member_id, type FROM notification WHERE target_url = :u"), {"u": url}):
            out.setdefault(r.member_id, []).append(r.type)
    return out


def deliveries(owner, url: str) -> dict[tuple[UUID, str], object]:
    with owner.connect() as c:
        rows = c.execute(text("SELECT * FROM notification_delivery WHERE target_url = :u"), {"u": url}).all()
    return {(r.member_id, r.channel): r for r in rows}


def who(owner, url: str, channel: str | None = None) -> set[UUID]:
    d = deliveries(owner, url)
    return {m for (m, ch) in d if channel is None or ch == channel}


def make_event(owner, rudel_id: UUID | None, start: datetime, title: str = "Pytest-Notify", *,
               min_participants: int | None = None, created_by: UUID = TOM, rrule: str | None = None,
               visibility: str = "rudel", responsible: tuple[UUID, ...] = (TOM,)) -> tuple[UUID, UUID]:
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    URLS.append(f"/events/{oid}")
    local = start.astimezone(UTC).replace(tzinfo=None)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, min_participants,
                                             created_by, rrule)
                          VALUES (:e, :t, :s, 60, :v, :min, :by, :rr)"""),
                  {"e": eid, "t": title, "s": local, "v": visibility, "min": min_participants, "by": created_by,
                   "rr": rrule})
        if rudel_id is not None:
            c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                      {"i": uuid7(), "e": eid, "r": rudel_id})
        for m in responsible:
            c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": m})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    return eid, oid


def commit(owner, oid: UUID, member: UUID, status: str) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, waitlist_pos, set_by)
                          VALUES (:i, :o, :m, :s, CASE WHEN :s = 'waitlist' THEN 1 END, :m)
                          ON CONFLICT (occurrence_id, member_id) DO UPDATE SET status = excluded.status"""),
                  {"i": stable("commitment", oid, member), "o": oid, "m": member, "s": status})


def set_pref(owner, member: UUID, event_type: str, push=None, mail=None, bell=None) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification_pref (id, member_id, event_type, push, mail, bell)
                          VALUES (:i, :m, :t, :p, :ma, :b)"""),
                  {"i": stable("notification_pref", member, event_type), "m": member, "t": event_type, "p": push,
                   "ma": mail, "b": bell})


def set_level(owner, conv: UUID, member: UUID, level: str | None) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO conversation_participant (id, conversation_id, member_id, notify_level)
                          VALUES (:i, :c, :m, :l) ON CONFLICT (conversation_id, member_id)
                          DO UPDATE SET notify_level = excluded.notify_level"""),
                  {"i": stable("conversation_participant", conv, member), "c": conv, "m": member, "l": level})


def post(owner, conv: UUID, author: UUID, body: str = "hallo", mentions: list | None = None,
         reply_to: UUID | None = None) -> UUID:
    """Nachricht direkt einfügen: es entsteht kein Ereignis, das der laufende Worker mitzählen könnte."""
    mid = uuid7()
    URLS.append(f"/chats/{conv}")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO message (id, conversation_id, author_id, body, mention_ids, reply_to_id)
                          VALUES (:i, :c, :a, :b, CAST(:m AS jsonb), :r)"""),
                  {"i": mid, "c": conv, "a": author, "b": body, "m": json.dumps([str(x) for x in mentions or []]),
                   "r": reply_to})
    return mid


def posted(owner, conv: UUID, author: UUID, body: str = "hallo", now: datetime = DAY, **kw):
    mid = post(owner, conv, author, body, **kw)
    return run(owner, "MessagePosted", conv, {"message_id": str(mid)}, author, now)


def clear(owner, url: str) -> None:
    with owner.begin() as c:
        c.execute(text("DELETE FROM notification WHERE target_url = :u"), {"u": url})
        c.execute(text("DELETE FROM notification_delivery WHERE target_url = :u"), {"u": url})


# ---------------------------------------------------------------- Unterhaltungen


def test_channel_default_mentions_only_and_levels(owner, rudel):
    """Kanal: ohne Wahl nur Erwähnungen; „Alles“ bringt jede Nachricht, „Nur Erwähnungen“ und „Stumm“ keine."""
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    posted(owner, chan, MIA)
    assert who(owner, url) == set() and bells(owner, url) == {}
    set_level(owner, chan, OLE, "all")
    posted(owner, chan, MIA)
    assert who(owner, url, "push") == {OLE}
    d = deliveries(owner, url)[(OLE, "push")]
    assert d.rule_key == "chat_message" and d.tag == str(chan) and d.status == "pending"
    assert bells(owner, url) == {}  # abonnierte Unterhaltung: Push, keine Glocke (SPEC.md § 5)
    clear(owner, url)
    # Push ohne Formatzeichen (F-CHAT-03 AK1), der Genderstern bleibt
    posted(owner, chan, MIA, "*Wichtig* für Läufer*innen und Trainer*innen:\n- _Helm_")
    assert deliveries(owner, url)[(OLE, "push")].body == "Wichtig für Läufer*innen und Trainer*innen:\n• Helm"
    clear(owner, url)
    for lvl in ("mentions", "muted"):
        set_level(owner, chan, OLE, lvl)
        posted(owner, chan, MIA)
        assert who(owner, url) == set(), lvl
    set_level(owner, chan, OLE, None)
    clear(owner, url)


def test_mention_despite_mute_but_not_in_quiet_hours(owner, rudel):
    """F-CHAT-03 AK4: Erwähnungen kommen auch bei „Stumm“, in der Ruhezeit aber ohne Push (F-NOT-04)."""
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    set_level(owner, chan, OLE, "muted")
    posted(owner, chan, MIA, "@Ole", mentions=[OLE])
    assert bells(owner, url) == {OLE: ["mention"]}
    d = deliveries(owner, url)
    assert d[(OLE, "push")].status == "pending"
    mail = d[(OLE, "mail")]  # Mail, wenn nach 24 h noch ungelesen: verzögert und bedingt
    assert mail.only_if_unread and mail.status == "pending"
    assert abs((mail.not_before - (DAY + timedelta(hours=24))).total_seconds()) < 1
    clear(owner, url)
    posted(owner, chan, MIA, "@Ole nachts", now=NIGHT, mentions=[OLE])
    assert bells(owner, url) == {OLE: ["mention"]}  # Glocke bleibt
    push = deliveries(owner, url)[(OLE, "push")]
    assert (push.status, push.reason) == ("suppressed", "quiet_hours")
    set_level(owner, chan, OLE, None)
    clear(owner, url)


def test_mention_all_reply_and_author_never(owner, rudel):
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    posted(owner, chan, ADA, "@alle", mentions=["*"])
    assert set(bells(owner, url)) == {TOM, MIA, OLE}  # alle Leser außer der Autorin
    clear(owner, url)
    first = post(owner, chan, OLE, "Frage")
    posted(owner, chan, MIA, "Antwort", reply_to=first)
    assert bells(owner, url) == {OLE: ["mention"]}
    title = one(owner, "SELECT title FROM notification WHERE target_url = :u", u=url).title
    assert "geantwortet" in title
    # Antwort an sich selbst: nichts
    clear(owner, url)
    own = post(owner, chan, MIA, "Selbstgespräch")
    posted(owner, chan, MIA, "Nachtrag", reply_to=own)
    assert bells(owner, url) == {}
    # Erwähnt und beantwortet: ein Eintrag
    clear(owner, url)
    posted(owner, chan, MIA, "@Ole zur Frage", mentions=[OLE], reply_to=first)
    assert bells(owner, url) == {OLE: ["mention"]}
    clear(owner, url)


def test_topic_subscription_follows_writing(owner, rudel):
    """Thema: abonniert ist, wer es angelegt oder darin geschrieben hat; „Nur Erwähnungen“ überstimmt das."""
    tid = uuid7()
    URLS.append(f"/chats/{tid}")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO conversation (id, kind, rudel_id, subject, created_by)
                          VALUES (:i, 'topic', :r, 'Thema', :m)"""), {"i": tid, "r": rudel, "m": MIA})
    url = f"/chats/{tid}"
    post(owner, tid, OLE, "ich schreibe hier mit")
    posted(owner, tid, TOM, "Hallo zusammen")
    assert who(owner, url) == {MIA, OLE}  # Ersteller:in und Mitschreibende, nicht Ada
    assert {d.rule_key for d in deliveries(owner, url).values()} == {"chat_message"}
    clear(owner, url)
    set_level(owner, tid, OLE, "mentions")
    set_level(owner, tid, ADA, "all")
    posted(owner, tid, TOM, "Noch eine")
    assert who(owner, url) == {MIA, ADA}
    clear(owner, url)


def test_event_chat_subscribed_when_going(owner, rudel):
    _, oid = make_event(owner, rudel, DAY + timedelta(days=3))
    commit(owner, oid, OLE, "going")
    commit(owner, oid, MIA, "maybe")
    chat = stable("event_chat", oid)
    with owner.begin() as c:
        c.execute(text("INSERT INTO conversation (id, kind, occurrence_id, created_by) VALUES (:i, 'event', :o, :t)"),
                  {"i": chat, "o": oid, "t": TOM})
    url = f"/chats/{chat}"
    posted(owner, chat, TOM, "Treffpunkt ist am Eingang")
    assert who(owner, url) == {OLE}
    d = deliveries(owner, url)[(OLE, "push")]
    assert d.title.startswith("Tom in Pytest-Notify")
    clear(owner, url)


def test_direct_message_rules(owner):
    """Direktnachricht: alle Beteiligten außer der Autorin, nur Push; Stufe, Blockade und Ausgetretene wirken."""
    cid = uuid7()
    DMS.append(cid)
    URLS.append(f"/chats/{cid}")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO conversation (id, kind, created_by, participant_ids)
                          VALUES (:i, 'dm', :a, CAST(:p AS jsonb))"""),
                  {"i": cid, "a": ADA, "p": json.dumps([str(m) for m in (ADA, MIA, OLE, TOM)])})
    url = f"/chats/{cid}"
    posted(owner, cid, ADA, "Ping")
    assert who(owner, url) == {MIA, OLE, TOM}
    assert {k[1] for k in deliveries(owner, url)} == {"push"} and bells(owner, url) == {}
    assert {d.rule_key for d in deliveries(owner, url).values()} == {"direct_message"}
    clear(owner, url)
    set_level(owner, cid, MIA, "muted")
    set_level(owner, cid, OLE, "mentions")
    with owner.begin() as c:
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :b)"),
                  {"i": uuid7(), "m": TOM, "b": ADA})
    try:
        posted(owner, cid, ADA, "Ping 2")
        assert who(owner, url) == set()  # Mia stumm, Ole nur Erwähnungen, Tom hat Ada blockiert
        clear(owner, url)
        posted(owner, cid, ADA, "@Mia dich meine ich", mentions=[MIA])
        assert who(owner, url, "push") == {MIA}  # Erwähnung gilt trotz Stumm
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_block WHERE member_id = :m AND blocked_member_id = :b"),
                      {"m": TOM, "b": ADA})
    clear(owner, url)


def test_dm_members_of_the_message_and_of_today(owner):
    """Wer nach der Nachricht dazukam, bekommt sie nicht gemeldet; wer gegangen ist, keine Reaktionen mehr."""
    cid = uuid7()
    DMS.append(cid)
    url = f"/chats/{cid}"

    def people(*who_: UUID) -> None:
        with owner.begin() as c:
            c.execute(text("UPDATE conversation SET participant_ids = CAST(:p AS jsonb) WHERE id = :c"),
                      {"c": cid, "p": json.dumps([str(m) for m in who_])})

    with owner.begin() as c:
        c.execute(text("""INSERT INTO conversation (id, kind, created_by, participant_ids)
                          VALUES (:i, 'dm', :a, CAST(:p AS jsonb))"""),
                  {"i": cid, "a": ADA, "p": json.dumps([str(m) for m in (ADA, MIA, TOM)])})
    mid = post(owner, cid, ADA, "Vor Ole")
    people(ADA, MIA, TOM, OLE)
    run(owner, "MessagePosted", cid, {"message_id": str(mid)}, ADA)
    assert who(owner, url) == {MIA, TOM}
    clear(owner, url)
    old = post(owner, cid, TOM, "Tom geht gleich")
    people(ADA, MIA, OLE)
    with owner.begin() as c:
        c.execute(text("INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (:i, :m, :w, '👍')"),
                  {"i": uuid7(), "m": old, "w": MIA})
    run(owner, "ReactionAdded", old, {"emoji": "👍"}, MIA)
    assert bells(owner, url) == {}
    clear(owner, url)


def test_ttl_conversation_has_no_preview_in_push(owner):
    cid = uuid7()
    DMS.append(cid)
    URLS.append(f"/chats/{cid}")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO conversation (id, kind, created_by, participant_ids, message_ttl)
                          VALUES (:i, 'dm', :a, CAST(:p AS jsonb), '7 days')"""),
                  {"i": cid, "a": ADA, "p": json.dumps([str(ADA), str(MIA)])})
    url = f"/chats/{cid}"
    posted(owner, cid, ADA, "Geheimer Text")
    d = deliveries(owner, url)[(MIA, "push")]
    assert d.body is None and d.title and d.message_id is not None
    clear(owner, url)


def test_reactions_bundle_per_message(owner, rudel):
    """Ein Glocken-Eintrag je Nachricht, Text aus dem Bestand: „Ada und 2 weitere haben reagiert“."""
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    mid = post(owner, chan, TOM, "*Gute* Einheit!")

    def react(who_: UUID, emoji="👍"):
        with owner.begin() as c:
            c.execute(text("INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (:i, :m, :w, :e)"),
                      {"i": stable("reaction", mid, who_, emoji), "m": mid, "w": who_, "e": emoji})
        return run(owner, "ReactionAdded", mid, {"emoji": emoji}, who_)

    def row():
        return one(owner, "SELECT title, read_at, body, id FROM notification WHERE target_url = :u", u=url)

    ev = react(MIA)
    assert bells(owner, url) == {TOM: ["reaction"]}
    assert row().title == "Mia hat reagiert" and row().body == "Gute Einheit!"
    assert not deliveries(owner, url)  # nur Glocke
    first_id = row().id
    # Wiederholung desselben Ereignisses: keine Änderung, gelesen bleibt gelesen
    with owner.begin() as c:
        c.execute(text("UPDATE notification SET read_at = now() WHERE target_url = :u"), {"u": url})
    run(owner, "ReactionAdded", mid, {"emoji": "👍"}, MIA, ev_id=ev.id)
    assert row().read_at is not None and row().title == "Mia hat reagiert"
    react(OLE)
    assert row().title == "Mia und Ole haben reagiert" and row().read_at is None  # wieder ungelesen
    react(ADA)
    assert row().title == "Mia und 2 weitere haben reagiert"
    assert one(owner, "SELECT count(*) AS n FROM notification WHERE target_url = :u", u=url).n == 1
    assert row().id == first_id
    # Die eigene Reaktion ist keine Benachrichtigung, und niemand wird für die eigene Nachricht benachrichtigt
    own = post(owner, chan, ADA, "Eigene")
    with owner.begin() as c:
        c.execute(text("INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (:i, :m, :w, '👍')"),
                  {"i": uuid7(), "m": own, "w": ADA})
    run(owner, "ReactionAdded", own, {"emoji": "👍"}, ADA)
    assert ADA not in bells(owner, url)
    clear(owner, url)


def test_replay_creates_no_duplicates(owner, rudel):
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    set_level(owner, chan, TOM, "all")
    mid = post(owner, chan, MIA, "@Ole und Tom", mentions=[OLE])
    ev = run(owner, "MessagePosted", chan, {"message_id": str(mid)}, MIA)
    before = (bells(owner, url), {k: v.id for k, v in deliveries(owner, url).items()})
    assert len(before[0]) == 1 and len(before[1]) == 3  # Ole: Glocke, Push, Mail; Tom: Push
    for _ in range(2):
        run(owner, "MessagePosted", chan, {"message_id": str(mid)}, MIA, ev_id=ev.id)
    assert (bells(owner, url), {k: v.id for k, v in deliveries(owner, url).items()}) == before
    set_level(owner, chan, TOM, None)
    clear(owner, url)


def test_left_members_get_nothing(owner, rudel):
    """Ausgetretene (nicht aktive) Mitglieder bekommen keine Benachrichtigung, egal welche Regel."""
    out = one(owner, "SELECT id FROM member WHERE status = 'active' AND NOT (id = ANY(:p)) ORDER BY id DESC LIMIT 1",
              p=PERSONA_IDS).id
    _, oid = make_event(owner, None, DAY + timedelta(days=2), visibility="club")
    url = f"/events/{oid}"
    commit(owner, oid, out, "waitlist")
    commit(owner, oid, MIA, "waitlist")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": out})
    try:
        for m in (out, MIA):
            run(owner, "WaitlistPromoted", oid, {"member_id": str(m)}, TOM)
        assert set(bells(owner, url)) == {MIA}
        assert who(owner, url) == {MIA}
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": out})
    clear(owner, url)


# ---------------------------------------------------------------- Einstellungen überschreiben den Standard


def test_prefs_override_defaults(owner, rudel):
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    set_pref(owner, OLE, "mention", bell=False)  # keine Glocke, Push bleibt
    set_pref(owner, MIA, "mention", push=False, mail=False)
    set_pref(owner, TOM, "mention", push=True, mail=True, bell=True)
    posted(owner, chan, ADA, "@alle", mentions=["*"])
    assert set(bells(owner, url)) == {TOM, MIA}
    d = deliveries(owner, url)
    assert (OLE, "push") in d and (MIA, "push") not in d and (MIA, "mail") not in d
    assert (TOM, "mail") in d
    clear(owner, url)
    # Einstellung gilt je Ereignistyp: Mias Wahl für „mention“ ändert nichts an „reaction“
    mid = post(owner, chan, MIA, "x")
    with owner.begin() as c:
        c.execute(text("INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (:i, :m, :w, '👍')"),
                  {"i": uuid7(), "m": mid, "w": OLE})
    run(owner, "ReactionAdded", mid, {"emoji": "👍"}, OLE)
    assert bells(owner, url) == {MIA: ["reaction"]}
    clear(owner, url)


def test_mail_can_be_enabled_per_person(owner, rudel):
    chan = channel_of(owner, rudel)
    url = f"/chats/{chan}"
    set_level(owner, chan, OLE, "all")
    set_pref(owner, OLE, "chat_message", mail=True)
    posted(owner, chan, MIA)
    assert who(owner, url) == {OLE} and {k[1] for k in deliveries(owner, url)} == {"push", "mail"}
    set_level(owner, chan, OLE, None)
    clear(owner, url)


# ---------------------------------------------------------------- Termine


@pytest.fixture
def occ(owner, rudel):
    """Termin in 5 Tagen: Mia dabei, Ole vielleicht, Pia Warteliste, Eva abgesagt (Pia und Eva nicht im Rudel)."""
    _, oid = make_event(owner, rudel, DAY + timedelta(days=5))
    for m, s in ((MIA, "going"), (OLE, "maybe"), (PIA, "waitlist"), (EVA, "declined")):
        commit(owner, oid, m, s)
    return oid


def test_occurrence_changed(owner, occ):
    url = f"/events/{occ}"
    run(owner, "OccurrenceChanged", occ, {"fields": ["title", "capacity"]}, TOM)
    run(owner, "OccurrenceChanged", occ, {"fields": ["responsibles"]}, TOM)
    assert bells(owner, url) == {}  # nur Zeit oder Ort zählen
    run(owner, "OccurrenceChanged", occ, {"fields": ["time", "location"]}, TOM)
    assert set(bells(owner, url)) == {MIA, OLE, PIA}  # dabei, vielleicht, Warteliste; nicht Eva, nicht Tom
    d = deliveries(owner, url)
    assert {k for k in d if k[1] == "push"} == {(MIA, "push"), (OLE, "push"), (PIA, "push")}
    assert not any(ch == "mail" for _, ch in d)  # Beginn in 5 Tagen: keine Mail (< 48 h nötig)
    assert d[(MIA, "push")].priority == "normal" and d[(MIA, "push")].title == "Termin geändert"
    clear(owner, url)
    run(owner, "OccurrenceRescheduled", occ, {"start_at": "2026-10-20T10:00:00+00:00"}, TOM)
    assert set(bells(owner, url)) == {MIA, OLE, PIA}
    clear(owner, url)


def test_occurrence_changed_mail_when_soon(owner, rudel):
    _, oid = make_event(owner, rudel, DAY + timedelta(hours=30))
    commit(owner, oid, MIA, "going")
    run(owner, "OccurrenceChanged", oid, {"fields": ["time"]}, TOM)
    assert {k[1] for k in deliveries(owner, f"/events/{oid}")} == {"push", "mail"}


def add_occurrence(owner, eid: UUID, start: datetime, **kw) -> UUID:
    oid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, cancelled_at,
                                                  location_override)
                          VALUES (:o, :e, :d, :s, :end, :x, :loc)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1),
                   "x": kw.get("cancelled_at"), "loc": kw.get("location_override")})
    URLS.append(f"/events/{oid}")
    return oid


def test_series_location_change_is_one_notice_per_person(owner, rudel):
    """Neuer Ort über event.update: eine Meldung je Person (nicht je Termin), nur für künftige Termine ohne eigenen
    Ort, nicht für abgesagte; der Link führt zum nächsten Termin, für den die Person zugesagt hat."""
    eid, first = make_event(owner, rudel, DAY + timedelta(days=2))
    with owner.begin() as c:
        c.execute(text("UPDATE event SET location = 'Hallenbad Süd' WHERE id = :e"), {"e": eid})
    second = add_occurrence(owner, eid, DAY + timedelta(days=9))
    own_place = add_occurrence(owner, eid, DAY + timedelta(days=16), location_override="Freibad")
    cancelled = add_occurrence(owner, eid, DAY + timedelta(days=23), cancelled_at=DAY)
    past = add_occurrence(owner, eid, DAY - timedelta(days=7))
    commit(owner, first, MIA, "going")
    commit(owner, second, MIA, "maybe")
    commit(owner, own_place, MIA, "going")
    commit(owner, second, OLE, "waitlist")
    commit(owner, cancelled, PIA, "going")  # abgesagter Termin zählt nicht
    commit(owner, past, EVA, "going")  # vergangener Termin zählt nicht
    commit(owner, first, TOM, "going")  # Urheber:in selbst nie
    run(owner, "EventLocationChanged", eid, {"old": "Hallenbad Nord", "new": "Hallenbad Süd"}, TOM)
    mia, ole = bells(owner, f"/events/{first}"), bells(owner, f"/events/{second}")
    assert set(mia) == {MIA} and set(ole) == {OLE}
    assert not bells(owner, f"/events/{own_place}") and not bells(owner, f"/events/{cancelled}")
    assert not bells(owner, f"/events/{past}")
    d = deliveries(owner, f"/events/{first}")[(MIA, "push")]
    assert d.title == "Termin geändert" and "Ort: Hallenbad Süd" in d.body and "gilt für 2 Termine" in d.body
    assert "gilt für" not in deliveries(owner, f"/events/{second}")[(OLE, "push")].body
    # dieselbe Wiedergabe der Outbox ergibt keine Dubletten
    n = len(bells(owner, f"/events/{first}")[MIA])
    ev = run(owner, "EventLocationChanged", eid, {"old": None, "new": "Hallenbad Süd"}, TOM)
    run(owner, "EventLocationChanged", eid, {"old": None, "new": "Hallenbad Süd"}, TOM, ev_id=ev.id)
    assert len(bells(owner, f"/events/{first}")[MIA]) == n + 1


def test_event_update_emits_location_change_once(client, owner, rudel):
    """Nur eine geänderte Angabe zum Ort erzeugt das Ereignis; Titel allein nicht."""
    eid, _ = make_event(owner, rudel, datetime.now(UTC) + timedelta(days=4))
    with owner.begin() as c:
        c.execute(text("UPDATE event SET location = 'Halle A', generation = 1 WHERE id = :e"), {"e": eid})
        fields = c.execute(text("""SELECT title, local_start, duration_min, visibility FROM event WHERE id = :e"""),
                           {"e": eid}).one()

    def update(generation: int, **kw):
        payload = {"event_id": str(eid), "generation": generation,
                   "fields": {"title": fields.title, "local_start": fields.local_start.isoformat(),
                              "duration_min": 60, "visibility": "rudel", "rudel_ids": [str(rudel)], **kw}}
        return ok(cmd(client, TOM, "event.update", payload))

    def emitted() -> list:
        with owner.connect() as c:
            return c.execute(text("""SELECT payload FROM domain_event WHERE aggregate_id = :e
                                     AND type = 'EventLocationChanged' ORDER BY seq"""), {"e": eid}).scalars().all()

    update(1, location="Halle A")
    assert emitted() == []  # unverändert
    update(2, title=fields.title + " neu", location=" Halle A ")
    assert emitted() == []  # Titel allein, Leerzeichen am Rand sind keine Änderung
    update(3, location="Halle B")
    assert emitted() == [{"old": "Halle A", "new": "Halle B"}]
    update(4, location=None)
    assert emitted()[1] == {"old": "Halle B", "new": None}
    with owner.begin() as c:
        c.execute(text("DELETE FROM domain_event WHERE aggregate_id = :e"), {"e": eid})


def test_occurrence_cancelled_priority_and_quiet_hours(owner, rudel):
    """Hoch nur bei Beginn in weniger als 12 h – nur dann bricht die Absage die Ruhezeit."""
    _, near = make_event(owner, rudel, NIGHT + timedelta(hours=8))
    _, far = make_event(owner, rudel, NIGHT + timedelta(hours=30))
    for o in (near, far):
        commit(owner, o, MIA, "going")
        commit(owner, o, OLE, "declined")
        run(owner, "OccurrenceCancelled", o, {"reason": "Hallenbad gesperrt"}, TOM, now=NIGHT)
    n, f = deliveries(owner, f"/events/{near}"), deliveries(owner, f"/events/{far}")
    assert set(bells(owner, f"/events/{near}")) == {MIA}
    assert (n[(MIA, "push")].priority, n[(MIA, "push")].status) == ("high", "pending")
    assert (f[(MIA, "push")].priority, f[(MIA, "push")].status, f[(MIA, "push")].reason) == \
        ("normal", "suppressed", "quiet_hours")
    assert (MIA, "mail") in n and (MIA, "mail") in f  # Mail kennt keine Ruhezeit
    assert "Hallenbad gesperrt" in n[(MIA, "push")].body


def test_uncancelled_and_commitment_set_for_me(owner, occ):
    url = f"/events/{occ}"
    run(owner, "OccurrenceUncancelled", occ, {}, TOM)
    assert set(bells(owner, url)) == {MIA, OLE, PIA}
    assert {d.title for d in deliveries(owner, url).values()} == {"Absage zurückgenommen"}
    clear(owner, url)
    # Zusage für mich gesetzt: nur wenn eine andere Person sie gesetzt hat
    run(owner, "CommitmentChanged", occ, {"member_id": str(OLE), "status": "going", "set_by": str(TOM)}, TOM)
    run(owner, "CommitmentChanged", occ, {"member_id": str(MIA), "status": "going", "set_by": str(MIA)}, MIA)
    assert set(bells(owner, url)) == {OLE}
    assert deliveries(owner, url)[(OLE, "push")].body.endswith("Dabei")
    clear(owner, url)


def test_commitment_removed_by_anonymization_tells_responsibles(owner, occ):
    """§ 10.4: Die Anonymisierung entfernt künftige Zusagen; die Verantwortlichen erfahren es (ohne Namen)."""
    url = f"/events/{occ}"
    base = {"member_id": str(MIA), "status": "removed", "set_by": None, "source": "anonymized"}
    run(owner, "CommitmentChanged", occ, {**base, "previous": "declined"})
    assert bells(owner, url) == {}  # eine Absage ändert nichts an der Planung
    run(owner, "CommitmentChanged", occ, {**base, "previous": "going"})
    assert set(bells(owner, url)) == {TOM}
    d = deliveries(owner, url)[(TOM, "push")]
    assert d.title == "Zusage entfernt" and "Mia" not in (d.body or "")
    clear(owner, url)


def switch(owner, oid: UUID, member: UUID, status: str, previous: str | None, at: datetime = DAY,
           by: UUID | None = None, **payload) -> None:
    """Zusage ändern und das Ereignis dem Consumer der späten Absagen geben, wie es `commitment.set` auslöst."""
    if status != "removed":
        commit(owner, oid, member, status)
    ev = SimpleNamespace(id=uuid7(), type="CommitmentChanged", aggregate_id=oid, actor_id=by or member, occurred_at=at,
                         payload={"member_id": str(member), "status": status, "previous": previous,
                                  "set_by": str(by or member), **payload})
    with owner.begin() as c:
        late_decline.collect(c, ev)


def late(owner, oid: UUID, at: datetime) -> int:
    with owner.begin() as c:
        return late_decline.report(c, at, oid)


MIN = timedelta(minutes=1)


def test_late_decline_tells_the_responsibles(owner, rudel):
    _, oid = make_event(owner, rudel, DAY + timedelta(hours=5), responsible=(TOM, ADA))
    url = f"/events/{oid}"
    commit(owner, oid, OLE, "going")
    switch(owner, oid, MIA, "declined", "going")
    assert late(owner, oid, DAY + MIN) == 0 and not bells(owner, url), "erst nach zwei ruhigen Minuten"
    assert late(owner, oid, DAY + 3 * MIN) == 1
    assert bells(owner, url) == {TOM: ["late_decline"], ADA: ["late_decline"]}
    d = deliveries(owner, url)
    assert {ch for _, ch in d} == {"push"}
    assert d[TOM, "push"].tag == f"late_decline/{oid}" and "noch 1 dabei" in d[TOM, "push"].body
    assert d[TOM, "push"].title.endswith("hat kurzfristig abgesagt")
    assert late(owner, oid, DAY + 4 * MIN) == 0, "nur einmal"


def test_late_decline_ignores_undo_and_everything_else(owner, rudel):
    _, oid = make_event(owner, rudel, DAY + timedelta(hours=5))
    url = f"/events/{oid}"
    # Rückgängig binnen Sekunden, auch zweimal; der letzte Stand zählt
    for i, (new, old) in enumerate([("declined", "going"), ("going", "declined"), ("declined", "going"),
                                    ("going", "declined")]):
        switch(owner, oid, MIA, new, old, DAY + timedelta(seconds=5 * i))
    switch(owner, oid, PIA, "declined", "maybe")  # war nie fest dabei
    switch(owner, oid, OLE, "declined", None)
    switch(owner, oid, EVA, "maybe", "going")
    assert late(owner, oid, DAY + 5 * MIN) == 0 and not bells(owner, url)
    assert one(owner, "SELECT count(*) AS n FROM late_decline WHERE occurrence_id = :o", o=oid).n == 0
    # umgekehrt: „Nicht dabei“, versehentlich „Dabei“, wieder zurück ist keine neue Absage
    switch(owner, oid, PIA, "going", "declined", DAY + 6 * MIN)
    switch(owner, oid, PIA, "declined", "going", DAY + 6 * MIN + timedelta(seconds=5))
    assert late(owner, oid, DAY + 9 * MIN) == 0
    # über „Vielleicht“ zu „Nicht dabei“ zählt als Absage
    switch(owner, oid, MIA, "maybe", "going", DAY + 10 * MIN)
    switch(owner, oid, MIA, "declined", "maybe", DAY + 11 * MIN)
    assert late(owner, oid, DAY + 14 * MIN) == 1 and set(bells(owner, url)) == {TOM}


def test_late_decline_only_within_24_hours_and_for_live_events(owner, rudel):
    _, early = make_event(owner, rudel, DAY + timedelta(hours=25))
    switch(owner, early, MIA, "declined", "going")
    assert late(owner, early, DAY + timedelta(hours=2)) == 0
    _, off = make_event(owner, rudel, DAY + timedelta(hours=5))
    switch(owner, off, MIA, "declined", "going")
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": off})
    assert late(owner, off, DAY + 3 * MIN) == 0
    _, gone = make_event(owner, rudel, DAY + timedelta(hours=5))
    switch(owner, gone, MIA, "declined", "going")
    switch(owner, gone, MIA, "removed", "declined", source="anonymized")  # dafür gibt es commitment_removed
    switch(owner, gone, OLE, "removed", "going", source="app_deletion")
    assert late(owner, gone, DAY + 3 * MIN) == 0
    _, over = make_event(owner, rudel, DAY + timedelta(hours=1))
    switch(owner, over, MIA, "declined", "going")
    assert late(owner, over, DAY + timedelta(hours=2)) == 0
    assert not any(bells(owner, f"/events/{o}") for o in (early, off, gone, over))


def test_late_declines_are_bundled_and_skip_who_did_it(owner, rudel):
    _, oid = make_event(owner, rudel, DAY + timedelta(hours=5), responsible=(TOM, ADA))
    url = f"/events/{oid}"
    switch(owner, oid, ADA, "declined", "going")  # selbst verantwortlich: nur Tom erfährt es
    assert late(owner, oid, DAY + 3 * MIN) == 1 and set(bells(owner, url)) == {TOM}
    switch(owner, oid, MIA, "declined", "going", DAY + 4 * MIN, by=TOM)  # Tom hat es eingetragen: nur Ada
    switch(owner, oid, PIA, "declined", "going", DAY + 5 * MIN)
    assert late(owner, oid, DAY + 8 * MIN) == 0, "zehn Minuten Pause je Termin"
    assert late(owner, oid, DAY + 14 * MIN) == 1
    assert {m: len(t) for m, t in bells(owner, url).items()} == {TOM: 1, ADA: 1}, "ein Eintrag je Termin"
    with owner.connect() as c:
        title = dict(c.execute(text("SELECT member_id, title FROM notification WHERE target_url = :u"),
                               {"u": url}).all())
        names = dict(c.execute(text("SELECT id, display_name FROM member WHERE id = ANY(:m)"),
                               {"m": [ADA, MIA, PIA]}).all())
    assert title[TOM] == f"{names[PIA]} und {names[ADA]} haben kurzfristig abgesagt"
    assert title[ADA] == f"{names[PIA]} und {names[MIA]} haben kurzfristig abgesagt"
    # in der letzten Stunde ohne Pause; wer wieder zugesagt hat, steht nicht mehr da
    switch(owner, oid, ADA, "going", "declined", DAY + timedelta(hours=4, minutes=10))
    switch(owner, oid, OLE, "declined", "going", DAY + timedelta(hours=4, minutes=11))
    assert late(owner, oid, DAY + timedelta(hours=4, minutes=14)) == 1
    switch(owner, oid, EVA, "declined", "going", DAY + timedelta(hours=4, minutes=15))
    assert late(owner, oid, DAY + timedelta(hours=4, minutes=18)) == 1
    with owner.connect() as c:
        got = c.execute(text("SELECT title FROM notification WHERE target_url = :u AND member_id = :m"),
                        {"u": url, "m": TOM}).scalar_one()
    assert got.endswith("und 2 weitere haben kurzfristig abgesagt") and names[ADA] not in got


def test_waitlist_promoted_is_high_and_breaks_quiet_hours(owner, occ):
    url = f"/events/{occ}"
    run(owner, "WaitlistPromoted", occ, {"member_id": str(PIA)}, MIA, now=NIGHT)
    d = deliveries(owner, url)
    assert set(bells(owner, url)) == {PIA}
    assert (d[(PIA, "push")].priority, d[(PIA, "push")].status) == ("high", "pending")
    assert (PIA, "mail") in d
    clear(owner, url)


def test_responsible_assigned(owner, occ):
    url = f"/events/{occ}"
    eid = one(owner, "SELECT event_id FROM occurrence WHERE id = :o", o=occ).event_id
    payload = {"member_id": str(OLE), "event_id": str(eid), "occurrence_id": str(occ)}
    run(owner, "ResponsibleAssigned", eid, payload, TOM)
    d = deliveries(owner, url)
    assert set(bells(owner, url)) == {OLE} and {ch for (_, ch) in d} == {"push", "mail"}
    clear(owner, url)
    run(owner, "ResponsibleAssigned", eid, {"member_id": str(TOM), "event_id": str(eid)}, TOM)  # sich selbst: nichts
    run(owner, "ResponsibleAssigned", eid, {"member_id": str(MIA), "event_id": str(eid)}, TOM)  # auf Event-Ebene
    assert set(bells(owner, url)) == {MIA}
    clear(owner, url)


# ---------------------------------------------------------------- Zusage nicht übernommen (Issue #7)


def rejected(owner, oid: UUID, outcome: str, member: UUID = MIA, now: datetime = DAY, pos: int | None = None,
             command_id: UUID | None = None):
    """Synthetisches `CommitmentRejected` wie aus `commands.commitment_outcome`: Urheberin ist die Person selbst."""
    key = command_id or uuid7()
    run(owner, "CommitmentRejected", oid, {"member_id": str(member), "requested": "going", "outcome": outcome,
                                           "waitlist_pos": pos, "command_id": str(key)}, member, now)
    return key


def test_commitment_rejected_goes_to_the_actor_with_delay(owner, rudel):
    """Die eigene Zusage: Glocke sofort, Push erst nach SEEN_GRACE und mit Bezug zum Command; Mail nur, wenn der Termin
    in weniger als 48 Stunden beginnt. Der Text nennt Termin und Zeit."""
    from clubforge.notify_model import SEEN_GRACE

    _, far = make_event(owner, rudel, DAY + timedelta(days=5), title="Lauftreff")
    url = f"/events/{far}"
    key = rejected(owner, far, "capacity_full")
    assert bells(owner, url) == {MIA: ["commitment_rejected"]}  # an die handelnde Person selbst
    d = deliveries(owner, url)
    assert set(d) == {(MIA, "push")}  # Beginn in 5 Tagen: keine Mail
    push = d[(MIA, "push")]
    assert (push.status, push.priority, push.command_id) == ("pending", "normal", key)
    assert abs((push.not_before - (DAY + SEEN_GRACE)).total_seconds()) < 1
    assert push.title == "Zusage hat nicht geklappt"
    assert push.body.startswith("Lauftreff, ") and push.body.endswith(
        ": Der Termin ist inzwischen voll. Deine Zusage kam zu spät, du bist nicht dabei.")
    assert one(owner, "SELECT read_at FROM notification WHERE target_url = :u", u=url).read_at is None
    clear(owner, url)
    for outcome, end in (("rsvp_closed", "Die Anmeldefrist ist abgelaufen. Deine Antwort kam zu spät und wurde nicht "
                                         "übernommen."),
                         ("guests_full", "Du bist weiter dabei, die neuen Gäste nicht."),
                         ("guests_not_allowed", "nicht übernommen, es sind mehr als erlaubt."),
                         ("maybe_not_allowed", "nicht mehr möglich, deine Antwort wurde nicht übernommen."),
                         ("occurrence_cancelled", "Der Termin ist abgesagt, deine Antwort wurde nicht übernommen.")):
        rejected(owner, far, outcome)
        assert deliveries(owner, url)[(MIA, "push")].body.endswith(end), outcome
        clear(owner, url)
    _, near = make_event(owner, rudel, DAY + timedelta(hours=30), title="Lauftreff")
    url = f"/events/{near}"
    key = rejected(owner, near, "waitlist", pos=3)
    d = deliveries(owner, url)
    assert set(d) == {(MIA, "push"), (MIA, "mail")}
    assert d[(MIA, "push")].title == "Auf der Warteliste"
    assert d[(MIA, "mail")].body.endswith("Der Termin ist voll, du stehst auf Platz 3 der Warteliste.")
    assert d[(MIA, "mail")].command_id == key
    assert abs((d[(MIA, "mail")].not_before - (DAY + SEEN_GRACE)).total_seconds()) < 1
    clear(owner, url)
    # Abspielen der Outbox: keine Dubletten; die Glocke hängt am Command; anderes Ergebnis: nichts
    payload = {"member_id": str(MIA), "requested": "going", "outcome": "waitlist", "waitlist_pos": 3,
               "command_id": str(key)}
    ev = run(owner, "CommitmentRejected", near, payload, MIA)
    before = (bells(owner, url), {k: v.id for k, v in deliveries(owner, url).items()})
    run(owner, "CommitmentRejected", near, payload, MIA, ev_id=ev.id)
    assert (bells(owner, url), {k: v.id for k, v in deliveries(owner, url).items()}) == before
    run(owner, "CommitmentRejected", near, payload, MIA)  # selbst ein zweites Ereignis ergibt keine zweite Glocke
    assert bells(owner, url) == {MIA: ["commitment_rejected"]}
    clear(owner, url)
    rejected(owner, near, "forbidden")
    assert not bells(owner, url) and not deliveries(owner, url)


def test_commitment_rejected_event_gone_names_nothing(owner, rudel):
    """Gelöscht oder nicht mehr sichtbar: Die Glocke kommt trotzdem, verrät aber weder Titel noch Zeit, denn der Worker
    sieht den Termin womöglich noch, die Person nicht mehr. Ohne Beginn auch keine Mail."""
    _, near = make_event(owner, rudel, DAY + timedelta(hours=30), title="Lauftreff")
    url = f"/events/{near}"
    rejected(owner, near, "not_found")
    assert bells(owner, url) == {MIA: ["commitment_rejected"]}
    d = deliveries(owner, url)
    assert set(d) == {(MIA, "push")}
    assert "Lauftreff" not in d[(MIA, "push")].body and "nicht mehr sichtbar" in d[(MIA, "push")].body
    clear(owner, url)


def test_commitment_rejected_quiet_hours_like_cancellations(owner, rudel):
    """Ruhezeit gilt, außer der Termin beginnt in weniger als 12 Stunden (wie bei Absagen)."""
    _, near = make_event(owner, rudel, NIGHT + timedelta(hours=8))
    _, far = make_event(owner, rudel, NIGHT + timedelta(hours=30))
    for o in (near, far):
        rejected(owner, o, "capacity_full", now=NIGHT)
    n, f = deliveries(owner, f"/events/{near}"), deliveries(owner, f"/events/{far}")
    assert (n[(MIA, "push")].priority, n[(MIA, "push")].status) == ("high", "pending")
    assert (f[(MIA, "push")].status, f[(MIA, "push")].reason) == ("suppressed", "quiet_hours")
    assert set(bells(owner, f"/events/{far}")) == {MIA}  # die Glocke kennt keine Ruhezeit
    set_pref(owner, MIA, "commitment_rejected", push=False)  # abschaltbar wie jede Regel
    clear(owner, f"/events/{near}")
    rejected(owner, near, "capacity_full", now=NIGHT)
    assert (MIA, "push") not in deliveries(owner, f"/events/{near}")
    clear(owner, f"/events/{near}")
    clear(owner, f"/events/{far}")


def test_commitment_rejected_already_seen_bell_is_read(owner, rudel):
    """Hat das Gerät das Ergebnis gemeldet, bevor der Worker das Ereignis verteilt, ist die Glocke gleich gelesen."""
    _, oid = make_event(owner, rudel, DAY + timedelta(days=2))
    url = f"/events/{oid}"
    key = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO command_log (id, member_id, name, status_code, result, seen_at)
                          VALUES (:i, :m, 'commitment.set', 409, '{}', now())"""), {"i": key, "m": MIA})
    try:
        rejected(owner, oid, "capacity_full", command_id=key)
        assert one(owner, "SELECT read_at FROM notification WHERE target_url = :u", u=url).read_at is not None
        assert deliveries(owner, url)[(MIA, "push")].command_id == key  # verwirft erst der Zustell-Job
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM command_log WHERE id = :i"), {"i": key})
    clear(owner, url)


def test_event_created_goes_to_rudel_members(owner, rudel):
    eid, oid = make_event(owner, rudel, DAY + timedelta(days=4))
    url = f"/events/{oid}"
    run(owner, "EventCreated", eid, {"occurrences": 1}, TOM)
    assert set(bells(owner, url)) == {ADA, MIA, OLE}  # Mitglieder des Rudels, nicht Tom (Urheber), Pia, Eva
    assert not deliveries(owner, url)  # Standard: nur Glocke
    assert one(owner, "SELECT title FROM notification WHERE target_url = :u LIMIT 1", u=url).title == "Neuer Termin"
    clear(owner, url)
    set_pref(owner, MIA, "event_created", bell=False)  # F-NOT-02: Glocke für „Neuer Termin“ abgestellt
    set_pref(owner, PIA, "event_created", push=True, bell=True)  # Pia ist nicht im Rudel: bekommt trotzdem nichts
    run(owner, "EventCreated", eid, {"occurrences": 12}, TOM)
    assert set(bells(owner, url)) == {ADA, OLE}
    assert one(owner, "SELECT title FROM notification WHERE target_url = :u LIMIT 1", u=url).title == "Neue Terminserie"
    clear(owner, url)
    # Vereinsweit: alle aktiven Mitglieder (ohne Urheber und ohne Mia, die die Glocke abgestellt hat); privat: niemand
    eid2, oid2 = make_event(owner, None, DAY + timedelta(days=4), visibility="club")
    run(owner, "EventCreated", eid2, {"occurrences": 1}, TOM)
    got = set(bells(owner, f"/events/{oid2}"))
    assert {ADA, OLE, PIA, EVA} <= got and TOM not in got and MIA not in got and len(got) > 100
    clear(owner, f"/events/{oid2}")
    eid3, oid3 = make_event(owner, None, DAY + timedelta(days=4), visibility="private")
    run(owner, "EventCreated", eid3, {"occurrences": 1}, TOM)
    assert bells(owner, f"/events/{oid3}") == {}


def test_series_followers_get_new_occurrences(owner, rudel):
    eid, oid = make_event(owner, rudel, DAY + timedelta(days=9), rrule="FREQ=WEEKLY")
    url = f"/events/{oid}"
    with owner.begin() as c:
        for m, notify in ((MIA, True), (OLE, False), (PIA, True)):  # Pia sieht das Event nicht
            c.execute(text("""INSERT INTO event_notification_pref (id, member_id, event_id, notify_new_occurrences)
                              VALUES (:i, :m, :e, :n)"""), {"i": uuid7(), "m": m, "e": eid, "n": notify})
    payload = {"event_id": str(eid), "count": 3, "first_start": (DAY + timedelta(days=9)).isoformat(),
               "first_occurrence_id": str(oid)}
    run(owner, "OccurrencesAdded", eid, payload, None)
    assert set(bells(owner, url)) == {MIA} and who(owner, url, "push") == {MIA}
    assert "3 neue Termine" in deliveries(owner, url)[(MIA, "push")].body
    clear(owner, url)


def test_rudel_events(owner, rudel):
    url = f"/groups/{rudel}"
    URLS.append(url)
    clear(owner, url)  # „ins Rudel geholt“ aus dem Aufbau der Fixture (echte Ereignisse, vom Worker verteilt)
    run(owner, "RudelJoinRequested", rudel, {"request_id": str(uuid7()), "member_id": str(PIA)}, PIA)
    assert set(bells(owner, url)) == {ADA, TOM}  # die Admins
    assert who(owner, url, "push") == {ADA, TOM}
    clear(owner, url)
    run(owner, "RudelJoinDecided", rudel, {"member_id": str(PIA), "approved": True}, ADA)
    assert bells(owner, url) == {PIA: ["rudel_join_decided"]}
    clear(owner, url)
    run(owner, "RudelMemberAdded", rudel, {"member_id": str(EVA), "added_by": str(ADA)}, ADA)
    run(owner, "RudelMemberAdded", rudel, {"member_id": str(MIA), "added_by": str(MIA)}, MIA)  # selbst beigetreten
    assert set(bells(owner, url)) == {EVA}
    clear(owner, url)


# ---------------------------------------------------------------- Erinnerungen (F-NOT-05)


def test_reminders_before_events_with_commitment(owner, rudel):
    start = DAY + timedelta(days=2)  # 12:00 Berlin
    _, oid = make_event(owner, rudel, start)
    url = f"/events/{oid}"
    for m, s in ((MIA, "going"), (OLE, "going"), (TOM, "going"), (PIA, "maybe"), (ADA, "declined")):
        commit(owner, oid, m, s)
    with owner.begin() as c:
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
        c.execute(text("UPDATE event SET location = 'Hallenbad Süd' WHERE id = :e"), {"e": eid})
        for m, minutes in ((OLE, 30), (TOM, 0)):  # Ole 30 min vorher, Tom aus
            c.execute(text("""INSERT INTO event_notification_pref (id, member_id, event_id, reminder_min)
                              VALUES (:i, :m, :e, :r)"""), {"i": uuid7(), "m": m, "e": eid, "r": minutes})

    def go(now):
        with owner.begin() as c:
            return create_reminders(c, now, [oid])

    assert go(start - timedelta(hours=3)) == 0  # noch nicht fällig
    assert go(start - timedelta(minutes=119)) == 1  # Mia: Standard 2 h
    d = deliveries(owner, url)
    assert set(d) == {(MIA, "push")} and d[(MIA, "push")].rule_key == "reminder" and bells(owner, url) == {}
    assert "Hallenbad Süd" in d[(MIA, "push")].body and d[(MIA, "push")].title.startswith("Erinnerung")
    assert go(start - timedelta(minutes=118)) == 0  # idempotent
    assert go(start - timedelta(minutes=29)) == 1  # Ole (30 min)
    assert who(owner, url) == {MIA, OLE}  # nicht Tom (aus), Pia (vielleicht), Ada (abgesagt)
    assert go(start + timedelta(minutes=1)) == 0  # nach Beginn nie
    assert len(deliveries(owner, url)) == 2
    clear(owner, url)


def test_reminder_respects_quiet_hours_cancellation_and_late_commitments(owner, rudel):
    d = DAY.astimezone(BERLIN).date() + timedelta(days=2)
    # 06:00 Berlin: die Erinnerung (2 h vorher) fiele auf 04:00, in die Ruhezeit
    start = datetime(d.year, d.month, d.day, 6, 0, tzinfo=BERLIN).astimezone(UTC)
    _, oid = make_event(owner, rudel, start)
    commit(owner, oid, MIA, "going")
    commit(owner, oid, OLE, "going")
    set_pref(owner, OLE, "reminder", push=False)  # Push für Erinnerungen ausgeschaltet
    with owner.begin() as c:
        # Tom sagt erst nach dem Erinnerungszeitpunkt zu: keine nachträgliche Erinnerung
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, updated_at, set_by)
                          VALUES (:i, :o, :m, 'going', :u, :m)"""),
                  {"i": uuid7(), "o": oid, "m": TOM, "u": start - timedelta(minutes=30)})
    now = start - timedelta(minutes=60)
    with owner.begin() as c:
        assert create_reminders(c, now, [oid]) == 1
    d = deliveries(owner, f"/events/{oid}")
    assert set(d) == {(MIA, "push")}
    assert (d[(MIA, "push")].status, d[(MIA, "push")].reason) == ("suppressed", "quiet_hours")
    clear(owner, f"/events/{oid}")
    with owner.begin() as c:  # abgesagt: keine Erinnerung
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": oid})
        assert create_reminders(c, now, [oid]) == 0


def test_min_participants_info_for_responsibles(owner, rudel):
    start = DAY + timedelta(hours=20)
    _, oid = make_event(owner, rudel, start, min_participants=3, responsible=(TOM, ADA))
    url = f"/events/{oid}"
    commit(owner, oid, MIA, "going")
    commit(owner, oid, OLE, "maybe")  # zählt nicht
    with owner.begin() as c:
        assert create_reminders(c, start - timedelta(hours=25), [oid]) == 0  # mehr als 24 h vorher
        assert create_reminders(c, start - timedelta(hours=23), [oid]) == 4  # Tom und Ada: Glocke + Push
        assert create_reminders(c, start - timedelta(hours=22), [oid]) == 0  # idempotent
    assert set(bells(owner, url)) == {TOM, ADA} and who(owner, url) == {TOM, ADA}
    assert "es fehlen noch 2" in deliveries(owner, url)[(TOM, "push")].body
    clear(owner, url)
    # erreicht: keine Info; abgesagt: keine Info
    reached = make_event(owner, rudel, start, min_participants=2)[1]
    commit(owner, reached, MIA, "going")
    commit(owner, reached, OLE, "going")
    cancelled = make_event(owner, rudel, start, min_participants=3)[1]
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": cancelled})
        assert create_reminders(c, start - timedelta(hours=23), [reached, cancelled]) == 0


# ---------------------------------------------------------------- Selbstlöschende Nachrichten


def test_expiry_discards_pending_deliveries(owner, rudel):
    chan = channel_of(owner, rudel)
    mid = post(owner, chan, MIA, "flüchtig")
    did, did2 = uuid7(), uuid7()
    with owner.begin() as c:
        for i, st in ((did, "pending"), (did2, "sent")):
            # erst später fällig, sonst verwirft der Worker des Stacks den Auftrag manchmal zuerst (`no_device`)
            c.execute(text("""INSERT INTO notification_delivery (id, member_id, rule_key, channel, status, title, body,
                                                                  target_url, message_id, not_before)
                              VALUES (:i, :m, 'mention', 'push', :s, 'Mia hat dich erwähnt', 'flüchtig', '/x-expiry',
                                      :msg, now() + interval '1 hour')"""),
                      {"i": i, "m": OLE, "s": st, "msg": mid})
        c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": mid})
    URLS.append("/x-expiry")
    assert expire_messages() >= 1
    a = one(owner, "SELECT status, reason, body FROM notification_delivery WHERE id = :i", i=did)
    b = one(owner, "SELECT status, reason, body FROM notification_delivery WHERE id = :i", i=did2)
    assert (a.status, a.reason, a.body) == ("suppressed", "message_expired", None)
    assert (b.status, b.body) == ("sent", None)  # Versandenes behält den Status, verliert aber den Text


# ---------------------------------------------------------------- Commands (HTTP) und Ereignisse


def test_pref_command(client, owner):
    assert cmd(client, MIA, "notification_pref.set", {"event_type": "bogus", "push": True}).status_code == 422
    key = uuid7()
    p = {"event_type": "event_created", "push": True, "mail": None, "bell": False}
    ok(cmd(client, MIA, "notification_pref.set", p, key))
    ok(cmd(client, MIA, "notification_pref.set", p, key))  # Wiederholung mit demselben Schlüssel
    row = one(owner, """SELECT push, mail, bell, id FROM notification_pref
                    WHERE member_id = :m AND event_type = 'event_created'""", m=MIA)
    assert (row.push, row.mail, row.bell) == (True, None, False)
    assert row.id == stable("notification_pref", MIA, "event_created")  # deterministisch wie in der App
    ok(cmd(client, MIA, "notification_pref.set", {"event_type": "event_created", "push": None, "mail": True}))
    assert one(owner, "SELECT push, mail, bell FROM notification_pref WHERE id = :i", i=row.id)[:] == (None, True, None)
    # alles auf Standard: keine Zeile mehr (nur Abweichungen werden gespeichert)
    ok(cmd(client, MIA, "notification_pref.set", {"event_type": "event_created"}))
    assert one(owner, "SELECT 1 AS x FROM notification_pref WHERE id = :i", i=row.id) is None
    # fremde Zeilen sieht die API nie (RLS)


def test_pref_rows_visible_only_to_owner(owner, api_engine):
    set_pref(owner, TOM, "reaction", bell=False)
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        assert c.execute(text("SELECT count(*) FROM notification_pref")).scalar_one() == 0
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
        assert c.execute(text("SELECT count(*) FROM notification_pref")).scalar_one() == 1


def test_delivery_is_server_only(owner, api_engine):
    """Zustellaufträge: nur die eigenen lesbar, für die API nie schreibbar."""
    did = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification_delivery (id, member_id, rule_key, channel, title)
                          VALUES (:i, :m, 'mention', 'push', 'x')"""), {"i": did, "m": MIA})
    try:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
            count = text("SELECT count(*) FROM notification_delivery WHERE id = :i")
            assert c.execute(count, {"i": did}).scalar_one() == 1
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
            assert c.execute(count, {"i": did}).scalar_one() == 0
        with pytest.raises(Exception, match="permission denied"), api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
            c.execute(text("UPDATE notification_delivery SET status = 'sent' WHERE id = :i"), {"i": did})
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM notification_delivery WHERE id = :i"), {"i": did})


def test_quiet_hours_command(client, owner):
    for start, end in (("25:00", "07:00"), ("22:00", "7:00")):
        r = cmd(client, MIA, "notification_quiet_hours.set", {"enabled": True, "start": start, "end": end})
        assert r.status_code == 422
    ok(cmd(client, MIA, "notification_quiet_hours.set", {"enabled": True, "start": "21:30", "end": "06:45"}))
    ok(cmd(client, MIA, "notification_quiet_hours.set", {"enabled": False, "start": "21:30", "end": "06:45"}))
    row = one(owner, "SELECT * FROM member_setting WHERE member_id = :m", m=MIA)
    assert (row.quiet_enabled, row.quiet_from, row.quiet_to) == (False, "21:30", "06:45")
    assert row.id == stable("member_setting", MIA)


def test_member_locale_command(client, owner):
    assert cmd(client, MIA, "member_locale.set", {"locale": "fr"}).status_code == 422
    ok(cmd(client, MIA, "member_locale.set", {"locale": "en"}))
    assert one(owner, "SELECT locale FROM member_setting WHERE member_id = :m", m=MIA).locale == "en"
    ok(cmd(client, MIA, "member_locale.set", {"locale": "de"}))
    assert one(owner, "SELECT locale FROM member_setting WHERE member_id = :m", m=MIA).locale == "de"


def test_hint_dismiss_command(client, owner):
    """Weggeklickte Hinweise je Person: nur bekannte Schlüssel, ein zweites Wegklicken ändert nichts."""
    def hints():
        return one(owner, "SELECT dismissed_hints FROM member_setting WHERE member_id = :m", m=MIA).dismissed_hints

    with owner.begin() as c:
        c.execute(text("UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = :m"), {"m": MIA})
    try:
        assert cmd(client, MIA, "hint.dismiss", {"key": "hint:beliebig"}).status_code == 422
        ok(cmd(client, MIA, "hint.dismiss", {"key": "hint:calendar-groups"}))
        ok(cmd(client, MIA, "hint.dismiss", {"key": "hint:calendar-groups"}))
        assert hints() == ["hint:calendar-groups"]
        ok(cmd(client, MIA, "hint.dismiss", {"key": "hint:home-nav"}))
        assert hints() == ["hint:calendar-groups", "hint:home-nav"]
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = :m"), {"m": MIA})


def test_notify_level_command(client, owner, rudel):
    chan = channel_of(owner, rudel)

    def level():
        return one(owner, """SELECT notify_level FROM conversation_participant
                        WHERE conversation_id = :c AND member_id = :m""", c=chan, m=OLE).notify_level

    for lvl in ("all", "mentions", "muted", None):
        ok(cmd(client, OLE, "conversation.set_notify_level", {"conversation_id": str(chan), "level": lvl}))
        assert level() == lvl
    assert cmd(client, OLE, "conversation.set_notify_level",
               {"conversation_id": str(chan), "level": "loud"}).status_code == 422
    assert cmd(client, EVA, "conversation.set_notify_level",
               {"conversation_id": str(chan), "level": "all"}).status_code == 404  # sieht den Kanal nicht
    # der ältere Command bleibt als Alias
    ok(cmd(client, OLE, "conversation.set_muted", {"conversation_id": str(chan), "muted": True}))
    assert level() == "muted"
    ok(cmd(client, OLE, "conversation.set_muted", {"conversation_id": str(chan), "muted": False}))
    assert level() is None


def test_rudel_and_event_pref_commands(client, owner, rudel):
    ok(cmd(client, OLE, "rudel_notification_pref.set", {"rudel_id": str(rudel), "subscribe_new_topics": True}))
    assert one(owner, """SELECT subscribe_new_topics AS s FROM rudel_notification_pref
                      WHERE member_id = :m AND rudel_id = :r""", m=OLE, r=rudel).s is True
    assert cmd(client, EVA, "rudel_notification_pref.set",
               {"rudel_id": str(rudel), "subscribe_new_topics": True}).status_code == 403  # kein Mitglied
    eid, oid = make_event(owner, rudel, DAY + timedelta(days=6), rrule="FREQ=WEEKLY")
    ok(cmd(client, MIA, "event_notification_pref.set", {"event_id": str(eid), "notify_new_occurrences": True,
                                                         "reminder_min": 30}))
    row = one(owner, "SELECT * FROM event_notification_pref WHERE member_id = :m AND event_id = :e", m=MIA, e=eid)
    assert (row.notify_new_occurrences, row.reminder_min) == (True, 30)
    too_long = {"event_id": str(eid), "reminder_min": 99999}
    assert cmd(client, MIA, "event_notification_pref.set", too_long).status_code == 422
    assert cmd(client, EVA, "event_notification_pref.set", {"event_id": str(eid), "notify_new_occurrences": True}
               ).status_code == 404  # Eva sieht das Rudel-Event nicht
    ok(cmd(client, MIA, "event_notification_pref.set", {"event_id": str(eid)}))  # beides Standard: Zeile weg
    assert one(owner, "SELECT 1 AS x FROM event_notification_pref WHERE event_id = :e", e=eid) is None


def test_mark_read_commands(client, owner):
    ids = [uuid7() for _ in range(3)]
    base = datetime(2026, 1, 1, tzinfo=UTC)
    with owner.begin() as c:  # eine Person ohne eigene Einträge: kein Persona, damit nichts fremdes mitgezählt wird
        EVA = c.execute(text("""SELECT id FROM member WHERE status = 'active' AND NOT (id = ANY(:p))
                                AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.member_id = member.id)
                                ORDER BY id DESC LIMIT 1"""), {"p": PERSONA_IDS}).scalar_one()
        for i, nid in enumerate(ids):
            c.execute(text("""INSERT INTO notification (id, member_id, type, title, target_url, created_at)
                              VALUES (:i, :m, 'mention', 'x', '/x-read', :t)"""),
                      {"i": nid, "m": EVA, "t": base + timedelta(hours=i)})
        c.execute(text("""INSERT INTO notification (id, member_id, type, title, target_url)
                          VALUES (:i, :m, 'mention', 'fremd', '/x-read')"""), {"i": uuid7(), "m": TOM})
    URLS.append("/x-read")

    def unread(m=EVA):
        return one(owner, "SELECT count(*) AS n FROM notification WHERE member_id = :m AND read_at IS NULL", m=m).n

    ok(cmd(client, EVA, "notification.mark_read", {"notification_id": str(ids[0])}))
    assert unread() == 2
    ok(cmd(client, EVA, "notification.mark_read", {"notification_id": str(ids[0])}))  # idempotent
    # bis zum Zeitpunkt der zweiten Zeile: die dritte (offline später eingetroffen) bleibt ungelesen
    res = ok(cmd(client, EVA, "notification.mark_all_read", {"up_to": (base + timedelta(hours=1)).isoformat()}))
    assert res["marked"] == 1 and unread() == 1
    res = ok(cmd(client, EVA, "notification.mark_all_read", {}))
    assert res["marked"] == 1 and unread() == 0
    assert ok(cmd(client, EVA, "notification.mark_all_read", {}))["marked"] == 0  # zweiter Aufruf ohne Wirkung
    assert unread(TOM) >= 1  # fremde Einträge bleiben unberührt
    ok(cmd(client, EVA, "notification.mark_read", {"notification_id": str(uuid7())}))  # unbekannte ID: still
    with owner.begin() as c:
        c.execute(text("DELETE FROM notification WHERE target_url = '/x-read'"))


def test_commands_emit_events_for_notifications(client, owner, rudel):
    """Verantwortliche eintragen, Serie fortschreiben und Termin anlegen erzeugen die Ereignisse der Matrix."""
    start = (datetime.now(UTC) + timedelta(days=20)).replace(minute=0, second=0, microsecond=0)
    eid = uuid7()
    fields = {"id": str(eid), "title": "Pytest-Notify Serie", "local_start": start.replace(tzinfo=None).isoformat(),
              "duration_min": 60, "visibility": "rudel", "rudel_ids": [str(rudel)], "rrule": "FREQ=WEEKLY;COUNT=4",
              "responsible_ids": [str(TOM), str(MIA)], "min_participants": 3}
    EVENTS.append(eid)
    ok(cmd(client, TOM, "event.create", fields))
    evs = {r.type: r for r in owner.connect().execute(
        text("SELECT type, payload FROM domain_event WHERE aggregate_id = :e ORDER BY seq"), {"e": eid})}
    assert {"EventCreated", "OccurrencesAdded", "ResponsibleAssigned"} <= set(evs)
    assert evs["OccurrencesAdded"].payload["count"] == 4
    assigned = [r.payload["member_id"] for r in owner.connect().execute(
        text("SELECT payload FROM domain_event WHERE aggregate_id = :e AND type = 'ResponsibleAssigned'"), {"e": eid})]
    assert assigned == [str(MIA)]  # Tom ist der Urheber
    assert one(owner, "SELECT min_participants AS m FROM event WHERE id = :e", e=eid).m == 3
    oid = one(owner, "SELECT id FROM occurrence WHERE event_id = :e ORDER BY start_at LIMIT 1", e=eid).id
    URLS.append(f"/events/{oid}")
    # Verantwortliche eines Termins setzen: nur neu Hinzugekommene werden benachrichtigt
    ok(cmd(client, TOM, "occurrence.set_responsibles", {"occurrence_id": str(oid), "member_ids": [str(OLE)]}))
    ok(cmd(client, TOM, "occurrence.set_responsibles", {"occurrence_id": str(oid), "member_ids": [str(OLE), str(ADA)]}))
    got = [r.payload["member_id"] for r in owner.connect().execute(
        text("""SELECT payload FROM domain_event WHERE aggregate_id = :e AND type = 'ResponsibleAssigned'
                AND payload ->> 'occurrence_id' = :o ORDER BY seq"""), {"e": eid, "o": str(oid)})]
    assert got == [str(OLE), str(ADA)]
    wait_dispatched(owner, eid)
    # die ganze Kette: Ole bekommt die Glocke für „Verantwortliche:r“ aus der echten Outbox
    assert any(t == "responsible_assigned" for t in bells(owner, f"/events/{oid}").get(OLE, []))
    clear(owner, f"/events/{oid}")


def test_new_topic_is_subscribed_by_rudel_preference(client, owner, rudel):
    """F-NOT-02 AK3: Wer für das Rudel „neue Themen abonnieren“ gewählt hat, ist im neuen Thema auf „Alles“."""
    ok(cmd(client, OLE, "rudel_notification_pref.set", {"rudel_id": str(rudel), "subscribe_new_topics": True}))
    tid = new_topic(client, TOM, rudel, "Pytest-Abo")
    wait_dispatched(owner, tid)

    def level(m):
        return one(owner, """SELECT notify_level AS l FROM conversation_participant
                        WHERE conversation_id = :c AND member_id = :m""", c=tid, m=m).l

    deadline = time.time() + 10
    while level(OLE) is None and time.time() < deadline:
        time.sleep(0.2)
    assert level(OLE) == "all" and level(MIA) is None
    _, r = send(client, TOM, tid, "Erste Nachricht")
    ok(r)
    wait_dispatched(owner, tid)
    assert OLE in {m for (m, _) in deliveries(owner, f"/chats/{tid}")}  # Ole bekommt Push, Mia nicht
    assert MIA not in {m for (m, _) in deliveries(owner, f"/chats/{tid}")}
    clear(owner, f"/chats/{tid}")


def test_cancel_command_reaches_attendees_through_the_worker(client, owner, rudel):
    """Command → Outbox → Worker → Glocke und Zustellaufträge, ohne synthetisches Ereignis."""
    start = datetime.now(UTC) + timedelta(days=4)
    _, oid = make_event(owner, rudel, start)
    commit(owner, oid, MIA, "going")
    commit(owner, oid, OLE, "waitlist")
    ok(cmd(client, TOM, "occurrence.cancel", {"occurrence_id": str(oid), "reason": "Test"}))
    wait_dispatched(owner, oid)
    url = f"/events/{oid}"
    assert set(bells(owner, url)) == {MIA, OLE}
    d = deliveries(owner, url)
    assert {(m, ch) for (m, ch) in d} >= {(MIA, "push"), (MIA, "mail"), (OLE, "push")}
    assert all(r.priority == "normal" for r in d.values())  # in 4 Tagen: nicht dringend
    clear(owner, url)


def rejections(owner, oid: UUID) -> list:
    with owner.connect() as c:
        return c.execute(text("""SELECT actor_id, payload FROM domain_event WHERE aggregate_id = :o
                                 AND type = 'CommitmentRejected' ORDER BY seq"""), {"o": oid}).all()


def test_rejected_commitment_emits_event_after_rollback(client, owner, rudel):
    """Issue #7: Abgelehnte eigene Zusagen (voll, Frist, abgesagt) schreiben ein Ereignis, obwohl der Handler
    zurückgerollt wird; Wiederholungen mit demselben Schlüssel nicht noch einmal. Zusagen durch Verantwortliche für
    andere und „Nicht dabei“ zu abgesagten Terminen erzeugen keins."""
    eid, oid = make_event(owner, rudel, datetime.now(UTC) + timedelta(days=4))
    with owner.begin() as c:
        c.execute(text("UPDATE event SET capacity = 1, waitlist = false WHERE id = :e"), {"e": eid})
    commit(owner, oid, OLE, "going")
    payload = {"occurrence_id": str(oid), "status": "going"}
    key = uuid7()
    r = cmd(client, MIA, "commitment.set", payload, key)
    assert r.status_code == 409 and code(r) == "capacity_full"
    assert cmd(client, MIA, "commitment.set", payload, key).status_code == 409  # Wiederholung: Protokoll
    got = rejections(owner, oid)
    assert len(got) == 1 and got[0].actor_id == MIA
    assert {k: got[0].payload[k] for k in ("member_id", "outcome", "command_id", "requested")} == {
        "member_id": str(MIA), "outcome": "capacity_full", "command_id": str(key), "requested": "going"}
    assert one(owner, "SELECT status FROM commitment WHERE occurrence_id = :o AND member_id = :m",
               o=oid, m=MIA) is None  # die Zusage selbst ist zurückgerollt
    # Verantwortliche:r sagt für Mia zu: abgelehnt, aber kein Ereignis (Tom sieht die Antwort selbst)
    r = cmd(client, TOM, "commitment.set", {**payload, "member_id": str(MIA)})
    assert code(r) == "capacity_full" and len(rejections(owner, oid)) == 1
    # Anmeldefrist abgelaufen
    with owner.begin() as c:
        c.execute(text("UPDATE event SET capacity = NULL, rsvp_deadline_min = 10 * 24 * 60 WHERE id = :e"),
                  {"e": eid})
    r = cmd(client, MIA, "commitment.set", {**payload, "status": "maybe"})
    assert code(r) == "rsvp_closed" and rejections(owner, oid)[-1].payload["outcome"] == "rsvp_closed"
    # Termin abgesagt: „Dabei“ meldet sich, „Nicht dabei“ nicht
    with owner.begin() as c:
        c.execute(text("UPDATE event SET rsvp_deadline_min = 0 WHERE id = :e"), {"e": eid})
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": oid})
    assert code(cmd(client, MIA, "commitment.set", {**payload, "status": "declined"})) == "occurrence_cancelled"
    assert len(rejections(owner, oid)) == 2
    assert code(cmd(client, MIA, "commitment.set", payload)) == "occurrence_cancelled"
    # „Vielleicht“ inzwischen abgeschaltet, mehr Gäste als erlaubt; zuletzt gelöscht: „Nicht dabei“ meldet sich nicht
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = NULL WHERE id = :o"), {"o": oid})
        c.execute(text("UPDATE event SET allow_maybe = false WHERE id = :e"), {"e": eid})
    assert code(cmd(client, MIA, "commitment.set", {**payload, "status": "maybe"})) == "maybe_not_allowed"
    assert code(cmd(client, MIA, "commitment.set", {**payload, "guests": [{"name": "Otto"}]})) == "guests_not_allowed"
    with owner.begin() as c:
        c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": eid})
    assert code(cmd(client, MIA, "commitment.set", {**payload, "status": "declined"})) == "not_found"
    assert code(cmd(client, MIA, "commitment.set", payload)) == "not_found"
    assert [e.payload["outcome"] for e in rejections(owner, oid)] == [
        "capacity_full", "rsvp_closed", "occurrence_cancelled", "maybe_not_allowed", "guests_not_allowed", "not_found"]
    wait_dispatched(owner, oid)
    clear(owner, f"/events/{oid}")


def test_waitlist_instead_of_going_and_seen_on_device(client, owner, rudel):
    """„Dabei“ wird zur Warteliste: Ereignis aus dem erfolgreichen Command, nur beim ersten Mal. Der Worker legt Glocke
    und verzögerten Push an; meldet das Gerät „gesehen“, ist die Glocke gelesen und `seen_at` gesetzt."""
    from clubforge.notify_model import SEEN_GRACE

    eid, oid = make_event(owner, rudel, datetime.now(UTC) + timedelta(days=4), title="Pytest-Warteliste")
    url = f"/events/{oid}"
    with owner.begin() as c:
        c.execute(text("UPDATE event SET capacity = 1 WHERE id = :e"), {"e": eid})
    commit(owner, oid, OLE, "going")
    key, t0 = uuid7(), datetime.now(UTC)
    res = ok(cmd(client, MIA, "commitment.set", {"occurrence_id": str(oid), "status": "going"}, key))
    assert (res["status"], res["waitlist_pos"], res["previous"]) == ("waitlist", 1, None)
    ok(cmd(client, MIA, "commitment.set", {"occurrence_id": str(oid), "status": "going"}))  # schon Warteliste
    got = rejections(owner, oid)
    assert [(e.payload["outcome"], e.payload["waitlist_pos"], e.payload["command_id"]) for e in got] == [
        ("waitlist", 1, str(key))]
    wait_dispatched(owner, oid)
    assert bells(owner, url) == {MIA: ["commitment_rejected"]}
    push = deliveries(owner, url)[(MIA, "push")]
    assert push.command_id == key and push.not_before >= t0 + SEEN_GRACE - timedelta(seconds=1)
    assert "Platz 1 der Warteliste" in push.body
    bell = one(owner, "SELECT id, read_at FROM notification WHERE target_url = :u AND member_id = :m", u=url, m=MIA)
    assert bell.read_at is None
    # Fremde IDs ändern nichts; die eigene setzt `seen_at` und liest die Glocke; Wiederholung ohne Wirkung
    assert ok(cmd(client, OLE, "command.seen", {"ids": [str(key)]}))["seen"] == 0
    assert one(owner, "SELECT seen_at FROM command_log WHERE id = :i", i=key).seen_at is None
    assert ok(cmd(client, MIA, "command.seen", {"ids": [str(key), str(uuid7())]}))["seen"] == 1
    assert one(owner, "SELECT seen_at FROM command_log WHERE id = :i", i=key).seen_at is not None
    assert one(owner, "SELECT read_at FROM notification WHERE id = :i", i=bell.id).read_at is not None
    assert ok(cmd(client, MIA, "command.seen", {"ids": [str(key)]}))["seen"] == 0
    assert cmd(client, MIA, "command.seen", {"ids": []}).status_code == 422
    clear(owner, url)


def test_seed_covers_the_rules(owner):
    """`seed notifications` hat Einstellungen angelegt, die jede Regel unterscheidbar machen (für test_contract)."""
    # Sie liest, was der Seed für andere als die Personas anlegt (deren Einstellungen räumen die Tests weg)
    n = one(owner, """SELECT (SELECT count(*) FROM notification_pref) AS prefs,
                             (SELECT count(*) FROM member_setting) AS q,
                             (SELECT count(*) FROM conversation_participant WHERE notify_level IS NOT NULL) AS lv,
                             (SELECT count(*) FROM event WHERE min_participants IS NOT NULL) AS mp""")
    assert n.prefs > 0 and n.q > 0 and n.lv > 0 and n.mp > 0, "Seed fehlt: python -m clubforge.seed notifications"
