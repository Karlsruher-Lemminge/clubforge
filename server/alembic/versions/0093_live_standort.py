"""Live-Standort (SPEC.md F-CHAT-10, Modul `live_location`): je Person und Chat genau eine Zeile mit dem letzten Punkt.

Kein Verlauf, auch nicht nebenbei: Die Tabelle ist UNLOGGED (nichts im WAL, nach einem Absturz leer), steht nicht in der
Publikation für den Sync und wird beim Backup ausgelassen (deploy/backup.sh). Geschrieben wird über REST statt als
Command, weil `command_log` Eingaben aufhebt (live_location.py).

Die API sieht unter RLS nur die eigene Zeile. Fremde Punkte gibt nur `cf_live_points` heraus. Es prüft bei jedem Abruf,
wer den Chat jetzt lesen darf, für beide Seiten: Wer geht, gesperrt oder blockiert wird, ist sofort weg, auch bevor
der Worker die Zeile löscht.

Revision ID: 0093
"""

from alembic import op

revision = "0093"
down_revision = "0092"


def upgrade() -> None:
    op.execute("""
CREATE UNLOGGED TABLE live_location (
  conversation_id uuid NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  -- neu mit jedem Beginn: Nur das Gerät, das begonnen hat, kennt sie und darf Punkte schicken
  share uuid NOT NULL DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  lat double precision CHECK (lat BETWEEN -90 AND 90),
  lon double precision CHECK (lon BETWEEN -180 AND 180),
  accuracy integer CHECK (accuracy >= 0),
  at timestamptz,
  PRIMARY KEY (conversation_id, member_id),
  CHECK (expires_at <= started_at + interval '8 hours'),
  CHECK ((at IS NULL) = (lat IS NULL) AND (at IS NULL) = (lon IS NULL))
-- überschriebene Punkte bald auch aus der Datei räumen
) WITH (fillfactor = 50, autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 50);
CREATE INDEX ON live_location (member_id);
REVOKE ALL ON live_location FROM PUBLIC, cf_api, cf_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON live_location TO cf_api;
GRANT SELECT, DELETE ON live_location TO cf_worker;
ALTER TABLE live_location ENABLE ROW LEVEL SECURITY;
CREATE POLICY live_location_own ON live_location TO cf_api
  USING (member_id = cf_member()) WITH CHECK (member_id = cf_member());

-- Darf die Person den Chat jetzt lesen, und gibt es dort einen Live-Standort?
CREATE FUNCTION cf_live_reader(p_conversation uuid, p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM conversation c JOIN member m ON m.id = p_member
                 WHERE c.id = p_conversation AND c.kind IN ('event', 'ride', 'dm')
                   AND m.status = 'active' AND m.app_blocked_at IS NULL
                   AND m.id IN (SELECT cf_conversation_readers(c.id)))
$$;

CREATE FUNCTION cf_live_points(p_conversation uuid)
RETURNS TABLE (member_id uuid, display_name text, expires_at timestamptz, lat double precision, lon double precision,
               accuracy integer, at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT l.member_id, m.display_name, l.expires_at, l.lat, l.lon, l.accuracy, l.at
  FROM live_location l JOIN member m ON m.id = l.member_id
  WHERE l.conversation_id = p_conversation AND l.expires_at > now()
    AND cf_live_reader(p_conversation, cf_member()) AND cf_live_reader(p_conversation, l.member_id)
    AND NOT EXISTS (SELECT 1 FROM member_block b
                    WHERE (b.member_id = cf_member() AND b.blocked_member_id = l.member_id)
                       OR (b.member_id = l.member_id AND b.blocked_member_id = cf_member()))
  ORDER BY l.started_at
$$;

REVOKE ALL ON FUNCTION cf_live_reader(uuid, uuid), cf_live_points(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_live_points(uuid) TO cf_api;
GRANT EXECUTE ON FUNCTION cf_live_reader(uuid, uuid) TO cf_worker;
""")


def downgrade() -> None:
    op.execute("""
DROP FUNCTION cf_live_points(uuid), cf_live_reader(uuid, uuid);
DROP TABLE live_location;
""")
