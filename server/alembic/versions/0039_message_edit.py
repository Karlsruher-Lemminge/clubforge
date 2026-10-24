"""Bearbeitungsverlauf für die Moderation (F-CHAT-03 AK5, F-CHAT-08: „gemeldeter Inhalt mit Bearbeitungsverlauf“,
SPEC.md § 6.2 `message_edit`).

- `message_edit`: der Text vor jeder Bearbeitung. Der Trigger (SECURITY DEFINER) schreibt ihn, wenn sich Text **und**
  `edited_at` ändern; Löschen und Entfernen durch die Moderation ändern `edited_at` nicht und zählen nicht als
  Bearbeitung. Nicht im Sync, RLS ohne Policy: die API liest den Verlauf nur über `cf_reported_message_edits`, also
  nur Prüfende einer Meldung (`cf_reviews`), nie die Person selbst.
- Löschen: mit der Nachricht (ON DELETE CASCADE, auch abgelaufene selbstlöschende Nachrichten); bei weich gelöschten
  und entfernten Nachrichten nach 30 Tagen wie `deleted_body` (`worker.refresh_windows`); bei der Anonymisierung mit
  dem Wunsch „ohne Inhalt“ sofort (`lifecycle`).

Revision ID: 0039
"""

from alembic import op

revision = "0039"
down_revision = "0038"


def upgrade() -> None:
    op.execute("""
CREATE TABLE message_edit (
  id bigserial PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  old_body text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX message_edit_message ON message_edit (message_id, at);
ALTER TABLE message_edit ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION cf_trg_message_edit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  INSERT INTO message_edit (message_id, old_body) VALUES (OLD.id, OLD.body);
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION cf_trg_message_edit() FROM PUBLIC, cf_api, cf_worker;
CREATE TRIGGER message_edit_history AFTER UPDATE OF body ON message
  FOR EACH ROW WHEN (NEW.body IS DISTINCT FROM OLD.body AND NEW.edited_at IS DISTINCT FROM OLD.edited_at
                     AND OLD.deleted_at IS NULL)
  EXECUTE FUNCTION cf_trg_message_edit();

-- Verlauf einer gemeldeten Nachricht, ältester Stand zuerst; gleiche Prüfung wie cf_reported_message
CREATE FUNCTION cf_reported_message_edits(p_report uuid) RETURNS TABLE (old_body text, at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT e.old_body, e.at FROM report r JOIN message_edit e ON e.message_id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'message' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
  ORDER BY e.at, e.id
$$;
REVOKE EXECUTE ON FUNCTION cf_reported_message_edits(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_reported_message_edits(uuid) TO cf_api;""")


def downgrade() -> None:
    op.execute("DROP TRIGGER message_edit_history ON message")
    op.execute("DROP FUNCTION cf_reported_message_edits(uuid)")
    op.execute("DROP FUNCTION cf_trg_message_edit()")
    op.execute("DROP TABLE message_edit")
