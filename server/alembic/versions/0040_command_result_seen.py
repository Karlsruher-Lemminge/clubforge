"""Ergebnis einer Zusage melden, wenn es auf dem Gerät nicht gesehen wurde (Issue #7, SPEC.md § 5).

- `command_log.seen_at`: Das Gerät meldet mit `command.seen`, dass die Person den Hinweis zum Ergebnis gesehen hat
  (Toast bei geöffneter App). Nur die Person selbst setzt es (Command prüft `member_id`).
- `notification_delivery.command_id`: Zustellauftrag zu einem Command-Ergebnis. Der Zustell-Job verwirft ihn
  (`seen`), wenn `seen_at` gesetzt ist; Push und Mail laufen deshalb mit kurzer Verzögerung (`SEEN_GRACE`).

Rein ergänzend.

Revision ID: 0040
"""

from alembic import op

revision = "0040"
down_revision = "0039"


def upgrade() -> None:
    op.execute("ALTER TABLE command_log ADD COLUMN seen_at timestamptz")
    op.execute("ALTER TABLE notification_delivery ADD COLUMN command_id uuid")


def downgrade() -> None:
    op.execute("ALTER TABLE notification_delivery DROP COLUMN command_id")
    op.execute("ALTER TABLE command_log DROP COLUMN seen_at")
