"""Benachrichtigungen: Regeln, Einstellungen, Zustellaufträge (SPEC.md § 3.11 F-NOT-01…05, § 5, SPEC-v2 § 2.3/4.6).

- notification_pref: nur Abweichungen vom Standard der Regel-Matrix (`notify_rules.py`) pro Person und Ereignistyp;
  NULL je Kanal heißt „Standard“. Stream `me`.
- member_setting: Ruhezeit pro Person (F-NOT-04), kein Eintrag = 22:00–07:00 an. Stream `me`.
- rudel_notification_pref / event_notification_pref: „neue Themen abonnieren“ (F-NOT-02 AK3) bzw. „neue Termine der
  Serie“ und Erinnerungsvorlauf (AK4). Eigene Tabellen statt Spalten an `rudel_membership`, deren Zeilen andere sehen.
- conversation_participant.notify_level (all | mentions | muted) ersetzt `muted`. NULL = Standard der Art der
  Unterhaltung (Kanal: Erwähnungen, Thema: alles, sobald man schreibt oder es anlegt, Event-Chat: alles bei Zusage
  „dabei“, Direktnachricht: alles); es werden nur Abweichungen gespeichert.
- notification_delivery: Zustellaufträge für Push und Mail, vom Consumer `notifications` angelegt. Nur für die
  Person lesbar, nicht in der Publication (kein Sync). Teil A versendet nichts.
- event.min_participants: Mindestteilnehmerzahl (F-RSVP-02), Grundlage der Erinnerung an
  Verantwortliche (F-NOT-05 AK2).

Revision ID: 0010
"""

from alembic import op

revision = "0010"
down_revision = "0009"

NEW_SYNC_TABLES = ["notification_pref", "member_setting", "rudel_notification_pref", "event_notification_pref"]
OWN_ROWS = "member_id = cf_member()"

SCHEMA = """
CREATE TABLE notification_pref (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  event_type text NOT NULL CHECK (event_type ~ '^[a-z_]{1,60}$'),
  push boolean,
  mail boolean,
  bell boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, event_type)
);

CREATE TABLE member_setting (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL UNIQUE REFERENCES member(id),
  quiet_enabled boolean NOT NULL DEFAULT true,
  quiet_from text NOT NULL DEFAULT '22:00' CHECK (quiet_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  quiet_to text NOT NULL DEFAULT '07:00' CHECK (quiet_to ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rudel_notification_pref (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  rudel_id uuid NOT NULL REFERENCES rudel(id),
  subscribe_new_topics boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, rudel_id)
);

CREATE TABLE event_notification_pref (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  event_id uuid NOT NULL REFERENCES event(id),
  notify_new_occurrences boolean NOT NULL DEFAULT false,
  reminder_min integer CHECK (reminder_min IS NULL OR reminder_min BETWEEN 0 AND 2880),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, event_id)
);
CREATE INDEX ON event_notification_pref (event_id) WHERE notify_new_occurrences;

ALTER TABLE conversation_participant
  ADD COLUMN notify_level text CHECK (notify_level IN ('all', 'mentions', 'muted'));
UPDATE conversation_participant SET notify_level = 'muted' WHERE muted;
ALTER TABLE conversation_participant DROP COLUMN muted;

ALTER TABLE event ADD COLUMN min_participants integer CHECK (min_participants IS NULL OR min_participants >= 1);

-- Zustellaufträge je Kanal. Die ID ist deterministisch (Ereignis, Person, Regel, Kanal): erneutes Abspielen der
-- Outbox erzeugt keine Dubletten. `not_before` für verzögerte Mails; `only_if_unread`: beim Fälligwerden verwerfen,
-- wenn die Unterhaltung inzwischen gelesen ist (Erwähnung nach 24 h ungelesen). `message_id`: Aufträge zu
-- abgelaufenen Nachrichten werden verworfen (F-CHAT-09).
CREATE TABLE notification_delivery (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  notification_id uuid,
  rule_key text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('push', 'mail')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'suppressed', 'failed')),
  reason text,
  not_before timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  title text NOT NULL,
  body text,
  target_url text,
  message_id uuid,
  conversation_id uuid,
  tag text,
  only_if_unread boolean NOT NULL DEFAULT false,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_delivery_due ON notification_delivery (not_before) WHERE status = 'pending';
CREATE INDEX ON notification_delivery (member_id, created_at);
CREATE INDEX notification_delivery_message ON notification_delivery (message_id) WHERE message_id IS NOT NULL;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    for t in NEW_SYNC_TABLES:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {t}_select ON {t} FOR SELECT TO cf_api USING ({OWN_ROWS})")
        # Schreiben nur über Commands, mit Prüfung auch beim Einfügen und Ändern
        op.execute(f"CREATE POLICY {t}_insert ON {t} FOR INSERT TO cf_api WITH CHECK ({OWN_ROWS})")
        op.execute(f"CREATE POLICY {t}_update ON {t} FOR UPDATE TO cf_api USING ({OWN_ROWS}) WITH CHECK ({OWN_ROWS})")
        op.execute(f"CREATE POLICY {t}_delete ON {t} FOR DELETE TO cf_api USING ({OWN_ROWS})")
    t = "notification_delivery"
    op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
    op.execute(f"CREATE POLICY {t}_select ON {t} FOR SELECT TO cf_api USING ({OWN_ROWS})")
    op.execute(f"REVOKE INSERT, UPDATE, DELETE ON {t} FROM cf_api")  # schreibt nur der Worker
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_SYNC_TABLES)}")


def downgrade() -> None:
    op.execute("DROP TABLE notification_delivery")
    op.execute("ALTER TABLE event DROP COLUMN min_participants")
    op.execute("""
ALTER TABLE conversation_participant ADD COLUMN muted boolean NOT NULL DEFAULT false;
UPDATE conversation_participant SET muted = true WHERE notify_level = 'muted';
ALTER TABLE conversation_participant DROP COLUMN notify_level;
""")
    for t in reversed(NEW_SYNC_TABLES):  # entfernt die Tabellen auch aus der Publication
        op.execute(f"DROP TABLE {t}")
