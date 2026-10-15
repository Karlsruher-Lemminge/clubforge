"""Neuigkeiten (SPEC.md § 3.9 F-NEWS-01/02, SPEC-v2 § 2.3, § 4.5).

- news_post: Titel, Text (Markdown-light), Zielgruppe `club` oder `rudel` (Ziel-Rudel in news_post_rudel), „angeheftet
  bis“, „Wichtig“, „Kommentare erlaubt“. Entwurf und geplant = `published = false` (geplant: `publish_at` gesetzt);
  veröffentlicht setzt der Command bzw. der Worker-Job `news.publish_due` zum geplanten Zeitpunkt (Streams kennen kein
  `now()`). Anhänge kommen mit der Funktion „Anhänge“ als `attachment(owner_type = 'news_post')`; hier keine Spalten.
- Zielgruppen-Spalten wie bei `event` (Migration 0003), gepflegt von Triggern, nie ausgeliefert: `aud_club`,
  `aud_rudel` nur, solange veröffentlicht; Entwürfe sieht nur die verfassende Person (Stream nach `author_id`).
  `rudel_ids` ist die Anzeige-Kopie der Ziel-Rudel (wie `event.rudel_ids`, 0012), auch für Entwürfe.
- news_reaction: Reaktionen mit stabiler ID, Bucket-Schlüssel der Neuigkeit per Trigger; `aud_members` = verfassende
  Person, damit sie Reaktionen und Kommentare auch ohne Zielgruppe bekommt (Spalte nie ausgeliefert).
- Kommentare: Unterhaltung `kind = 'news'` (entsteht mit dem ersten Kommentar, wie der Event-Chat), Zielgruppe wie die
  Neuigkeit plus die verfassende Person (`aud_members`). Nachrichten und Reaktionen erben die Spalten über die
  vorhandenen Trigger (0007) und reisen in den Streams der Termine mit, die nur nach `aud_*` filtern.
- club_role.may_send_important: welche Vereinsrolle „Wichtig“ verschicken darf (SPEC.md § 4.3: Vorstand).

Gemeinsame Funktionen und Constraints der Unterhaltungen werden ersetzt: der Stand aus 0014 (Mitfahrten; 0015 ändert
sie nicht) plus je ein abgegrenzter Block „Neuigkeiten (0016)“. Ersetzt: conversation_kind_check,
conversation_scope_check, cf_my_conversation_ids, cf_conversation_readers (Stand 0014), cf_trg_conversation_insert
(Stand 0007). Kommentar-Unterhaltungen haben participant_ids '[]', die Nachrichten-RLS aus 0014 schränkt sie also nicht
ein. Umfragen (0015) gibt es in Kommentaren nicht (der Command lehnt sie ab).

Revision ID: 0016
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0016"
down_revision = "0015"

NEW_TABLES = ["news_post", "news_post_rudel", "news_reaction"]

SCHEMA = """
ALTER TABLE club_role ADD COLUMN may_send_important boolean NOT NULL DEFAULT false;
UPDATE club_role SET may_send_important = true WHERE name = 'Vorstand';

CREATE TABLE news_post (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  audience text NOT NULL CHECK (audience IN ('club', 'rudel')),
  pinned_until timestamptz,
  important boolean NOT NULL DEFAULT false,
  comments_enabled boolean NOT NULL DEFAULT true,
  publish_at timestamptz,
  published boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  author_id uuid NOT NULL REFERENCES member(id),
  edited_at timestamptz,
  rudel_ids jsonb NOT NULL DEFAULT '[]',
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (published = (published_at IS NOT NULL))
);
CREATE INDEX news_post_author ON news_post (author_id);
CREATE INDEX news_post_due ON news_post (publish_at) WHERE NOT published AND publish_at IS NOT NULL;

