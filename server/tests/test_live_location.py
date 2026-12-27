"""Live-Standort (F-CHAT-10): wer ihn sieht, wann er endet, und dass vom Punkt nirgends etwas übrig bleibt."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle, live_location
from clubforge.chats import event_chat_id
from clubforge.ids import uuid7

from .conftest import token_for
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
    occurrence,
    ok,
    one,
    rudel,
)

SHARES: dict[tuple[UUID, UUID], str] = {}  # was das beginnende Gerät je Person und Chat bekommen hat
LAT, LON = 48.123456, 9.654321  # auf vier Stellen gerundet: 48.1235, 9.6543


@pytest.fixture(scope="module", autouse=True)
def _module(client, owner):
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'modules'")
    ok(cmd(client, ADA, "config.set", {"key": "modules", "value": (before.value if before else {})
                                       | {"live_location": True}}))
    yield
    if before is None:
        ok(cmd(client, ADA, "config.unset", {"key": "modules"}))
    else:
        ok(cmd(client, ADA, "config.set", {"key": "modules", "value": before.value}))


@pytest.fixture(autouse=True)
def _empty(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM live_location"))


@pytest.fixture(scope="module")
def dm(client) -> UUID:
    cid, r = new_dm(client, MIA, [TOM, OLE], "Ausfahrt")
    ok(r)
    return cid


def live(client, who: UUID, conv: UUID, **params):
    return client.get(f"/api/v1/conversations/{conv}/live", headers=auth(who), params=params)


def people(client, who: UUID, conv: UUID) -> dict[UUID, dict]:
    r = live(client, who, conv)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store", r.text
    return {UUID(p["id"]): p for p in r.json()["people"]}


def start(client, who: UUID, conv: UUID, **body):
    r = client.post(f"/api/v1/conversations/{conv}/live", json=body or {"minutes": 15}, headers=auth(who))
    if r.status_code == 200:
        SHARES[who, conv] = r.json()["share"]
    return r


def stop(client, who: UUID, conv: UUID):
    return client.delete(f"/api/v1/conversations/{conv}/live", headers=auth(who))


def put(client, who: UUID, lat=LAT, lon=LON, **extra):
    return client.put("/api/v1/live/point", headers=auth(who), json={
        "shares": [s for (m, _), s in SHARES.items() if m == who] or [str(uuid7())], "lat": lat, "lon": lon, **extra})


def share(client, who: UUID, conv: UUID) -> None:
    assert start(client, who, conv).status_code == 200
    assert put(client, who).status_code == 200


def rows(owner, who: UUID) -> int:
    return one(owner, "SELECT count(*) AS n FROM live_location WHERE member_id = :m", m=who).n


def sweep(owner) -> None:
    with owner.begin() as c:
        live_location.sweep(c)


def test_share_and_stop(client, owner, dm):
    assert put(client, MIA).json()["code"] == "not_sharing"
    assert start(client, MIA, dm).status_code == 200
    assert people(client, TOM, dm)[MIA]["at"] is None  # teilt schon, aber noch kein Punkt
    assert put(client, MIA, accuracy=23.4).status_code == 200
    p = people(client, TOM, dm)[MIA]
    assert (p["lat"], p["lon"], p["accuracy"]) == (48.1235, 9.6543, 20)  # gerundet
    assert set(p) == {"id", "name", "expires_at", "lat", "lon", "accuracy", "at"}
    assert people(client, MIA, dm).keys() == {MIA}
    assert stop(client, MIA, dm).status_code == 204
    assert people(client, TOM, dm) == {} and rows(owner, MIA) == 0
    assert stop(client, MIA, dm).status_code == 204  # noch einmal schadet nicht


def test_only_the_last_point(client, owner, dm):
    share(client, MIA, dm)
    assert put(client, MIA, 48.2, 9.7).status_code == 429  # zu schnell: der alte bleibt
    assert people(client, TOM, dm)[MIA]["lat"] == 48.1235
    with owner.begin() as c:
        c.execute(text("UPDATE live_location SET at = at - interval '6 seconds'"))
    assert put(client, MIA, 48.2, 9.7).status_code == 200
    assert rows(owner, MIA) == 1 and people(client, TOM, dm)[MIA]["lat"] == 48.2


@pytest.mark.parametrize("body", ['{"lat": 91, "lon": 0}', '{"lat": 0, "lon": -181}', '{"lat": NaN, "lon": 0}',
                                  '{"lat": 0, "lon": Infinity}', '{"lat": "x", "lon": 0}', '{"lat": 1}',
                                  '{"lat": 1, "lon": 1, "accuracy": -1}'])
def test_point_ranges(client, dm, body):
    start(client, MIA, dm)
    body = f'{{"shares": ["{SHARES[MIA, dm]}"], {body[1:]}'
    r = client.put("/api/v1/live/point", content=body, headers=auth(MIA) | {"Content-Type": "application/json"})
    assert r.status_code == 422
    assert people(client, TOM, dm)[MIA]["at"] is None


def test_only_the_device_that_started(client, dm):
    """Zu Hause begonnen, unterwegs neu begonnen: Der Rechner zu Hause schickt nichts mehr in die neue Freigabe."""
    start(client, MIA, dm)
    old = SHARES[MIA, dm]
    start(client, MIA, dm)
    assert put(client, MIA, shares=[old]).json()["code"] == "not_sharing"
    assert people(client, TOM, dm)[MIA]["at"] is None
    assert put(client, TOM, shares=[SHARES[MIA, dm]]).json()["code"] == "not_sharing"  # auch keine fremde
    assert put(client, MIA, shares=[]).status_code == 422
    assert put(client, MIA).status_code == 200


def test_durations(client, owner, dm):
    for body in ({"minutes": 30}, {"minutes": 15, "until_end": True}, {"until_end": False}, {"minutes": 600}):
        assert start(client, MIA, dm, **body).status_code == 422, body
    assert start(client, MIA, dm, until_end=True).json()["code"] == "event_over"  # kein Terminchat
    for minutes in (60, 480, 1440):
        assert start(client, MIA, dm, minutes=minutes).status_code == 200
        left = one(owner, "SELECT extract(epoch FROM expires_at - now()) AS s FROM live_location")
        assert minutes * 60 - 100 < left.s <= minutes * 60


def test_event_chat_until_the_end(client, owner, rudel, occurrence):
    """Auch ohne eine erste Nachricht; mehr als einen Tag gibt es nicht."""
    chat = event_chat_id(occurrence)
    assert live(client, MIA, chat, occurrence_id=str(occurrence)).json()["event_end"]
    assert start(client, EVA, chat, minutes=15, occurrence_id=str(occurrence)).status_code == 404  # sieht ihn nicht
    now = datetime.now(UTC)

    def move(end: datetime) -> None:
        with owner.begin() as c:
            c.execute(text("UPDATE occurrence SET start_at = :s, end_at = :e WHERE id = :o"),
                      {"s": now - timedelta(hours=3), "e": end, "o": occurrence})
    keep = one(owner, "SELECT start_at, end_at FROM occurrence WHERE id = :o", o=occurrence)
    try:
        move(now + timedelta(hours=2))
        r = start(client, MIA, chat, until_end=True, occurrence_id=str(occurrence))
        assert r.status_code == 200, r.text
        assert abs(datetime.fromisoformat(r.json()["expires_at"]) - now - timedelta(hours=2)) < timedelta(seconds=2)
        move(now + timedelta(hours=40))
        r = start(client, MIA, chat, until_end=True)
        assert datetime.fromisoformat(r.json()["expires_at"]) - now < timedelta(hours=24, minutes=1)
        move(now - timedelta(minutes=1))
        assert start(client, MIA, chat, until_end=True).json()["code"] == "event_over"
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE occurrence SET start_at = :s, end_at = :e WHERE id = :o"),
                      {"s": keep.start_at, "e": keep.end_at, "o": occurrence})
    assert live(client, EVA, chat).json()["people"] == []


def test_not_in_channels_and_topics(client, owner, rudel):
    for conv in (channel_of(owner, rudel), new_topic(client, MIA, rudel, "Kein Standort")):
        assert start(client, MIA, conv).status_code == 422
        assert live(client, MIA, conv).status_code == 422


def as_member(api_engine, who: UUID, sql: str, **p) -> list:
    """An der API vorbei, als cf_api unter RLS."""
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
        return c.execute(text(sql), p).all()


def test_outsiders_see_nothing(client, api_engine, dm):
    share(client, MIA, dm)
    for who in (ADA, EVA, PIA):  # auch kein Vereins-Admin
        assert live(client, who, dm).json()["people"] == []
        assert start(client, who, dm).status_code == 404
        assert as_member(api_engine, who, "SELECT * FROM cf_live_points(:c)", c=dm) == []
    assert as_member(api_engine, TOM, "SELECT * FROM live_location") == []
    assert len(as_member(api_engine, MIA, "SELECT * FROM live_location")) == 1
    assert len(as_member(api_engine, TOM, "SELECT * FROM cf_live_points(:c)", c=dm)) == 1
    assert client.get(f"/api/v1/conversations/{dm}/live").status_code == 401


def test_leaving_ends_it(client, owner):
    conv, r = new_dm(client, MIA, [TOM, OLE], "Aussteigen")
    ok(r)
    share(client, OLE, conv)
    share(client, MIA, conv)
    ok(cmd(client, OLE, "conversation.leave", {"conversation_id": str(conv)}))
    assert people(client, TOM, conv).keys() == {MIA}  # sofort weg, vor dem Worker
    assert live(client, OLE, conv).json()["people"] == []  # und sieht selbst nichts mehr
    assert put(client, OLE).json()["code"] == "not_sharing"
    assert rows(owner, OLE) == 0


def test_blocks_hide_both_ways(client, dm):
    share(client, MIA, dm)
    share(client, TOM, dm)
    BLOCKS.append((TOM, MIA))
    ok(cmd(client, TOM, "member.block", {"member_id": str(MIA)}))
    try:
        assert people(client, TOM, dm).keys() == {TOM}
        assert people(client, MIA, dm).keys() == {MIA}
        assert people(client, OLE, dm).keys() == {MIA, TOM}
    finally:
        ok(cmd(client, TOM, "member.unblock", {"member_id": str(MIA)}))


@pytest.mark.parametrize("sql", ["app_blocked_at = now()", "status = 'inactive'"])
def test_blocked_or_inactive_people_vanish(client, owner, dm, sql):
    share(client, OLE, dm)
    try:
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET {sql} WHERE id = :m"), {"m": OLE})
        assert people(client, TOM, dm) == {}
        sweep(owner)
        assert rows(owner, OLE) == 0
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL, status = 'active' WHERE id = :m"), {"m": OLE})


def test_mute_ends_it(client, owner, dm):
    share(client, OLE, dm)
    sid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, until, created_by)
                          VALUES (:i, :m, 'mute', 'Test', now() + interval '1 hour', :a)"""),
                  {"i": sid, "m": OLE, "a": ADA})
    try:
        assert start(client, OLE, dm).json()["code"] == "muted"
        assert put(client, OLE).json()["code"] == "not_sharing"
        assert rows(owner, OLE) == 0
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_sanction WHERE id = :i"), {"i": sid})


