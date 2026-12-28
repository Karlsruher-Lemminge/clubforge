"""Melden und Moderation über die HTTP-API (SPEC.md F-CHAT-08, F-ADM-06, SPEC-v2 § 4.5): Zuständigkeit, Limit und
Idempotenz der Meldungen, Prüfansicht, Entscheidungen mit Sanktionen, Schreibsperre, Verhaltensregeln, Eskalation und
die Kopie gemeldeter Nachrichten im Löschjob. Die Gleichheit von authz.py, RLS und Sync für den Seed prüft
test_contract.py (`seed moderation`)."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import chats
from clubforge.auth import _load_session, create_session
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.login_broker import resolve_member
from clubforge.moderation import escalate_reports, housekeeping, report_id
from clubforge.news import publish_due
from clubforge.notify_model import APP_BLOCKED_TAG
from clubforge.worker import expire_messages, refresh_windows

from .conftest import PERSONAS, POWERSYNC, token_for, without_seed
from .syncclient import sync_until
from .test_chats import wait_dispatched
from .test_member_source import ZITADEL

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
STARTED = datetime.now(UTC)
RUDEL: list[UUID] = []
DMS: list[UUID] = []
EVENTS: list[UUID] = []
MEMBERS: dict[str, UUID] = {}


def cmd(client, who: UUID, name: str, payload: dict, key: UUID | None = None):
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key or uuid7())})


def ok(r):
    assert r.status_code == 202, r.text
    return r.json()["result"]


def code(r) -> str:
    return r.json().get("code", "")


def get(client, who: UUID, path: str, **params):
    return client.get(f"/api/v1{path}", params=params, headers={"Authorization": f"Bearer {token_for(who)}"})


def one(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).one_or_none()


def send(client, who: UUID, conv: UUID, body: str = "Pytest-Moderation"):
    mid = uuid7()
    return mid, cmd(client, who, "message.send", {"id": str(mid), "conversation_id": str(conv), "body": body})


def post(client, who: UUID, conv: UUID, body: str = "Pytest-Moderation") -> UUID:
    mid, r = send(client, who, conv, body)
    ok(r)
    return mid


def report(client, who: UUID, target: UUID, reason: str = "insult", target_type: str = "message", **extra):
    return cmd(client, who, "report.create", {"target_type": target_type, "target_id": str(target), "reason": reason,
                                              **extra})


def reported(client, who: UUID, target: UUID, **extra) -> UUID:
    ok(report(client, who, target, **extra))
    return report_id(extra.get("target_type", "message"), target, who)


def decide(client, who: UUID, rid: UUID, **measures):
    return cmd(client, who, "report.decide", {"report_id": str(rid), **measures})


def bells(owner, member: UUID, rule: str) -> list:
    with owner.connect() as c:
        return c.execute(text("""SELECT title, body, target_url FROM notification
                                 WHERE member_id = :m AND type = :t AND created_at >= :s ORDER BY created_at"""),
                         {"m": member, "t": rule, "s": STARTED}).all()


@pytest.fixture(scope="module", autouse=True)
def world(client, owner):
    """Rudel „Pytest Moderation“: Ada und Tom Admins; Mia, Ole, Pia sowie neue Personen Mitglieder – X und Y werden
    gemeldet, A–E melden (das Tageslimit gilt je Person, deshalb nicht die Personas)."""
    suffix = str(uuid7())[-8:]
    with owner.begin() as c:
        version = c.execute(text("SELECT version FROM club_rules")).scalar_one()
        for key in ("x", "y", "a", "b", "c", "d", "e"):
            mid = uuid7()
            MEMBERS[key] = mid
            c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email)
                              VALUES (:id, :dn, :fn, 'Moderationstest', :e)"""),
                      {"id": mid, "dn": f"Moderation {key.upper()} {suffix}", "fn": key.upper(),
                       "e": f"pytest-moderation-{key}-{suffix}@example.org"})
            # Login-Grundlage seit der Mitgliederquelle (0024): die Adressen in member_email
            c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                              VALUES (:id, :m, :e, 'manual', 1)"""),
                      {"id": uuid7(), "m": mid, "e": f"pytest-moderation-{key}-{suffix}@example.org"})
            c.execute(text("INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (:id, :m, :v)"),
                      {"id": stable("rules_acceptance", mid, version), "m": mid, "v": version})
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
                          VALUES (:id, :m, 'about', CAST(:v AS jsonb), 'members')"""),
                  {"id": stable("member_profile_field", MEMBERS["x"], "about"), "m": MEMBERS["x"],
                   "v": '"Pytest: anstößiger Profiltext"'})
    rid = uuid7()
    RUDEL.append(rid)
    ok(cmd(client, ADA, "rudel.create", {"id": str(rid), "name": f"Pytest Moderation {suffix}", "visibility": "open"}))
    for m in (TOM, MIA, OLE, PIA, *MEMBERS.values()):
        ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(m)}))
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(TOM), "role": "admin"}))
    channel = one(owner, "SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'channel'", r=rid).id
    yield {"rudel": rid, "channel": channel}
    ids = list(MEMBERS.values())
    with owner.begin() as c:
        conv = ("SELECT id FROM conversation WHERE rudel_id = ANY(:r) OR id = ANY(:d) "
                "OR occurrence_id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))")
        p = {"r": RUDEL, "d": without_seed(DMS), "ids": ids, "s": STARTED, "e": EVENTS}
        targets = f"SELECT id FROM message WHERE conversation_id IN ({conv})"
        for sql in ("DELETE FROM notification WHERE created_at >= :s AND (type LIKE 'report_%' "
                    "OR type = 'moderation_action' OR member_id = ANY(:ids))",
                    "DELETE FROM notification_delivery WHERE created_at >= :s AND (rule_key LIKE 'report_%' "
                    "OR rule_key = 'moderation_action' OR member_id = ANY(:ids))",
                    "DELETE FROM member_sanction WHERE member_id = ANY(:ids)",
                    f"DELETE FROM audit_log WHERE target_id IN ({targets}) OR target_id = ANY(:ids)",
                    f"DELETE FROM report WHERE target_id IN ({targets}) OR target_id = ANY(:ids) "
                    "OR reporter_id = ANY(:ids)",
                    "DELETE FROM news_post WHERE author_id = ANY(:ids)",  # Kommentare per Trigger
                    f"DELETE FROM message_reaction WHERE conversation_id IN ({conv})",
                    f"DELETE FROM message WHERE conversation_id IN ({conv})",
                    f"DELETE FROM conversation_participant WHERE conversation_id IN ({conv})",
                    f"DELETE FROM conversation WHERE id IN ({conv})",
                    "DELETE FROM occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",
                    "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_capability_grant WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel_membership WHERE rudel_id = ANY(:r) OR member_id = ANY(:ids)",
                    "DELETE FROM rudel WHERE id = ANY(:r)",
                    "DELETE FROM member_block WHERE member_id = ANY(:ids) OR blocked_member_id = ANY(:ids)",
                    "DELETE FROM member_block WHERE created_at >= :s",
                    "DELETE FROM rules_acceptance WHERE member_id = ANY(:ids)",
                    "DELETE FROM member_profile_field WHERE member_id = ANY(:ids)",
                    "DELETE FROM consent_log WHERE member_id = ANY(:ids)",
                    "DELETE FROM sync_member_rudel_field WHERE member_id = ANY(:ids)",
                    "DELETE FROM sync_member_public WHERE id = ANY(:ids)",
                    "DELETE FROM session WHERE member_id = ANY(:ids)",
                    "DELETE FROM member_identity WHERE member_id = ANY(:ids)",
                    "DELETE FROM member_email WHERE member_id = ANY(:ids)",
                    "DELETE FROM command_log WHERE member_id = ANY(:ids)",
                    "DELETE FROM domain_event WHERE actor_id = ANY(:ids) OR aggregate_id = ANY(:r) "
                    "OR aggregate_id = ANY(:d) OR (occurred_at >= :s AND type IN ('ReportCreated', 'ReportDecided', "
                    "'ReportEscalated', 'ContentModerated', 'SanctionImposed', 'SanctionLifted', 'RulesUpdated'))",
                    # Der Worker kann inzwischen eine Zusammenfassung angelegt haben (montags für die Woche)
                    "DELETE FROM notification_delivery WHERE member_id = ANY(:ids)",
                    "DELETE FROM member WHERE id = ANY(:ids)"):
            c.execute(text(sql), p)


