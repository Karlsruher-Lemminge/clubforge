"""Löschfrist für das Protokoll der Commands (`command_log`, SPEC-v2 § 2.5).

Die Antwort (`result`) wird nach 30 Tagen auf `{"pruned": true}` plus Code und Status gekürzt, die Zeile mit dem
Idempotency-Key nach der Schlüsselfrist gelöscht (`commands.housekeeping`, Worker stündlich). Die Indizes halten beide
Schritte billig: Löschen über `created_at`, Kürzen nur über die noch nicht gekürzten Zeilen.

Revision ID: 0034
"""

from alembic import op

revision = "0034"
down_revision = "0032"  # 0033 ist für fix/usability-3 reserviert; der Integrator kettet um


def upgrade() -> None:
    op.execute("CREATE INDEX command_log_created ON command_log (created_at)")
    op.execute("CREATE INDEX command_log_unpruned ON command_log (created_at) WHERE NOT (result ? 'pruned')")


def downgrade() -> None:
    op.execute("DROP INDEX command_log_unpruned, command_log_created")