def test_expiry_hides_at_once_and_the_worker_deletes(client, owner, dm):
    share(client, MIA, dm)
    share(client, TOM, dm)
    with owner.begin() as c:
        c.execute(text("""UPDATE live_location SET started_at = now() - interval '1 hour', expires_at = now()
                          WHERE member_id = :m"""), {"m": MIA})
    assert people(client, TOM, dm).keys() == {TOM}
    sweep(owner)
    assert rows(owner, MIA) == 0 and rows(owner, TOM) == 1


def test_module_off(client, owner, dm):
    share(client, MIA, dm)
    value = one(owner, "SELECT value FROM club_setting WHERE key = 'modules'").value
    ok(cmd(client, ADA, "config.set", {"key": "modules", "value": value | {"live_location": False}}))
    try:
        for r in (live(client, TOM, dm), start(client, TOM, dm), put(client, MIA)):
            assert r.status_code == 403 and r.json()["code"] == "module_disabled"
        sweep(owner)
        assert rows(owner, MIA) == 0
        assert stop(client, MIA, dm).status_code == 204
    finally:
        ok(cmd(client, ADA, "config.set", {"key": "modules", "value": value}))


def test_off_by_default():
    from clubforge.club_config import DEFAULT_OFF

    assert "live_location" in DEFAULT_OFF


