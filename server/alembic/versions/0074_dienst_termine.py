"""Termine von Dienstkonten (`events:write`, docs/api/integration.md, `clubforge/service_events.py`).

- `event_source` bindet ein Event an Konto und Schlüssel des Dienstes. Teilt jemand die Serie, behalten beide Teile den
  Schlüssel (`from_date`). Nie im Sync; auf die Geräte geht nur `event.source_name`. Wird das Konto gelöscht, bleibt
  der Name stehen und die Bindung entfällt; `plugin_slug` erlaubt einem neu installierten Plugin die Übernahme.
- „Hand gewinnt“: `event.hand` und `occurrence.hand` nennen die Felder, die eine Person geändert hat. Das merken
  Trigger, damit kein Weg es vergisst. Person heißt `cf_member()` gesetzt. Verglichen werden nur Inhalte: Auch eine
  Zusage schreibt über die Trigger der Zielgruppe in beide Tabellen.
- Eigene Policies je Dienst neben denen der Mitglieder, statt die Sichtbarkeit (`cf_visible_event_ids`) zu erweitern:
  Daran hängen auch Zusagen, Fahrten und Unterhaltungen, und die sieht kein Dienst. Deshalb erfährt er über
  `cf_occurrence_has_deps` (0068), ob ein Termin Antworten hat; unter RLS hielte er jeden für frei und löschte ihn.
- Notbremse und Mengen: `event_source_write` zählt, der Stand steht am Konto.
- `responsible_pending`: Verantwortliche, die ein Dienst eingetragen hat, bis der Worker sie gebündelt meldet.

Revision ID: 0074
"""

from alembic import op

revision = "0074"
down_revision = "0073"

SCHEMA = """
ALTER TABLE event
  ADD COLUMN source_name text,
  ADD COLUMN hand text[] NOT NULL DEFAULT '{}';
-- Das Event eines Dienstes hat niemand angelegt: Es gehört dem Verein
ALTER TABLE event ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE occurrence ADD COLUMN hand text[] NOT NULL DEFAULT '{}';
ALTER TABLE service_account
  ADD COLUMN events_blocked_at timestamptz,
  ADD COLUMN events_released_until timestamptz;

CREATE TABLE event_source (
  event_id uuid PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE,
  account_id uuid REFERENCES service_account(id) ON DELETE SET NULL,
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 100),
  plugin_slug text,
  from_date date,
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON event_source (account_id, key);
CREATE INDEX ON event_source (plugin_slug) WHERE account_id IS NULL;

CREATE TABLE event_source_write (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES service_account(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  created boolean NOT NULL,
  heavy integer NOT NULL
);
CREATE INDEX ON event_source_write (account_id, at);

CREATE TABLE responsible_pending (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  name text NOT NULL,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES event(id) ON DELETE CASCADE,
  occurrence_id uuid REFERENCES occurrence(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON responsible_pending (account_id, member_id);
ALTER TABLE event_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_source_write ENABLE ROW LEVEL SECURITY;
ALTER TABLE responsible_pending ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON event_source, event_source_write, responsible_pending FROM cf_api;
GRANT SELECT, INSERT, UPDATE ON event_source TO cf_api;
GRANT SELECT, INSERT ON event_source_write TO cf_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON event_source, event_source_write, responsible_pending TO cf_worker;
"""

