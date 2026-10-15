"""Mitfahrten und Fahrt-Chat (SPEC.md F-RIDE-01…04, SPEC-v2 § 2.3, § 4.5).

- ride: Angebot einer Person (Fahrer:in) zu einem Termin. Abfahrt und Rückfahrt als timestamptz: Eine Fahrt gehört zu
  genau einem Termin und hat keine Serie, die App zeigt Europe/Berlin. `status`: `active`, `cancelled` (Fahrer:in hat
  abgesagt), `event_cancelled` (Termin abgesagt; der Consumer `rides` setzt das und nimmt es mit der Rücknahme der
  Absage zurück). Höchstens eine aktive Fahrt je Person und Termin (F-RIDE-01 AK2, Teilindex).
- ride_passenger: Mitfahrende, ID `stable('ride_passenger', ride_id, member_id)` wie bei der Zusage. Aussteigen und
  Entfernen löschen die Zeile. Mehr Mitfahrende als Plätze verhindert zusätzlich ein Constraint-Trigger (SPEC.md § 6.3);
  die Platzvergabe selbst macht der Command unter Zeilensperre.
- Zielgruppe: Fahrten und Mitfahrende folgen dem Termin (aud_* und in_window, per Trigger kopiert), nicht der
  eingeschränkten Teilnehmerliste (F-RSVP-02). Eine Fahrt ist ein offenes Angebot an alle, die den Termin sehen;
  F-RIDE-02 AK1 zeigt die Mitfahrenden, und Fahrer:innen müssen ihre Mitfahrenden immer sehen. Dieselbe Regel steht in
  RLS und authz.py.
- Fahrt-Chat (F-RIDE-04): `conversation.kind = 'ride'` mit `ride_id`, ID `stable('ride_chat', ride_id)`. Die
  `participant_ids` der Unterhaltung sind alle, die je Fahrer:in oder Mitfahrende:r waren (wachsen nur); jede Nachricht
  bekommt beim Einfügen die aktuellen Beteiligten der Fahrt. Wer aussteigt, behält so die bisherigen Nachrichten (Sync
  und RLS), neue nicht (AK2). Wer neu einsteigt, bekommt die bisherigen dazu; wer wieder einsteigt, nicht die aus der
  Zwischenzeit. Deshalb reicht die Unterhaltung ihre `participant_ids` bei Fahrt-Chats nicht an die Nachrichten weiter,
  und die RLS von `message` prüft zusätzlich `participant_ids` der Zeile (bei Direktnachrichten gleich denen der
  Unterhaltung, bei Kanälen, Themen und Event-Chats leer).

Revision ID: 0014
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0014"
down_revision = "0013"

NEW_TABLES = ["ride", "ride_passenger"]
AUD = """
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  aud_members jsonb NOT NULL DEFAULT '[]',
  aud_always jsonb NOT NULL DEFAULT '[]',
  in_window boolean NOT NULL DEFAULT true"""

SCHEMA = f"""
CREATE TABLE ride (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id),
  driver_id uuid NOT NULL REFERENCES member(id),
  depart_at timestamptz NOT NULL,
  meeting_point text NOT NULL CHECK (length(meeting_point) BETWEEN 1 AND 200),
  place_id uuid REFERENCES place(id),
  seats integer NOT NULL CHECK (seats BETWEEN 1 AND 8),
  note text CHECK (length(note) <= 300),
  return_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'event_cancelled')),
  cancel_reason text CHECK (length(cancel_reason) <= 200),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),{AUD}
);
CREATE UNIQUE INDEX ride_active_per_driver ON ride (occurrence_id, driver_id) WHERE status = 'active';
CREATE INDEX ON ride (occurrence_id);
CREATE INDEX ON ride (driver_id);

CREATE TABLE ride_passenger (
  id uuid PRIMARY KEY,
  ride_id uuid NOT NULL REFERENCES ride(id),
  member_id uuid NOT NULL REFERENCES member(id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),{AUD},
  UNIQUE (ride_id, member_id)
);
CREATE INDEX ON ride_passenger (member_id);

ALTER TABLE conversation ADD COLUMN ride_id uuid REFERENCES ride(id);
ALTER TABLE conversation DROP CONSTRAINT conversation_kind_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_scope_check;
ALTER TABLE conversation ADD CONSTRAINT conversation_kind_check
  CHECK (kind IN ('channel', 'topic', 'event', 'dm', 'ride'));