def dm(client, *members: UUID) -> UUID:
    d = uuid7()
    DMS.append(d)
    ok(cmd(client, members[0], "conversation.create_dm", {"id": str(d), "member_ids": [str(m) for m in members[1:]],
                                                          "subject": "Pytest Moderation"}))
    return d


# ---------------------------------------------------------------- Melden


def test_report_id_matches_the_app():
    a, b = UUID("0a000000-0000-4000-8000-000000000001"), UUID("0b000000-0000-4000-8000-000000000002")
    assert str(report_id("message", a, b)) == "a66f90c6-b72c-577e-94e5-b60887206ebe"


def test_create_is_idempotent_and_assigns_responsibility(client, owner, world):
    x = MEMBERS["x"]
    m1 = post(client, x, world["channel"])
    r = ok(report(client, MEMBERS["a"], m1, reason="spam", comment="  Werbung  "))
    rid = report_id("message", m1, MEMBERS["a"])
    assert r == {"id": str(rid)}
    assert ok(report(client, MEMBERS["a"], m1, reason="other"))["duplicate"]  # eine Meldung je Person und Inhalt (AK9)
    row = one(owner, "SELECT scope, rudel_id, reason, comment, target_author_id, snapshot FROM report WHERE id = :r",
              r=rid)
    assert (row.scope, row.rudel_id, row.reason, row.comment, row.target_author_id) == (
        "rudel", world["rudel"], "spam", "Werbung", x)
    assert row.snapshot["body"] == "Pytest-Moderation" and row.snapshot["conversation_kind"] == "channel"
    assert code(report(client, x, m1)) == "invalid_command"  # eigener Inhalt
    assert report(client, EVA, m1).status_code == 404  # sieht die Nachricht nicht
    assert report(client, MEMBERS["a"], m1, target_type="poll").status_code == 422  # Umfragen sind Nachrichten
    # gegen eine:n Rudel-Admin dieses Rudels: an die Vereins-Admins (AK4)
    m2 = post(client, TOM, world["channel"])
    assert one(owner, "SELECT scope FROM report WHERE id = :r", r=reported(client, MEMBERS["a"], m2)).scope == "club"
    # „Person außerdem blockieren“ (AK2)
    reported(client, MEMBERS["b"], m1, block=True)
    assert one(owner, "SELECT 1 AS x FROM member_block WHERE member_id = :o AND blocked_member_id = :x",
               o=MEMBERS["b"], x=x)
    # Direktnachrichten prüfen die Vereins-Admins
    d = dm(client, MEMBERS["a"], MEMBERS["b"], x)
    assert one(owner, "SELECT scope FROM report WHERE id = :r",
               r=reported(client, MEMBERS["a"], post(client, x, d))).scope == "club"


def test_daily_limit(client, world):
    d = MEMBERS["d"]
    msgs = [post(client, PIA, world["channel"], f"Pytest-Limit {i}") for i in range(11)]
    for m in msgs[:10]:
        ok(report(client, d, m, reason="spam"))
    r = report(client, d, msgs[10], reason="spam")
    assert (r.status_code, code(r)) == (429, "report_limit")
    assert ok(report(client, d, msgs[0], reason="spam"))["duplicate"]  # Wiederholung zählt nicht und gelingt


def test_concurrent_reports(client, owner, world):
    """G2: Gleichzeitige Meldungen halten das Tageslimit ein, und dieselbe Meldung mehrfach zugleich ist ein Duplikat
    (kein Konflikt)."""
    b = MEMBERS["b"]
    with owner.connect() as c:
        used = c.execute(text("SELECT count(*) FROM report WHERE reporter_id = :b AND created_at > now() - "
                              "interval '24 hours'"), {"b": b}).scalar_one()
    left = 2
    filler = 10 - left - used
    with owner.begin() as c:  # bis auf zwei aufgebraucht
        for _ in range(filler):
            c.execute(text("""INSERT INTO report (id, target_type, target_id, target_author_id, reporter_id, reason,
                                                  scope, snapshot)
                              VALUES (:id, 'message', :t, :au, :b, 'spam', 'club', '{}')"""),
                      {"id": uuid7(), "t": uuid7(), "au": PIA, "b": b})
    try:
        msgs = [post(client, PIA, world["channel"], f"Pytest-gleichzeitig {i}") for i in range(6)]
        with ThreadPoolExecutor(len(msgs)) as pool:
            codes = sorted(pool.map(lambda m: report(client, b, m, reason="spam").status_code, msgs))
        assert codes == [202] * left + [429] * (len(msgs) - left)
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM report WHERE reporter_id = :b AND conversation_id IS NULL AND snapshot = '{}'"),
                      {"b": b})
    same = post(client, PIA, world["channel"], "Pytest-gleichzeitig dieselbe")
    with ThreadPoolExecutor(4) as pool:
        res = list(pool.map(lambda _: report(client, MEMBERS["c"], same, reason="spam"), range(4)))
    assert [r.status_code for r in res] == [202] * 4
    assert sum(not r.json()["result"].get("duplicate") for r in res) == 1


