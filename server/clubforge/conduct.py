"""Wer schreiben darf (SPEC.md F-CHAT-08 AK6, AK10; SPEC-v2 § 4.5 `message.send`): keine aktive Schreibsperre im
Rudel bzw. vereinsweit und die aktuelle Version der Verhaltensregeln bestätigt. Eigenes Modul, weil chats.py und
moderation.py es beide brauchen. Lesen, Reagieren und Abstimmen bleiben erlaubt; jeder andere Text, den andere lesen
(Neuigkeiten, Themen, Optionen, Mitfahrten, Kommentar zur Zusage, Profiltext), prüft hier.
"""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import Connection, text

from .errors import Problem, current_locale, say, say_group
from .notify_model import fmt_when


def current_rules_version(conn: Connection) -> int | None:
    return conn.execute(text("SELECT version FROM club_rules")).scalar_one_or_none()


def check_can_write(conn: Connection, actor: UUID, rudel_id: UUID | None) -> None:
    """Schreibsperre (eigene Zeilen sind per RLS lesbar), dann Verhaltensregeln (nur, wenn es welche gibt)."""
    mute = conn.execute(
        text("""SELECT until, rudel_id FROM member_sanction
                WHERE member_id = :a AND kind = 'mute' AND lifted_at IS NULL AND until > now()
                  AND (rudel_id IS NULL OR rudel_id = :r)
                ORDER BY rudel_id NULLS FIRST, until DESC LIMIT 1"""), {"a": actor, "r": rudel_id}).one_or_none()
    if mute is not None:
        when = fmt_when(mute.until, current_locale())
        raise Problem(403, "muted",
                      say_group("detail.muted_group", "In {this.dat} hast du bis {when} eine Schreibsperre", when=when)
                      if mute.rudel_id
                      else say("detail.muted_club", "Im Verein hast du bis {when} eine Schreibsperre", when=when))
    version = current_rules_version(conn)
    if version is not None and not conn.execute(
            text("SELECT 1 FROM rules_acceptance WHERE member_id = :a AND rules_version = :v"),
            {"a": actor, "v": version}).first():
        raise Problem(403, "rules_not_accepted", "Bitte bestätige zuerst die Verhaltensregeln")


def check_can_write_in(conn: Connection, actor: UUID, rudel_ids: Iterable[UUID]) -> None:
    """Text an mehrere Ziel-Rudel (Neuigkeit): eine Sperre in einem davon genügt; ohne Rudel gilt der Verein."""
    for r in list(dict.fromkeys(rudel_ids)) or [None]:
        check_can_write(conn, actor, r)


def occurrence_rudel(conn: Connection, occurrence_id: UUID) -> UUID | None:
    """Das Rudel eines Termins für Schreibsperren (Kommentar zur Zusage, Mitfahrt): wie beim Event-Chat genau eines
    Rudels (chats.conduct_rudel), sonst der Verein."""
    row = conn.execute(text("SELECT aud_club, aud_rudel FROM occurrence WHERE id = :o"),
                       {"o": occurrence_id}).one_or_none()
    if row is None or row.aud_club or len(row.aud_rudel) != 1:
        return None
    return UUID(str(row.aud_rudel[0]))
