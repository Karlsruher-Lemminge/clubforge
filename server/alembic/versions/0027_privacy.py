"""Datenschutz und Lebenszyklus (SPEC.md § 10.4/10.5, SPEC-v2 § 3.7): Löschanfragen, Anonymisierung, Datenexport.

- member.anonymized_at: 30 Tage nach dem Austritt anonymisiert (Worker, `privacy.anonymize_due`). deactivated_at folgt
  jetzt per Trigger dem Status, damit auch Deaktivierungen außerhalb des Abgleichs (Admin, SQL) die Frist starten und
  ein Wiedereintritt sie beendet.
- deletion_request: „Konto und Daten löschen“ aus der App (Store-Pflicht). Die Mitgliedschaft läuft über den Verein;
  die Anfrage geht an die Vereins-Admins. `erase_messages` ist der Wunsch nach Art. 17, die Inhalte eigener Nachrichten
  bei der Anonymisierung zu löschen. Höchstens eine offene Anfrage pro Person.
- export_job: Datenexport (§ 10.5). Der Worker baut das ZIP, es liegt bis `expires_at` in der Datenbank. Der Download
  geht über einen signierten Link ohne Anmeldung (native App öffnet ihn im Browser); den Inhalt gibt dann nur
  cf_export_file heraus (SECURITY DEFINER, prüft Status und Ablauf).

- sync_conflict (0024): neue Art `apply_error` – eine Person, die der Abgleich nicht übernehmen konnte (unerwarteter
  Fehler), statt eines gescheiterten Laufs.

Nichts davon geht an Geräte. Löschanfragen lesen die Person selbst und Vereins-Admins, Exporte nur die Person selbst.

Revision ID: 0027
"""

from alembic import op

revision = "0027"
down_revision = "0026"

SCHEMA = """
ALTER TABLE member ADD COLUMN anonymized_at timestamptz;

CREATE FUNCTION cf_trg_member_deactivated() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.status = 'inactive' AND OLD.status <> 'inactive' AND NEW.deactivated_at IS NULL THEN
    NEW.deactivated_at := now();
  ELSIF NEW.status = 'active' AND OLD.status <> 'active' THEN
    NEW.deactivated_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER member_deactivated BEFORE UPDATE OF status ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_member_deactivated();

CREATE TABLE deletion_request (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  erase_messages boolean NOT NULL DEFAULT false,
  note text CHECK (length(note) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  done_by uuid REFERENCES member(id),
  admin_note text CHECK (length(admin_note) <= 1000)
);
CREATE UNIQUE INDEX deletion_request_open ON deletion_request (member_id) WHERE status = 'open';

CREATE TABLE export_job (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  data bytea,
  size integer,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  expires_at timestamptz
);
CREATE INDEX ON export_job (member_id, created_at);
"""

CONFLICT_KINDS = ["duplicate_email", "no_email", "ambiguous_match", "admin_missing", "login_rejected", "provisioning"]


def _conflict_kinds(kinds: list[str]) -> str:
    return ("ALTER TABLE sync_conflict DROP CONSTRAINT sync_conflict_kind_check,"
            f" ADD CONSTRAINT sync_conflict_kind_check CHECK (kind IN ({', '.join(repr(k) for k in kinds)}))")

FUNCTIONS = """
-- Download über den signierten Link (ohne Mitglieds-Kontext); die Signatur prüft die API vorher
CREATE FUNCTION cf_export_file(p_id uuid) RETURNS TABLE (member_id uuid, data bytea, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT j.member_id, j.data, j.created_at FROM export_job j
  WHERE j.id = p_id AND j.status = 'ready' AND j.expires_at > now() AND j.data IS NOT NULL
$$;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(_conflict_kinds([*CONFLICT_KINDS, "apply_error"]))
    op.execute("ALTER TABLE deletion_request ENABLE ROW LEVEL SECURITY")
    own_or_admin = "member_id = cf_member() OR cf_is_club_admin()"
    op.execute(f"CREATE POLICY deletion_request_select ON deletion_request FOR SELECT TO cf_api USING ({own_or_admin})")
    op.execute("CREATE POLICY deletion_request_insert ON deletion_request FOR INSERT TO cf_api"
               " WITH CHECK (member_id = cf_member())")
    op.execute(f"CREATE POLICY deletion_request_update ON deletion_request FOR UPDATE TO cf_api USING ({own_or_admin})"
               f" WITH CHECK ({own_or_admin})")
    op.execute("ALTER TABLE export_job ENABLE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY export_job_select ON export_job FOR SELECT TO cf_api USING (member_id = cf_member())")
    op.execute("CREATE POLICY export_job_insert ON export_job FOR INSERT TO cf_api"
               " WITH CHECK (member_id = cf_member())")


def downgrade() -> None:
    op.execute("DELETE FROM sync_conflict WHERE kind = 'apply_error'")
    op.execute(_conflict_kinds(CONFLICT_KINDS))
    op.execute("""
DROP FUNCTION cf_export_file(uuid);
DROP TABLE export_job, deletion_request;
DROP TRIGGER member_deactivated ON member;
DROP FUNCTION cf_trg_member_deactivated();
ALTER TABLE member DROP COLUMN anonymized_at;
""")
