"""Plugin-System, Registrierung (ADR 0004, Schnittstellen § 2): installierte Plugins, ihre Fassungen und Zuordnungen.

- `service_namespace` bindet jeden Namespace an genau ein Dienstkonto. Bisher überschrieben sich zwei Konten mit
  demselben Recht gegenseitig. Vorhandene Namespaces bekommt das Konto, das zuletzt schrieb; gab es mehrere, steht das
  im Audit-Log (`integration.namespace.bound`). `cf_integration_may_write` verlangt jetzt Recht und Bindung, belegt
  wird ein freier Namespace nur über `cf_integration_namespace(…, true)`.
- `plugin.scopes` und `connect_hosts` sind das Erteilte. Was davon wirkt, hängt am Manifest der aktiven Fassung
  (`plugins/changes.py`); `service_account.scopes` trägt das Wirksame.
- `plugin.previous_version`: Nach dem Zurückrollen ließe sich die vorherige Fassung sonst nicht mehr erkennen.
- `plugin_role.club_role` ist die ID der Vereinsrolle: Ein Name verlöre beim Umbenennen seine Zuordnung, und eine neue
  Rolle desselben Namens erbte sie.
- `plugin_subject`: zwei zufällige Kennungen je Person und Plugin. Ohne Policy, gelesen nur über `cf_plugin_subject`
  (eine Kennung je Aufruf) und `cf_plugin_member`. Nie für Plugins ohne Identität und nie neu für Anonymisierte.
- Lesen: Die Tabellen sieht nur ein Vereins-Admin. Mitglieder, Dienste und Aufrufe ohne Kontext lesen über die
  DEFINER-Funktionen, die keine Geheimnisse und nur eingeschaltete Plugins liefern.
- Entfernen (`cf_plugin_remove`): löscht alles, was mit ON DELETE CASCADE an `plugin` hängt, also auch die Tabellen
  späterer Migrationen; Termine und Neuigkeiten des Plugins (SET NULL) bleiben. `slug` wird leer und der Namespace
  frei. Konto und Abo bleiben, bis `PluginUninstalled` zugestellt ist (der Worker löscht sie dann).

Revision ID: 0052
"""

from alembic import op

revision = "0052"
down_revision = "0050"

SCHEMA = """
CREATE TABLE service_namespace (
  namespace text PRIMARY KEY CHECK (namespace ~ '^[a-z][a-z0-9-]{1,39}$'),
  account_id uuid REFERENCES service_account(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON service_namespace (account_id);

CREATE TABLE plugin (
  id uuid PRIMARY KEY,
  slug text UNIQUE REFERENCES service_namespace(namespace),
  account_id uuid NOT NULL UNIQUE REFERENCES service_account(id),
  status text NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled', 'removing')),
  active_version uuid,
  previous_version uuid,
  pending_version uuid,
  scopes text[] NOT NULL DEFAULT '{}',
  scopes_ever text[] NOT NULL DEFAULT '{}',
  connect_hosts text[] NOT NULL DEFAULT '{}',
  service_url text CHECK (length(service_url) <= 500),
  public boolean NOT NULL DEFAULT false,
  installed_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'removing') = (slug IS NULL)),
  CHECK (scopes <@ scopes_ever)
);

CREATE TABLE plugin_version (
  id uuid PRIMARY KEY,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  version text NOT NULL,
  manifest jsonb NOT NULL,
  sha256 text NOT NULL,
  uploaded_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plugin_id, version),
  UNIQUE (plugin_id, id)
);
-- Nur eigene Fassungen: Der Schlüssel enthält das Plugin, geleert wird beim Löschen nur der Verweis
ALTER TABLE plugin
  ADD FOREIGN KEY (id, active_version) REFERENCES plugin_version (plugin_id, id) ON DELETE SET NULL (active_version),
  ADD FOREIGN KEY (id, previous_version) REFERENCES plugin_version (plugin_id, id)
    ON DELETE SET NULL (previous_version),
  ADD FOREIGN KEY (id, pending_version) REFERENCES plugin_version (plugin_id, id) ON DELETE SET NULL (pending_version);

CREATE TABLE plugin_role (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  role text NOT NULL,
  club_role uuid REFERENCES club_role(id) ON DELETE CASCADE,
  member_id uuid REFERENCES member(id),
  CHECK ((club_role IS NULL) <> (member_id IS NULL)),
  UNIQUE NULLS NOT DISTINCT (plugin_id, role, club_role, member_id)
);
CREATE INDEX ON plugin_role (club_role);
CREATE INDEX ON plugin_role (member_id);

CREATE TABLE plugin_group (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  rudel_id uuid NOT NULL REFERENCES rudel(id) ON DELETE CASCADE,
  PRIMARY KEY (plugin_id, rudel_id)
);
CREATE INDEX ON plugin_group (rudel_id);

CREATE TABLE plugin_setting (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  key text NOT NULL,
  value jsonb,
  secret_enc text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, key),
  CHECK ((value IS NULL) <> (secret_enc IS NULL))
);

CREATE TABLE plugin_subject (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  subject uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  stats_subject uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, member_id)
);
CREATE INDEX ON plugin_subject (member_id);
"""

