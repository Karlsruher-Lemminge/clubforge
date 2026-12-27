"""Adresse als Profilfeld (F-MEM-03 AK5, F-MEM-05 AK4).

`member_profile_field.origin` trennt selbst Eingetragenes (`self`) von Werten der Mitgliederquelle (`source`). Die API
schreibt nur `self` und ändert die Herkunft nie; `source` setzt der Abgleich (`member_sync.sync_addresses`).

Die Adresse gibt es nur, wo der Verein sie unter `profile.fields` ausdrücklich nennt. Sonst steht sie in keiner
Projektion, auch nicht mit Freigabe: Die Person sähe das Feld nicht mehr und könnte die Freigabe nicht zurücknehmen.

Übernommene Adressen löscht ein Trigger, sobald der Verein die Übernahme abschaltet oder zu einer Quelle ohne
Anschriften wechselt, damit es für jeden Weg gilt. Das Feld abzuwählen verbirgt sie nur: Ältere Apps kennen
`address` nicht und lassen es beim Speichern der Profilfelder weg.

Dienstkonten bekommen die Adresse nie, auch nicht mit Freigabe für alle.

Revision ID: 0102
"""

from alembic import op

revision = "0102"
down_revision = "0101"

FIELDS = ["phone", "contact_email", "birthday", "city", "strava", "instagram", "about", "disciplines"]
OWN = "member_id = cf_member()"
T = "member_profile_field"


def field_check(fields: list[str]) -> str:
    fixed = ", ".join(f"'{f}'" for f in fields)
    return f"""ALTER TABLE {T} DROP CONSTRAINT {T}_field_check;
ALTER TABLE {T} ADD CONSTRAINT {T}_field_check
  CHECK (field IN ({fixed}) OR field ~ '^own\\.[a-z0-9][a-z0-9_-]{{0,39}}$');"""


# Stand 0009 (search_path aus 0043), dazu %s
PROFILE_FIELDS = """
CREATE OR REPLACE FUNCTION cf_profile_fields(p_member uuid, p_visibility text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(jsonb_object_agg(field,
           CASE WHEN field = 'birthday' AND coalesce((value ->> 'day_month_only')::boolean, false)
                THEN value - 'year' ELSE value END), '{}'::jsonb)
  FROM member_profile_field WHERE member_id = p_member AND visibility = p_visibility%s
$$;
"""

# Stand 0026, dazu %s
INTEGRATION_MEMBERS = """
CREATE OR REPLACE FUNCTION cf_integration_members()
RETURNS TABLE (id uuid, display_name text, first_name text, last_name text, joined_year smallint, fields jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.id, p.display_name, p.first_name, p.last_name, p.joined_year, p.fields%s
  FROM sync_member_public p
  JOIN member m ON m.id = p.id AND m.app_blocked_at IS NULL
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'members:read' = ANY (a.scopes)
  WHERE a.rudel_id IS NULL
     OR (EXISTS (SELECT 1 FROM rudel r WHERE r.id = a.rudel_id AND r.visibility <> 'private')
         AND EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = p.id AND rm.rudel_id = a.rudel_id))
  ORDER BY p.display_name, p.id
$$;
"""

