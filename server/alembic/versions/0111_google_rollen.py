"""Google-Gruppen vergeben auch Vereinsrollen (`google_groups.py`)

- `google_group_map`: Ziel ist eine Gruppe oder eine Vereinsrolle, je Ziel eine Google-Gruppe.
- `member_role.source`: Der Abgleich nimmt nur weg, was er selbst vergeben hat (wie `rudel_membership.source`).
- `google_groups_config.domain` für die Liste der Google-Gruppen (`groups.list`), `hidden` für ausgeblendete.

Revision ID: 0111
Revises: 0110
"""

from alembic import op

revision = "0111"
down_revision = "0110"
branch_labels = None
depends_on = None

UNMAP = """
CREATE OR REPLACE FUNCTION cf_google_unmap(p_id uuid, p_remove boolean) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE target uuid;%(declare)s
BEGIN
  IF NOT cf_is_club_admin() THEN
    RETURN;
  END IF;
  DELETE FROM google_group_map WHERE id = p_id RETURNING rudel_id%(into)s;%(role)s
  UPDATE rudel_membership x SET source = 'auto', updated_at = now()
  FROM rudel g JOIN member_department d ON d.department_id = g.department_id
  WHERE x.rudel_id = target AND x.source = 'google' AND g.id = target AND g.kind = 'department_auto'
    AND d.member_id = x.member_id;
  IF p_remove THEN
    RETURN QUERY DELETE FROM rudel_membership x WHERE x.rudel_id = target AND x.source = 'google' AND x.role = 'member'
      RETURNING x.member_id;
  END IF;
  UPDATE rudel_membership SET source = 'manual', updated_at = now() WHERE rudel_id = target AND source = 'google';
END
$$;
"""
ROLE = """
  IF role_target IS NOT NULL THEN
    IF p_remove THEN
      RETURN QUERY DELETE FROM member_role x WHERE x.club_role_id = role_target AND x.source = 'google'
        RETURNING x.member_id;
    END IF;
    UPDATE member_role SET source = 'manual', updated_at = now()
    WHERE club_role_id = role_target AND source = 'google';
    RETURN;
  END IF;"""


def upgrade() -> None:
    op.execute("""
ALTER TABLE member_role ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'google'));
ALTER TABLE google_group_map ALTER COLUMN rudel_id DROP NOT NULL,
  ADD COLUMN club_role_id uuid UNIQUE REFERENCES club_role(id) ON DELETE CASCADE,
  ADD CONSTRAINT google_group_map_target CHECK (num_nonnulls(rudel_id, club_role_id) = 1);
ALTER TABLE google_groups_config ADD COLUMN domain text CHECK (length(domain) <= 253),
  ADD COLUMN hidden text[] NOT NULL DEFAULT '{}';
UPDATE google_groups_config
SET domain = (SELECT split_part(google_email, '@', 2) FROM google_group_map ORDER BY created_at LIMIT 1);

-- Welche Rollen einer Person der Abgleich gerade führt: Von Hand lassen sie sich dann nicht wegnehmen
CREATE FUNCTION cf_google_roles(p_member uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT r.club_role_id FROM member_role r JOIN google_group_map g ON g.club_role_id = r.club_role_id
  JOIN google_groups_config c ON c.enabled
  WHERE r.member_id = p_member AND r.source = 'google' AND cf_is_club_admin()
$$;
REVOKE ALL ON FUNCTION cf_google_roles(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_google_roles(uuid) TO cf_api;
""")
    op.execute(UNMAP % {"declare": " role_target uuid;", "into": ", club_role_id INTO target, role_target",
                        "role": ROLE})


def downgrade() -> None:
    op.execute(UNMAP % {"declare": "", "into": " INTO target", "role": ""})
    op.execute("""
DROP FUNCTION cf_google_roles(uuid);
DELETE FROM google_group_map WHERE rudel_id IS NULL;
ALTER TABLE google_groups_config DROP COLUMN domain, DROP COLUMN hidden;
ALTER TABLE google_group_map DROP CONSTRAINT google_group_map_target, DROP COLUMN club_role_id,
  ALTER COLUMN rudel_id SET NOT NULL;
ALTER TABLE member_role DROP COLUMN source;
""")