ADMIN_TABLES = ["service_namespace", "plugin", "plugin_version", "plugin_role", "plugin_group", "plugin_setting"]

BIND = """
-- Wer hat je Namespace geschrieben? Zeilen nennen nur das letzte Konto, das Audit-Log auch überschriebene. Die Zeit aus
-- dem Audit-Log geht vor: `updated_at` ändern auch Trigger des Besitzers.
CREATE TEMPORARY TABLE ns_writer ON COMMIT DROP AS
SELECT w.namespace, a.id AS account_id, max(w.logged) AS logged, max(w.changed) AS changed
FROM (
  SELECT namespace, account_id, NULL::timestamptz AS logged, updated_at AS changed FROM extension_record
  UNION ALL
  SELECT after->>'namespace', (after->>'account_id')::uuid, at, NULL FROM audit_log
  WHERE action = 'integration.ext.put' AND after->>'namespace' IN (SELECT namespace FROM extension_record)
) w JOIN service_account a ON a.id = w.account_id
GROUP BY w.namespace, a.id;

INSERT INTO service_namespace (namespace, account_id)
SELECT n.namespace, (SELECT w.account_id FROM ns_writer w WHERE w.namespace = n.namespace
                     ORDER BY w.logged DESC NULLS LAST, w.changed DESC NULLS LAST, w.account_id LIMIT 1)
FROM (SELECT DISTINCT namespace FROM extension_record) n;

INSERT INTO audit_log (id, action, target_type, target_id, after, note)
SELECT gen_random_uuid(), 'integration.namespace.bound', 'service_account', s.account_id,
       jsonb_build_object('namespace', s.namespace, 'account_id', s.account_id, 'other_accounts',
         (SELECT jsonb_agg(w.account_id ORDER BY w.account_id) FROM ns_writer w
          WHERE w.namespace = s.namespace AND w.account_id <> s.account_id)),
       s.namespace
FROM service_namespace s
WHERE (SELECT count(*) FROM ns_writer w WHERE w.namespace = s.namespace) > 1;
"""

MAY_WRITE = """
CREATE OR REPLACE FUNCTION cf_integration_may_write(ns text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM service_account WHERE id = cf_integration() AND disabled_at IS NULL
                 AND ('ext:write:' || ns) = ANY (scopes)){bound}
$$;
"""
BOUND = "\n    AND EXISTS (SELECT 1 FROM service_namespace WHERE namespace = ns AND account_id = cf_integration())"

