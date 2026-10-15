"""Mitgliederquelle (SPEC.md § 8.2, F-MEM-05, F-ADM-03/04, SPEC-v2 § 7): Abgleich mit easyVerein oder CSV-Import.

- member.external_id: ID der Person in der Quelle (easyVerein-ID bzw. CSV-Spalte), eindeutig. deactivated_at: Austritt
  erkannt (Grundlage der Anonymisierung nach 30 Tagen, § 10.4). idp_email/idp_locked: Stand in Zitadel nach der
  Provisionierung, damit jeder Lauf nur Unterschiede schickt.
- member.email ist nur noch die Zustelladresse (die Adresse mit der höchsten Priorität) und weder Pflicht noch
  eindeutig: Familien teilen sich Adressen, manche Mitglieder haben keine. Grundlage der Login-Zuordnung ist
  member_email (alle Adressen der Quelle mit Priorität); vorhandene Adressen werden als `manual` übernommen.
- member_source (genau eine Zeile): gewählte Quelle (`none`, `csv`, `easyverein`), Konfiguration, easyVerein-Token
  verschlüsselt (Fernet mit CF_SECRET_KEY wie ical_token). Das Token liegt in der Datenbank statt in deploy/.env, weil
  der Worker es regelmäßig erneuert und das alte danach sofort ungültig ist.
- sync_run: Probeläufe und Abgleiche mit Bericht. Die API legt Läufe an, der Worker führt sie aus (er braucht
  BYPASSRLS für Sitzungen, Push-Abos und iCal-Tokens).
- sync_conflict, identity_override: Konflikte (doppelte oder fehlende Adresse, abgelehnte Anmeldungen) und die manuelle
  Zuordnung einer Zitadel-Identität zu einem Mitglied (F-ADM-04).

Nichts davon geht an Geräte. member_source, sync_run, sync_conflict und identity_override lesen und schreiben (als
cf_api) nur Vereins-Admins. member_email (auch private und dienstliche Adressen) liest die Person selbst und
Vereins-Admins; schreiben darf nur der Worker. Die Login-Zuordnung läuft ohne Mitglieds-Kontext und geht deshalb über
cf_match_member (SECURITY DEFINER, Adresse bzw. Identität → Mitglied), abgelehnte Anmeldungen hält
cf_note_login_rejection fest.

Revision ID: 0024
"""

from alembic import op

revision = "0024"
down_revision = "0020"

SCHEMA = """
ALTER TABLE member DROP CONSTRAINT member_email_key;
ALTER TABLE member ALTER COLUMN email DROP NOT NULL;
ALTER TABLE member
  ADD COLUMN external_id text UNIQUE CHECK (length(external_id) BETWEEN 1 AND 100),
  ADD COLUMN deactivated_at timestamptz,
  ADD COLUMN idp_email text,
  ADD COLUMN idp_locked boolean NOT NULL DEFAULT false;

CREATE TABLE member_email (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  email_normalized text NOT NULL CHECK (length(email_normalized) <= 320),
  source text NOT NULL CHECK (source IN ('primary', 'company', 'company_invoice', 'private', 'workspace', 'other',
                                         'manual')),
  priority smallint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, email_normalized)
);
CREATE INDEX ON member_email (email_normalized);

INSERT INTO member_email (id, member_id, email_normalized, source, priority)
SELECT gen_random_uuid(), id, lower(btrim(email)), 'manual', 1 FROM member WHERE email IS NOT NULL;

CREATE TABLE member_source (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  kind text NOT NULL DEFAULT 'none' CHECK (kind IN ('none', 'csv', 'easyverein')),
  -- stündlicher Abgleich an (nur easyverein); erst nach einem Probelauf mit der aktuellen Konfiguration
  enabled boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}',
  config_changed_at timestamptz NOT NULL DEFAULT now(),
  secret_enc text,
  secret_set_at timestamptz,
  secret_refreshed_at timestamptz,
  updated_by uuid REFERENCES member(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO member_source (id) VALUES (1);

CREATE TABLE sync_run (
  id uuid PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('csv', 'easyverein')),
  dry_run boolean NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  requested_by uuid REFERENCES member(id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ok', 'aborted', 'failed')),
  -- CSV-Inhalt (nur bis zur Übernahme, der Worker leert ihn nach 7 Tagen) und sein Hash: übernommen wird nur, was
  -- vorher als Probelauf lief
  input text,
  input_hash text,
  -- bestätigte Zahl der Deaktivierungen: hebt den Löschschutz für genau diesen Lauf auf
  confirm_deactivations integer,
  stats jsonb NOT NULL DEFAULT '{}',
  report jsonb NOT NULL DEFAULT '{}',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX ON sync_run (created_at);
CREATE INDEX sync_run_queued ON sync_run (created_at) WHERE status = 'queued';

CREATE TABLE sync_conflict (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('duplicate_email', 'no_email', 'ambiguous_match', 'admin_missing',
                                     'login_rejected', 'provisioning')),
  -- fachlicher Schlüssel (Adresse, Mitglieds-ID, Zitadel-sub): ein Konflikt je Ursache, auch über viele Läufe
  key text NOT NULL,
  member_ids uuid[] NOT NULL DEFAULT '{}',
  email text,
  zitadel_sub text,
  detail text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES member(id),
  resolution text,
  UNIQUE (kind, key)
);

CREATE TABLE identity_override (
  zitadel_sub text PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  by_admin uuid NOT NULL REFERENCES member(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
"""

