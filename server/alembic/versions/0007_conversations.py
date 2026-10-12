"""Unterhaltungen: Themen, Event-Chats, Direktnachrichten, Lesestand, Blockieren (SPEC.md F-CHAT-01…06, SPEC-v2 § 2.3).

- conversation: Arten `channel`, `topic`, `event`, `dm`. Themen und Kanäle tragen `rudel_id`, Event-Chats
  `occurrence_id` (genau einer pro Termin), Direktnachrichten `participant_ids` (jsonb, aktuelle Beteiligte).
- Bucket-Schlüssel stehen auf jeder synchronisierten Zeile (ADR 0001, Befund 2; Docstring von 0003):
  `rudel_id` (Kanal/Thema) → ein Bucket pro Rudel, `participant_ids` (DM) → ein Bucket pro Person, `aud_*`
  (Event-Chat, wie beim Termin; nie ausgeliefert). `message` und `message_reaction` übernehmen den Schlüssel per
  Trigger von ihrer Unterhaltung; ändert sich die Zielgruppe der Unterhaltung, ziehen die Zeilen nach.
- Event-Chat: Zielgruppe = Zielgruppe des Termins (Trigger auf `occurrence`). Lesen und Schreiben: wer den Termin sieht.
  RLS fragt dagegen `cf_visible_occurrence_ids()`, nicht die `aud_*`-Spalten: Sync und RLS bleiben unabhängig, der
  Contract-Test vergleicht beide mit authz.py.
- conversation_participant: Lesestand, Stummschaltung, Archiv – nur für die Person selbst sichtbar (keine
  Lesebestätigungen, F-CHAT-04 AK3). Für Kanäle und Themen legen Trigger die Zeilen an (Lesestand = Beitritt bzw.
  Anlage), für Event-Chats und DMs entstehen sie lazy; fehlt die Zeile, ist alles ungelesen.
  Die Mitglieder einer DM stehen nur in `conversation.participant_ids`.
- member_block: eigene Blockaden (nur für die blockierende Person sichtbar).
- message: `mention_ids` (jsonb, Member-IDs oder `*` für @alle), `deleted_by`; `deleted_body` hält den Text einer
  gelöschten Nachricht 30 Tage vor (Worker), `body` ist dann leer und geht so nicht mehr aufs Gerät.

Revision ID: 0007
"""

from alembic import op

revision = "0007"
down_revision = "0006"

NEW_TABLES = ["conversation_participant", "member_block"]
AUD = """
  ADD COLUMN aud_club boolean NOT NULL DEFAULT false,
  ADD COLUMN aud_rudel jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN aud_members jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN aud_always jsonb NOT NULL DEFAULT '[]'"""

SCHEMA = f"""
ALTER TABLE conversation DROP CONSTRAINT conversation_kind_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_check;
ALTER TABLE conversation
  ADD COLUMN occurrence_id uuid REFERENCES occurrence(id),
  ADD COLUMN locked boolean NOT NULL DEFAULT false,
  ADD COLUMN admins_only_post boolean NOT NULL DEFAULT false,
  ADD COLUMN created_by uuid REFERENCES member(id),
  ADD COLUMN participant_ids jsonb NOT NULL DEFAULT '[]',
  {AUD.strip()};
ALTER TABLE conversation ADD CONSTRAINT conversation_kind_check CHECK (kind IN ('channel', 'topic', 'event', 'dm'));
ALTER TABLE conversation ADD CONSTRAINT conversation_scope_check CHECK (
  (kind IN ('channel', 'topic') AND rudel_id IS NOT NULL AND occurrence_id IS NULL)
  OR (kind = 'event' AND occurrence_id IS NOT NULL AND rudel_id IS NULL)
  OR (kind = 'dm' AND rudel_id IS NULL AND occurrence_id IS NULL));
ALTER TABLE conversation ADD CONSTRAINT conversation_subject_check CHECK (length(subject) <= 120);
CREATE UNIQUE INDEX conversation_event_per_occurrence ON conversation (occurrence_id) WHERE kind = 'event';
CREATE INDEX conversation_rudel ON conversation (rudel_id) WHERE rudel_id IS NOT NULL;
CREATE INDEX conversation_participants ON conversation USING gin (participant_ids);

ALTER TABLE message
  ADD COLUMN mention_ids jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN deleted_by uuid REFERENCES member(id),
  ADD COLUMN deleted_body text,
  ADD COLUMN rudel_id uuid,
  ADD COLUMN participant_ids jsonb NOT NULL DEFAULT '[]',
  {AUD.strip()};
ALTER TABLE message_reaction
  ADD COLUMN rudel_id uuid,
  ADD COLUMN participant_ids jsonb NOT NULL DEFAULT '[]',
  {AUD.strip()};

CREATE TABLE conversation_participant (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  last_read_message_id uuid,
  last_read_at timestamptz,
  muted boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, member_id)
);
CREATE INDEX ON conversation_participant (member_id);

CREATE TABLE member_block (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  blocked_member_id uuid NOT NULL REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, blocked_member_id),
  CHECK (member_id <> blocked_member_id)
);
CREATE INDEX ON member_block (blocked_member_id);
"""

