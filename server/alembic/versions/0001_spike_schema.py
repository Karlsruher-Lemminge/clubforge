"""Spike-Schema: Ausschnitt aus SPEC.md § 6.2 plus Variante-B-Ergänzungen (SPEC-v2 § 2.3, § 2.5, § 3.5, § 4.2).

Revision ID: 0001
"""

from alembic import op

revision = "0001"
down_revision = None

SYNC_TABLES = [
    "member",
    "rudel",
    "rudel_membership",
    "event",
    "event_rudel",
    "event_invitee",
    "event_responsible",
    "occurrence",
    "occurrence_stats",
    "commitment",
    "conversation",
    "message",
    "message_reaction",
    "notification",
]

SCHEMA = """
CREATE TABLE member (
  id uuid PRIMARY KEY,
  display_name text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'blocked')),
  is_club_admin boolean NOT NULL DEFAULT false,
  zitadel_sub text UNIQUE,
  avatar_color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rudel (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text,
  color text NOT NULL DEFAULT '#095291',
  icon text NOT NULL DEFAULT 'allgemein',
  visibility text NOT NULL DEFAULT 'open' CHECK (visibility IN ('open', 'request', 'private')),
  kind text NOT NULL DEFAULT 'normal' CHECK (kind IN ('normal', 'all_members')),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rudel_membership (
  id uuid PRIMARY KEY,
  rudel_id uuid NOT NULL REFERENCES rudel(id),
  member_id uuid NOT NULL REFERENCES member(id),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rudel_id, member_id)
);
CREATE INDEX ON rudel_membership (member_id);

CREATE TABLE event (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  description text,
  location text,
  all_day boolean NOT NULL DEFAULT false,
  local_start timestamp NOT NULL,
  duration_min integer NOT NULL CHECK (duration_min > 0 AND duration_min <= 20160),
  tzid text NOT NULL DEFAULT 'Europe/Berlin',
  rrule text,
  until_local date,
  visibility text NOT NULL CHECK (visibility IN ('club', 'rudel', 'private')),
  participants_visibility text NOT NULL DEFAULT 'all' CHECK (participants_visibility IN ('all', 'responsible')),
  capacity integer CHECK (capacity IS NULL OR capacity > 0),
  waitlist boolean NOT NULL DEFAULT true,
  allow_maybe boolean NOT NULL DEFAULT true,
  rsvp_deadline_min integer NOT NULL DEFAULT 0,
  allow_decline_after_deadline boolean NOT NULL DEFAULT true,
  color text,
  created_by uuid NOT NULL REFERENCES member(id),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE event_rudel (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES event(id),
  rudel_id uuid NOT NULL REFERENCES rudel(id),
  UNIQUE (event_id, rudel_id)
);
CREATE INDEX ON event_rudel (rudel_id);

CREATE TABLE event_invitee (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES event(id),
  member_id uuid NOT NULL REFERENCES member(id),
  UNIQUE (event_id, member_id)
);
CREATE INDEX ON event_invitee (member_id);

CREATE TABLE event_responsible (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES event(id),
  member_id uuid NOT NULL REFERENCES member(id),
  UNIQUE (event_id, member_id)
);
CREATE INDEX ON event_responsible (member_id);

CREATE TABLE occurrence (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES event(id),
  original_local_date date NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  title_override text,
  cancelled_at timestamptz,
  cancel_reason text,
  -- Sync-Fenster (−30 Tage … +12 Monate), gepflegt vom Worker (SPEC-v2 § 2.3)
  in_window boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, original_local_date),
  CHECK (end_at > start_at)
);
CREATE INDEX ON occurrence (start_at);

CREATE TABLE occurrence_stats (
  id uuid PRIMARY KEY REFERENCES occurrence(id),
  going integer NOT NULL DEFAULT 0,
  maybe integer NOT NULL DEFAULT 0,
  declined integer NOT NULL DEFAULT 0,
  waitlist integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commitment (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id),
  member_id uuid NOT NULL REFERENCES member(id),
  status text NOT NULL CHECK (status IN ('going', 'maybe', 'declined', 'waitlist')),
  waitlist_pos integer,
  comment text CHECK (length(comment) <= 140),
  set_by uuid NOT NULL REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (occurrence_id, member_id),
  CHECK ((status = 'waitlist') = (waitlist_pos IS NOT NULL))
);
CREATE INDEX ON commitment (member_id);

CREATE TABLE conversation (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('channel')),
  rudel_id uuid REFERENCES rudel(id),
  subject text,
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'channel' OR rudel_id IS NOT NULL)
);
CREATE UNIQUE INDEX conversation_channel_per_rudel ON conversation (rudel_id) WHERE kind = 'channel';

CREATE TABLE message (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversation(id),
  author_id uuid NOT NULL REFERENCES member(id),
  body text NOT NULL CHECK (length(body) <= 4000),
  reply_to_id uuid REFERENCES message(id),
  moderation_state text NOT NULL DEFAULT 'none' CHECK (moderation_state IN ('none', 'under_review', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  in_window boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON message (conversation_id, created_at);

CREATE TABLE message_reaction (
  id uuid PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES message(id),
  member_id uuid NOT NULL REFERENCES member(id),
  emoji text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, member_id, emoji)
);
CREATE INDEX ON message_reaction (message_id);

CREATE TABLE notification (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  type text NOT NULL,
  title text NOT NULL,
  body text,
  target_url text,
  read_at timestamptz,
  in_window boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notification (member_id, created_at);

-- Sitzungen für Web (Cookie) und App (Refresh-Token), SPEC-v2 § 3.5
CREATE TABLE session (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  kind text NOT NULL CHECK (kind IN ('web', 'native')),
  token_hash text NOT NULL UNIQUE,
  prev_token_hash text,
  device_name text,
  platform text,
  app_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  max_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text
);
CREATE INDEX ON session (member_id);

-- Transaktionale Outbox, SPEC-v2 § 4.2. txid erlaubt einen lückenlosen Verteiler (siehe worker.py).
CREATE TABLE domain_event (
  id uuid PRIMARY KEY,
  seq bigserial NOT NULL UNIQUE,
  txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  actor_id uuid,
  payload jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON domain_event (txid, seq);

CREATE TABLE event_consumer_offset (
  consumer text PRIMARY KEY,
  last_txid xid8 NOT NULL,
  last_seq bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotenz der Commands, SPEC-v2 § 2.5
CREATE TABLE command_log (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  name text NOT NULL,
  status_code integer NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
"""

