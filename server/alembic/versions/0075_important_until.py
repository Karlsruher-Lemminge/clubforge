"""„Wichtig“ mit Ende (F-NEWS-01): bis wann eine wichtige Neuigkeit oben auf „Heute“ steht

`news_post.important_until` ist NULL, wenn niemand ein Datum gewählt hat; die App rechnet dann 14 Tage ab
`published_at`.
Der Wert steuert nur die Anzeige, weder Rechte noch Benachrichtigungen hängen daran.

Nur eine neue Spalte ohne Pflicht: Ein älterer Server läuft damit weiter, ältere Apps lassen das Feld weg.

Revision ID: 0075
Revises: 0066
"""

from alembic import op

revision = "0075"
down_revision = "0066"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE news_post ADD COLUMN important_until timestamptz")


def downgrade() -> None:
    op.execute("ALTER TABLE news_post DROP COLUMN important_until")
