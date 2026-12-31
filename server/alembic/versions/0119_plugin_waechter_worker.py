"""Wächter der Plugin-Betreuer (0118) nur für die API

Postgres prüft EXECUTE für jede Funktion eines Ausdrucks, bevor es ihn auswertet. `current_user <> 'cf_api' OR …
cf_is_club_admin()` scheiterte deshalb beim Worker, der die Funktion nicht aufrufen darf: Er konnte weder gescheiterte
Webhooks zählen noch die Suche nach Updates an einem Plugin vermerken. Mit WHEN läuft der Wächter dort gar nicht erst.

Revision ID: 0119
Revises: 0118
"""
from alembic import op

revision = "0119"
down_revision = "0118"
branch_labels = None
depends_on = None

GUARDS = (("plugin_guard", "plugin", "cf_trg_plugin_guard"),
          ("service_account_guard", "service_account", "cf_trg_service_account_guard"),
          ("webhook_subscription_guard", "webhook_subscription", "cf_trg_webhook_guard"))


def _create(when: str) -> None:
    for trigger, table, function in GUARDS:
        op.execute(f"DROP TRIGGER {trigger} ON {table}")
        op.execute(f"CREATE TRIGGER {trigger} BEFORE UPDATE ON {table} FOR EACH ROW {when} "
                   f"EXECUTE FUNCTION {function}()")


def upgrade() -> None:
    _create("WHEN (current_user = 'cf_api')")


def downgrade() -> None:
    _create("")
