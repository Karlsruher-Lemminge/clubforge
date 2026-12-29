"""Suche in Nachrichten: die Lese-Policy von `message` als ein Ausdruck je Zeile (search.py, ADR 0001).

ParadeDB zerlegt ein ODER über Spalten außerhalb des Index in Teilabfragen über „all“. Die Bedingung zu
`participant_ids` (0014) las so bei jeder Suche zweimal alle Nachrichten: bei 100.000 rund 60 statt 10 ms, und mit jeder
Nachricht mehr. `IS TRUE` lässt sie als Ganzes stehen, geprüft werden nur die Fundstellen. Wer was sieht, bleibt gleich:
Eine Policy lässt ohnehin nur durch, was wahr ist. (`CASE` übernimmt ParadeDB nicht, dann scheitert `pdb.score`.)

Revision ID: 0114
Revises: 0113
"""

from alembic import op

revision = "0114"
down_revision = "0113"
branch_labels = None
depends_on = None

MINE = "conversation_id = ANY (ARRAY(SELECT cf_my_conversation_ids()))"
PEOPLE = "(participant_ids = '[]' OR participant_ids ? cf_member()::text)"


def upgrade() -> None:
    op.execute(f"ALTER POLICY message_select ON message USING ({MINE} AND {PEOPLE} IS TRUE)")


def downgrade() -> None:
    op.execute(f"ALTER POLICY message_select ON message USING ({MINE} AND {PEOPLE})")
