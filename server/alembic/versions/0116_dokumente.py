"""Dokumente aus Plugins und ihre Ablage in Google Drive (`clubforge/documents.py`, `clubforge/drive.py`).

- `drive_account`: das eine verbundene Konto wie `meet_account`. Lesen und schreiben nur Vereins-Admins; der Worker
  liest es und merkt sich den letzten Fehler.
- `document`: ein Plan als Daten (`content`), das PDF entsteht daraus bei Bedarf. `file_id` und `url` gehören zur Datei
  im Drive, `due_at` ist gesetzt, solange die Ablage aussteht.
- `document_target`: in welchen Ordner die Dokumente einer Art kommen. `access` ist der letzte Stand der Freigaben des
  Ordners, ohne Adressen.
- Die API sieht Dokumente nur im Kontext ihres Plugins; welche Rolle lesen und schreiben darf, sagt dessen Manifest.

Revision ID: 0116
Revises: 0115
"""

from alembic import op

revision = "0116"
down_revision = "0115"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE drive_account (
  id uuid PRIMARY KEY,
  client_id text NOT NULL,
  client_secret_enc text NOT NULL,
  refresh_token_enc text NOT NULL,
  email text,
  connected_by uuid REFERENCES member(id),
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_error text
);
CREATE TABLE document (
  id uuid PRIMARY KEY,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  kind text NOT NULL,
  key text NOT NULL,
  title text NOT NULL,
  year int,
  content jsonb NOT NULL,
  digest text NOT NULL,
  final boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL DEFAULT now(),
  waiting_since timestamptz,
  due_at timestamptz,
  tries int NOT NULL DEFAULT 0,
  stored_at timestamptz,
  final_digest text,
  file_id text,
  url text,
  error text,
  UNIQUE (plugin_id, kind, key)
);
CREATE INDEX document_due ON document (due_at) WHERE due_at IS NOT NULL;
CREATE TABLE document_target (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  kind text NOT NULL,
  folder_id text NOT NULL,
  folder_name text NOT NULL,
  subfolder text NOT NULL DEFAULT '',
  access jsonb,
  access_at timestamptz,
  PRIMARY KEY (plugin_id, kind)
);
ALTER TABLE drive_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE document ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_target ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON drive_account, document, document_target FROM cf_powersync, cf_worker;
REVOKE DELETE ON document FROM cf_api;
GRANT SELECT, UPDATE (last_error) ON drive_account TO cf_worker;
GRANT SELECT, UPDATE ON document, document_target TO cf_worker;
CREATE POLICY drive_account_admin ON drive_account TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY document_plugin ON document TO cf_api
  USING (cf_is_club_admin() OR (plugin_id = cf_plugin() AND cf_may_use('plugin', plugin_id, cf_member())))
  WITH CHECK (cf_is_club_admin() OR (plugin_id = cf_plugin() AND cf_may_use('plugin', plugin_id, cf_member())));
CREATE POLICY document_target_read ON document_target FOR SELECT TO cf_api
  USING (cf_is_club_admin() OR (plugin_id = cf_plugin() AND cf_may_use('plugin', plugin_id, cf_member())));
CREATE POLICY document_target_admin ON document_target TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());

-- Ob ein Konto verbunden ist, für die Anzeige in einem Plugin; mehr erfährt niemand außer den Vereins-Admins
CREATE FUNCTION cf_drive_connected() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM drive_account) $$;
REVOKE ALL ON FUNCTION cf_drive_connected() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_drive_connected() TO cf_api;
""")


def downgrade() -> None:
    op.execute("""
DROP FUNCTION cf_drive_connected();
DROP TABLE document_target;
DROP TABLE document;
DROP TABLE drive_account;
""")