def test_concurrent_decisions_on_the_same_content(client, owner, world):
    """G3: Zwei Prüfende entscheiden gleichzeitig über zwei Meldungen zum selben Inhalt: eine Entscheidung gilt für
    beide, die andere ist ein Duplikat – keine Verklemmung."""
    rids: list[UUID] = []
    try:
        for i in range(3):
            m = post(client, PIA, world["channel"], f"Pytest-zugleich-entschieden {i}")
            pair = [reported(client, MEMBERS[k], m, reason="spam") for k in ("x", "y")]
            rids += pair
            with ThreadPoolExecutor(2) as pool:
                res = list(pool.map(lambda w: decide(client, *w, dismiss=True), zip((TOM, ADA), pair, strict=True)))
            assert [r.status_code for r in res] == [202, 202], [r.text for r in res]
            assert sum(not r.json()["result"].get("duplicate") for r in res) == 1
    finally:
        with owner.begin() as c:  # Tageslimit von x und y nicht aufbrauchen
            c.execute(text("DELETE FROM report WHERE id = ANY(:r)"), {"r": rids})


def test_new_report_notifies_the_responsible(client, owner, world):
    rudel_report = reported(client, MEMBERS["b"], post(client, MEMBERS["x"], world["channel"]))
    club_report = reported(client, MEMBERS["b"], post(client, TOM, world["channel"]))
    for rid in (rudel_report, club_report):
        wait_dispatched(owner, rid)
    tom, ada = bells(owner, TOM, "report_new"), bells(owner, ADA, "report_new")
    assert f"/reports/{rudel_report}" in {b.target_url for b in tom}  # Ada ist hier auch Rudel-Admin
    assert not bells(owner, MIA, "report_new")
    assert f"/reports/{club_report}" in {b.target_url for b in ada}
    assert f"/reports/{club_report}" not in {b.target_url for b in tom}  # nie an die gemeldete Person
    assert all("Pytest-Moderation" not in (b.body or "") for b in tom + ada)  # nur Grund und Bereich, nie der Inhalt


# ---------------------------------------------------------------- Prüfansicht


def test_review_only_for_the_responsible(client, world):
    x = MEMBERS["x"]
    before = post(client, PIA, world["channel"], "Pytest-Kontext davor")
    target = post(client, x, world["channel"], "Pytest-gemeldet")
    rid = reported(client, MEMBERS["c"], target, comment="Bitte prüfen")
    queue = get(client, TOM, "/reports", rudel_id=str(world["rudel"])).json()["reports"]
    group = next(g for g in queue if g["target_id"] == str(target))
    assert (group["count"], group["status"], group["reasons"]) == (1, "open", {"insult": 1})
    v = get(client, TOM, f"/reports/{rid}").json()
    assert v["current"]["body"] == "Pytest-gemeldet"
    assert [r["reporter_name"] for r in v["reports"]] and v["reports"][0]["comment"] == "Bitte prüfen"
    assert str(before) in {c["id"] for c in v["context"]}
    assert "reporter_dismissed" not in v["reports"][0]  # AK9 nur für Vereins-Admins
    assert "reporter_dismissed" in get(client, ADA, f"/reports/{rid}").json()["reports"][0]
    for who in (MEMBERS["c"], OLE, x):  # meldende Person, Mitglied, gemeldete Person
        assert get(client, who, f"/reports/{rid}").status_code == 404
        assert str(target) not in {g["target_id"] for g in get(client, who, "/reports").json()["reports"]}
    # Direktnachricht: Ada ist nicht beteiligt, sieht nur die gemeldete Nachricht, keinen Kontext (AK5)
    d = dm(client, MEMBERS["c"], OLE, x)
    post(client, OLE, d, "Pytest-DM davor")
    drid = reported(client, MEMBERS["c"], post(client, x, d, "Pytest-DM gemeldet"))
    v = get(client, ADA, f"/reports/{drid}").json()
    assert (v["current"]["body"], v["context"]) == ("Pytest-DM gemeldet", [])
    assert get(client, TOM, f"/reports/{drid}").status_code == 404


def test_review_shows_edit_history(client, owner, api_engine, world):
    """F-CHAT-03 AK5, F-CHAT-08: Prüfende sehen frühere Fassungen; sonst niemand, auch nicht die Person selbst. Der
    Verlauf geht mit dem Löschen nach 30 Tagen und mit der Nachricht."""
    x = MEMBERS["x"]
    target = post(client, x, world["channel"], "Pytest-Fassung 1")
    ok(cmd(client, x, "message.edit", {"id": str(target), "body": "Pytest-Fassung 2"}))
    ok(cmd(client, x, "message.edit", {"id": str(target), "body": "Pytest-Fassung 3"}))
    rid = reported(client, MEMBERS["b"], target)  # "d" schöpft in test_daily_limit das Tageslimit aus
    v = get(client, TOM, f"/reports/{rid}").json()["current"]
    assert v["body"] == "Pytest-Fassung 3"
    assert [e["body"] for e in v["edits"]] == ["Pytest-Fassung 1", "Pytest-Fassung 2"]
    assert all(e["at"].endswith("Z") for e in v["edits"])
    with api_engine.begin() as c:  # RLS ohne Policy: weder die Person selbst noch andere lesen den Verlauf direkt
        for who in (x, TOM):
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            assert c.execute(text("SELECT count(*) FROM message_edit WHERE message_id = :t"),
                             {"t": target}).scalar_one() == 0
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(x)})
        assert c.execute(text("SELECT count(*) FROM cf_reported_message_edits(:r)"), {"r": rid}).scalar_one() == 0
    # Entfernen durch die Moderation ist keine Bearbeitung; nach 30 Tagen räumt der Worker den Verlauf mit dem Text ab
    ok(decide(client, TOM, rid, remove={"reason": "Pytest-Verlauf"}))
    assert one(owner, "SELECT count(*) AS n FROM message_edit WHERE message_id = :t", t=target).n == 2
    with owner.begin() as c:
        c.execute(text("UPDATE message SET deleted_at = now() - interval '31 days' WHERE id = :t"), {"t": target})
    refresh_windows()
    assert one(owner, "SELECT count(*) AS n FROM message_edit WHERE message_id = :t", t=target).n == 0


