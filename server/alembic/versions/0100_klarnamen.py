"""Klarnamen aus der Mitgliederverwaltung (Vereinseinstellung `real_names`, F-MEM-05 AK3).

Ist sie an, folgt der Anzeigename immer Vor- und Nachname. Das setzt ein Trigger an `member`, damit es für jeden Weg
gilt (Abgleich mit der Quelle, Import, Command einer älteren App). Beim Einschalten ziehen alle vorhandenen Namen nach;
beim Ausschalten bleiben sie stehen und lassen sich wieder ändern. Ohne Vor- oder Nachnamen bleibt der Anzeigename,
wie er ist.

Revision ID: 0100
"""

from alembic import op

revision = "0100"
down_revision = "0099"

UP = """
CREATE FUNCTION cf_real_names() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT (value->>'enabled')::boolean FROM club_setting WHERE key = 'real_names'), false)
$$;

-- NULL, wenn ein Teil fehlt: dann gibt es keinen Klarnamen
CREATE FUNCTION cf_real_name(p_first text, p_last text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS
$$
  SELECT nullif(btrim(p_first), '') || ' ' || nullif(btrim(p_last), '')
$$;

CREATE FUNCTION cf_trg_member_real_name() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.anonymized_at IS NULL AND cf_real_names() THEN
    NEW.display_name := coalesce(cf_real_name(NEW.first_name, NEW.last_name), NEW.display_name);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_real_names_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF coalesce(NEW.key, OLD.key) = 'real_names' AND cf_real_names() THEN
    UPDATE member SET display_name = cf_real_name(first_name, last_name), updated_at = now()
    WHERE anonymized_at IS NULL AND cf_real_name(first_name, last_name) <> display_name;
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION cf_real_names(), cf_real_name(text, text), cf_trg_member_real_name(),
  cf_trg_real_names_setting() FROM PUBLIC, cf_api, cf_worker;

CREATE TRIGGER member_real_name BEFORE INSERT OR UPDATE OF display_name, first_name, last_name ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_member_real_name();
CREATE TRIGGER club_setting_real_names AFTER INSERT OR UPDATE ON club_setting
  FOR EACH ROW EXECUTE FUNCTION cf_trg_real_names_setting();
"""

DOWN = """
DROP TRIGGER club_setting_real_names ON club_setting;
DROP TRIGGER member_real_name ON member;
DROP FUNCTION cf_trg_real_names_setting(), cf_trg_member_real_name(), cf_real_name(text, text), cf_real_names();
"""


def upgrade() -> None:
    op.execute(UP)


def downgrade() -> None:
    op.execute(DOWN)
