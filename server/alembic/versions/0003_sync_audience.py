"""Zielgruppen-Spalten für die Sync Streams (SPEC-v2 Entscheidung B8).

Befund im Spike: Streams, die über Unterabfragen auf Termine filtern (`occurrence_id IN (SELECT id FROM
occurrence WHERE …)`), erzeugen einen Bucket pro Termin; ab ~200 Terminen pro Person reißt PowerSync das Limit
von 1000 Parameter-Ergebnissen (PSYNC_S2305). Lösung: Die Zielgruppe steht auf jeder synchronisierten Zeile,
gepflegt von Triggern. Buckets entstehen dann pro Rudel bzw. pro Person, nicht pro Termin.

Bedeutung (gleich für event, occurrence, occurrence_stats, commitment): Mitglied m bekommt die Zeile, wenn
  (in_window UND (aud_club ODER aud_rudel ∩ Rudel(m) ≠ ∅ ODER m ∈ aud_members)) ODER m ∈ aud_always.
Für event gilt kein Fenster. Die Spalten werden nie an Clients ausgeliefert (sync-config wählt Spalten aus),
sonst würde z. B. aud_always die Teilnehmerliste verraten.

Revision ID: 0003
"""

from alembic import op

revision = "0003"
down_revision = "0002"

AUD = """
  ADD COLUMN aud_club boolean NOT NULL DEFAULT false,
  ADD COLUMN aud_rudel jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN aud_members jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN aud_always jsonb NOT NULL DEFAULT '[]'"""

SCHEMA = f"""
ALTER TABLE event {AUD};
ALTER TABLE occurrence {AUD};
ALTER TABLE occurrence_stats {AUD}, ADD COLUMN in_window boolean NOT NULL DEFAULT true;
ALTER TABLE commitment {AUD}, ADD COLUMN in_window boolean NOT NULL DEFAULT true;
ALTER TABLE message_reaction ADD COLUMN conversation_id uuid, ADD COLUMN in_window boolean NOT NULL DEFAULT true;
"""