def test_reported_person_never_reviews(client, owner, api_engine, world):
    """H1: Wer gemeldet wurde, sieht die Meldung nicht und entscheidet nicht, auch nicht als später ernannte:r
    Rudel-Admin; weder über die REST-Ansicht noch über RLS oder die DEFINER-Funktionen."""
    x = MEMBERS["x"]
    target = post(client, x, world["channel"], "Pytest-H1")
    rid = reported(client, MEMBERS["e"], target)
    assert one(owner, "SELECT scope FROM report WHERE id = :r", r=rid).scope == "rudel"
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(world["rudel"]), "member_id": str(x), "role": "admin"}))
    try:
        assert get(client, x, f"/reports/{rid}").status_code == 404
        assert str(target) not in {g["target_id"] for g in get(client, x, "/reports").json()["reports"]}
        assert decide(client, x, rid, dismiss=True).status_code == 404
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(x)})
            assert c.execute(text("SELECT count(*) FROM report WHERE id = :r"), {"r": rid}).scalar_one() == 0
            assert c.execute(text("SELECT count(*) FROM cf_reported_message(:r)"), {"r": rid}).scalar_one() == 0
            assert c.execute(text("SELECT cf_moderate_message(:r, 'remove')"), {"r": rid}).scalar_one() is False
        assert get(client, TOM, f"/reports/{rid}").json()["current"]["body"] == "Pytest-H1"
    finally:
        ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(world["rudel"]), "member_id": str(x),
                                               "role": "member"}))


def test_report_against_the_only_club_admin(client, owner, world):
    """H1: Gegen eine Rudel-Admin, die zugleich die einzige Vereins-Admin ist, bleibt die Meldung bei den übrigen
    Admins des Rudels (sonst prüfte sie niemand); gibt es weitere Vereins-Admins, gehen sie an diese (AK4)."""
    others = one(owner, "SELECT count(*) AS n FROM member WHERE is_club_admin AND status = 'active' AND id <> :a",
                 a=ADA).n
    rid = reported(client, MEMBERS["e"], post(client, ADA, world["channel"], "Pytest-H1-Ada"))
    rep = one(owner, "SELECT scope, rudel_id FROM report WHERE id = :r", r=rid)
    assert (rep.scope, rep.rudel_id) == (("club", None) if others else ("rudel", world["rudel"]))
    assert get(client, ADA, f"/reports/{rid}").status_code == 404
    if not others:
        assert get(client, TOM, f"/reports/{rid}").status_code == 200


def test_rudel_without_admins_reports_to_the_club(client, owner, world):
    """G6: Hat das Rudel keine aktiven Admins (mehr), geht die Meldung an die Vereins-Admins."""
    rid = uuid7()
    RUDEL.append(rid)
    ok(cmd(client, ADA, "rudel.create", {"id": str(rid), "name": f"Pytest Moderation ohne Admin {rid}",
                                         "visibility": "open"}))
    for m in (MEMBERS["x"], MEMBERS["y"]):
        ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(m)}))
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"), {"r": rid, "m": ADA})
    rep = reported(client, MEMBERS["y"], post(client, MEMBERS["x"], stable("channel", rid), "Pytest-ohne-Admin"))
    assert one(owner, "SELECT scope, rudel_id FROM report WHERE id = :r", r=rep) == ("club", None)


# ---------------------------------------------------------------- Entscheidungen


def test_remove_warn_and_mute(client, owner, world):
    x = MEMBERS["x"]
    target = post(client, x, world["channel"], "Pytest-beleidigend")
    rid, other = reported(client, MEMBERS["a"], target), reported(client, MEMBERS["b"], target, reason="hate")
    assert code(decide(client, TOM, rid, mute={"reason": "x", "days": 1, "club": True})) == "forbidden"
    assert code(decide(client, TOM, rid, block={"reason": "x"})) == "forbidden"
    assert decide(client, TOM, rid, dismiss=True, warn={"reason": "x"}).status_code == 422
    res = ok(decide(client, TOM, rid, remove={"reason": "Beleidigung"}, warn={"reason": "Ton im Kanal"},
                    mute={"reason": "Wiederholt", "days": 1}, note="Pytest"))
    assert (res["status"], res["outcome"], res["reports"], res["removed"]) == ("actioned", "removed", 2, True)
    assert ok(decide(client, TOM, rid, dismiss=True))["duplicate"]
    m = one(owner, "SELECT body, deleted_body, deleted_at, moderation_state FROM message WHERE id = :m", m=target)
    assert (m.body, m.deleted_body, m.moderation_state) == ("", "Pytest-beleidigend", "removed")
    statuses = {r.outcome for r in [one(owner, "SELECT outcome FROM report WHERE id = :r", r=i) for i in (rid, other)]}
    assert statuses == {"removed"}
    sanctions = {s.kind: s for s in [*owner.connect().execute(
        text("SELECT * FROM member_sanction WHERE member_id = :x AND lifted_at IS NULL"), {"x": x})]}
    assert set(sanctions) == {"warning", "mute"} and sanctions["mute"].rudel_id == world["rudel"]
    assert one(owner, "SELECT note FROM audit_log WHERE action = 'report.decide' AND target_id = :t", t=target).note \
        == "Pytest"
    # Schreibsperre im Rudel greift, in einer Direktnachricht nicht
    assert code(send(client, x, world["channel"])[1]) == "muted"
    ok(send(client, x, dm(client, x, PIA, OLE))[1])
    # Benachrichtigungen: Ergebnis an beide Meldenden (ohne Maßnahmen), Moderation an die Person
    for i in (rid, other):
        wait_dispatched(owner, i)
    wait_dispatched(owner, target)
    assert "Inhalt entfernt" in {b.body for b in bells(owner, MEMBERS["a"], "report_result")}
    assert "Inhalt entfernt" in {b.body for b in bells(owner, MEMBERS["b"], "report_result")}
    titles = {b.title for b in bells(owner, x, "moderation_action")}
    assert {"Von der Moderation entfernt", "Schreibsperre"} <= titles
    # aufheben: Rudel-Admin ja, die Person selbst und andere nicht
    mute = sanctions["mute"].id
    assert code(cmd(client, x, "sanction.lift", {"sanction_id": str(mute)})) == "forbidden"
    assert cmd(client, MEMBERS["a"], "sanction.lift", {"sanction_id": str(mute)}).status_code == 404
    ok(cmd(client, TOM, "sanction.lift", {"sanction_id": str(mute)}))
    ok(send(client, x, world["channel"])[1])


