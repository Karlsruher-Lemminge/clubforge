"""Property-based Tests für Serien (SPEC-v2 § 5.1), im Spike für das Erzeugen der Termine."""

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from hypothesis import given, settings
from hypothesis import strategies as st

from clubforge.recurrence import expand, to_utc

BERLIN = ZoneInfo("Europe/Berlin")
DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]

rules = st.builds(
    lambda days, interval: f"FREQ=WEEKLY;INTERVAL={interval};BYDAY={','.join(days)}",
    st.lists(st.sampled_from(DAYS), min_size=1, max_size=7, unique=True),
    st.integers(1, 3),
)
starts = st.builds(lambda d, h, m: datetime.combine(d, time(h, m)),
                   st.dates(date(2026, 1, 1), date(2027, 12, 31)), st.integers(0, 23), st.sampled_from([0, 15, 30, 45]))


def _exists(wall: datetime) -> bool:
    return wall.replace(tzinfo=BERLIN).astimezone(ZoneInfo("UTC")).astimezone(BERLIN).replace(tzinfo=None) == wall


@settings(max_examples=200, deadline=None)
@given(start=starts, rule=rules, minutes=st.integers(15, 300))
def test_wall_time_constant_and_one_per_day(start, rule, minutes):
    occs = expand(start, minutes, rule, "Europe/Berlin", start.date(), start.date() + timedelta(days=400))
    days = [o.original_local_date for o in occs]
    assert len(days) == len(set(days))
    for o in occs:
        local = o.start_at.astimezone(BERLIN).replace(tzinfo=None)
        wall = datetime.combine(o.original_local_date, start.time())
        if _exists(wall):
            assert local == wall
        else:  # Lücke bei der Umstellung auf Sommerzeit: eine Stunde später, wie in RFC 5545
            assert local == wall + timedelta(hours=1)
        assert o.end_at > o.start_at


@settings(max_examples=100, deadline=None)
@given(start=starts, rule=rules)
def test_expand_is_idempotent(start, rule):
    a = expand(start, 60, rule, "Europe/Berlin", start.date(), start.date() + timedelta(days=200))
    b = expand(start, 60, rule, "Europe/Berlin", start.date(), start.date() + timedelta(days=200))
    assert a == b


def test_dst_gap_and_overlap():
    # 29.03.2026: 02:30 existiert nicht → 03:30 MESZ; 25.10.2026: 02:30 doppelt → erstes Vorkommen (MESZ)
    gap = to_utc(datetime(2026, 3, 29, 2, 30), BERLIN).astimezone(BERLIN)
    assert (gap.hour, gap.minute, gap.utcoffset()) == (3, 30, timedelta(hours=2))
    dup = to_utc(datetime(2026, 10, 25, 2, 30), BERLIN).astimezone(BERLIN)
    assert (dup.hour, dup.utcoffset()) == (2, timedelta(hours=2))


def test_weekly_training_across_dst():
    occs = expand(datetime(2026, 3, 18, 19, 30), 90, "FREQ=WEEKLY;BYDAY=WE", "Europe/Berlin",
                  date(2026, 3, 18), date(2026, 4, 8))
    assert [o.start_at.astimezone(BERLIN).strftime("%d.%m. %H:%M") for o in occs] == \
        ["18.03. 19:30", "25.03. 19:30", "01.04. 19:30", "08.04. 19:30"]
