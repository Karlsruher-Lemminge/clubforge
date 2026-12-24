"""Videos im Chat (F-CHAT-03 AK7, videos.py): hochgeladen wird die Quelle, der Worker lässt sie umwandeln.

- `file.video_status`: `pending` (wartet, auch solange die Datei an nichts hängt), `converting` (seit
  `video_started_at`, der Worker erneuert den Zeitstempel), `ok`, `failed`, `too_long`. Gespeichert ist bis dahin nur
  die Variante `source`, danach `full` (MP4) und `preview` (Standbild).
- `attachment.video_status`, `duration_ms`: dasselbe für alle, die den Anhang sehen (Sync), dort nie `converting`.
- `cf_reported_attachments` und `cf_pending_images` nennen den Status, damit Prüfansicht und Freigabe erst nach dem
  Umwandeln ein Video anbieten.
- `attachment.review_state` (0061) gilt auch für Videos: ausgeblendet ab der ersten Meldung und bis zur Freigabe.
  Freigeben lässt `cf_decide_image` ein Video erst nach dem Umwandeln, ablehnen jederzeit. Scheitert das Umwandeln, gibt
  es nichts freizugeben: `attachment_video_review` nimmt den Eintrag aus der Prüfliste, alle sehen den Grund an der
  Nachricht, eine Datei gibt der Server nie heraus. Alle ersetzten Funktionen bauen auf 0061 auf.

Revision ID: 0063
"""

from alembic import op

revision = "0063"
down_revision = "0054"

STATES = "('pending', 'converting', 'ok', 'failed', 'too_long')"

REPORTED = """
DROP FUNCTION cf_reported_attachments(uuid);
CREATE FUNCTION cf_reported_attachments(p_report uuid)
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text{cols})
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name{select}
  FROM report r JOIN attachment a
    ON (r.target_type = 'attachment' AND a.id = r.target_id)
    OR (r.target_type IN ('message', 'news_post') AND a.owner_type = r.target_type AND a.owner_id = r.target_id)
    OR (r.target_type = 'member_profile' AND a.owner_type = 'member' AND a.owner_id = r.target_id)
  WHERE r.id = p_report AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
  ORDER BY a.sort, a.id
$$;
REVOKE ALL ON FUNCTION cf_reported_attachments(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_reported_attachments(uuid) TO cf_api;
"""

# Wer diese Funktionen später ersetzt, übernimmt {held}, {other} und {ready}
REVIEW = """
CREATE OR REPLACE FUNCTION cf_trg_attachment_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM cf_attachment_scope(NEW.owner_type, NEW.owner_id);
  NEW.conversation_id := s.s_conversation_id; NEW.rudel_id := s.s_rudel_id;
  NEW.participant_ids := s.s_participant_ids; NEW.aud_club := s.s_aud_club; NEW.aud_rudel := s.s_aud_rudel;
  NEW.aud_members := s.s_aud_members; NEW.aud_always := s.s_aud_always; NEW.in_window := s.s_in_window;
  NEW.in_window_committed := NEW.owner_type <> 'message' OR s.s_in_window;
  -- Prüfzustand (0061): nie aus der Eingabe. Ein neues Foto an einem gemeldeten Profil umgeht die Prüfung nicht
  NEW.review_state := CASE
    WHEN NEW.kind {other} THEN 'ok'
    WHEN cf_image_needs_approval(NEW.owner_type, NEW.owner_id, NEW.conversation_id, NEW.aud_club, NEW.aud_rudel,
                                 NEW.created_by) THEN 'pending'
    WHEN cf_image_reported(NEW.id, NEW.owner_type, NEW.owner_id, NEW.created_at) THEN 'reported'
    ELSE 'ok' END;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION cf_trg_report_images() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE r report;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  UPDATE attachment a SET review_state = x.state, updated_at = now()
  FROM (SELECT i.id, CASE WHEN cf_image_reported(i.id, i.owner_type, i.owner_id, i.created_at)
                           THEN 'reported' ELSE 'ok' END AS state
        FROM attachment i
        WHERE i.kind {held} AND i.review_state <> 'pending'
          AND CASE r.target_type
                WHEN 'attachment' THEN i.id = r.target_id
                WHEN 'member_profile' THEN i.owner_type = 'member' AND i.owner_id = r.target_id
                ELSE i.owner_type = r.target_type AND i.owner_id = r.target_id END) x
  WHERE a.id = x.id AND a.review_state <> x.state;
  IF r.target_type = 'message' THEN  -- `held` rechnet message_link_preview_held aus
    -- Sperre: Trägt der Worker gerade die Karte ein, sieht sonst keine der beiden Transaktionen die andere
    PERFORM 1 FROM message WHERE id = r.target_id FOR UPDATE;
    UPDATE message SET link_preview = link_preview, updated_at = now()
    WHERE id = r.target_id AND link_preview->>'title' IS NOT NULL;
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION cf_decide_image(p_attachment uuid, p_approve boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE a record;
BEGIN
  SELECT x.id, x.owner_type, x.owner_id, x.created_at INTO a FROM attachment x
  WHERE x.id = p_attachment AND x.review_state = 'pending'{ready} FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM cf_pending_images() p WHERE p.id = p_attachment) THEN
    RETURN false;
  END IF;
  IF p_approve THEN  -- eine offene Meldung (z. B. der Nachricht) hält das Bild weiter zurück
    UPDATE attachment SET updated_at = now(),
      review_state = CASE WHEN cf_image_reported(a.id, a.owner_type, a.owner_id, a.created_at)
                          THEN 'reported' ELSE 'ok' END
    WHERE id = a.id;
  ELSE
    PERFORM cf_remove_attachment(a.id);
  END IF;
  RETURN true;
END
$$;
"""

