"""Plugins benachrichtigen Personen und Rollen, Dienste lesen Verantwortliche (Schnittstellen § 4, Strang 2a).

- `plugin_mute`: Wer hier steht, bekommt von diesem Plugin keine Benachrichtigung, auch keine an den Verein oder die
  Gruppe. Eigene Zeilen liest und schreibt die Person selbst (REST, nicht im Sync).
- `plugin_notice`: was ein Plugin an Personen und Rollen geschickt hat, für Grenzen und Dubletten. `member_id` ist, wer
  auf der Plugin-Seite war; beim Dienst leer. `plugin_notice_to`: wer etwas bekommen hat, für die Grenze je Person.
  Beides löscht `lifecycle.retention` nach zwei Tagen, kein Plugin bekommt es zu sehen, und der API zeigen nur die
  Funktionen hier die Zeilen des eigenen Plugins.
- `notification_delivery.plugin_to`: an wen das Plugin wollte. Der Versand prüft Rolle und Zustimmung erneut.
- `cf_integration_occurrence_details`: Absagegrund und Verantwortliche zu Terminen, die das Konto lesen darf. Eigene
  Funktion, damit `cf_integration_occurrences` ihren Rückgabetyp behält.

Revision ID: 0066
Revises: 0062
"""

from alembic import op

revision = "0066"
down_revision = "0062"

SCHEMA = """
CREATE TABLE plugin_mute (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, member_id)
);
CREATE INDEX ON plugin_mute (member_id);
ALTER TABLE plugin_mute ENABLE ROW LEVEL SECURITY;
CREATE POLICY plugin_mute_own ON plugin_mute TO cf_api USING (member_id = cf_member())
  WITH CHECK (member_id = cf_member());
REVOKE ALL ON plugin_mute FROM cf_api, cf_powersync;
GRANT SELECT, INSERT, DELETE ON plugin_mute TO cf_api;

CREATE TABLE plugin_notice (
  id uuid PRIMARY KEY,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  member_id uuid REFERENCES member(id),
  target text NOT NULL,
  digest text NOT NULL,
  recipients integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON plugin_notice (plugin_id, created_at);
CREATE INDEX ON plugin_notice (member_id);
CREATE TABLE plugin_notice_to (
  event_id uuid NOT NULL,
  member_id uuid NOT NULL REFERENCES member(id),
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, member_id)
);
CREATE INDEX ON plugin_notice_to (plugin_id, member_id, created_at);
CREATE INDEX ON plugin_notice_to (member_id);
ALTER TABLE plugin_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE plugin_notice_to ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plugin_notice, plugin_notice_to FROM cf_api, cf_powersync;

ALTER TABLE notification_delivery ADD COLUMN plugin_to text;
"""

FUNCTIONS = """
-- Handelt gerade dieses Plugin, als Dienst oder über die Seite einer Person?
CREATE FUNCTION cf_plugin_acting(p_plugin uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM plugin WHERE id = p_plugin AND status = 'enabled'
    AND CASE WHEN cf_integration() IS NOT NULL THEN account_id = cf_integration()
             ELSE cf_member() IS NOT NULL AND cf_plugin() = p_plugin END)
$$;

CREATE FUNCTION cf_plugin_notices(p_plugin uuid)
RETURNS TABLE (id uuid, at timestamptz, mine boolean, service boolean, target text, digest text, recipients integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT n.id, n.created_at, n.member_id IS NOT DISTINCT FROM cf_member(), n.member_id IS NULL, n.target, n.digest,
         n.recipients
  FROM plugin_notice n
  WHERE n.plugin_id = p_plugin AND n.created_at > now() - interval '1 day' AND cf_plugin_acting(p_plugin)
  ORDER BY n.created_at
$$;

CREATE FUNCTION cf_plugin_notice_add(p_id uuid, p_plugin uuid, p_target text, p_digest text, p_recipients integer)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO plugin_notice (id, plugin_id, member_id, target, digest, recipients)
  SELECT p_id, p_plugin, CASE WHEN cf_integration() IS NULL THEN cf_member() END, p_target, p_digest, p_recipients
  WHERE cf_plugin_acting(p_plugin)
$$;

-- Wer die Rolle hat und das Plugin nutzen darf. Vereins-Admins sind keine Rolle des Plugins; das Plugin selbst erfährt
-- nur, ob es jemanden gibt (`cf_plugin_role_filled`).
CREATE FUNCTION cf_plugin_role_members(p_plugin uuid, p_role text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id FROM member m WHERE p_role <> 'club_admin' AND p_role = ANY (cf_plugin_member_roles(p_plugin, m.id))
$$;

CREATE FUNCTION cf_plugin_role_filled(p_plugin uuid, p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT cf_plugin_acting(p_plugin) AND EXISTS (SELECT 1 FROM cf_plugin_role_members(p_plugin, p_role)) $$;

-- Verantwortliche des Termins und seiner Reihe, wie die App sie zeigt; nur Personen, die das Konto mit `members:read`
-- ohnehin liest. Ohne das Recht NULL statt einer leeren Liste.
CREATE FUNCTION cf_integration_occurrence_details(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (id uuid, cancel_reason text, responsibles jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH seen AS MATERIALIZED (SELECT m.id, m.display_name FROM cf_integration_members() m
                             JOIN member x ON x.id = m.id AND x.listed)
  SELECT o.id, o.cancel_reason,
    CASE WHEN EXISTS (SELECT 1 FROM service_account a WHERE a.id = cf_integration() AND a.disabled_at IS NULL
                      AND 'members:read' = ANY (a.scopes))
    THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'display_name', s.display_name)
                                    ORDER BY s.display_name, s.id) FROM seen s
                   WHERE s.id IN (SELECT member_id FROM event_responsible WHERE event_id = o.event_id
                                  UNION SELECT member_id FROM occurrence_responsible WHERE occurrence_id = o.id)), '[]')
    END
  FROM cf_integration_occurrences(p_from, p_to) x JOIN occurrence o ON o.id = x.id
$$;
"""

GRANTS = {
    "cf_plugin_acting(uuid)": None,
    "cf_plugin_notices(uuid)": "cf_api",
    "cf_plugin_notice_add(uuid, uuid, text, text, integer)": "cf_api",
    "cf_plugin_role_members(uuid, text)": "cf_worker",
    "cf_plugin_role_filled(uuid, text)": "cf_api",
    "cf_integration_occurrence_details(timestamptz, timestamptz)": "cf_api",
}


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for fn, role in GRANTS.items():
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
        if role:
            op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO {role}")


def downgrade() -> None:
    for fn in reversed(GRANTS):
        op.execute(f"DROP FUNCTION {fn}")
    op.execute("ALTER TABLE notification_delivery DROP COLUMN plugin_to")
    op.execute("DROP TABLE plugin_notice_to, plugin_notice, plugin_mute")
