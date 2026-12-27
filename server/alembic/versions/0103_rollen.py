"""Ansprechpersonen (F-MEM-06) und eigene Seite für Vereinsrollen und Vereins-Admins (F-ADM-02, F-ADM-11).

- `club_role.sort`: Reihenfolge der Rollen, auch unter „Ansprechpersonen“; bisher galt der Name, damit beginnt sie.
- `club_role.show_as_contact`: steht unter „Ansprechpersonen“, wenn die Rolle auch im Profil sichtbar ist.
- `member.app_help`: Vereins-Admin erscheint unter „Hilfe zur App“. Die Spalte gibt kein Recht. Wäre dort niemand mehr
  übrig, zeigt die App alle.
- `cf_admin_role_grants`: Rechte der Rollen in allen Gruppen. Unter RLS sieht auch ein Vereins-Admin nur die eigener
  Gruppen; private fremde nennt die Funktion ohne Kennung und Namen, wie `cf_admin_memberships`.

Revision ID: 0103
"""

from alembic import op

revision = "0103"
down_revision = "0102"

SCHEMA = """
ALTER TABLE club_role ADD COLUMN sort integer NOT NULL DEFAULT 0,
  ADD COLUMN show_as_contact boolean NOT NULL DEFAULT true;
UPDATE club_role r SET sort = x.pos, show_as_contact = r.show_in_profile
  FROM (SELECT id, row_number() OVER (ORDER BY lower(name), id) AS pos FROM club_role) x WHERE x.id = r.id;

ALTER TABLE member ADD COLUMN app_help boolean NOT NULL DEFAULT true;
GRANT SELECT (app_help), UPDATE (app_help) ON member TO cf_api;
"""

GRANTS = """
CREATE FUNCTION cf_admin_role_grants()
RETURNS TABLE (club_role_id uuid, capability text, rudel_id uuid, name text, mine boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NOT cf_is_club_admin() THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT g.subject_id, g.capability, CASE WHEN x.known THEN r.id END, CASE WHEN x.known THEN r.name END, x.mine
  FROM rudel_capability_grant g
  JOIN club_role c ON c.id = g.subject_id
  JOIN rudel r ON r.id = g.rudel_id AND r.archived_at IS NULL
  CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM rudel_membership m
                                     WHERE m.rudel_id = r.id AND m.member_id = cf_member()) AS mine) own
  CROSS JOIN LATERAL (SELECT own.mine, own.mine OR r.visibility <> 'private' AS known) x
  WHERE g.subject_type = 'role';
END
$$;
REVOKE ALL ON FUNCTION cf_admin_role_grants() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_admin_role_grants() TO cf_api;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(GRANTS)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_admin_role_grants()")
    op.execute("ALTER TABLE member DROP COLUMN app_help")
    op.execute("ALTER TABLE club_role DROP COLUMN show_as_contact, DROP COLUMN sort")
