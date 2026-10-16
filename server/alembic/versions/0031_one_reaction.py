"""Höchstens eine Reaktion pro Person, an Nachrichten und an Neuigkeiten.

Eine andere Reaktion ersetzt die bisherige (`reaction.set`, `news.set_reaction`), wie in gängigen Messengern. Bestehende
Mehrfach-Reaktionen werden bereinigt: Es bleibt die jüngste (created_at, bei Gleichstand die größere ID). Danach
UNIQUE (Objekt, Person) statt (Objekt, Person, Emoji). Rechte ändern sich nicht.

Revision ID: 0031
"""

from alembic import op

revision = "0031"
down_revision = "0030"

# (Tabelle, Spalte des Objekts)
TABLES = [("message_reaction", "message_id"), ("news_reaction", "news_post_id")]


def dedupe(table: str, col: str) -> str:
    return f"""DELETE FROM {table} r USING {table} k
               WHERE k.{col} = r.{col} AND k.member_id = r.member_id AND (k.created_at, k.id) > (r.created_at, r.id)"""


def upgrade() -> None:
    for table, col in TABLES:
        op.execute(dedupe(table, col))
        op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {table}_{col}_member_id_emoji_key,"
                   f" ADD CONSTRAINT {table}_{col}_member_id_key UNIQUE ({col}, member_id)")


def downgrade() -> None:
    for table, col in TABLES:
        op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {table}_{col}_member_id_key,"
                   f" ADD CONSTRAINT {table}_{col}_member_id_emoji_key UNIQUE ({col}, member_id, emoji)")
