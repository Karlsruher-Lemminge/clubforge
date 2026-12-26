"""Der Worker darf `cf_plugin_groups` ausführen.

Er baut damit die Meldung an ein im Chat angesprochenes Plugin (`webhooks._mentioned`). Ohne das Recht scheiterte jedes
Ereignis `BotMentioned` mit „permission denied“, das Plugin erfuhr nie davon.

Revision ID: 0088
"""

from alembic import op

revision = "0088"
down_revision = "0087"


def upgrade() -> None:
    op.execute("GRANT EXECUTE ON FUNCTION cf_plugin_groups(uuid) TO cf_worker")


def downgrade() -> None:
    op.execute("REVOKE EXECUTE ON FUNCTION cf_plugin_groups(uuid) FROM cf_worker")
