"""Name des Dienstkontos an den Erweiterungsdaten (`extension_record.source_name`).

Karten, Abschnitte und Menüeinträge einer Integration nennen in der App ihre Herkunft. Bisher stand dort der Namespace
(„halle“), weil das Dienstkonto nicht aufs Gerät kommt. Jetzt kopiert ein Trigger beim Schreiben den Namen des Kontos
auf die Zeile, und beim Umbenennen des Kontos zieht ein zweiter Trigger ihn nach. Auf das Gerät kommt nur dieser Name,
für alle, die die Zeile ohnehin sehen; keine weiteren Felder des Dienstkontos (Rechte, Rudel, Tokens). Wird das Konto
gelöscht, bleibt der zuletzt bekannte Name stehen.

Beide Trigger-Funktionen sind SECURITY DEFINER: Das Dienstkonto liest RLS nur Vereins-Admins vor, und das Umbenennen
durch Admins darf `extension_record` nur über den Eigentümer ändern (die Policies erlauben dort nur das Dienstkonto
selbst). Ausführen darf sie niemand direkt (REVOKE FROM PUBLIC, wie die Härtung in 0029).

Revision ID: 0033
"""

from alembic import op

revision = "0033"
down_revision = "0031"  # 0032 ist für feat/terminvorschau reserviert; der Integrator kettet um

UP = """
ALTER TABLE extension_record ADD COLUMN source_name text;
UPDATE extension_record x SET source_name = a.name FROM service_account a WHERE a.id = x.account_id;

CREATE FUNCTION cf_trg_extension_record_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  -- Konto gelöscht (account_id wird NULL): den zuletzt bekannten Namen behalten
  IF NEW.account_id IS NOT NULL THEN
    NEW.source_name := (SELECT name FROM service_account WHERE id = NEW.account_id);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_service_account_name() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE extension_record SET source_name = NEW.name
  WHERE account_id = NEW.id AND source_name IS DISTINCT FROM NEW.name;
  RETURN NULL;
END
$$;

REVOKE EXECUTE ON FUNCTION cf_trg_extension_record_source() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION cf_trg_service_account_name() FROM PUBLIC;

CREATE TRIGGER extension_record_source BEFORE INSERT OR UPDATE OF account_id ON extension_record
  FOR EACH ROW EXECUTE FUNCTION cf_trg_extension_record_source();
CREATE TRIGGER service_account_name AFTER UPDATE OF name ON service_account
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION cf_trg_service_account_name();
"""

DOWN = """
DROP TRIGGER service_account_name ON service_account;
DROP TRIGGER extension_record_source ON extension_record;
DROP FUNCTION cf_trg_service_account_name(), cf_trg_extension_record_source();
ALTER TABLE extension_record DROP COLUMN source_name;
"""


def upgrade() -> None:
    op.execute(UP)


def downgrade() -> None:
    op.execute(DOWN)
