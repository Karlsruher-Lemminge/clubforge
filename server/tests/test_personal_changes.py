"""Änderungen über Keys (Entwurf 0.9 § 5): Vorschau mit Code, Schlüssel gegen Doppelungen, Grenze, Herkunft.

Eigene Personen und Gruppen; am Ende ist alles wieder weg."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle, main
from clubforge.ids import uuid7
from clubforge.notify_model import TZ
from clubforge.personal.changes import PER_HOUR, PREVIEWS_PER_HOUR
from clubforge.personal.operations import OPERATIONS

from . import test_personal_keys as keys
from . import test_privacy as privacy
from .conftest import PERSONAS, token_for
from .test_integrations import set_modules
from .test_personal_keys import new_key, update
from .test_personal_mcp import call as mcp_call
from .test_personal_mcp import names as mcp_names
from .test_privacy import make_member, q

_cleanup = keys._cleanup
_module = keys._module
BASE = "/api/v1/personal"
ADA = PERSONAS["ada"]
GROUPS: list[UUID] = []
RIGHTS = ("read", "write", "publish")


@pytest.fixture(scope="module", autouse=True)
def _own_rows(owner, _module):
    yield
    with owner.begin() as c:
        ev = [r[0] for r in c.execute(text("SELECT event_id FROM event_rudel WHERE rudel_id = ANY(:g)"), {"g": GROUPS})]
        privacy.EVENTS.extend(ev)
        news = [r[0] for r in c.execute(text("SELECT id FROM news_post WHERE author_id = ANY(:m)"),
                                        {"m": privacy.MEMBERS})]
        occ = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": ev})]
        p = {"g": GROUPS, "e": ev, "n": news, "o": occ, "m": privacy.MEMBERS}
        for sql in ("DELETE FROM audit_log WHERE actor_id = ANY(:m)",
                    "DELETE FROM notification_delivery WHERE member_id = ANY(:m)",
                    "DELETE FROM notification WHERE member_id = ANY(:m)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:n) OR actor_id = ANY(:m)",
                    "DELETE FROM news_post WHERE id = ANY(:n)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "UPDATE event SET series_parent_id = NULL WHERE id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_membership WHERE rudel_id = ANY(:g)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:g)",
                    "DELETE FROM rudel WHERE id = ANY(:g)"):
            c.execute(text(sql), p)


def member(owner) -> UUID:
    m = make_member(owner, "aenderung")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET first_login_at = now() WHERE id = :m"), {"m": m})
        c.execute(text("""INSERT INTO rules_acceptance (id, member_id, rules_version)
                          SELECT :i, :m, max(version) FROM club_rules HAVING max(version) IS NOT NULL"""),
                  {"i": uuid7(), "m": m})
    return m


def group(owner, visibility: str, **roles: UUID) -> UUID:
    g = uuid7()
    GROUPS.append(g)
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel (id, name, slug, visibility) VALUES (:g, :n, :s, :v)"),
                  {"g": g, "n": f"Pytest Programme {str(g)[-6:]}", "s": f"pytest-programme-{g}", "v": visibility})
        for role, m in roles.items():
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :g, :m, :r)"),
                      {"i": uuid7(), "g": g, "m": m, "r": role})
    return g


class World:
    """Paula leitet eine offene und eine private Gruppe, Otto ist nur Mitglied der offenen."""

    def __init__(self, client, owner):
        self.client, self.owner = client, owner
        self.paula, self.otto = member(owner), member(owner)
        self.open = group(owner, "open", admin=self.paula, member=self.otto)
        self.secret = group(owner, "private", admin=self.paula)
        self.made = {m: new_key(client, m, RIGHTS) for m in (self.paula, self.otto)}

    def call(self, name: str, status: int = 200, who: UUID | None = None, key: str | None = None, head=None, **data):
        r = self.client.post(f"{BASE}/{name}", content=json.dumps(data, default=str), headers={
            "Authorization": f"Bearer {key or self.made[who or self.paula][1]}", "Content-Type": "application/json",
            **(head or {})})
        assert r.status_code == status, r.text
        return r.json()

    def twice(self, name: str, **data) -> tuple[dict, dict]:
        first = self.call(name, **data)
        assert first["done"] is False and first["id"] is None and first["event_id"] is None
        return first["preview"], self.call(name, confirm=first["confirm"], **data)

    def event(self, days: float = 5, groups=None, **data) -> tuple[UUID, list[UUID]]:
        at = (datetime.now(TZ) + timedelta(days=days)).replace(hour=18, minute=0, second=0, microsecond=0, tzinfo=None)
        out = self.twice("create_event", **{"title": "Probe", "start_at": at.isoformat(), "duration_min": 60,
                                            "group_ids": groups or [self.open], **data})[1]
        e = UUID(out["event_id"])
        return e, [r[0] for r in q(self.owner, "SELECT id FROM occurrence WHERE event_id = :e ORDER BY start_at", e=e)]

    def counts(self) -> list[int]:
        """Alles, was eine Vorschau nicht anlegen darf"""
        return [q(self.owner, sql, m=self.paula)[0][0] for sql in (
            "SELECT count(*) FROM event WHERE created_by = :m",
            "SELECT count(*) FROM news_post WHERE author_id = :m",
            "SELECT count(*) FROM news_post WHERE author_id = :m AND published",
            "SELECT count(*) FROM occurrence o JOIN event e ON e.id = o.event_id WHERE e.created_by = :m "
            "AND (o.cancelled_at IS NOT NULL OR o.modified)",
            "SELECT count(*) FROM domain_event WHERE actor_id = :m",
            "SELECT count(*) FROM audit_log WHERE actor_id = :m AND action = 'personal.change'",
            "SELECT count(*) FROM command_log WHERE member_id = :m")]


@pytest.fixture
def w(client, owner) -> World:
    return World(client, owner)


def soon(days: float = 5) -> str:
    return (datetime.now(TZ) + timedelta(days=days)).replace(tzinfo=None, microsecond=0).isoformat()


# ---------------------------------------------------------------- Vorschau und Code


def test_a_preview_changes_nothing(w, owner):
    _, (o,) = w.event()
    w.call("respond_to_event", who=w.otto, id=o, answer="going")
    draft = w.call("create_news_draft", title="Neues", body="Text", group_ids=[w.open])["id"]
    before = w.counts()
    p = w.call("create_event", title="Fest", start_at=soon(), duration_min=30, group_ids=[w.open])["preview"]
    assert (p["events"], p["people"], p["content"]["title"]) == (1, 2, "Fest") and "2 Personen" in p["summary"]
    p = w.call("cancel_occurrence", id=o, reason="Halle zu")["preview"]
    assert p["people"] == 1 and "für 1 Person ab" in p["summary"] and "Probe" not in p["summary"]
    p = w.call("update_event", id=o, title="Neu", duration_min=90)["preview"]
    assert p["content"]["title"] == "Probe" and p["changes"] == ["duration_min", "title"]
    p = w.call("publish_news", id=draft)["preview"]
    assert p["people"] == 1 and p["content"] == {"title": "Neues", "text": "Text"}  # ohne die verfassende Person
    assert w.counts() == before
    english = w.call("cancel_occurrence", id=o, reason="x", head={"Accept-Language": "en"})
    assert "Cancels" in english["preview"]["summary"]


def test_the_code_works_once(w, owner):
    _, (o,) = w.event()
    data = {"id": o, "reason": "Halle zu"}
    code = w.call("cancel_occurrence", **data)["confirm"]
    assert not q(owner, "SELECT 1 FROM personal_change WHERE code_hash = :c", c=code)
    out = w.call("cancel_occurrence", confirm=code, **data)
    assert out["done"] is True and UUID(out["id"]) == o
    assert q(owner, "SELECT cancel_reason FROM occurrence WHERE id = :o", o=o) == [("Halle zu",)]
    assert w.call("cancel_occurrence", 409, confirm=code, **data)["code"] == "confirmation_used"
    assert w.call("cancel_occurrence", 409, **data)["code"] == "occurrence_cancelled"
    assert len(q(owner, "SELECT 1 FROM domain_event WHERE aggregate_id = :o AND type = 'OccurrenceCancelled'",
                 o=o)) == 1


def test_the_code_at_the_same_time_runs_once(w, owner):
    data = {"title": "Parallel", "start_at": soon(), "duration_min": 30, "group_ids": [w.open]}
    body = json.dumps({**data, "confirm": w.call("create_event", **data)["confirm"]}, default=str)
    head = {"Authorization": f"Bearer {w.made[w.paula][1]}", "Content-Type": "application/json"}
    with ThreadPoolExecutor(6) as pool:
        got = list(pool.map(lambda _: w.client.post(f"{BASE}/create_event", content=body, headers=head).status_code,
                            range(6)))
    assert sorted(got) == [200] + [409] * 5
    assert len(q(owner, "SELECT 1 FROM event WHERE created_by = :m", m=w.paula)) == 1


def test_the_code_fits_only_this_input_key_and_function(w):
    _, (o,) = w.event()
    code = w.call("cancel_occurrence", id=o, reason="Halle zu")["confirm"]
    other = new_key(w.client, w.paula, RIGHTS, name="Zweiter")[1]
    for change in ({"reason": "Wetter"}, {"key": other}, {"confirm": "falsch"}):
        got = w.call("cancel_occurrence", 409, **{"id": o, "reason": "Halle zu", "confirm": code, **change})
        assert got["code"] == "confirmation_invalid", change
    assert w.call("update_event", 409, id=o, title="x", confirm=code)["code"] == "confirmation_invalid"
    w.call("cancel_occurrence", id=o, reason="Halle zu", confirm=code)  # die Fehlversuche verbrauchen ihn nicht


def test_the_code_expires_after_five_minutes(w, owner):
    _, (o,) = w.event()
    first = w.call("cancel_occurrence", id=o, reason="Halle zu")
    until = datetime.fromisoformat(first["confirm_until"])
    assert until.utcoffset() == datetime.now(TZ).utcoffset()  # Europe/Berlin wie alle Zeiten hier, nicht Weltzeit
    left = until - datetime.now(UTC)
    assert timedelta(minutes=4) < left <= timedelta(minutes=5)
    update(owner, "UPDATE personal_change SET expires_at = now() WHERE member_id = :m AND used_at IS NULL", m=w.paula)
    got = w.call("cancel_occurrence", 409, id=o, reason="Halle zu", confirm=first["confirm"])
    assert got["code"] == "confirmation_invalid"


def test_the_code_ends_when_things_changed(w, owner):
    _, (o,) = w.event()
    draft = w.call("create_news_draft", title="Neues", body="harmlos", group_ids=[w.open])["id"]
    move, post = (w.call("update_event", id=o, title="Neu")["confirm"], w.call("publish_news", id=draft)["confirm"])
    update(owner, "UPDATE occurrence SET updated_at = now() WHERE id = :o", o=o)
    update(owner, "UPDATE news_post SET body = 'anders', updated_at = now() WHERE id = :n", n=draft)
    assert w.call("update_event", 409, id=o, title="Neu", confirm=move)["code"] == "confirmation_invalid"
    assert w.call("publish_news", 409, id=draft, confirm=post)["code"] == "confirmation_invalid"


# ---------------------------------------------------------------- Ein Schlüssel, eine Änderung


def test_the_same_request_id_changes_once(w, owner):
    draft = {"title": "Neues", "group_ids": [w.open], "request_id": "lauf-0001"}
    first = w.call("create_news_draft", **draft)
    assert w.call("create_news_draft", **draft) == first
    assert w.counts()[1] == 1
    assert w.call("create_news_draft", 409, **{**draft, "title": "Anderes"})["code"] == "idempotency_conflict"
    w.call("create_news_draft", who=w.otto, status=403, **draft)  # der Wert gilt je Person
    w.call("create_news_draft", **{**draft, "request_id": "lauf-0002"})
    assert w.counts()[1] == 2
    assert len(q(owner, "SELECT 1 FROM audit_log WHERE actor_id = :m AND action = 'personal.change'", m=w.paula)) == 2


def test_an_old_answer_does_not_come_back(w, owner):
    """Wiederholt ein Programm eine alte Anfrage, bleibt die neuere Antwort"""
    _, (o,) = w.event()
    w.call("respond_to_event", id=o, answer="going", request_id="lauf-0001")
    w.call("respond_to_event", id=o, answer="declined")
    assert w.call("respond_to_event", id=o, answer="going", request_id="lauf-0001")["answer"] == "going"
    assert q(owner, "SELECT status FROM commitment WHERE occurrence_id = :o AND member_id = :m", o=o,
             m=w.paula) == [("declined",)]


# ---------------------------------------------------------------- Herkunft, Grenze, Recht


def test_event_and_audit_name_the_key(w, owner):
    _, (o,) = w.event()
    w.call("respond_to_event", id=o, answer="going", request_id="lauf-0001")
    w.call("respond_to_event", id=o, answer="going", request_id="lauf-0001")
    via = {"kind": "key", "id": str(w.made[w.paula][0]), "name": "Skript"}
    assert {json.dumps(r[0], sort_keys=True) for r in q(
        owner, "SELECT payload->'via' FROM domain_event WHERE actor_id = :m AND type <> 'PersonalKeyCreated'",
        m=w.paula)} == {json.dumps(via, sort_keys=True)}
    rows = q(owner, """SELECT target_type, target_id, after FROM audit_log
                       WHERE actor_id = :m AND action = 'personal.change' ORDER BY at""", m=w.paula)
    assert [(r[0], r[2]) for r in rows] == [("event", {"operation": "create_event", "via": via}),
                                            ("occurrence", {"operation": "respond_to_event", "via": via})]
    # aus der App: kein Hinweis und kein Eintrag
    r = w.client.post("/api/v1/commands/commitment.set", json={"occurrence_id": str(o), "status": "maybe"},
                      headers={"Authorization": f"Bearer {token_for(w.otto)}", "Idempotency-Key": str(uuid7())})
    assert r.status_code == 202
    assert q(owner, "SELECT payload ? 'via' FROM domain_event WHERE actor_id = :m AND aggregate_id = :o "
                    "LIMIT 1", m=w.otto, o=o) == [(False,)]
    assert not q(owner, "SELECT 1 FROM audit_log WHERE actor_id = :m AND action = 'personal.change'", m=w.otto)


def test_thirty_changes_an_hour_over_all_keys(w, owner):
    _, (o,) = w.event()  # die erste Änderung
    with owner.begin() as c:
        for _ in range(PER_HOUR - 2):
            c.execute(text("""INSERT INTO personal_change (id, member_id, credential_id, operation, input_hash, used_at)
                              VALUES (:i, :m, :k, 'respond_to_event', 'x', now() - interval '20 minutes')"""),
                      {"i": uuid7(), "m": w.paula, "k": w.made[w.paula][0]})
    data = {"id": o, "answer": "going", "request_id": "lauf-0030"}
    w.call("respond_to_event", **data)
    other = new_key(w.client, w.paula, RIGHTS, name="Zweiter")[1]
    r = w.client.post(f"{BASE}/respond_to_event", json={"id": str(o), "answer": "maybe"},
                      headers={"Authorization": f"Bearer {other}"})
    assert (r.status_code, r.json()["code"]) == (429, "change_limit")
    assert 39 * 60 < int(r.headers["retry-after"]) <= 40 * 60 + 1
    w.call("respond_to_event", **data)  # Wiederholung und Vorschau zählen nicht
    first = w.call("cancel_occurrence", id=o, reason="x")
    assert w.call("cancel_occurrence", 429, id=o, reason="x", confirm=first["confirm"])["code"] == "change_limit"
    w.call("respond_to_event", who=w.otto, id=o, answer="going")
    update(owner, "UPDATE personal_change SET used_at = now() - interval '61 minutes' WHERE member_id = :m "
                  "AND input_hash = 'x'", m=w.paula)
    w.call("cancel_occurrence", id=o, reason="x", confirm=first["confirm"])  # der Code ging nicht verloren


def test_sixty_previews_an_hour_over_all_keys(w, owner):
    _, (o,) = w.event()  # die erste Vorschau
    with owner.begin() as c:
        for _ in range(PREVIEWS_PER_HOUR - 2):
            c.execute(text("""INSERT INTO personal_change (id, member_id, credential_id, operation, input_hash,
                                                           code_hash, created_at, expires_at)
                              VALUES (:i, :m, :k, 'cancel_occurrence', 'x', :h, now() - interval '20 minutes',
                                      now() - interval '15 minutes')"""),
                      {"i": uuid7(), "m": w.paula, "k": w.made[w.paula][0], "h": str(uuid7())})
    last = w.call("cancel_occurrence", id=o, reason="x")
    other = new_key(w.client, w.paula, RIGHTS, name="Zweiter")[1]
    r = w.client.post(f"{BASE}/cancel_occurrence", json={"id": str(o), "reason": "x"},
                      headers={"Authorization": f"Bearer {other}"})
    assert (r.status_code, r.json()["code"]) == (429, "preview_limit")
    assert 39 * 60 < int(r.headers["retry-after"]) <= 40 * 60 + 1
    w.call("respond_to_event", id=o, answer="going")  # die beiden Grenzen zählen getrennt
    w.call("cancel_occurrence", who=w.otto, status=403, id=o, reason="x")  # eigene Grenze je Person
    update(owner, "UPDATE personal_change SET created_at = now() - interval '61 minutes' WHERE member_id = :m "
                  "AND input_hash = 'x'", m=w.paula)
    w.call("cancel_occurrence", id=o, reason="y")
    assert last["confirm"]


def test_unused_previews_go_after_a_day(w, owner):
    _, (o,) = w.event()  # bestätigt
    w.call("cancel_occurrence", id=o, reason="x")  # nie bestätigt
    rows = "SELECT used_at IS NOT NULL FROM personal_change WHERE member_id = :m ORDER BY 1"
    for age, left in (("23 hours", [(False,), (True,)]), ("25 hours", [(True,)])):
        update(owner, f"UPDATE personal_change SET created_at = now() - interval '{age}' WHERE member_id = :m",
               m=w.paula)
        with owner.begin() as c:
            lifecycle.retention(c, datetime.now(UTC))
        assert q(owner, rows, m=w.paula) == left, age


def test_rights_of_the_person_apply(w):
    """Otto darf in der Gruppe nichts anlegen und Paulas Termin nicht ändern; das sagt schon die Vorschau."""
    _, (o,) = w.event()
    for name, data in (("create_event", {"title": "x", "start_at": soon(), "duration_min": 30, "group_ids": [w.open]}),
                       ("update_event", {"id": o, "title": "x"}), ("cancel_occurrence", {"id": o, "reason": "x"}),
                       ("create_news_draft", {"title": "x", "group_ids": [w.open]})):
        assert w.call(name, 403, who=w.otto, **data)["code"] == "forbidden", name
    w.call("create_event", 403, title="x", start_at=soon(), duration_min=30)  # an den Verein


def test_publishing_needs_its_own_right_and_is_never_important(w, owner):
    draft = w.call("create_news_draft", title="Neues", group_ids=[w.open])["id"]
    only_write = new_key(w.client, w.paula, ("read", "write"))[1]
    got = w.call("publish_news", 403, key=only_write, id=draft)
    assert (got["code"], got["right"]) == ("missing_right", "publish")
    w.call("create_news_draft", 422, title="x", group_ids=[w.open], important=True)
    code = w.call("publish_news", id=draft)["confirm"]
    update(owner, "UPDATE news_post SET important = true WHERE id = :n", n=draft)
    for more in ({}, {"confirm": code}):
        assert w.call("publish_news", 403, id=draft, **more)["code"] == "important_in_app"
    update(owner, "UPDATE news_post SET important = false WHERE id = :n", n=draft)
    out = w.call("publish_news", id=draft, confirm=code)
    assert out["done"] and out["id"] == draft
    assert q(owner, "SELECT published, important FROM news_post WHERE id = :n", n=draft) == [(True, False)]
    assert w.call("publish_news", 409, id=draft)["code"] == "already_published"


def test_a_muted_person_writes_no_news(w, owner):
    draft = w.call("create_news_draft", title="Neues", group_ids=[w.open])["id"]
    update(owner, """INSERT INTO member_sanction (id, member_id, kind, reason, created_by, until)
                     VALUES (:i, :m, 'mute', 'Ton', :a, now() + interval '9 days')""", i=uuid7(), m=w.paula, a=ADA)
    assert w.call("create_news_draft", 403, title="x", group_ids=[w.open])["code"] == \
        w.call("publish_news", 403, id=draft)["code"]


def test_news_module_off(w, owner):
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0][0]
    try:
        set_modules(owner, {**before, "news": False})
        for name, data in (("create_news_draft", {"title": "x"}), ("publish_news", {"id": uuid7()})):
            assert w.call(name, 403, **data)["code"] == "module_disabled"
    finally:
        set_modules(owner, before)


# ---------------------------------------------------------------- Was die Funktionen ändern


def test_answering_keeps_comment_and_guests(w, owner):
    _, (o,) = w.event()
    head = {"Authorization": f"Bearer {token_for(w.otto)}", "Idempotency-Key": str(uuid7())}
    update(owner, "UPDATE event SET allow_guests = true WHERE created_by = :m", m=w.paula)
    r = w.client.post("/api/v1/commands/commitment.set", headers=head, json={
        "occurrence_id": str(o), "status": "going", "comment": "bringe Kuchen", "guests": [{"name": "Gast"}]})
    assert r.status_code == 202, r.text
    assert w.call("respond_to_event", who=w.otto, id=o, answer="going") == {"answer": "going", "waitlist_pos": None}
    assert q(owner, "SELECT count(*) FROM commitment_guest WHERE occurrence_id = :o", o=o) == [(1,)]
    w.call("respond_to_event", who=w.otto, id=o, answer="maybe")
    assert q(owner, "SELECT status, comment FROM commitment WHERE occurrence_id = :o", o=o) == [
        ("maybe", "bringe Kuchen")]


def test_a_full_event_answers_with_the_waitlist(w):
    _, (o,) = w.event(capacity=1)
    assert w.call("respond_to_event", id=o, answer="going")["answer"] == "going"
    assert w.call("respond_to_event", who=w.otto, id=o, answer="going") == {"answer": "waitlist", "waitlist_pos": 1}


def test_private_targets_answer_like_unknown_ones(w, owner):
    e, (o,) = w.event()
    draft = w.call("create_news_draft", title="Neues", group_ids=[w.open])["id"]
    update(owner, "UPDATE event_rudel SET rudel_id = :g WHERE event_id = :e", g=w.secret, e=e)
    update(owner, "UPDATE news_post_rudel SET rudel_id = :g WHERE news_post_id = :n", g=w.secret, n=draft)
    for name, private, data in (
            ("respond_to_event", {"id": o}, {"answer": "going"}), ("update_event", {"id": o}, {"title": "x"}),
            ("cancel_occurrence", {"id": o}, {"reason": "x"}), ("publish_news", {"id": draft}, {}),
            ("create_event", {"group_ids": [w.open, w.secret]}, {"title": "x", "start_at": soon(), "duration_min": 5}),
            ("create_news_draft", {"group_ids": [w.secret]}, {"title": "x"})):
        unknown = {k: uuid7() if k == "id" else [uuid7()] for k in private}
        assert w.call(name, 404, **private, **data) == w.call(name, 404, **unknown, **data), name
    update(owner, "DELETE FROM news_post_rudel WHERE news_post_id = :n", n=draft)
    w.call("publish_news", 404, id=draft)  # Entwurf an Gruppen, aber ohne sichtbares Ziel
    foreign = w.call("create_news_draft", title="Neues", group_ids=[w.open])["id"]
    w.call("publish_news", 404, who=w.otto, id=foreign)


def test_times_with_and_without_offset(w, owner):
    for given, stored in (("2027-07-01T18:00", "2027-07-01T18:00:00"), ("2027-07-01T16:00:00Z", "2027-07-01T18:00:00"),
                          ("2027-01-10T18:00:00+01:00", "2027-01-10T18:00:00")):
        e, _ = w.event(start_at=given)
        assert q(owner, "SELECT local_start FROM event WHERE id = :e", e=e)[0][0].isoformat() == stored
    w.call("create_event", 422, title="x", start_at="9999-12-31T23:59:00-12:00", duration_min=5, group_ids=[w.open])


FIXED = """title, description, location, all_day, local_start, duration_min, rrule, visibility, capacity,
  min_participants, waitlist, allow_maybe, rsvp_deadline_min, allow_decline_after_deadline, participants_visibility,
  color, allow_guests, max_guests"""


def fixed(owner, e: UUID) -> dict:
    return dict(q(owner, f"SELECT {FIXED} FROM event WHERE id = :e", e=e)[0]._mapping)


def test_changing_a_series_keeps_everything_else(w, owner):
    """`event.update` ersetzt die Stammdaten: auch ein privates Ziel, Verantwortliche und die Frist müssen bleiben."""
    e, occ = w.event(days=7, rrule="FREQ=WEEKLY", description="Alt", location="Halle")
    assert len(occ) > 20
    update(owner, """UPDATE event SET rsvp_deadline_min = 0, min_participants = 3, allow_maybe = false, max_guests = 4,
                       color = '#112233', participants_visibility = 'responsible',
                       allow_decline_after_deadline = false WHERE id = :e""", e=e)
    update(owner, "INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :g)", i=uuid7(), e=e, g=w.secret)
    update(owner, "INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)", i=uuid7(), e=e,
           m=w.otto)
    times = q(owner, "SELECT id, start_at, end_at FROM occurrence WHERE event_id = :e ORDER BY id", e=e)
    before = fixed(owner, e)
    preview, out = w.twice("update_event", id=occ[3], scope="all", title="Neu", description=None)
    assert preview["events"] == len(occ) and out["event_id"] == str(e)
    assert fixed(owner, e) == {**before, "title": "Neu", "description": None}

    def links(x: UUID) -> list:
        return [sorted(r[0] for r in q(owner, f"SELECT {c} FROM {t} WHERE event_id = :e", e=x))
                for c, t in (("rudel_id", "event_rudel"), ("member_id", "event_responsible"))]

    assert links(e) == [sorted([w.open, w.secret]), [w.otto]]
    preview, out = w.twice("update_event", id=occ[5], scope="following", capacity=9)
    new = UUID(out["event_id"])
    privacy.EVENTS.append(new)
    assert new != e and preview["events"] == len(occ) - 5
    assert fixed(owner, e) == {**before, "title": "Neu", "description": None}  # die frühere Hälfte bleibt
    assert {**fixed(owner, new), "local_start": 0} == {**before, "title": "Neu", "description": None, "capacity": 9,
                                                       "local_start": 0}
    assert links(new) == links(e)
    assert q(owner, "SELECT id, start_at, end_at FROM occurrence WHERE event_id IN (:e, :n) ORDER BY id", e=e,
             n=new) == times
    assert w.call("update_event", 422, id=occ[2], scope="all", start_at=soon())["code"] == "series_time"


def test_the_preview_says_what_disappears(w, owner):
    """null schickt ein Assistent leicht aus Versehen; die Person muss es vor dem Ja lesen, auch über `/mcp`."""
    e, occ = w.event(days=7, rrule="FREQ=WEEKLY", description="Alt", location="Halle", capacity=9)
    raw = w.made[w.paula][1]

    def preview(lang: str = "de", **args) -> dict:
        args = {"id": str(occ[2]), "scope": "all", **args}
        rest = w.call("update_event", head={"Accept-Language": lang}, **args)["preview"]
        tool = mcp_call(w.client, raw, "update_event", args, **{"Accept-Language": lang})
        assert tool["structuredContent"]["preview"] == rest
        assert rest["summary"] in tool["content"][0]["text"]
        return rest

    p = preview(title="Neu", location=None)
    assert (p["removes"], p["changes"]) == (["location"], ["location", "title"])
    assert p["summary"].endswith(" und entfernt den Ort")
    assert preview("en", location=None)["summary"].endswith(" and removes the location")
    p = preview(location=None, description=None, capacity=None)
    assert p["removes"] == ["location", "description", "capacity"]
    assert p["summary"].endswith(" und entfernt den Ort, die Beschreibung und die Höchstzahl der Personen")
    p = preview(title="Neu", location="Bad")
    assert p["removes"] == [] and "entfernt" not in p["summary"]
    update(owner, "UPDATE event SET location = NULL WHERE id = :e", e=e)
    p = preview(location=None)  # war schon leer: Es verschwindet nichts
    assert p["removes"] == [] and "entfernt" not in p["summary"]
    assert fixed(owner, e)["description"] == "Alt"


def test_changing_one_event_of_a_series(w, owner):
    e, occ = w.event(days=7, rrule="FREQ=WEEKLY;COUNT=5")
    before = fixed(owner, e)
    preview, out = w.twice("update_event", id=occ[1], title="Sonderfall", start_at="2027-08-01T10:00", duration_min=30)
    assert preview["events"] == 1 and out["id"] == str(occ[1])
    assert q(owner, "SELECT title_override, start_at, end_at - start_at FROM occurrence WHERE id = :o", o=occ[1]) == [
        ("Sonderfall", datetime(2027, 8, 1, 8, tzinfo=UTC), timedelta(minutes=30))]
    assert fixed(owner, e) == before
    assert w.call("update_event", 422, id=occ[2], location=None)["code"] == "single_value"
    assert w.call("update_event", 422, id=occ[2], scope="following", title="x")["code"] == "series_count"
    w.call("update_event", 422, id=occ[2])
    w.call("update_event", 422, id=occ[2], title=None)


def test_club_defaults_apply_to_new_events(w, owner):
    e, _ = w.event()
    cfg = q(owner, "SELECT value FROM club_setting WHERE key = 'event_defaults'")
    d = cfg[0][0] if cfg else {}
    assert (fixed(owner, e)["waitlist"], fixed(owner, e)["allow_guests"], fixed(owner, e)["rsvp_deadline_min"]) == (
        d.get("waitlist") is not False, d.get("allow_guests") is True, d.get("rsvp_deadline_min") or 0)


# ---------------------------------------------------------------- Datenschutz und Rahmen


def test_export_retention_and_foreign_rows(w, owner, api_engine):
    w.call("create_news_draft", title="Geheimer Titel", group_ids=[w.open], request_id="lauf-0001")
    with owner.connect() as c:
        tx = c.begin()
        files = lifecycle.build_export(c, w.paula)
        rows = files["programme-aenderungen.json"]
        assert [(r["funktion"], r["key"], r["request_id"]) for r in rows] == [
            ("create_news_draft", "Skript", "lauf-0001")]
        assert not any("hash" in k for r in rows for k in r)
        c.execute(text("UPDATE personal_change SET created_at = now() - interval '31 days' WHERE member_id = :m"),
                  {"m": w.paula})
        lifecycle.retention(c, datetime.now(UTC))
        assert not c.execute(text("SELECT 1 FROM personal_change WHERE member_id = :m"), {"m": w.paula}).all()
        tx.rollback()
    with api_engine.connect() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(w.otto)})
        assert not c.execute(text("SELECT 1 FROM personal_change WHERE member_id = :m"), {"m": w.paula}).all()


def test_an_assistant_changes_with_the_same_rules(w, owner):
    """Über `/mcp`: Vorschau, Code, Herkunft und Grenze wie über REST; ohne das Recht gibt es das Werkzeug nicht."""
    _, (o,) = w.event()
    raw = w.made[w.paula][1]

    def tool(name: str, **args) -> dict:
        return mcp_call(w.client, raw, name, json.loads(json.dumps(args, default=str)))

    shown = tool("cancel_occurrence", id=o, reason="Halle zu")
    first = shown["structuredContent"]
    # Vorschau und Code auch im Text: Manche Assistenten lesen nur den
    said = shown["content"][0]["text"]
    assert first["confirm"] in said and first["preview"]["summary"] in said
    assert first["done"] is False and first["preview"]["events"] == 1
    assert not q(owner, "SELECT 1 FROM occurrence WHERE id = :o AND cancelled_at IS NOT NULL", o=o)
    done = tool("cancel_occurrence", id=o, reason="Halle zu", confirm=first["confirm"])
    assert done["structuredContent"]["done"] is True
    again = tool("cancel_occurrence", id=o, reason="Halle zu", confirm=first["confirm"])
    assert again["isError"] and "schon benutzt" in again["content"][0]["text"]
    assert q(owner, "SELECT payload->'via'->>'name' FROM domain_event WHERE aggregate_id = :o "
                    "AND type = 'OccurrenceCancelled'", o=o) == [("Skript",)]
    assert q(owner, "SELECT after->'via'->>'name' FROM audit_log WHERE actor_id = :m AND target_id = :o",
             m=w.paula, o=o) == [("Skript",)]
    with owner.begin() as c:
        for _ in range(PER_HOUR):
            c.execute(text("""INSERT INTO personal_change (id, member_id, credential_id, operation, input_hash, used_at)
                              VALUES (:i, :m, :k, 'respond_to_event', 'x', now())"""),
                      {"i": uuid7(), "m": w.paula, "k": w.made[w.paula][0]})
    full = tool("create_news_draft", title="x", group_ids=[w.open])
    assert full["isError"] and "30 Änderungen" in full["content"][0]["text"]
    assert set(mcp_names(w.client, raw)) == {n for n, op in OPERATIONS.items() if op.right != "people"}
    reader = new_key(w.client, w.paula)[1]
    assert not [n for n in mcp_names(w.client, reader) if OPERATIONS[n].writes]


@pytest.mark.parametrize("version", ["2025-11-25", "2026-07-28"])
def test_refusals_reach_the_assistant_as_text(w, version):
    """403, 409 und 422 als Ergebnis des Werkzeugs, mit demselben Satz wie über REST"""
    _, (o,) = w.event()
    other = new_key(w.client, w.paula, ("read", "write"), name="Ohne Veröffentlichen")[1]
    for status, key, name, args in (
            (403, w.made[w.otto][1], "cancel_occurrence", {"id": str(o), "reason": "x"}),
            (403, other, "publish_news", {"id": str(uuid7())}),
            (404, None, "respond_to_event", {"id": str(uuid7()), "answer": "going"}),
            (409, None, "cancel_occurrence", {"id": str(o), "reason": "x", "confirm": "falsch"}),
            (422, None, "update_event", {"id": str(o), "location": None})):
        want = w.call(name, status, key=key, **args)["detail"]
        got = mcp_call(w.client, key or w.made[w.paula][1], name, args, version)
        assert got["isError"] and got["content"][0]["text"] == want and want, (status, name)
        assert "structuredContent" not in got
    bad = mcp_call(w.client, w.made[w.paula][1], "respond_to_event", {"id": str(o), "answer": "vielleicht"}, version)
    assert bad["isError"] and "answer: " in bad["content"][0]["text"]


def test_reading_is_get_and_writing_is_post():
    paths = main.app.openapi()["paths"]
    for op in OPERATIONS.values():
        assert list(paths[f"{BASE}/{op.name}"]) == (["post"] if op.writes else ["get"])
        assert (op.preview is not None) == ("confirm" in op.input.model_fields)
