"""Symbol für „Alle Mitglieder“ (F-RUD-05).

Die Gruppe legt das System selbst an (Migration 0013), bisher ohne Symbol: Sie zeigte nur Buchstaben, bis ein Admin
eines wählte. Gewählte Symbole bleiben.

Revision ID: 0101
"""

from alembic import op

revision = "0101"
down_revision = "0100"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""UPDATE rudel SET icon = 'users'
                  WHERE kind = 'all_members' AND (icon IS NULL OR icon = 'allgemein')""")


def downgrade() -> None:
    op.execute("UPDATE rudel SET icon = 'allgemein' WHERE kind = 'all_members' AND icon = 'users'")
