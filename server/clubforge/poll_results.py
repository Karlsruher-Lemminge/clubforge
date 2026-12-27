"""Umfragen für die Person, die sie angelegt hat (SPEC.md F-POLL-04): wer noch fehlt und die Ergebnisse als CSV.

Nur online über REST und nur für sie, wie Beenden (`polls.close`). Gelesen wird in ihrem RLS-Kontext, es wird also
nichts sichtbar, was die Umfrage nicht schon zeigt:

- Anonyme Umfragen und geheime Wahlen nennen nie jemanden, auch nicht, wer fehlt: nur Zahlen, und die erst, wenn das
  Ergebnis freigegeben ist (`poll_result`).
- „Ergebnis nach Ende“: Vorher sind fremde Stimmen auch für sie unsichtbar, also gibt es beides erst danach.
- Gemeint ist, wer die Umfrage lesen kann (`cf_conversation_readers`) und im Verein sichtbar ist (`listed`). Im Chat
  eines Termins kann jemand über eine private Gruppe dazugehören, die sie nicht sieht: Diese Person fehlt hier ganz,
  auch als Zahl, sonst verriete die Liste die Gruppe.
"""

import re
from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import Response
from sqlalchemy import Connection, text

from . import audit, polls
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem, current_locale
from .i18n import t
from .notify_model import TZ, fmt_when
from .participants import _cell, to_csv

router = APIRouter(prefix="/api/v1/polls")

SECRET_MIN_VOTES = 3  # darunter nennt eine geheime Wahl kein Ergebnis (cf_poll_recount, core: SECRET_MIN_VOTES)
ANSWERS = {"yes": "Ja", "maybe": "Wenn nötig", "no": "Nein"}


def _own(conn: Connection, actor: UUID, poll_id: UUID):
    poll = polls._poll(conn, poll_id)
    if poll.created_by != actor:
        raise Problem(403, "forbidden", "Das sieht nur, wer die Umfrage angelegt hat")
    polls._check_still_in_ride(conn, actor, polls._conversation(conn, poll.conversation_id))
    return poll


# Leserkreis mit Namen, soweit die Zugehörigkeit zur Unterhaltung für die fragende Person ohnehin sichtbar ist (RLS)
READERS = """
    SELECT m.id, m.display_name
    FROM message x JOIN conversation c ON c.id = x.conversation_id
    JOIN member m ON m.id IN (SELECT cf_conversation_readers(c.id)) AND m.listed
    LEFT JOIN occurrence o ON o.id = c.occurrence_id LEFT JOIN event e ON e.id = o.event_id
    WHERE x.id = :p AND CASE
        -- nur wer dabei war, als die Nachricht entstand (Migration 0044)
        WHEN c.kind IN ('dm', 'ride') THEN x.participant_ids ? m.id::text
        WHEN c.kind IN ('channel', 'topic') THEN EXISTS (
          SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = c.rudel_id AND rm.member_id = m.id)
        -- Kommentare, nur für die Lesebestätigung (receipts.py)
        WHEN c.kind = 'news' THEN c.aud_club OR m.id IN (cf_member(), (SELECT author_id FROM news_post
                                                                       WHERE id = c.news_post_id))
          OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE c.aud_rudel ? rm.rudel_id::text AND rm.member_id = m.id)
        ELSE m.id IN (cf_member(), e.created_by) OR e.visibility = 'club'
          OR EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                     WHERE er.event_id = e.id AND rm.member_id = m.id)
          OR EXISTS (SELECT 1 FROM event_invitee i WHERE i.event_id = e.id AND i.member_id = m.id)
          OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = m.id)
          OR EXISTS (SELECT 1 FROM occurrence_responsible r WHERE r.occurrence_id = o.id AND r.member_id = m.id)
          OR EXISTS (SELECT 1 FROM commitment k WHERE k.occurrence_id = o.id AND k.member_id = m.id) END
    ORDER BY lower(m.display_name), m.id"""


@router.get("/{poll_id}/missing")
def missing(poll_id: UUID, p: CurrentPrincipal) -> dict:
    """`names`: wer fehlt. Ohne Namen `voted` von `readers`, vor der Freigabe nichts (`pending`)."""
    none = {"names": None, "voted": None, "readers": None, "pending": True}
    with tx(p.member_id) as conn:
        poll = _own(conn, p.member_id, poll_id)
        if poll.anonymous or poll.secret:
            voted = conn.execute(text("SELECT voters FROM poll_result WHERE id = :p"), {"p": poll.id}).scalar()
            if voted is None or (poll.secret and poll.closed_at is None):
                return none
            # wer abgestimmt und die Unterhaltung verlassen hat, zählt nur noch als Stimme
            readers = max(voted, len(conn.execute(text(READERS), {"p": poll.id}).all()))
            return {**none, "voted": voted, "readers": readers, "pending": False}
        if poll.results_visibility == "after_close" and poll.closed_at is None:
            return none
        readers = conn.execute(text(READERS), {"p": poll.id}).all()
        done = set(conn.execute(text("SELECT member_id FROM poll_vote WHERE poll_id = :p"), {"p": poll.id}).scalars())
    away = [r for r in readers if r.id not in done]
    return {"names": [{"id": str(r.id), "name": r.display_name} for r in away],
            "voted": len(readers) - len(away), "readers": len(readers), "pending": False}


