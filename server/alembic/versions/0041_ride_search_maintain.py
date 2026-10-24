"""Neuindizierung auch für Mitfahrten: `0036` legte `ride_search` an, gab cf_worker aber kein MAINTAIN auf `ride`
(siehe `0023`). REINDEX scheiterte deshalb mit „permission denied“, und der Auftrag blieb für immer „läuft gerade“.

Revision ID: 0041
"""

from alembic import op

revision = "0041"
down_revision = "0040"


def upgrade() -> None:
    op.execute("GRANT MAINTAIN ON ride TO cf_worker")


def downgrade() -> None:
    op.execute("REVOKE MAINTAIN ON ride FROM cf_worker")
