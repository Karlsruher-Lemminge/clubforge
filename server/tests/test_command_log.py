"""Löschfrist des Command-Protokolls (`command_log`, SPEC-v2 § 2.5): Antwort nach 30 Tagen gekürzt, Schlüssel nach der
Schlüsselfrist gelöscht; ein Replay danach wird abgelehnt statt erneut ausgeführt (`commands.housekeeping`, `run`)."""

import json
import os
import uuid
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import commands
from clubforge.config import settings
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_commands import commit, make_occurrence

MIA = PERSONAS["mia"]
OCCURRENCES: list[UUID] = []
KEYS: list[UUID] = []


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    """Eigene Termine, Zusagen und Protokollzeilen wieder entfernen: Sonst stehen sie z. B. im Digest anderer Tests."""
    yield
    with owner.begin() as c:
        events = list(c.execute(text("SELECT event_id FROM occurrence WHERE id = ANY(:o)"),
                                {"o": OCCURRENCES}).scalars())
        p = {"o": OCCURRENCES, "e": events, "k": KEYS}
        for sql in ("DELETE FROM command_log WHERE id = ANY(:k)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:o) OR aggregate_id = ANY(:e)"):
            c.execute(text(sql), p)


def occurrence(owner) -> UUID:
    OCCURRENCES.append(make_occurrence(owner, None, [MIA]))
    return OCCURRENCES[-1]


def key_at(at: datetime) -> UUID:
    """UUIDv7 mit vorgegebenem Zeitstempel, wie ihn ein Gerät damals beim Einreihen erzeugt hätte."""
    ms = int(at.timestamp() * 1000)
    rand = int.from_bytes(os.urandom(10), "big")
    return keep(UUID(int=(ms & ((1 << 48) - 1)) << 80 | 0x7 << 76 | (rand >> 64 & 0xFFF) << 64 | 0b10 << 62
                     | rand & ((1 << 62) - 1)))


def keep(key: UUID) -> UUID:
    KEYS.append(key)
    return key


def log_row(owner, key: UUID, days_ago: float, status: int = 202, result: dict | None = None) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO command_log (id, member_id, name, status_code, result, created_at)
                          VALUES (:id, :m, 'commitment.set', :s, CAST(:r AS jsonb),
                                  now() - make_interval(secs => :d))"""),
                  {"id": key, "m": MIA, "s": status, "r": json.dumps(result or {"status": "going"}),
                   "d": days_ago * 86400})


def row(owner, key: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT status_code, result FROM command_log WHERE id = :k"), {"k": key}).one_or_none()


def test_housekeeping_prunes_after_30_days_and_deletes_after_key_retention(owner):
    now = datetime.now(UTC)
    fresh, month, problem = key_at(now - timedelta(days=10)), key_at(now - timedelta(days=40)), keep(uuid7())
    old, old_v4 = key_at(now - timedelta(days=200)), keep(uuid.uuid4())
    ahead = key_at(now - timedelta(days=10))  # Uhr des Geräts vorgegangen: Zeile alt, Schlüssel jung
    personal = {"day": 3, "month": 5, "year": 1990, "display_name": "Mia Beispiel"}
    log_row(owner, fresh, 10, result=personal)
    log_row(owner, month, 40, result=personal)
    log_row(owner, problem, 40, 409, {"type": "about:blank#conflict", "title": "conflict", "status": 409,
                                      "code": "conflict", "detail": "Key (email)=(mia@example.org) already exists"})
    for k in (old, old_v4, ahead):
        log_row(owner, k, 200, result=personal)
    keys = [fresh, month, problem, old, old_v4, ahead]
    out = commands.housekeeping(batch=2, only=keys)
    assert out == {"pruned": 3, "deleted": 2}
    assert row(owner, fresh).result == personal  # Jüngeres bleibt
    assert row(owner, month) == (202, {"pruned": True})
    assert row(owner, problem) == (409, {"pruned": True, "type": "about:blank#conflict", "title": "conflict",
                                         "status": 409, "code": "conflict"})
    assert row(owner, old) is None and row(owner, old_v4) is None
    assert row(owner, ahead) == (202, {"pruned": True})  # gelöscht erst, wenn auch der Schlüssel alt ist
    assert commands.housekeeping(only=keys) == {"pruned": 0, "deleted": 0}  # idempotent


def test_logged_key_answers_from_the_log_even_if_old(owner, client):
    """Solange die Zeile da ist, gilt sie: auch ein alter Schlüssel bekommt die gespeicherte Antwort."""
    oid = occurrence(owner)
    key = key_at(datetime.now(UTC) - timedelta(days=170))
    first = commit(client, token_for(MIA), oid, "going", key)
    assert first.status_code == 202, first.text
    with owner.begin() as c:
        c.execute(text("UPDATE command_log SET created_at = now() - interval '200 days' WHERE id = :k"), {"k": key})
    assert commit(client, token_for(MIA), oid, "declined", key).json() == first.json()


def test_replay_after_retention_is_rejected_without_effect(owner, client):
    """Ein Command, dessen Schlüssel älter als die Schlüsselfrist ist, könnte schon gelaufen und sein Protokoll gelöscht
    sein: Der Server lehnt ihn ab (410 command_expired), führt nichts aus und protokolliert nichts."""
    oid = occurrence(owner)
    key = key_at(datetime.now(UTC) - timedelta(days=200))
    log_row(owner, key, 200)
    assert commands.housekeeping(only=[key])["deleted"] == 1
    for _ in range(2):  # die Wiederholung bekommt dieselbe Antwort
        r = commit(client, token_for(MIA), oid, "going", key)
        assert r.status_code == 410 and r.json()["code"] == "command_expired", r.text
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM commitment WHERE occurrence_id = :o"), {"o": oid}).scalar() == 0
    assert row(owner, key) is None


def test_pruned_replay_keeps_status_and_code_without_rerunning(owner, client):
    oid = occurrence(owner)
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": oid})
    key = keep(uuid7())
    r1 = commit(client, token_for(MIA), oid, "going", key)
    assert r1.status_code == 409 and r1.json()["detail"]
    with owner.begin() as c:
        c.execute(text("UPDATE command_log SET created_at = now() - interval '40 days' WHERE id = :k"), {"k": key})
    assert commands.housekeeping(only=[key])["pruned"] == 1
    r2 = commit(client, token_for(MIA), oid, "going", key)
    assert r2.status_code == 409
    assert r2.json() == {"pruned": True, "type": "about:blank#occurrence_cancelled", "title": "occurrence_cancelled",
                         "status": 409, "code": "occurrence_cancelled"}


def test_key_retention_covers_the_longest_session():
    """Die App verliert ihre Warteschlange mit der Sitzung: Die Schlüssel müssen mindestens so lange halten."""
    assert commands.key_retention() >= timedelta(days=settings.session_max_days)
    assert commands.key_retention() >= timedelta(days=180)
