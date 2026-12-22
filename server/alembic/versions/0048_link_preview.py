"""Linkvorschau im Chat (link_preview.py, Modul `link_previews`).

- `message.link_preview` (JSON, geht in den Sync): Karte zum ersten Link, vom Worker geholt. `{"url", "off": true}`
  heißt: von der Autor:in entfernt.
- `link_preview_job`: offene Abrufe, nur für den Worker. Nicht im Sync, RLS ohne Policy.
- `file.purpose = 'link_preview'`: Bild der Karte. Es hängt an keinem `attachment`, sondern steht als `image` in der
  Karte.
- Trigger: Eine gelöschte oder von der Moderation entfernte Nachricht verliert ihre Karte sofort, egal auf welchem Weg
  (Command, Meldung, Anonymisierung). Fällt ein Bild weg (Karte entfernt oder ersetzt, Nachricht abgelaufen), ist die
  Datei zum Löschen vorgemerkt (`files.purge_files`). SECURITY DEFINER, weil die handelnde Rolle fremde Dateien nicht
  sieht.

Revision ID: 0048
"""

from alembic import op

revision = "0048"
down_revision = "0047"

PATH = "public, pg_temp"


def upgrade() -> None:
    op.execute(f"""
ALTER TABLE message ADD COLUMN link_preview jsonb;

ALTER TABLE file DROP CONSTRAINT file_purpose_check,
  ADD CONSTRAINT file_purpose_check CHECK (purpose IN ('attachment', 'avatar', 'link_preview'));

CREATE TABLE link_preview_job (
  message_id uuid PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX link_preview_job_created ON link_preview_job (created_at);
ALTER TABLE link_preview_job ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON link_preview_job FROM cf_api, cf_worker, cf_powersync;
GRANT SELECT, INSERT, UPDATE, DELETE ON link_preview_job TO cf_worker;

CREATE FUNCTION cf_trg_link_preview_clear() RETURNS trigger
LANGUAGE plpgsql SET search_path = {PATH} AS
$$ BEGIN NEW.link_preview := NULL; RETURN NEW; END $$;

CREATE FUNCTION cf_trg_link_preview_image() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = {PATH} AS
$$
BEGIN
  UPDATE file SET purge_after = now()
  WHERE id = (OLD.link_preview->>'image')::uuid AND purpose = 'link_preview' AND purge_after IS NULL;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_link_preview_clear(), cf_trg_link_preview_image() FROM PUBLIC, cf_api, cf_worker;

CREATE TRIGGER message_link_preview_clear BEFORE UPDATE ON message FOR EACH ROW
  WHEN (NEW.link_preview IS NOT NULL
        AND (NEW.deleted_at IS NOT NULL OR NEW.moderation_state IN ('removed', 'hidden')))
  EXECUTE FUNCTION cf_trg_link_preview_clear();
-- ohne Spaltenliste: `UPDATE OF link_preview` feuert nicht, wenn erst der Trigger oben die Karte leert
CREATE TRIGGER message_link_preview_image AFTER UPDATE ON message FOR EACH ROW
  WHEN (OLD.link_preview->>'image' IS NOT NULL
        AND NEW.link_preview->>'image' IS DISTINCT FROM OLD.link_preview->>'image')
  EXECUTE FUNCTION cf_trg_link_preview_image();
CREATE TRIGGER message_link_preview_delete AFTER DELETE ON message FOR EACH ROW
  WHEN (OLD.link_preview->>'image' IS NOT NULL)
  EXECUTE FUNCTION cf_trg_link_preview_image();
""")


def downgrade() -> None:
    op.execute("""
DROP TRIGGER message_link_preview_delete ON message;
DROP TRIGGER message_link_preview_image ON message;
DROP TRIGGER message_link_preview_clear ON message;
DROP FUNCTION cf_trg_link_preview_image();
DROP FUNCTION cf_trg_link_preview_clear();
DROP TABLE link_preview_job;
ALTER TABLE message DROP COLUMN link_preview;
-- die Objekte im Speicher bleiben liegen; ohne die Zeilen räumt sie niemand
DELETE FROM file WHERE purpose = 'link_preview';
ALTER TABLE file DROP CONSTRAINT file_purpose_check,
  ADD CONSTRAINT file_purpose_check CHECK (purpose IN ('attachment', 'avatar'));
""")
