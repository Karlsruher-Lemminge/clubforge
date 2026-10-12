"""Termine und Serien (SPEC.md F-EVT-03…09, SPEC-v2 § 5.1).

- event: series_parent_id („Teil der Serie …“ nach einem Split), generation (Schutz gegen veraltete Vorschau),
  place_id, responsible_ids (denormalisiert für die Anzeige; Rechte weiter über event_responsible)
- occurrence: Einzeländerungen (Ort, Beschreibung, Limit, verschobene Zeit), modified, responsible_ids
- occurrence_responsible: abweichende Verantwortliche für einen Termin (F-EVT-08 AK1). Sie bekommen für diesen
  Termin dieselben Rechte wie Event-Verantwortliche; deshalb ziehen Sichtbarkeit (RLS), Zielgruppen-Spalten
  und Referenzmodell (authz.py) nach.
- place: vereinseigene Orte (F-EVT-09)

Revision ID: 0006
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0006"
down_revision = "0005"

SCHEMA = """
CREATE TABLE place (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) <= 120),
  address text,
  lat double precision,
  lon double precision,
  created_by uuid REFERENCES member(id),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE event
  ADD COLUMN series_parent_id uuid REFERENCES event(id),
  ADD COLUMN generation integer NOT NULL DEFAULT 1,
  ADD COLUMN place_id uuid REFERENCES place(id),
  ADD COLUMN responsible_ids jsonb NOT NULL DEFAULT '[]';

ALTER TABLE occurrence
  ADD COLUMN location_override text,
  ADD COLUMN description_override text,
  ADD COLUMN capacity_override integer CHECK (capacity_override IS NULL OR capacity_override > 0),
  ADD COLUMN start_overridden boolean NOT NULL DEFAULT false,
  ADD COLUMN modified boolean NOT NULL DEFAULT false,
  ADD COLUMN responsible_ids jsonb NOT NULL DEFAULT '[]';
CREATE INDEX ON occurrence (event_id, original_local_date);

CREATE TABLE occurrence_responsible (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  UNIQUE (occurrence_id, member_id)
);
CREATE INDEX ON occurrence_responsible (member_id);
"""

FUNCTIONS = """
-- Wer ein Event angelegt hat, sieht es immer (F-EVT-08 AK3: steht ohne Verantwortliche dort und darf es bearbeiten),
-- auch als Vereins-Admin ohne Mitgliedschaft im Ziel-Rudel oder bei einem privaten Event ohne sich selbst einzuladen
CREATE OR REPLACE FUNCTION cf_visible_event_base_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  -- ohne Mitglieds-Kontext nichts (fail closed), sonst wären Vereinstermine für jede Verbindung sichtbar
  SELECT id FROM event WHERE deleted_at IS NULL AND visibility = 'club' AND cf_member() IS NOT NULL
  UNION SELECT e.id FROM event e JOIN event_rudel er ON er.event_id = e.id
        JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
        WHERE e.deleted_at IS NULL AND e.visibility = 'rudel' AND rm.member_id = cf_member()
  UNION SELECT e.id FROM event e JOIN event_invitee ei ON ei.event_id = e.id
        WHERE e.deleted_at IS NULL AND e.visibility = 'private' AND ei.member_id = cf_member()
  UNION SELECT e.id FROM event e JOIN event_responsible r ON r.event_id = e.id
        WHERE e.deleted_at IS NULL AND r.member_id = cf_member()
  UNION SELECT id FROM event WHERE deleted_at IS NULL AND created_by = cf_member()
$$;

CREATE OR REPLACE FUNCTION cf_event_audience(e uuid, OUT live boolean, OUT club boolean, OUT rudel jsonb, OUT members jsonb,
                                             OUT resp jsonb, OUT pv text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT ev.deleted_at IS NULL,
         ev.deleted_at IS NULL AND ev.visibility = 'club',
         CASE WHEN ev.deleted_at IS NULL AND ev.visibility = 'rudel'
              THEN cf_json_ids(ARRAY(SELECT rudel_id::text FROM event_rudel WHERE event_id = e)) ELSE '[]' END,
         CASE WHEN ev.deleted_at IS NULL
              THEN cf_json_ids(ARRAY(SELECT member_id::text FROM event_invitee WHERE event_id = e AND ev.visibility = 'private')
                               || ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e)
                               || ARRAY(SELECT ev.created_by::text WHERE ev.created_by IS NOT NULL))
              ELSE '[]' END,
         CASE WHEN ev.deleted_at IS NULL
              THEN cf_json_ids(ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e)) ELSE '[]' END,
         ev.participants_visibility
  FROM event ev WHERE ev.id = e
$$;

-- RLS (wie 0002, plus Verantwortliche einzelner Termine)
CREATE OR REPLACE FUNCTION cf_visible_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT o.id FROM occurrence o WHERE o.event_id = ANY (ARRAY(SELECT cf_visible_event_base_ids()))
  UNION SELECT c.occurrence_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE c.member_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT r.occurrence_id FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.member_id = cf_member() AND e.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION cf_visible_event_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_visible_event_base_ids()
  UNION SELECT o.event_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE c.member_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT o.event_id FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.member_id = cf_member() AND e.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION cf_participant_visible_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE o.id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
    AND (e.participants_visibility = 'all'
         OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = cf_member())
         OR EXISTS (SELECT 1 FROM occurrence_responsible r WHERE r.occurrence_id = o.id AND r.member_id = cf_member()))
$$;