def mute(owner, member: UUID, rudel: UUID | None) -> UUID:
    sid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, rudel_id, until, reason, created_by)
                          VALUES (:id, :m, 'mute', :r, now() + interval '1 day', 'Pytest', :a)"""),
                  {"id": sid, "m": member, "r": rudel, "a": ADA})
    return sid


def lift(owner, sid: UUID) -> None:
    with owner.begin() as c:
        c.execute(text("UPDATE member_sanction SET lifted_at = now() WHERE id = :s"), {"s": sid})


def test_mute_blocks_editing(client, owner, world):
    """M1: Wer im Rudel gesperrt ist, kann auch eigene Nachrichten dort nicht mehr bearbeiten."""
    y = MEMBERS["y"]
    mid = post(client, y, world["channel"], "Pytest-vor-der-Sperre")
    sid = mute(owner, y, world["rudel"])
    try:
        r = cmd(client, y, "message.edit", {"id": str(mid), "body": "Pytest-nach-der-Sperre"})
        assert code(r) == "muted"
        assert one(owner, "SELECT body FROM message WHERE id = :m", m=mid).body == "Pytest-vor-der-Sperre"
    finally:
        lift(owner, sid)
    ok(cmd(client, y, "message.edit", {"id": str(mid), "body": "Pytest-nach-der-Sperre"}))


def test_nobody_lifts_their_own_sanction(client, owner, world):
    """G1: Auch Admins heben eine Sperre gegen sich selbst nicht auf."""
    own = [mute(owner, TOM, world["rudel"]), mute(owner, ADA, None)]
    try:
        for who, sid in zip((TOM, ADA), own, strict=True):
            assert cmd(client, who, "sanction.lift", {"sanction_id": str(sid)}).status_code == 403
        ok(cmd(client, ADA, "sanction.lift", {"sanction_id": str(own[0])}))
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_sanction WHERE id = ANY(:s)"), {"s": own})


def event_in(owner, rudel: list[UUID]) -> UUID:
    eid, oid = uuid7(), uuid7()
    start = datetime.now(UTC) + timedelta(days=2)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                          VALUES (:e, 'Pytest-Moderation-Termin', :s, 60, :v, :a)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "a": ADA, "v": "rudel" if rudel else "club"})
        for r in rudel:
            c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                      {"i": uuid7(), "e": eid, "r": r})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    EVENTS.append(eid)
    return oid


def test_rudel_mute_covers_event_chat_and_news_comments(client, owner, world):
    """M2: Die Schreibsperre im Rudel gilt auch im Event-Chat eines Termins und bei Kommentaren zu einer Neuigkeit
    genau dieses Rudels (dasselbe Rudel, das eine Meldung bekäme); in einem Vereinstermin nicht."""
    y = MEMBERS["y"]
    occ, club_occ = event_in(owner, [world["rudel"]]), event_in(owner, [])
    nid = news(owner, ADA, [world["rudel"]], title="Pytest-Sperre-Kommentare")
    with owner.begin() as c:
        c.execute(text("UPDATE news_post SET comments_enabled = true WHERE id = :n"), {"n": nid})
    sid = mute(owner, y, world["rudel"])
    try:
        def say(conv: UUID, **ref):
            return cmd(client, y, "message.send", {"id": str(uuid7()), "conversation_id": str(conv),
                                                   "body": "Pytest-gesperrt", **ref})
        assert code(say(chats.event_chat_id(occ), occurrence_id=str(occ))) == "muted"
        assert code(say(chats.news_chat_id(nid), news_post_id=str(nid))) == "muted"
        ok(say(chats.event_chat_id(club_occ), occurrence_id=str(club_occ)))
    finally:
        lift(owner, sid)
        with owner.begin() as c:
            c.execute(text("DELETE FROM news_post WHERE id = :n"), {"n": nid})


def test_dismiss_clears_review_state(client, owner, world):
    target = post(client, MEMBERS["x"], world["channel"], "Pytest-umstritten")
    rids = [reported(client, who, target) for who in (MEMBERS["a"], MEMBERS["b"])]
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=target).moderation_state == "none"
    rids.append(reported(client, MEMBERS["c"], target))  # dritte Person: für alle zugeklappt (AK8)
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=target).moderation_state == "under_review"
    assert ok(decide(client, TOM, rids[0], dismiss=True))["outcome"] == "no_violation"
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=target).moderation_state == "none"
    assert {one(owner, "SELECT status FROM report WHERE id = :r", r=r).status for r in rids} == {"dismissed"}


def test_warning_without_removal_clears_review_state(client, owner, world):
    """M3: Wird nicht entfernt (Verwarnung, Sperre), klappt „Wird geprüft“ wieder auf."""
    target = post(client, MEMBERS["x"], world["channel"], "Pytest-verwarnt")
    rids = [reported(client, who, target) for who in (MEMBERS["a"], MEMBERS["b"], MEMBERS["c"])]
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=target).moderation_state == "under_review"
    assert ok(decide(client, TOM, rids[0], warn={"reason": "Ton"}))["outcome"] == "violation"
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=target).moderation_state == "none"


def test_poll_is_reported_as_message(client, owner, world):
    pid = uuid7()
    ok(cmd(client, MEMBERS["x"], "poll.create", {
        "id": str(pid), "conversation_id": str(world["channel"]), "question": "Pytest-Umfrage zum Melden?",
        "options": [{"id": str(uuid7()), "label": "Ja"}, {"id": str(uuid7()), "label": "Nein"}]}))
    rid = reported(client, MEMBERS["c"], pid, reason="spam")
    assert one(owner, "SELECT snapshot FROM report WHERE id = :r", r=rid).snapshot["poll"] is True
    ok(decide(client, TOM, rid, remove={"reason": "Spam"}))
    # G4: Frage und Antworten gehen mit (Trigger cf_trg_message_poll), auch beim Löschen durch die Autorin
    assert one(owner, "SELECT 1 AS x FROM poll WHERE id = :p", p=pid) is None
    assert one(owner, "SELECT 1 AS x FROM poll_option WHERE poll_id = :p LIMIT 1", p=pid) is None
    own = uuid7()
    ok(cmd(client, MEMBERS["x"], "poll.create", {
        "id": str(own), "conversation_id": str(world["channel"]), "question": "Pytest-Umfrage zum Löschen?",
        "options": [{"id": str(uuid7()), "label": "Ja"}, {"id": str(uuid7()), "label": "Nein"}]}))
    ok(cmd(client, MEMBERS["x"], "message.delete", {"id": str(own)}))
    assert one(owner, "SELECT 1 AS x FROM poll WHERE id = :p", p=own) is None
    assert one(owner, "SELECT 1 AS x FROM poll_option WHERE poll_id = :p LIMIT 1", p=own) is None


def test_removed_message_is_empty_in_sync(client, world):
    target = post(client, MEMBERS["x"], world["channel"], "Pytest-wird-geleert")
    rid = reported(client, MEMBERS["c"], target)
    ok(decide(client, TOM, rid, remove={"reason": "Pytest"}))
    _, data = sync_until(POWERSYNC, token_for(OLE), lambda _, d: (
        d.get("message", {}).get(str(target), {}).get("moderation_state") == "removed"))
    row = data["message"][str(target)]
    assert (row["body"], row["moderation_state"]) == ("", "removed")
    _, data = sync_until(POWERSYNC, token_for(MEMBERS["c"]), lambda _, d: (
        d.get("report", {}).get(str(rid), {}).get("outcome") == "removed"))
    own = data["report"][str(rid)]
    assert own["outcome"] == "removed"
    assert not {"decided_by", "decision_note", "snapshot", "comment"} & set(own)  # ohne Entscheidungsdetails


def test_profile_report_and_removal(client, owner, world):
    x = MEMBERS["x"]
    rid = reported(client, MEMBERS["a"], x, target_type="member_profile", reason="other")
    rep = one(owner, "SELECT scope, snapshot FROM report WHERE id = :r", r=rid)
    assert rep.scope == "club" and rep.snapshot["about"] == "Pytest: anstößiger Profiltext"
    assert get(client, TOM, f"/reports/{rid}").status_code == 404
    ok(decide(client, ADA, rid, remove={"reason": "Profiltext"}))
    assert one(owner, "SELECT 1 AS x FROM member_profile_field WHERE member_id = :x AND field = 'about'", x=x) is None


def test_profile_text_shared_with_my_rudel(client, owner, world):
    """M5: „Über mich“ mit Freigabe „nur meine Rudel“ landet im Snapshot, wenn die meldende Person das Rudel teilt; die
    prüfende Person sieht den aktuellen Text auch ohne gemeinsames Rudel."""
    z = uuid7()
    MEMBERS["z"] = z
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email)
                          VALUES (:id, 'Moderation Z', 'Z', 'Moderationstest', :e)"""),
                  {"id": z, "e": f"pytest-moderation-z-{z}@example.org"})
    rid = uuid7()
    RUDEL.append(rid)
    ok(cmd(client, ADA, "rudel.create", {"id": str(rid), "name": f"Pytest Moderation Z {z}", "visibility": "private"}))
    for m in (z, MEMBERS["a"]):
        ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(m)}))
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"), {"r": rid, "m": ADA})
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
                          VALUES (:id, :m, 'about', CAST(:v AS jsonb), 'my_rudel')"""),
                  {"id": uuid7(), "m": z, "v": '"Pytest: Text nur fürs Rudel"'})
    rep = reported(client, MEMBERS["a"], z, target_type="member_profile", reason="other")
    snap = one(owner, "SELECT snapshot FROM report WHERE id = :r", r=rep).snapshot
    assert snap["about"] == "Pytest: Text nur fürs Rudel"
    other = reported(client, MEMBERS["c"], z, target_type="member_profile", reason="other")  # teilt kein Rudel
    assert one(owner, "SELECT snapshot FROM report WHERE id = :r", r=other).snapshot["about"] is None
    assert get(client, ADA, f"/reports/{rep}").json()["current"] == {"about": "Pytest: Text nur fürs Rudel"}


def news(owner, author: UUID, rudel: list[UUID], title: str = "Pytest-Neuigkeit") -> UUID:
    """Veröffentlichte Neuigkeit an die Rudel (leer: an den Verein), direkt angelegt (Schreibrechte: test_news)."""
    nid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
                          VALUES (:id, :t, 'Pytest: anstößige Neuigkeit', :a, true, now(), :au)"""),
                  {"id": nid, "t": title, "a": "rudel" if rudel else "club", "au": author})
        for r in rudel:
            c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:id, :n, :r)"),
                      {"id": uuid7(), "n": nid, "r": r})
    return nid


