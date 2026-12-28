"""Google-Gruppen auf Gruppen abbilden (`clubforge/google_groups.py`), Standard aus.

- `google_groups_config`: eine Zeile mit dem Schlüssel des Dienstkontos (verschlüsselt) und dem Stand des Abgleichs.
- `google_group_map`: Adresse der Google-Gruppe → Gruppe, höchstens eine je Gruppe, mit Zahlen und Fehler des
  letzten Laufs. Keine Personen, auch keine Adressen der Google-Mitglieder. Beide Tabellen nur für Vereins-Admins,
  nicht im Sync.
- `rudel_membership.source = 'google'`: Nur solche Mitgliedschaften beendet der Abgleich.
- `cf_google_managed`: ob Google eine Gruppe gerade führt; dann lehnt der Server Austreten und Entfernen ab, weil der
  nächste Lauf es zurücknähme. `cf_google_unmap`: Zuordnung lösen. Beide als DEFINER, weil die API unter RLS die
  Mitglieder privater Gruppen nicht sieht.
- Der Worker ordnet Personen mit `cf_match_identity` zu wie die Anmeldung.

Revision ID: 0108
"""

from alembic import op

revision = "0108"
down_revision = "0107"


def upgrade() -> None:
    op.execute("""
ALTER TABLE rudel_membership DROP CONSTRAINT rudel_membership_source_check,
  ADD CONSTRAINT rudel_membership_source_check CHECK (source IN ('manual', 'auto', 'google'));

CREATE TABLE google_groups_config (
  id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  service_account_enc text,
  client_email text,
  next_at timestamptz,          -- NULL: beim nächsten Durchlauf
  last_started_at timestamptz,
  last_sync_at timestamptz,
  last_error_code text,
  last_error text,
  updated_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR service_account_enc IS NOT NULL)
);

CREATE TABLE google_group_map (
  id uuid PRIMARY KEY,
  google_email text NOT NULL CHECK (length(google_email) BETWEEN 3 AND 320),
  rudel_id uuid NOT NULL UNIQUE REFERENCES rudel(id) ON DELETE CASCADE,
  created_by uuid REFERENCES member(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ok', 'incomplete', 'held', 'error')),
  error_code text,
  error text,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  google_members integer NOT NULL DEFAULT 0,
  matched integer NOT NULL DEFAULT 0,
  unmatched integer NOT NULL DEFAULT 0,
  ambiguous integer NOT NULL DEFAULT 0,
  added integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0,
  kept_admins integer NOT NULL DEFAULT 0,
  held_count integer NOT NULL DEFAULT 0,
  held_key text,                -- Prüfsumme der Personen, die gehen würden: Bestätigt wird genau diese Menge
  approved_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON google_groups_config, google_group_map FROM cf_powersync;
ALTER TABLE google_groups_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE google_group_map ENABLE ROW LEVEL SECURITY;
CREATE POLICY google_groups_config_admin ON google_groups_config TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY google_group_map_admin ON google_group_map TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());

CREATE FUNCTION cf_google_managed(p_rudel uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM google_group_map g JOIN google_groups_config c ON c.enabled
                 WHERE g.rudel_id = p_rudel)
$$;

-- Zuordnung lösen. Ohne `p_remove` bleiben alle und gelten als von Hand aufgenommen; mit `p_remove` gehen die
-- aus Google (nicht Admins der Gruppe und nicht, wer über die Abteilung hineingehört). Liefert, wer gegangen ist.
CREATE FUNCTION cf_google_unmap(p_id uuid, p_remove boolean) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE target uuid;
BEGIN
  IF NOT cf_is_club_admin() THEN
    RETURN;
  END IF;
  DELETE FROM google_group_map WHERE id = p_id RETURNING rudel_id INTO target;
  UPDATE rudel_membership x SET source = 'auto', updated_at = now()
  FROM rudel g JOIN member_department d ON d.department_id = g.department_id
  WHERE x.rudel_id = target AND x.source = 'google' AND g.id = target AND g.kind = 'department_auto'
    AND d.member_id = x.member_id;
  IF p_remove THEN
    RETURN QUERY DELETE FROM rudel_membership x WHERE x.rudel_id = target AND x.source = 'google' AND x.role = 'member'
      RETURNING x.member_id;
  END IF;
  UPDATE rudel_membership SET source = 'manual', updated_at = now() WHERE rudel_id = target AND source = 'google';
END
$$;
REVOKE ALL ON FUNCTION cf_google_managed(uuid), cf_google_unmap(uuid, boolean) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_google_managed(uuid), cf_google_unmap(uuid, boolean) TO cf_api;
GRANT EXECUTE ON FUNCTION cf_match_identity(text, text, text, boolean) TO cf_worker;
""")


def downgrade() -> None:
    op.execute("""
REVOKE EXECUTE ON FUNCTION cf_match_identity(text, text, text, boolean) FROM cf_worker;
DROP FUNCTION cf_google_unmap(uuid, boolean);
DROP FUNCTION cf_google_managed(uuid);
DROP TABLE google_group_map;
DROP TABLE google_groups_config;
UPDATE rudel_membership SET source = 'manual' WHERE source = 'google';
ALTER TABLE rudel_membership DROP CONSTRAINT rudel_membership_source_check,
  ADD CONSTRAINT rudel_membership_source_check CHECK (source IN ('manual', 'auto'));
""")
