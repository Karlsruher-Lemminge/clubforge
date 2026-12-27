"""Mitglieder erst nach der ersten Anmeldung zeigen (Migration 0047, Vereinseinstellung `members`).

Eigens angelegte Personen ohne Anmeldung; die Einstellung wird je Test gesetzt und wieder entfernt.
"""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import club_config, delivery, digest, webhooks
from clubforge.auth import create_session
from clubforge.authz import Dataset, Visibility
from clubforge.chats import dm_id
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, POWERSYNC, token_for
from .replication import wait_replicated
from .syncclient import initial_sync

ADA, MIA, TOM = PERSONAS["ada"], PERSONAS["mia"], PERSONAS["tom"]
SCHWIMMEN = stable("rudel", "schwimmen")
MEMBERS: list[UUID] = []


def set_members(owner, **value) -> None:
    with owner.begin() as c:
        if value:
            c.execute(text("""INSERT INTO club_setting (id, key, value) VALUES (:id, 'members', CAST(:v AS jsonb))
                              ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()"""),
                      {"id": club_config.setting_id("members"), "v": json.dumps(value)})
        else:
            c.execute(text("DELETE FROM club_setting WHERE key = 'members'"))


@pytest.fixture(autouse=True)
def _restore(owner):
    yield
    set_members(owner)
    with owner.begin() as c:
        if MEMBERS:
            c.execute(text("DELETE FROM rudel_membership WHERE member_id = ANY(:m)"), {"m": MEMBERS})
            c.execute(text("DELETE FROM session WHERE member_id = ANY(:m)"), {"m": MEMBERS})
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = ANY(:m)"), {"m": MEMBERS})