def test_news_report_and_removal(client, owner, api_engine, world):
    """Neuigkeit an ein Rudel: dessen Admins prüfen; „Entfernen“ zieht sie zurück und leert den Text, danach sieht sie
    nur noch die verfassende Person (als Entwurf). An den Verein: nur Vereins-Admins."""
    x, e = MEMBERS["x"], MEMBERS["e"]
    nid = news(owner, x, [world["rudel"]])
    assert report(client, x, nid, target_type="news_post").status_code == 422  # eigene
    rid = reported(client, e, nid, target_type="news_post", reason="spam")
    rep = one(owner, "SELECT scope, rudel_id, snapshot FROM report WHERE id = :r", r=rid)
    assert (rep.scope, rep.rudel_id, rep.snapshot["title"]) == ("rudel", world["rudel"], "Pytest-Neuigkeit")
    view = get(client, TOM, f"/reports/{rid}").json()
    assert view["current"]["body"] == "Pytest: anstößige Neuigkeit" and view["current"]["published"] is True
    res = ok(decide(client, TOM, rid, remove={"reason": "Werbung"}))
    assert res["removed"] is True
    row = one(owner, "SELECT published, body, title FROM news_post WHERE id = :n", n=nid)
    assert (row.published, row.body, row.title) == (False, "", "Pytest-Neuigkeit")
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        assert c.execute(text("SELECT count(*) FROM news_post WHERE id = :n"), {"n": nid}).scalar_one() == 0
    assert report(client, MEMBERS["c"], nid, target_type="news_post").status_code == 404  # zurückgezogen
    wait_dispatched(owner, nid)
    assert any("Deine Neuigkeit" in (b.body or "") for b in bells(owner, x, "moderation_action"))
    club = news(owner, x, [], title="Pytest-Vereinsneuigkeit")
    crid = reported(client, e, club, target_type="news_post")
    assert one(owner, "SELECT scope FROM report WHERE id = :r", r=crid).scope == "club"
    assert get(client, TOM, f"/reports/{crid}").status_code == 404
    assert get(client, ADA, f"/reports/{crid}").status_code == 200


