"""Eigenes Bild je Gruppe (F-RUD-05 AK5): ein Anhang mit der Besitzerart `rudel`.

Das Bild ist sichtbar wie die Gruppe selbst: offene und Anfrage-Gruppen sieht jedes Mitglied (`aud_club`), private nur,
wer dabei ist (`aud_rudel`). Damit reichen die vorhandenen Stream-Abfragen auf `attachment`. Wird die Gruppe privat oder
wieder offen, zieht das Bild nach; Archivieren und Löschen nehmen es mit (Datei sofort vorgemerkt).

Revision ID: 0098
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0098"
down_revision = "0095"


def _module(name: str):
    spec = importlib.util.spec_from_file_location(f"m{name[:4]}", Path(__file__).with_name(f"{name}.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


OWNERS = ["event", "occurrence", "message", "news_post", "member"]
READ = _module("0022_attachments").ATTACHMENT_READ
# Die Unterabfrage läuft unter der RLS von `rudel`: private Gruppen kennt nur, wer Mitglied ist
READ_GROUP = READ + """
  OR (owner_type = 'rudel' AND cf_member() IS NOT NULL AND owner_id = ANY (ARRAY(SELECT id FROM rudel)))"""

# Stand 0050
SCOPE = _module("0050_app_konto").ATTACHMENT_SCOPE.replace("__EXTRA__", " AND m.app_deletion_at IS NULL")
SCOPE_GROUP = SCOPE.replace("  END CASE;", """\
    WHEN 'rudel' THEN  -- Gruppenbild: wer die Gruppe sieht
      SELECT r.visibility <> 'private', CASE WHEN r.visibility = 'private' THEN jsonb_build_array(r.id::text)
                                             ELSE '[]' END
        INTO s_aud_club, s_aud_rudel FROM rudel r WHERE r.id = o;
  END CASE;""")


# Stand 0061, `group`: Gruppenbild gehört zur Gruppe, auch wenn es alle Mitglieder sehen
def _image_rudel(group: str) -> str:
    return f"""
CREATE OR REPLACE FUNCTION cf_image_rudel(t text, o uuid, conv uuid, club boolean, rudel jsonb) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c record;
BEGIN
  IF t = 'member' THEN
    RETURN NULL;{group}
  ELSIF t = 'news_post' THEN
    RETURN (SELECT CASE WHEN count(*) = 1 THEN (array_agg(nr.rudel_id))[1] END
            FROM news_post_rudel nr JOIN news_post n ON n.id = nr.news_post_id
            WHERE nr.news_post_id = o AND n.audience = 'rudel');
  ELSIF t = 'message' THEN
    SELECT kind, rudel_id INTO c FROM conversation WHERE id = conv;
    IF c.kind IN ('channel', 'topic') THEN
      RETURN c.rudel_id;
    ELSIF c.kind NOT IN ('event', 'news') THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN CASE WHEN NOT club AND jsonb_array_length(rudel) = 1 THEN (rudel ->> 0)::uuid END;
END
$$;
"""


GROUP = """
CREATE FUNCTION cf_trg_rudel_archived_image() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ BEGIN PERFORM cf_drop_attachments('rudel', ARRAY[NEW.id], interval '0'); RETURN NULL; END $$;

CREATE TRIGGER rudel_attachments AFTER UPDATE OF visibility ON rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner('rudel');
CREATE TRIGGER rudel_attachments_archived AFTER UPDATE OF archived_at ON rudel
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION cf_trg_rudel_archived_image();
CREATE TRIGGER rudel_attachments_delete BEFORE DELETE ON rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attachment_owner_delete('rudel');

-- Ausgeblendetes Gruppenbild von jemand anderem? Unter RLS sieht es sonst niemand, und beim Ersetzen verschwände es aus
-- der Prüfung. Nur für die Verwaltung der Gruppe (geprüft im Command)
CREATE FUNCTION cf_group_image_held(p_rudel uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM attachment WHERE owner_type = 'rudel' AND owner_id = p_rudel AND review_state <> 'ok'
                   AND created_by IS DISTINCT FROM cf_member())
$$;
REVOKE ALL ON FUNCTION cf_trg_rudel_archived_image(), cf_group_image_held(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_group_image_held(uuid) TO cf_api;
"""

DROP_GROUP = """
SELECT cf_drop_attachments('rudel', ARRAY(SELECT owner_id FROM attachment WHERE owner_type = 'rudel'), interval '0');
DROP TRIGGER rudel_attachments_delete ON rudel;
DROP TRIGGER rudel_attachments_archived ON rudel;
DROP TRIGGER rudel_attachments ON rudel;
DROP FUNCTION cf_group_image_held(uuid);
DROP FUNCTION cf_trg_rudel_archived_image();
"""


def _policies(read: str) -> None:
    op.execute(f"ALTER POLICY attachment_select ON attachment USING ({read})")
    op.execute(f"ALTER POLICY attachment_delete ON attachment USING ({read})")
    op.execute(f"ALTER POLICY attachment_insert ON attachment WITH CHECK ({read})")
    op.execute(f"ALTER POLICY attachment_update ON attachment USING ({read}) WITH CHECK ({read})")


def _owners(types: list[str]) -> None:
    op.execute("ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_check")
    op.execute(f"""ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_check
                   CHECK (owner_type IN ({', '.join(f"'{t}'" for t in types)}))""")


def upgrade() -> None:
    _owners([*OWNERS, "rudel"])
    op.execute(SCOPE_GROUP)
    op.execute(_image_rudel("\n  ELSIF t = 'rudel' THEN\n    RETURN o;"))
    op.execute(GROUP)
    _policies(READ_GROUP)


def downgrade() -> None:
    op.execute(DROP_GROUP)
    _policies(READ)
    op.execute(_image_rudel(""))
    op.execute(SCOPE)
    _owners(OWNERS)
