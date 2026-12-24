"""Videos im Chat (F-CHAT-03 AK7, videos.py): hochgeladen wird die Quelle, der Worker lässt sie umwandeln.

- `file.video_status`: `pending` (wartet, auch solange die Datei an nichts hängt), `converting` (seit
  `video_started_at`, der Worker erneuert den Zeitstempel), `ok`, `failed`, `too_long`. Gespeichert ist bis dahin nur
  die Variante `source`, danach `full` (MP4) und `preview` (Standbild).
- `attachment.video_status`, `duration_ms`: dasselbe für alle, die den Anhang sehen (Sync), dort nie `converting`.
- `cf_reported_attachments` (Stand 0061) nennt den Status, damit die Prüfansicht erst nach dem Umwandeln
  ein Video anbietet.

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
    op.execute(REPORTED.format(cols=", video_status text", select=", a.video_status"))


def downgrade() -> None:
    # Videos kennt die Version davor nicht: Anhänge weg, die Objekte räumt weiter `purge_files` (`file.variants`)
    op.execute(REPORTED.format(cols="", select=""))
    op.execute(f"""
DELETE FROM attachment WHERE kind = 'video';
ALTER TABLE attachment DROP COLUMN duration_ms, DROP COLUMN video_status;
DROP INDEX file_video_source;
DROP INDEX file_video_open;
ALTER TABLE file DROP CONSTRAINT file_video_check;
UPDATE file SET kind = 'file', purge_after = coalesce(purge_after, now()) WHERE kind = 'video';
ALTER TABLE file DROP COLUMN duration_ms, DROP COLUMN video_attempts, DROP COLUMN video_started_at,
  DROP COLUMN video_status;
{_kinds("'image', 'file', 'gpx'")}""")
