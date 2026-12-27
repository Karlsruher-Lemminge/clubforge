"""Lesebestätigung (F-CHAT-04 AK3 bis AK6): Namen nur zu eigenen Nachrichten, beide Schalter setzt der Server durch, und
die gemeinsame Zahl verrät nicht, warum jemand nicht bei den Namen steht."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle

from .test_chats import (  # noqa: F401
    ADA,
    BLOCKS,
    EVA,
    MIA,
    OLE,
    PIA,
    TOM,
    _cleanup,
    auth,
    channel_of,
    cmd,
    code,
    new_dm,
    new_topic,
    ok,
    one,
    rudel,
    send,
)
from .test_definer_grants import SYNC_CONFIG

PEOPLE = (ADA, TOM, MIA, PIA, OLE, EVA)


@pytest.fixture(autouse=True)
def _fresh(client, owner):
    """Alle an, ohne eigene Zeile, im Verein seit gestern."""
    def reset():
        with owner.begin() as c:
            c.execute(text("DELETE FROM read_receipt WHERE member_id = ANY(:m)"), {"m": list(PEOPLE)})
            c.execute(text("UPDATE read_receipt_start SET at = now() - interval '1 day'"))
    reset()
    yield
    if one(owner, "SELECT 1 AS x FROM club_setting WHERE key = 'read_receipts'"):
        ok(cmd(client, ADA, "config.unset", {"key": "read_receipts"}))
    reset()


def readers(client, who: UUID, mid: UUID):
    return client.get(f"/api/v1/messages/{mid}/readers", headers=auth(who))


def seen(client, who: UUID, mid: UUID) -> tuple[set[UUID] | None, int | None]:
    r = readers(client, who, mid)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store", r.text
    d = r.json()
    assert set(d) == {"enabled", "names", "others"}
    assert all(set(n) == {"id", "name"} for n in d["names"] or [])  # keine Uhrzeit
    return (None if d["names"] is None else {UUID(n["id"]) for n in d["names"]}), d["others"]


def read(client, who: UUID, conv: UUID, mid: UUID) -> None:
    ok(cmd(client, who, "conversation.mark_read", {"conversation_id": str(conv), "last_read_message_id": str(mid)}))


def switch(client, who: UUID, on: bool) -> dict:
    r = client.put("/api/v1/me/read-receipts", json={"on": on}, headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


def club(client, on: bool) -> None:
    ok(cmd(client, ADA, "config.set", {"key": "read_receipts", "value": {"enabled": on}}))


def test_names_only_for_own_messages(client, rudel):
    conv = new_topic(client, MIA, rudel, "Lesebestätigung")
    first, _ = send(client, MIA, conv, "eins")
    second, _ = send(client, MIA, conv, "zwei")
    assert seen(client, MIA, first) == (set(), 3)
    read(client, TOM, conv, first)
    read(client, OLE, conv, second)
    assert seen(client, MIA, first) == ({TOM, OLE}, 1)
    assert seen(client, MIA, second) == ({OLE}, 2)
    # weder Vereins-Admin noch Gruppen-Admin noch andere Mitlesende
    for who in (ADA, TOM, OLE):
        assert code(readers(client, who, second)) == "forbidden"
    assert readers(client, EVA, second).status_code == 404  # sieht das Thema nicht
    assert client.get(f"/api/v1/messages/{second}/readers").status_code == 401
    ok(cmd(client, MIA, "message.delete", {"id": str(second)}))
    assert readers(client, MIA, second).status_code in (403, 404)


def as_member(api_engine, who: UUID, sql: str, **p) -> list:
    """An der API vorbei, als cf_api unter RLS."""
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
        return c.execute(text(sql), p).all()


def test_database_refuses_foreign_messages(client, api_engine, rudel):
    """Auch an der API vorbei: Die Funktion prüft selbst, den Schalter anderer sieht niemand."""
    conv = new_topic(client, MIA, rudel, "RLS")
    mid, _ = send(client, MIA, conv)
    read(client, OLE, conv, mid)
    switch(client, OLE, False)
    switch(client, OLE, True)
    assert as_member(api_engine, ADA, "SELECT cf_message_readers(:m)", m=mid) == []
    assert as_member(api_engine, ADA, "SELECT * FROM read_receipt WHERE member_id = :o", o=OLE) == []
    assert len(as_member(api_engine, OLE, "SELECT * FROM read_receipt")) == 1
    new, _ = send(client, MIA, conv)
    read(client, OLE, conv, new)
    assert [r[0] for r in as_member(api_engine, MIA, "SELECT cf_message_readers(:m)", m=new)] == [OLE]


def test_sync_never_carries_the_read_state_of_others():
    queries = [q for q in SYNC_CONFIG.read_text().splitlines() if "last_read" in q and not q.lstrip().startswith("#")]
    assert queries and all("WHERE member_id = auth.user_id() AND" in q for q in queries)
    assert "read_receipt" not in SYNC_CONFIG.read_text()


def test_personal_switch_works_both_ways(client, rudel):
    conv = new_topic(client, MIA, rudel, "Schalter")
    mid, _ = send(client, MIA, conv)
    for who in (TOM, OLE):
        read(client, who, conv, mid)
    assert switch(client, OLE, False) == {"club": True, "on": False}
    # gelesen, aber ausgeschaltet: dieselbe Zahl wie bei Ada, die nicht gelesen hat
    assert seen(client, MIA, mid) == ({TOM}, 2)
    own, _ = send(client, OLE, conv, "von Ole")
    read(client, MIA, conv, own)
    r = readers(client, OLE, own).json()
    assert r == {"enabled": False, "names": None, "others": None}
    # Wieder an: nicht rückwirkend, in keiner Richtung
    switch(client, OLE, True)
    assert seen(client, MIA, mid) == ({TOM}, 2)
    assert readers(client, OLE, own).json() == {"enabled": True, "names": None, "others": None}
    new, _ = send(client, OLE, conv, "neu")
    read(client, MIA, conv, new)
    assert seen(client, OLE, new) == ({MIA}, 2)


def test_switching_on_twice_keeps_the_start(client, owner, rudel):
    switch(client, OLE, False)
    switch(client, OLE, True)
    since = one(owner, "SELECT since FROM read_receipt WHERE member_id = :m", m=OLE).since
    switch(client, OLE, True)
    assert one(owner, "SELECT since FROM read_receipt WHERE member_id = :m", m=OLE).since == since
    switch(client, MIA, True)  # war nie aus: keine Zeile, kein neuer Anfang
    assert one(owner, "SELECT 1 AS x FROM read_receipt WHERE member_id = :m", m=MIA) is None


def test_club_switch_and_restart(client, rudel):
    conv = new_topic(client, MIA, rudel, "Verein")
    mid, _ = send(client, MIA, conv)
    read(client, TOM, conv, mid)
    club(client, False)
    assert readers(client, MIA, mid).json() == {"enabled": False, "names": None, "others": None}
    assert client.get("/api/v1/me/read-receipts", headers=auth(MIA)).json() == {"club": False, "on": True}
    # Beim Wiedereinschalten beginnt es neu, auch über `config.unset`
    club(client, True)
    assert seen(client, MIA, mid) == (None, None)
    later, _ = send(client, MIA, conv)
    read(client, TOM, conv, later)
    assert seen(client, MIA, later) == ({TOM}, 2)
    club(client, False)
    ok(cmd(client, ADA, "config.unset", {"key": "read_receipts"}))
    assert seen(client, MIA, later) == (None, None)
    assert code(cmd(client, TOM, "config.set", {"key": "read_receipts", "value": {"enabled": False}})) == "forbidden"


def test_messages_from_before_the_update_stay_silent(client, owner, rudel):
    conv = new_topic(client, MIA, rudel, "Alt")
    mid, _ = send(client, MIA, conv)
    read(client, TOM, conv, mid)
    with owner.begin() as c:
        c.execute(text("UPDATE read_receipt_start SET at = now()"))
    assert seen(client, MIA, mid) == (None, None)


def test_blocks_count_only_as_others(client, rudel):
    """Weder die blockierende noch die blockierte Person erfährt etwas; die Zahl bleibt dieselbe."""
    conv = new_topic(client, MIA, rudel, "Blockiert")
    mid, _ = send(client, MIA, conv)
    read(client, TOM, conv, mid)
    assert seen(client, MIA, mid) == ({TOM}, 2)
    BLOCKS.append((TOM, MIA))
    ok(cmd(client, TOM, "member.block", {"member_id": str(MIA)}))
    try:
        assert seen(client, MIA, mid) == (set(), 3)
        own, _ = send(client, TOM, conv)
        read(client, MIA, conv, own)
        assert seen(client, TOM, own) == (set(), 3)
    finally:
        ok(cmd(client, TOM, "member.unblock", {"member_id": str(MIA)}))


def test_left_blocked_and_unlisted_people(client, owner, rudel):
    conv = new_topic(client, MIA, rudel, "Weg")
    mid, _ = send(client, MIA, conv)
    for who in (TOM, OLE):
        read(client, who, conv, mid)

    def change(sql: str) -> None:
        with owner.begin() as c:
            c.execute(text(sql), {"m": OLE})
    try:
        change("UPDATE member SET app_blocked_at = now() WHERE id = :m")
        assert seen(client, MIA, mid) == ({TOM}, 2)  # Sperre nicht erkennbar
        change("UPDATE member SET app_blocked_at = NULL, status = 'inactive' WHERE id = :m")
        assert seen(client, MIA, mid) == ({TOM}, 1)
    finally:
        change("UPDATE member SET app_blocked_at = NULL, status = 'active' WHERE id = :m")
    # aus der Gruppe ausgetreten
    ok(cmd(client, ADA, "rudel.remove_member", {"rudel_id": str(rudel), "member_id": str(OLE)}))
    try:
        assert seen(client, MIA, mid) == ({TOM}, 1)
    finally:
        ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rudel), "member_id": str(OLE)}))


def test_direct_messages(client):
    pair, r = new_dm(client, MIA, [TOM])
    ok(r)
    mid, _ = send(client, MIA, pair)
    assert seen(client, MIA, mid) == (set(), 1)
    read(client, TOM, pair, mid)
    assert seen(client, MIA, mid) == ({TOM}, 0)
    # Gruppen-DM: Wer später dazukommt, hat die Nachricht nie bekommen und zählt nicht mit
    group, r = new_dm(client, MIA, [TOM, OLE], "Zu dritt")
    ok(r)
    mid, _ = send(client, MIA, group)
    ok(cmd(client, MIA, "conversation.add_participants", {"conversation_id": str(group), "member_ids": [str(PIA)]}))
    assert seen(client, MIA, mid) == (set(), 2)


def test_export_and_anonymization_know_the_switch(client, owner):
    switch(client, OLE, False)
    with owner.connect() as c:
        assert lifecycle.build_export(c, OLE)["einstellungen.json"]["lesebestaetigung"][0]["enabled"] is False
    assert "read_receipt" in str(lifecycle.OWN_ROWS)
