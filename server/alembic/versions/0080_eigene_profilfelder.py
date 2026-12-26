"""Eigene Profilfelder des Vereins (club_config.OwnField).

- `member_profile_field.field` nimmt neben den festen Feldern `own.<id>` an. Freigabe, Nachweis, Projektionen und Rechte
  gelten damit von selbst; das Muster ist dasselbe wie in club_config (`Slug`).
- Entfernt die Moderation ein gemeldetes Profil, gehen auch freie eigene Texte mit. Auswahl und Datum bleiben: Dort
  steht nichts Eigenes. Ein Feld ohne Definition zählt als Text.
"""

from alembic import op

revision = "0080"
down_revision = "0079"
branch_labels = None
depends_on = None

FIELDS = ["phone", "contact_email", "birthday", "city", "strava", "instagram", "about", "disciplines"]
FIXED = ", ".join(f"'{f}'" for f in FIELDS)

MODERATE = """
CREATE OR REPLACE FUNCTION cf_moderate_profile(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE t uuid; about boolean; photo boolean;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'member_profile' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM member_profile_field WHERE member_id = t AND %s;
  about := FOUND;
  photo := EXISTS (SELECT 1 FROM attachment WHERE owner_type = 'member' AND owner_id = t);
  PERFORM cf_drop_attachments('member', ARRAY[t], interval '0');
  RETURN about OR photo;
END
$$;
"""
OWN_TEXT = """(field = 'about' OR (field LIKE 'own.%' AND NOT EXISTS (
    SELECT 1 FROM club_setting s, jsonb_array_elements(s.value -> 'items') f
    WHERE s.key = 'profile_fields' AND 'own.' || (f ->> 'id') = field AND f ->> 'kind' <> 'text')))"""


def upgrade() -> None:
    op.execute("ALTER TABLE member_profile_field DROP CONSTRAINT member_profile_field_field_check")
    op.execute(f"""ALTER TABLE member_profile_field ADD CONSTRAINT member_profile_field_field_check
                   CHECK (field IN ({FIXED}) OR field ~ '^own\\.[a-z0-9][a-z0-9_-]{{0,39}}$')""")
    op.execute(MODERATE.replace("%s", OWN_TEXT))


def downgrade() -> None:
    op.execute("DELETE FROM member_profile_field WHERE field LIKE 'own.%'")
    op.execute("DELETE FROM club_setting WHERE key = 'profile_fields'")
    op.execute("ALTER TABLE member_profile_field DROP CONSTRAINT member_profile_field_field_check")
    op.execute(f"""ALTER TABLE member_profile_field ADD CONSTRAINT member_profile_field_field_check
                   CHECK (field IN ({FIXED}))""")
    op.execute(MODERATE.replace("%s", "field = 'about'"))