ALTER TABLE conversation ADD CONSTRAINT conversation_scope_check CHECK (
  (kind IN ('channel', 'topic') AND rudel_id IS NOT NULL AND occurrence_id IS NULL AND ride_id IS NULL)
  OR (kind = 'event' AND occurrence_id IS NOT NULL AND rudel_id IS NULL AND ride_id IS NULL)
  OR (kind = 'dm' AND rudel_id IS NULL AND occurrence_id IS NULL AND ride_id IS NULL)
  OR (kind = 'ride' AND ride_id IS NOT NULL AND rudel_id IS NULL AND occurrence_id IS NULL));
CREATE UNIQUE INDEX conversation_ride ON conversation (ride_id) WHERE kind = 'ride';
"""

FUNCTIONS = """
-- Fahrer:in und aktuelle Mitfahrende einer Fahrt (Fahrt-Chat: wer liest und schreibt)
CREATE FUNCTION cf_ride_people(r uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_json_ids(ARRAY(SELECT driver_id::text FROM ride WHERE id = r)
                     || ARRAY(SELECT member_id::text FROM ride_passenger WHERE ride_id = r))
$$;

-- Neue Fahrt: Zielgruppe und Fenster des Termins; neue:r Mitfahrende:r: die der Fahrt
CREATE FUNCTION cf_trg_ride_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT aud_club, aud_rudel, aud_members, aud_always, in_window
    INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window
    FROM occurrence WHERE id = NEW.occurrence_id;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_ride_passenger_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT aud_club, aud_rudel, aud_members, aud_always, in_window
    INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window
    FROM ride WHERE id = NEW.ride_id;
  RETURN NEW;
END
$$;

-- Ändern sich Zielgruppe oder Fenster eines Termins, ziehen seine Fahrten und deren Mitfahrende nach
CREATE FUNCTION cf_trg_occurrence_rides() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE ride SET aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members,
                  aud_always = NEW.aud_always, in_window = NEW.in_window
  WHERE occurrence_id = NEW.id AND (aud_club, aud_rudel, aud_members, aud_always, in_window)
        IS DISTINCT FROM (NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window);
  UPDATE ride_passenger p SET aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members,
                              aud_always = NEW.aud_always, in_window = NEW.in_window
  FROM ride r WHERE r.id = p.ride_id AND r.occurrence_id = NEW.id
    AND (p.aud_club, p.aud_rudel, p.aud_members, p.aud_always, p.in_window)
        IS DISTINCT FROM (NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window);
  RETURN NULL;
END
$$;

-- Zweite Sicherung neben der Zeilensperre im Command: nie mehr Mitfahrende als Plätze (SPEC.md § 6.3)
CREATE FUNCTION cf_check_ride_seats() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE r uuid;
BEGIN
  IF TG_TABLE_NAME = 'ride' THEN r := NEW.id; ELSE r := NEW.ride_id; END IF;
  IF (SELECT count(*) FROM ride_passenger WHERE ride_id = r) > (SELECT seats FROM ride WHERE id = r) THEN
    RAISE EXCEPTION 'Fahrt ist voll' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

-- Fahrt-Chat: beim Anlegen alle Beteiligten der Fahrt
CREATE FUNCTION cf_trg_conversation_ride_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN NEW.participant_ids := cf_ride_people(NEW.ride_id); RETURN NEW; END $$;

-- Wer zum ersten Mal einsteigt, kommt in den Fahrt-Chat und bekommt die bisherigen Nachrichten dazu. Wer schon einmal
-- dabei war, steht noch in participant_ids und bekommt nur die neuen (die aus der Zwischenzeit nicht).
CREATE FUNCTION cf_trg_ride_passenger_chat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE c uuid; m jsonb := jsonb_build_array(NEW.member_id::text);
BEGIN
  SELECT id INTO c FROM conversation
  WHERE ride_id = NEW.ride_id AND kind = 'ride' AND NOT participant_ids ? NEW.member_id::text;
  IF c IS NOT NULL THEN
    UPDATE conversation SET participant_ids = cf_json_union(participant_ids, m), updated_at = now() WHERE id = c;
    UPDATE message SET participant_ids = cf_json_union(participant_ids, m)
    WHERE conversation_id = c AND NOT participant_ids ? NEW.member_id::text;
    UPDATE message_reaction SET participant_ids = cf_json_union(participant_ids, m)
    WHERE conversation_id = c AND NOT participant_ids ? NEW.member_id::text;
  END IF;
  RETURN NULL;
END
$$;

-- wie in 0008; Fahrt-Chat: die Nachricht geht an die, die jetzt dabei sind (F-RIDE-04 AK2)
CREATE OR REPLACE FUNCTION cf_trg_message_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE ttl interval; k text; r uuid;
BEGIN
  SELECT c.rudel_id, c.participant_ids, c.aud_club, c.aud_rudel, c.aud_members, c.aud_always, c.message_ttl, c.kind,
         c.ride_id
    INTO NEW.rudel_id, NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, ttl, k, r
    FROM conversation c WHERE c.id = NEW.conversation_id;
  -- Mitfahrten (0014)
  IF k = 'ride' THEN
    NEW.participant_ids := cf_ride_people(r);
  END IF;
  NEW.expires_at := CASE WHEN NEW.system_type IS NULL AND ttl IS NOT NULL THEN now() + ttl END;
  RETURN NEW;
END
$$;

-- wie in 0007, dazu Fahrt-Chats aller, die je dabei waren (welche Nachrichten, entscheidet die RLS von message)
CREATE OR REPLACE FUNCTION cf_my_conversation_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT id FROM conversation WHERE rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))
  UNION SELECT id FROM conversation WHERE kind = 'event' AND cf_member() IS NOT NULL
        AND occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
  UNION SELECT id FROM conversation WHERE kind = 'dm' AND participant_ids ? cf_member()::text
  -- Mitfahrten (0014)
  UNION SELECT id FROM conversation WHERE kind = 'ride' AND participant_ids ? cf_member()::text
