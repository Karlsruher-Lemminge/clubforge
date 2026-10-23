"""Suche über Mitfahrten (F-SRCH-01 AK2): BM25-Index auf Treffpunkt und Hinweis einer Fahrt, mit demselben deutschen
Stemmer wie Termine, Nachrichten und Neuigkeiten. Die Rechte prüft weiter die RLS von `ride`. Dateinamen sucht die API
ohne Index (Wortteile, siehe `search.py`).

Revision ID: 0036
"""

from alembic import op

revision = "0036"
down_revision = "0035"


def upgrade() -> None:
    op.execute(
        "CREATE INDEX ride_search ON ride USING paradedb "
        "(id, (meeting_point::pdb.simple('stemmer=german')), (note::pdb.simple('stemmer=german')))"
    )


def downgrade() -> None:
    op.execute("DROP INDEX ride_search")
