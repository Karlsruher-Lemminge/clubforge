"""Mehrere Personen in einem Schritt in eine Gruppe holen und „Ohne Gruppe“ richtig zählen.

Unter RLS sieht die API Mitgliedschaften nur von Personen, die für andere sichtbar sind (`member_listed`), und in
privaten Gruppen nur als Mitglied. Eine Liste „Ohne Gruppe“ daraus wäre falsch: Wer sich noch nie angemeldet hat, stünde
auch nach dem Zuordnen darin. Beide Funktionen prüfen das Recht selbst.

Revision ID: 0095
"""

from alembic import op

revision = "0095"
down_revision = "0089"


def upgrade() -> None:
    op.execute("""
-- Mitgliedschaften für die Mitgliederliste der Verwaltung, ohne „Alle Mitglieder“ und archivierte Gruppen. Den Namen
-- einer privaten Gruppe bekommt nur, wer selbst darin ist; sonst NULL (die Person hat eine Gruppe, mehr nicht).
CREATE FUNCTION cf_admin_memberships() RETURNS TABLE (member_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT x.member_id,
         CASE WHEN g.visibility <> 'private' OR g.id = ANY (ARRAY(SELECT cf_my_rudel_ids())) THEN g.name END
  FROM rudel_membership x JOIN rudel g ON g.id = x.rudel_id
  WHERE cf_is_club_admin() AND g.kind <> 'all_members' AND g.archived_at IS NULL
$$;
REVOKE ALL ON FUNCTION cf_admin_memberships() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_admin_memberships() TO cf_api;

-- Liefert die neu Hinzugefügten. Wer schon drin ist, bleibt unverändert (auch die Rolle). Vereins-Admins dürfen auch
-- Personen zuordnen, die sich noch nie angemeldet haben; Gruppen-Admins sehen diese nicht und können es deshalb nicht.
CREATE FUNCTION cf_add_rudel_members(p_rudel uuid, p_members uuid[], p_ids uuid[]) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE added uuid[];
BEGIN
  IF NOT (cf_is_club_admin() OR p_rudel = ANY (ARRAY(SELECT cf_my_admin_rudel_ids()))) THEN
    RETURN;
  END IF;
  WITH ins AS (
    INSERT INTO rudel_membership (id, rudel_id, member_id, role)
    SELECT p.id, p_rudel, m.id, 'member'
    FROM unnest(p_members, p_ids) AS p(member_id, id) JOIN member m ON m.id = p.member_id
    WHERE m.status = 'active' AND (m.listed OR cf_is_club_admin())
    ORDER BY m.id
    ON CONFLICT (rudel_id, member_id) DO NOTHING RETURNING rudel_membership.member_id)
  SELECT coalesce(array_agg(ins.member_id), '{}') INTO added FROM ins;
  UPDATE rudel_join_request SET status = 'approved', decided_by = cf_member(), decided_at = now(), updated_at = now()
  WHERE rudel_id = p_rudel AND member_id = ANY (added) AND status = 'pending';
  RETURN QUERY SELECT unnest(added);
END
$$;
REVOKE ALL ON FUNCTION cf_add_rudel_members(uuid, uuid[], uuid[]) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_add_rudel_members(uuid, uuid[], uuid[]) TO cf_api;
""")


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_add_rudel_members(uuid, uuid[], uuid[])")
    op.execute("DROP FUNCTION cf_admin_memberships()")
