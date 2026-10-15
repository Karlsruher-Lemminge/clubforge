"""Wartungsfenster und Systemhinweise (SPEC.md F-ADM-10, NF-AVAIL-01): nur Vereins-Admins legen an (Command und RLS),
alle Mitglieder lesen und bekommen sie per Sync, Benachrichtigung nur mit „alle benachrichtigen“. Dazu die Zeitangaben
der Kommandozeile (deploy/maintenance.sh)."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge.ids import uuid7
from clubforge.maintenance import TZ, main, parse_time
from clubforge.notify_model import fmt_when

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import sync_until
from .test_chats import cmd, code, ok, one, wait_dispatched

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
WINDOWS: list[UUID] = []
NOTICES: list[UUID] = []
T0 = datetime.now(UTC)


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        p = {"w": WINDOWS, "n": NOTICES, "t": T0}
        for sql in ("DELETE FROM notification WHERE type = 'maintenance_announced' AND created_at >= :t",
                    "DELETE FROM notification_delivery WHERE rule_key = 'maintenance_announced' AND created_at >= :t",
                    "DELETE FROM maintenance_window WHERE id = ANY(:w)",
                    "DELETE FROM system_notice WHERE id = ANY(:n)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:w) OR aggregate_id = ANY(:n)",
                    "DELETE FROM audit_log WHERE target_id = ANY(:w) OR target_id = ANY(:n)"):
            c.execute(text(sql), p)


def window(start_h: float = 24, hours: float = 1, **extra) -> dict:
    wid = uuid7()
    WINDOWS.append(wid)
    start = datetime.now(UTC) + timedelta(hours=start_h)
    return {"id": str(wid), "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=hours)).isoformat(),
            **extra}


def test_only_club_admins_write(client):
    w = window(message="Pytest-Wartung")
    r = cmd(client, MIA, "maintenance.create", w)
    assert r.status_code == 403 and code(r) == "forbidden"
    nid = uuid7()
    NOTICES.append(nid)
    r = cmd(client, MIA, "notice.set", {"id": str(nid), "message": "Pytest-Hinweis"})
    assert r.status_code == 403
    ok(cmd(client, ADA, "maintenance.create", w))
    for name in ("maintenance.cancel", "maintenance.close"):
        assert cmd(client, MIA, name, {"id": w["id"]}).status_code == 403


def test_rls_blocks_direct_writes(api_engine):
    """Zweite Absicherung: auch ohne Command darf nur ein Vereins-Admin Zeilen anlegen oder ändern."""
    def insert(who: UUID) -> None:
        wid = uuid7()
        WINDOWS.append(wid)
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            c.execute(text("""INSERT INTO maintenance_window (id, starts_at, ends_at)
                              VALUES (:id, now() + interval '1 day', now() + interval '25 hours')"""), {"id": wid})

    with pytest.raises(DBAPIError, match="row-level security"):
        insert(MIA)
    insert(ADA)
    # Mitglieder sehen die Zeile, das Ändern scheitert an WITH CHECK
    with pytest.raises(DBAPIError, match="row-level security"), api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        c.execute(text("UPDATE maintenance_window SET message = 'x' WHERE id = :id"), {"id": WINDOWS[-1]})


def test_validation_and_lifecycle(owner, client):
    assert cmd(client, ADA, "maintenance.create", window(hours=-1)).status_code == 422  # Ende vor Beginn
    assert cmd(client, ADA, "maintenance.create", window(start_h=-3, hours=1)).status_code == 422  # vorbei
    assert cmd(client, ADA, "maintenance.create", window(hours=24 * 8)).status_code == 422  # zu lang
    w = window(message="  Pytest-Wartung  ")
    ok(cmd(client, ADA, "maintenance.create", w))
    ok(cmd(client, ADA, "maintenance.create", {**w, "message": "Pytest-Wartung"}))  # gleiche Anfrage
    assert code(cmd(client, ADA, "maintenance.create", {**w, "message": "anders"})) == "conflict"
    assert one(owner, "SELECT message FROM maintenance_window WHERE id = :i", i=w["id"]).message == "Pytest-Wartung"
    later = (datetime.now(UTC) + timedelta(hours=48)).isoformat()
    ok(cmd(client, ADA, "maintenance.update", {**w, "ends_at": later, "message": ""}))
    row = one(owner, "SELECT ends_at, message FROM maintenance_window WHERE id = :i", i=w["id"])
    assert row.ends_at.isoformat()[:16] == later[:16] and row.message is None
    # schließen vor Beginn heißt absagen
    ok(cmd(client, ADA, "maintenance.close", {"id": w["id"]}))
    assert one(owner, "SELECT cancelled_at FROM maintenance_window WHERE id = :i", i=w["id"]).cancelled_at
    assert code(cmd(client, ADA, "maintenance.update", w)) == "maintenance_cancelled"
    ok(cmd(client, ADA, "maintenance.cancel", {"id": w["id"]}))  # idempotent
    # laufendes Fenster schließen: Ende auf jetzt
    now = window(start_h=-0.5, hours=2)
    with owner.begin() as c:
        c.execute(text("INSERT INTO maintenance_window (id, starts_at, ends_at, created_by) VALUES (:i, :s, :e, :a)"),
                  {"i": now["id"], "s": now["starts_at"], "e": now["ends_at"], "a": ADA})
    ok(cmd(client, ADA, "maintenance.close", {"id": now["id"]}))
    row = one(owner, "SELECT ends_at, cancelled_at FROM maintenance_window WHERE id = :i", i=now["id"])
    assert row.cancelled_at is None and row.ends_at <= datetime.now(UTC)


def test_changes_are_audited(owner, client):
    """G7: Anlegen, Ändern, Absagen und Schließen von Fenstern und Hinweisen stehen im Audit-Log."""
    w = window(message="Pytest-Audit")
    ok(cmd(client, ADA, "maintenance.create", w))
    ok(cmd(client, ADA, "maintenance.update", {**w, "message": "Pytest-Audit geändert"}))
    ok(cmd(client, ADA, "maintenance.cancel", {"id": w["id"]}))
    ok(cmd(client, ADA, "maintenance.cancel", {"id": w["id"]}))  # Wiederholung ohne zweiten Eintrag
    running = window(start_h=-0.5, hours=2)
    with owner.begin() as c:
        c.execute(text("INSERT INTO maintenance_window (id, starts_at, ends_at, created_by) VALUES (:i, :s, :e, :a)"),
                  {"i": running["id"], "s": running["starts_at"], "e": running["ends_at"], "a": ADA})
    ok(cmd(client, ADA, "maintenance.close", {"id": running["id"]}))
    nid = uuid7()
    NOTICES.append(nid)
    ok(cmd(client, ADA, "notice.set", {"id": str(nid), "message": "Pytest-Audit-Hinweis"}))
    ok(cmd(client, ADA, "notice.set", {"id": str(nid), "message": "Pytest-Audit-Hinweis 2", "level": "warning"}))
    ok(cmd(client, ADA, "notice.remove", {"id": str(nid)}))

    def actions(target) -> list[str]:
        with owner.connect() as c:
            return list(c.execute(text("SELECT action FROM audit_log WHERE target_id = :t AND actor_id = :a "
                                       "ORDER BY at, id"), {"t": target, "a": ADA}).scalars())

    assert actions(w["id"]) == ["maintenance.create", "maintenance.update", "maintenance.cancel"]
    assert actions(running["id"]) == ["maintenance.close"]
    assert actions(nid) == ["notice.set", "notice.set", "notice.remove"]


def test_synced_to_members(client):
    """Fenster und Hinweise gehen an alle Mitglieder (Stream club), auch abgesagte."""
    w = window(message="Pytest-Sync")
    ok(cmd(client, ADA, "maintenance.create", w))
    nid = uuid7()
    NOTICES.append(nid)
    ok(cmd(client, ADA, "notice.set", {"id": str(nid), "message": "Pytest-Hinweis", "level": "warning"}))
    ok(cmd(client, ADA, "notice.set", {"id": str(nid), "message": "Pytest-Hinweis 2", "level": "info",
                                        "expires_at": (datetime.now(UTC) + timedelta(days=1)).isoformat()}))
    ok(cmd(client, ADA, "maintenance.cancel", {"id": w["id"]}))
    rows, data = sync_until(POWERSYNC, token_for(MIA), lambda r, d: (
        w["id"] in r["maintenance_window"] and bool(d["maintenance_window"][w["id"]]["cancelled_at"])
        and d.get("system_notice", {}).get(str(nid), {}).get("message") == "Pytest-Hinweis 2"))
    assert w["id"] in rows["maintenance_window"] and str(nid) in rows["system_notice"]
    assert data["system_notice"][str(nid)]["message"] == "Pytest-Hinweis 2"
    assert data["maintenance_window"][w["id"]]["cancelled_at"]
    ok(cmd(client, ADA, "notice.remove", {"id": str(nid)}))
    assert code(cmd(client, ADA, "notice.set", {"id": str(nid), "message": "x"})) == "notice_removed"


def test_notify_all_is_optional(owner, client):
    """Mit „alle benachrichtigen“ eine Glocke für alle aktiven Mitglieder (Glocke an, Push aus), sonst nichts."""
    quiet = window(message="Pytest-still")
    ok(cmd(client, ADA, "maintenance.create", quiet))
    loud = window(message="Pytest-laut", notify=True)
    ok(cmd(client, ADA, "maintenance.create", loud))
    for w in (quiet, loud):
        wait_dispatched(owner, UUID(w["id"]))
    with owner.connect() as c:
        bells = c.execute(text("""SELECT member_id, body FROM notification WHERE type = 'maintenance_announced'
                                  AND created_at >= :t"""), {"t": T0}).all()
        active = c.execute(text("SELECT count(*) FROM member WHERE status = 'active' AND id <> :a"),
                           {"a": ADA}).scalar_one()
        pushes = c.execute(text("""SELECT count(*) FROM notification_delivery WHERE rule_key = 'maintenance_announced'
                                   AND channel = 'push' AND created_at >= :t"""), {"t": T0}).scalar_one()
    assert all("Pytest-laut" in b.body for b in bells)
    assert MIA in {b.member_id for b in bells} and ADA not in {b.member_id for b in bells}
    assert len(bells) <= active and pushes == 0


def test_change_and_cancel_update_the_bell(owner, client):
    """G9: Ein Glocken-Eintrag je Fenster; Ändern und Absagen aktualisieren ihn (wieder ungelesen), ohne „alle
    benachrichtigen“ beim Anlegen bleibt es still. Mehrtägige Fenster nennen auch das Datum des Endes."""
    w = window(start_h=30, hours=30, message="Pytest-Glocke", notify=True)
    ok(cmd(client, ADA, "maintenance.create", w))
    wid = UUID(w["id"])
    wait_dispatched(owner, wid)

    def mia() -> list:
        with owner.connect() as c:
            return c.execute(text("""SELECT title, body, read_at FROM notification
                                     WHERE type = 'maintenance_announced' AND member_id = :m AND body LIKE :b"""),
                             {"m": MIA, "b": "%Pytest-Glocke%"}).all()

    first = mia()
    end = datetime.fromisoformat(w["ends_at"]).astimezone(TZ)
    assert len(first) == 1 and f"bis {fmt_when(end)}" in first[0].body
    with owner.begin() as c:
        c.execute(text("""UPDATE notification SET read_at = now() WHERE type = 'maintenance_announced'
                          AND member_id = :m"""), {"m": MIA})
    later = {**w, "starts_at": (datetime.fromisoformat(w["starts_at"]) + timedelta(hours=2)).isoformat(),
             "ends_at": (datetime.fromisoformat(w["starts_at"]) + timedelta(hours=3)).isoformat()}
    ok(cmd(client, ADA, "maintenance.update", later))
    wait_dispatched(owner, wid)
    moved = mia()
    start = datetime.fromisoformat(later["starts_at"])
    assert len(moved) == 1 and moved[0].title == "Wartung geändert" and moved[0].read_at is None
    assert fmt_when(start) in moved[0].body
    ok(cmd(client, ADA, "maintenance.cancel", {"id": w["id"]}))
    wait_dispatched(owner, wid)
    gone = mia()
    assert len(gone) == 1 and gone[0].title == "Wartung abgesagt"
    quiet = window(message="Pytest-Glocke still")
    ok(cmd(client, ADA, "maintenance.create", quiet))
    ok(cmd(client, ADA, "maintenance.cancel", {"id": quiet["id"]}))
    wait_dispatched(owner, UUID(quiet["id"]))
    assert not [b for b in mia() if "still" in b.body]


def test_cli_extends_a_window(owner):
    """G9: update.sh --announce verlängert das Fenster bei einem Fehler über die Kommandozeile."""
    w = window(start_h=-0.25, hours=0.5)
    with owner.begin() as c:
        c.execute(text("INSERT INTO maintenance_window (id, starts_at, ends_at, created_by) VALUES (:i, :s, :e, :a)"),
                  {"i": w["id"], "s": w["starts_at"], "e": w["ends_at"], "a": ADA})
    assert main(["extend", w["id"], "--minutes", "30"]) == 0
    row = one(owner, "SELECT starts_at, ends_at FROM maintenance_window WHERE id = :i", i=w["id"])
    assert row.ends_at == datetime.fromisoformat(w["ends_at"]) + timedelta(minutes=30)
    assert row.starts_at == datetime.fromisoformat(w["starts_at"])
    past = window(start_h=-2, hours=1)  # schon vorbei: ab jetzt
    with owner.begin() as c:
        c.execute(text("INSERT INTO maintenance_window (id, starts_at, ends_at, created_by) VALUES (:i, :s, :e, :a)"),
                  {"i": past["id"], "s": past["starts_at"], "e": past["ends_at"], "a": ADA})
    before = datetime.now(UTC)
    assert main(["extend", past["id"]]) == 0
    end = one(owner, "SELECT ends_at FROM maintenance_window WHERE id = :i", i=past["id"]).ends_at
    assert end >= before + timedelta(minutes=30)


def test_parse_time_in_club_zone():
    now = datetime(2026, 10, 15, 8, 0, tzinfo=UTC)
    assert parse_time("2026-10-20 22:00") == datetime(2026, 10, 20, 20, 0, tzinfo=UTC)  # Sommerzeit
    assert parse_time("2026-12-01 22:00") == datetime(2026, 12, 1, 21, 0, tzinfo=UTC)  # Winterzeit
    assert parse_time("+10m", now) == now + timedelta(minutes=10)
    assert parse_time("+2h", now) == now + timedelta(hours=2)
    assert parse_time("now", now) == now
    with pytest.raises(SystemExit):
        parse_time("morgen")