PENDING = """
DROP FUNCTION cf_pending_images();
CREATE FUNCTION cf_pending_images()
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text, created_by uuid,
               author_name text, created_at timestamptz, conversation_id uuid, scope text, rudel_id uuid{cols})
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name, a.created_by, m.display_name, a.created_at,
         a.conversation_id, s.scope, s.rudel_id{select}
  FROM attachment a JOIN member m ON m.id = a.created_by CROSS JOIN LATERAL cf_image_scope(a.id) s
  WHERE a.review_state = 'pending' AND cf_reviews(s.scope, s.rudel_id, a.created_by)
  ORDER BY a.created_at, a.id
$$;
REVOKE ALL ON FUNCTION cf_pending_images() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_pending_images() TO cf_api;
"""

HELD_CHECK = """
ALTER TABLE attachment DROP CONSTRAINT attachment_check;
ALTER TABLE attachment ADD CONSTRAINT attachment_check
  CHECK (review_state IN ('ok', 'reported', 'pending') AND ({kinds} OR review_state = 'ok'));
"""


SETTLED = """
CREATE FUNCTION cf_trg_video_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.review_state = 'pending' AND NEW.video_status IN ('failed', 'too_long') THEN
    NEW.review_state := CASE WHEN cf_image_reported(NEW.id, NEW.owner_type, NEW.owner_id, NEW.created_at)
                             THEN 'reported' ELSE 'ok' END;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_video_review() FROM PUBLIC, cf_api, cf_worker;
-- Beim Einfügen nach attachment_scope (Reihenfolge nach Name), das den Prüfzustand setzt
CREATE TRIGGER attachment_video_review BEFORE INSERT OR UPDATE OF video_status ON attachment
  FOR EACH ROW EXECUTE FUNCTION cf_trg_video_review();
"""


def _kinds(kinds: str) -> str:
    return "".join(f"""
ALTER TABLE {t} DROP CONSTRAINT {t}_kind_check;
ALTER TABLE {t} ADD CONSTRAINT {t}_kind_check CHECK (kind IN ({kinds}));""" for t in ("file", "attachment"))


def upgrade() -> None:
    op.execute(_kinds("'image', 'file', 'gpx', 'video'"))
    op.execute(f"""
ALTER TABLE file ADD COLUMN video_status text CHECK (video_status IN {STATES}),
  ADD COLUMN video_started_at timestamptz, ADD COLUMN video_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN duration_ms integer,
  ADD CONSTRAINT file_video_check CHECK ((kind = 'video') = (video_status IS NOT NULL));
CREATE INDEX file_video_open ON file (created_at) WHERE video_status IN ('pending', 'converting');
CREATE INDEX file_video_source ON file (id) WHERE kind = 'video' AND variants ? 'source';
ALTER TABLE attachment ADD COLUMN video_status text CHECK (video_status IN {STATES}), ADD COLUMN duration_ms integer;
""")
    op.execute(HELD_CHECK.format(kinds="kind IN ('image', 'video')"))
    op.execute(REPORTED.format(cols=", video_status text", select=", a.video_status"))
    op.execute(PENDING.format(cols=", video_status text", select=", a.video_status"))
    op.execute(REVIEW.format(held="IN ('image', 'video')", other="NOT IN ('image', 'video')",
                             ready=" AND NOT (p_approve AND x.video_status IS NOT DISTINCT FROM 'pending')"))
    op.execute(SETTLED)


def downgrade() -> None:
    # Videos kennt die Version davor nicht: Anhänge weg, die Objekte räumt weiter `purge_files` (`file.variants`)
    op.execute(REPORTED.format(cols="", select=""))
    op.execute(PENDING.format(cols="", select=""))
    op.execute(REVIEW.format(held="= 'image'", other="<> 'image'", ready=""))  # wörtlich wie in 0061
    op.execute(f"""
DROP TRIGGER attachment_video_review ON attachment;
DROP FUNCTION cf_trg_video_review();
DELETE FROM attachment WHERE kind = 'video';
{HELD_CHECK.format(kinds="kind = 'image'")}
ALTER TABLE attachment DROP COLUMN duration_ms, DROP COLUMN video_status;
DROP INDEX file_video_source;
DROP INDEX file_video_open;
ALTER TABLE file DROP CONSTRAINT file_video_check;
UPDATE file SET kind = 'file', purge_after = coalesce(purge_after, now()) WHERE kind = 'video';
ALTER TABLE file DROP COLUMN duration_ms, DROP COLUMN video_attempts, DROP COLUMN video_started_at,
  DROP COLUMN video_status;
{_kinds("'image', 'file', 'gpx'")}""")
