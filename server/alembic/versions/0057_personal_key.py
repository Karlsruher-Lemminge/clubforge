"""Persönliche API-Keys (Entwurf 0.9 § 4): Programme handeln als die Person.

- `personal_key` speichert nur den SHA-256. Die API schreibt ihn beim Anlegen und liest ihn nie (Spaltenrechte);
  geprüft wird er in `cf_personal_login`, bei jeder Anfrage zusammen mit der Freigabe des Vereins (`cf_may_use`).
- Austritt, App-Sperre und gelöschtes App-Konto beenden Keys endgültig (Trigger). Wer zurückkommt, legt neue an.
- Vorgabe der Freigabe: Lesen für Vereins-Admins, sonst niemand. Sie steht schon vor dem Einschalten des Moduls da und
  wirkt erst damit; so bleibt eine spätere Änderung auch dann stehen, wenn das Modul aus- und wieder angeht.
- `personal_change` hält Änderungen über Keys fest: Schlüssel gegen Doppelungen, Bestätigungscode der Vorschau (nur als
  Hash) und die Grenze je Stunde. Inhalte stehen dort nicht, nur ein Hash der Eingabe.
- Beide Tabellen gehen nie in den Sync.

Revision ID: 0057
"""

from alembic import op

revision = "0057"
down_revision = "0056"

SCHEMA = """
CREATE TABLE personal_key (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  rights text[] NOT NULL CHECK (cardinality(rights) > 0 AND rights <@ ARRAY['read', 'write', 'people', 'publish']),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  use_count bigint NOT NULL DEFAULT 0,
  rate_window timestamptz,
  rate_count integer NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IN ('self', 'club_admin', 'member_inactive', 'app_blocked',
                                                'app_deletion')),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX ON personal_key (member_id);

ALTER TABLE personal_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON personal_key FROM cf_powersync, cf_api;
GRANT SELECT (id, member_id, name, rights, created_at, expires_at, last_used_at, use_count, revoked_at, revoked_reason)
  ON personal_key TO cf_api;
GRANT INSERT (id, member_id, name, rights, token_hash, expires_at) ON personal_key TO cf_api;
GRANT UPDATE (revoked_at, revoked_reason) ON personal_key TO cf_api;
CREATE POLICY personal_key_select ON personal_key FOR SELECT TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin());
CREATE POLICY personal_key_insert ON personal_key FOR INSERT TO cf_api
  WITH CHECK (member_id = cf_member());
CREATE POLICY personal_key_update ON personal_key FOR UPDATE TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin()) WITH CHECK (member_id = cf_member() OR cf_is_club_admin());

-- `id` ist zugleich der Idempotency-Key des Commands und die ID dessen, was er anlegt
CREATE TABLE personal_change (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  credential_id uuid NOT NULL,
  operation text NOT NULL,
  input_hash text NOT NULL,
  request_id text,
  code_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  used_at timestamptz,
  CHECK ((code_hash IS NULL) = (expires_at IS NULL)),
  UNIQUE (member_id, request_id)
);
CREATE INDEX ON personal_change (member_id, used_at);
ALTER TABLE personal_change ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON personal_change FROM cf_powersync, cf_api;
GRANT SELECT, INSERT ON personal_change TO cf_api;
GRANT UPDATE (used_at) ON personal_change TO cf_api;
CREATE POLICY personal_change_own ON personal_change TO cf_api
  USING (member_id = cf_member()) WITH CHECK (member_id = cf_member());

INSERT INTO access_grant (id, target, subject_type) VALUES (gen_random_uuid(), 'personal:read', 'club_admins')
ON CONFLICT DO NOTHING;
"""

FUNCTIONS = """
-- Anmeldung mit einem Key: zählt die Nutzung (ein Fenster von einer Minute) und nennt, was er jetzt darf. `granted` ist
-- Recht des Keys ∩ Freigabe des Vereins; ohne Zeile gibt es den Key nicht.
CREATE FUNCTION cf_personal_login(p_hash text)
RETURNS TABLE (key_id uuid, member_id uuid, name text, granted text[], state text, used integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE k personal_key; alive boolean;
BEGIN
  SELECT * INTO k FROM personal_key p WHERE p.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL INTO alive
    FROM member m WHERE m.id = k.member_id;
  key_id := k.id; member_id := k.member_id; name := k.name; granted := '{}'; used := 0;
  state := CASE WHEN k.revoked_at IS NOT NULL OR NOT alive THEN 'revoked'
                WHEN k.expires_at <= now() THEN 'expired' ELSE 'ok' END;
  IF state = 'ok' THEN
    UPDATE personal_key p SET last_used_at = now(), use_count = p.use_count + 1,
      rate_count = CASE WHEN p.rate_window > now() - interval '1 minute' THEN p.rate_count + 1 ELSE 1 END,
      rate_window = CASE WHEN p.rate_window > now() - interval '1 minute' THEN p.rate_window ELSE now() END
    WHERE p.id = k.id RETURNING p.rate_count INTO used;
    granted := ARRAY(SELECT r FROM unnest(k.rights) r WHERE cf_may_use('personal:' || r, NULL, k.member_id) ORDER BY r);
  END IF;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION cf_personal_login(text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_personal_login(text) TO cf_api;

-- Hält Konto und Sitzung der handelnden Person bis zum Ende der Transaktion fest. Wer etwas Dauerhaftes anlegt (Key),
-- ruft das vorher auf: Sperre, Austritt, Löschen des App-Kontos und „Alle Sitzungen beenden“ warten dann und beenden
-- auch das eben Angelegte. Waren sie schneller, ist die Antwort false. Reihenfolge wie dort: `member`, dann `session`.
CREATE FUNCTION cf_hold_account(p_session uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM 1 FROM member WHERE id = cf_member() AND status = 'active' AND app_blocked_at IS NULL
    AND app_deletion_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM session WHERE id = p_session AND member_id = cf_member() AND revoked_at IS NULL FOR SHARE;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION cf_hold_account(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_hold_account(uuid) TO cf_api;

CREATE FUNCTION cf_trg_member_end_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE personal_key SET revoked_at = now(), revoked_reason = CASE
      WHEN NEW.status <> 'active' THEN 'member_inactive'
      WHEN NEW.app_blocked_at IS NOT NULL THEN 'app_blocked' ELSE 'app_deletion' END
  WHERE member_id = NEW.id AND revoked_at IS NULL;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_member_end_keys() FROM PUBLIC, cf_api, cf_worker;
CREATE TRIGGER member_end_keys AFTER UPDATE OF status, app_blocked_at, app_deletion_at ON member FOR EACH ROW
  WHEN (NEW.status <> 'active' OR NEW.app_blocked_at IS NOT NULL OR NEW.app_deletion_at IS NOT NULL)
  EXECUTE FUNCTION cf_trg_member_end_keys();
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute("DROP TRIGGER member_end_keys ON member")
    op.execute("DROP FUNCTION cf_trg_member_end_keys()")
    op.execute("DROP FUNCTION cf_hold_account(uuid)")
    op.execute("DROP FUNCTION cf_personal_login(text)")
    op.execute("DROP TABLE personal_change")
    op.execute("DROP TABLE personal_key")
    op.execute("DELETE FROM access_grant WHERE target LIKE 'personal:%'")
