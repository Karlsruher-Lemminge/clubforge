"""Nacharbeiten aus dem Review von Mitgliederquelle (0024) und Datenschutz (0027).

- sync_conflict: neue Art `apply_error`. Eine Person, die der Abgleich nicht übernehmen konnte (unerwarteter Fehler),
  wird zum Konflikt, statt den ganzen Lauf scheitern zu lassen.
- cf_drop_attachments (0022) darf auch der Worker ausführen. Begründung: Die Anonymisierung läuft im Worker
  (`lifecycle.anonymize_member`) und entfernt das Profilbild, bei Art. 17 auch die Anhänge eigener Nachrichten. Über
  die Funktion hat das dieselben Folgen wie in der API: Anhang weg, Datei zum Löschen aus S3 vorgemerkt.

Revision ID: 0030
"""

from alembic import op

revision = "0030"
down_revision = "0029"

CONFLICT_KINDS = ["duplicate_email", "no_email", "ambiguous_match", "admin_missing", "login_rejected", "provisioning"]
DROP = "cf_drop_attachments(text, uuid[], interval)"


def _conflict_kinds(kinds: list[str]) -> str:
    return ("ALTER TABLE sync_conflict DROP CONSTRAINT sync_conflict_kind_check,"
            f" ADD CONSTRAINT sync_conflict_kind_check CHECK (kind IN ({', '.join(repr(k) for k in kinds)}))")


def upgrade() -> None:
    op.execute(_conflict_kinds([*CONFLICT_KINDS, "apply_error"]))
    op.execute(f"GRANT EXECUTE ON FUNCTION {DROP} TO cf_worker")


def downgrade() -> None:
    op.execute(f"REVOKE EXECUTE ON FUNCTION {DROP} FROM cf_worker")
    op.execute("DELETE FROM sync_conflict WHERE kind = 'apply_error'")
    op.execute(_conflict_kinds(CONFLICT_KINDS))
