"""Ein Ordner aus Google Drive je Gruppe (`clubforge/group_files.py`).

- `rudel_folder`: welcher Ordner zu welcher Gruppe gehört. Schreiben nur Vereins-Admins, lesen dazu die Gruppe.
- `cf_group_drive`: Konto und Ordner für eine Person der Gruppe. Das Konto selbst sieht per RLS nur ein Vereins-Admin;
  Token und Client-Geheimnis stehen darin verschlüsselt, den Schlüssel hat nur der Server.

Revision ID: 0117
Revises: 0116
"""

from alembic import op

revision = "0117"
down_revision = "0116"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE rudel_folder (
  rudel_id uuid PRIMARY KEY REFERENCES rudel(id) ON DELETE CASCADE,
  folder_id text NOT NULL,
  folder_name text NOT NULL,
  access jsonb,
  access_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE rudel_folder ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rudel_folder FROM cf_powersync, cf_worker;
GRANT SELECT, UPDATE (access, access_at) ON rudel_folder TO cf_worker;
CREATE POLICY rudel_folder_read ON rudel_folder FOR SELECT TO cf_api
  USING (cf_is_club_admin() OR EXISTS (SELECT 1 FROM rudel_membership m
                                       WHERE m.rudel_id = rudel_folder.rudel_id AND m.member_id = cf_member()));
CREATE POLICY rudel_folder_admin ON rudel_folder TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());

CREATE FUNCTION cf_group_drive(p_rudel uuid)
RETURNS TABLE (client_id text, client_secret_enc text, refresh_token_enc text, folder_id text, folder_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT a.client_id, a.client_secret_enc, a.refresh_token_enc, f.folder_id, f.folder_name
     FROM rudel_folder f CROSS JOIN drive_account a
     JOIN rudel_membership m ON m.rudel_id = f.rudel_id AND m.member_id = cf_member()
     JOIN member p ON p.id = m.member_id AND p.status = 'active' AND p.app_blocked_at IS NULL
                  AND p.app_deletion_at IS NULL
    WHERE f.rudel_id = p_rudel $$;
REVOKE ALL ON FUNCTION cf_group_drive(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_group_drive(uuid) TO cf_api;
""")


def downgrade() -> None:
    op.execute("""
DROP FUNCTION cf_group_drive(uuid);
DROP TABLE rudel_folder;
""")