FUNCTIONS = """
-- Mengen der Unterhaltungen, die ich lesen darf (RLS): Kanäle und Themen meiner Rudel, Event-Chats sichtbarer Termine
-- (gleiche Regel wie der Termin, F-CHAT-05), Direktnachrichten, an denen ich beteiligt bin.
CREATE OR REPLACE FUNCTION cf_my_conversation_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT id FROM conversation WHERE rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))
  UNION SELECT id FROM conversation WHERE kind = 'event' AND cf_member() IS NOT NULL
        AND occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
  UNION SELECT id FROM conversation WHERE kind = 'dm' AND participant_ids ? cf_member()::text
$$;

-- Wer eine Unterhaltung lesen kann (Erwähnungen prüfen, Benachrichtigungen): nach den Regeln aus F-CHAT-01.
-- Event-Chats über ihre Zielgruppen-Spalten, die dem Termin folgen.
CREATE FUNCTION cf_conversation_readers(conv uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT m.id FROM conversation c JOIN member m ON m.status = 'active' WHERE c.id = conv AND (
    (c.kind IN ('channel', 'topic') AND EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = c.rudel_id AND rm.member_id = m.id))
    OR (c.kind = 'dm' AND c.participant_ids ? m.id::text)
    OR (c.kind = 'event' AND (c.aud_club OR c.aud_members ? m.id::text OR c.aud_always ? m.id::text
        OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND c.aud_rudel ? rm.rudel_id::text))))
$$;

-- Hat eine der Personen m die Person actor blockiert? (Command-Prüfung; die API sieht fremde Blockaden nicht)
CREATE FUNCTION cf_blocked_by_any(actor uuid, others uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM member_block WHERE blocked_member_id = actor AND member_id = ANY (others)) $$;

CREATE FUNCTION cf_trg_conversation_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NEW.kind = 'event' THEN
    SELECT aud_club, aud_rudel, aud_members, aud_always
      INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always
      FROM occurrence WHERE id = NEW.occurrence_id;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_conversation_participants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at)
  SELECT md5('conversation_participant/' || NEW.id || '/' || member_id)::uuid, NEW.id, member_id, now()
  FROM rudel_membership WHERE rudel_id = NEW.rudel_id
  ON CONFLICT (conversation_id, member_id) DO NOTHING;
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_membership_participants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at)
    SELECT md5('conversation_participant/' || c.id || '/' || NEW.member_id)::uuid, c.id, NEW.member_id, now()
    FROM conversation c WHERE c.rudel_id = NEW.rudel_id
    ON CONFLICT (conversation_id, member_id) DO NOTHING;
  ELSE
    DELETE FROM conversation_participant cp USING conversation c
    WHERE c.id = cp.conversation_id AND c.rudel_id = OLD.rudel_id AND cp.member_id = OLD.member_id;
  END IF;
  RETURN NULL;
END
$$;

-- Nachrichten und Reaktionen übernehmen den Bucket-Schlüssel ihrer Unterhaltung bzw. Nachricht
CREATE FUNCTION cf_trg_message_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT c.rudel_id, c.participant_ids, c.aud_club, c.aud_rudel, c.aud_members, c.aud_always
    INTO NEW.rudel_id, NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always
    FROM conversation c WHERE c.id = NEW.conversation_id;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION cf_trg_reaction_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT conversation_id, in_window, rudel_id, participant_ids, aud_club, aud_rudel, aud_members, aud_always
    INTO NEW.conversation_id, NEW.in_window, NEW.rudel_id, NEW.participant_ids, NEW.aud_club, NEW.aud_rudel,
         NEW.aud_members, NEW.aud_always
    FROM message WHERE id = NEW.message_id;
  RETURN NEW;
END
$$;

-- Ändert sich die Zielgruppe einer Unterhaltung (Beteiligte einer DM, Termin), ziehen ihre Zeilen nach
CREATE FUNCTION cf_trg_conversation_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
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

-- Event-Chat: Zielgruppe des Termins
CREATE FUNCTION cf_trg_occurrence_chat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE conversation SET aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members,
                          aud_always = NEW.aud_always
  WHERE occurrence_id = NEW.id AND kind = 'event'
        AND (aud_club, aud_rudel, aud_members, aud_always)
            IS DISTINCT FROM (NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  RETURN NULL;
END
$$;

-- Fällt ein Termin endgültig weg (Serie gekürzt), geht sein Chat mit
CREATE FUNCTION cf_trg_occurrence_chat_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE c uuid;
BEGIN
  SELECT id INTO c FROM conversation WHERE occurrence_id = OLD.id AND kind = 'event';
  IF c IS NOT NULL THEN
    DELETE FROM message_reaction WHERE conversation_id = c;
    DELETE FROM message WHERE conversation_id = c;
    DELETE FROM conversation WHERE id = c;
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER conversation_insert BEFORE INSERT ON conversation
  FOR EACH ROW EXECUTE FUNCTION cf_trg_conversation_insert();
CREATE TRIGGER conversation_participants AFTER INSERT ON conversation
  FOR EACH ROW WHEN (NEW.rudel_id IS NOT NULL) EXECUTE FUNCTION cf_trg_conversation_participants();
CREATE TRIGGER conversation_scope AFTER UPDATE OF participant_ids, aud_club, aud_rudel, aud_members, aud_always ON conversation
  FOR EACH ROW EXECUTE FUNCTION cf_trg_conversation_scope();
CREATE TRIGGER membership_participants AFTER INSERT OR DELETE ON rudel_membership
  FOR EACH ROW EXECUTE FUNCTION cf_trg_membership_participants();
CREATE TRIGGER message_scope BEFORE INSERT ON message
  FOR EACH ROW EXECUTE FUNCTION cf_trg_message_scope();
CREATE TRIGGER occurrence_chat AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_chat();
CREATE TRIGGER occurrence_chat_delete BEFORE DELETE ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_chat_delete();
"""

