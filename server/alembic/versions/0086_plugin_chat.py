"""Plugins schreiben in Gruppenkanälen (`clubforge/plugins/chat.py`, Entwurf Plugin-System § 6.1).

- `message.author_id` darf leer sein, dann nennt `source_name` das Plugin. Der Name bleibt stehen, wenn es entfernt
  wird; `source_plugin_id` geht nie in den Sync. Personen schreiben weiter nur unter eigenem Namen
  (`message_insert_own`).
- Ein Dienst sieht keine Unterhaltung: Er kennt nur Kanäle freigegebener Gruppen (`cf_plugin_channels`) und darin nur
  Nachrichten, die ihn ansprechen (`cf_plugin_message`).

Revision ID: 0086
"""

from alembic import op

revision = "0086"
down_revision = "0085"

FUNCTIONS = ("cf_plugin_channels()", "cf_plugin_message(uuid)", "cf_plugin_message_add(uuid, uuid, text, uuid, text)",
             "cf_plugin_message_drop(uuid)", "cf_plugin_messages_since(timestamptz)")


def upgrade() -> None:
    op.execute("""
ALTER TABLE message ALTER COLUMN author_id DROP NOT NULL,
  ADD COLUMN source_plugin_id uuid REFERENCES plugin(id) ON DELETE SET NULL,
  ADD COLUMN source_name text,
  ADD CONSTRAINT message_author CHECK ((author_id IS NULL) = (source_name IS NOT NULL)
                                       AND (source_plugin_id IS NULL OR author_id IS NULL));
CREATE INDEX message_source ON message (source_plugin_id, created_at) WHERE source_plugin_id IS NOT NULL;
CREATE POLICY message_insert_own ON message AS RESTRICTIVE FOR INSERT TO cf_api WITH CHECK (author_id = cf_member());

CREATE FUNCTION cf_plugin_channels() RETURNS TABLE (plugin_id uuid, conversation_id uuid, rudel_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.id, c.id, r.id, r.name
  FROM plugin p JOIN rudel r ON r.id = ANY (cf_plugin_groups(p.id))
  JOIN conversation c ON c.rudel_id = r.id AND c.kind = 'channel'
  WHERE p.account_id = cf_integration() AND p.status = 'enabled'
$$;

-- Eine Nachricht, die das Plugin mit @Name nennt oder auf eine von ihm antwortet
CREATE FUNCTION cf_plugin_message(p_id uuid)
RETURNS TABLE (id uuid, conversation_id uuid, rudel_id uuid, body text, reply_to_id uuid, created_at timestamptz,
               edited_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id, m.conversation_id, h.rudel_id, m.body, a.id, m.created_at, m.edited_at
  FROM message m JOIN cf_plugin_channels() h ON h.conversation_id = m.conversation_id
  LEFT JOIN message a ON a.id = m.reply_to_id AND a.source_plugin_id = h.plugin_id
  WHERE m.id = p_id AND m.author_id IS NOT NULL AND m.system_type IS NULL AND m.deleted_at IS NULL
    AND m.moderation_state = 'none' AND (m.expires_at IS NULL OR m.expires_at > now())
    AND (a.id IS NOT NULL OR m.mention_ids ? h.plugin_id::text)
$$;

-- false: Kanal nicht freigegeben, oder die Nachricht, auf die geantwortet wird, steht dort nicht
CREATE FUNCTION cf_plugin_message_add(p_id uuid, p_conversation uuid, p_body text, p_reply uuid, p_name text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE p uuid;
BEGIN
  SELECT plugin_id INTO p FROM cf_plugin_channels() WHERE conversation_id = p_conversation;
  IF p IS NULL OR (p_reply IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM message WHERE id = p_reply AND conversation_id = p_conversation AND deleted_at IS NULL
        AND (source_plugin_id = p OR EXISTS (SELECT 1 FROM cf_plugin_message(p_reply))))) THEN
    RETURN false;
  END IF;
  INSERT INTO message (id, conversation_id, source_plugin_id, source_name, body, reply_to_id)
  VALUES (p_id, p_conversation, p, p_name, p_body, p_reply);
  UPDATE conversation SET last_message_at = now(), updated_at = now() WHERE id = p_conversation;
  RETURN true;
END
$$;

CREATE FUNCTION cf_plugin_message_drop(p_id uuid) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE message m SET deleted_at = now(), deleted_body = body, body = '', updated_at = now()
  FROM plugin p WHERE m.id = p_id AND m.source_plugin_id = p.id AND p.account_id = cf_integration()
    AND p.status = 'enabled' AND m.deleted_at IS NULL
  RETURNING m.conversation_id
$$;

-- Für die Mengen, auch gelöschte: Löschen schafft keinen neuen Platz
CREATE FUNCTION cf_plugin_messages_since(p_since timestamptz)
RETURNS TABLE (id uuid, conversation_id uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id, m.conversation_id, m.created_at FROM message m JOIN plugin p ON p.id = m.source_plugin_id
  WHERE p.account_id = cf_integration() AND m.created_at > p_since ORDER BY m.created_at
$$;
""")
    names = ", ".join(FUNCTIONS)
    op.execute(f"REVOKE ALL ON FUNCTION {names} FROM PUBLIC, cf_api, cf_worker; "
               f"GRANT EXECUTE ON FUNCTION {names} TO cf_api")


def downgrade() -> None:
    for f in reversed(FUNCTIONS):
        op.execute(f"DROP FUNCTION {f}")
    op.execute("""
DROP POLICY message_insert_own ON message;
UPDATE message SET reply_to_id = NULL WHERE reply_to_id IN (SELECT id FROM message WHERE author_id IS NULL);
DELETE FROM message_reaction WHERE message_id IN (SELECT id FROM message WHERE author_id IS NULL);
DELETE FROM message WHERE author_id IS NULL;
ALTER TABLE message DROP CONSTRAINT message_author, DROP COLUMN source_name, DROP COLUMN source_plugin_id,
  ALTER COLUMN author_id SET NOT NULL;
""")
