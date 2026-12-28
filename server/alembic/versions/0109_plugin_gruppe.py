"""Plugins für genau eine private Gruppe und mit Terminen verknüpfte Sammlungen (SPEC-verknuepfte-sammlungen.md).

- `plugin.private_group` wählt ein Vereins-Admin, wenn das Manifest `private_group` verlangt. Solange nichts gewählt
  oder die Gruppe archiviert ist, nutzt es niemand; sonst nur ihre Mitglieder, auch wenn die Freigabe weiter reicht
  (`cf_may_use`). Datensätze hängen allein an dieser Gruppe. `cf_plugin_groups` bleibt unverändert: Chat, Statistik und
  Dienste sehen private Gruppen weiterhin nicht.
- `plugin_link`: Termin zu einem Datensatz. `plugin_link_reminder`: verschickte Erinnerungen, je Abstand einmal.

Revision ID: 0109
"""

from alembic import op

revision = "0109"
down_revision = "0108"

# Stand von 0070; `{group}` ist die Ergänzung
MAY_USE = """
CREATE OR REPLACE FUNCTION cf_may_use(p_target text, p_plugin uuid, p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT {group}EXISTS (
    SELECT 1 FROM member m JOIN access_grant g ON g.target = p_target
      AND coalesce(g.plugin_id, g.app_id, g.app_role_id) IS NOT DISTINCT FROM p_plugin
    WHERE m.id = p_member AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
      AND CASE g.subject_type
        WHEN 'everyone' THEN true
        WHEN 'club_admins' THEN m.is_club_admin
        WHEN 'club_role' THEN EXISTS (
          SELECT 1 FROM member_role mr WHERE mr.club_role_id = g.club_role AND mr.member_id = m.id)
        WHEN 'rudel' THEN EXISTS (
          SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
          WHERE rm.rudel_id = g.rudel_id AND rm.member_id = m.id
            AND r.visibility <> 'private' AND r.archived_at IS NULL)
        WHEN 'member' THEN g.member_id = m.id
        ELSE false END)
$$;
"""
GROUP = "(p_target <> 'plugin' OR cf_plugin_private_member(p_plugin, p_member)) AND "

# Stand von 0054; `{private}` ist die Ergänzung
OWNER_OK = """
CREATE OR REPLACE FUNCTION cf_plugin_owner_ok(p_plugin uuid, p_type text, p_id uuid, p_bound boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE club boolean; targets jsonb; allowed uuid[];
BEGIN{private}
  CASE p_type
    WHEN 'club' THEN RETURN p_id IS NULL AND NOT (p_bound AND cf_plugin_groups(p_plugin) IS NOT NULL);
    WHEN 'member' THEN RETURN EXISTS (SELECT 1 FROM member WHERE id = p_id AND anonymized_at IS NULL);
    WHEN 'rudel' THEN club := false; targets := jsonb_build_array(p_id);
    WHEN 'event' THEN
      SELECT aud_club, aud_rudel INTO club, targets FROM event WHERE id = p_id AND deleted_at IS NULL;
    ELSE
      SELECT o.aud_club, o.aud_rudel INTO club, targets FROM occurrence o JOIN event e ON e.id = o.event_id
      WHERE o.id = p_id AND e.deleted_at IS NULL;
  END CASE;
  IF p_bound THEN
    allowed := cf_plugin_groups(p_plugin);
  END IF;
  IF club THEN
    RETURN allowed IS NULL OR cardinality(allowed) > 0;
  END IF;
  RETURN EXISTS (SELECT 1 FROM rudel WHERE targets ? id::text AND visibility <> 'private'
                 AND (allowed IS NULL OR id = ANY (allowed)));
END
$$;
"""
PRIVATE = """
  IF cf_plugin_private(p_plugin) THEN
    RETURN p_type = 'rudel' AND EXISTS (SELECT 1 FROM plugin p JOIN rudel r ON r.id = p.private_group
                                        WHERE p.id = p_plugin AND r.id = p_id AND r.archived_at IS NULL);
  END IF;"""

