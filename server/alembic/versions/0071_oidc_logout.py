"""Abmelden aus der Ferne (OpenID Connect Back-Channel Logout): Wer austritt, gesperrt wird oder Freigabe oder Rolle
verliert, fliegt auch aus den Apps.

- `oidc_recheck`: Was den Zugang einer Person zu Apps ändern kann, legt per Trigger eine Zeile an; `member_id` leer
  heißt alle. Der Worker (`oidc/logout.py`) prüft dann die offenen Anmeldungen. Die Trigger sperren und entscheiden
  nichts.
- `oidc_logout`: Auftrag, eine App zu benachrichtigen. Die Kennung steht als Kopie darin, weil die Zuordnung bei der
  Anonymisierung verschwindet.
- `oidc_forgotten`: Kennungen anonymisierter Personen, 90 Tage für die Vereins-Admins: Löschen in der App ist Sache
  der App.

Revision ID: 0071
"""

from alembic import op

revision = "0071"
down_revision = "0070"

SCHEMA = """
CREATE TABLE oidc_recheck (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  member_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oidc_logout (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES oidc_app(id) ON DELETE CASCADE,
  subject text NOT NULL,
  login_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  not_before timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON oidc_logout (app_id);
CREATE INDEX ON oidc_logout (not_before) WHERE status = 'pending';

CREATE TABLE oidc_forgotten (
  app_id uuid NOT NULL REFERENCES oidc_app(id) ON DELETE CASCADE,
  subject text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, subject)
);

ALTER TABLE oidc_recheck ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_logout ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_forgotten ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON oidc_recheck, oidc_logout, oidc_forgotten FROM cf_powersync, cf_api;
GRANT SELECT ON oidc_logout, oidc_forgotten TO cf_api;
CREATE POLICY oidc_logout_admin ON oidc_logout FOR SELECT TO cf_api USING (cf_is_club_admin());
CREATE POLICY oidc_forgotten_admin ON oidc_forgotten FOR SELECT TO cf_api USING (cf_is_club_admin());
"""

TRIGGERS = """
CREATE FUNCTION cf_oidc_recheck(p_member uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO oidc_recheck (member_id) SELECT p_member WHERE EXISTS (SELECT 1 FROM oidc_app)
$$;

-- eine Zeile, die zu einer Person gehört: `member` selbst oder über `member_id`
CREATE FUNCTION cf_trg_oidc_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM cf_oidc_recheck(CASE WHEN TG_TABLE_NAME = 'member' THEN (to_jsonb(OLD)->>'id')::uuid
                               ELSE (to_jsonb(OLD)->>'member_id')::uuid END);
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_oidc_everyone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM cf_oidc_recheck(NULL);
  RETURN NULL;
END
$$;

CREATE TRIGGER oidc_member AFTER UPDATE OF status, app_blocked_at, app_deletion_at, is_club_admin ON member
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.app_blocked_at IS DISTINCT FROM NEW.app_blocked_at
    OR OLD.app_deletion_at IS DISTINCT FROM NEW.app_deletion_at OR OLD.is_club_admin IS DISTINCT FROM NEW.is_club_admin)
  EXECUTE FUNCTION cf_trg_oidc_member();
CREATE TRIGGER oidc_session AFTER UPDATE OF revoked_at ON session FOR EACH ROW
  WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION cf_trg_oidc_member();
CREATE TRIGGER oidc_member_role AFTER DELETE ON member_role FOR EACH ROW EXECUTE FUNCTION cf_trg_oidc_member();
CREATE TRIGGER oidc_rudel_membership AFTER DELETE ON rudel_membership FOR EACH ROW
  EXECUTE FUNCTION cf_trg_oidc_member();
CREATE TRIGGER oidc_rudel AFTER UPDATE OF visibility, archived_at ON rudel FOR EACH ROW
  WHEN (OLD.visibility IS DISTINCT FROM NEW.visibility OR OLD.archived_at IS DISTINCT FROM NEW.archived_at)
  EXECUTE FUNCTION cf_trg_oidc_everyone();
CREATE TRIGGER oidc_access_grant AFTER DELETE ON access_grant FOR EACH ROW
  WHEN (OLD.target IN ('app', 'app_role')) EXECUTE FUNCTION cf_trg_oidc_everyone();
CREATE TRIGGER oidc_app AFTER UPDATE OF enabled, deleted_at ON oidc_app FOR EACH ROW
  WHEN (NOT NEW.enabled OR NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION cf_trg_oidc_everyone();
CREATE TRIGGER oidc_app_role AFTER DELETE ON oidc_app_role FOR EACH ROW EXECUTE FUNCTION cf_trg_oidc_everyone();

REVOKE ALL ON FUNCTION cf_oidc_recheck(uuid), cf_trg_oidc_member(), cf_trg_oidc_everyone()
  FROM PUBLIC, cf_api, cf_worker;
"""

# Die App meldet die Person ab (0070). Auch sie selbst bekommt die Nachricht: So verlangt es die Zertifizierung, und
# eine App, die nur hierher schickt, vergisst ihre eigene Sitzung nicht
LOGOUT = """
CREATE OR REPLACE FUNCTION cf_oidc_logout(p_app uuid, p_login uuid, p_subject text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE oidc_login l SET ended_at = now(), ended_reason = 'app' FROM oidc_subject s
  WHERE l.id = p_login AND l.app_id = p_app AND l.ended_at IS NULL AND s.app_id = l.app_id
    AND s.member_id = l.member_id AND s.subject = p_subject;
  {then}
END
$$;
"""
NOTIFY = """IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO oidc_logout (id, app_id, subject, login_id)
  SELECT gen_random_uuid(), a.id, p_subject, p_login FROM oidc_app a
  WHERE a.id = p_app AND a.backchannel_logout_uri IS NOT NULL;
  RETURN true;"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(TRIGGERS)
    op.execute(LOGOUT.format(then=NOTIFY))


def downgrade() -> None:
    op.execute(LOGOUT.format(then="RETURN FOUND;"))
    op.execute("""
DROP TRIGGER oidc_app_role ON oidc_app_role;
DROP TRIGGER oidc_app ON oidc_app;
DROP TRIGGER oidc_access_grant ON access_grant;
DROP TRIGGER oidc_rudel ON rudel;
DROP TRIGGER oidc_rudel_membership ON rudel_membership;
DROP TRIGGER oidc_member_role ON member_role;
DROP TRIGGER oidc_session ON session;
DROP TRIGGER oidc_member ON member;
DROP FUNCTION cf_trg_oidc_everyone();
DROP FUNCTION cf_trg_oidc_member();
DROP FUNCTION cf_oidc_recheck(uuid);
DROP TABLE oidc_forgotten;
DROP TABLE oidc_logout;
DROP TABLE oidc_recheck;""")