$$;

-- wie in 0007; Fahrt-Chat: Fahrer:in und aktuelle Mitfahrende
CREATE OR REPLACE FUNCTION cf_conversation_readers(conv uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT m.id FROM conversation c JOIN member m ON m.status = 'active' WHERE c.id = conv AND (
    (c.kind IN ('channel', 'topic') AND EXISTS (SELECT 1 FROM rudel_membership rm
                                                WHERE rm.rudel_id = c.rudel_id AND rm.member_id = m.id))
    OR (c.kind = 'dm' AND c.participant_ids ? m.id::text)
    -- Mitfahrten (0014)
    OR (c.kind = 'ride' AND cf_ride_people(c.ride_id) ? m.id::text)
    OR (c.kind = 'event' AND (c.aud_club OR c.aud_members ? m.id::text OR c.aud_always ? m.id::text
        OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND c.aud_rudel ? rm.rudel_id::text))))
$$;

CREATE TRIGGER ride_audience BEFORE INSERT ON ride
  FOR EACH ROW EXECUTE FUNCTION cf_trg_ride_insert();
CREATE TRIGGER ride_passenger_audience BEFORE INSERT ON ride_passenger
  FOR EACH ROW EXECUTE FUNCTION cf_trg_ride_passenger_insert();
CREATE TRIGGER occurrence_rides AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always, in_window ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_rides();
CREATE CONSTRAINT TRIGGER ride_passenger_seats AFTER INSERT ON ride_passenger
  FOR EACH ROW EXECUTE FUNCTION cf_check_ride_seats();
CREATE CONSTRAINT TRIGGER ride_seats AFTER UPDATE OF seats ON ride
  FOR EACH ROW EXECUTE FUNCTION cf_check_ride_seats();
CREATE TRIGGER conversation_ride_insert BEFORE INSERT ON conversation
  FOR EACH ROW WHEN (NEW.kind = 'ride') EXECUTE FUNCTION cf_trg_conversation_ride_insert();
CREATE TRIGGER ride_passenger_chat AFTER INSERT ON ride_passenger
  FOR EACH ROW EXECUTE FUNCTION cf_trg_ride_passenger_chat();

DROP TRIGGER conversation_scope ON conversation;
CREATE TRIGGER conversation_scope
  AFTER UPDATE OF participant_ids, aud_club, aud_rudel, aud_members, aud_always ON conversation
  FOR EACH ROW WHEN (NEW.kind <> 'ride') EXECUTE FUNCTION cf_trg_conversation_scope();