FUNCTIONS = """
CREATE FUNCTION cf_json_ids(ids text[]) RETURNS jsonb LANGUAGE sql IMMUTABLE AS
$$ SELECT coalesce(jsonb_agg(DISTINCT x ORDER BY x), '[]') FROM unnest(ids) AS x WHERE x IS NOT NULL $$;

-- Zielgruppe eines Events (F-EVT-07/08); gelöschte Events haben keine
CREATE FUNCTION cf_event_audience(e uuid, OUT live boolean, OUT club boolean, OUT rudel jsonb, OUT members jsonb,
                                  OUT resp jsonb, OUT pv text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT ev.deleted_at IS NULL,
         ev.deleted_at IS NULL AND ev.visibility = 'club',
         CASE WHEN ev.deleted_at IS NULL AND ev.visibility = 'rudel'
              THEN cf_json_ids(ARRAY(SELECT rudel_id::text FROM event_rudel WHERE event_id = e)) ELSE '[]' END,
         CASE WHEN ev.deleted_at IS NULL
              THEN cf_json_ids(ARRAY(SELECT member_id::text FROM event_invitee WHERE event_id = e AND ev.visibility = 'private')
                               || ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e))
              ELSE '[]' END,
         CASE WHEN ev.deleted_at IS NULL
              THEN cf_json_ids(ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e)) ELSE '[]' END,
         ev.participants_visibility
  FROM event ev WHERE ev.id = e
$$;

-- Termin, Belegung und Zusagen eines Termins; schreibt nur geänderte Zeilen (sonst unnötige Replikation)
CREATE FUNCTION cf_refresh_occurrence_audience(o uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  occ record; a record; committed jsonb; c_always jsonb; all_vis boolean;
BEGIN
  SELECT id, event_id, in_window INTO occ FROM occurrence WHERE id = o;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO a FROM cf_event_audience(occ.event_id);
  committed := CASE WHEN a.live
                    THEN cf_json_ids(ARRAY(SELECT member_id::text FROM commitment WHERE occurrence_id = o))
                    ELSE '[]' END;
  all_vis := a.pv = 'all';
  -- Teilnehmerliste nur für Verantwortliche (F-RSVP-02): Zusagen gehen dann nur an sie
  c_always := CASE WHEN all_vis THEN committed
                   ELSE cf_json_ids(ARRAY(SELECT x FROM jsonb_array_elements_text(committed) x WHERE a.resp ? x)) END;

  UPDATE occurrence SET aud_club = a.club, aud_rudel = a.rudel, aud_members = a.members, aud_always = committed
  WHERE id = o AND (aud_club, aud_rudel, aud_members, aud_always) IS DISTINCT FROM (a.club, a.rudel, a.members, committed);

  UPDATE occurrence_stats SET aud_club = a.club, aud_rudel = a.rudel, aud_members = a.members,
                              aud_always = committed, in_window = occ.in_window
  WHERE id = o AND (aud_club, aud_rudel, aud_members, aud_always, in_window)
                   IS DISTINCT FROM (a.club, a.rudel, a.members, committed, occ.in_window);

  UPDATE commitment SET aud_club = a.club AND all_vis,
                        aud_rudel = CASE WHEN all_vis THEN a.rudel ELSE '[]' END,
                        aud_members = CASE WHEN all_vis THEN a.members ELSE a.resp END,
                        aud_always = c_always, in_window = occ.in_window
  WHERE occurrence_id = o
    AND (aud_club, aud_rudel, aud_members, aud_always, in_window) IS DISTINCT FROM
        (a.club AND all_vis, CASE WHEN all_vis THEN a.rudel ELSE '[]' END,
         CASE WHEN all_vis THEN a.members ELSE a.resp END, c_always, occ.in_window);
END
$$;

-- Nur die Event-Zeile; aud_always = alle mit einer Zusage zu irgendeinem Termin (F-EVT-07 AK3)
CREATE FUNCTION cf_refresh_event_row(e uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  a record; committed jsonb;
BEGIN
  SELECT * INTO a FROM cf_event_audience(e);
  IF NOT FOUND THEN RETURN; END IF;
  committed := CASE WHEN a.live THEN cf_json_ids(ARRAY(
                 SELECT c.member_id::text FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                 WHERE o.event_id = e)) ELSE '[]' END;
  UPDATE event SET aud_club = a.club, aud_rudel = a.rudel, aud_members = a.members, aud_always = committed
  WHERE id = e AND (aud_club, aud_rudel, aud_members, aud_always) IS DISTINCT FROM (a.club, a.rudel, a.members, committed);
END
$$;

CREATE FUNCTION cf_refresh_event_audience(e uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_event_row(e);
  PERFORM cf_refresh_occurrence_audience(id) FROM occurrence WHERE event_id = e;
END
$$;

-- ---------------------------------------------------------------- Trigger

CREATE FUNCTION cf_trg_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN PERFORM cf_refresh_event_audience(NEW.id); RETURN NULL; END $$;

CREATE FUNCTION cf_trg_event_child() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM cf_refresh_event_audience(OLD.event_id); END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.event_id IS DISTINCT FROM OLD.event_id) THEN
    PERFORM cf_refresh_event_audience(NEW.event_id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_occurrence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN PERFORM cf_refresh_occurrence_audience(NEW.id); RETURN NULL; END $$;

CREATE FUNCTION cf_trg_commitment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE o uuid;
BEGIN
  FOR o IN SELECT DISTINCT x FROM unnest(ARRAY[
      CASE WHEN TG_OP <> 'INSERT' THEN OLD.occurrence_id END,
      CASE WHEN TG_OP <> 'DELETE' THEN NEW.occurrence_id END]) AS x WHERE x IS NOT NULL LOOP
    PERFORM cf_refresh_occurrence_audience(o);
    PERFORM cf_refresh_event_row((SELECT event_id FROM occurrence WHERE id = o));
  END LOOP;
  RETURN NULL;
END
$$;

-- Neue Belegungs-Zeile übernimmt die Zielgruppe ihres Termins
CREATE FUNCTION cf_trg_occurrence_stats_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT aud_club, aud_rudel, aud_members, aud_always, in_window
    INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window
    FROM occurrence WHERE id = NEW.id;
  RETURN NEW;
END
$$;

-- Reaktionen: Unterhaltung und Fenster der Nachricht, damit die Buckets pro Unterhaltung entstehen
CREATE FUNCTION cf_trg_reaction_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT conversation_id, in_window INTO NEW.conversation_id, NEW.in_window FROM message WHERE id = NEW.message_id;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_message_window() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE message_reaction SET in_window = NEW.in_window WHERE message_id = NEW.id AND in_window <> NEW.in_window;
  RETURN NULL;
END
$$;

CREATE TRIGGER event_audience AFTER INSERT OR UPDATE OF visibility, participants_visibility, deleted_at ON event
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event();
CREATE TRIGGER event_rudel_audience AFTER INSERT OR UPDATE OR DELETE ON event_rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_child();
CREATE TRIGGER event_invitee_audience AFTER INSERT OR UPDATE OR DELETE ON event_invitee
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_child();
CREATE TRIGGER event_responsible_audience AFTER INSERT OR UPDATE OR DELETE ON event_responsible
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_child();
CREATE TRIGGER occurrence_audience AFTER INSERT OR UPDATE OF event_id, in_window ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence();
CREATE TRIGGER commitment_audience AFTER INSERT OR DELETE OR UPDATE OF occurrence_id, member_id ON commitment
  FOR EACH ROW EXECUTE FUNCTION cf_trg_commitment();
CREATE TRIGGER occurrence_stats_audience BEFORE INSERT ON occurrence_stats
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_stats_insert();
CREATE TRIGGER message_reaction_scope BEFORE INSERT ON message_reaction
  FOR EACH ROW EXECUTE FUNCTION cf_trg_reaction_insert();
CREATE TRIGGER message_window AFTER UPDATE OF in_window ON message
  FOR EACH ROW EXECUTE FUNCTION cf_trg_message_window();
"""

BACKFILL = """
SELECT cf_refresh_event_audience(id) FROM event;
UPDATE message_reaction r SET conversation_id = m.conversation_id, in_window = m.in_window
FROM message m WHERE m.id = r.message_id;
ALTER TABLE message_reaction ALTER COLUMN conversation_id SET NOT NULL;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(BACKFILL)


def downgrade() -> None:
    raise NotImplementedError("Spike: kein Downgrade für 0003")