def newcomer(owner, tag: str) -> UUID:
    """Aktives Mitglied der Gruppe Schwimmen, das sich nie angemeldet hat."""
    mid = uuid7()
    MEMBERS.append(mid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status, joined_year,
                                              external_id, avatar_color)
                          VALUES (:id, :d, 'Nina', 'Neu', :e, 'active', 2026, :x, '#345678')"""),
                  {"id": mid, "d": f"Nina {tag}", "e": f"pytest.neu.{str(mid)[-8:]}@example.net", "x": f"PY-{mid}"})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'member')"),
                  {"i": stable("rudel_membership", SCHWIMMEN, mid), "r": SCHWIMMEN, "m": mid})
    return mid


def state(owner, mid: UUID) -> SimpleNamespace:
    with owner.connect() as c:
        return SimpleNamespace(
            listed=c.execute(text("SELECT listed FROM member WHERE id = :m"), {"m": mid}).scalar_one(),
            public=c.execute(text("SELECT count(*) FROM sync_member_public WHERE id = :m"), {"m": mid}).scalar_one(),
            ml=c.execute(text("SELECT member_listed FROM rudel_membership WHERE member_id = :m AND rudel_id = :r"),
                         {"m": mid, "r": SCHWIMMEN}).scalar_one(),
            count=c.execute(text("SELECT member_count FROM rudel WHERE id = :r"), {"r": SCHWIMMEN}).scalar_one(),
            real=c.execute(text("SELECT count(*) FROM rudel_membership WHERE rudel_id = :r AND member_listed"),
                           {"r": SCHWIMMEN}).scalar_one())


def test_listed_follows_setting_and_first_login(owner):
    mid = newcomer(owner, "a")
    s = state(owner, mid)
    assert s.listed and s.public == 1 and s.ml and s.count == s.real  # Einstellung aus: sichtbar wie bisher
    set_members(owner, hidden_until_login=True)
    s = state(owner, mid)
    assert not s.listed and s.public == 0 and not s.ml and s.count == s.real
    create_session(mid, "web")  # erste Anmeldung
    s = state(owner, mid)
    assert s.listed and s.public == 1 and s.ml and s.count == s.real
    with owner.connect() as c:
        first = c.execute(text("SELECT first_login_at FROM member WHERE id = :m"), {"m": mid}).scalar_one()
    create_session(mid, "web")
    with owner.connect() as c:  # nur der erste Zeitpunkt zählt
        assert c.execute(text("SELECT first_login_at FROM member WHERE id = :m"), {"m": mid}).scalar_one() == first


def test_webhooks_name_nobody_before_the_first_login(owner):
    """`MemberListed` erst, wenn auch die Mitgliederliste die Person zeigt; beschränkte Konten nur ihre Gruppe"""
    def events(mid: UUID) -> list:
        with owner.connect() as c:
            return c.execute(text("""SELECT id, type, aggregate_id, payload FROM domain_event WHERE aggregate_id = :m
                                       AND type IN ('MemberListed', 'MemberUnlisted') ORDER BY seq"""),
                             {"m": mid}).all()

    def data(ev, rudel: UUID | None = None):
        with owner.connect() as c:
            acc = webhooks.Account(uuid7(), ["members:read"], rudel)
            return webhooks.ACCOUNT_CATALOG[ev.type].build(c, ev, acc)

    set_members(owner, hidden_until_login=True)
    mid = newcomer(owner, "hook")
    assert events(mid) == []
    create_session(mid, "web")
    create_session(mid, "web")
    (listed,) = events(mid)
    assert listed.type == "MemberListed" and listed.id.version == 7
    age = datetime.now(UTC).timestamp() - (listed.id.int >> 80) / 1000
    assert -5 < age < 60  # die Aufbewahrung liest die Zeit aus der ID
    assert data(listed) == data(listed, SCHWIMMEN) == {"member_id": mid}
    with owner.connect() as c:
        other = c.execute(text("""SELECT id FROM rudel r WHERE visibility <> 'private' AND NOT EXISTS (
                                    SELECT 1 FROM rudel_membership WHERE rudel_id = r.id AND member_id = :m)
                                  LIMIT 1"""), {"m": mid}).scalar_one()
    assert data(listed, other) is None
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": mid})
    assert [e.type for e in events(mid)] == ["MemberListed", "MemberUnlisted"]
    assert data(listed) is None  # inzwischen ausgetreten
    assert data(events(mid)[1]) == {"member_id": mid}


def test_new_membership_of_hidden_member_does_not_count(owner):
    set_members(owner, hidden_until_login=True)
    mid = newcomer(owner, "b")
    s = state(owner, mid)
    assert not s.ml and s.count == s.real


def _cmd(client, who: UUID, name: str, payload: dict):
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(uuid7())})


def test_hidden_member_cannot_be_chosen(owner, client):
    mid = newcomer(owner, "c")
    set_members(owner, hidden_until_login=True)
    r = _cmd(client, MIA, "conversation.create_dm", {"id": str(dm_id(MIA, mid)), "member_ids": [str(mid)]})
    assert r.status_code == 404, r.text
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE member_id = :m"), {"m": mid})
    r = _cmd(client, ADA, "rudel.add_member", {"rudel_id": str(stable("rudel", "kasse")), "member_id": str(mid)})
    assert r.status_code == 404, r.text
    set_members(owner)  # ohne Einstellung wieder wählbar
    r = _cmd(client, ADA, "rudel.add_member", {"rudel_id": str(stable("rudel", "kasse")), "member_id": str(mid)})
    assert r.status_code == 202, r.text


def test_club_admin_adds_hidden_member_and_list_knows_it(owner, client):
    """Vereins-Admins ordnen auch Personen zu, die sich noch nie angemeldet haben; „Ohne Gruppe“ stimmt danach, obwohl
    die API die Mitgliedschaft unter RLS nicht sieht. Gruppen-Admins können es nicht."""
    mid = newcomer(owner, "sammel")
    set_members(owner, hidden_until_login=True)
    kasse = stable("rudel", "kasse")
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE member_id = :m"), {"m": mid})
        name = c.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": mid}).scalar_one()
        admin = c.execute(text("""SELECT x.rudel_id, x.member_id FROM rudel_membership x
                                    JOIN member m ON m.id = x.member_id JOIN rudel r ON r.id = x.rudel_id
                                  WHERE x.role = 'admin' AND NOT m.is_club_admin AND m.listed AND r.archived_at IS NULL
                                    AND r.kind = 'normal' ORDER BY 1, 2 LIMIT 1""")).one()

    def listed(**params):
        r = client.get("/api/v1/admin/members", params={"q": name, **params},
                       headers={"Authorization": f"Bearer {token_for(ADA)}"}).json()
        return [m for m in r["members"] if m["id"] == str(mid)], r["counts"]

    rows, before = listed(ungrouped=True)
    assert len(rows) == 1 and not rows[0]["grouped"] and before["all"] >= before["ungrouped"] >= 1
    r = _cmd(client, admin.member_id, "rudel.add_members", {"rudel_id": str(admin.rudel_id), "member_ids": [str(mid)]})
    assert r.status_code == 202 and r.json()["result"] == {"added": 0, "already": 0, "skipped": 1}, r.text
    r = _cmd(client, ADA, "rudel.add_members", {"rudel_id": str(kasse), "member_ids": [str(mid)]})
    assert r.status_code == 202 and r.json()["result"]["added"] == 1, r.text
    rows, after = listed(ungrouped=True)
    assert rows == [] and after["ungrouped"] == before["ungrouped"] - 1
    rows, _ = listed(never=True)
    assert rows[0]["grouped"]


def test_rls_and_sync_match_authz_with_hidden_member(owner, api_engine):
    """Contract-Test mit eingeschalteter Einstellung: die verborgene Person fehlt bei anderen in Verzeichnis,
    Projektionen und Mitgliedschaften, sieht aber ihre eigene Mitgliedschaft."""
    mid = newcomer(owner, "d")
    set_members(owner, hidden_until_login=True)
    with owner.connect() as c:
        vis = Visibility(Dataset.load(c))
    assert not vis.is_listed(mid)
    problems = []
    for m in (ADA, MIA, TOM, mid):
        expected = vis.visible(m)
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
            for t in ("rudel_membership", "sync_member_public", "sync_member_rudel_field"):
                actual = {r[0] for r in c.execute(text(f"SELECT id FROM {t}"))}
                if actual != expected[t]:
                    problems.append(f"{m} {t}: fehlt {expected[t] - actual}, zu viel {actual - expected[t]}")
    assert stable("rudel_membership", SCHWIMMEN, mid) in vis.visible(mid)["rudel_membership"]
    assert stable("rudel_membership", SCHWIMMEN, mid) not in vis.visible(MIA)["rudel_membership"]
    assert not problems, "\n".join(problems)
    wait_replicated(owner)
    # nur aus Sicht anderer: ein Token für die Person selbst wäre schon ihre erste Anmeldung (create_session)
    for m in (MIA, TOM):
        expected = {k: {str(i) for i in v} for k, v in vis.synced(m).items()}
        rows, _ = initial_sync(POWERSYNC, token_for(m))
        for t in ("member", "rudel_membership", "sync_member_public", "sync_member_rudel_field"):
            assert rows.get(t, set()) == expected[t], (m, t)
    assert mid not in vis.synced(MIA)["member"]


def test_no_mail_until_login(owner):
    mid = newcomer(owner, "e")
    with owner.begin() as c:  # wöchentliche Zusammenfassung wäre fällig
        c.execute(text("DELETE FROM notification_delivery WHERE member_id = :m"), {"m": mid})
    now = datetime.now(UTC)
    d = SimpleNamespace(member_id=mid, created_at=now, channel="mail", rule_key="event_changed", tag=None,
                        command_id=None, target_url=None, message_id=None, occurrence_id=None, notification_id=None,
                        conversation_id=None, only_if_unread=False, sent_at=None, plugin_id=None)
    with owner.connect() as c:
        assert delivery._precheck(c, d, now) != "never_logged_in"
        assert mid in digest._due(c, "weekly", "weekly:test", [mid])
    set_members(owner, no_mail_until_login=True)
    with owner.connect() as c:
        assert delivery._precheck(c, d, now) == "never_logged_in"
        assert digest._due(c, "weekly", "weekly:test", [mid]) == []
    set_members(owner, hidden_until_login=True)  # Verbergen allein hält keine Mails zurück
    with owner.connect() as c:
        assert delivery._precheck(c, d, now) != "never_logged_in"
    set_members(owner, no_mail_until_login=True)
    create_session(mid, "web")
    with owner.connect() as c:
        assert delivery._precheck(c, d, now + timedelta(seconds=1)) != "never_logged_in"


def test_notifications_skip_never_logged_in(owner):
    from clubforge.notify import _context
    mid = newcomer(owner, "f")
    with owner.connect() as c:
        assert mid in _context(c, [mid, MIA], "news_important")[0]
    set_members(owner, no_mail_until_login=True)
    with owner.connect() as c:
        active = _context(c, [mid, MIA], "news_important")[0]
    assert mid not in active and MIA in active


def test_admin_list_marks_never_logged_in(owner, client):
    mid = newcomer(owner, "g")
    set_members(owner, hidden_until_login=True)
    h = {"Authorization": f"Bearer {token_for(ADA)}"}
    r = client.get("/api/v1/admin/members", params={"q": "Nina g", "never": "true"}, headers=h)
    assert r.status_code == 200, r.text
    hit = [m for m in r.json()["members"] if m["id"] == str(mid)]
    assert hit and hit[0]["first_login_at"] is None and hit[0]["listed"] is False
    create_session(mid, "web")
    r = client.get("/api/v1/admin/members", params={"q": "Nina g", "never": "true"}, headers=h)
    assert str(mid) not in {m["id"] for m in r.json()["members"]}


def test_setting_via_command(owner, client):
    """Der Admin-Schalter schreibt über config.set; jeder Katalog-Schlüssel muss dort erlaubt sein."""
    from typing import get_args
    assert set(get_args(club_config.Key)) == set(club_config.CATALOG)
    mid = newcomer(owner, "h")
    r = _cmd(client, ADA, "config.set", {"key": "members", "value": {"hidden_until_login": True,
                                                                      "no_mail_until_login": True}})
    assert r.status_code == 202, r.text
    assert not state(owner, mid).listed
    r = _cmd(client, ADA, "config.unset", {"key": "members"})
    assert r.status_code == 202, r.text
    assert state(owner, mid).listed
