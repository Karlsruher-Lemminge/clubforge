"""Umfragen und Terminfindung (SPEC.md F-POLL-01…03, SPEC-v2 § 2.3, § 4.5).

- Eine Umfrage ist eine Nachricht: `poll.id = message.id` (Frage = `message.body`). So erscheint sie in Kanal, Thema,
  Event-Chat und Direktnachricht wie jede Nachricht, zählt als ungelesen, ist über die Nachrichtensuche zu finden und
  verschwindet mit ihr (Kaskade beim harten Löschen, Trigger beim Löschen durch Autor:in oder Moderation).
- poll_option, poll_vote (eine Zeile je Person und Option, Terminfindung mit yes/maybe/no) und poll_result (Zahlen je
  Umfrage, `counts` = {option_id: {yes, maybe, no}}, `voters`) tragen wie `message_reaction` den Bucket-Schlüssel ihrer
  Unterhaltung per Trigger (`conversation_id`, `rudel_id`, `participant_ids`, `aud_*`, `in_window`). Nie über
  `conversation_id IN (SELECT …)` filtern (ein Bucket pro Unterhaltung).
- Sichtbarkeit der Ergebnisse: `revealed` auf poll_vote und poll_result = Ergebnisse nicht „nach Ende“ oder Umfrage
  beendet. Stimmen anderer gehen nur an andere, wenn nicht anonym und `revealed`; anonyme Stimmen nur an die Person
  selbst (Stream `me`), die Zahlen über poll_result. „Nach eigener Stimme“ setzt nur die App durch (AGENTS.md).
  Ende per Knopf oder Frist: Die Frist setzt der Worker als `closed_at` (Streams kennen kein now()).
- poll_result pflegt `cf_poll_recount` (SECURITY DEFINER, im Command aufgerufen): Die API sieht anonyme Stimmen
  anderer nicht und darf poll_result nicht schreiben.
- Terminfindung ist nie anonym (die Ergebnis-Matrix zeigt Personen × Optionen).

Revision ID: 0015
"""

from alembic import op

revision = "0015"
down_revision = "0014"

TABLES = ["poll", "poll_option", "poll_vote", "poll_result"]
SCOPE = """
  conversation_id uuid NOT NULL,
  rudel_id uuid,
  participant_ids jsonb NOT NULL DEFAULT '[]',
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  aud_members jsonb NOT NULL DEFAULT '[]',
  aud_always jsonb NOT NULL DEFAULT '[]',
  in_window boolean NOT NULL DEFAULT true"""

SCHEMA = f"""
CREATE TABLE poll (
  id uuid PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES member(id),
  kind text NOT NULL DEFAULT 'choice' CHECK (kind IN ('choice', 'scheduling')),
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 200),
  multi boolean NOT NULL DEFAULT false,
  allow_add_options boolean NOT NULL DEFAULT false,
  anonymous boolean NOT NULL DEFAULT false,
  results_visibility text NOT NULL DEFAULT 'immediate'
    CHECK (results_visibility IN ('immediate', 'after_vote', 'after_close')),
  deadline timestamptz,
  closed_at timestamptz,
  remind_before_deadline boolean NOT NULL DEFAULT false,
  reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  {SCOPE.strip()},
  CHECK (kind = 'choice' OR NOT anonymous),
  CHECK (deadline IS NOT NULL OR NOT remind_before_deadline)
);
CREATE INDEX ON poll (conversation_id);
CREATE INDEX poll_open_deadline ON poll (deadline) WHERE closed_at IS NULL AND deadline IS NOT NULL;

CREATE TABLE poll_option (
  id uuid PRIMARY KEY,
  poll_id uuid NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 100),
  starts_at timestamptz,
  ends_at timestamptz CHECK (ends_at IS NULL OR ends_at > starts_at),
  all_day boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0,
  added_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  {SCOPE.strip()}
);
CREATE INDEX ON poll_option (poll_id);

CREATE TABLE poll_vote (
  id uuid PRIMARY KEY,
  poll_id uuid NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  option_id uuid NOT NULL REFERENCES poll_option(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  answer text NOT NULL DEFAULT 'yes' CHECK (answer IN ('yes', 'maybe', 'no')),
  anonymous boolean NOT NULL DEFAULT false,
  revealed boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  {SCOPE.strip()},
  UNIQUE (option_id, member_id)
);
CREATE INDEX ON poll_vote (poll_id, member_id);
CREATE INDEX ON poll_vote (member_id);

CREATE TABLE poll_result (
  id uuid PRIMARY KEY REFERENCES poll(id) ON DELETE CASCADE,
  counts jsonb NOT NULL DEFAULT '{{}}',
  voters integer NOT NULL DEFAULT 0,
  revealed boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  {SCOPE.strip()}
);
"""

