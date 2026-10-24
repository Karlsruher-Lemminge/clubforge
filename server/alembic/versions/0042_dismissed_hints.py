"""Weggeklickte Hinweise je Person (`member_setting.dismissed_hints`), damit sie auf allen Geräten und nach einer neuen
Anmeldung weg bleiben. Bisher stand das nur in der lokalen Tabelle `dismissed_banner`, die beim Abmelden mit allen
lokalen Daten verschwindet. Geschrieben wird über das Command `hint.dismiss` (nur bekannte Schlüssel).

Rein ergänzend.

Revision ID: 0042
"""

from alembic import op

revision = "0042"
down_revision = "0041"


def upgrade() -> None:
    op.execute("""
        ALTER TABLE member_setting ADD COLUMN dismissed_hints jsonb NOT NULL DEFAULT '[]'::jsonb
          CHECK (jsonb_typeof(dismissed_hints) = 'array' AND jsonb_array_length(dismissed_hints) <= 50)
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE member_setting DROP COLUMN dismissed_hints")
