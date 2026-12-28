"""Zweiter Schritt beim Anmelden (second_factor.py): Passkeys und Codes aus einer Authenticator-App, Ersatzcodes,
Pflicht für Vereins-Admins und je Vereinsrolle (`club_setting` „sign_in“).

- `session.second_factor_at`: wann diese Sitzung ihn bestätigt hat. Wer einen eingerichtet hat, kommt ohne nicht weiter
  (`auth.current`), auch in Sitzungen von davor.
- `second_factor_grace`: bis wann jemand mit Pflicht noch „Später“ sagen darf; entsteht bei der ersten Nutzung.
- Wie `login_ticket` ohne RLS: Geprüft wird, bevor es einen Mitglieds-Kontext gibt. Nur cf_api kommt heran.

Revision ID: 0113
Revises: 0112
"""

from alembic import op

revision = "0113"
down_revision = "0112"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
ALTER TABLE session ADD COLUMN second_factor_at timestamptz;

CREATE TABLE second_factor (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('totp', 'passkey')),
  name text NOT NULL,
  secret_enc text,
  last_step bigint,
  credential_id bytea UNIQUE,
  public_key bytea,
  sign_count bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  confirmed_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'totp') = (secret_enc IS NOT NULL)),
  CHECK ((kind = 'passkey') = (credential_id IS NOT NULL AND public_key IS NOT NULL))
);
CREATE INDEX second_factor_member ON second_factor (member_id);

CREATE TABLE second_factor_code (
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, code_hash)
);

CREATE TABLE second_factor_grace (
  member_id uuid PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE,
  due_at timestamptz NOT NULL
);

CREATE TABLE second_factor_challenge (
  session_id uuid PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify', 'register')),
  challenge bytea NOT NULL,
  expires_at timestamptz NOT NULL
);

REVOKE ALL ON second_factor, second_factor_code, second_factor_grace, second_factor_challenge
  FROM cf_api, cf_worker, cf_powersync;
GRANT SELECT, INSERT, UPDATE, DELETE ON second_factor, second_factor_code, second_factor_grace, second_factor_challenge
  TO cf_api;
-- Anonymisierung und Datenauskunft (lifecycle.py)
GRANT SELECT, DELETE ON second_factor, second_factor_code, second_factor_grace TO cf_worker;

-- Vereins-Admins immer; sonst über eine Vereinsrolle oder für alle
CREATE FUNCTION cf_second_factor_required(m uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM member WHERE id = m AND is_club_admin AND status = 'active')
      OR coalesce((SELECT (value->>'second_factor_all')::boolean FROM club_setting WHERE key = 'sign_in'), false)
      OR EXISTS (SELECT 1 FROM member_role r JOIN club_setting s ON s.key = 'sign_in'
                 WHERE r.member_id = m AND s.value->'second_factor_roles' ? r.club_role_id::text)
$$;
REVOKE ALL ON FUNCTION cf_second_factor_required(uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION cf_second_factor_required(uuid) TO cf_api;
""")


def downgrade() -> None:
    op.execute("""
DROP FUNCTION cf_second_factor_required(uuid);
DROP TABLE second_factor_challenge, second_factor_grace, second_factor_code, second_factor;
ALTER TABLE session DROP COLUMN second_factor_at;
""")