def test_logout_ends_it(client, owner, dm):
    headers = {"Authorization": f"Bearer {token_for(MIA)}"}
    share(client, MIA, dm)
    assert client.post("/api/v1/auth/logout", headers=headers).status_code in (200, 204)
    assert rows(owner, MIA) == 0


def test_the_point_is_nowhere_else(client, owner, dm):
    """Teilen, senden, beenden: keine Tabelle nennt den Punkt oder dass jemand geteilt hat."""
    before = one(owner, "SELECT (SELECT count(*) FROM domain_event) AS e, (SELECT count(*) FROM command_log) AS c")
    share(client, MIA, dm)
    after = one(owner, "SELECT (SELECT count(*) FROM domain_event) AS e, (SELECT count(*) FROM command_log) AS c")
    assert before == after
    with owner.connect() as c:
        tables = c.execute(text("""SELECT relname FROM pg_class WHERE relkind = 'r' AND relname <> 'live_location'
                                     AND relnamespace = 'public'::regnamespace""")).scalars().all()
        found = [t for t in tables if c.execute(
            # nicht die Sekunden einer Uhrzeit (13:20:48.1235)
            text(f'SELECT 1 FROM "{t}" x WHERE x::text ~ :a LIMIT 1'),
            {"a": r"(?<![0-9]:)48\.123(5|456)"}).first()]
        assert found == []
        assert c.execute(text("SELECT relpersistence FROM pg_class WHERE relname = 'live_location'")).scalar() == "u"
        assert not c.execute(text("SELECT 1 FROM pg_publication_tables WHERE tablename = 'live_location'")).first()
        assert lifecycle.build_export(c, MIA)["einstellungen.json"]["live_standort"][0]["lat"] == 48.1235
    assert "live_location" in lifecycle.OWN_ROWS