FUNCTIONS = """
-- Events des handelnden Dienstkontos. Beim Entfernen handelt ein Vereins-Admin für ein Konto, das schon abgeschaltet
-- sein kann
CREATE FUNCTION cf_service_event_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.event_id FROM event_source s JOIN service_account a ON a.id = s.account_id
  WHERE a.id = cf_integration()
    AND ((a.disabled_at IS NULL AND 'events:write' = ANY (a.scopes)) OR cf_is_club_admin())
$$;
CREATE FUNCTION cf_service_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id FROM occurrence WHERE event_id = ANY (ARRAY(SELECT cf_service_event_ids())) $$;

-- Verantwortliche, die ein Dienst eintragen darf: für andere sichtbar, nicht gesperrt und in der Zielgruppe
-- (`p_rudel` NULL: ganzer Verein)
CREATE FUNCTION cf_service_responsible(p_ids uuid[], p_rudel uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id FROM member m
  WHERE m.id = ANY (p_ids) AND m.listed AND m.app_blocked_at IS NULL AND cf_integration() IS NOT NULL
    AND (p_rudel IS NULL OR EXISTS (SELECT 1 FROM rudel_membership rm
                                    WHERE rm.member_id = m.id AND rm.rudel_id = ANY (p_rudel)))
$$;

-- Nicht archivierte Ziele; die Freigabe selbst prüfen `cf_integration_owner_ok` und `cf_plugin_service_owner`
CREATE FUNCTION cf_service_live_groups(p_ids uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT id FROM rudel WHERE id = ANY (p_ids) AND archived_at IS NULL AND visibility <> 'private'
    AND cf_integration() IS NOT NULL
$$;

-- Verbrauch und Notbremse des handelnden Kontos. Nach einer Freigabe zählt nur, was seit deren Ende geschah
CREATE FUNCTION cf_service_event_state()
RETURNS TABLE (blocked boolean, released boolean, minute int, created int, heavy int, upcoming int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.events_blocked_at IS NOT NULL, coalesce(a.events_released_until > now(), false),
    (SELECT count(*) FROM event_source_write w WHERE w.account_id = a.id AND w.at > now() - interval '1 minute')::int,
    (SELECT count(*) FROM event_source_write w
     WHERE w.account_id = a.id AND w.created AND w.at > now() - interval '1 day')::int,
    (SELECT coalesce(sum(w.heavy), 0) FROM event_source_write w
     WHERE w.account_id = a.id AND w.at > greatest(now() - interval '1 hour', a.events_released_until))::int,
    (SELECT count(*) FROM event_source s JOIN event e ON e.id = s.event_id AND e.deleted_at IS NULL
     WHERE s.account_id = a.id
       AND EXISTS (SELECT 1 FROM occurrence o WHERE o.event_id = e.id AND o.end_at > now()))::int
  FROM service_account a WHERE a.id = cf_integration()
$$;

-- Notbremse ziehen; wahr, wenn sie bisher nicht gezogen war (dann erfahren es die Vereins-Admins)
CREATE FUNCTION cf_service_events_block() RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH u AS (UPDATE service_account SET events_blocked_at = now()
             WHERE id = cf_integration() AND events_blocked_at IS NULL RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

CREATE FUNCTION cf_trg_event_hand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE f text[];
BEGIN
  f := array_remove(ARRAY[
    CASE WHEN NEW.title IS DISTINCT FROM OLD.title THEN 'title' END,
    CASE WHEN nullif(NEW.description, '') IS DISTINCT FROM nullif(OLD.description, '') THEN 'description' END,
    CASE WHEN nullif(NEW.location, '') IS DISTINCT FROM nullif(OLD.location, '')
           OR NEW.place_id IS DISTINCT FROM OLD.place_id THEN 'location' END,
    CASE WHEN NEW.all_day IS DISTINCT FROM OLD.all_day THEN 'all_day' END,
    CASE WHEN NEW.local_start IS DISTINCT FROM OLD.local_start THEN 'local_start' END,
    CASE WHEN NEW.duration_min IS DISTINCT FROM OLD.duration_min THEN 'duration_min' END,
    CASE WHEN NEW.rrule IS DISTINCT FROM OLD.rrule THEN 'rrule' END,
    CASE WHEN NEW.until_local IS DISTINCT FROM OLD.until_local THEN 'until_local' END,
    CASE WHEN NEW.visibility IS DISTINCT FROM OLD.visibility THEN 'rudel_ids' END,
    CASE WHEN NEW.capacity IS DISTINCT FROM OLD.capacity THEN 'capacity' END,
    CASE WHEN NEW.min_participants IS DISTINCT FROM OLD.min_participants THEN 'min_participants' END,
    CASE WHEN NEW.waitlist IS DISTINCT FROM OLD.waitlist THEN 'waitlist' END,
    CASE WHEN NEW.allow_maybe IS DISTINCT FROM OLD.allow_maybe THEN 'allow_maybe' END,
    CASE WHEN NEW.rsvp_deadline_min IS DISTINCT FROM OLD.rsvp_deadline_min THEN 'rsvp_deadline_min' END,
    CASE WHEN (NEW.rsvp_open_min, NEW.rsvp_open_days, NEW.rsvp_open_time)
           IS DISTINCT FROM (OLD.rsvp_open_min, OLD.rsvp_open_days, OLD.rsvp_open_time) THEN 'rsvp_opens' END,
    CASE WHEN NEW.allow_decline_after_deadline IS DISTINCT FROM OLD.allow_decline_after_deadline
         THEN 'allow_decline_after_deadline' END,
    CASE WHEN NEW.participants_visibility IS DISTINCT FROM OLD.participants_visibility
         THEN 'participants_visibility' END,
    CASE WHEN NEW.color IS DISTINCT FROM OLD.color THEN 'color' END,
    CASE WHEN NEW.allow_guests IS DISTINCT FROM OLD.allow_guests THEN 'allow_guests' END,
    CASE WHEN NEW.max_guests IS DISTINCT FROM OLD.max_guests THEN 'max_guests' END], NULL);
  IF f <> '{}' THEN
    NEW.hand := ARRAY(SELECT DISTINCT x FROM unnest(OLD.hand || f) x ORDER BY x);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_event_link_hand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF cf_member() IS NOT NULL THEN
    UPDATE event SET hand = hand || TG_ARGV[0]
    WHERE id = coalesce(NEW.event_id, OLD.event_id) AND source_name IS NOT NULL AND NOT TG_ARGV[0] = ANY (hand);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_occurrence_hand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE f text[];
BEGIN
  f := array_remove(ARRAY[
    CASE WHEN NEW.title_override IS DISTINCT FROM OLD.title_override THEN 'title' END,
    CASE WHEN NEW.location_override IS DISTINCT FROM OLD.location_override THEN 'location' END,
    CASE WHEN NEW.description_override IS DISTINCT FROM OLD.description_override THEN 'description' END,
    CASE WHEN NEW.capacity_override IS DISTINCT FROM OLD.capacity_override THEN 'capacity' END,
    -- zieht nur die Serie um, ist der einzelne Termin nicht von Hand geändert
    CASE WHEN NEW.start_overridden AND (NEW.start_at, NEW.end_at) IS DISTINCT FROM (OLD.start_at, OLD.end_at)
         THEN 'time' END,
    CASE WHEN (NEW.cancelled_at IS NULL) IS DISTINCT FROM (OLD.cancelled_at IS NULL)
           AND coalesce(NEW.cancel_reason, OLD.cancel_reason, '') <> 'Serie geändert' THEN 'cancelled' END], NULL);
  IF f <> '{}' AND EXISTS (SELECT 1 FROM event WHERE id = NEW.event_id AND source_name IS NOT NULL) THEN
    NEW.hand := ARRAY(SELECT DISTINCT x FROM unnest(OLD.hand || f) x ORDER BY x);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_occurrence_link_hand() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF cf_member() IS NOT NULL THEN
    UPDATE occurrence o SET hand = o.hand || 'responsible_ids'::text
    FROM event e WHERE o.id = coalesce(NEW.occurrence_id, OLD.occurrence_id) AND e.id = o.event_id
      AND e.source_name IS NOT NULL AND NOT 'responsible_ids' = ANY (o.hand);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER event_hand BEFORE UPDATE OF title, description, location, place_id, all_day, local_start, duration_min,
    rrule, until_local, visibility, capacity, min_participants, waitlist, allow_maybe, rsvp_deadline_min,
    rsvp_open_min, rsvp_open_days, rsvp_open_time, allow_decline_after_deadline, participants_visibility, color,
    allow_guests, max_guests ON event
  FOR EACH ROW WHEN (OLD.source_name IS NOT NULL AND cf_member() IS NOT NULL) EXECUTE FUNCTION cf_trg_event_hand();
CREATE TRIGGER event_rudel_hand AFTER INSERT OR DELETE ON event_rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_link_hand('rudel_ids');
CREATE TRIGGER event_responsible_hand AFTER INSERT OR DELETE ON event_responsible
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_link_hand('responsible_ids');
CREATE TRIGGER occurrence_hand BEFORE UPDATE OF title_override, location_override, description_override,
    capacity_override, start_at, end_at, cancelled_at ON occurrence
  FOR EACH ROW WHEN (cf_member() IS NOT NULL) EXECUTE FUNCTION cf_trg_occurrence_hand();
CREATE TRIGGER occurrence_responsible_hand AFTER INSERT OR DELETE ON occurrence_responsible
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_link_hand();
"""

