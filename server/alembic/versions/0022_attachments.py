"""Anhänge, Bilder und Strecken (SPEC.md F-EVT-10, F-EVT-11, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04, § 8.7;
SPEC-v2 § 2.3, § 4.5).

- file: das hochgeladene Objekt in S3 (`files/{yyyy}/{mm}/{id}/{variant}`), nur auf dem Server und nur für die
  hochladende Person sichtbar. Der Upload (REST) legt es an, `attachment.add` hängt es an. Nie angehängte Dateien und
  Dateien entfernter Anhänge löscht der Worker (`purge_after`); bei weich gelöschten Nachrichten erst nach 30 Tagen
  (F-CHAT-03 AK6).
- attachment: Anhang an Event, Termin, Nachricht, Neuigkeit oder Mitglied (Profilbild). Metadaten der Datei werden
  kopiert, damit nur diese Tabelle aufs Gerät muss. Bucket-Schlüssel und Fenster des Besitzers per Trigger
  (`cf_attachment_scope`), wie `message_reaction` und `poll`; Änderungen am Besitzer ziehen nach. `in_window_committed`
  trennt im Stream der Zusagen Termine (immer) von Nachrichten (nur im Fenster), weil Streams kein OR kennen.
- route: ausgewertete Strecke einer GPX-Datei (SPEC.md § 6 `route`), übernimmt Besitzer und Bucket-Spalten ihres
  Anhangs.
- Besitzer weg (Nachricht gelöscht oder abgelaufen, Termin, Event, Neuigkeit, Mitglied gelöscht): Anhänge und Strecken
  gehen mit, die Datei wird zum Löschen vorgemerkt.
- Profilbild: nur aktive Mitglieder (`aud_club` folgt `member.status`), wie das Verzeichnis.
- Melden (0021): `attachment` ist ein Meldeziel (`report_target_type`, `moderation.AttachmentTarget`), zuständig wie
  für den Besitzer. Prüfende lesen (auch die Anhänge gemeldeter Nachrichten und Neuigkeiten) und entfernen über
  DEFINER-Funktionen, weil sie den Inhalt oft nicht sehen. `cf_moderate_profile` (0021) nimmt jetzt das Profilbild mit;
  das ist die einzige ersetzte Funktion, die Rückmigration stellt sie wieder her.
- Die aufrufbaren DEFINER-Funktionen gehören nicht PUBLIC, nur cf_api darf die nötigen ausführen.

Revision ID: 0022
"""

from alembic import op

revision = "0022"
down_revision = "0021"

NEW_TABLES = ["attachment", "route"]
SCOPE_COLS = "rudel_id, participant_ids, aud_club, aud_rudel, aud_members, aud_always, in_window"
SCOPE = """
  conversation_id uuid,
  rudel_id uuid,
  participant_ids jsonb NOT NULL DEFAULT '[]',
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  aud_members jsonb NOT NULL DEFAULT '[]',
  aud_always jsonb NOT NULL DEFAULT '[]',
  in_window boolean NOT NULL DEFAULT true,
  in_window_committed boolean NOT NULL DEFAULT true"""
OWNER = "owner_type text NOT NULL CHECK (owner_type IN ('event', 'occurrence', 'message', 'news_post', 'member'))"

