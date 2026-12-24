"""Freigabe (Entwurf 0.9 § 2): wer Plugins, persönliche Keys und MCP nutzen darf.

- `access_grant`: Es genügt, wenn eine Zeile passt; keine Zeile heißt niemand. Vereins-Admins sind eine eigene Art von
  Eintrag, weil „Vereins-Admin“ keine Vereinsrolle ist, und nicht von selbst dabei.
- `cf_may_use` ist die einzige Prüfung und läuft bei jeder Anfrage. Eine Gruppe, die inzwischen privat oder archiviert
  ist, zählt nicht mehr; ihre Zeile bleibt, bis ein Admin sie abwählt.
- Vorhandene Plugins bekommen „alle“, für sie ändert sich nichts.
- Lesen und schreiben darf nur ein Vereins-Admin. Die Tabelle geht nie in den Sync.

Revision ID: 0055
"""

from alembic import op

revision = "0055"
down_revision = "0063"

SCHEMA = """
CREATE TABLE access_grant (
  id uuid PRIMARY KEY,
  target text NOT NULL
    CHECK (target IN ('plugin', 'personal:read', 'personal:write', 'personal:people', 'personal:publish')),
  plugin_id uuid REFERENCES plugin(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('everyone', 'club_admins', 'club_role', 'rudel', 'member')),
  club_role uuid REFERENCES club_role(id) ON DELETE CASCADE,
  rudel_id uuid REFERENCES rudel(id) ON DELETE CASCADE,
  member_id uuid REFERENCES member(id) ON DELETE CASCADE,
  CHECK ((target = 'plugin') = (plugin_id IS NOT NULL)),
  CHECK ((subject_type = 'club_role') = (club_role IS NOT NULL)),
  CHECK ((subject_type = 'rudel') = (rudel_id IS NOT NULL)),
  CHECK ((subject_type = 'member') = (member_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (target, plugin_id, subject_type, club_role, rudel_id, member_id)
);
CREATE INDEX ON access_grant (plugin_id);
CREATE INDEX ON access_grant (club_role);
CREATE INDEX ON access_grant (rudel_id);
CREATE INDEX ON access_grant (member_id);

INSERT INTO access_grant (id, target, plugin_id, subject_type)
SELECT gen_random_uuid(), 'plugin', id, 'everyone' FROM plugin WHERE status <> 'removing';

ALTER TABLE access_grant ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON access_grant FROM cf_powersync;
CREATE POLICY access_grant_admin ON access_grant TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
"""

FUNCTION = """
-- Darf diese Person das Ziel nutzen? Nie für Ausgetretene, App-Gesperrte und gelöschte App-Konten.
CREATE FUNCTION cf_may_use(p_target text, p_plugin uuid, p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM member m JOIN access_grant g ON g.target = p_target AND g.plugin_id IS NOT DISTINCT FROM p_plugin
    WHERE m.id = p_member AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
      AND CASE g.subject_type
        WHEN 'everyone' THEN true
        WHEN 'club_admins' THEN m.is_club_admin
        WHEN 'club_role' THEN EXISTS (
          SELECT 1 FROM member_role mr WHERE mr.club_role_id = g.club_role AND mr.member_id = m.id)
        WHEN 'rudel' THEN EXISTS (
          SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
          WHERE rm.rudel_id = g.rudel_id AND rm.member_id = m.id
            AND r.visibility <> 'private' AND r.archived_at IS NULL)
        WHEN 'member' THEN g.member_id = m.id
        ELSE false END)
$$;
REVOKE ALL ON FUNCTION cf_may_use(text, uuid, uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_may_use(text, uuid, uuid) TO cf_api, cf_worker;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTION)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_may_use(text, uuid, uuid)")
    op.execute("DROP TABLE access_grant")