CREATE FUNCTION cf_json_union(a jsonb, b jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS
$$ SELECT cf_json_ids(ARRAY(SELECT jsonb_array_elements_text(a)) || ARRAY(SELECT jsonb_array_elements_text(b))) $$;

-- Zielgruppen (wie 0003, plus Verantwortliche einzelner Termine und Anzeige-Spalten responsible_ids)
CREATE OR REPLACE FUNCTION cf_refresh_occurrence_audience(o uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  occ record; a record; committed jsonb; occ_resp jsonb; members jsonb; resp jsonb; c_always jsonb; all_vis boolean;
BEGIN
  SELECT id, event_id, in_window INTO occ FROM occurrence WHERE id = o;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO a FROM cf_event_audience(occ.event_id);
  committed := CASE WHEN a.live
                    THEN cf_json_ids(ARRAY(SELECT member_id::text FROM commitment WHERE occurrence_id = o))
                    ELSE '[]' END;
  occ_resp := cf_json_ids(ARRAY(SELECT member_id::text FROM occurrence_responsible WHERE occurrence_id = o));
  members := CASE WHEN a.live THEN cf_json_union(a.members, occ_resp) ELSE '[]' END;
  resp := CASE WHEN a.live THEN cf_json_union(a.resp, occ_resp) ELSE '[]' END;
  all_vis := a.pv = 'all';
  c_always := CASE WHEN all_vis THEN committed
                   ELSE cf_json_ids(ARRAY(SELECT x FROM jsonb_array_elements_text(committed) x WHERE resp ? x)) END;

  UPDATE occurrence SET aud_club = a.club, aud_rudel = a.rudel, aud_members = members, aud_always = committed,
                        responsible_ids = occ_resp
  WHERE id = o AND (aud_club, aud_rudel, aud_members, aud_always, responsible_ids)
                   IS DISTINCT FROM (a.club, a.rudel, members, committed, occ_resp);

  UPDATE occurrence_stats SET aud_club = a.club, aud_rudel = a.rudel, aud_members = members,
                              aud_always = committed, in_window = occ.in_window
  WHERE id = o AND (aud_club, aud_rudel, aud_members, aud_always, in_window)
                   IS DISTINCT FROM (a.club, a.rudel, members, committed, occ.in_window);

  UPDATE commitment SET aud_club = a.club AND all_vis,
                        aud_rudel = CASE WHEN all_vis THEN a.rudel ELSE '[]' END,
                        aud_members = CASE WHEN all_vis THEN members ELSE resp END,
                        aud_always = c_always, in_window = occ.in_window
  WHERE occurrence_id = o
    AND (aud_club, aud_rudel, aud_members, aud_always, in_window) IS DISTINCT FROM
        (a.club AND all_vis, CASE WHEN all_vis THEN a.rudel ELSE '[]' END,
         CASE WHEN all_vis THEN members ELSE resp END, c_always, occ.in_window);
END
$$;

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
                   responsible_ids = resp_all
  WHERE id = e AND (aud_club, aud_rudel, aud_members, aud_always, responsible_ids)
                   IS DISTINCT FROM (a.club, a.rudel, a.members, always, resp_all);
END
$$;

CREATE FUNCTION cf_trg_occurrence_responsible() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE o uuid := coalesce(NEW.occurrence_id, OLD.occurrence_id);
BEGIN
  PERFORM cf_refresh_occurrence_audience(o);
  PERFORM cf_refresh_event_row((SELECT event_id FROM occurrence WHERE id = o));
  RETURN NULL;
END
$$;

CREATE TRIGGER occurrence_responsible_audience AFTER INSERT OR UPDATE OR DELETE ON occurrence_responsible
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_responsible();
"""

POLICIES = [
    ("place", "cf_member() IS NOT NULL"),
    ("occurrence_responsible", "occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"),
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table, check in POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")
    op.execute("ALTER PUBLICATION powersync ADD TABLE place")
    op.execute("SELECT cf_refresh_event_audience(id) FROM event")  # füllt responsible_ids, Ersteller in aud_members


def _old_functions() -> str:
    """Funktionsstände aus 0002 und 0003, um sie beim Downgrade wiederherzustellen."""
    here = Path(__file__).parent
    out = []
    for name, wanted in (("0002_rls_set_based.py", ("cf_visible_event_base_ids", "cf_visible_occurrence_ids",
                                                     "cf_visible_event_ids", "cf_participant_visible_occurrence_ids")),
                         ("0003_sync_audience.py", ("cf_event_audience", "cf_refresh_occurrence_audience",
                                                    "cf_refresh_event_row"))):
        spec = importlib.util.spec_from_file_location(name, here / name)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        for stmt in mod.FUNCTIONS.split("\nCREATE "):
            body = stmt.removeprefix("OR REPLACE ").removeprefix("CREATE ")
            if any(body.startswith(f"FUNCTION {w}(") for w in wanted):
                out.append("CREATE OR REPLACE " + body.split("\n-- ")[0])
    return "\n".join(out)


def downgrade() -> None:
    op.execute(_old_functions())
    op.execute("""
DROP TRIGGER occurrence_responsible_audience ON occurrence_responsible;
DROP FUNCTION cf_trg_occurrence_responsible(), cf_json_union(jsonb, jsonb);
DROP TABLE occurrence_responsible;
ALTER TABLE event DROP COLUMN series_parent_id, DROP COLUMN generation, DROP COLUMN place_id,
  DROP COLUMN responsible_ids;
DROP TABLE place;
ALTER TABLE occurrence DROP COLUMN location_override, DROP COLUMN description_override,
  DROP COLUMN capacity_override, DROP COLUMN start_overridden, DROP COLUMN modified, DROP COLUMN responsible_ids;
""")
    op.execute("SELECT cf_refresh_event_audience(id) FROM event")  # Ersteller wieder aus aud_members
