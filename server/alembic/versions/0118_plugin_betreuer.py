"""Plugins betreuen, ohne Vereins-Admin zu sein (`clubforge/plugins/admin.py`, docs/plugins/betrieb.md).

- Zwei Ziele in `access_grant`: `plugin_manage` (ein Plugin) und `plugins_manage` (alle, dazu neue hochladen). Nur
  Vereinsrollen und einzelne Personen, nie „Alle“ oder eine Gruppe: In Gruppen nehmen deren Admins Leute auf.
- Zusätzliche Policies neben denen der Vereins-Admins. Was allein ein Vereins-Admin entscheidet (Rechte, Ziele, wer es
  nutzt), halten Trigger fest, falls eine Prüfung in Python fehlt: `cf_trg_plugin_guard` und zwei weitere. Sie gelten
  nur für direktes Schreiben der API, nicht in DEFINER-Funktionen.
- `disabled_by_admin`: Was ein Vereins-Admin abschaltet, schaltet nur ein Vereins-Admin wieder ein. Wer bisher schon
  abgeschaltet hat, war Vereins-Admin.
- Der zweite Schritt gilt für sie wie für Vereins-Admins: Wer eine Fassung hochlädt, bringt Code in den Verein.

Revision ID: 0118
Revises: 0117
"""

from alembic import op

revision = "0118"
down_revision = "0117"
branch_labels = None
depends_on = None

TARGETS = "'plugin', 'app', 'app_role', 'personal:read', 'personal:write', 'personal:people', 'personal:publish'"

GRANTS = f"""
ALTER TABLE access_grant DROP CONSTRAINT access_grant_target_check, DROP CONSTRAINT access_grant_object_check,
  ADD CONSTRAINT access_grant_target_check CHECK (target IN ({TARGETS}, 'plugin_manage', 'plugins_manage')),
  ADD CONSTRAINT access_grant_object_check CHECK ((target IN ('plugin', 'plugin_manage')) = (plugin_id IS NOT NULL)
    AND (target = 'app') = (app_id IS NOT NULL) AND (target = 'app_role') = (app_role_id IS NOT NULL)),
  ADD CONSTRAINT access_grant_manage_check CHECK (target NOT IN ('plugin_manage', 'plugins_manage')
    OR subject_type IN ('club_role', 'member'));
"""

DISABLED = """
ALTER TABLE plugin ADD COLUMN disabled_by_admin boolean NOT NULL DEFAULT false;
UPDATE plugin SET disabled_by_admin = true WHERE status = 'disabled';
ALTER TABLE plugin ADD CONSTRAINT plugin_disabled_by_admin_check CHECK (NOT disabled_by_admin OR status <> 'enabled');
"""

FUNCTIONS = """
CREATE FUNCTION cf_manages_plugins() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT cf_may_use('plugins_manage', NULL, cf_member()) $$;

CREATE FUNCTION cf_manages_plugin(p_plugin uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT cf_may_use('plugins_manage', NULL, cf_member()) OR cf_may_use('plugin_manage', p_plugin, cf_member()) $$;

-- Mindestens eines: für den Eintrag in der App und die Übersicht
CREATE FUNCTION cf_manages_any_plugin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT cf_manages_plugins() OR EXISTS (
     SELECT 1 FROM plugin p WHERE p.status <> 'removing' AND cf_may_use('plugin_manage', p.id, cf_member())) $$;

CREATE FUNCTION cf_manages_account(p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM plugin p WHERE p.account_id = p_account AND p.status <> 'removing'
                  AND cf_manages_plugin(p.id)) $$;

REVOKE ALL ON FUNCTION cf_manages_plugins(), cf_manages_plugin(uuid), cf_manages_any_plugin(), cf_manages_account(uuid)
  FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_manages_plugins(), cf_manages_plugin(uuid), cf_manages_any_plugin(),
  cf_manages_account(uuid) TO cf_api;
"""