def test_removed_news_can_only_be_deleted(client, owner, world):
    """M4: Eine entfernte Neuigkeit bleibt beim Autor als gesperrter Entwurf: weder bearbeiten noch (geplant)
    veröffentlichen, nur löschen; die Prüfansicht zeigt nur noch den Snapshot."""
    x = MEMBERS["x"]
    nid = news(owner, x, [world["rudel"]])
    rid = reported(client, MEMBERS["e"], nid, target_type="news_post")
    ok(decide(client, TOM, rid, remove={"reason": "Werbung"}))
    assert one(owner, "SELECT moderated_at FROM news_post WHERE id = :n", n=nid).moderated_at is not None
    upd = {"news_post_id": str(nid), "title": "Pytest-neu", "body": "harmlos", "audience": "rudel",
           "rudel_ids": [str(world["rudel"])]}
    assert code(cmd(client, x, "news.update", upd)) == "moderated"
    assert code(cmd(client, x, "news.publish", {"news_post_id": str(nid)})) == "moderated"
    with owner.begin() as c:  # auch ein vorher geplanter Zeitpunkt veröffentlicht sie nicht
        c.execute(text("UPDATE news_post SET publish_at = now() - interval '1 minute' WHERE id = :n"), {"n": nid})
    assert publish_due(only=[nid]) == 0
    view = get(client, TOM, f"/reports/{rid}").json()
    assert view["current"] is None and view["snapshot"]["body"] == "Pytest: anstößige Neuigkeit"
    ok(cmd(client, x, "news.delete", {"news_post_id": str(nid)}))
    assert one(owner, "SELECT 1 AS x FROM news_post WHERE id = :n", n=nid) is None


def test_news_comment_belongs_to_the_rudel(client, owner, world):
    """Kommentare sind Nachrichten; bei einer Neuigkeit an genau ein Rudel prüfen dessen Admins."""
    nid = news(owner, ADA, [world["rudel"]], title="Pytest-Kommentare")
    cid = chats.news_chat_id(nid)
    mid = uuid7()
    ok(cmd(client, MEMBERS["y"], "message.send", {"id": str(mid), "conversation_id": str(cid),
                                                  "body": "Pytest-Kommentar", "news_post_id": str(nid)}))
    rid = reported(client, MEMBERS["e"], mid)
    assert tuple(one(owner, "SELECT scope, rudel_id FROM report WHERE id = :r", r=rid)) == ("rudel", world["rudel"])
    with owner.begin() as c:
        c.execute(text("DELETE FROM news_post WHERE id = :n"), {"n": nid})


def test_block_only_by_club_admins(client, owner, world):
    """App-Sperre (AK6): eigene Spalte statt member.status (den pflegt später die Mitgliederquelle). Sie sperrt
    Anmeldung, Sitzungen, Tokens und Sync sofort; „Aufheben“ gibt alles wieder frei."""
    y = MEMBERS["y"]
    sid, raw = create_session(y, "native", device="pytest", platform="test")
    old_token = token_for(y)
    rid = reported(client, MEMBERS["b"], post(client, y, world["channel"], "Pytest-Sperre"), reason="threat")
    r = decide(client, TOM, rid, block={"reason": "Drohung"})
    assert r.status_code == 403
    with owner.begin() as c:
        c.execute(text("""INSERT INTO login_ticket (id, kind, member_id, expires_at)
                          VALUES (:i, 'grant', :y, now() + interval '2 minutes')"""), {"i": uuid7(), "y": y})
    res = ok(decide(client, ADA, rid, block={"reason": "Drohung"}))
    assert one(owner, "SELECT count(*) AS n FROM login_ticket WHERE member_id = :y", y=y).n == 0
    row = one(owner, "SELECT status, app_blocked_at, app_blocked_reason FROM member WHERE id = :y", y=y)
    assert (row.status, row.app_blocked_at is not None, row.app_blocked_reason) == ("active", True, "Drohung")
    assert one(owner, "SELECT revoked_reason FROM session WHERE id = :s", s=sid).revoked_reason == "app_blocked"
    assert one(owner, "SELECT count(*) AS n FROM session WHERE member_id = :y AND revoked_at IS NULL", y=y).n == 0
    # Die Mitteilung über die Sperre: Glocke und Mail (die Zustellung lässt nur diese Mail noch durch, test_delivery)
    wait_dispatched(owner, UUID(res["sanctions"][0]))
    assert any("gesperrt" in b.title for b in bells(owner, y, "moderation_action"))
    with owner.connect() as c:
        mails = c.execute(text("""SELECT tag FROM notification_delivery
                                  WHERE member_id = :y AND rule_key = 'moderation_action' AND channel = 'mail'"""),
                          {"y": y}).scalars().all()
    assert APP_BLOCKED_TAG in mails
    # Token aus der Zeit vor der Sperre, Erneuern, neue Anmeldung
    assert client.get("/api/v1/reports", headers={"Authorization": f"Bearer {old_token}"}).status_code == 401
    with pytest.raises(Problem) as e:
        _load_session(raw, rotate=True)
    assert (e.value.status, e.value.detail) == (401, "app_blocked")
    # Neu anmelden geht nur noch, um das App-Konto zu löschen (Migration 0050): alles andere lehnt die API ab
    email = one(owner, "SELECT email FROM member WHERE id = :y", y=y).email
    assert resolve_member(ZITADEL, {"sub": f"pytest-{y}", "email": email, "email_verified": True}) == y
    assert _load_session(create_session(y, "native", device="pytest", platform="test")[1], rotate=True)[0].app_blocked
    r = client.get("/api/v1/reports", headers={"Authorization": f"Bearer {token_for(y)}"})
    assert (r.status_code, r.json()["code"]) == (403, "app_blocked")
    # Sync: auch eine Sitzung, die an der Anmeldung vorbei entsteht, bekommt nichts (me_ok in der sync-config)
    rows, _ = sync_until(POWERSYNC, token_for(y), lambda r, _: not any(r.values()))
    assert not any(rows.values())
    ok(cmd(client, ADA, "sanction.lift", {"sanction_id": res["sanctions"][0]}))
    row = one(owner, "SELECT status, app_blocked_at, app_blocked_reason FROM member WHERE id = :y", y=y)
    assert (row.status, row.app_blocked_at, row.app_blocked_reason) == ("active", None, None)
    assert client.get("/api/v1/reports", headers={"Authorization": f"Bearer {token_for(y)}"}).status_code == 200


