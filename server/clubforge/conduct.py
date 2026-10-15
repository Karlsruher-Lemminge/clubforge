"""Wer schreiben darf (SPEC.md F-CHAT-08 AK6, AK10; SPEC-v2 § 4.5 `message.send`): keine aktive Schreibsperre im
Rudel bzw. vereinsweit und die aktuelle Version der Verhaltensregeln bestätigt. Eigenes Modul, weil chats.py und
moderation.py es beide brauchen. Lesen, Reagieren und Abstimmen bleiben erlaubt.
"""

from uuid import UUID

from sqlalchemy import Connection, text

from .config import settings
from .errors import Problem
from .notify_model import fmt_when
from .terms import cap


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
        where = f"in {settings.club.group.this['dat']}" if mute.rudel_id else "im Verein"
        raise Problem(403, "muted", f"{cap(where)} hast du bis {fmt_when(mute.until)} eine Schreibsperre")
    version = current_rules_version(conn)
    if version is not None and not conn.execute(
            text("SELECT 1 FROM rules_acceptance WHERE member_id = :a AND rules_version = :v"),
            {"a": actor, "v": version}).first():
        raise Problem(403, "rules_not_accepted", "Bitte bestätige zuerst die Verhaltensregeln")
