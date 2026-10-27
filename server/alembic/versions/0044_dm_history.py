"""Gruppen-DM: Wer neu hinzukommt, sieht die bisherigen Nachrichten nur, wenn der Verein es einstellt (Standard: nein).

Bisher schrieb `cf_trg_conversation_scope` beim Hinzufügen die neuen Beteiligten auf alle Nachrichten der DM. Jetzt
gilt wie im Fahrt-Chat (0014): Jede Nachricht trägt die Beteiligten beim Schreiben. Ändern sich die Beteiligten, behält
jede Nachricht nur die, die noch dabei sind (Verlassen entfernt sie weiter vom Gerät); neue kommen nur dazu, wenn
`club_setting` `chats.dm_history_for_new` an ist. Sync, RLS und `authz.Visibility.message` prüfen schon die Zeile.

- Die Einstellung wirkt beim Hinzufügen, nicht rückwirkend. Wer verlässt und wieder hinzukommt, gilt als neu.
- Reaktionen folgen ihrer Nachricht; Umfragen und Anhänge ziehen über die Trigger der Nachricht nach
  (`message_poll`, `message_attachments`), `conversation_poll_scope` überspringt DMs deshalb.

Revision ID: 0044
"""

from alembic import op

revision = "0044"
down_revision = "0043"

FUNCTIONS = """
CREATE FUNCTION cf_dm_history_for_new() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT (value->>'dm_history_for_new')::boolean FROM club_setting WHERE key = 'chats'), false)
$$;
REVOKE ALL ON FUNCTION cf_dm_history_for_new() FROM PUBLIC, cf_api, cf_worker;

-- Stand 0007; DM ohne geteilten Verlauf: je Nachricht nur die, die noch dabei sind (siehe Docstring)
CREATE OR REPLACE FUNCTION cf_trg_conversation_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.kind = 'dm' AND NOT cf_dm_history_for_new() THEN
    UPDATE message m SET participant_ids = k.ids
    FROM (SELECT x.id, coalesce((SELECT jsonb_agg(p ORDER BY p) FROM jsonb_array_elements_text(x.participant_ids) p
                                 WHERE NEW.participant_ids ? p), '[]') AS ids
          FROM message x WHERE x.conversation_id = NEW.id) k
    WHERE m.id = k.id AND m.participant_ids IS DISTINCT FROM k.ids;
  ELSE
    UPDATE message SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel,
                       aud_members = NEW.aud_members, aud_always = NEW.aud_always
    WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
          IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  END IF;
  -- Reaktionen wie ihre Nachricht (cf_trg_reaction_insert), nie weiter als sie
  UPDATE message_reaction r SET participant_ids = m.participant_ids, aud_club = m.aud_club, aud_rudel = m.aud_rudel,
                                aud_members = m.aud_members, aud_always = m.aud_always
  FROM message m
  WHERE m.id = r.message_id AND r.conversation_id = NEW.id
    AND (r.participant_ids, r.aud_club, r.aud_rudel, r.aud_members, r.aud_always)
        IS DISTINCT FROM (m.participant_ids, m.aud_club, m.aud_rudel, m.aud_members, m.aud_always);
  RETURN NULL;
END
$$;

DROP TRIGGER conversation_poll_scope ON conversation;
CREATE TRIGGER conversation_poll_scope
  AFTER UPDATE OF participant_ids, aud_club, aud_rudel, aud_members, aud_always ON conversation
  FOR EACH ROW WHEN (NEW.kind NOT IN ('ride', 'dm')) EXECUTE FUNCTION cf_trg_conversation_poll_scope();
"""

DOWN = """
CREATE OR REPLACE FUNCTION cf_trg_conversation_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE message SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel,
                     aud_members = NEW.aud_members, aud_always = NEW.aud_always
  WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  UPDATE message_reaction SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club,
                              aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members, aud_always = NEW.aud_always
  WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  RETURN NULL;
END
$$;

DROP TRIGGER conversation_poll_scope ON conversation;
CREATE TRIGGER conversation_poll_scope
  AFTER UPDATE OF participant_ids, aud_club, aud_rudel, aud_members, aud_always ON conversation
  FOR EACH ROW WHEN (NEW.kind <> 'ride') EXECUTE FUNCTION cf_trg_conversation_poll_scope();
DROP FUNCTION cf_dm_history_for_new();
"""


def upgrade() -> None:
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute(DOWN)
