"""Mitgliederquelle 0.8.9: Gmail-Schreibweisen, Quelle aus einem Dienst, Felder der Quelle ermitteln.

- `cf_mail_key`: Der Verein kennt eine Adresse mit googlemail.com und Punkten, Google meldet sie mit gmail.com ohne.
  Google stellt beides in dasselbe Postfach zu, deshalb darf die Anmeldung beides gleich behandeln. Gespeichert und
  angezeigt wird weiter die Adresse der Quelle; eine genau passende geht immer vor.
- Quelle `service`: ein Dienstkonto (meist von einem Plugin) liefert die ganze Liste. Es schreibt nie selbst an
  Mitgliedern, sondern legt nur einen Lauf an (`cf_integration_deliver_members`); Vorschau, Löschschutz und Konflikte
  gelten wie bei den anderen Quellen. Ohne Freigabe durch einen Vereins-Admin bleibt es beim Probelauf.
- Läufe mit `trigger = 'inspect'` zählen nur Felder und Gruppen der Quelle; sie gelten nicht als Probelauf.

Revision ID: 0087
"""

from alembic import op

revision = "0087"
down_revision = "0086"

# `cf_email_login_member` auf dem Stand von 0050: Auch Gesperrte bekommen den Link, sie dürfen ihr App-Konto löschen
LOGIN = """
CREATE OR REPLACE FUNCTION cf_match_identity(p_provider text, p_subject text, p_email text, p_by_email boolean)
RETURNS TABLE (id uuid, status text, blocked boolean, by_email boolean, other_subject text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH by_sub AS (
    SELECT m.id, m.status, m.app_blocked_at IS NOT NULL, false, NULL::text
    FROM member_identity i JOIN member m ON m.id = i.member_id
    WHERE i.provider = p_provider AND i.subject = p_subject)
  SELECT * FROM by_sub
  UNION ALL
  SELECT DISTINCT m.id, m.status, m.app_blocked_at IS NOT NULL, true,
         (SELECT i.subject FROM member_identity i WHERE i.member_id = m.id AND i.provider = p_provider
          ORDER BY i.created_at LIMIT 1)
  FROM member_email e JOIN member m ON m.id = e.member_id
  WHERE p_by_email AND coalesce(p_email, '') <> '' AND {match}
    AND NOT EXISTS (SELECT 1 FROM by_sub)
$$;
CREATE OR REPLACE FUNCTION cf_email_login_member(p_email text, p_sources text[]) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT CASE WHEN count(*) = 1 THEN (array_agg(x.id))[1] END
  FROM (SELECT DISTINCT m.id
        FROM member_email e JOIN member m ON m.id = e.member_id
        WHERE {match} AND m.status = 'active'
          AND (p_sources IS NULL OR e.source = ANY(p_sources))) x
$$;
CREATE OR REPLACE FUNCTION cf_confirm_email(p_member uuid, p_email text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE member_email SET confirmed_at = now() WHERE member_id = p_member AND {confirm}
$$;
"""
# Die genaue Adresse geht vor; nur ohne Treffer zählt die andere Schreibweise. Gleich viele Personen wie vorher, wenn
# zwei Mitglieder dasselbe Postfach verschieden eingetragen haben und eine Schreibweise genau passt
MATCH = """(e.email_normalized = p_email OR (cf_mail_key(e.email_normalized) = cf_mail_key(p_email)
       AND NOT EXISTS (SELECT 1 FROM member_email x JOIN member xm ON xm.id = x.member_id
                       WHERE x.email_normalized = p_email AND xm.status = 'active')))"""


