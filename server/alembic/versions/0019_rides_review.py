"""Mitfahrten nach dem Review: eigene Fahrten halten den Termin sichtbar, Mitfahrende wie Zusagen (F-RIDE, F-RSVP-02).

- Wer fährt oder mitfährt, sieht den Termin samt Event weiter, auch wenn er sonst nicht mehr sichtbar wäre (Rudel
  verlassen, Termin privat gemacht), genau wie mit einer Zusage (F-EVT-07 AK3): `cf_visible_occurrence_ids`,
  `cf_visible_event_ids` und die `aud_always`-Listen von event, occurrence und occurrence_stats zählen Fahrer:innen
  und Mitfahrende mit. Sonst fänden ride.leave/cancel/update die Fahrt nicht mehr (404), die Person belegte weiter
  einen Platz und bekäme Benachrichtigungen zu einem Termin, den sie nicht sieht. Wie bei der Zusage zählt jede
  eigene Fahrt, auch eine abgesagte; Aussteigen löscht die Zeile.
- Mitfahrende (ride_passenger) sieht bei eingeschränkter Teilnehmerliste nur, wer die Zusagen sieht (Verantwortliche),
  dazu die Person, die fährt, und die Person selbst (eigene Zeile wie die eigene Zusage, Stream `me`). Die Fahrt selbst
  sieht weiter jede:r, die/der den Termin sieht; die Belegung steht als Zahl auf der Fahrt (`ride.taken`, Trigger).
- Die Zielgruppen von ride und ride_passenger setzt jetzt `cf_refresh_occurrence_audience` wie bei commitment; der
  Trigger `occurrence_rides` (Kopie der Termin-Zielgruppe, 0014) entfällt. Neue Fahrten und Mitfahrende stoßen die
  Neuberechnung an wie eine Zusage (`cf_trg_ride_people`).

Ersetzte Funktionen stehen vollständig hier, die Änderung jeweils im Block „Review Mitfahrten (0019)“.

Revision ID: 0019
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0019"
down_revision = "0016"

FUNCTIONS = """
-- RLS (wie 0006, dazu eigene Fahrten und Mitfahrten wie Zusagen)
CREATE OR REPLACE FUNCTION cf_visible_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT o.id FROM occurrence o WHERE o.event_id = ANY (ARRAY(SELECT cf_visible_event_base_ids()))
  UNION SELECT c.occurrence_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE c.member_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT r.occurrence_id FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.member_id = cf_member() AND e.deleted_at IS NULL
  -- Review Mitfahrten (0019)
  UNION SELECT r.occurrence_id FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.driver_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT r.occurrence_id FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
        JOIN occurrence o ON o.id = r.occurrence_id JOIN event e ON e.id = o.event_id
        WHERE p.member_id = cf_member() AND e.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION cf_visible_event_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_visible_event_base_ids()
  UNION SELECT o.event_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE c.member_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT o.event_id FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.member_id = cf_member() AND e.deleted_at IS NULL
  -- Review Mitfahrten (0019)
  UNION SELECT o.event_id FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.driver_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT o.event_id FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
        JOIN occurrence o ON o.id = r.occurrence_id JOIN event e ON e.id = o.event_id
        WHERE p.member_id = cf_member() AND e.deleted_at IS NULL
$$;

-- Fahrten, deren Mitfahrende ich sehen darf: wie die Zusagen (F-RSVP-02), dazu die eigenen als Fahrer:in
CREATE FUNCTION cf_passenger_visible_ride_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT id FROM ride WHERE occurrence_id = ANY (ARRAY(SELECT cf_participant_visible_occurrence_ids()))
  UNION SELECT r.id FROM ride r JOIN occurrence o ON o.id = r.occurrence_id JOIN event e ON e.id = o.event_id
        WHERE r.driver_id = cf_member() AND e.deleted_at IS NULL
$$;

