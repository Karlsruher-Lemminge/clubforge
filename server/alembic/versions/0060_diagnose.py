"""Diagnose (docs/superpowers/specs/2026-12-22-push-diagnose-store-design.md § 3): Versionen im Einsatz, Fehlerberichte.

- session.os_major: Hauptversion des Betriebssystems, wie `platform` und `app_version` bei Anmeldung und jedem Refresh
  aktualisiert. Ein Wert je Sitzung, kein Verlauf, kein Gerätemodell. Browser melden sie nicht verlässlich: im Web leer.
- problem_report: „Fehler melden“. `note` ist der Freitext, `data` der Rest des Berichts, so wie die Person ihn vor dem
  Senden gesehen hat. Lesen die Person selbst und Vereins-Admins, ändern (offen, erledigt) nur Vereins-Admins. Nicht im
  Sync. 90 Tage, bei der Anonymisierung sofort weg (lifecycle).

Revision ID: 0060
"""

from alembic import op

revision = "0060"
down_revision = "0058"

SCHEMA = """
ALTER TABLE session ADD COLUMN os_major smallint;

CREATE TABLE problem_report (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  note text CHECK (length(note) <= 2000),
  data jsonb NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  done_by uuid REFERENCES member(id)
);
CREATE INDEX ON problem_report (member_id, created_at);
CREATE INDEX ON problem_report (created_at);

-- Inhalt und Absender eines Berichts ändert niemand, auch kein Vereins-Admin
REVOKE UPDATE, DELETE ON problem_report FROM cf_api;
GRANT UPDATE (status, done_at, done_by) ON problem_report TO cf_api;

ALTER TABLE problem_report ENABLE ROW LEVEL SECURITY;
CREATE POLICY problem_report_select ON problem_report FOR SELECT TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin());
CREATE POLICY problem_report_insert ON problem_report FOR INSERT TO cf_api
  WITH CHECK (member_id = cf_member() AND status = 'open' AND done_at IS NULL AND done_by IS NULL);
CREATE POLICY problem_report_update ON problem_report FOR UPDATE TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
"""


def upgrade() -> None:
    op.execute(SCHEMA)


def downgrade() -> None:
    op.execute("DROP TABLE problem_report; ALTER TABLE session DROP COLUMN os_major;")
