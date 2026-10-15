"""PDF-Vorschau (SPEC-v2 § Dateien, F-EVT-10): Zustand der Vorschau einer Datei.

- file.preview_status: `pending` (PDF hochgeladen, der Worker rendert die erste Seite mit pdftoppm), `ok` (Variante
  `preview` liegt in S3, `attachment.has_preview` ist gesetzt) oder `failed` (kaputt, zu groß, Zeit- oder
  Speicherlimit; die Datei bleibt ein normaler Anhang ohne Vorschau). NULL = keine Vorschau nötig (Bilder haben sie
  schon beim Upload, andere Dateien bekommen keine).
- Vorhandene PDFs ohne Vorschau werden nachgeholt (`pending`).

Rein ergänzend: keine vorhandene Funktion, kein vorhandener Constraint wird ersetzt. Die Karten (SPEC.md § 8.8)
brauchen keine Migration: `place` hat `lat`/`lon` schon (0006).

Revision ID: 0025
"""

from alembic import op

revision = "0025"
down_revision = "0022"  # vorläufig (Vorgänger auf feat/karten): wird bei der Integration auf "0024" umgekettet


def upgrade() -> None:
    op.execute("""
ALTER TABLE file ADD COLUMN preview_status text CHECK (preview_status IN ('pending', 'ok', 'failed'));
CREATE INDEX file_preview_pending ON file (created_at) WHERE preview_status = 'pending';
UPDATE file SET preview_status = 'pending' WHERE mime = 'application/pdf' AND NOT variants ? 'preview';
""")


def downgrade() -> None:
    op.execute("DROP INDEX file_preview_pending; ALTER TABLE file DROP COLUMN preview_status;")
