"""Dateien an Datensätzen der Plugins (docs/plugins/referenz/sammlungen.md).

- Die Datei selbst steht wie jede andere in `file` (`purpose = 'plugin'`): Speichergrenze je Person, Löschen aus S3 und
  Auskunft gelten damit von selbst. `plugin_record_file` (nicht `plugin_file`: das sind die Dateien der Pakete)
  verbindet sie mit Plugin, Sammlung und höchstens einem Datensatz und
  trägt die Angaben, die alle sehen, die den Datensatz lesen (`file` liest nur, wer hochgeladen hat).
- Vor dem Speichern des Datensatzes hängt sie an keinem und verfällt nach 24 Stunden (`file.purge_after`). Anhängen darf
  nur, wer sie hochgeladen hat; danach gilt allein das Recht am Datensatz.
- Verschwindet die Zeile, auf welchem Weg auch immer (Datensatz, Plugin, Termin gelöscht), merkt der Trigger die Datei
  zum Löschen vor. Kein Sync.

Revision ID: 0078
"""

from alembic import op

revision = "0078"
down_revision = "0077"

SCHEMA = """
ALTER TABLE file DROP CONSTRAINT file_purpose_check,
  ADD CONSTRAINT file_purpose_check CHECK (purpose IN ('attachment', 'avatar', 'link_preview', 'plugin'));

CREATE TABLE plugin_record_file (
  id uuid PRIMARY KEY REFERENCES file(id) ON DELETE CASCADE,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  collection text NOT NULL CHECK (collection ~ '^[a-z][a-z0-9_-]{0,39}$'),
  record_id uuid REFERENCES plugin_record(id) ON DELETE CASCADE,
  uploaded_by uuid NOT NULL REFERENCES member(id),
  kind text NOT NULL CHECK (kind IN ('image', 'file')),
  mime text NOT NULL,
  size bigint NOT NULL,
  name text NOT NULL,
  width integer,
  height integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- size: Die Grenze je Plugin zählt so nur im Index
CREATE INDEX ON plugin_record_file (plugin_id) INCLUDE (size, uploaded_by);
CREATE INDEX ON plugin_record_file (record_id);
CREATE INDEX ON plugin_record_file (uploaded_by) WHERE record_id IS NULL;
"""

FUNCTIONS = """
CREATE FUNCTION cf_trg_plugin_record_file_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE file SET purge_after = least(coalesce(purge_after, 'infinity'), now()) WHERE id = OLD.id;
  RETURN NULL;
END
$$;
CREATE TRIGGER plugin_record_file_gone AFTER DELETE ON plugin_record_file
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_record_file_gone();

-- Belegter Platz eines Plugins und davon der eigene; die Zeilen anderer sieht die Person nicht
CREATE FUNCTION cf_plugin_file_bytes(p_plugin uuid, OUT total bigint, OUT person bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(sum(size), 0)::bigint, coalesce(sum(size) FILTER (WHERE uploaded_by = cf_member()), 0)::bigint
  FROM plugin_record_file WHERE plugin_id = p_plugin
$$;

-- Der Datensatz nennt genau diese Dateien: neue anhängen, nicht mehr genannte entfernen. Läuft nach dem Schreiben des
-- Datensatzes in derselben Transaktion. false: Eine Datei gibt es nicht (mehr), sie ist fremd oder hängt woanders.
CREATE FUNCTION cf_plugin_files_set(p_plugin uuid, p_record uuid, p_ids uuid[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  r plugin_record; fresh uuid[];
BEGIN
  SELECT * INTO r FROM plugin_record WHERE id = p_record AND plugin_id = p_plugin
    AND (cf_plugin() IS NULL OR plugin_id = cf_plugin());
  IF NOT FOUND OR NOT (cf_plugin_may(r.plugin_id, r.collection, 'write', r.owner_type, r.owner_id, r.author_id)
                       OR (r.author_id = cf_member() AND r.version = 1
                           AND cf_plugin_may(r.plugin_id, r.collection, 'create', r.owner_type, r.owner_id,
                                             r.author_id))) THEN
    RETURN false;
  END IF;
  DELETE FROM plugin_record_file WHERE record_id = p_record AND id <> ALL (p_ids);
  fresh := ARRAY(SELECT i FROM unnest(p_ids) i
                 WHERE NOT EXISTS (SELECT 1 FROM plugin_record_file f WHERE f.id = i AND f.record_id = p_record));
  IF fresh = '{}' THEN
    RETURN true;
  END IF;
  -- erst `file`: Der Löschjob sperrt sie ebenso, danach steht fest, ob es sie noch gibt
  PERFORM 1 FROM file WHERE id = ANY (fresh) ORDER BY id FOR UPDATE;
  UPDATE plugin_record_file f SET record_id = p_record FROM file x
  WHERE f.id = ANY (fresh) AND x.id = f.id AND f.record_id IS NULL AND f.plugin_id = p_plugin
    AND f.collection = r.collection AND f.uploaded_by = cf_member() AND x.purge_after > now();
  IF (SELECT count(*) FROM plugin_record_file WHERE id = ANY (fresh) AND record_id = p_record)
     <> (SELECT count(DISTINCT i) FROM unnest(fresh) i) THEN
    RETURN false;
  END IF;
  UPDATE file SET purge_after = NULL WHERE id = ANY (fresh);
  RETURN true;
END
$$;
"""

API = ["cf_plugin_file_bytes(uuid)", "cf_plugin_files_set(uuid, uuid, uuid[])"]
INTERNAL = ["cf_trg_plugin_record_file_gone()"]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for fn in [*API, *INTERNAL]:
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
    for fn in API:
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO cf_api")
    op.execute("""
ALTER TABLE plugin_record_file ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plugin_record_file FROM cf_powersync;
REVOKE UPDATE, DELETE ON plugin_record_file FROM cf_api;
-- über die RLS des Datensatzes; die Angaben zu Eigenem immer, den Inhalt gibt die API nur mit lesbarem Datensatz heraus
CREATE POLICY plugin_record_file_select ON plugin_record_file FOR SELECT TO cf_api
  USING ((cf_plugin() IS NULL OR plugin_id = cf_plugin())
         AND (uploaded_by = cf_member() OR EXISTS (SELECT 1 FROM plugin_record r WHERE r.id = record_id)));
CREATE POLICY plugin_record_file_insert ON plugin_record_file FOR INSERT TO cf_api
  WITH CHECK (uploaded_by = cf_member() AND record_id IS NULL AND (cf_plugin() IS NULL OR plugin_id = cf_plugin()));
""")


def downgrade() -> None:
    # Dateien der Plugins gehen mit; aus S3 löscht sie niemand mehr, der Bucket wird beim Zurückgehen nicht angefasst
    op.execute("DROP TABLE plugin_record_file")
    op.execute(f"DROP FUNCTION {', '.join([*API, *INTERNAL])}")
    op.execute("""DELETE FROM file WHERE purpose = 'plugin';
ALTER TABLE file DROP CONSTRAINT file_purpose_check,
  ADD CONSTRAINT file_purpose_check CHECK (purpose IN ('attachment', 'avatar', 'link_preview'))""")