# Bestehende Kanäle: Bucket-Schlüssel auf die Zeilen, Lesestand "gelesen" für alle heutigen Mitglieder
BACKFILL = """
UPDATE message m SET rudel_id = c.rudel_id FROM conversation c WHERE c.id = m.conversation_id AND m.rudel_id IS NULL;
UPDATE message_reaction r SET rudel_id = m.rudel_id FROM message m WHERE m.id = r.message_id AND r.rudel_id IS NULL;
INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at)
SELECT md5('conversation_participant/' || c.id || '/' || rm.member_id)::uuid, c.id, rm.member_id, now()
FROM conversation c JOIN rudel_membership rm ON rm.rudel_id = c.rudel_id
ON CONFLICT (conversation_id, member_id) DO NOTHING;
"""

NEW_POLICIES = [
    ("conversation_participant", "member_id = cf_member()"),
    ("member_block", "member_id = cf_member()"),
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(BACKFILL)
    for table, check in NEW_POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK ({check})")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK ({check})")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")


def downgrade() -> None:
    # Alles, was kein Kanal ist, geht mit (die Tabellen unten verlieren ihre Spalten)
    op.execute("""
DROP TRIGGER occurrence_chat_delete ON occurrence;
DROP TRIGGER occurrence_chat ON occurrence;
DROP TRIGGER message_scope ON message;
DROP TRIGGER membership_participants ON rudel_membership;
DROP TRIGGER conversation_scope ON conversation;
DROP TRIGGER conversation_participants ON conversation;
DROP TRIGGER conversation_insert ON conversation;
""")
    for t in reversed(NEW_TABLES):  # entfernt die Tabellen auch aus der Publication
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DELETE FROM message_reaction WHERE conversation_id IN (SELECT id FROM conversation WHERE kind <> 'channel');
UPDATE message SET reply_to_id = NULL WHERE conversation_id IN (SELECT id FROM conversation WHERE kind <> 'channel');
DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE kind <> 'channel');
DELETE FROM conversation WHERE kind <> 'channel';
DROP INDEX conversation_participants;
DROP INDEX conversation_rudel;
DROP INDEX conversation_event_per_occurrence;
ALTER TABLE conversation DROP CONSTRAINT conversation_subject_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_scope_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_kind_check;
ALTER TABLE conversation
  DROP COLUMN occurrence_id, DROP COLUMN locked, DROP COLUMN admins_only_post, DROP COLUMN created_by,
  DROP COLUMN participant_ids, DROP COLUMN aud_club, DROP COLUMN aud_rudel, DROP COLUMN aud_members,
  DROP COLUMN aud_always;
ALTER TABLE conversation ADD CONSTRAINT conversation_kind_check CHECK (kind IN ('channel'));
ALTER TABLE conversation ADD CONSTRAINT conversation_check CHECK (kind <> 'channel' OR rudel_id IS NOT NULL);
ALTER TABLE message
  DROP COLUMN mention_ids, DROP COLUMN deleted_by, DROP COLUMN deleted_body, DROP COLUMN rudel_id, DROP COLUMN participant_ids,
  DROP COLUMN aud_club, DROP COLUMN aud_rudel, DROP COLUMN aud_members, DROP COLUMN aud_always;
ALTER TABLE message_reaction
  DROP COLUMN rudel_id, DROP COLUMN participant_ids,
  DROP COLUMN aud_club, DROP COLUMN aud_rudel, DROP COLUMN aud_members, DROP COLUMN aud_always;

CREATE OR REPLACE FUNCTION cf_trg_reaction_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT conversation_id, in_window INTO NEW.conversation_id, NEW.in_window FROM message WHERE id = NEW.message_id;
  RETURN NEW;
END
$$;
CREATE OR REPLACE FUNCTION cf_my_conversation_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT id FROM conversation WHERE rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids())) $$;
DROP FUNCTION cf_trg_occurrence_chat_delete(), cf_trg_occurrence_chat(), cf_trg_conversation_scope(),
  cf_trg_message_scope(), cf_trg_membership_participants(), cf_trg_conversation_participants(),
  cf_trg_conversation_insert(), cf_blocked_by_any(uuid, uuid[]), cf_conversation_readers(uuid);
""")