POLICIES = """
CREATE POLICY plugin_manage_select ON plugin FOR SELECT TO cf_api USING (cf_manages_plugin(id));
CREATE POLICY plugin_manage_update ON plugin FOR UPDATE TO cf_api
  USING (status <> 'removing' AND cf_manages_plugin(id)) WITH CHECK (status <> 'removing' AND cf_manages_plugin(id));
-- Ein neues Plugin darf noch nichts und wartet auf die Freigabe
CREATE POLICY plugin_manage_insert ON plugin FOR INSERT TO cf_api
  WITH CHECK (cf_manages_plugins() AND active_version IS NULL AND scopes = '{}' AND scopes_ever = '{}'
    AND connect_hosts = '{}' AND service_url IS NULL AND private_group IS NULL AND public_forms = '{}'
    AND groups_bound AND NOT public AND NOT assistant);

CREATE POLICY plugin_version_manage_select ON plugin_version FOR SELECT TO cf_api USING (cf_manages_plugin(plugin_id));
CREATE POLICY plugin_version_manage_insert ON plugin_version FOR INSERT TO cf_api
  WITH CHECK (cf_manages_plugin(plugin_id) AND uploaded_by = cf_member());
CREATE POLICY plugin_version_manage_delete ON plugin_version FOR DELETE TO cf_api USING (cf_manages_plugin(plugin_id));

CREATE POLICY plugin_file_manage_select ON plugin_file FOR SELECT TO cf_api
  USING (EXISTS (SELECT 1 FROM plugin_version v WHERE v.id = version_id AND cf_manages_plugin(v.plugin_id)));
CREATE POLICY plugin_file_manage_insert ON plugin_file FOR INSERT TO cf_api
  WITH CHECK (EXISTS (SELECT 1 FROM plugin_version v WHERE v.id = version_id AND v.uploaded_by = cf_member()
                      AND cf_manages_plugin(v.plugin_id)));

CREATE POLICY plugin_setting_manage ON plugin_setting TO cf_api
  USING (cf_manages_plugin(plugin_id)) WITH CHECK (cf_manages_plugin(plugin_id));
CREATE POLICY plugin_role_manage_select ON plugin_role FOR SELECT TO cf_api USING (cf_manages_plugin(plugin_id));
CREATE POLICY plugin_group_manage_select ON plugin_group FOR SELECT TO cf_api USING (cf_manages_plugin(plugin_id));
CREATE POLICY access_grant_manage_select ON access_grant FOR SELECT TO cf_api
  USING (target = 'plugin' AND (SELECT cf_manages_any_plugin()) AND cf_manages_plugin(plugin_id));

-- Name und Rechte aller Dienstkonten: Der Name eines neuen muss eindeutig sein
CREATE POLICY service_account_manage_select ON service_account FOR SELECT TO cf_api USING (cf_manages_any_plugin());
CREATE POLICY service_account_manage_update ON service_account FOR UPDATE TO cf_api
  USING (cf_manages_account(id)) WITH CHECK (cf_manages_account(id));
CREATE POLICY service_account_manage_insert ON service_account FOR INSERT TO cf_api
  WITH CHECK (cf_manages_plugins() AND scopes = '{}' AND rudel_id IS NULL);
CREATE POLICY service_namespace_manage_select ON service_namespace FOR SELECT TO cf_api USING (cf_manages_plugins());
CREATE POLICY service_namespace_manage_insert ON service_namespace FOR INSERT TO cf_api
  WITH CHECK (cf_manages_plugins());
-- nur einen freien Namen übernehmen, nie den eines anderen Kontos
CREATE POLICY service_namespace_manage_update ON service_namespace FOR UPDATE TO cf_api
  USING (cf_manages_plugins() AND account_id IS NULL) WITH CHECK (cf_manages_plugins());

-- Kein Token ausstellen und keines wiederbeleben, nur sperren
CREATE POLICY service_token_manage_select ON service_token FOR SELECT TO cf_api USING (cf_manages_account(account_id));
CREATE POLICY service_token_manage_update ON service_token FOR UPDATE TO cf_api
  USING (cf_manages_account(account_id)) WITH CHECK (cf_manages_account(account_id) AND revoked_at IS NOT NULL);
CREATE POLICY webhook_subscription_manage_select ON webhook_subscription FOR SELECT TO cf_api
  USING (cf_manages_account(account_id));
CREATE POLICY webhook_subscription_manage_update ON webhook_subscription FOR UPDATE TO cf_api
  USING (cf_manages_account(account_id)) WITH CHECK (cf_manages_account(account_id));
-- Die Unterabfrage läuft einmal je Anfrage: Ohne sie prüfte jede Zeile einzeln, auch bei allen anderen Mitgliedern
CREATE POLICY webhook_delivery_manage_select ON webhook_delivery FOR SELECT TO cf_api
  USING ((SELECT cf_manages_any_plugin()) AND cf_manages_account(account_id));
CREATE POLICY event_source_manage_select ON event_source FOR SELECT TO cf_api
  USING ((SELECT cf_manages_any_plugin()) AND cf_manages_account(account_id));
"""

