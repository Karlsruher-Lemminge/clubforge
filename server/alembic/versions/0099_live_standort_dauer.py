"""Live-Standort bis zu einem Tag teilen (F-CHAT-10 AK2), bisher höchstens acht Stunden.

Revision ID: 0099
"""

from alembic import op

revision = "0099"
down_revision = "0098"


def _limit(hours: int) -> None:
    op.execute(f"""
ALTER TABLE live_location DROP CONSTRAINT live_location_check;
ALTER TABLE live_location ADD CONSTRAINT live_location_check
  CHECK (expires_at <= started_at + interval '{hours} hours');
""")


def upgrade() -> None:
    _limit(24)


def downgrade() -> None:
    op.execute("DELETE FROM live_location WHERE expires_at > started_at + interval '8 hours'")
    _limit(8)
