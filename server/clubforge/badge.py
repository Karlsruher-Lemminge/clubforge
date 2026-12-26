"""Zahl am App-Symbol für Mitteilungen (Push § 2.3). Die App rechnet auf dem Gerät dasselbe (`Q_APP_BADGE` in core),
damit die Zahl nicht springt, wenn sie nach einer Mitteilung geöffnet wird. Beide prüft `tests/badge_cases.json`."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import Connection, text

# Nur, was auch auf dem Gerät liegt: sichtbar wie in der RLS (digest.VISIBLE_MESSAGE) und im Zeitfenster. Zeiten auf
# Millisekunden, wie der Sync sie ausliefert: Der Lesestand kommt vom Gerät und wäre sonst knapp zu alt.
_BADGE = text("""
    WITH unread AS (
      SELECT m.conversation_id, date_trunc('milliseconds', m.created_at) AS created_at
      FROM conversation c
      LEFT JOIN conversation_participant p ON p.conversation_id = c.id AND p.member_id = :m
      JOIN message m ON m.conversation_id = c.id
      WHERE c.id = ANY (ARRAY(SELECT cf_my_conversation_ids())) AND c.kind <> 'news'
        AND p.notify_level IS DISTINCT FROM 'muted' AND NOT coalesce(p.archived, false)
        AND (m.participant_ids = '[]' OR m.participant_ids ? CAST(:m AS text))
        AND m.in_window AND m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > :now)
        AND m.author_id IS DISTINCT FROM :m
        AND date_trunc('milliseconds', m.created_at) > coalesce(p.last_read_at, '-infinity')
    )
    SELECT (SELECT count(*) FROM unread) + (
      SELECT count(*) FROM notification n
      WHERE n.member_id = :m AND n.in_window AND n.read_at IS NULL
        AND NOT (n.type IN ('chat_message', 'direct_message', 'mention') AND EXISTS (
          SELECT 1 FROM unread u WHERE n.target_url = '/chats/' || u.conversation_id AND u.created_at <= n.created_at)))
""")


def unread(conn: Connection, member_id: UUID, now: datetime) -> int:
    """Der Worker umgeht RLS; die Sicht der Person kommt über `app.member_id`, wie in `digest.collect`."""
    conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member_id)})
    try:
        return conn.execute(_BADGE, {"m": member_id, "now": now}).scalar_one()
    finally:
        conn.execute(text("SELECT set_config('app.member_id', '', true)"))
