"""Serien: Antworten zählen auch, wenn sie die handelnde Person nicht sieht; gelöschte Termine bleiben gelöscht.

- `cf_occurrence_has_deps`: Wer einen Termin löschen darf, sieht bei „Teilnehmerliste nur für Verantwortliche“
  nicht unbedingt die Zusagen. Unter RLS hielt der Server einen beantworteten Termin deshalb für frei. Die Funktion
  sagt nur ja oder nein (wie `cf_occurrence_has_attendance`, 0051).
- `event.removed_dates`: einzeln gelöschte Termine einer Serie. Ohne sie legte der Lauf, der den Horizont nachzieht, sie
  wieder an. Nicht im Sync.

Nur Ergänzungen: Ein älterer Server läuft damit weiter.

Revision ID: 0068
"""

from alembic import op

revision = "0068"
down_revision = "0062"


def upgrade() -> None:
    op.execute("""
ALTER TABLE event ADD COLUMN removed_dates date[] NOT NULL DEFAULT '{}';

CREATE FUNCTION cf_occurrence_has_deps(o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM commitment WHERE occurrence_id = o)
      OR EXISTS (SELECT 1 FROM ride WHERE occurrence_id = o)
      OR cf_occurrence_has_attendance(o)
$$;
REVOKE ALL ON FUNCTION cf_occurrence_has_deps(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_occurrence_has_deps(uuid) TO cf_api, cf_worker;
""")


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_occurrence_has_deps(uuid)")
    op.execute("ALTER TABLE event DROP COLUMN removed_dates")
