"""Google Meet anlegen (`clubforge/meet.py`).

- `meet_account`: das eine verbundene Konto, Geheimnisse verschlüsselt. Lesen und schreiben nur Vereins-Admins.
- `meet_space`: wer wann ein Treffen angelegt hat, nur für das Tageslimit; ohne Link. Fällt nach 2 Tagen weg.
- `cf_meet_credentials`: Zugang für Personen, die irgendwo Termine anlegen dürfen; der Server gibt ihn nie heraus.
- `cf_meet_note`: letzter Fehler für die Verwaltung (`NULL`: wieder in Ordnung).

Revision ID: 0084
"""

from alembic import op

revision = "0084"
down_revision = "0083"


def upgrade() -> None:
    op.execute("""
CREATE TABLE meet_account (
  id uuid PRIMARY KEY,
  client_id text NOT NULL,
  client_secret_enc text NOT NULL,
  refresh_token_enc text NOT NULL,
  email text,
  connected_by uuid REFERENCES member(id),
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_error text
);
CREATE TABLE meet_space (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meet_space_member ON meet_space (member_id, created_at);
ALTER TABLE meet_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE meet_space ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON meet_account, meet_space FROM cf_powersync;
REVOKE ALL ON meet_account FROM cf_worker;
REVOKE UPDATE, DELETE ON meet_space FROM cf_api;
CREATE POLICY meet_account_admin ON meet_account TO cf_api USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY meet_space_own ON meet_space TO cf_api USING (member_id = cf_member())
  WITH CHECK (member_id = cf_member());

CREATE FUNCTION cf_meet_credentials()
RETURNS TABLE (client_id text, client_secret_enc text, refresh_token_enc text, last_error text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.client_id, a.client_secret_enc, a.refresh_token_enc, a.last_error FROM meet_account a
  WHERE cf_is_club_admin() OR EXISTS (
    SELECT 1 FROM rudel_membership rm JOIN member m ON m.id = rm.member_id
    WHERE rm.member_id = cf_member() AND m.status = 'active'
      AND cf_has_capability(rm.member_id, rm.rudel_id, 'EVENT_CREATE'))
$$;
CREATE FUNCTION cf_meet_note(p_error text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE meet_account SET last_error = left(p_error, 300) WHERE EXISTS (SELECT 1 FROM cf_meet_credentials())
$$;
REVOKE ALL ON FUNCTION cf_meet_credentials(), cf_meet_note(text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_meet_credentials(), cf_meet_note(text) TO cf_api;
""")


def downgrade() -> None:
    op.execute("""
DROP FUNCTION cf_meet_note(text);
DROP FUNCTION cf_meet_credentials();
DROP TABLE meet_space;
DROP TABLE meet_account;
""")
