"""Öffentliche Formulare der Plugins (docs/plugins/referenz/oeffentlich.md).

- `plugin_submission` hält, was jemand ohne Konto abgeschickt hat, bis eine Person mit einer der Rollen aus `review` es
  übernimmt oder ablehnt. Eine eigene Tabelle statt eines Merkmals an `plugin_record`: Ungeprüftes erreicht so weder
  Sync noch Dienst, Webhooks, Assistenten oder Ausfuhr, auch wenn dort einmal jemand eine Bedingung vergisst.
- Geschrieben wird nur über `cf_plugin_submit`; die Rolle der API darf nicht selbst einfügen. Zur einsendenden Person
  steht nichts in der Zeile, was sie nicht selbst ins Formular geschrieben hat.
- `plugin.public_forms`: Formular → Prüfsumme der Fassung, die der Admin geöffnet hat. Ändert ein Update das Formular
  oder seine Sammlung, passt sie nicht mehr, und das Formular ist zu, bis er es wieder öffnet.
- Kein Sync.

Revision ID: 0079
"""

from alembic import op

revision = "0079"
down_revision = "0078"

SCHEMA = """
ALTER TABLE plugin ADD COLUMN public_forms jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(public_forms) = 'object');

CREATE TABLE plugin_submission (
  id uuid PRIMARY KEY,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  form text NOT NULL CHECK (form ~ '^[a-z][a-z0-9_-]{0,39}$'),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX ON plugin_submission (plugin_id, form, created_at);
CREATE INDEX ON plugin_submission (expires_at);
"""

FUNCTIONS = """
CREATE FUNCTION cf_plugin_open_forms(p_plugin uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT coalesce((SELECT public_forms FROM plugin WHERE id = p_plugin AND status = 'enabled'), '{}') $$;

-- Prüft die handelnde Person die Einsendungen dieses Formulars?
CREATE FUNCTION cf_plugin_reviews(p_plugin uuid, p_form text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM plugin p JOIN plugin_version v ON v.id = p.active_version,
      jsonb_array_elements(coalesce(v.manifest->'public_forms', '[]')) f
    WHERE p.id = p_plugin AND p.status = 'enabled' AND f->>'id' = p_form
      AND f->'review' ?| cf_plugin_member_roles(p.id, cf_member()))
$$;

-- Einsendung ablegen. 'first': vorher wartete keine (dann meldet es die Glocke), 'ok', 'full' oder 'closed'. Dieselbe
-- ID noch einmal ist dieselbe Einsendung: Neuladen nach dem Absenden legt nichts doppelt an.
CREATE FUNCTION cf_plugin_submit(p_id uuid, p_plugin uuid, p_form text, p_check text, p_data jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE days integer; waiting integer;
BEGIN
  SELECT (f->>'keep_days')::integer INTO days
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version,
    jsonb_array_elements(coalesce(v.manifest->'public_forms', '[]')) f
  WHERE p.id = p_plugin AND p.status = 'enabled' AND f->>'id' = p_form AND p.public_forms->>p_form = p_check
  FOR SHARE OF p;
  IF NOT FOUND THEN
    RETURN 'closed';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('plugin_submission:' || p_plugin || p_form));
  IF EXISTS (SELECT 1 FROM plugin_submission WHERE id = p_id) THEN
    RETURN 'ok';
  END IF;
  SELECT count(*) INTO waiting FROM plugin_submission WHERE plugin_id = p_plugin AND form = p_form;
  IF waiting >= 200 THEN
    RETURN 'full';
  END IF;
  INSERT INTO plugin_submission (id, plugin_id, form, data, expires_at)
  VALUES (p_id, p_plugin, p_form, p_data, now() + make_interval(days => coalesce(days, 30)));
  RETURN CASE WHEN waiting = 0 THEN 'first' ELSE 'ok' END;
END
$$;
"""

API = ["cf_plugin_open_forms(uuid)", "cf_plugin_reviews(uuid, text)", "cf_plugin_submit(uuid, uuid, text, text, jsonb)"]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for fn in API:
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO cf_api")
    op.execute("""
ALTER TABLE plugin_submission ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plugin_submission FROM cf_powersync;
REVOKE INSERT, UPDATE ON plugin_submission FROM cf_api;
CREATE POLICY plugin_submission_select ON plugin_submission FOR SELECT TO cf_api
  USING ((cf_plugin() IS NULL OR plugin_id = cf_plugin()) AND cf_plugin_reviews(plugin_id, form));
CREATE POLICY plugin_submission_delete ON plugin_submission FOR DELETE TO cf_api
  USING ((cf_plugin() IS NULL OR plugin_id = cf_plugin()) AND cf_plugin_reviews(plugin_id, form));
""")


def downgrade() -> None:
    # Wartende Einsendungen gehen mit; übernommene stehen längst als Datensatz da
    op.execute("DROP TABLE plugin_submission")
    op.execute(f"DROP FUNCTION {', '.join(API)}")
    op.execute("ALTER TABLE plugin DROP COLUMN public_forms")