FUNCTIONS = """
-- Wem gehört der Namespace aus Sicht des Dienstkontos: 'own', 'taken' oder 'free'. Mit p_claim belegt es einen freien,
-- wenn sein Recht ihn nennt. Ein Namespace ohne Konto (gelöscht) gilt als frei, außer ein Plugin trägt ihn.
CREATE FUNCTION cf_integration_namespace(p_ns text, p_claim boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_owner uuid;
BEGIN
  IF p_claim AND EXISTS (SELECT 1 FROM service_account WHERE id = cf_integration() AND disabled_at IS NULL
                         AND ('ext:write:' || p_ns) = ANY (scopes)) THEN
    INSERT INTO service_namespace AS s (namespace, account_id) VALUES (p_ns, cf_integration())
    ON CONFLICT (namespace) DO UPDATE SET account_id = excluded.account_id
      WHERE s.account_id IS NULL AND NOT EXISTS (SELECT 1 FROM plugin p WHERE p.slug = p_ns);
  END IF;
  SELECT account_id INTO v_owner FROM service_namespace WHERE namespace = p_ns;
  RETURN CASE WHEN v_owner IS NULL THEN 'free' WHEN v_owner = cf_integration() THEN 'own' ELSE 'taken' END;
END
$$;

-- Eingeschaltete Plugins mit ihrer aktiven Fassung, ohne Geheimnisse; für jeden Kontext (Mitglied, Dienst, keiner)
CREATE FUNCTION cf_plugins(p_slug text, p_account uuid)
RETURNS TABLE (id uuid, slug text, status text, account_id uuid, scopes text[], connect_hosts text[], service_url text,
               public boolean, version_id uuid, version text, manifest jsonb, group_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.id, p.slug, p.status, p.account_id, p.scopes, p.connect_hosts, p.service_url, p.public, v.id, v.version,
         v.manifest,
         ARRAY(SELECT g.rudel_id FROM plugin_group g JOIN rudel r ON r.id = g.rudel_id
               WHERE g.plugin_id = p.id AND r.visibility <> 'private' AND r.archived_at IS NULL ORDER BY g.rudel_id)
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version
  WHERE p.status = 'enabled' AND (p_slug IS NULL OR p.slug = p_slug) AND (p_account IS NULL OR p.account_id = p_account)
  ORDER BY p.slug
$$;

-- Kurznamen abgeschalteter Plugins: Ihre Karten liegen noch auf den Geräten, die App blendet sie damit aus. Ein
-- gewöhnliches Dienstkonto steht nie darin.
CREATE FUNCTION cf_plugins_off() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT ARRAY(SELECT slug FROM plugin WHERE status = 'disabled' ORDER BY slug)
$$;

-- Kennung einer Person für ein Plugin, beim ersten Mal angelegt. Immer nur eine der beiden je Aufruf. NULL, wenn das
-- Plugin abgeschaltet ist oder niemanden kennt (auch nach einem Wechsel auf `identity: none`, wenn noch Zeilen da
-- sind) oder wenn die Person anonymisiert ist und noch keine hat.
CREATE FUNCTION cf_plugin_subject(p_plugin uuid, p_member uuid, p_stats boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM plugin p JOIN plugin_version v ON v.id = p.active_version
                 WHERE p.id = p_plugin AND p.status = 'enabled'
                   AND coalesce(v.manifest->>'identity', 'required') <> 'none') THEN
    RETURN NULL;
  END IF;
  SELECT CASE WHEN p_stats THEN stats_subject ELSE subject END INTO v_id FROM plugin_subject
  WHERE plugin_id = p_plugin AND member_id = p_member;
  IF NOT FOUND THEN
    INSERT INTO plugin_subject (plugin_id, member_id)
    SELECT p_plugin, m.id FROM member m WHERE m.id = p_member AND m.anonymized_at IS NULL
    ON CONFLICT DO NOTHING;
    SELECT CASE WHEN p_stats THEN stats_subject ELSE subject END INTO v_id FROM plugin_subject
    WHERE plugin_id = p_plugin AND member_id = p_member;
  END IF;
  RETURN v_id;
END
$$;

-- Person hinter einer Kennung. Die Statistik-Kennung findet bewusst niemanden, Anonymisierte auch nicht.
CREATE FUNCTION cf_plugin_member(p_plugin uuid, p_subject uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.member_id FROM plugin_subject s JOIN member m ON m.id = s.member_id
  WHERE s.plugin_id = p_plugin AND s.subject = p_subject AND m.anonymized_at IS NULL
$$;

-- Rollen einer Person im Plugin: zugeordnete, soweit das aktive Manifest sie nennt, dazu `club_admin`. Leer für
-- Ausgetretene, App-Gesperrte und gelöschte App-Konten.
CREATE FUNCTION cf_plugin_member_roles(p_plugin uuid, p_member uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT ARRAY(
    SELECT x.role FROM member m, plugin p JOIN plugin_version v ON v.id = p.active_version, LATERAL (
      SELECT 'club_admin' AS role WHERE m.is_club_admin
      UNION
      SELECT r.role FROM plugin_role r
      WHERE r.plugin_id = p.id AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(coalesce(v.manifest->'roles', '[]')) d WHERE d->>'id' = r.role)
        AND (r.member_id = m.id
             OR EXISTS (SELECT 1 FROM member_role mr WHERE mr.club_role_id = r.club_role AND mr.member_id = m.id))
    ) x
    WHERE m.id = p_member AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
      AND p.id = p_plugin AND p.status = 'enabled'
    ORDER BY x.role)
$$;

-- Einstellungen, die das Manifest für das Web-Paket freigibt (`page`); Geheimnisse nie
CREATE FUNCTION cf_plugin_page_settings(p_plugin uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(jsonb_object_agg(s.key, s.value), '{}') FROM plugin p
  JOIN plugin_version v ON v.id = p.active_version
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(v.manifest->'settings', '[]')) d
  JOIN plugin_setting s ON s.plugin_id = p.id AND s.key = d->>'key' AND s.value IS NOT NULL
  WHERE p.id = p_plugin AND p.status = 'enabled' AND d->>'page' = 'true' AND d->>'type' <> 'secret'
$$;

-- Was der Dienst über sein eigenes Plugin erfährt (GET /integration/plugin): Einstellungen (Geheimnisse noch
-- verschlüsselt), Personen je Rolle, freigegebene Gruppen, Ablauf des benutzten Tokens. Nur im Kontext des Kontos.
CREATE FUNCTION cf_plugin_service(p_token uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT jsonb_build_object(
    'settings', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', s.key, 'value', s.value,
                                                              'secret_enc', s.secret_enc) ORDER BY s.key), '[]')
                 FROM plugin_setting s WHERE s.plugin_id = p.id),
    'roles', (SELECT coalesce(jsonb_agg(jsonb_build_object('role', x.role, 'member_id', m.id)
                                        ORDER BY x.role, m.id), '[]')
              FROM member m CROSS JOIN LATERAL unnest(cf_plugin_member_roles(p.id, m.id)) x(role)
              WHERE m.listed AND (m.is_club_admin
                OR EXISTS (SELECT 1 FROM plugin_role r WHERE r.plugin_id = p.id AND (r.member_id = m.id
                     OR EXISTS (SELECT 1 FROM member_role mr
                                WHERE mr.club_role_id = r.club_role AND mr.member_id = m.id))))),
    'groups', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) ORDER BY r.name, r.id), '[]')
               FROM plugin_group g JOIN rudel r ON r.id = g.rudel_id
               WHERE g.plugin_id = p.id AND r.visibility <> 'private' AND r.archived_at IS NULL),
    'token_expires_at', (SELECT t.expires_at FROM service_token t WHERE t.id = p_token AND t.account_id = p.account_id))
  FROM plugin p WHERE p.account_id = cf_integration() AND p.status = 'enabled'
$$;

-- Nicht private Gruppen für `groups:read`
CREATE FUNCTION cf_integration_groups() RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT r.id, r.name FROM rudel r
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'groups:read' = ANY (a.scopes)
  WHERE r.visibility <> 'private' AND r.archived_at IS NULL AND (a.rudel_id IS NULL OR r.id = a.rudel_id)
  ORDER BY r.name, r.id
$$;

-- Entfernen (Vereins-Admin). Welche Tabellen Daten des Plugins tragen, sagt der Katalog: die mit ON DELETE CASCADE
CREATE FUNCTION cf_plugin_remove(p_plugin uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_slug text; v_account uuid; c record;
BEGIN
  IF NOT cf_is_club_admin() THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT slug, account_id INTO v_slug, v_account FROM plugin WHERE id = p_plugin AND status <> 'removing' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE plugin SET status = 'removing', slug = NULL, scopes = '{}', connect_hosts = '{}', public = false,
    updated_at = now() WHERE id = p_plugin;
  FOR c IN SELECT k.conrelid::regclass AS tab, a.attname AS col FROM pg_constraint k
           JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
           WHERE k.confrelid = 'public.plugin'::regclass AND k.contype = 'f' AND k.confdeltype = 'c'
  LOOP
    EXECUTE format('DELETE FROM %s WHERE %I = $1', c.tab, c.col) USING p_plugin;
  END LOOP;
  UPDATE extension_record SET data = '{}', deleted_at = coalesce(deleted_at, now()), updated_at = now()
  WHERE namespace = v_slug;
  DELETE FROM service_namespace WHERE namespace = v_slug;
  UPDATE service_token SET revoked_at = now() WHERE account_id = v_account AND revoked_at IS NULL;
  UPDATE webhook_delivery SET status = 'cancelled', reason = 'uninstalled', updated_at = now()
  WHERE account_id = v_account AND status = 'pending';
  UPDATE service_account SET scopes = '{}', disabled_at = coalesce(disabled_at, now()), updated_at = now()
  WHERE id = v_account;
END
$$;
"""

