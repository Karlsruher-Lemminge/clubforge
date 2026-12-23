"""Bilder auf Wunsch in Originalgröße (F-CHAT-03 AK7, files.py).

Das Original ist eine weitere Variante derselben Datei (`original` neben `full` und `preview`), kein eigener Anhang:
Moderation, Löschen und Anonymisierung gelten damit ohne eigenen Weg auch dafür.

- `file.original_mime`, `file.original_size`: Format und Größe; die Größe zählt im Kontingent.
- `attachment.original_mime`: Merker für den Download, weil andere die Zeile in `file` nicht lesen. Nicht im Sync.

Revision ID: 0049
"""

from alembic import op

revision = "0049"
down_revision = "0048"


def upgrade() -> None:
    op.execute("""
ALTER TABLE file ADD COLUMN original_mime text, ADD COLUMN original_size bigint,
  ADD CONSTRAINT file_original_check CHECK ((original_mime IS NULL) = (original_size IS NULL));
ALTER TABLE attachment ADD COLUMN original_mime text;
""")


def downgrade() -> None:
    # die Objekte räumt weiter `purge_files`: `original` steht in `file.variants`
    op.execute("""
ALTER TABLE attachment DROP COLUMN original_mime;
ALTER TABLE file DROP CONSTRAINT file_original_check, DROP COLUMN original_size, DROP COLUMN original_mime;
""")