-- Zielgruppen (wie 0006, dazu Fahrten und Mitfahrende)
CREATE OR REPLACE FUNCTION cf_refresh_occurrence_audience(o uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  occ record; a record; committed jsonb; occ_resp jsonb; members jsonb; resp jsonb; c_always jsonb; all_vis boolean;
BEGIN
  SELECT id, event_id, in_window INTO occ FROM occurrence WHERE id = o;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO a FROM cf_event_audience(occ.event_id);
  -- Review Mitfahrten (0019): Fahrer:innen und Mitfahrende halten den Termin wie eine Zusage
  committed := CASE WHEN a.live
                    THEN cf_json_ids(ARRAY(SELECT member_id::text FROM commitment WHERE occurrence_id = o)
                                     || ARRAY(SELECT driver_id::text FROM ride WHERE occurrence_id = o)
                                     || ARRAY(SELECT p.member_id::text FROM ride_passenger p
                                              JOIN ride r ON r.id = p.ride_id WHERE r.occurrence_id = o))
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

  -- Review Mitfahrten (0019): Fahrten wie der Termin; Mitfahrende wie Zusagen, dazu die Person, die fährt
  UPDATE ride SET aud_club = a.club, aud_rudel = a.rudel, aud_members = members, aud_always = committed,
                  in_window = occ.in_window
  WHERE occurrence_id = o AND (aud_club, aud_rudel, aud_members, aud_always, in_window)
                              IS DISTINCT FROM (a.club, a.rudel, members, committed, occ.in_window);

  UPDATE ride_passenger p SET aud_club = a.club AND all_vis,
                              aud_rudel = CASE WHEN all_vis THEN a.rudel ELSE '[]' END,
                              aud_members = CASE WHEN all_vis THEN members ELSE resp END,
                              aud_always = CASE WHEN a.live
                                                THEN cf_json_union(c_always, jsonb_build_array(r.driver_id::text))
                                                ELSE '[]' END,
                              in_window = occ.in_window
  FROM ride r WHERE r.id = p.ride_id AND r.occurrence_id = o
    AND (p.aud_club, p.aud_rudel, p.aud_members, p.aud_always, p.in_window) IS DISTINCT FROM
        (a.club AND all_vis, CASE WHEN all_vis THEN a.rudel ELSE '[]' END,
         CASE WHEN all_vis THEN members ELSE resp END,
         CASE WHEN a.live THEN cf_json_union(c_always, jsonb_build_array(r.driver_id::text)) ELSE '[]' END,
         occ.in_window);
END
$$;

-- wie 0012, dazu Fahrer:innen und Mitfahrende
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
                 || ARRAY(SELECT r.member_id::text FROM occurrence_responsible r
                          JOIN occurrence o ON o.id = r.occurrence_id WHERE o.event_id = e)
                 -- Review Mitfahrten (0019)
                 || ARRAY(SELECT r.driver_id::text FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
                          WHERE o.event_id = e)
                 || ARRAY(SELECT p.member_id::text FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                          JOIN occurrence o ON o.id = r.occurrence_id WHERE o.event_id = e)) ELSE '[]' END;
  resp_all := cf_json_ids(ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e));
  UPDATE event SET aud_club = a.club, aud_rudel = a.rudel, aud_members = a.members, aud_always = always,
                   responsible_ids = resp_all, rudel_ids = a.rudel
  WHERE id = e AND (aud_club, aud_rudel, aud_members, aud_always, responsible_ids, rudel_ids)
                   IS DISTINCT FROM (a.club, a.rudel, a.members, always, resp_all, a.rudel);
END
$$;

-- Neue Fahrt oder Mitfahrt (oder eine weniger): Zielgruppen wie bei einer Zusage, dazu die Belegung der Fahrt.
-- Erst der Termin, dann die Fahrt: dieselbe Sperrreihenfolge wie in den Commands (rides.py).
CREATE FUNCTION cf_trg_ride_people() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE o uuid; r uuid;
BEGIN
  IF TG_TABLE_NAME = 'ride' AND TG_OP = 'DELETE' THEN o := OLD.occurrence_id;
  ELSIF TG_TABLE_NAME = 'ride' THEN o := NEW.occurrence_id;
  ELSIF TG_OP = 'DELETE' THEN r := OLD.ride_id;
  ELSE r := NEW.ride_id;
  END IF;
  IF r IS NOT NULL THEN
    SELECT occurrence_id INTO o FROM ride WHERE id = r;
  END IF;
  PERFORM cf_refresh_occurrence_audience(o);
  PERFORM cf_refresh_event_row((SELECT event_id FROM occurrence WHERE id = o));
  IF r IS NOT NULL THEN
    UPDATE ride SET taken = (SELECT count(*) FROM ride_passenger WHERE ride_id = r) WHERE id = r;
  END IF;
  RETURN NULL;
