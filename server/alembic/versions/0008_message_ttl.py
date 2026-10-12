"""Selbstlöschende Nachrichten (SPEC.md F-CHAT-09, SPEC-v2 § 4.5/4.6).

- conversation.message_ttl: Frist für neue Nachrichten (interval, NULL = aus), nur 1, 7, 30, 90, 365 Tage.
- message.expires_at: setzt der Server beim Einfügen (`now() + message_ttl`, Trigger `message_scope`) und schreibt die
  Frist damit an der Nachricht fest. Bearbeiten und spätere Änderungen der Einstellung berühren sie nicht.
  Systemnachrichten (`system_type`) laufen nie ab. Teilindex für den Löschjob des Workers.
- message.system_type: Systemnachrichten wie `ttl_changed` (body = Tage, '0' = aus).
- Löschjob: `reply_to_id` darf ins Leere zeigen (Fremdschlüssel entfällt); die App zeigt dann „Nachricht nicht mehr
  verfügbar“. Reaktionen gehen per Kaskade mit.
- notification.message_id: damit der Löschjob die Vorschau von Glocke-Einträgen leeren kann.
- cf_before_message_expiry(ids): Haken für P6 (Meldungen halten vor dem Löschen eine Kopie, F-CHAT-09 AK6).

Revision ID: 0008
"""

from alembic import op

revision = "0008"
down_revision = "0007"

SCHEMA = """
ALTER TABLE conversation ADD COLUMN message_ttl interval
  CHECK (message_ttl IS NULL OR message_ttl IN ('1 day', '7 days', '30 days', '90 days', '365 days'));
ALTER TABLE message ADD COLUMN expires_at timestamptz, ADD COLUMN system_type text;
CREATE INDEX message_expires ON message (expires_at) WHERE expires_at IS NOT NULL;
ALTER TABLE notification ADD COLUMN message_id uuid;
CREATE INDEX notification_message ON notification (message_id) WHERE message_id IS NOT NULL;

ALTER TABLE message DROP CONSTRAINT message_reply_to_id_fkey;
ALTER TABLE message_reaction DROP CONSTRAINT message_reaction_message_id_fkey;
ALTER TABLE message_reaction ADD CONSTRAINT message_reaction_message_id_fkey FOREIGN KEY (message_id)
  REFERENCES message(id) ON DELETE CASCADE;
"""

FUNCTIONS = """
-- wie in 0007, dazu die Frist: festgeschrieben beim Einfügen, Werte vom Aufrufer zählen nicht
CREATE OR REPLACE FUNCTION cf_trg_message_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE ttl interval;
BEGIN
  SELECT c.rudel_id, c.participant_ids, c.aud_club, c.aud_rudel, c.aud_members, c.aud_always, c.message_ttl
    INTO NEW.rudel_id, NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, ttl
    FROM conversation c WHERE c.id = NEW.conversation_id;
  NEW.expires_at := CASE WHEN NEW.system_type IS NULL AND ttl IS NOT NULL THEN now() + ttl END;
  RETURN NEW;
END
$$;

-- Haken für P6 (Meldungen, F-CHAT-09 AK6): Der Löschjob ruft ihn mit den IDs auf, bevor er sie hart löscht.
-- P6 legt hier die Kopie von Inhalt und Anhängen für gemeldete Nachrichten ab. Bis dahin tut er nichts.
CREATE FUNCTION cf_before_message_expiry(ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  NULL;
END
$$;
"""

OLD_SCOPE = """
CREATE OR REPLACE FUNCTION cf_trg_message_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT c.rudel_id, c.participant_ids, c.aud_club, c.aud_rudel, c.aud_members, c.aud_always
    INTO NEW.rudel_id, NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always
    FROM conversation c WHERE c.id = NEW.conversation_id;
  RETURN NEW;
END
$$;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_before_message_expiry(uuid[])")
    op.execute(OLD_SCOPE)
    op.execute("""
DELETE FROM message WHERE system_type IS NOT NULL;
ALTER TABLE message_reaction DROP CONSTRAINT message_reaction_message_id_fkey;
ALTER TABLE message_reaction ADD CONSTRAINT message_reaction_message_id_fkey FOREIGN KEY (message_id)
  REFERENCES message(id);
UPDATE message SET reply_to_id = NULL WHERE reply_to_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM message p WHERE p.id = message.reply_to_id);
ALTER TABLE message ADD CONSTRAINT message_reply_to_id_fkey FOREIGN KEY (reply_to_id) REFERENCES message(id);
DROP INDEX notification_message;
ALTER TABLE notification DROP COLUMN message_id;
DROP INDEX message_expires;
ALTER TABLE message DROP COLUMN system_type, DROP COLUMN expires_at;
ALTER TABLE conversation DROP COLUMN message_ttl;
""")
