"""Freigabe an den Plugins durchsetzen (Entwurf 0.9 § 3).

- `cf_plugin_member_roles`, `cf_plugin_session`, `cf_plugin_may` und `cf_my_plugins` sind die Fassungen aus 0052 bis
  0054 mit einer zusätzlichen Bedingung, `cf_may_use`. Sie steht unten zwischen `/*+` und `*/`; ohne sie entsteht beim
  Zurückdrehen genau der alte Text. Der Dienst eines Plugins ist keine Person, für ihn ändert sich nichts.
- `cf_ext_submit`, die Policies von `plugin_record` und alles übrige Schreiben fragen `cf_plugin_may` und brauchen keine
  eigene Bedingung.
- `cf_my_plugins`: Ohne Freigabe bleibt ein Plugin nur sichtbar, solange dort noch etwas über die Person liegt, wie bei
  einem abgeschalteten. Widerrufen geht damit weiter.
- `cf_plugins_barred`: eingeschaltete Plugins, die die Person nicht nutzen darf. Ihre Karten sind im Sync, die App
  blendet sie aus.

Revision ID: 0056
"""

import re

from alembic import op

revision = "0056"
down_revision = "0055"

FUNCTIONS = r"""
CREATE OR REPLACE FUNCTION cf_plugin_member_roles(p_plugin uuid, p_member uuid) RETURNS text[]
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
      AND p.id = p_plugin AND p.status = 'enabled'/*+ AND cf_may_use('plugin', p.id, m.id)*/
    ORDER BY x.role)
$$;

CREATE OR REPLACE FUNCTION cf_plugin_session(p_hash text) RETURNS TABLE (plugin_id uuid, slug text, member_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.plugin_id, p.slug, s.member_id
  FROM plugin_session s JOIN plugin p ON p.id = s.plugin_id JOIN member m ON m.id = s.member_id
  WHERE s.token_hash = p_hash AND s.revoked_at IS NULL AND s.expires_at > now()
    AND p.status = 'enabled' AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL/*+
    AND cf_may_use('plugin', p.id, m.id)*/
$$;

CREATE OR REPLACE FUNCTION cf_my_plugins()
RETURNS TABLE (id uuid, slug text, status text, scopes text[], version_id uuid, manifest jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.id, p.slug, p.status, p.scopes, v.id, v.manifest
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version
  WHERE cf_member() IS NOT NULL AND p.status <> 'removing'
    AND (p.status = 'enabled'/*+ AND cf_may_use('plugin', p.id, cf_member())*/
         OR EXISTS (SELECT 1 FROM plugin_consent c WHERE c.plugin_id = p.id AND c.member_id = cf_member())
         OR EXISTS (SELECT 1 FROM plugin_subject s WHERE s.plugin_id = p.id AND s.member_id = cf_member()))
  ORDER BY p.slug
$$;

CREATE OR REPLACE FUNCTION cf_plugin_may(p_plugin uuid, p_collection text, p_right text, p_owner_type text,
                                         p_owner_id uuid, p_author uuid) RETURNS boolean
-- COST: teuer je Zeile; eine Liste mit LIMIT soll dem Index folgen und früh aufhören
LANGUAGE plpgsql STABLE COST 10000 SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  me uuid := cf_member();
  c jsonb; rights jsonb; account uuid; admin boolean; target record; viewer boolean; editor boolean := false;
  -- Zeile für Zeile aufgerufen: Was die Sammlung nicht nennt, wird nicht nachgeschlagen
  by_role boolean := false;
  bound boolean := p_right IN ('write', 'create'); allowed uuid[];
  unnamed boolean := false;  -- Seite ohne Zustimmung: weder `author` noch „hängt an mir“ zählt; angelegt wird nur
                             -- an Verein, Gruppe und Termin
BEGIN
  SELECT v.manifest->'collections'->p_collection, p.account_id INTO c, account
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version WHERE p.id = p_plugin AND p.status = 'enabled';
  rights := c->CASE p_right WHEN 'read' THEN 'read' WHEN 'write' THEN 'write' WHEN 'create' THEN 'write'
                       WHEN 'delete' THEN 'write' END;
  IF rights IS NULL OR c->>'owner' IS DISTINCT FROM p_owner_type THEN
    RETURN false;
  END IF;
  IF cf_integration() IS NOT NULL THEN  -- der Dienst; ein Kontext mit beidem gilt nie als Person
    RETURN account = cf_integration() AND rights ? 'plugin' AND cf_integration_owner_ok(p_owner_type, p_owner_id)
      AND CASE WHEN bound THEN cf_plugin_service_owner(p_plugin, p_owner_type, p_owner_id)
               ELSE cf_plugin_owner_ok(p_plugin, p_owner_type, p_owner_id, false) END;
  END IF;
  SELECT is_club_admin INTO admin FROM member
  WHERE id = me AND status = 'active' AND app_blocked_at IS NULL AND app_deletion_at IS NULL;
  IF NOT FOUND/*+ OR NOT cf_may_use('plugin', p_plugin, me)*/ THEN
    RETURN false;
  END IF;
  IF rights::text LIKE '%"role:%' THEN
    by_role := EXISTS (SELECT 1 FROM unnest(cf_plugin_member_roles(p_plugin, me)) r WHERE rights ? ('role:' || r));
  END IF;

  IF p_owner_id = me OR (p_right <> 'create' AND (p_author = me OR p_owner_id IS NULL)) THEN
    unnamed := cf_plugin_unnamed(p_plugin);
  END IF;
  IF p_owner_id IS NULL AND p_owner_type <> 'club' THEN
    IF unnamed AND p_right = 'read' THEN
      RETURN by_role OR rights ? 'editors' OR (rights ? 'viewers' AND p_owner_type <> 'member');
    END IF;
    RETURN by_role OR rights ?| ARRAY['author', 'viewers', 'editors'];
  END IF;

  IF NOT cf_plugin_owner_ok(p_plugin, p_owner_type, p_owner_id, bound) THEN
    RETURN false;
  END IF;
  IF p_right = 'delete' AND p_author IS NOT DISTINCT FROM me AND NOT unnamed THEN
    RETURN true;
  END IF;
  -- `viewer` wie die Zielgruppe von extension_record, `editor` wie events.can_edit_*
  CASE p_owner_type
    WHEN 'club' THEN
      viewer := true;
    WHEN 'member' THEN
      IF p_right = 'create' AND NOT EXISTS (SELECT 1 FROM member WHERE id = p_owner_id AND (listed OR id = me)) THEN
        RETURN false;
      END IF;
      IF bound THEN
        allowed := cf_plugin_groups(p_plugin);
        IF allowed IS NOT NULL AND NOT (by_role AND cardinality(allowed) > 0) AND NOT EXISTS (
          SELECT 1 FROM rudel_membership WHERE member_id = me AND rudel_id = ANY (allowed)) THEN
          RETURN false;
        END IF;
      END IF;
      viewer := p_owner_id = me AND NOT unnamed;
    WHEN 'rudel' THEN
      IF p_right = 'create' AND EXISTS (SELECT 1 FROM rudel WHERE id = p_owner_id AND archived_at IS NOT NULL) THEN
        RETURN false;
      END IF;
      viewer := EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = me AND rudel_id = p_owner_id);
      editor := rights ? 'editors' AND (admin OR EXISTS (
        SELECT 1 FROM rudel_membership WHERE member_id = me AND rudel_id = p_owner_id AND role = 'admin'));
    ELSE
      IF p_owner_type = 'event' THEN
        SELECT e.id AS event_id, e.created_by, e.aud_club, e.aud_rudel, e.aud_members, e.aud_always INTO target
        FROM event e WHERE e.id = p_owner_id;
      ELSE
        SELECT e.id AS event_id, e.created_by, o.aud_club, o.aud_rudel, o.aud_members, o.aud_always INTO target
        FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = p_owner_id;
      END IF;
      viewer := target.aud_club OR target.aud_members ? me::text OR target.aud_always ? me::text
        OR EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = me AND target.aud_rudel ? rudel_id::text);
      editor := rights ? 'editors' AND viewer AND (admin OR target.created_by IS NOT DISTINCT FROM me
        OR EXISTS (SELECT 1 FROM event_responsible WHERE event_id = target.event_id AND member_id = me)
        OR EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                   WHERE er.event_id = target.event_id AND rm.member_id = me AND rm.role = 'admin')
        OR (p_owner_type = 'occurrence' AND EXISTS (SELECT 1 FROM occurrence_responsible
                                                    WHERE occurrence_id = p_owner_id AND member_id = me)));
  END CASE;

  RETURN by_role OR editor OR (rights ? 'viewers' AND viewer)
    -- an einer anderen Person hängt niemand etwas an, nur weil die Sammlung `author` schreiben lässt
    OR (rights ? 'author' AND p_author IS NOT DISTINCT FROM me AND NOT unnamed
        AND (p_right = 'read' OR p_owner_type <> 'member' OR viewer) AND (p_right <> 'create' OR viewer));
END
$$;
"""

BARRED = """
CREATE FUNCTION cf_plugins_barred() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT ARRAY(SELECT slug FROM plugin WHERE cf_member() IS NOT NULL AND status = 'enabled'
                 AND NOT cf_may_use('plugin', id, cf_member()) ORDER BY slug)
$$;
REVOKE ALL ON FUNCTION cf_plugins_barred() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_plugins_barred() TO cf_api;
"""


def upgrade() -> None:
    op.execute(re.sub(r"/\*\+(.*?)\*/", r"\1", FUNCTIONS, flags=re.S))
    op.execute(BARRED)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_plugins_barred()")
    op.execute(re.sub(r"/\*\+.*?\*/", "", FUNCTIONS, flags=re.S))
