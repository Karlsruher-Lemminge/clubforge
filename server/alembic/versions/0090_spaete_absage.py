"""Späte Absagen: Vormerkung, bis der Worker sie den Verantwortlichen gebündelt meldet (late_decline.py).

Nur auf dem Server und nur für den Worker, nie im Sync. Zeilen leben höchstens bis zum Beginn des Termins.

Revision ID: 0090
"""

from alembic import op

revision = "0090"
down_revision = "0089"


def upgrade() -> None:
    op.execute("""
CREATE TABLE late_decline (
  occurrence_id uuid NOT NULL REFERENCES occurrence(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  was text NOT NULL,                -- Antwort vor dem ersten Wechsel, die seitdem nicht gemeldet ist
  set_by uuid REFERENCES member(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL,
  reported_at timestamptz,
  PRIMARY KEY (occurrence_id, member_id)
);
CREATE INDEX ON late_decline (member_id);
REVOKE ALL ON late_decline FROM PUBLIC, cf_api, cf_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON late_decline TO cf_worker;
ALTER TABLE late_decline ENABLE ROW LEVEL SECURITY;
""")


def downgrade() -> None:
    op.execute("DROP TABLE late_decline")
