"""Geburtstag ins Profil (F-MEM-05 AK4) sowie Jahrgang und Geschlecht für Ja/Nein-Fragen von Plugins (AK6).

`import_birthday` füllt das Feld „Geburtstag“ wie `import_phone` das Telefon (0107): Standard aus, Freigabe „niemand“.

`import_traits` in der Konfiguration der Quelle, Standard aus; Abschalten löscht. Die API liest `member_trait` nie:
`cf_plugin_member_checks` wertet nur die festen Bedingungen aus dem freigegebenen Manifest aus, für Personen mit
Zustimmung und nur für das laufende und das nächste Jahr. Mit frei wählbarem Jahr ließe sich der Jahrgang abzählen.

Revision ID: 0110
"""

from alembic import op

revision = "0110"
down_revision = "0109"

SOURCE_TRIGGER = """
CREATE OR REPLACE FUNCTION cf_trg_address_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_address')::boolean, false) THEN
    PERFORM cf_drop_source_addresses();
  END IF;
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_phone')::boolean, false) THEN
    PERFORM pg_advisory_xact_lock(hashtext('cf_address_import'));
    DELETE FROM member_profile_field WHERE field = 'phone' AND origin = 'source';
  END IF;%s
  RETURN NULL;
END
$$;
"""

TRAITS = """
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_traits')::boolean, false) THEN
    PERFORM pg_advisory_xact_lock(hashtext('cf_address_import'));
    DELETE FROM member_trait;
  END IF;
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_birthday')::boolean, false) THEN
    PERFORM pg_advisory_xact_lock(hashtext('cf_address_import'));
    DELETE FROM member_profile_field WHERE field = 'birthday' AND origin = 'source';
  END IF;"""


def upgrade() -> None:
    op.execute("""
CREATE TABLE member_trait (
  member_id uuid PRIMARY KEY REFERENCES member(id),
  birth_year smallint CHECK (birth_year BETWEEN 1900 AND 2200),
  gender text CHECK (gender IN ('m', 'w', 'd')),
  CHECK (birth_year IS NOT NULL OR gender IS NOT NULL)
);
REVOKE ALL ON member_trait FROM PUBLIC, cf_api, cf_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON member_trait TO cf_worker;
ALTER TABLE member_trait ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION cf_traits_import() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT kind IN ('easyverein', 'csv')
    AND coalesce((config ->> 'import_traits')::boolean, false) FROM member_source WHERE id = 1), false)
$$;
CREATE FUNCTION cf_birthday_import() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT CASE WHEN jsonb_typeof(value -> 'fields') = 'array' THEN value -> 'fields' ? 'birthday' END
                   FROM club_setting WHERE key = 'profile'), true)
    AND coalesce((SELECT kind IN ('easyverein', 'csv')
    AND coalesce((config ->> 'import_birthday')::boolean, false) FROM member_source WHERE id = 1), false)
$$;
REVOKE ALL ON FUNCTION cf_traits_import(), cf_birthday_import() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_traits_import(), cf_birthday_import() TO cf_worker;

-- NULL: Angabe fehlt, oder „divers“ trifft auf eine Bedingung zum Geschlecht; das entscheidet ein Mensch
CREATE FUNCTION cf_plugin_member_checks(p_plugin uuid, p_subjects uuid[], p_year int)
RETURNS TABLE (subject uuid, check_id text, ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.subject, c.id,
         (c.gender IS NULL OR CASE WHEN t.gender IN ('m', 'w') THEN t.gender = c.gender END)
         AND (c.min_age IS NULL OR p_year - t.birth_year >= c.min_age)
         AND (c.max_age IS NULL OR p_year - t.birth_year <= c.max_age)
  FROM plugin p
  JOIN plugin_version v ON v.id = p.active_version
  CROSS JOIN LATERAL jsonb_to_recordset(coalesce(v.manifest -> 'checks', '[]'))
    AS c(id text, gender text, min_age int, max_age int)
  JOIN plugin_subject s ON s.plugin_id = p.id AND s.subject = ANY (p_subjects)
  JOIN member m ON m.id = s.member_id AND m.listed
  JOIN member_trait t ON t.member_id = m.id
  WHERE p.id = p_plugin AND p.status = 'enabled' AND 'members:checks' = ANY (p.scopes)
    AND p_year - extract(year FROM now() AT TIME ZONE 'Europe/Berlin')::int IN (0, 1)
    AND cf_member() IS NOT NULL
    AND cf_plugin_consent(p.id, m.id, 'identity', false)
    AND cf_plugin_consent(p.id, m.id, 'members:checks', false)
    AND (p.private_group IS NULL OR EXISTS (
      SELECT 1 FROM rudel_membership r WHERE r.rudel_id = p.private_group AND r.member_id = m.id))
$$;
REVOKE ALL ON FUNCTION cf_plugin_member_checks(uuid, uuid[], int) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_plugin_member_checks(uuid, uuid[], int) TO cf_api;
""")
    op.execute(SOURCE_TRIGGER % TRAITS)


def downgrade() -> None:
    op.execute(SOURCE_TRIGGER % "")
    op.execute("DROP FUNCTION cf_plugin_member_checks(uuid, uuid[], int)")
    op.execute("DROP FUNCTION cf_traits_import(), cf_birthday_import()")
    op.execute("DELETE FROM member_profile_field WHERE field = 'birthday' AND origin = 'source'")
    op.execute("DROP TABLE member_trait")
    op.execute("UPDATE member_source SET config = config - 'import_traits' - 'import_birthday'")
    op.execute("DELETE FROM plugin_consent WHERE scope = 'members:checks'")
