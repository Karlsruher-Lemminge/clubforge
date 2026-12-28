"""Zustellauftrag: was die Mail beim Versand nicht mehr nachschlagen kann (`mail_content.py`)

`notification_delivery.details` hält zum Beispiel die alte Zeit und den alten Ort eines geänderten Termins. Alles
andere liest der Versand frisch.

Revision ID: 0112
Revises: 0111
"""

from alembic import op

revision = "0112"
down_revision = "0111"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE notification_delivery ADD COLUMN details jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE notification_delivery DROP COLUMN details")
