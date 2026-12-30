"""Verlauf der Einstellungen und ihre verschlüsselte Kopie (`clubforge/config_history.py`).

- `config_snapshot`: Stand aller Einstellungen als sortiertes JSON, eine Zeile nur, wenn sich etwas geändert hat.
  Schreiben nur der Worker, lesen nur Vereins-Admins. Geheimnisse stehen darin nie, nur „gesetzt“ und eine Prüfmarke.
- `config_backup`: wohin die Kopie geht und für welche öffentlichen age-Schlüssel. Den geheimen kennt der Server nicht.

Revision ID: 0119
Revises: 0117
"""

from alembic import op

revision = "0119"
down_revision = "0117"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE config_snapshot (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL,
  digest text NOT NULL,
  data jsonb NOT NULL,
  changes integer NOT NULL DEFAULT 0,
  unlogged integer NOT NULL DEFAULT 0,
  stored_at timestamptz,
  stored_name text,
  stored_ref text
);
CREATE INDEX config_snapshot_at ON config_snapshot (at DESC);

CREATE TABLE config_backup (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  target text NOT NULL DEFAULT 'none' CHECK (target IN ('none', 'drive', 's3')),
  recipients text[] NOT NULL DEFAULT '{}',
  folder_id text,
  folder_name text,
  access jsonb,
  can_delete boolean,
  since timestamptz,
  requested_at timestamptz,
  checked_at timestamptz,
  verified_at timestamptz,
  next_at timestamptz,
  error text,
  failing_since timestamptz,
  noticed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT config_backup_ready CHECK (target = 'none' OR cardinality(recipients) > 0),
  CONSTRAINT config_backup_folder CHECK (target <> 'drive' OR folder_id IS NOT NULL)
);
INSERT INTO config_backup (id) VALUES (1);

ALTER TABLE config_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE config_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON config_snapshot, config_backup FROM cf_powersync, cf_worker, cf_api;
GRANT SELECT ON config_snapshot TO cf_api;
GRANT SELECT, UPDATE ON config_backup TO cf_api;
GRANT SELECT, INSERT, DELETE, UPDATE (stored_at, stored_name, stored_ref) ON config_snapshot TO cf_worker;
GRANT SELECT, UPDATE ON config_backup TO cf_worker;
CREATE POLICY config_snapshot_read ON config_snapshot FOR SELECT TO cf_api USING (cf_is_club_admin());
CREATE POLICY config_backup_admin ON config_backup TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
""")


def downgrade() -> None:
    op.execute("DROP TABLE config_backup; DROP TABLE config_snapshot;")