GUARDS = """
CREATE FUNCTION cf_trg_plugin_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'cf_api' OR cf_member() IS NULL OR cf_is_club_admin() THEN
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.slug, NEW.account_id, NEW.scopes, NEW.scopes_ever, NEW.connect_hosts, NEW.service_url,
      NEW.private_group, NEW.public_forms, NEW.assistant, NEW.show_entries, NEW.installed_by)
     IS DISTINCT FROM
     (OLD.id, OLD.slug, OLD.account_id, OLD.scopes, OLD.scopes_ever, OLD.connect_hosts, OLD.service_url,
      OLD.private_group, OLD.public_forms, OLD.assistant, OLD.show_entries, OLD.installed_by)
     OR (NEW.public AND NOT OLD.public) OR (OLD.groups_bound AND NOT NEW.groups_bound) THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Was ein Vereins-Admin abgeschaltet hat, bleibt aus; als Betreuer lässt sich so auch nichts sperren
  IF NEW.disabled_by_admin IS DISTINCT FROM OLD.disabled_by_admin
     OR (OLD.disabled_by_admin AND NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Die erste Fassung gibt ein Vereins-Admin frei, jede weitere darf kein neues Pflichtrecht verlangen
  IF NEW.active_version IS DISTINCT FROM OLD.active_version AND (OLD.active_version IS NULL OR NOT EXISTS (
       SELECT 1 FROM plugin_version v WHERE v.id = NEW.active_version AND v.plugin_id = OLD.id
         AND ARRAY(SELECT jsonb_array_elements_text(coalesce(v.manifest->'scopes', '[]'))) <@ OLD.scopes)) THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plugin_guard BEFORE UPDATE ON plugin FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_guard();

CREATE FUNCTION cf_trg_service_account_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'cf_api' OR cf_member() IS NULL OR cf_is_club_admin() THEN
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.rudel_id, NEW.created_by, NEW.events_blocked_at, NEW.events_released_until)
     IS DISTINCT FROM (OLD.id, OLD.rudel_id, OLD.created_by, OLD.events_blocked_at, OLD.events_released_until)
     OR NOT EXISTS (SELECT 1 FROM plugin p WHERE p.account_id = NEW.id
                    AND NEW.scopes <@ (p.scopes || ('ext:write:' || p.slug))
                    AND (NEW.disabled_at IS NOT NULL OR NOT p.disabled_by_admin)) THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_account_guard BEFORE UPDATE ON service_account
  FOR EACH ROW EXECUTE FUNCTION cf_trg_service_account_guard();

CREATE FUNCTION cf_trg_webhook_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'cf_api' AND cf_member() IS NOT NULL AND NOT cf_is_club_admin()
     AND (NEW.id, NEW.account_id, NEW.url, NEW.secret_enc) IS DISTINCT FROM (OLD.id, OLD.account_id, OLD.url,
          OLD.secret_enc) THEN
    RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER webhook_subscription_guard BEFORE UPDATE ON webhook_subscription
  FOR EACH ROW EXECUTE FUNCTION cf_trg_webhook_guard();
"""


def _synced(who: str) -> str:
    return f"""
CREATE OR REPLACE FUNCTION cf_plugin_synced(p_plugin uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(array_agg(DISTINCT x.type ORDER BY x.type), '{{}}') FROM extension_record x
  JOIN plugin p ON p.slug = x.namespace WHERE p.id = p_plugin AND x.deleted_at IS NULL AND {who}
$$;"""


def _namespaces(who: str) -> str:
    return f"""
CREATE OR REPLACE FUNCTION cf_ext_namespaces() RETURNS TABLE (namespace text, records bigint, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT namespace, count(*), max(updated_at) FROM extension_record
  WHERE deleted_at IS NULL AND {who} GROUP BY namespace ORDER BY namespace
$$;"""