UP = """
ALTER TABLE plugin ADD COLUMN private_group uuid REFERENCES rudel(id) ON DELETE SET NULL;

-- Gehört das Plugin zu genau einer Gruppe? Entscheidet das Manifest, nicht die Spalte: Ohne gewählte Gruppe (auch weil
-- sie gelöscht wurde) ist es zu und nicht für alle offen.
CREATE FUNCTION cf_plugin_private(p_plugin uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM plugin p JOIN plugin_version v ON v.id = p.active_version
                 WHERE p.id = p_plugin AND v.manifest->>'private_group' = 'true')
$$;

CREATE FUNCTION cf_plugin_private_member(p_plugin uuid, p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT NOT cf_plugin_private(p_plugin) OR EXISTS (
    SELECT 1 FROM plugin p JOIN rudel r ON r.id = p.private_group AND r.archived_at IS NULL
    JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = p_member WHERE p.id = p_plugin)
$$;

-- Die Gruppe für die Seite; nur für ihre Mitglieder
CREATE FUNCTION cf_plugin_own_group(p_plugin uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.private_group FROM plugin p JOIN rudel_membership rm ON rm.rudel_id = p.private_group
  WHERE p.id = p_plugin AND rm.member_id = cf_member() AND cf_plugin_private(p.id)
$$;

CREATE TABLE plugin_link (
  record_id uuid PRIMARY KEY REFERENCES plugin_record(id) ON DELETE CASCADE,
  event_id uuid NOT NULL UNIQUE REFERENCES event(id) ON DELETE CASCADE
);
-- Wer den Datensatz lesen darf (RLS von plugin_record), kennt auch seinen Termin; gelöscht wird nur mit dem Datensatz
ALTER TABLE plugin_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY plugin_link_read ON plugin_link FOR SELECT TO cf_api
  USING (EXISTS (SELECT 1 FROM plugin_record r WHERE r.id = record_id));
CREATE POLICY plugin_link_add ON plugin_link FOR INSERT TO cf_api
  WITH CHECK (EXISTS (SELECT 1 FROM plugin_record r WHERE r.id = record_id));
REVOKE ALL ON plugin_link FROM cf_api, cf_worker;
GRANT SELECT, INSERT ON plugin_link TO cf_api;
GRANT SELECT, INSERT, DELETE ON plugin_link TO cf_worker;

CREATE TABLE plugin_link_reminder (
  record_id uuid NOT NULL REFERENCES plugin_record(id) ON DELETE CASCADE,
  days integer NOT NULL,
  day date NOT NULL,  -- verschobene Veranstaltungen erinnern neu
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, days, day)
);
ALTER TABLE plugin_link_reminder ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plugin_link_reminder FROM cf_api, cf_worker;
GRANT SELECT, INSERT, DELETE ON plugin_link_reminder TO cf_worker;

-- Ab wie vielen Tagen vorher sich niemand mehr selbst austrägt; NULL ohne Verknüpfung
CREATE FUNCTION cf_link_decline_days(p_event uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT (v.manifest->'collections'->r.collection->'link'->>'decline_until_days')::int
  FROM plugin_link l JOIN plugin_record r ON r.id = l.record_id JOIN plugin p ON p.id = r.plugin_id
  JOIN plugin_version v ON v.id = p.active_version WHERE l.event_id = p_event AND p.status = 'enabled'
$$;

REVOKE ALL ON FUNCTION cf_plugin_private(uuid), cf_plugin_private_member(uuid, uuid), cf_link_decline_days(uuid),
  cf_plugin_own_group(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_link_decline_days(uuid), cf_plugin_own_group(uuid) TO cf_api;
"""


def upgrade() -> None:
    op.execute(UP)
    op.execute(MAY_USE.format(group=GROUP))
    op.execute(OWNER_OK.replace("{private}", PRIVATE))


def downgrade() -> None:
    op.execute(OWNER_OK.replace("{private}", ""))
    op.execute(MAY_USE.format(group=""))
    op.execute("""DROP FUNCTION cf_plugin_own_group(uuid),
                    cf_link_decline_days(uuid), cf_plugin_private_member(uuid, uuid),
                    cf_plugin_private(uuid)""")
    op.execute("DROP TABLE plugin_link_reminder, plugin_link")
    op.execute("ALTER TABLE plugin DROP COLUMN private_group")