FUNCTIONS = """
-- Login-Zuordnung (F-AUTH-02): bekannte Identität oder manuelle Zuordnung, sonst alle Mitglieder mit dieser Adresse.
-- SECURITY DEFINER, weil member_email und identity_override für cf_api nicht offen lesbar sind.
CREATE FUNCTION cf_match_member(p_sub text, p_email text) RETURNS TABLE (id uuid, status text, zitadel_sub text,
                                                                  by_email boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  WITH by_sub AS (
    SELECT m.id, m.status, m.zitadel_sub, false FROM member m WHERE m.zitadel_sub = p_sub
    UNION SELECT m.id, m.status, m.zitadel_sub, false FROM identity_override o JOIN member m ON m.id = o.member_id
          WHERE o.zitadel_sub = p_sub)
  SELECT * FROM by_sub
  UNION ALL
  SELECT DISTINCT m.id, m.status, m.zitadel_sub, true FROM member_email e JOIN member m ON m.id = e.member_id
  WHERE e.email_normalized = p_email AND NOT EXISTS (SELECT 1 FROM by_sub)
$$;

-- Abgelehnte Anmeldung festhalten (F-ADM-04: „abgelehnte Anmeldungen der letzten 30 Tage“). Die Login-Zuordnung
-- läuft ohne Mitglieds-Kontext, sync_conflict ist sonst nur für Vereins-Admins schreibbar.
CREATE FUNCTION cf_note_login_rejection(p_sub text, p_email text, p_reason text, p_members uuid[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  INSERT INTO sync_conflict (id, kind, key, member_ids, email, zitadel_sub, detail)
  VALUES (gen_random_uuid(), 'login_rejected', p_sub, coalesce(p_members, '{}'), left(p_email, 320), p_sub,
          left(p_reason, 200))
  ON CONFLICT (kind, key) DO UPDATE SET
    member_ids = excluded.member_ids, email = excluded.email, detail = excluded.detail, last_seen_at = now(),
    resolved_at = NULL, resolved_by = NULL, resolution = NULL
$$;
"""

ADMIN_TABLES = ["member_source", "sync_run", "sync_conflict"]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table in ADMIN_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING (cf_is_club_admin())")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (cf_is_club_admin())")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING (cf_is_club_admin())"
                   " WITH CHECK (cf_is_club_admin())")
    op.execute("ALTER TABLE member_email ENABLE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY member_email_select ON member_email FOR SELECT TO cf_api"
               " USING (member_id = cf_member() OR cf_is_club_admin())")
    op.execute("ALTER TABLE identity_override ENABLE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY identity_override_select ON identity_override FOR SELECT TO cf_api"
               " USING (cf_is_club_admin())")
    op.execute("CREATE POLICY identity_override_insert ON identity_override FOR INSERT TO cf_api"
               " WITH CHECK (cf_is_club_admin())")
    op.execute("CREATE POLICY identity_override_update ON identity_override FOR UPDATE TO cf_api"
               " USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin())")
    op.execute("CREATE POLICY identity_override_delete ON identity_override FOR DELETE TO cf_api"
               " USING (cf_is_club_admin())")


def downgrade() -> None:
    # Scheitert, wenn inzwischen Mitglieder ohne oder mit geteilter Adresse existieren (vorher bereinigen)
    op.execute("""
DROP FUNCTION cf_note_login_rejection(text, text, text, uuid[]);
DROP FUNCTION cf_match_member(text, text);
DROP TABLE identity_override, sync_conflict, sync_run, member_source, member_email;
ALTER TABLE member DROP COLUMN idp_locked, DROP COLUMN idp_email, DROP COLUMN deactivated_at, DROP COLUMN external_id;
ALTER TABLE member ALTER COLUMN email SET NOT NULL;
ALTER TABLE member ADD CONSTRAINT member_email_key UNIQUE (email);
""")
