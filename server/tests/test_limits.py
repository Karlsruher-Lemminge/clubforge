"""Grenzen je Person in der App (app_limits.py). Im Stack der Tests sind sie aus, deshalb hier mit eigener Uhr."""

import pytest

from clubforge import app_limits, auth, commands, search
from clubforge.app_limits import AppLimits
from clubforge.errors import RateLimited
from clubforge.ids import uuid7


@pytest.fixture
def clock():
    return [0.0]


@pytest.fixture
def limits(clock):
    return AppLimits(20, lambda: clock[0])


def used_up(limits: AppLimits, kind: str, who) -> int:
    for n in range(100):
        try:
            limits.check(kind, who)
        except RateLimited:
            return n
    raise AssertionError("keine Grenze")


def test_window_per_person_and_kind(limits, clock):
    a, b = uuid7(), uuid7()
    assert {k: used_up(limits, k, a) for k in ("any", "search", "message", "heavy")} == {
        "any": 20, "search": 4, "message": 2, "heavy": 1}
    assert used_up(limits, "message", b) == 2  # andere merken nichts davon
    clock[0] = 45.5
    with pytest.raises(RateLimited) as e:
        limits.check("message", a)
    assert (e.value.status, e.value.code, e.value.retry_after) == (429, "rate_limited", 15)
    clock[0] = 60
    limits.check("message", a)


def test_limited_commands_exist():
    """Ein umbenanntes Command verlöre seine Grenze still"""
    assert app_limits.COMMANDS.keys() <= commands.HANDLERS.keys()
    assert set(app_limits.COMMANDS.values()) <= AppLimits(60).kinds.keys()


def test_only_one_route_at_a_time():
    with app_limits.one_route(), pytest.raises(RateLimited), app_limits.one_route():
        pass
    with app_limits.one_route():
        pass


def test_search_words_are_limited():
    assert search._terms("Rad rad RAD fahren") == "rad fahren"
    assert len(search._terms(" ".join(f"w{i}" for i in range(100))).split()) == 10


def test_off():
    off, who = AppLimits(0), uuid7()
    for _ in range(1000):
        off.check("any", who)


def test_every_signed_in_request_counts(monkeypatch, limits):
    """`current` steht vor jedem Endpunkt der App; `/token` nicht, sonst stünde mit der Grenze auch der Sync still"""
    monkeypatch.setattr(app_limits, "check", limits.check)
    p = auth.Principal(uuid7(), uuid7())
    for _ in range(20):
        assert auth.current(p) is p
    with pytest.raises(RateLimited):
        auth.current(p)