def _second_factor(more: str) -> str:
    return f"""
CREATE OR REPLACE FUNCTION cf_second_factor_required(m uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM member WHERE id = m AND is_club_admin AND status = 'active')
      OR coalesce((SELECT (value->>'second_factor_all')::boolean FROM club_setting WHERE key = 'sign_in'), false)
      OR EXISTS (SELECT 1 FROM member_role r JOIN club_setting s ON s.key = 'sign_in'
                 WHERE r.member_id = m AND s.value->'second_factor_roles' ? r.club_role_id::text){more}
$$;"""


MANAGERS = """
      OR EXISTS (SELECT 1 FROM access_grant g WHERE g.target IN ('plugin_manage', 'plugins_manage')
                 AND (g.member_id = m OR EXISTS (SELECT 1 FROM member_role r
                                                 WHERE r.member_id = m AND r.club_role_id = g.club_role)))"""


def upgrade() -> None:
    op.execute(GRANTS + DISABLED + FUNCTIONS + POLICIES + GUARDS)
    op.execute(_synced("(cf_is_club_admin() OR cf_manages_plugin(p_plugin))"))
    op.execute(_namespaces("(cf_i_am_club_admin() OR cf_manages_plugins())"))
    op.execute(_second_factor(MANAGERS))


def downgrade() -> None:
    op.execute(_second_factor(""))
    op.execute(_namespaces("cf_i_am_club_admin()"))
    op.execute(_synced("cf_is_club_admin()"))
    op.execute(f"""
DROP TRIGGER plugin_guard ON plugin;
DROP TRIGGER service_account_guard ON service_account;
DROP TRIGGER webhook_subscription_guard ON webhook_subscription;
DROP FUNCTION cf_trg_plugin_guard(), cf_trg_service_account_guard(), cf_trg_webhook_guard();
DROP POLICY plugin_manage_select ON plugin;
DROP POLICY plugin_manage_update ON plugin;
DROP POLICY plugin_manage_insert ON plugin;
DROP POLICY plugin_version_manage_select ON plugin_version;
DROP POLICY plugin_version_manage_insert ON plugin_version;
DROP POLICY plugin_version_manage_delete ON plugin_version;
DROP POLICY plugin_file_manage_select ON plugin_file;
DROP POLICY plugin_file_manage_insert ON plugin_file;
DROP POLICY plugin_setting_manage ON plugin_setting;
DROP POLICY plugin_role_manage_select ON plugin_role;
DROP POLICY plugin_group_manage_select ON plugin_group;
DROP POLICY access_grant_manage_select ON access_grant;
DROP POLICY service_account_manage_select ON service_account;
DROP POLICY service_account_manage_update ON service_account;
DROP POLICY service_account_manage_insert ON service_account;
DROP POLICY service_namespace_manage_select ON service_namespace;
DROP POLICY service_namespace_manage_insert ON service_namespace;
DROP POLICY service_namespace_manage_update ON service_namespace;
DROP POLICY service_token_manage_select ON service_token;
DROP POLICY service_token_manage_update ON service_token;
DROP POLICY webhook_subscription_manage_select ON webhook_subscription;
DROP POLICY webhook_subscription_manage_update ON webhook_subscription;
DROP POLICY webhook_delivery_manage_select ON webhook_delivery;
DROP POLICY event_source_manage_select ON event_source;
DROP FUNCTION cf_manages_account(uuid), cf_manages_any_plugin(), cf_manages_plugin(uuid), cf_manages_plugins();
ALTER TABLE plugin DROP COLUMN disabled_by_admin;
DELETE FROM access_grant WHERE target IN ('plugin_manage', 'plugins_manage');
ALTER TABLE access_grant DROP CONSTRAINT access_grant_manage_check, DROP CONSTRAINT access_grant_target_check,
  DROP CONSTRAINT access_grant_object_check,
  ADD CONSTRAINT access_grant_target_check CHECK (target IN ({TARGETS})),
  ADD CONSTRAINT access_grant_object_check CHECK ((target = 'plugin') = (plugin_id IS NOT NULL)
    AND (target = 'app') = (app_id IS NOT NULL) AND (target = 'app_role') = (app_role_id IS NOT NULL));
""")
