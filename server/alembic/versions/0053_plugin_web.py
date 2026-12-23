"""Plugin-System, Web-Pakete und Zustimmung (ADR 0004, Schnittstellen § 2): Dateien der Fassungen, Zustimmungen,
Plugin-Sitzungen, Einmal-Code für die Übergabe an den Browser.

- `plugin_file` hängt an der Fassung. Ausgeliefert wird ohne Anmeldung über `cf_plugin_file`, nur für eingeschaltete
  Plugins und nur aus der aktiven oder vorherigen Fassung.
- `plugin_consent`: eigene Zeilen liest und schreibt die Person selbst. `scope = 'identity'` ist die Weitergabe der
  Kennung, sonst das Recht. Dienste und Worker fragen über `cf_plugin_consent`. Eine für den Hintergrund läuft
  immer ab.
- `plugin_session` (Plugin-Seite im System-Browser): Gespeichert ist nur der Hash. `cf_plugin_session` findet sie ohne
  Mitglieds-Kontext und nur, solange Person und Plugin noch dürfen; Sperren wirkt so beim nächsten Aufruf.
- `cf_my_plugins`: für Profil › Plugins. Auch abgeschaltete, solange dort noch etwas über die Person liegt: Widerrufen
  muss immer gehen.
- `cf_plugin()` liest den Kontext `app.plugin_id` (neben `cf_member()`), gesetzt von `session.plugin_tx`.
- `domain_event.via_plugin_id` ohne Fremdschlüssel: Das Ereignis bleibt, wenn das Plugin geht.
- Alles mit `plugin_id` hängt mit ON DELETE CASCADE direkt an `plugin`, damit `cf_plugin_remove` es findet.

Revision ID: 0053
"""

from alembic import op

revision = "0053"
down_revision = "0052"

SCHEMA = """
CREATE TABLE plugin_file (
  version_id uuid NOT NULL REFERENCES plugin_version(id) ON DELETE CASCADE,
  path text NOT NULL CHECK (path ~ '^[A-Za-z0-9._/-]{1,200}$'),
  content bytea NOT NULL CHECK (octet_length(content) <= 10485760),
  sha256 text NOT NULL,
  mime text NOT NULL,
  PRIMARY KEY (version_id, path)
);

CREATE TABLE plugin_consent (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  kind text NOT NULL CHECK (kind IN ('identity', 'act')),
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 80),
  background boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, member_id, kind, scope),
  CHECK ((kind = 'act') = (scope LIKE 'act:%')),
  CHECK (NOT background OR expires_at IS NOT NULL)
);
CREATE INDEX ON plugin_consent (member_id);

CREATE TABLE plugin_session (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  page text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX ON plugin_session (plugin_id);
CREATE INDEX ON plugin_session (member_id);

ALTER TABLE login_ticket
  DROP CONSTRAINT login_ticket_kind_check,
  ADD CONSTRAINT login_ticket_kind_check CHECK (kind IN ('email', 'grant', 'link', 'plugin')),
  ADD COLUMN plugin_id uuid REFERENCES plugin(id) ON DELETE CASCADE,
  ADD COLUMN page text,
  ADD CONSTRAINT login_ticket_plugin_check CHECK ((kind = 'plugin') = (plugin_id IS NOT NULL));
CREATE INDEX ON login_ticket (plugin_id) WHERE plugin_id IS NOT NULL;

ALTER TABLE domain_event ADD COLUMN via_plugin_id uuid;
"""

