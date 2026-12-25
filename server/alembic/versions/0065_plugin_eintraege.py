"""Einträge eines Plugins in der App ausblenden (Entwurf Plugin-System § 4.2)

`plugin.show_entries`: Der Admin nimmt damit Menüeinträge und Karten aus den `slots` des Manifests aus der App.
Seiten, Rechte und Daten bleiben, wie sie sind; wer die Adresse einer Seite kennt, öffnet sie weiter. Standard an.

`cf_plugin_entries` statt einer Spalte mehr in `cf_plugins`: Ein älterer Server liest dessen Ergebnis weiter.

Revision ID: 0065
Revises: 0062
"""

from alembic import op

revision = "0065"
down_revision = "0062"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE plugin ADD COLUMN show_entries boolean NOT NULL DEFAULT true")
    op.execute("""CREATE FUNCTION cf_plugin_entries(p_plugin uuid) RETURNS boolean
                  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
                  $$ SELECT coalesce((SELECT show_entries FROM plugin WHERE id = p_plugin), false) $$""")
    op.execute("REVOKE ALL ON FUNCTION cf_plugin_entries(uuid) FROM PUBLIC, cf_api, cf_worker")
    op.execute("GRANT EXECUTE ON FUNCTION cf_plugin_entries(uuid) TO cf_api")


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_plugin_entries(uuid)")
    op.execute("ALTER TABLE plugin DROP COLUMN show_entries")