# Funktion → wer sie außer dem Eigentümer ausführt
EXECUTE = {
    "cf_integration_namespace(text, boolean)": "cf_api",
    "cf_plugins(text, uuid)": "cf_api, cf_worker",
    "cf_plugins_off()": "cf_api",
    "cf_plugin_subject(uuid, uuid, boolean)": "cf_api, cf_worker",
    "cf_plugin_member(uuid, uuid)": "cf_api, cf_worker",
    "cf_plugin_member_roles(uuid, uuid)": "cf_api, cf_worker",
    "cf_plugin_page_settings(uuid)": "cf_api",
    "cf_plugin_service(uuid)": "cf_api",
    "cf_integration_groups()": "cf_api",
    "cf_plugin_remove(uuid)": "cf_api",
}


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(BIND)
    op.execute(MAY_WRITE.format(bound=BOUND))
    op.execute(FUNCTIONS)
    for fn, roles in EXECUTE.items():
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO {roles}")
    for t in [*ADMIN_TABLES, "plugin_subject"]:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"REVOKE ALL ON {t} FROM cf_powersync")
    for t in ADMIN_TABLES:
        op.execute(f"CREATE POLICY {t}_admin ON {t} TO cf_api USING (cf_is_club_admin()) "
                   "WITH CHECK (cf_is_club_admin())")
    op.execute("REVOKE ALL ON plugin_subject FROM cf_api")


def downgrade() -> None:
    op.execute(MAY_WRITE.format(bound=""))
    op.execute(f"DROP FUNCTION {', '.join(EXECUTE)}")
    # Konten der Plugins bleiben als gewöhnliche Dienstkonten
    op.execute("ALTER TABLE plugin DROP COLUMN active_version, DROP COLUMN previous_version, "
               "DROP COLUMN pending_version")
    op.execute("DROP TABLE plugin_subject, plugin_setting, plugin_group, plugin_role, plugin_version, plugin, "
               "service_namespace")