"""

POLICIES = [
    ("ride", "occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"),
    ("ride_passenger", "ride_id = ANY (ARRAY(SELECT id FROM ride))"),  # RLS von ride greift in der Unterabfrage
]

# Nachrichten: wie in 0002, dazu die Beteiligten der Zeile (Fahrt-Chat, F-RIDE-04 AK2; bei DMs gleich der Unterhaltung)
MESSAGE_OLD = "conversation_id = ANY (ARRAY(SELECT cf_my_conversation_ids()))"
MESSAGE_NEW = f"{MESSAGE_OLD} AND (participant_ids = '[]' OR participant_ids ? cf_member()::text)"


def _message_policies(check: str) -> None:
    for action in ("select", "update", "delete"):
        op.execute(f"DROP POLICY message_{action} ON message")
    op.execute(f"CREATE POLICY message_select ON message FOR SELECT TO cf_api USING ({check})")
    op.execute(f"CREATE POLICY message_update ON message FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
    op.execute(f"CREATE POLICY message_delete ON message FOR DELETE TO cf_api USING ({check})")


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table, check in POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")
    _message_policies(MESSAGE_NEW)
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")


def _functions_of(filename: str, names: tuple[str, ...]) -> str:
    """Funktionsstände aus einer älteren Migration, um sie beim Downgrade wiederherzustellen."""
    spec = importlib.util.spec_from_file_location(filename, Path(__file__).parent / filename)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = []
    for stmt in mod.FUNCTIONS.split("\nCREATE "):
        body = stmt.removeprefix("OR REPLACE ").removeprefix("CREATE ")
        if any(body.startswith(f"FUNCTION {n}(") for n in names):
            out.append("CREATE OR REPLACE " + body.split("\n-- ")[0])
    if len(out) != len(names):
        raise RuntimeError(f"Funktionen {names} nicht vollständig in {filename} gefunden")
    return "\n".join(out)


def downgrade() -> None:
    _message_policies(MESSAGE_OLD)
    op.execute(_functions_of("0007_conversations.py", ("cf_my_conversation_ids", "cf_conversation_readers")))
    op.execute(_functions_of("0008_message_ttl.py", ("cf_trg_message_scope",)))
    op.execute("""
DROP TRIGGER conversation_scope ON conversation;
CREATE TRIGGER conversation_scope
  AFTER UPDATE OF participant_ids, aud_club, aud_rudel, aud_members, aud_always ON conversation
  FOR EACH ROW EXECUTE FUNCTION cf_trg_conversation_scope();
DROP TRIGGER conversation_ride_insert ON conversation;
DROP TRIGGER occurrence_rides ON occurrence;
DELETE FROM message_reaction WHERE conversation_id IN (SELECT id FROM conversation WHERE kind = 'ride');
UPDATE message SET reply_to_id = NULL WHERE conversation_id IN (SELECT id FROM conversation WHERE kind = 'ride');
DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE kind = 'ride');
DELETE FROM conversation WHERE kind = 'ride';
DROP INDEX conversation_ride;
ALTER TABLE conversation DROP CONSTRAINT conversation_scope_check;
ALTER TABLE conversation DROP CONSTRAINT conversation_kind_check;
ALTER TABLE conversation DROP COLUMN ride_id;
ALTER TABLE conversation ADD CONSTRAINT conversation_kind_check CHECK (kind IN ('channel', 'topic', 'event', 'dm'));
ALTER TABLE conversation ADD CONSTRAINT conversation_scope_check CHECK (
  (kind IN ('channel', 'topic') AND rudel_id IS NOT NULL AND occurrence_id IS NULL)
  OR (kind = 'event' AND occurrence_id IS NOT NULL AND rudel_id IS NULL)
  OR (kind = 'dm' AND rudel_id IS NULL AND occurrence_id IS NULL));
""")
    for t in reversed(NEW_TABLES):  # entfernt die Tabellen auch aus der Publication, Trigger gehen mit
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP FUNCTION cf_trg_ride_passenger_chat(), cf_trg_conversation_ride_insert(), cf_check_ride_seats(),
  cf_trg_occurrence_rides(), cf_trg_ride_passenger_insert(), cf_trg_ride_insert(), cf_ride_people(uuid);
""")
