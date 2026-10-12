"""Property-based Tests der Serienlogik (SPEC-v2 § 5.1) – reine Logik ohne Datenbank."""

from datetime import date, datetime, time, timedelta
from itertools import count
from uuid import UUID

from hypothesis import assume, given, settings
from hypothesis import strategies as st

from clubforge.series import SERIES_CHANGED, Existing, Rule, apply, reconcile, split_rules

DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]
TODAY = date(2026, 10, 12)
HORIZON = 200  # kürzer als in Produktion, damit die Tests schnell bleiben

_ids = count(1)


def new_id() -> UUID:
    return UUID(int=next(_ids))


rrules = st.one_of(
    st.builds(lambda days, n: f"FREQ=WEEKLY;INTERVAL={n};BYDAY={','.join(days)}",
              st.lists(st.sampled_from(DAYS), min_size=1, max_size=7, unique=True), st.integers(1, 3)),
    st.builds(lambda n: f"FREQ=DAILY;INTERVAL={n}", st.integers(1, 5)),
    st.builds(lambda nth, d: f"FREQ=MONTHLY;BYDAY={nth}{d}", st.sampled_from(["1", "2", "3", "4", "-1"]),
              st.sampled_from(DAYS)),
)
rules = st.builds(
    lambda d, h, m, minutes, rr, until: Rule(datetime.combine(d, time(h, m)), minutes, rr, until_local=until),
    st.dates(TODAY - timedelta(days=120), TODAY + timedelta(days=60)),
    st.integers(0, 23), st.sampled_from([0, 15, 30, 45]), st.integers(15, 300), rrules,
    st.one_of(st.none(), st.dates(TODAY, TODAY + timedelta(days=HORIZON))),
)


def materialize(rule: Rule, existing: list[Existing] | None = None) -> list[Existing]:
    return apply(reconcile(rule, existing or [], TODAY, HORIZON), existing or [], new_id)


def with_deps(items: list[Existing], picks: list[bool]) -> list[Existing]:
    return [Existing(e.id, e.original_local_date, e.start_at, e.end_at, has_dependencies=p)
            for e, p in zip(items, picks + [False] * len(items), strict=False)]


@settings(max_examples=150, deadline=None)
@given(rule=rules)
def test_materialize_is_idempotent_and_one_per_day(rule):
    once = materialize(rule)
    assert reconcile(rule, once, TODAY, HORIZON).empty
    days = [e.original_local_date for e in once]
    assert len(days) == len(set(days))
    assert all(d >= TODAY for d in days)


@settings(max_examples=150, deadline=None)
@given(old=rules, new=rules, deps=st.lists(st.booleans(), max_size=60))
def test_rule_change_keeps_identity_and_never_drops_dependencies(old, new, deps):
    before = with_deps(materialize(old), deps)
    after = materialize(new, before)
    by_id = {e.id: e for e in after}
    wanted = {o.original_local_date for o in new.expand(TODAY, TODAY + timedelta(days=HORIZON))}
    for e in before:
        if e.original_local_date in wanted:
            assert e.id in by_id, "Datum wird weiter erzeugt: Identität (Zusagen, Chat) bleibt"
        elif e.has_dependencies:
            assert by_id[e.id].cancelled and by_id[e.id].cancel_reason == SERIES_CHANGED
        else:
            assert e.id not in by_id
    assert reconcile(new, after, TODAY, HORIZON).empty


@settings(max_examples=150, deadline=None)
@given(rule=rules, cut=st.integers(1, HORIZON - 1))
def test_shorten_removes_everything_after_new_end(rule, cut):
    assume(rule.until_local is None or rule.until_local > TODAY + timedelta(days=cut))
    existing = materialize(rule)
    # Einzeländerung (verschoben) nach dem neuen Ende: darf nicht überleben (F-EVT-05 AK5)
    existing = [Existing(e.id, e.original_local_date, e.start_at + timedelta(hours=1), e.end_at + timedelta(hours=1),
                         start_overridden=True) for e in existing]
    end = TODAY + timedelta(days=cut)
    shorter = Rule(rule.local_start, rule.duration_min, rule.rrule, until_local=end)
    after = materialize(shorter, existing)
    assert all(e.original_local_date <= end for e in after)


@settings(max_examples=150, deadline=None)
@given(rule=rules, pick=st.integers(0, 10_000))
def test_split_without_change_keeps_union(rule, pick):
    before = materialize(rule)
    assume(len(before) >= 2)
    at = before[1 + pick % (len(before) - 1)].original_local_date  # geteilt wird an einem echten Termin
    first, second = split_rules(rule, at, rule)
    # Termine ab `at` wechseln zur neuen Serie; Zuordnung über das Datum
    part1 = [e for e in before if e.original_local_date < at]
    part2 = [e for e in before if e.original_local_date >= at]
    a = materialize(first, part1)
    b = materialize(second, part2)
    assert {e.original_local_date for e in a} | {e.original_local_date for e in b} == {
        e.original_local_date for e in before}
    assert {e.id for e in a} | {e.id for e in b} == {e.id for e in before}
    assert all(e.original_local_date < at for e in a) and all(e.original_local_date >= at for e in b)


def test_overridden_start_survives_time_change():
    rule = Rule(datetime(2026, 10, 14, 19, 30), 90, "FREQ=WEEKLY;BYDAY=WE")
    existing = materialize(rule)
    moved = Existing(existing[0].id, existing[0].original_local_date, existing[0].start_at + timedelta(hours=2),
                     existing[0].end_at + timedelta(hours=2), start_overridden=True)
    later = Rule(datetime(2026, 10, 14, 20, 0), 90, "FREQ=WEEKLY;BYDAY=WE")
    after = {e.id: e for e in materialize(later, [moved, *existing[1:]])}
    assert after[moved.id].start_at == moved.start_at
    assert after[existing[1].id].start_at != existing[1].start_at


def test_single_event_moves_with_identity():
    single = Rule(datetime(2026, 11, 3, 18, 0), 60, None)
    [e] = materialize(single)
    [moved] = materialize(Rule(datetime(2026, 11, 5, 19, 0), 60, None), [e])
    assert moved.id == e.id and moved.original_local_date == date(2026, 11, 5)