EVENTS = "ANY (ARRAY(SELECT cf_service_event_ids()))"
OCCURRENCES = "ANY (ARRAY(SELECT cf_service_occurrence_ids()))"
POLICIES = {"event": f"id = {EVENTS}", "event_rudel": f"event_id = {EVENTS}",
            "event_responsible": f"event_id = {EVENTS}",
            "event_invitee": f"event_id = {EVENTS}", "occurrence": f"event_id = {EVENTS}",
            "occurrence_responsible": f"occurrence_id = {OCCURRENCES}", "occurrence_stats": f"id = {OCCURRENCES}"}
SEEN = "event_id = ANY (ARRAY(SELECT cf_visible_event_ids()))"

API = ["cf_service_event_ids()", "cf_service_occurrence_ids()", "cf_service_responsible(uuid[], uuid[])",
       "cf_service_live_groups(uuid[])", "cf_service_event_state()", "cf_service_events_block()"]
TRIGGERS = ["cf_trg_event_hand()", "cf_trg_event_link_hand()", "cf_trg_occurrence_hand()",
            "cf_trg_occurrence_link_hand()"]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table, check in POLICIES.items():
        for action in ("SELECT", "UPDATE", "DELETE"):
            with_check = f" WITH CHECK ({check})" if action == "UPDATE" else ""
            op.execute(f"CREATE POLICY {table}_service_{action.lower()} ON {table} FOR {action} TO cf_api "
                       f"USING ({check}){with_check}")
    # Mitglieder sehen die Bindung ihrer sichtbaren Termine (Formular) und legen sie beim Teilen einer Serie an;
    # lösen und übernehmen nur Vereins-Admins
    own = "account_id = cf_integration()"
    op.execute(f"CREATE POLICY event_source_select ON event_source FOR SELECT TO cf_api "
               f"USING ({own} OR cf_is_club_admin() OR {SEEN})")
    op.execute(f"CREATE POLICY event_source_insert ON event_source FOR INSERT TO cf_api "
               f"WITH CHECK ({own} OR (cf_member() IS NOT NULL AND {SEEN}))")
    op.execute(f"CREATE POLICY event_source_update ON event_source FOR UPDATE TO cf_api "
               f"USING ({own} OR cf_is_club_admin()) WITH CHECK ({own} OR cf_is_club_admin())")
    op.execute(f"CREATE POLICY event_source_write_own ON event_source_write FOR ALL TO cf_api "
               f"USING ({own}) WITH CHECK ({own})")
    for f in [*API, *TRIGGERS]:
        op.execute(f"REVOKE ALL ON FUNCTION {f} FROM PUBLIC, cf_api, cf_worker")
    for f in API:
        op.execute(f"GRANT EXECUTE ON FUNCTION {f} TO cf_api")


def downgrade() -> None:
    for table in POLICIES:
        for action in ("select", "update", "delete"):
            op.execute(f"DROP POLICY {table}_service_{action} ON {table}")
    op.execute("""
DROP TRIGGER event_hand ON event; DROP TRIGGER event_rudel_hand ON event_rudel;
DROP TRIGGER event_responsible_hand ON event_responsible; DROP TRIGGER occurrence_hand ON occurrence;
DROP TRIGGER occurrence_responsible_hand ON occurrence_responsible;
DROP TABLE responsible_pending, event_source_write, event_source;
""")
    op.execute("DROP FUNCTION " + ", ".join([*API, *TRIGGERS]))
    op.execute("""
ALTER TABLE service_account DROP COLUMN events_blocked_at, DROP COLUMN events_released_until;
ALTER TABLE occurrence DROP COLUMN hand;
UPDATE event SET created_by = (SELECT id FROM member ORDER BY created_at, id LIMIT 1) WHERE created_by IS NULL;
ALTER TABLE event ALTER COLUMN created_by SET NOT NULL;
ALTER TABLE event DROP COLUMN source_name, DROP COLUMN hand;
""")