FUNCTIONS = """
CREATE FUNCTION cf_address_offered() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT value -> 'fields' ? 'address' FROM club_setting WHERE key = 'profile'), false)
$$;

CREATE FUNCTION cf_address_import() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_address_offered() AND coalesce((SELECT kind IN ('easyverein', 'csv')
    AND coalesce((config ->> 'import_address')::boolean, false) FROM member_source WHERE id = 1), false)
$$;

-- Die Sperre hält auch der Abgleich: Ein laufender schreibt nach dem Abschalten nichts mehr
CREATE FUNCTION cf_drop_source_addresses() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cf_address_import'));
  DELETE FROM member_profile_field WHERE field = 'address' AND origin = 'source';
END
$$;

CREATE FUNCTION cf_trg_address_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  v_old boolean := TG_OP <> 'INSERT' AND coalesce(OLD.key = 'profile' AND OLD.value -> 'fields' ? 'address', false);
  v_new boolean := TG_OP <> 'DELETE' AND coalesce(NEW.key = 'profile' AND NEW.value -> 'fields' ? 'address', false);
BEGIN
  IF v_old = v_new THEN
    RETURN NULL;
  END IF;
  -- freigegebene Adressen erscheinen bzw. verschwinden bei den anderen
  PERFORM cf_refresh_member(member_id) FROM member_profile_field WHERE field = 'address' AND visibility <> 'nobody';
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_address_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.kind NOT IN ('easyverein', 'csv') OR NOT coalesce((NEW.config ->> 'import_address')::boolean, false) THEN
    PERFORM cf_drop_source_addresses();
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION cf_address_offered(), cf_address_import(), cf_drop_source_addresses(),
  cf_trg_address_setting(), cf_trg_address_source() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_address_import() TO cf_worker;
"""

TRIGGERS = """
CREATE TRIGGER club_setting_address AFTER INSERT OR UPDATE OR DELETE ON club_setting
  FOR EACH ROW EXECUTE FUNCTION cf_trg_address_setting();
CREATE TRIGGER member_source_address AFTER UPDATE OF kind, config ON member_source
  FOR EACH ROW EXECUTE FUNCTION cf_trg_address_source();
"""


def upgrade() -> None:
    op.execute(f"""ALTER TABLE {T} ADD COLUMN origin text NOT NULL DEFAULT 'self'
                     CONSTRAINT {T}_origin_check CHECK (origin IN ('self', 'source'))""")
    op.execute(field_check([*FIELDS, "address"]))
    op.execute(FUNCTIONS)
    op.execute(PROFILE_FIELDS % " AND (field <> 'address' OR cf_address_offered())")
    op.execute(INTEGRATION_MEMBERS % " - 'address'")
    op.execute(TRIGGERS)
    op.execute(f"ALTER POLICY {T}_insert ON {T} WITH CHECK ({OWN} AND origin = 'self')")
    op.execute(f"ALTER POLICY {T}_delete ON {T} USING ({OWN} AND origin = 'self')")
    op.execute(f"REVOKE UPDATE ON {T} FROM cf_api")
    op.execute(f"GRANT UPDATE (value, visibility, updated_at) ON {T} TO cf_api")


def downgrade() -> None:
    op.execute("DROP TRIGGER member_source_address ON member_source; DROP TRIGGER club_setting_address ON club_setting")
    op.execute(f"DELETE FROM {T} WHERE field = 'address'")
    op.execute("DELETE FROM consent_log WHERE field = 'address'")
    # Fassungen vor 0102 kennen beides nicht und lehnten die ganze Einstellung ab
    op.execute("""UPDATE club_setting SET value = jsonb_set(value, '{fields}', (value -> 'fields') - 'address')
                  WHERE key = 'profile' AND value -> 'fields' ? 'address'""")
    op.execute("UPDATE member_source SET config = config - 'import_address'")
    op.execute(PROFILE_FIELDS % "")
    op.execute(INTEGRATION_MEMBERS % "")
    op.execute("""DROP FUNCTION cf_trg_address_setting(), cf_trg_address_source(), cf_drop_source_addresses(),
                    cf_address_import(), cf_address_offered()""")
    op.execute(field_check(FIELDS))
    op.execute(f"REVOKE UPDATE (value, visibility, updated_at) ON {T} FROM cf_api")
    op.execute(f"GRANT UPDATE ON {T} TO cf_api")
    op.execute(f"ALTER POLICY {T}_insert ON {T} WITH CHECK ({OWN})")
    op.execute(f"ALTER POLICY {T}_delete ON {T} USING ({OWN})")
    op.execute(f"ALTER TABLE {T} DROP COLUMN origin")
