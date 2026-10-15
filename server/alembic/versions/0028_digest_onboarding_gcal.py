"""Mail-Digest, Onboarding und Google-Kalender-Abgleich (SPEC.md F-NOT-01/03, F-AUTH-04, F-CAL-02, § 8.3).

- member_setting.digest: Häufigkeit der Mail-Zusammenfassung (`off`, `daily` 07:00, `weekly` Montag 07:00, Zeit in
  Europe/Berlin); ohne Zeile gilt der Standard `weekly`. Die Aufträge liegen in `notification_delivery` (Regel `digest`,
  `tag` = Zeitraum, ID deterministisch je Person und Zeitraum), damit Wiederholung, Vorprüfung und Log mitkommen.
- member_setting.onboarded_at: Onboarding erledigt oder übersprungen (F-AUTH-04). Wer sich vor dieser Migration schon
  angemeldet hat (Zeile in `session`), gilt als erledigt.
- gcal_*: optionales Modul `gcal`. Eine Konfiguration (Service-Account-JSON mit CF_SECRET_KEY verschlüsselt, gemeinsamer
  Kalender, an/aus), Zielkalender je Abteilung oder Rudel, Zuordnung Einzeltermin × Kalender → Google-Ereignis und eine
  Warteschlange geänderter Einzeltermine (`gcal_queue.id` = Einzeltermin). Ohne Konfiguration passiert nichts. Alles nur
  für Vereins-Admins (RLS), der Worker arbeitet als cf_worker.

Revision ID: 0028
"""

import uuid

from sqlalchemy import text

from alembic import op

revision = "0028"
down_revision = "0021"  # vorläufig; auf Signal an 0027 hängen

GCAL_TABLES = ["gcal_config", "gcal_target", "gcal_mapping", "gcal_queue"]
NAMESPACE = uuid.UUID("6f2b8d0e-3c1a-4e57-9a51-0c1f0b7d2a10")  # wie clubforge.ids.stable

SCHEMA = """
ALTER TABLE member_setting
  ADD COLUMN digest text NOT NULL DEFAULT 'weekly' CHECK (digest IN ('off', 'daily', 'weekly')),
  ADD COLUMN onboarded_at timestamptz;

CREATE INDEX notification_delivery_digest ON notification_delivery (member_id, tag) WHERE rule_key = 'digest';

CREATE TABLE gcal_config (
  id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  service_account_enc text,
  client_email text,
  default_calendar_id text CHECK (length(default_calendar_id) BETWEEN 1 AND 300),
  last_error text,
  last_sync_at timestamptz,
  last_full_sync_at timestamptz,
  updated_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gcal_target (
  id uuid PRIMARY KEY,
  department_id uuid UNIQUE REFERENCES department(id) ON DELETE CASCADE,
  rudel_id uuid UNIQUE REFERENCES rudel(id) ON DELETE CASCADE,
  calendar_id text NOT NULL CHECK (length(calendar_id) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(department_id, rudel_id) = 1)
);

CREATE TABLE gcal_mapping (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL,
  event_id uuid NOT NULL,
  calendar_id text NOT NULL,
  google_event_id text NOT NULL,
  content_hash text,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (occurrence_id, calendar_id)
);
CREATE INDEX ON gcal_mapping (event_id);

CREATE TABLE gcal_queue (
  id uuid PRIMARY KEY,
  not_before timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gcal_queue_due ON gcal_queue (not_before);
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    for t in GCAL_TABLES:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {t}_admin ON {t} TO cf_api USING (cf_is_club_admin()) "
                   "WITH CHECK (cf_is_club_admin())")
    # Wer sich schon angemeldet hat, bekommt das Onboarding nicht nachträglich
    conn = op.get_bind()
    for (m,) in conn.execute(text("SELECT DISTINCT member_id FROM session")):
        conn.execute(text("""INSERT INTO member_setting (id, member_id, onboarded_at) VALUES (:id, :m, now())
                             ON CONFLICT (member_id) DO UPDATE SET onboarded_at = now()"""),
                     {"id": uuid.uuid5(NAMESPACE, f"member_setting/{m}"), "m": m})


def downgrade() -> None:
    for t in reversed(GCAL_TABLES):
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP INDEX notification_delivery_digest;
DELETE FROM notification_delivery WHERE rule_key = 'digest';
ALTER TABLE member_setting DROP COLUMN onboarded_at, DROP COLUMN digest;
""")
