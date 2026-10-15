"""Admin-Bereich: Vereinskonfiguration als Daten, Logos, Neuindizierung (SPEC-plattform § 4.2/4.3, SPEC.md F-ADM).

- club_setting: Konfiguration des Vereins, eine Zeile je Schlüssel aus einem festen Katalog
  (server/clubforge/club_config.py, Typen in packages/core/src/club-config.ts): Begriffe, Marke, Module, Sportarten,
  Profilfelder, Info-Seiten, Menü-Links, Standardwerte für Termine und Benachrichtigungen, Synonyme der Suche. Geht an
  alle Mitglieder (Stream `club`), schreiben nur Vereins-Admins (Command und RLS). Fehlt ein Schlüssel, gilt der
  Startwert aus der Umgebung (ENV) bzw. der Code.
- club_asset: hochgeladene Logos und Favicon (≤ 512 KB) in der Datenbank statt im Dateisystem: Sie sind im Backup, die
  API braucht kein beschreibbares Volume und kein S3. Nicht im Sync; ausgeliefert über `/api/v1/branding/<sha256>`.
- cf_club_settings(): die Konfiguration ohne RLS-Kontext, für das Instanz-Manifest vor dem Login (es gibt davon nur
  Marke, Begriffe und Module heraus) und für Worker und Server-Texte. cf_club_asset() entsprechend für die Logos.
- cf_reindex_search(): Neuindizierung der Suchindizes (F-ADM-08); REINDEX darf nur der Eigentümer, deshalb SECURITY
  DEFINER mit eigener Prüfung auf Vereins-Admin.

Revision ID: 0023
"""

from alembic import op

revision = "0023"
down_revision = "0020"

SCHEMA = """
CREATE TABLE club_setting (
  id uuid PRIMARY KEY,
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z_]+(\\.[a-z_]+)*$'),
  value jsonb NOT NULL,
  updated_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE club_asset (
  id uuid PRIMARY KEY,
  sha256 text NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml',
                                                     'image/x-icon')),
  data bytea NOT NULL CHECK (octet_length(data) <= 524288),
  created_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
"""

FUNCTIONS = """
CREATE FUNCTION cf_club_settings() RETURNS TABLE (key text, value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT s.key, s.value FROM club_setting s $$;

CREATE FUNCTION cf_club_asset(sha text) RETURNS TABLE (content_type text, data bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT a.content_type, a.data FROM club_asset a WHERE a.sha256 = sha $$;

CREATE FUNCTION cf_reindex_search() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE ix text;
BEGIN
  IF NOT cf_is_club_admin() THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR ix IN SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '% USING paradedb %' LOOP
    EXECUTE format('REINDEX INDEX %I', ix);
  END LOOP;
END
$$;
REVOKE EXECUTE ON FUNCTION cf_reindex_search() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cf_reindex_search() TO cf_api;

-- Vereinsrollen anderer (F-ADM-02): member_role ist unter RLS nur für die eigene Person sichtbar und schreibbar
CREATE FUNCTION cf_admin_member_roles() RETURNS TABLE (member_id uuid, club_role_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT cf_is_club_admin() THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT r.member_id, r.club_role_id FROM member_role r;
END
$$;

CREATE FUNCTION cf_set_member_roles(m uuid, roles uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT cf_is_club_admin() THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM member_role WHERE member_id = m AND club_role_id <> ALL (roles);
  INSERT INTO member_role (id, member_id, club_role_id)
  SELECT md5('member_role/' || m || '/' || r)::uuid, m, r FROM unnest(roles) r
  ON CONFLICT (member_id, club_role_id) DO NOTHING;
END
$$;

CREATE FUNCTION cf_delete_club_role(r uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT cf_is_club_admin() THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM member_role WHERE club_role_id = r;
  DELETE FROM club_role WHERE id = r;
END
$$;
"""

ADMIN_TABLES = ["club_setting", "club_asset"]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table in ADMIN_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING (cf_member() IS NOT NULL)")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (cf_is_club_admin())")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING (cf_member() IS NOT NULL)"
                   " WITH CHECK (cf_is_club_admin())")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING (cf_is_club_admin())")
    op.execute("ALTER PUBLICATION powersync ADD TABLE club_setting")


def downgrade() -> None:
    op.execute("DROP TABLE club_asset")
    op.execute("DROP TABLE club_setting")  # entfernt sie auch aus der Publication
    op.execute("DROP FUNCTION cf_delete_club_role(uuid), cf_set_member_roles(uuid, uuid[]), cf_admin_member_roles(),"
               " cf_reindex_search(), cf_club_asset(text), cf_club_settings()")