def _label(o, loc: str | None) -> str:
    if o.starts_at is None:
        return o.label
    if o.all_day:
        day = o.starts_at.astimezone(TZ)
        when = day.strftime("%d.%m.%Y")
    else:
        when = fmt_when(o.starts_at, loc)
        if o.ends_at is not None:
            end = o.ends_at.astimezone(TZ)
            same = end.date() == o.starts_at.astimezone(TZ).date()
            when += " – " + (end.strftime("%H:%M") if same else fmt_when(o.ends_at, loc))
    return f"{when} {o.label}".strip()


def table(conn: Connection, poll, options: list, loc: str | None) -> tuple[list[str], list[list]]:
    """Kopf und Zeilen: offen eine Zeile je Person und die Summen, sonst nur die Summen je Option."""
    word = {k: t(loc, f"poll_export.{k}", german) for k, german in ANSWERS.items()}
    result = conn.execute(text("SELECT counts, voters FROM poll_result WHERE id = :p"), {"p": poll.id}).one_or_none()
    if poll.anonymous or poll.secret:
        # `counts` ist dann leer: Nullen in der Datei wären falsch
        if result is None or (poll.secret and result.voters < SECRET_MIN_VOTES):
            raise Problem(409, "no_result", "Zu dieser Umfrage gibt es kein Ergebnis")
        head = [t(loc, "poll_export.option", "Option"), t(loc, "poll_export.votes", "Stimmen")]
        rows = [[_label(o, loc), (result.counts.get(str(o.id)) or {}).get("yes", 0)] for o in options]
        return head, [*rows, [t(loc, "poll_export.voted", "Abgestimmt haben"), result.voters]]
    people: dict[UUID, tuple[str, dict]] = {}
    for v in conn.execute(text("""SELECT v.member_id, v.option_id, v.answer, m.display_name
                                  FROM poll_vote v LEFT JOIN member m ON m.id = v.member_id
                                  WHERE v.poll_id = :p"""), {"p": poll.id}):
        name = v.display_name or t(loc, "poll_export.unknown", "Unbekannt")
        people.setdefault(v.member_id, (name, {}))[1][v.option_id] = v.answer
    rows = [[name, *(word.get(answers.get(o.id), "") for o in options)]
            for name, answers in sorted(people.values(), key=lambda x: x[0].lower())]
    for k in ("yes", "maybe", "no") if poll.kind == "scheduling" else ("yes",):
        total = t(loc, "poll_export.total", "Summe {answer}", answer=word[k])
        rows.append([total, *(sum(a.get(o.id) == k for _, a in people.values()) for o in options)])
    return [t(loc, "poll_export.name", "Name"), *(_label(o, loc) for o in options)], rows


@router.get("/{poll_id}/results.csv")
def export_results(poll_id: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        poll = _own(conn, p.member_id, poll_id)
        if poll.closed_at is None and (poll.secret or poll.results_visibility == "after_close"):
            raise Problem(409, "poll_open", "Das Ergebnis gibt es erst nach dem Ende der Umfrage")
        if poll.closed_at is None and poll.results_visibility == "after_vote" and not conn.execute(
                text("SELECT 1 FROM poll_vote WHERE poll_id = :p AND member_id = :m LIMIT 1"),
                {"p": poll.id, "m": p.member_id}).first():
            raise Problem(409, "vote_first", "Das Ergebnis siehst du erst nach deiner eigenen Stimme")
        options = conn.execute(text("""SELECT id, label, starts_at, ends_at, all_day FROM poll_option
                                       WHERE poll_id = :p ORDER BY sort, created_at"""), {"p": poll.id}).all()
        head, rows = table(conn, poll, options, current_locale())
        audit.write(conn, p.member_id, "poll.export", "poll", poll.id, after={"rows": len(rows)})
    slug = re.sub(r"[^a-z0-9]+", "-", poll.question.lower().translate(str.maketrans("äöüß", "aous"))).strip("-")[:40]
    # Fragen, Optionen und Namen sind Eingaben anderer: keine Formeln, auch im Kopf
    body = to_csv([_cell(h) for h in head], [[_cell(v) for v in r] for r in rows])
    return Response(body, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="umfrage-{slug or "ergebnis"}.csv"',
                             "Cache-Control": "no-store"})
