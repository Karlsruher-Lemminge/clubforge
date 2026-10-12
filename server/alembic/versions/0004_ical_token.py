"""Persönliches iCal-Abo (SPEC.md F-CAL-01).

Gesucht wird über den Hash; die verschlüsselte Kopie (Fernet, CF_SECRET_KEY) erlaubt, die URL im Profil
erneut anzuzeigen. Pro Mitglied ist höchstens ein Token aktiv.

Revision ID: 0004
"""

from alembic import op

revision = "0004"
down_revision = "0003"


def upgrade() -> None:
    op.execute("""
CREATE TABLE ical_token (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  token_hash text NOT NULL UNIQUE,
  token_enc text NOT NULL,
  -- {"mode": "mine" | "all" | "rudel", "rudel_ids": [...]}
  scope jsonb NOT NULL DEFAULT '{"mode": "mine", "rudel_ids": []}',
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX ical_token_active ON ical_token (member_id) WHERE revoked_at IS NULL;
""")


def downgrade() -> None:
    op.execute("DROP TABLE ical_token")
