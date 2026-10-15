"""Nacharbeiten aus dem Review von Mitgliederquelle (0024) und Datenschutz (0027).

- sync_conflict: neue Art `apply_error`. Eine Person, die der Abgleich nicht übernehmen konnte (unerwarteter Fehler),
  wird zum Konflikt, statt den ganzen Lauf scheitern zu lassen.

Revision ID: 0030
"""

from alembic import op

revision = "0030"
down_revision = "0029"

CONFLICT_KINDS = ["duplicate_email", "no_email", "ambiguous_match", "admin_missing", "login_rejected", "provisioning"]


def _conflict_kinds(kinds: list[str]) -> str:
    return ("ALTER TABLE sync_conflict DROP CONSTRAINT sync_conflict_kind_check,"
            f" ADD CONSTRAINT sync_conflict_kind_check CHECK (kind IN ({', '.join(repr(k) for k in kinds)}))")


def upgrade() -> None:
    op.execute(_conflict_kinds([*CONFLICT_KINDS, "apply_error"]))


def downgrade() -> None:
    op.execute("DELETE FROM sync_conflict WHERE kind = 'apply_error'")
    op.execute(_conflict_kinds(CONFLICT_KINDS))
