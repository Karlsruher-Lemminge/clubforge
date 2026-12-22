"""App-Konto selbst löschen, getrennt vom Vereinsaustritt (Entwurf Store-Reife § 4.4).

- `member.app_deletion_at`: Beginn der 30 Tage Bedenkzeit. Nicht `status`, den der Abgleich zurücksetzt. Wirkt wie die
  App-Sperre (`me_ok`, API, Zustellung) und nimmt die Person aus `listed`; anmelden kann sie sich weiter, aber nur, um
  das Konto wiederherzustellen (`auth.current_any`). `app_deletion_erase`: Inhalte eigener Nachrichten mitlöschen.
- `app_account_block`: bleibt nach der Anonymisierung, damit der Abgleich die Person nicht neu anlegt. Nur HMACs der
  externen ID bzw. der Adressen (Schlüssel aus CF_SECRET_KEY, `key_id` erkennt einen Wechsel). Pseudonym, nicht anonym:
  Wer den Schlüssel und die externe ID hat, findet den Eintrag. Ohne Schlüssel führt nichts zur anonymisierten Zeile:
  kein Verweis und kein Zeitpunkt; bestehende Sperren (`sealed`) sind verschlüsselt, weil ihre Zeiten und Gründe über
  das Audit-Log zur Person führten. `missing_since`: seit wann die Person in der Quelle fehlt.
- `goodbye_mail`: Adressen für die Mails zum Beginn (`started`) und zum Abschluss (`done`), bis sie verschickt sind
  (höchstens 7 Tage). Verschickt der Worker; die API legt nur Zeilen an eigene Adressen an.
- Profilbild: in der Bedenkzeit ausgeblendet wie bei Ausgetretenen (`cf_attachment_scope`).
- `cf_email_login_member`: auch wer gesperrt ist, bekommt den Anmelde-Link. Die Sitzung taugt nur dazu, das App-Konto zu
  löschen (`auth.current`); die Sperre geht auf den Sperreintrag über.

Revision ID: 0050
"""

from alembic import op

revision = "0050"
down_revision = "0047"

SCHEMA = """
ALTER TABLE member ADD COLUMN app_deletion_at timestamptz,
  ADD COLUMN app_deletion_erase boolean NOT NULL DEFAULT true;
GRANT SELECT (app_deletion_at, app_deletion_erase), UPDATE (app_deletion_at, app_deletion_erase) ON member TO cf_api;
CREATE INDEX member_app_deletion ON member (app_deletion_at) WHERE app_deletion_at IS NOT NULL;

CREATE TABLE app_account_block (
  id uuid PRIMARY KEY,
  key_id text NOT NULL,
  ext_hash text,
  mail_hashes text[] NOT NULL DEFAULT '{}',
  sealed text,
  missing_since date,
  released boolean NOT NULL DEFAULT false,
  CHECK (ext_hash IS NOT NULL OR cardinality(mail_hashes) > 0)
);
CREATE TABLE goodbye_mail (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('started', 'done')),
  email text NOT NULL,
  locale text NOT NULL,
  started_at timestamptz,
  next_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'started') = (started_at IS NOT NULL))
);
REVOKE ALL ON app_account_block, goodbye_mail FROM cf_api, cf_worker, cf_powersync;
GRANT SELECT, UPDATE, DELETE ON app_account_block TO cf_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_account_block, goodbye_mail TO cf_worker;
GRANT SELECT, INSERT, DELETE ON goodbye_mail TO cf_api;
ALTER TABLE goodbye_mail ENABLE ROW LEVEL SECURITY;
CREATE POLICY goodbye_mail_own ON goodbye_mail TO cf_api
  USING (kind = 'started' AND email IN (SELECT email_normalized FROM member_email WHERE member_id = cf_member()))
  WITH CHECK (kind = 'started' AND email IN (SELECT email_normalized FROM member_email WHERE member_id = cf_member()));
ALTER TABLE app_account_block ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_account_block_select ON app_account_block FOR SELECT TO cf_api USING (cf_is_club_admin());
CREATE POLICY app_account_block_update ON app_account_block FOR UPDATE TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY app_account_block_delete ON app_account_block FOR DELETE TO cf_api USING (cf_is_club_admin());
"""

# Stand 0047, dazu `app_deletion_at`
LISTED = """
CREATE OR REPLACE FUNCTION cf_trg_member_listed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.listed := NEW.status = 'active' AND NEW.app_deletion_at IS NULL
    AND (NEW.first_login_at IS NOT NULL OR NOT cf_hidden_until_login());
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION cf_trg_members_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF coalesce(NEW.key, OLD.key) = 'members' THEN
    UPDATE member m SET listed = x.want
    FROM (SELECT id, status = 'active' AND app_deletion_at IS NULL
                 AND (first_login_at IS NOT NULL OR NOT cf_hidden_until_login()) AS want FROM member) x
    WHERE x.id = m.id AND m.listed IS DISTINCT FROM x.want;
  END IF;
  RETURN NULL;
END
$$;
"""
LISTED_OLD = """
CREATE OR REPLACE FUNCTION cf_trg_member_listed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.listed := NEW.status = 'active' AND (NEW.first_login_at IS NOT NULL OR NOT cf_hidden_until_login());
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION cf_trg_members_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF coalesce(NEW.key, OLD.key) = 'members' THEN
    UPDATE member SET listed = (status = 'active' AND (first_login_at IS NOT NULL OR NOT cf_hidden_until_login()))
    WHERE listed IS DISTINCT FROM (status = 'active' AND (first_login_at IS NOT NULL OR NOT cf_hidden_until_login()));
  END IF;
  RETURN NULL;
END
$$;
"""


def _triggers(extra: str) -> str:
    return f"""
DROP TRIGGER member_listed ON member;
DROP TRIGGER member_listed_changed ON member;
CREATE TRIGGER member_listed BEFORE INSERT OR UPDATE OF status, first_login_at{extra} ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_member_listed();
CREATE TRIGGER member_listed_changed AFTER UPDATE OF status, first_login_at, listed{extra} ON member
  FOR EACH ROW WHEN (OLD.listed IS DISTINCT FROM NEW.listed) EXECUTE FUNCTION cf_trg_member_listed_changed();
"""


KINDS = ["duplicate_email", "no_email", "ambiguous_match", "admin_missing", "login_rejected", "provisioning",
         "apply_error"]


def _kinds(kinds: list[str]) -> None:
    op.execute("ALTER TABLE sync_conflict DROP CONSTRAINT sync_conflict_kind_check")
    op.execute(f"""ALTER TABLE sync_conflict ADD CONSTRAINT sync_conflict_kind_check
                   CHECK (kind IN ({", ".join(f"'{k}'" for k in kinds)}))""")


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(LISTED)
    op.execute(_triggers(", app_deletion_at"))
    _kinds([*KINDS, "account_block"])


def downgrade() -> None:
    op.execute("DELETE FROM sync_conflict WHERE kind = 'account_block'")
    _kinds(KINDS)
    # wer in der Bedenkzeit ist, wird wieder ein normales Mitglied
    op.execute("UPDATE member SET app_deletion_at = NULL WHERE app_deletion_at IS NOT NULL")
    op.execute(_triggers(""))
    op.execute(LISTED_OLD)
    op.execute("DROP TABLE goodbye_mail, app_account_block")
    op.execute("ALTER TABLE member DROP COLUMN app_deletion_at, DROP COLUMN app_deletion_erase")