CREATE TABLE news_post_rudel (
  id uuid PRIMARY KEY,
  news_post_id uuid NOT NULL REFERENCES news_post(id) ON DELETE CASCADE,
  rudel_id uuid NOT NULL REFERENCES rudel(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (news_post_id, rudel_id)
);
CREATE INDEX ON news_post_rudel (rudel_id);

CREATE TABLE news_reaction (
  id uuid PRIMARY KEY,
  news_post_id uuid NOT NULL REFERENCES news_post(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  emoji text NOT NULL CHECK (length(emoji) BETWEEN 1 AND 16),
  created_at timestamptz NOT NULL DEFAULT now(),
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  aud_members jsonb NOT NULL DEFAULT '[]',
  UNIQUE (news_post_id, member_id, emoji)
);
CREATE INDEX ON news_reaction (news_post_id);

ALTER TABLE conversation ADD COLUMN news_post_id uuid REFERENCES news_post(id);
CREATE UNIQUE INDEX conversation_news_per_post ON conversation (news_post_id) WHERE kind = 'news';

ALTER TABLE conversation DROP CONSTRAINT conversation_kind_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_scope_check;
ALTER TABLE conversation ADD CONSTRAINT conversation_kind_check CHECK (kind IN ('channel', 'topic', 'event', 'dm', 'ride'
  -- Neuigkeiten (0016)
  , 'news'
  ));
ALTER TABLE conversation ADD CONSTRAINT conversation_scope_check CHECK (
  (kind IN ('channel', 'topic') AND rudel_id IS NOT NULL AND occurrence_id IS NULL AND ride_id IS NULL
   AND news_post_id IS NULL)
  OR (kind = 'event' AND occurrence_id IS NOT NULL AND rudel_id IS NULL AND ride_id IS NULL AND news_post_id IS NULL)
  OR (kind = 'dm' AND rudel_id IS NULL AND occurrence_id IS NULL AND ride_id IS NULL AND news_post_id IS NULL)
  OR (kind = 'ride' AND ride_id IS NOT NULL AND rudel_id IS NULL AND occurrence_id IS NULL AND news_post_id IS NULL)
  -- Neuigkeiten (0016)
  OR (kind = 'news' AND news_post_id IS NOT NULL AND rudel_id IS NULL AND occurrence_id IS NULL AND ride_id IS NULL));

CREATE INDEX news_post_search ON news_post USING paradedb
  (id, (title::pdb.simple('stemmer=german')), (body::pdb.simple('stemmer=german')));
"""

FUNCTIONS = """
-- Neuigkeiten, die ich sehen darf (F-NEWS-02): eigene (auch Entwürfe und geplante), veröffentlichte an den Verein,
-- veröffentlichte an eines meiner Rudel. Ohne Mitglieds-Kontext nichts.
CREATE FUNCTION cf_visible_news_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT id FROM news_post WHERE author_id = cf_member()
  UNION SELECT id FROM news_post WHERE published AND audience = 'club' AND cf_member() IS NOT NULL
  UNION SELECT p.id FROM news_post p JOIN news_post_rudel pr ON pr.news_post_id = p.id
        JOIN rudel_membership rm ON rm.rudel_id = pr.rudel_id
        WHERE p.published AND p.audience = 'rudel' AND rm.member_id = cf_member()
$$;

-- Empfänger einer Neuigkeit (Bestätigung „an N Personen senden?“, Benachrichtigungen): aktive Mitglieder der
-- Zielgruppe. Ziel-Rudel als Parameter, damit die Zahl schon vor dem Speichern feststeht.
CREATE FUNCTION cf_news_audience(aud text, rudel uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT id FROM member WHERE status = 'active' AND aud = 'club'
  UNION SELECT m.id FROM member m JOIN rudel_membership rm ON rm.member_id = m.id
        WHERE m.status = 'active' AND aud = 'rudel' AND rm.rudel_id = ANY (rudel)
$$;

-- Zielgruppen-Spalten einer Neuigkeit, ihrer Reaktionen und ihrer Kommentar-Unterhaltung; schreibt nur Änderungen
CREATE FUNCTION cf_refresh_news_row(n uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  p record; ids jsonb; club boolean; rud jsonb; author jsonb;
BEGIN
  SELECT id, audience, published, author_id INTO p FROM news_post WHERE id = n;
  IF NOT FOUND THEN RETURN; END IF;
  ids := CASE WHEN p.audience = 'rudel'
              THEN cf_json_ids(ARRAY(SELECT rudel_id::text FROM news_post_rudel WHERE news_post_id = n)) ELSE '[]' END;
  club := p.published AND p.audience = 'club';
  rud := CASE WHEN p.published THEN ids ELSE '[]' END;
  author := CASE WHEN p.published THEN jsonb_build_array(p.author_id::text) ELSE '[]' END;
  UPDATE news_post SET rudel_ids = ids, aud_club = club, aud_rudel = rud
  WHERE id = n AND (rudel_ids, aud_club, aud_rudel) IS DISTINCT FROM (ids, club, rud);
  UPDATE news_reaction SET aud_club = club, aud_rudel = rud, aud_members = author
  WHERE news_post_id = n AND (aud_club, aud_rudel, aud_members) IS DISTINCT FROM (club, rud, author);
  UPDATE conversation SET aud_club = club, aud_rudel = rud, aud_members = author
  WHERE news_post_id = n AND kind = 'news'
    AND (aud_club, aud_rudel, aud_members) IS DISTINCT FROM (club, rud, author);
END
$$;

CREATE FUNCTION cf_trg_news_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN PERFORM cf_refresh_news_row(NEW.id); RETURN NULL; END $$;

CREATE FUNCTION cf_trg_news_post_rudel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM cf_refresh_news_row(OLD.news_post_id); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM cf_refresh_news_row(NEW.news_post_id); END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_news_reaction_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT aud_club, aud_rudel, CASE WHEN published THEN jsonb_build_array(author_id::text) ELSE '[]' END
    INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members FROM news_post WHERE id = NEW.news_post_id;
  RETURN NEW;
END
$$;

-- Gelöschte Neuigkeit: die Kommentare gehen mit (wie der Event-Chat eines gelöschten Termins, 0007)
CREATE FUNCTION cf_trg_news_post_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE c uuid;
BEGIN
  SELECT id INTO c FROM conversation WHERE news_post_id = OLD.id AND kind = 'news';
  IF c IS NOT NULL THEN
    DELETE FROM message_reaction WHERE conversation_id = c;
    UPDATE message SET reply_to_id = NULL WHERE conversation_id = c AND reply_to_id IS NOT NULL;
    DELETE FROM message WHERE conversation_id = c;
    DELETE FROM conversation WHERE id = c;
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER news_post_audience AFTER INSERT OR UPDATE OF published, audience ON news_post
  FOR EACH ROW EXECUTE FUNCTION cf_trg_news_post();
CREATE TRIGGER news_post_rudel_audience AFTER INSERT OR UPDATE OR DELETE ON news_post_rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_news_post_rudel();
CREATE TRIGGER news_reaction_scope BEFORE INSERT ON news_reaction
  FOR EACH ROW EXECUTE FUNCTION cf_trg_news_reaction_insert();
CREATE TRIGGER news_post_delete BEFORE DELETE ON news_post
  FOR EACH ROW EXECUTE FUNCTION cf_trg_news_post_delete();

-- ---------------------------------------------------------------- Unterhaltungen (Stand 0014 + Neuigkeiten)

CREATE OR REPLACE FUNCTION cf_my_conversation_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT id FROM conversation WHERE rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))
  UNION SELECT id FROM conversation WHERE kind = 'event' AND cf_member() IS NOT NULL
        AND occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
  UNION SELECT id FROM conversation WHERE kind = 'dm' AND participant_ids ? cf_member()::text
  -- Mitfahrten (0014)
  UNION SELECT id FROM conversation WHERE kind = 'ride' AND participant_ids ? cf_member()::text
  -- Neuigkeiten (0016): Kommentare zu sichtbaren, veröffentlichten Neuigkeiten
  UNION SELECT c.id FROM conversation c JOIN news_post p ON p.id = c.news_post_id
        WHERE c.kind = 'news' AND p.published AND p.id = ANY (ARRAY(SELECT cf_visible_news_ids()))
$$;

CREATE OR REPLACE FUNCTION cf_conversation_readers(conv uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT m.id FROM conversation c JOIN member m ON m.status = 'active' WHERE c.id = conv AND (
    (c.kind IN ('channel', 'topic') AND EXISTS (SELECT 1 FROM rudel_membership rm
                                                WHERE rm.rudel_id = c.rudel_id AND rm.member_id = m.id))
    OR (c.kind = 'dm' AND c.participant_ids ? m.id::text)
    -- Mitfahrten (0014)
    OR (c.kind = 'ride' AND cf_ride_people(c.ride_id) ? m.id::text)
    OR (c.kind = 'event' AND (c.aud_club OR c.aud_members ? m.id::text OR c.aud_always ? m.id::text
        OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND c.aud_rudel ? rm.rudel_id::text)))
    -- Neuigkeiten (0016): Zielgruppe der Neuigkeit und die verfassende Person (aud_members)
    OR (c.kind = 'news' AND (c.aud_club OR c.aud_members ? m.id::text
        OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND c.aud_rudel ? rm.rudel_id::text))))
$$;

CREATE OR REPLACE FUNCTION cf_trg_conversation_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NEW.kind = 'event' THEN
    SELECT aud_club, aud_rudel, aud_members, aud_always
      INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always
      FROM occurrence WHERE id = NEW.occurrence_id;
  END IF;
  -- Neuigkeiten (0016)
  IF NEW.kind = 'news' THEN
    SELECT aud_club, aud_rudel, CASE WHEN published THEN jsonb_build_array(author_id::text) ELSE '[]' END
      INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members
      FROM news_post WHERE id = NEW.news_post_id;
  END IF;
  RETURN NEW;
END
$$;
"""

POLICIES = [
    ("news_post", "id = ANY (ARRAY(SELECT cf_visible_news_ids()))"),
    ("news_post_rudel", "news_post_id = ANY (ARRAY(SELECT cf_visible_news_ids()))"),
    ("news_reaction", "news_post_id = ANY (ARRAY(SELECT cf_visible_news_ids()))"),
]


def _functions_of(filename: str, names: tuple[str, ...]) -> str:
    """Funktionsstände aus einer älteren Migration für den Downgrade (Hilfsfunktion aus 0014)."""
    spec = importlib.util.spec_from_file_location("m0014", Path(__file__).parent / "0014_rides.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod._functions_of(filename, names)


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table, check in POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")


def downgrade() -> None:
    # Kommentare zu Neuigkeiten gehen mit
    op.execute("""
DELETE FROM message_reaction WHERE conversation_id IN (SELECT id FROM conversation WHERE kind = 'news');
UPDATE message SET reply_to_id = NULL WHERE conversation_id IN (SELECT id FROM conversation WHERE kind = 'news');
DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE kind = 'news');
DELETE FROM conversation WHERE kind = 'news';
""")
    op.execute(_functions_of("0014_rides.py", ("cf_my_conversation_ids", "cf_conversation_readers")))
    op.execute(_functions_of("0007_conversations.py", ("cf_trg_conversation_insert",)))
    op.execute("""