FUNCTIONS = """
-- Ergebnisse für andere freigegeben (F-POLL-01 AK2): sofort bzw. nach eigener Stimme (App) oder beendet
CREATE FUNCTION cf_poll_revealed(visibility text, closed_at timestamptz) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT visibility <> 'after_close' OR closed_at IS NOT NULL $$;

-- Umfrage: Bucket-Schlüssel und Fenster ihrer Nachricht
CREATE FUNCTION cf_trg_poll_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT conversation_id, rudel_id, participant_ids, aud_club, aud_rudel, aud_members, aud_always, in_window
    INTO NEW.conversation_id, NEW.rudel_id, NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members,
         NEW.aud_always, NEW.in_window
    FROM message WHERE id = NEW.id;
  RETURN NEW;
END
$$;

-- Optionen, Stimmen und Zahlen: Schlüssel der Umfrage, dazu die Freigabe (Stimmen und Zahlen)
CREATE FUNCTION cf_trg_poll_child() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE p poll;
BEGIN
  IF TG_TABLE_NAME = 'poll_result' THEN  -- NEW.poll_id gibt es dort nicht (die ID ist die der Umfrage)
    SELECT * INTO p FROM poll WHERE id = NEW.id;
  ELSE
    SELECT * INTO p FROM poll WHERE id = NEW.poll_id;
  END IF;
  NEW.conversation_id := p.conversation_id;
  NEW.rudel_id := p.rudel_id;
  NEW.participant_ids := p.participant_ids;
  NEW.aud_club := p.aud_club;
  NEW.aud_rudel := p.aud_rudel;
  NEW.aud_members := p.aud_members;
  NEW.aud_always := p.aud_always;
  NEW.in_window := p.in_window;
  IF TG_TABLE_NAME = 'poll_vote' THEN
    NEW.anonymous := p.anonymous;
    NEW.revealed := cf_poll_revealed(p.results_visibility, p.closed_at);
  ELSIF TG_TABLE_NAME = 'poll_result' THEN
    NEW.revealed := cf_poll_revealed(p.results_visibility, p.closed_at);
  END IF;
  RETURN NEW;
END
$$;

-- Beenden und wieder öffnen: Freigabe der Stimmen und Zahlen nachziehen (auch für Stimmen anderer, daher DEFINER)
CREATE FUNCTION cf_trg_poll_reveal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE r boolean := cf_poll_revealed(NEW.results_visibility, NEW.closed_at);
BEGIN
  UPDATE poll_vote SET revealed = r, updated_at = now() WHERE poll_id = NEW.id AND revealed <> r;
  UPDATE poll_result SET revealed = r, updated_at = now() WHERE id = NEW.id AND revealed <> r;
  RETURN NULL;
END
$$;

-- Nachricht gelöscht (Autor:in oder Moderation): die Umfrage geht mit. Sonst Fenster und Beteiligte der Nachricht
-- übernehmen (Fahrt-Chat, 0014: wer neu zusteigt, bekommt die bisherigen Nachrichten und damit die Umfragen)
CREATE FUNCTION cf_trg_message_poll() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    DELETE FROM poll WHERE id = NEW.id;
  ELSE
    UPDATE poll SET in_window = NEW.in_window, participant_ids = NEW.participant_ids
    WHERE id = NEW.id AND (in_window, participant_ids) IS DISTINCT FROM (NEW.in_window, NEW.participant_ids);
    UPDATE poll_option SET in_window = NEW.in_window, participant_ids = NEW.participant_ids
    WHERE poll_id = NEW.id AND (in_window, participant_ids) IS DISTINCT FROM (NEW.in_window, NEW.participant_ids);
    UPDATE poll_vote SET in_window = NEW.in_window, participant_ids = NEW.participant_ids
    WHERE poll_id = NEW.id AND (in_window, participant_ids) IS DISTINCT FROM (NEW.in_window, NEW.participant_ids);
    UPDATE poll_result SET in_window = NEW.in_window, participant_ids = NEW.participant_ids
    WHERE id = NEW.id AND (in_window, participant_ids) IS DISTINCT FROM (NEW.in_window, NEW.participant_ids);
  END IF;
  RETURN NULL;
END
$$;

-- Zielgruppe der Unterhaltung geändert (Beteiligte einer DM, Termin): wie cf_trg_conversation_scope (0007), ohne
-- Fahrt-Chats (0014): deren Beteiligte stehen je Nachricht, siehe cf_trg_message_poll
CREATE FUNCTION cf_trg_conversation_poll_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE poll SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel,
                  aud_members = NEW.aud_members, aud_always = NEW.aud_always
  WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  UPDATE poll_option SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel,
                         aud_members = NEW.aud_members, aud_always = NEW.aud_always
  WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  UPDATE poll_vote SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel,
                       aud_members = NEW.aud_members, aud_always = NEW.aud_always
  WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  UPDATE poll_result SET participant_ids = NEW.participant_ids, aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel,
                         aud_members = NEW.aud_members, aud_always = NEW.aud_always
  WHERE conversation_id = NEW.id AND (participant_ids, aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.participant_ids, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  RETURN NULL;
END
$$;

-- Zahlen einer Umfrage neu berechnen (SPEC-v2 § 2.3: Aggregat statt Rohdaten). Ruft der Command in seiner
-- Transaktion auf; DEFINER, weil die API anonyme Stimmen anderer nicht sieht.
CREATE FUNCTION cf_poll_recount(p uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  INSERT INTO poll_result (id, counts, voters, conversation_id)
  SELECT p,
         coalesce((SELECT jsonb_object_agg(option_id, jsonb_build_object('yes', y, 'maybe', mb, 'no', n))
                   FROM (SELECT option_id, count(*) FILTER (WHERE answer = 'yes') AS y,
                                count(*) FILTER (WHERE answer = 'maybe') AS mb,
                                count(*) FILTER (WHERE answer = 'no') AS n
                         FROM poll_vote WHERE poll_id = p GROUP BY option_id) x), '{}'),
         (SELECT count(DISTINCT member_id) FROM poll_vote WHERE poll_id = p),
         conversation_id
  FROM poll WHERE id = p
  ON CONFLICT (id) DO UPDATE SET counts = excluded.counts, voters = excluded.voters, updated_at = now()
  WHERE (poll_result.counts, poll_result.voters) IS DISTINCT FROM (excluded.counts, excluded.voters)
$$;

CREATE TRIGGER poll_insert BEFORE INSERT ON poll FOR EACH ROW EXECUTE FUNCTION cf_trg_poll_insert();
CREATE TRIGGER poll_option_scope BEFORE INSERT ON poll_option FOR EACH ROW EXECUTE FUNCTION cf_trg_poll_child();
CREATE TRIGGER poll_vote_scope BEFORE INSERT ON poll_vote FOR EACH ROW EXECUTE FUNCTION cf_trg_poll_child();
CREATE TRIGGER poll_result_scope BEFORE INSERT ON poll_result FOR EACH ROW EXECUTE FUNCTION cf_trg_poll_child();
CREATE TRIGGER poll_reveal AFTER UPDATE OF closed_at ON poll FOR EACH ROW EXECUTE FUNCTION cf_trg_poll_reveal();
CREATE TRIGGER message_poll AFTER UPDATE OF in_window, deleted_at, participant_ids ON message
  FOR EACH ROW WHEN (OLD.in_window IS DISTINCT FROM NEW.in_window
                     OR OLD.participant_ids IS DISTINCT FROM NEW.participant_ids
                     OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION cf_trg_message_poll();
CREATE TRIGGER conversation_poll_scope
  AFTER UPDATE OF participant_ids, aud_club, aud_rudel, aud_members, aud_always ON conversation
  FOR EACH ROW WHEN (NEW.kind <> 'ride') EXECUTE FUNCTION cf_trg_conversation_poll_scope();
"""

