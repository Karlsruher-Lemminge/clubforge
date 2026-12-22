"""Sitzungen beenden beendet auch Mitteilungen.

`push_subscription` darf unter RLS nur die Person selbst löschen. Beendet ein Vereins-Admin ihre Sitzungen (Handy
verloren), müssen die Abos trotzdem weg: Der Inhalt käme sonst weiter auf den Sperrbildschirm.

Revision ID: 0059
"""

from alembic import op

revision = "0059"
down_revision = "0047"

FUNCTION = """
CREATE FUNCTION cf_end_push(p_member uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  n integer;
BEGIN
  IF NOT coalesce(cf_is_club_admin(), false) THEN
    RAISE EXCEPTION 'nur für Vereins-Admins' USING ERRCODE = '42501';
  END IF;
  DELETE FROM push_subscription WHERE member_id = p_member;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION cf_end_push(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_end_push(uuid) TO cf_api;
"""


def upgrade() -> None:
    op.execute(FUNCTION)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_end_push(uuid)")