SCHEMA = f"""
CREATE TABLE file (
  id uuid PRIMARY KEY,
  uploaded_by uuid NOT NULL REFERENCES member(id),
  kind text NOT NULL CHECK (kind IN ('image', 'file', 'gpx')),
  purpose text NOT NULL DEFAULT 'attachment' CHECK (purpose IN ('attachment', 'avatar')),
  mime text NOT NULL,
  size bigint NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  width integer,
  height integer,
  key_base text NOT NULL,
  variants jsonb NOT NULL DEFAULT '[]',
  route jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  purge_after timestamptz
);
CREATE INDEX file_purge ON file (purge_after) WHERE purge_after IS NOT NULL;
CREATE INDEX file_uploaded_by ON file (uploaded_by);

CREATE TABLE attachment (
  id uuid PRIMARY KEY,
  file_id uuid NOT NULL UNIQUE REFERENCES file(id),
  {OWNER},
  owner_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image', 'file', 'gpx')),
  mime text NOT NULL,
  size bigint NOT NULL,
  name text NOT NULL,
  width integer,
  height integer,
  has_preview boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),{SCOPE}
);
CREATE INDEX attachment_owner ON attachment (owner_type, owner_id);
CREATE INDEX attachment_conversation ON attachment (conversation_id) WHERE conversation_id IS NOT NULL;

CREATE TABLE route (
  id uuid PRIMARY KEY,
  attachment_id uuid NOT NULL UNIQUE REFERENCES attachment(id) ON DELETE CASCADE,
  {OWNER},
  owner_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  status text NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  distance_m integer,
  ascent_m integer,
  descent_m integer,
  ele_min integer,
  ele_max integer,
  is_loop boolean,
  bbox jsonb,
  start_lat double precision,
  start_lon double precision,
  end_lat double precision,
  end_lon double precision,
  line jsonb,
  profile jsonb,
  point_count integer,
  trimmed_m integer NOT NULL DEFAULT 0,
  had_timestamps boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),{SCOPE}
);
CREATE INDEX route_owner ON route (owner_type, owner_id);
"""