# wie die RLS von message (0014): Unterhaltung und Beteiligte der Zeile (Fahrt-Chat; bei DMs die der Unterhaltung)
CONV = ("conversation_id = ANY (ARRAY(SELECT cf_my_conversation_ids()))"
        " AND (participant_ids = '[]' OR participant_ids ? cf_member()::text)")
OWN = "member_id = cf_member()"
# (Tabelle, Lesen, Schreiben). Rechte beim Schreiben prüft der Command (polls.py); poll_result schreibt nur
# cf_poll_recount.
POLICIES = [
    ("poll", CONV, "true"),
    ("poll_option", CONV, "true"),
    ("poll_vote", f"{OWN} OR (NOT anonymous AND revealed AND {CONV})", OWN),
    ("poll_result", f"revealed AND {CONV}", None),
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table, read, write in POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({read})")
        if write is None:
            op.execute(f"REVOKE INSERT, UPDATE, DELETE ON {table} FROM cf_api")
            continue
        mine = read if write == "true" else write
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK ({write})")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({mine}) WITH CHECK ({write})")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({mine})")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(TABLES)}")


def downgrade() -> None:
    op.execute("""
DROP TRIGGER conversation_poll_scope ON conversation;
DROP TRIGGER message_poll ON message;
""")
    for t in reversed(TABLES):  # entfernt die Tabellen auch aus der Publication
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP FUNCTION cf_poll_recount(uuid), cf_trg_conversation_poll_scope(), cf_trg_message_poll(), cf_trg_poll_reveal(),
  cf_trg_poll_child(), cf_trg_poll_insert(), cf_poll_revealed(text, timestamptz);
""")
