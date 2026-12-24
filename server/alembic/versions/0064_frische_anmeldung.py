"""Frische Anmeldung beim Verknüpfen eines Anmeldewegs (SPEC-anmeldung § 4.1)

- `idp_auth_at` (Sitzung, Einmal-Code): wann der Anbieter die Person zuletzt selbst angemeldet hat, falls er es sagt.
- `login_ticket.session_id`: Sitzung, aus der ein Verknüpfen begann; sie muss beim Abschluss noch gelten.

Nur neue Spalten ohne Pflicht: Ein älterer Server läuft damit weiter.

Revision ID: 0064
Revises: 0063
"""

from alembic import op

revision = "0064"
down_revision = "0063"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE session ADD COLUMN idp_auth_at timestamptz")
    op.execute("""ALTER TABLE login_ticket ADD COLUMN idp_auth_at timestamptz,
                    ADD COLUMN session_id uuid REFERENCES session(id) ON DELETE CASCADE""")


def downgrade() -> None:
    op.execute("ALTER TABLE login_ticket DROP COLUMN session_id, DROP COLUMN idp_auth_at")
    op.execute("ALTER TABLE session DROP COLUMN idp_auth_at")
