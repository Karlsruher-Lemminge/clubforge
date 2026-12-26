"""Videotreffen am Termin (F-EVT-19, `clubforge/meeting.py`).

- `event.meeting`: Link, Telefon, ID und PIN als JSON-Objekt. `occurrence.meeting_override`: Abweichung eines
  Einzeltermins, NULL wie die Serie, `{}` ausdrücklich keins.
- `gcal_config.meeting_links`: ob der Link in den gemeinsamen Google-Kalender darf. Standard aus: Den Kalender lesen oft
  mehr Leute als den Termin.

Revision ID: 0083
"""

from alembic import op

revision = "0083"
down_revision = "0082"


LOCATION = "CASE WHEN s.show_location THEN coalesce(o.location_override, e.location) END AS location,"
MEETING = " CASE WHEN s.show_location THEN coalesce(o.meeting_override, e.meeting) END AS meeting,"


def screen(old: str, new: str) -> str:
    """`cf_screen` (0081) liefert das Treffen mit; den Link nimmt `screens.py` heraus"""
    return f"""
DO $$
DECLARE d text := pg_get_functiondef('cf_screen(text)'::regprocedure);
BEGIN
  IF position('{old}' IN d) = 0 THEN RAISE EXCEPTION 'cf_screen: Stelle fehlt'; END IF;
  EXECUTE replace(d, '{old}', '{new}');
END $$"""


def upgrade() -> None:
    op.execute("""
        ALTER TABLE event ADD COLUMN meeting jsonb
          CHECK (meeting IS NULL OR (jsonb_typeof(meeting) = 'object' AND meeting ? 'url'));
        ALTER TABLE occurrence ADD COLUMN meeting_override jsonb
          CHECK (meeting_override IS NULL OR jsonb_typeof(meeting_override) = 'object');
        ALTER TABLE gcal_config ADD COLUMN meeting_links boolean NOT NULL DEFAULT false;
        UPDATE gcal_config SET last_full_sync_at = NULL;
    """)
    op.execute(screen(LOCATION, LOCATION + MEETING))


def downgrade() -> None:
    op.execute(screen(LOCATION + MEETING, LOCATION))
    op.execute("""
        ALTER TABLE gcal_config DROP COLUMN meeting_links;
        ALTER TABLE occurrence DROP COLUMN meeting_override;
        ALTER TABLE event DROP COLUMN meeting;
    """)