def upgrade() -> None:
    op.execute("""
CREATE FUNCTION cf_mail_key(p_email text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp AS
$$
  SELECT CASE WHEN split_part(p_email, '@', 2) IN ('gmail.com', 'googlemail.com')
    THEN replace(split_part(split_part(p_email, '@', 1), '+', 1), '.', '') || '@gmail.com' ELSE p_email END
$$;
""")
    op.execute(LOGIN.format(match=MATCH, confirm="cf_mail_key(email_normalized) = cf_mail_key(p_email)"))
    op.execute("""
ALTER TABLE member_source DROP CONSTRAINT member_source_kind_check,
  ADD CONSTRAINT member_source_kind_check CHECK (kind IN ('none', 'csv', 'easyverein', 'service'));
ALTER TABLE sync_run DROP CONSTRAINT sync_run_source_check, DROP CONSTRAINT sync_run_trigger_check,
  ADD CONSTRAINT sync_run_source_check CHECK (source IN ('csv', 'easyverein', 'service')),
  ADD CONSTRAINT sync_run_trigger_check CHECK (trigger IN ('schedule', 'manual', 'service', 'inspect')),
  ADD COLUMN account_id uuid REFERENCES service_account(id) ON DELETE SET NULL;

-- Eine Lieferung: `state` = ok | not_chosen (Konto ist nicht die Quelle) | pending (ein Lauf wartet noch)
CREATE FUNCTION cf_integration_deliver_members(p_id uuid, p_input text, p_hash text)
RETURNS TABLE (state text, dry_run boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE src member_source;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cf_member_sync_queue'));
  SELECT * INTO src FROM member_source WHERE id = 1;
  IF NOT EXISTS (SELECT 1 FROM service_account a WHERE a.id = cf_integration() AND a.disabled_at IS NULL
                   AND 'members:sync' = ANY (a.scopes))
     OR src.kind <> 'service' OR src.config->>'service_account' IS DISTINCT FROM cf_integration()::text THEN
    RETURN QUERY SELECT 'not_chosen', NULL::boolean; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM sync_run r WHERE r.status IN ('queued', 'running')) THEN
    RETURN QUERY SELECT 'pending', NULL::boolean; RETURN;
  END IF;
  INSERT INTO sync_run (id, source, dry_run, trigger, input, input_hash, account_id)
  VALUES (p_id, 'service', NOT src.enabled, 'service', p_input, p_hash, cf_integration());
  PERFORM pg_notify('cf_outbox', '');
  RETURN QUERY SELECT 'ok', NOT src.enabled;
END $$;

-- Stand einer eigenen Lieferung; ohne Bericht, denn der nennt Personen
CREATE FUNCTION cf_integration_member_run(p_id uuid)
RETURNS TABLE (id uuid, dry_run boolean, status text, stats jsonb, error text, created_at timestamptz,
               finished_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT r.id, r.dry_run, r.status, r.stats, r.error, r.created_at, r.finished_at FROM sync_run r
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'members:sync' = ANY (a.scopes)
  WHERE r.id = p_id AND r.account_id = a.id
$$;

-- Geht der Termin an den ganzen Verein? Für Dienstkonten, die auf eine Gruppe beschränkt sind (`put_record`)
CREATE FUNCTION cf_integration_club_wide(p_type text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_integration_owner_ok(p_type, p_id) AND CASE p_type
    WHEN 'event' THEN (SELECT aud_club FROM event WHERE id = p_id)
    WHEN 'occurrence' THEN (SELECT aud_club FROM occurrence WHERE id = p_id) END
$$;
REVOKE ALL ON FUNCTION cf_integration_deliver_members(uuid, text, text), cf_integration_member_run(uuid),
  cf_integration_club_wide(text, uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_integration_deliver_members(uuid, text, text), cf_integration_member_run(uuid),
  cf_integration_club_wide(text, uuid) TO cf_api;
""")


def downgrade() -> None:
    op.execute(LOGIN.format(match="e.email_normalized = p_email", confirm="email_normalized = p_email"))
    op.execute("""
DROP FUNCTION cf_integration_deliver_members(uuid, text, text), cf_integration_member_run(uuid);
DROP FUNCTION IF EXISTS cf_integration_club_wide(text, uuid);
DROP FUNCTION cf_mail_key(text);
DELETE FROM sync_run WHERE source = 'service' OR trigger IN ('service', 'inspect');
UPDATE member_source SET kind = 'none', enabled = false WHERE kind = 'service';
ALTER TABLE sync_run DROP COLUMN account_id, DROP CONSTRAINT sync_run_source_check,
  DROP CONSTRAINT sync_run_trigger_check,
  ADD CONSTRAINT sync_run_source_check CHECK (source IN ('csv', 'easyverein')),
  ADD CONSTRAINT sync_run_trigger_check CHECK (trigger IN ('schedule', 'manual'));
ALTER TABLE member_source DROP CONSTRAINT member_source_kind_check,
  ADD CONSTRAINT member_source_kind_check CHECK (kind IN ('none', 'csv', 'easyverein'));
""")
