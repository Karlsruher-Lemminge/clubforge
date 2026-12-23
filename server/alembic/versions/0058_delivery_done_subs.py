"""Push an mehrere Geräte: Ein Auftrag bleibt offen, solange ein Gerät noch fehlt.

- `notification_delivery.done_subs`: Abos (`push_subscription.id`), die nicht noch einmal versucht werden, weil sie die
  Nachricht haben oder dauerhaft ablehnen. Die Wiederholung trifft nur die übrigen, niemand bekommt sie doppelt.
- `sent_at` steht jetzt schon ab dem ersten Gerät, das sie bekam, auch wenn der Auftrag noch `pending` ist.

Revision ID: 0058
"""

from alembic import op

revision = "0058"
down_revision = "0049"


def upgrade() -> None:
    op.execute("ALTER TABLE notification_delivery ADD COLUMN done_subs uuid[] NOT NULL DEFAULT '{}'")


def downgrade() -> None:
    op.execute("ALTER TABLE notification_delivery DROP COLUMN done_subs")