FUNCTIONS = f"""
-- Bucket-Schlüssel und Fenster des Besitzers (Anhang-Zeilen tragen sie wie message_reaction die ihrer Nachricht)
CREATE FUNCTION cf_attachment_scope(t text, o uuid, OUT s_conversation_id uuid, OUT s_rudel_id uuid,
  OUT s_participant_ids jsonb, OUT s_aud_club boolean, OUT s_aud_rudel jsonb, OUT s_aud_members jsonb,
  OUT s_aud_always jsonb, OUT s_in_window boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  s_participant_ids := '[]'; s_aud_club := false; s_aud_rudel := '[]'; s_aud_members := '[]'; s_aud_always := '[]';
  s_in_window := true;
  CASE t
    WHEN 'event' THEN
      SELECT e.aud_club, e.aud_rudel, e.aud_members, e.aud_always
        INTO s_aud_club, s_aud_rudel, s_aud_members, s_aud_always FROM event e WHERE e.id = o;
    WHEN 'occurrence' THEN
      SELECT x.aud_club, x.aud_rudel, x.aud_members, x.aud_always, x.in_window
        INTO s_aud_club, s_aud_rudel, s_aud_members, s_aud_always, s_in_window FROM occurrence x WHERE x.id = o;
    WHEN 'message' THEN
      SELECT m.conversation_id, m.rudel_id, m.participant_ids, m.aud_club, m.aud_rudel, m.aud_members, m.aud_always,
             m.in_window
        INTO s_conversation_id, s_rudel_id, s_participant_ids, s_aud_club, s_aud_rudel, s_aud_members, s_aud_always,
             s_in_window
        FROM message m WHERE m.id = o;
    WHEN 'news_post' THEN  -- veröffentlicht an die Zielgruppe, die verfassende Person immer (auch Entwürfe)
      SELECT n.aud_club, n.aud_rudel, jsonb_build_array(n.author_id::text)
        INTO s_aud_club, s_aud_rudel, s_aud_members FROM news_post n WHERE n.id = o;
    WHEN 'member' THEN  -- Profilbild: alle Mitglieder (wie das Verzeichnis), nur von aktiven Personen
      s_aud_club := EXISTS (SELECT 1 FROM member m WHERE m.id = o AND m.status = 'active');
  END CASE;
END
$$;

CREATE FUNCTION cf_trg_attachment_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM cf_attachment_scope(NEW.owner_type, NEW.owner_id);
  NEW.conversation_id := s.s_conversation_id; NEW.rudel_id := s.s_rudel_id;
  NEW.participant_ids := s.s_participant_ids; NEW.aud_club := s.s_aud_club; NEW.aud_rudel := s.s_aud_rudel;
  NEW.aud_members := s.s_aud_members; NEW.aud_always := s.s_aud_always; NEW.in_window := s.s_in_window;
  NEW.in_window_committed := NEW.owner_type <> 'message' OR s.s_in_window;
  RETURN NEW;
END
$$;

-- Strecke: Besitzer und Bucket-Spalten ihres Anhangs
CREATE FUNCTION cf_trg_route_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT a.owner_type, a.owner_id, a.conversation_id, {', '.join('a.' + c for c in SCOPE_COLS.split(', '))},
         a.in_window_committed
    INTO NEW.owner_type, NEW.owner_id, NEW.conversation_id,
         {', '.join('NEW.' + c for c in SCOPE_COLS.split(', '))}, NEW.in_window_committed
    FROM attachment a WHERE a.id = NEW.attachment_id;
  RETURN NEW;
END
$$;

-- Zielgruppe oder Fenster eines Besitzers geändert: Anhänge (und über deren Trigger die Strecken) ziehen nach
CREATE FUNCTION cf_refresh_attachments(t text, o uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE s record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM attachment WHERE owner_type = t AND owner_id = o) THEN RETURN; END IF;
  SELECT * INTO s FROM cf_attachment_scope(t, o);
  UPDATE attachment SET conversation_id = s.s_conversation_id, rudel_id = s.s_rudel_id,
         participant_ids = s.s_participant_ids, aud_club = s.s_aud_club, aud_rudel = s.s_aud_rudel,
         aud_members = s.s_aud_members, aud_always = s.s_aud_always, in_window = s.s_in_window,
         in_window_committed = t <> 'message' OR s.s_in_window, updated_at = now()
  WHERE owner_type = t AND owner_id = o
    AND (conversation_id, rudel_id, participant_ids, aud_club, aud_rudel, aud_members, aud_always, in_window)
        IS DISTINCT FROM (s.s_conversation_id, s.s_rudel_id, s.s_participant_ids, s.s_aud_club, s.s_aud_rudel,
                          s.s_aud_members, s.s_aud_always, s.s_in_window);
END
$$;

CREATE FUNCTION cf_trg_attachment_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN PERFORM cf_refresh_attachments(TG_ARGV[0], NEW.id); RETURN NULL; END $$;

CREATE FUNCTION cf_trg_attachment_route_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE route SET conversation_id = NEW.conversation_id,
         {', '.join(f'{c} = NEW.{c}' for c in SCOPE_COLS.split(', '))},
         in_window_committed = NEW.in_window_committed, updated_at = now()
  WHERE attachment_id = NEW.id;
  RETURN NULL;
END
$$;

-- Anhänge eines Besitzers entfernen; die Dateien löscht der Worker ab `now() + frist` aus S3
CREATE FUNCTION cf_drop_attachments(t text, ids uuid[], frist interval) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE file SET purge_after = least(coalesce(purge_after, 'infinity'), now() + frist)
  WHERE id IN (SELECT file_id FROM attachment WHERE owner_type = t AND owner_id = ANY (ids));
  DELETE FROM attachment WHERE owner_type = t AND owner_id = ANY (ids);
END
$$;

-- Einen Anhang entfernen (attachment.remove, nach der Rechteprüfung im Command): Datei sofort zum Löschen vormerken.
-- DEFINER, weil die Datei auch fremd sein kann (Moderation entfernt Anhänge anderer)
CREATE FUNCTION cf_remove_attachment(a uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE file SET purge_after = least(coalesce(purge_after, 'infinity'), now())
  WHERE id = (SELECT file_id FROM attachment WHERE id = a);
  DELETE FROM attachment WHERE id = a;
END
$$;

-- Melden (0021): der gemeldete Anhang bzw. die Anhänge einer gemeldeten Nachricht oder Neuigkeit in der Prüfansicht,
-- auch ohne Leserecht; nur wer die Meldung prüft
CREATE FUNCTION cf_reported_attachments(p_report uuid)
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name
  FROM report r JOIN attachment a
    ON (r.target_type = 'attachment' AND a.id = r.target_id)
    OR (r.target_type IN ('message', 'news_post') AND a.owner_type = r.target_type AND a.owner_id = r.target_id)
  WHERE r.id = p_report AND cf_reviews(r.scope, r.rudel_id)
  ORDER BY a.sort, a.id
$$;

CREATE FUNCTION cf_moderate_attachment(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT a.id INTO t FROM report r JOIN attachment a ON a.id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'attachment' AND cf_reviews(r.scope, r.rudel_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  PERFORM cf_remove_attachment(t);
  RETURN true;
END
$$;

CREATE FUNCTION cf_trg_attachment_owner_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_drop_attachments(TG_ARGV[0], ARRAY[OLD.id], interval '0');
  IF TG_ARGV[0] = 'event' THEN
    PERFORM cf_drop_attachments('occurrence', ARRAY(SELECT id FROM occurrence WHERE event_id = OLD.id), interval '0');
  END IF;
  RETURN OLD;
END
$$;

-- Weich gelöscht: Nachricht (Anhänge nach 30 Tagen endgültig weg, F-CHAT-03 AK6) bzw. Event mit seinen Terminen
CREATE FUNCTION cf_trg_attachment_owner_soft_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_ARGV[0] = 'message' THEN
    PERFORM cf_drop_attachments('message', ARRAY[NEW.id], interval '30 days');
  ELSE
    PERFORM cf_drop_attachments('event', ARRAY[NEW.id], interval '0');
    PERFORM cf_drop_attachments('occurrence', ARRAY(SELECT id FROM occurrence WHERE event_id = NEW.id), interval '0');
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER attachment_scope BEFORE INSERT ON attachment
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_insert();
CREATE TRIGGER attachment_route_scope
  AFTER UPDATE OF conversation_id, {SCOPE_COLS}, in_window_committed ON attachment
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_route_scope();
CREATE TRIGGER route_scope BEFORE INSERT ON route FOR EACH ROW EXECUTE FUNCTION cf_trg_route_insert();

CREATE TRIGGER message_attachments AFTER UPDATE OF {SCOPE_COLS} ON message
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner('message');
CREATE TRIGGER occurrence_attachments AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always, in_window
  ON occurrence FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner('occurrence');
CREATE TRIGGER event_attachments AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always ON event
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner('event');
CREATE TRIGGER news_post_attachments AFTER UPDATE OF aud_club, aud_rudel ON news_post
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner('news_post');

CREATE TRIGGER message_attachments_delete BEFORE DELETE ON message
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner_delete('message');
CREATE TRIGGER occurrence_attachments_delete BEFORE DELETE ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner_delete('occurrence');
CREATE TRIGGER event_attachments_delete BEFORE DELETE ON event
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner_delete('event');
CREATE TRIGGER news_post_attachments_delete BEFORE DELETE ON news_post
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner_delete('news_post');
CREATE TRIGGER member_attachments AFTER UPDATE OF status ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner('member');
CREATE TRIGGER member_attachments_delete BEFORE DELETE ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner_delete('member');
CREATE TRIGGER message_attachments_soft_delete AFTER UPDATE OF deleted_at ON message
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION cf_trg_attachment_owner_soft_delete('message');
CREATE TRIGGER event_attachments_soft_delete AFTER UPDATE OF deleted_at ON event
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION cf_trg_attachment_owner_soft_delete('event');
"""

