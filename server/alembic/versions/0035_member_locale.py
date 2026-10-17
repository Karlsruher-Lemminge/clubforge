"""Sprache der Person für Mails, Glocke und Push (`de` oder `en`).

NULL heißt: keine Festlegung auf dem Server. Die App folgt dann dem Gerät bzw. der lokalen Wahl.

Revision ID: 0035
"""

from alembic import op

revision = "0035"
down_revision = "0034"


def upgrade() -> None:
    op.execute("ALTER TABLE member_setting ADD COLUMN locale text")
    op.execute(
        "ALTER TABLE member_setting ADD CONSTRAINT member_setting_locale_check "
        "CHECK (locale IS NULL OR locale IN ('de', 'en'))"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE member_setting DROP CONSTRAINT member_setting_locale_check")
    op.execute("ALTER TABLE member_setting DROP COLUMN locale")
