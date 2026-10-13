"""Rudel „Alle Mitglieder“ (kind all_members) als Grundausstattung jeder Instanz.

Bisher legte nur der Seed dieses Rudel an; `events._all_members_rudel()` scheitert ohne es (frische Produktivinstanz).
Die Migration legt es an, wenn noch keins existiert (offen, Standard-Grants über `cf_default_grants`, Kanal wie beim
Anlegen per API) und nimmt alle vorhandenen Mitglieder auf. Ein Trigger auf `member` nimmt jede neue Person auf.
Die ID entspricht der des Seeds (`stable("rudel", "alle")`); wo schon ein all_members-Rudel existiert
(Testinstanzen), ändert die Migration nichts.

Downgrade: entfernt nur den Trigger. Das Rudel samt Mitgliedschaften und Nachrichten bleibt, weil es Daten trägt.

Revision ID: 0013
"""

import uuid

from alembic import op

revision = "0013"
down_revision = "0012"

# Wie clubforge.ids.stable(): uuid5 im Namensraum des Projekts (die Migration importiert den Anwendungscode nicht)
NAMESPACE = uuid.UUID("6f2b8d0e-3c1a-4e57-9a51-0c1f0b7d2a10")
RUDEL_ID = uuid.uuid5(NAMESPACE, "rudel/alle")
CHANNEL_ID = uuid.uuid5(NAMESPACE, f"channel/{RUDEL_ID}")


def upgrade() -> None:
    op.execute(f"""
CREATE FUNCTION cf_trg_member_all_rudel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  r uuid;
BEGIN
  SELECT id INTO r FROM rudel WHERE kind = 'all_members' ORDER BY created_at, id LIMIT 1;
  IF r IS NOT NULL THEN
    INSERT INTO rudel_membership (id, rudel_id, member_id, role)
    VALUES (md5('rudel_membership/' || r || '/' || NEW.id)::uuid, r, NEW.id, 'member')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rudel WHERE kind = 'all_members') THEN
    INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind)
    VALUES ('{RUDEL_ID}', 'Alle Mitglieder', 'alle', 'Alle Mitglieder des Vereins', '#095291', 'allgemein', 'open',
            'all_members');
    INSERT INTO conversation (id, kind, rudel_id) VALUES ('{CHANNEL_ID}', 'channel', '{RUDEL_ID}');
    PERFORM cf_default_grants('{RUDEL_ID}');
    INSERT INTO rudel_membership (id, rudel_id, member_id, role)
    SELECT md5('rudel_membership/' || '{RUDEL_ID}' || '/' || id)::uuid, '{RUDEL_ID}', id, 'member' FROM member
    ON CONFLICT DO NOTHING;
  END IF;
END
$$;

CREATE TRIGGER member_all_rudel AFTER INSERT ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_member_all_rudel();
""")


def downgrade() -> None:
    # Das Rudel bleibt bewusst stehen (es trägt Mitgliedschaften und Nachrichten)
    op.execute("""
DROP TRIGGER member_all_rudel ON member;
DROP FUNCTION cf_trg_member_all_rudel();
""")