# Profil entfernen (0021, AK1 „Foto und freie Profiltexte“): jetzt mit Profilbild; PROFILE_0021 für die Rückmigration
PROFILE = """
CREATE OR REPLACE FUNCTION cf_moderate_profile(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid; about boolean; photo boolean;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'member_profile' AND cf_reviews(r.scope, r.rudel_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM member_profile_field WHERE member_id = t AND field = 'about';
  about := FOUND;
  photo := EXISTS (SELECT 1 FROM attachment WHERE owner_type = 'member' AND owner_id = t);
  PERFORM cf_drop_attachments('member', ARRAY[t], interval '0');
  RETURN about OR photo;
END
$$;
"""
PROFILE_0021 = """
CREATE OR REPLACE FUNCTION cf_moderate_profile(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'member_profile' AND cf_reviews(r.scope, r.rudel_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM member_profile_field WHERE member_id = t AND field = 'about';
  RETURN FOUND;
END
$$;
"""

# DEFINER-Funktionen, die man aufrufen kann (Trigger-Funktionen nicht): nicht für PUBLIC und den Worker; cf_api nur, was
# die API braucht
CALLABLE = ["cf_attachment_scope(text, uuid)", "cf_refresh_attachments(text, uuid)"]
API_CALLS = ["cf_drop_attachments(text, uuid[], interval)", "cf_remove_attachment(uuid)",
             "cf_reported_attachments(uuid)", "cf_moderate_attachment(uuid)"]

