"""Zusagebeginn: Ab wann Zusagen möglich sind (Entwurf „Termine schreiben“, 0.8.4)

- `event`: die Regel in einer von zwei Formen, `rsvp_open_min` (Minuten vor Beginn) oder `rsvp_open_days` und
  `rsvp_open_time` („sieben Tage vorher um 20:00“, Ortszeit).
- `occurrence.rsvp_opens_at`: der ausgerechnete Zeitpunkt je Einzeltermin. Ihn pflegen nur Trigger, damit Serie,
  Verschieben, Teilen, Worker und Seed denselben Wert bekommen; App und Server vergleichen nur noch ihn.
- Liegt der Beginn nicht vor dem Anmeldeschluss (einzeln verschobener Termin, geänderte Frist einer älteren App),
  entfällt er für diesen Termin: Sonst ließe sich nie zusagen.

Nur neue Spalten ohne Pflicht: Ein älterer Server läuft damit weiter.

Revision ID: 0073
Revises: 0071
"""

from alembic import op

revision = "0073"
down_revision = "0071"
branch_labels = None
depends_on = None

PATH = "public, pg_temp"

SCHEMA = """
ALTER TABLE event
  ADD COLUMN rsvp_open_min integer CHECK (rsvp_open_min BETWEEN 1 AND 129600),
  ADD COLUMN rsvp_open_days integer CHECK (rsvp_open_days BETWEEN 0 AND 90),
  ADD COLUMN rsvp_open_time text CHECK (rsvp_open_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT event_rsvp_open_check CHECK (
    (rsvp_open_days IS NULL) = (rsvp_open_time IS NULL) AND (rsvp_open_min IS NULL OR rsvp_open_days IS NULL));
ALTER TABLE occurrence ADD COLUMN rsvp_opens_at timestamptz;
"""

FUNCTIONS = f"""
-- Wandzeit → Zeitpunkt wie recurrence.to_utc: Im Oktober gilt das erste Vorkommen der doppelten Stunde (Postgres nähme
-- das zweite), im März rückt eine fehlende Zeit um die Lücke vor (wie Postgres).
CREATE FUNCTION cf_wall_time(p_local timestamp, p_tz text) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = {PATH} AS
$$
  SELECT CASE WHEN (t - interval '1 hour') AT TIME ZONE p_tz = p_local THEN t - interval '1 hour' ELSE t END
  FROM (SELECT p_local AT TIME ZONE p_tz AS t) x
$$;

CREATE FUNCTION cf_rsvp_opens_at(p_event uuid, p_start timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = {PATH} AS
$$
  SELECT CASE WHEN x.at < p_start - make_interval(mins => x.deadline) THEN x.at END
  FROM (SELECT e.rsvp_deadline_min AS deadline,
               CASE WHEN e.rsvp_open_min IS NOT NULL THEN p_start - make_interval(mins => e.rsvp_open_min)
                    WHEN e.rsvp_open_days IS NOT NULL
                    THEN cf_wall_time((p_start AT TIME ZONE e.tzid)::date - e.rsvp_open_days
                                      + e.rsvp_open_time::time, e.tzid) END AS at
        FROM event e WHERE e.id = p_event) x
$$;

CREATE FUNCTION cf_trg_occurrence_rsvp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = {PATH} AS
$$ BEGIN NEW.rsvp_opens_at := cf_rsvp_opens_at(NEW.event_id, NEW.start_at); RETURN NEW; END $$;

-- Vergangene Termine bleiben, wie sie sind: Für sie zählt der Beginn nicht mehr
CREATE FUNCTION cf_trg_event_rsvp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = {PATH} AS
$$
BEGIN
  UPDATE occurrence SET rsvp_opens_at = cf_rsvp_opens_at(NEW.id, start_at), updated_at = now()
  WHERE event_id = NEW.id AND start_at > now()
    AND rsvp_opens_at IS DISTINCT FROM cf_rsvp_opens_at(NEW.id, start_at);
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION cf_wall_time(timestamp, text), cf_rsvp_opens_at(uuid, timestamptz), cf_trg_occurrence_rsvp(),
  cf_trg_event_rsvp() FROM PUBLIC, cf_api, cf_worker;

CREATE TRIGGER occurrence_rsvp BEFORE INSERT OR UPDATE OF start_at, event_id ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_rsvp();
CREATE TRIGGER event_rsvp AFTER UPDATE OF rsvp_open_min, rsvp_open_days, rsvp_open_time, rsvp_deadline_min, tzid
  ON event
  FOR EACH ROW WHEN ((OLD.rsvp_open_min, OLD.rsvp_open_days, OLD.rsvp_open_time, OLD.rsvp_deadline_min, OLD.tzid)
    IS DISTINCT FROM (NEW.rsvp_open_min, NEW.rsvp_open_days, NEW.rsvp_open_time, NEW.rsvp_deadline_min, NEW.tzid))
  EXECUTE FUNCTION cf_trg_event_rsvp();
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute("DROP TRIGGER event_rsvp ON event; DROP TRIGGER occurrence_rsvp ON occurrence")
    op.execute("""DROP FUNCTION cf_trg_event_rsvp(), cf_trg_occurrence_rsvp(), cf_rsvp_opens_at(uuid, timestamptz),
                    cf_wall_time(timestamp, text)""")
    op.execute("ALTER TABLE occurrence DROP COLUMN rsvp_opens_at")
    op.execute("""ALTER TABLE event DROP CONSTRAINT event_rsvp_open_check, DROP COLUMN rsvp_open_min,
                    DROP COLUMN rsvp_open_days, DROP COLUMN rsvp_open_time""")
