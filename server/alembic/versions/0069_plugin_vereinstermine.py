"""Plugins: Termine des ganzen Vereins lesen (Recht `events:read:club`)

`events.list` zeigt einer Seite sonst nur, was Plugin **und** Person sehen. Wer Rechnungen gegen die Termine aller
Gruppen prüft, ist selten in jeder Gruppe. Mit dem Recht gilt allein, was das Dienstkonto liest: nie Termine, die nur an
private Gruppen gehen.

`cf_plugin_reads_club` verlangt dazu eine Freigabe, die nicht für alle gilt: Sonst sähe jedes Mitglied über das Plugin
Termine fremder Gruppen. Die Gruppe „Alle Mitglieder“ zählt wie alle.
Geprüft wird bei jeder Anfrage; wer die Freigabe später öffnet, nimmt dem Plugin das Lesen.

Revision ID: 0069
Revises: 0075
"""

from alembic import op

revision = "0069"
down_revision = "0075"
branch_labels = None
depends_on = None

FUNCTION = """
CREATE FUNCTION cf_plugin_reads_club(p_plugin uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM plugin p JOIN service_account a ON a.id = p.account_id AND a.disabled_at IS NULL
    WHERE p.id = p_plugin AND p.status = 'enabled' AND NOT p.public
      AND 'events:read:club' = ANY (p.scopes) AND cf_may_use('plugin', p.id, cf_member())
      AND NOT EXISTS (SELECT 1 FROM access_grant g LEFT JOIN rudel r ON r.id = g.rudel_id
                      WHERE g.target = 'plugin' AND g.plugin_id = p.id
                        AND (g.subject_type = 'everyone' OR r.kind = 'all_members')))
$$;
REVOKE ALL ON FUNCTION cf_plugin_reads_club(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_plugin_reads_club(uuid) TO cf_api;
"""


def upgrade() -> None:
    op.execute(FUNCTION)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_plugin_reads_club(uuid)")
