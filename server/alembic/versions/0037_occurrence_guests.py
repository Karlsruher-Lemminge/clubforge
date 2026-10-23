"""Gäste je Termin (F-RSVP-04, A4): Ein einzelner Termin darf vom Event abweichen, wie Ort und Limit (Migration 0006).
NULL heißt: Wert des Events. Die Spalten gehen mit dem Termin auf die Geräte (sync-config.yaml, schema.ts).

Revision ID: 0037
"""

from alembic import op

revision = "0037"
down_revision = "0036"


def upgrade() -> None:
    op.execute(
        "ALTER TABLE occurrence ADD COLUMN allow_guests_override boolean, "
        "ADD COLUMN max_guests_override integer "
        "CHECK (max_guests_override IS NULL OR max_guests_override BETWEEN 1 AND 10)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE occurrence DROP COLUMN max_guests_override, DROP COLUMN allow_guests_override")