END
$$;
"""

TRIGGERS = """
DROP TRIGGER occurrence_rides ON occurrence;
DROP TRIGGER ride_passenger_audience ON ride_passenger;
DROP FUNCTION cf_trg_occurrence_rides(), cf_trg_ride_passenger_insert();
CREATE TRIGGER ride_people AFTER INSERT OR DELETE ON ride
  FOR EACH ROW EXECUTE FUNCTION cf_trg_ride_people();
CREATE TRIGGER ride_passenger_people AFTER INSERT OR DELETE ON ride_passenger
  FOR EACH ROW EXECUTE FUNCTION cf_trg_ride_people();
"""

PASSENGER_OLD = "ride_id = ANY (ARRAY(SELECT id FROM ride))"
PASSENGER_NEW = "member_id = cf_member() OR ride_id = ANY (ARRAY(SELECT cf_passenger_visible_ride_ids()))"


def _passenger_policies(check: str) -> None:
    for action in ("select", "update", "delete"):
        op.execute(f"DROP POLICY ride_passenger_{action} ON ride_passenger")
    op.execute(f"CREATE POLICY ride_passenger_select ON ride_passenger FOR SELECT TO cf_api USING ({check})")
    op.execute(f"CREATE POLICY ride_passenger_update ON ride_passenger FOR UPDATE TO cf_api USING ({check}) "
               "WITH CHECK (true)")
    op.execute(f"CREATE POLICY ride_passenger_delete ON ride_passenger FOR DELETE TO cf_api USING ({check})")


def upgrade() -> None:
    op.execute("ALTER TABLE ride ADD COLUMN taken integer NOT NULL DEFAULT 0")
    op.execute(FUNCTIONS)
    op.execute(TRIGGERS)
    _passenger_policies(PASSENGER_NEW)
    op.execute("UPDATE ride r SET taken = (SELECT count(*) FROM ride_passenger p WHERE p.ride_id = r.id)")
    op.execute("SELECT cf_refresh_event_audience(id) FROM event")


def _functions_of(filename: str, names: tuple[str, ...], attr: str = "FUNCTIONS") -> str:
    """Funktionsstände aus einer älteren Migration, um sie beim Downgrade wiederherzustellen."""
    spec = importlib.util.spec_from_file_location(filename, Path(__file__).parent / filename)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = []
    for stmt in getattr(mod, attr).split("\nCREATE "):
        body = stmt.removeprefix("OR REPLACE ").removeprefix("CREATE ")
        if any(body.startswith(f"FUNCTION {n}(") for n in names):
            out.append("CREATE OR REPLACE " + body.split("\n-- ")[0])
    if len(out) != len(names):
        raise RuntimeError(f"Funktionen {names} nicht vollständig in {filename} gefunden")
    return "\n".join(out)


def downgrade() -> None:
    _passenger_policies(PASSENGER_OLD)
    op.execute("""
DROP TRIGGER ride_people ON ride;
DROP TRIGGER ride_passenger_people ON ride_passenger;
DROP FUNCTION cf_trg_ride_people(), cf_passenger_visible_ride_ids();
""")
    op.execute(_functions_of("0006_events_series.py", ("cf_visible_occurrence_ids", "cf_visible_event_ids",
                                                       "cf_refresh_occurrence_audience")))
    op.execute(_functions_of("0012_event_rudel_ids.py", ("cf_refresh_event_row",), "FUNCTION"))
    op.execute(_functions_of("0014_rides.py", ("cf_trg_occurrence_rides", "cf_trg_ride_passenger_insert")))
    op.execute("""
CREATE TRIGGER occurrence_rides AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always, in_window ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_rides();
CREATE TRIGGER ride_passenger_audience BEFORE INSERT ON ride_passenger
  FOR EACH ROW EXECUTE FUNCTION cf_trg_ride_passenger_insert();
ALTER TABLE ride DROP COLUMN taken;
""")
    op.execute("SELECT cf_refresh_event_audience(id) FROM event")
    # Mitfahrende wieder wie der Termin (0014)
    op.execute("""UPDATE ride_passenger p SET aud_club = r.aud_club, aud_rudel = r.aud_rudel,
                    aud_members = r.aud_members, aud_always = r.aud_always, in_window = r.in_window
                  FROM ride r WHERE r.id = p.ride_id""")
