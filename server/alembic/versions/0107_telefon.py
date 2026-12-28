"""Telefon aus der Mitgliederquelle (F-MEM-05 AK4), wie die Adresse in 0102.

`import_phone` in der Konfiguration der Quelle, Standard aus. Der Abgleich schreibt mit `origin = source` und Freigabe
„niemand“. Schalter aus oder Wechsel zu einer Quelle ohne Telefon löscht die übernommenen, selbst eingetragene bleiben.
Anders als die Adresse bietet der Verein das Feld an, solange er es nicht abwählt.

Revision ID: 0107
"""

from alembic import op

revision = "0107"
down_revision = "0106"

SOURCE_TRIGGER = """
CREATE OR REPLACE FUNCTION cf_trg_address_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_address')::boolean, false) THEN
    PERFORM cf_drop_source_addresses();
  END IF;%s
  RETURN NULL;
END
$$;
"""

PHONE = """
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_phone')::boolean, false) THEN
    PERFORM pg_advisory_xact_lock(hashtext('cf_address_import'));
    DELETE FROM member_profile_field WHERE field = 'phone' AND origin = 'source';
  END IF;"""


def upgrade() -> None:
    op.execute("""
CREATE FUNCTION cf_phone_import() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT CASE WHEN jsonb_typeof(value -> 'fields') = 'array' THEN value -> 'fields' ? 'phone' END
                   FROM club_setting WHERE key = 'profile'), true)
    AND coalesce((SELECT kind IN ('easyverein', 'csv')
    AND coalesce((config ->> 'import_phone')::boolean, false) FROM member_source WHERE id = 1), false)
$$;
REVOKE ALL ON FUNCTION cf_phone_import() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_phone_import() TO cf_worker;
""")
    op.execute(SOURCE_TRIGGER % PHONE)


def downgrade() -> None:
    op.execute(SOURCE_TRIGGER % "")
    op.execute("DROP FUNCTION cf_phone_import()")
    op.execute("DELETE FROM member_profile_field WHERE field = 'phone' AND origin = 'source'")
    op.execute("UPDATE member_source SET config = config - 'import_phone'")