FUNCTIONS = """
CREATE FUNCTION cf_plugin() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.plugin_id', true), '')::uuid $$;

-- Datei eines Pakets für jeden Aufrufer; `connect_hosts` und `proxied` nennt das Manifest genau dieser Fassung
CREATE FUNCTION cf_plugin_file(p_slug text, p_version text, p_path text)
RETURNS TABLE (content bytea, mime text, connect_hosts text[], proxied boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT f.content, f.mime,
         ARRAY(SELECT jsonb_array_elements_text(coalesce(v.manifest->'connect_hosts', '[]'))),
         coalesce(v.manifest->'service'->>'mode' = 'proxied', false)
  FROM plugin p JOIN plugin_version v ON v.id IN (p.active_version, p.previous_version)
  JOIN plugin_file f ON f.version_id = v.id
  WHERE p.slug = p_slug AND p.status = 'enabled' AND p.active_version IS NOT NULL AND v.version = p_version
    AND f.path = p_path
$$;

CREATE FUNCTION cf_plugin_session(p_hash text) RETURNS TABLE (plugin_id uuid, slug text, member_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.plugin_id, p.slug, s.member_id
  FROM plugin_session s JOIN plugin p ON p.id = s.plugin_id JOIN member m ON m.id = s.member_id
  WHERE s.token_hash = p_hash AND s.revoked_at IS NULL AND s.expires_at > now()
    AND p.status = 'enabled' AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
$$;

-- Gültige Zustimmung; mit p_background nur eine, die auch ohne offene Seite gilt. Bei einer App-Sperre (0021) und
-- in der Bedenkzeit nach dem Löschen des App-Kontos (0050) ruht sie: Die Zeile bleibt für den Fall, dass die Person
-- zurückkommt.
CREATE FUNCTION cf_plugin_consent(p_plugin uuid, p_member uuid, p_scope text, p_background boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM plugin_consent WHERE plugin_id = p_plugin AND member_id = p_member AND scope = p_scope
                 AND (background OR NOT p_background) AND (expires_at IS NULL OR expires_at > now()))
    AND EXISTS (SELECT 1 FROM member WHERE id = p_member AND app_blocked_at IS NULL AND app_deletion_at IS NULL)
$$;

-- Plugins aus Sicht der handelnden Person: eingeschaltete, dazu abgeschaltete, die noch etwas über sie wissen
CREATE FUNCTION cf_my_plugins() RETURNS TABLE (id uuid, slug text, status text, scopes text[], version_id uuid,
                                              manifest jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.id, p.slug, p.status, p.scopes, v.id, v.manifest
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version
  WHERE cf_member() IS NOT NULL AND p.status <> 'removing'
    AND (p.status = 'enabled'
         OR EXISTS (SELECT 1 FROM plugin_consent c WHERE c.plugin_id = p.id AND c.member_id = cf_member())
         OR EXISTS (SELECT 1 FROM plugin_subject s WHERE s.plugin_id = p.id AND s.member_id = cf_member()))
  ORDER BY p.slug
$$;

-- Abschalten eines Plugins und jedes Ende einer App-Sitzung (Abmelden, Verwaltung, Austritt) beenden die
-- Plugin-Sitzungen und offenen Einmal-Codes. Als Trigger, weil beides unter RLS nur die Person selbst sähe. Welche
-- App-Sitzung den Browser geöffnet hat, steht nirgends; im Zweifel enden alle der Person.
CREATE FUNCTION cf_trg_end_plugin_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_plugin uuid; v_member uuid;
BEGIN
  IF TG_TABLE_NAME = 'plugin' THEN v_plugin := NEW.id; ELSE v_member := NEW.member_id; END IF;
  UPDATE plugin_session SET revoked_at = now()
  WHERE revoked_at IS NULL AND (plugin_id = v_plugin OR member_id = v_member);
  DELETE FROM login_ticket WHERE kind = 'plugin' AND (plugin_id = v_plugin OR member_id = v_member);
  RETURN NULL;
END
$$;
CREATE TRIGGER plugin_end_sessions AFTER UPDATE OF status ON plugin
  FOR EACH ROW WHEN (OLD.status = 'enabled' AND NEW.status <> 'enabled') EXECUTE FUNCTION cf_trg_end_plugin_sessions();
CREATE TRIGGER session_end_plugin_sessions AFTER UPDATE OF revoked_at ON session
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION cf_trg_end_plugin_sessions();
"""

# Funktion → wer sie außer dem Eigentümer ausführt
EXECUTE = {
    "cf_plugin_file(text, text, text)": "cf_api",
    "cf_plugin_session(text)": "cf_api",
    "cf_plugin_consent(uuid, uuid, text, boolean)": "cf_api, cf_worker",
    "cf_my_plugins()": "cf_api",
}
OWN = ("plugin_consent", "plugin_session")


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for fn, roles in EXECUTE.items():
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO {roles}")
    op.execute("REVOKE ALL ON FUNCTION cf_trg_end_plugin_sessions() FROM PUBLIC, cf_api, cf_worker")
    for t in ("plugin_file", *OWN):
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"REVOKE ALL ON {t} FROM cf_powersync")
    op.execute("CREATE POLICY plugin_file_admin ON plugin_file TO cf_api USING (cf_is_club_admin()) "
               "WITH CHECK (cf_is_club_admin())")
    for t in OWN:
        op.execute(f"CREATE POLICY {t}_own ON {t} TO cf_api USING (member_id = cf_member()) "
                   "WITH CHECK (member_id = cf_member())")


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_trg_end_plugin_sessions() CASCADE")
    op.execute(f"DROP FUNCTION {', '.join(EXECUTE)}, cf_plugin()")
    op.execute("ALTER TABLE domain_event DROP COLUMN via_plugin_id")
    op.execute("DELETE FROM login_ticket WHERE kind = 'plugin'")
    op.execute("""ALTER TABLE login_ticket DROP CONSTRAINT login_ticket_plugin_check, DROP COLUMN plugin_id,
                    DROP COLUMN page, DROP CONSTRAINT login_ticket_kind_check,
                    ADD CONSTRAINT login_ticket_kind_check CHECK (kind IN ('email', 'grant', 'link'))""")
    op.execute("DROP TABLE plugin_session, plugin_consent, plugin_file")
