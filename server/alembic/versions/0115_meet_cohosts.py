"""Verantwortliche als Co-Hosts in Google Meet (`clubforge/meet_cohosts.py`).

- `meet_room`: Räume zu den Meet-Links kommender Termine. `space` ist Googles Kennung, NULL: nicht vom Vereinskonto.
- `meet_cohost`: wen der Worker bei Google eingetragen hat (`name`) oder nicht konnte (`error`). Vereins-Admins
  lesen es für die Verwaltung, schreiben darf nur der Worker.
- Der Worker liest dafür `meet_account`; ändern darf er es weiterhin nicht.

Revision ID: 0115
Revises: 0114
"""

from alembic import op

revision = "0115"
down_revision = "0114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE meet_room (
  code text PRIMARY KEY,
  space text,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE meet_cohost (
  id uuid PRIMARY KEY,
  code text NOT NULL REFERENCES meet_room(code) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  email text NOT NULL,
  name text,
  error text,
  tried_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, email)
);
CREATE INDEX meet_cohost_member ON meet_cohost (member_id);
ALTER TABLE meet_room ENABLE ROW LEVEL SECURITY;
ALTER TABLE meet_cohost ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON meet_room, meet_cohost FROM cf_powersync, cf_api;
GRANT SELECT ON meet_cohost TO cf_api;
CREATE POLICY meet_cohost_admin ON meet_cohost FOR SELECT TO cf_api USING (cf_is_club_admin());
GRANT SELECT ON meet_account TO cf_worker;
""")


def downgrade() -> None:
    op.execute("""
REVOKE SELECT ON meet_account FROM cf_worker;
DROP TABLE meet_cohost;
DROP TABLE meet_room;
""")