ALTER TABLE conversation DROP CONSTRAINT conversation_scope_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_kind_check;
ALTER TABLE conversation ADD CONSTRAINT conversation_kind_check
  CHECK (kind IN ('channel', 'topic', 'event', 'dm', 'ride'));
ALTER TABLE conversation ADD CONSTRAINT conversation_scope_check CHECK (
  (kind IN ('channel', 'topic') AND rudel_id IS NOT NULL AND occurrence_id IS NULL AND ride_id IS NULL)
  OR (kind = 'event' AND occurrence_id IS NOT NULL AND rudel_id IS NULL AND ride_id IS NULL)
  OR (kind = 'dm' AND rudel_id IS NULL AND occurrence_id IS NULL AND ride_id IS NULL)
  OR (kind = 'ride' AND ride_id IS NOT NULL AND rudel_id IS NULL AND occurrence_id IS NULL));
DROP INDEX conversation_news_per_post;
ALTER TABLE conversation DROP COLUMN news_post_id;
""")
    for t in reversed(NEW_TABLES):  # entfernt die Tabellen auch aus der Publication
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP FUNCTION cf_trg_news_post(), cf_trg_news_post_rudel(), cf_trg_news_reaction_insert(), cf_trg_news_post_delete(),
  cf_refresh_news_row(uuid), cf_news_audience(text, uuid[]), cf_visible_news_ids();
ALTER TABLE club_role DROP COLUMN may_send_important;
""")