# Rechte als SQL-Funktionen (SPEC-v2 § 4.4). SECURITY DEFINER: laufen als Eigentümer und umgehen damit
# RLS innerhalb der Prüfung selbst (keine Rekursion). Gleiche Regeln wie clubforge/authz.py.
FUNCTIONS = """
CREATE FUNCTION cf_member() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.member_id', true), '')::uuid $$;

CREATE FUNCTION cf_is_rudel_member(m uuid, r uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = m AND rudel_id = r) $$;

CREATE FUNCTION cf_can_see_rudel(m uuid, r uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM rudel WHERE id = r AND (visibility <> 'private' OR cf_is_rudel_member(m, r))) $$;

CREATE FUNCTION cf_is_responsible(m uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM event_responsible WHERE member_id = m AND event_id = e) $$;

-- Sichtbarkeit eines Events ohne die Ausnahme „eigene Zusage“ (F-EVT-07)
CREATE FUNCTION cf_can_see_event_base(m uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT EXISTS (
    SELECT 1 FROM event ev WHERE ev.id = e AND ev.deleted_at IS NULL AND (
      ev.visibility = 'club'
      OR (ev.visibility = 'rudel' AND EXISTS (
            SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
            WHERE er.event_id = ev.id AND rm.member_id = m))
      OR (ev.visibility = 'private' AND EXISTS (
            SELECT 1 FROM event_invitee ei WHERE ei.event_id = ev.id AND ei.member_id = m))
      OR cf_is_responsible(m, ev.id)
    ))
$$;

CREATE FUNCTION cf_can_see_occurrence(m uuid, o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT EXISTS (
    SELECT 1 FROM occurrence oc JOIN event ev ON ev.id = oc.event_id
    WHERE oc.id = o AND ev.deleted_at IS NULL AND (
      cf_can_see_event_base(m, oc.event_id)
      OR EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = oc.id AND c.member_id = m)
    ))
$$;

CREATE FUNCTION cf_can_see_event(m uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_can_see_event_base(m, e) OR EXISTS (
    SELECT 1 FROM occurrence oc JOIN commitment c ON c.occurrence_id = oc.id
    JOIN event ev ON ev.id = oc.event_id
    WHERE oc.event_id = e AND c.member_id = m AND ev.deleted_at IS NULL)
$$;

CREATE FUNCTION cf_can_see_commitment(m uuid, c_occ uuid, c_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT c_member = m OR (
    cf_can_see_occurrence(m, c_occ) AND EXISTS (
      SELECT 1 FROM occurrence oc JOIN event ev ON ev.id = oc.event_id
      WHERE oc.id = c_occ AND (ev.participants_visibility = 'all' OR cf_is_responsible(m, ev.id))))
$$;

CREATE FUNCTION cf_can_see_conversation(m uuid, conv uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM conversation c WHERE c.id = conv AND cf_is_rudel_member(m, c.rudel_id)) $$;

CREATE FUNCTION cf_can_see_message(m uuid, msg uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM message x WHERE x.id = msg AND cf_can_see_conversation(m, x.conversation_id)) $$;
"""

# (Tabelle, Prüfausdruck für SELECT/UPDATE/DELETE). INSERT ist für die API erlaubt, die Prüfung macht authz.py.
RLS = [
    ("rudel", "cf_can_see_rudel(cf_member(), id)"),
    ("rudel_membership", "member_id = cf_member() OR cf_is_rudel_member(cf_member(), rudel_id)"),
    ("event", "cf_can_see_event(cf_member(), id)"),
    ("event_rudel", "cf_can_see_event(cf_member(), event_id)"),
    ("event_invitee", "cf_can_see_event(cf_member(), event_id)"),
    ("event_responsible", "cf_can_see_event(cf_member(), event_id)"),
    ("occurrence", "cf_can_see_occurrence(cf_member(), id)"),
    ("occurrence_stats", "cf_can_see_occurrence(cf_member(), id)"),
    ("commitment", "cf_can_see_commitment(cf_member(), occurrence_id, member_id)"),
    ("conversation", "cf_can_see_conversation(cf_member(), id)"),
    ("message", "cf_can_see_conversation(cf_member(), conversation_id)"),
    ("message_reaction", "cf_can_see_message(cf_member(), message_id)"),
    ("notification", "member_id = cf_member()"),
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table, check in RLS:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")
    # Volltextsuche (S10): BM25 mit deutschem Stemmer; Tippfehler über fuzzy() zur Abfragezeit
    op.execute(
        "CREATE INDEX message_search ON message USING paradedb "
        "(id, (body::pdb.simple('stemmer=german')), conversation_id)"
    )
    op.execute(
        "CREATE INDEX event_search ON event USING paradedb "
        "(id, (title::pdb.simple('stemmer=german')), (description::pdb.simple('stemmer=german')))"
    )
    op.execute(f"CREATE PUBLICATION powersync FOR TABLE {', '.join(SYNC_TABLES)}")


def downgrade() -> None:
    op.execute("DROP PUBLICATION IF EXISTS powersync")
    op.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
