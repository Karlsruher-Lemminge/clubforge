"""event.rudel_ids: Ziel-Rudel/-Gruppen eines Termins für die Anzeige (Chip in Kalenderliste und Termin-Detail)

Die Zielgruppen-Spalte `aud_rudel` wird nie ausgeliefert; `rudel_ids` ist ihre Anzeige-Kopie, wie `responsible_ids`
neben `aud_members`. Gefüllt von `cf_refresh_event_row` (also auch bei jeder Änderung an `event_rudel`), nur bei
Sichtbarkeit „rudel“, sonst `[]`. Rechte hängen weiter an `event_rudel`/RLS, nicht an dieser Spalte; die Namen löst die App
über die selbst synchronisierte Tabelle `rudel` auf (wer das Rudel nicht sieht, bekommt keinen Chip).

Revision ID: 0012
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0012"
down_revision = "0011"

FUNCTION = """
CREATE OR REPLACE FUNCTION cf_refresh_event_row(e uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  a record; always jsonb; resp_all jsonb;
BEGIN
  SELECT * INTO a FROM cf_event_audience(e);
  IF NOT FOUND THEN RETURN; END IF;
  -- Event-Zeile ohne Fenster: alle mit Zusage oder Verantwortung für irgendeinen Termin (F-EVT-07 AK3, F-EVT-08)
  always := CASE WHEN a.live THEN cf_json_ids(
                 ARRAY(SELECT c.member_id::text FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                       WHERE o.event_id = e)
                 || ARRAY(SELECT r.member_id::text FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
                          WHERE o.event_id = e)) ELSE '[]' END;
  resp_all := cf_json_ids(ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e));
  UPDATE event SET aud_club = a.club, aud_rudel = a.rudel, aud_members = a.members, aud_always = always,
                   responsible_ids = resp_all, rudel_ids = a.rudel
  WHERE id = e AND (aud_club, aud_rudel, aud_members, aud_always, responsible_ids, rudel_ids)
                   IS DISTINCT FROM (a.club, a.rudel, a.members, always, resp_all, a.rudel);
END
$$;
"""


def _function_of_0006() -> str:
    """Stand von `cf_refresh_event_row` vor dieser Migration (aus 0006), um ihn beim Downgrade wiederherzustellen."""
    path = Path(__file__).parent / "0006_events_series.py"
    spec = importlib.util.spec_from_file_location("m0006", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for stmt in mod.FUNCTIONS.split("\nCREATE "):
        body = stmt.removeprefix("OR REPLACE ").removeprefix("CREATE ")
        if body.startswith("FUNCTION cf_refresh_event_row("):
            return "CREATE OR REPLACE " + body.split("\n-- ")[0]
    raise RuntimeError("cf_refresh_event_row nicht in 0006 gefunden")


def upgrade() -> None:
    op.execute("ALTER TABLE event ADD COLUMN rudel_ids jsonb NOT NULL DEFAULT '[]'")
    op.execute(FUNCTION)
    op.execute("SELECT cf_refresh_event_row(id) FROM event")


def downgrade() -> None:
    op.execute(_function_of_0006())
    op.execute("ALTER TABLE event DROP COLUMN rudel_ids")