def test_snapshot_of_removed_content_expires(client, owner, world):
    """G5: Den Text entfernter Inhalte hält die Meldung nur 30 Tage; verworfene behalten ihn bis zum Löschen."""
    removed = reported(client, MEMBERS["e"], post(client, MEMBERS["x"], world["channel"], "Pytest-entfernt-alt"))
    kept = reported(client, MEMBERS["e"], post(client, MEMBERS["x"], world["channel"], "Pytest-verworfen-alt"))
    ok(decide(client, TOM, removed, remove={"reason": "Pytest"}))
    ok(decide(client, TOM, kept, dismiss=True))
    with owner.begin() as c:
        c.execute(text("UPDATE report SET decided_at = now() - interval '29 days' WHERE id = ANY(:r)"),
                  {"r": [removed, kept]})
        housekeeping(c, datetime.now(UTC))
    snap = one(owner, "SELECT snapshot FROM report WHERE id = :r", r=removed).snapshot
    assert snap["body"] == "Pytest-entfernt-alt"
    with owner.begin() as c:
        housekeeping(c, datetime.now(UTC) + timedelta(days=2))
    snap = one(owner, "SELECT snapshot FROM report WHERE id = :r", r=removed).snapshot
    assert "body" not in snap and snap["author_name"]
    assert one(owner, "SELECT snapshot FROM report WHERE id = :r", r=kept).snapshot["body"] == "Pytest-verworfen-alt"


def test_escalation_exactly_once(client, owner, world):
    rid = reported(client, MEMBERS["c"], post(client, MEMBERS["x"], world["channel"], "Pytest-Eskalation"))
    with owner.begin() as c:
        c.execute(text("UPDATE report SET created_at = now() - interval '23 hours' WHERE id = :r"), {"r": rid})
        assert escalate_reports(c, datetime.now(UTC), only=[rid]) == 0
        c.execute(text("UPDATE report SET created_at = now() - interval '25 hours' WHERE id = :r"), {"r": rid})
        assert escalate_reports(c, datetime.now(UTC), only=[rid]) == 1
        assert escalate_reports(c, datetime.now(UTC), only=[rid]) == 0
    assert one(owner, "SELECT status FROM report WHERE id = :r", r=rid).status == "escalated"
    assert one(owner, "SELECT count(*) AS n FROM domain_event WHERE type = 'ReportEscalated' AND aggregate_id = :r",
               r=rid).n == 1
    wait_dispatched(owner, rid)
    assert f"/reports/{rid}" in {b.target_url for b in bells(owner, ADA, "report_escalated")}
    # eskalierte Meldungen prüft weiter auch der Rudel-Admin
    assert ok(decide(client, TOM, rid, dismiss=True))["status"] == "dismissed"


def test_copy_survives_the_expiry_job(client, owner, world):
    d = dm(client, MEMBERS["a"], MEMBERS["b"], MEMBERS["x"])
    ok(cmd(client, MEMBERS["a"], "conversation.set_message_ttl", {"conversation_id": str(d), "ttl_days": 1}))
    target = post(client, MEMBERS["x"], d, "Pytest-verschwindet")
    rid = reported(client, MEMBERS["a"], target)
    with owner.begin() as c:
        c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": target})
    assert expire_messages() >= 1
    assert one(owner, "SELECT 1 AS x FROM message WHERE id = :m", m=target) is None
    snap = one(owner, "SELECT snapshot FROM report WHERE id = :r", r=rid).snapshot
    assert snap["body"] == "Pytest-verschwindet" and "expired_at" in snap
    v = get(client, ADA, f"/reports/{rid}").json()
    assert v["current"] is None and v["snapshot"]["body"] == "Pytest-verschwindet"


# ---------------------------------------------------------------- Verhaltensregeln


def test_rules_acceptance_is_required(client, owner, world):
    with owner.connect() as c:
        old = c.execute(text("SELECT version, body, contact FROM club_rules")).one()
    try:
        assert code(cmd(client, MIA, "rules.update", {"body": "x"})) == "forbidden"
        res = ok(cmd(client, ADA, "rules.update", {"body": old.body + "\n6. Pytest-Regel.", "contact": old.contact}))
        assert res == {"version": old.version + 1, "changed": True}
        assert ok(cmd(client, ADA, "rules.update", {"body": old.body + "\n6. Pytest-Regel.",
                                                    "contact": old.contact}))["changed"] is False
        assert code(send(client, MIA, world["channel"])[1]) == "rules_not_accepted"
        assert code(cmd(client, MIA, "rules.accept", {"version": old.version})) == "rules_outdated"
        ok(cmd(client, MIA, "rules.accept", {"version": old.version + 1}))
        ok(cmd(client, MIA, "rules.accept", {"version": old.version + 1}))  # Wiederholung
        ok(send(client, MIA, world["channel"])[1])
        assert one(owner, "SELECT 1 AS x FROM audit_log WHERE action = 'rules.update' AND at >= :s", s=STARTED)
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE club_rules SET version = :v, body = :b, contact = :c"),
                      {"v": old.version, "b": old.body, "c": old.contact})
            c.execute(text("DELETE FROM rules_acceptance WHERE rules_version > :v"), {"v": old.version})
            c.execute(text("DELETE FROM audit_log WHERE action = 'rules.update' AND at >= :s"), {"s": STARTED})
