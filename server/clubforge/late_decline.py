"""Späte Absagen (SPEC.md § 5): Wechselt jemand in den letzten 24 Stunden vor Beginn von „Dabei“ auf „Nicht dabei“,
erfahren es die Verantwortlichen.

Der Consumer merkt nur vor, der Worker meldet, sobald `QUIET` nichts mehr dazukam. Es zählt der Stand vor dem ersten
Wechsel gegen den heutigen: „Rückgängig“ und schnelles Umentscheiden melden so nichts. Je Termin gibt es eine Meldung,
die spätere ersetzen; dazwischen liegt `PAUSE`, in der letzten Stunde nicht mehr."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from .db import engine
from .i18n import member_locale, t
from .ids import stable
from .notify import deliver
from .notify_model import Notice, fmt_when
from .notify_rules import BY_KEY

WITHIN = timedelta(hours=24)
QUIET = timedelta(minutes=2)
PAUSE = timedelta(minutes=10)
LAST_HOUR = timedelta(hours=1)


def collect(conn: Connection, ev) -> None:
    if ev.type != "CommitmentChanged":
        return
    p = ev.payload
    key = {"o": ev.aggregate_id, "m": p["member_id"]}
    if p.get("source") or p["status"] == "removed":  # Austritt, Anonymisierung: eigene Regel commitment_removed
        conn.execute(text("DELETE FROM late_decline WHERE occurrence_id = :o AND member_id = :m"), key)
        return
    conn.execute(text("""
        INSERT INTO late_decline AS l (occurrence_id, member_id, was, set_by, changed_at)
        SELECT o.id, m.id, :was, (SELECT id FROM member WHERE id = CAST(:by AS uuid)), :at
        FROM occurrence o, member m
        WHERE o.id = :o AND m.id = :m AND o.start_at > :at AND o.start_at <= CAST(:at AS timestamptz) + :within
        ON CONFLICT (occurrence_id, member_id) DO UPDATE SET
          was = CASE WHEN l.reported_at IS NULL THEN l.was ELSE excluded.was END,
          set_by = excluded.set_by, changed_at = excluded.changed_at, reported_at = NULL"""),
        {**key, "was": p.get("previous") or "none", "by": p.get("set_by"), "at": ev.occurred_at, "within": WITHIN})


def _title(loc: str | None, names: list[str]) -> str:
    if len(names) == 1:
        return t(loc, "notify.late_decline", "{name} hat kurzfristig abgesagt", name=names[0])
    if len(names) == 2:
        return t(loc, "notify.late_decline_two", "{a} und {b} haben kurzfristig abgesagt", a=names[0], b=names[1])
    return t(loc, "notify.late_decline_more", "{name} und {count} weitere haben kurzfristig abgesagt",
             name=names[0], count=len(names) - 1)


def report(conn: Connection, now: datetime, only: UUID | None = None) -> int:
    """Fällige Vormerkungen melden; Rückgabe: Termine mit Meldung. `only`: ein Termin (Tests)"""
    # Erledigt: Termin begonnen, abgesagt oder weg, oder nach der Ruhezeit steht keine späte Absage da
    conn.execute(text("""
        DELETE FROM late_decline l USING occurrence o JOIN event e ON e.id = o.event_id
        WHERE o.id = l.occurrence_id AND (CAST(:only AS uuid) IS NULL OR o.id = :only)
          AND (o.start_at <= :now OR o.cancelled_at IS NOT NULL OR e.deleted_at IS NOT NULL
               OR (l.changed_at <= :quiet AND (l.was <> 'going' OR NOT EXISTS (
                     SELECT 1 FROM commitment c WHERE c.occurrence_id = o.id AND c.member_id = l.member_id
                       AND c.status = 'declined'))))"""), {"now": now, "quiet": now - QUIET, "only": only})
    due = conn.execute(text("""
        SELECT o.id, o.event_id, o.start_at, coalesce(o.title_override, e.title) AS title,
               (SELECT k.going + k.guests FROM cf_occurrence_counts(o.id) k) AS going
        FROM occurrence o JOIN event e ON e.id = o.event_id
        WHERE (CAST(:only AS uuid) IS NULL OR o.id = :only) AND o.id IN (
          SELECT occurrence_id FROM late_decline GROUP BY occurrence_id
          HAVING bool_or(reported_at IS NULL AND changed_at <= :quiet)
             AND (o.start_at <= :last_hour OR coalesce(max(reported_at) <= :pause, true)))
        ORDER BY o.start_at, o.id"""), {"only": only, "quiet": now - QUIET, "pause": now - PAUSE,
                                        "last_hour": now + LAST_HOUR}).all()
    for o in due:
        rows = conn.execute(text("""
            SELECT l.member_id, l.set_by, l.reported_at IS NULL AS fresh, m.display_name
            FROM late_decline l JOIN member m ON m.id = l.member_id
            WHERE l.occurrence_id = :o AND (l.reported_at IS NOT NULL OR l.changed_at <= :quiet)
            ORDER BY l.changed_at DESC, m.display_name"""), {"o": o.id, "quiet": now - QUIET}).all()
        who = conn.execute(text("""SELECT member_id FROM event_responsible WHERE event_id = :e
                                   UNION SELECT member_id FROM occurrence_responsible WHERE occurrence_id = :o"""),
                           {"e": o.event_id, "o": o.id}).scalars().all()
        notices = []
        for m in sorted(who, key=str):
            # weder die eigene Absage noch eine, die sie selbst eingetragen hat
            others = [r for r in rows if m not in (r.member_id, r.set_by)]
            if not any(r.fresh for r in others):
                continue
            loc = member_locale(conn, m)
            body = t(loc, "notify.late_decline_body", "{title}, {when}: noch {going} dabei.",
                     title=o.title, when=fmt_when(o.start_at, loc), going=o.going)
            notices.append(Notice(m, _title(loc, [r.display_name for r in others]), body, f"/events/{o.id}",
                                  starts_at=o.start_at, tag=f"late_decline/{o.id}", bundle=f"late_decline/{o.id}"))
        deliver(conn, stable("late_decline", o.id, now.isoformat()), BY_KEY["late_decline"], notices, now)
        conn.execute(text("""UPDATE late_decline SET reported_at = :now
                             WHERE occurrence_id = :o AND reported_at IS NULL AND changed_at <= :quiet"""),
                     {"o": o.id, "now": now, "quiet": now - QUIET})
    return len(due)


def report_once(now: datetime | None = None) -> int:
    with engine.begin() as conn:
        return report(conn, now or datetime.now(UTC))