# Lesen: wer den Besitzer sieht (Nachricht wie die RLS von message, 0014); Schreiben prüft der Command
ATTACHMENT_READ = """
  (owner_type = 'event' AND owner_id = ANY (ARRAY(SELECT cf_visible_event_ids())))
  OR (owner_type = 'occurrence' AND owner_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids())))
  OR (owner_type = 'message' AND conversation_id = ANY (ARRAY(SELECT cf_my_conversation_ids()))
      AND (participant_ids = '[]' OR participant_ids ? cf_member()::text))
  OR (owner_type = 'news_post' AND owner_id = ANY (ARRAY(SELECT cf_visible_news_ids())))
  OR (owner_type = 'member' AND cf_member() IS NOT NULL AND (aud_club OR owner_id = cf_member()))"""
POLICIES = [
    ("attachment", ATTACHMENT_READ, "true"),
    ("route", "attachment_id = ANY (ARRAY(SELECT id FROM attachment))", "true"),  # RLS von attachment
    ("file", "uploaded_by = cf_member()", "uploaded_by = cf_member()"),
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(PROFILE)
    # die Standardrechte aus initdb (01-roles-databases.sh) geben cf_api und cf_worker alles: gezielt zurücknehmen
    op.execute(f"REVOKE ALL ON FUNCTION {', '.join(CALLABLE + API_CALLS)} FROM PUBLIC, cf_api, cf_worker")
    op.execute(f"GRANT EXECUTE ON FUNCTION {', '.join(API_CALLS)} TO cf_api")
    for table, read, write in POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({read})")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK ({write})")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({read}) WITH CHECK ({write})")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({read})")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")
    op.execute("INSERT INTO report_target_type (key) VALUES ('attachment')")


def downgrade() -> None:
    op.execute(PROFILE_0021)
    op.execute("""
DELETE FROM report WHERE target_type = 'attachment';
DELETE FROM report_target_type WHERE key = 'attachment';
DROP TRIGGER message_attachments ON message;
DROP TRIGGER occurrence_attachments ON occurrence;
DROP TRIGGER event_attachments ON event;
DROP TRIGGER news_post_attachments ON news_post;
DROP TRIGGER message_attachments_delete ON message;
DROP TRIGGER occurrence_attachments_delete ON occurrence;
DROP TRIGGER event_attachments_delete ON event;
DROP TRIGGER news_post_attachments_delete ON news_post;
DROP TRIGGER member_attachments ON member;
DROP TRIGGER member_attachments_delete ON member;
DROP TRIGGER message_attachments_soft_delete ON message;
DROP TRIGGER event_attachments_soft_delete ON event;
""")
    for t in ("route", "attachment", "file"):  # entfernt die Tabellen auch aus der Publication, Trigger gehen mit
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP FUNCTION cf_trg_attachment_owner_soft_delete(), cf_trg_attachment_owner_delete(),
  cf_drop_attachments(text, uuid[], interval), cf_remove_attachment(uuid), cf_trg_attachment_route_scope(),
  cf_moderate_attachment(uuid), cf_reported_attachments(uuid),
  cf_trg_attachment_owner(),
  cf_refresh_attachments(text, uuid), cf_trg_route_insert(), cf_trg_attachment_insert(),
  cf_attachment_scope(text, uuid);
""")
