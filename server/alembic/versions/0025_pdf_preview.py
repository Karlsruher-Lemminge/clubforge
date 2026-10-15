"""PDF-Vorschau (SPEC-v2 § Dateien, F-EVT-10): Zustand der Vorschau einer Datei.

- file.preview_status: `pending` (PDF hochgeladen; gerendert wird, sobald es angehängt ist), `rendering` (der Worker
  hat die Datei an den Dienst pdfrender gegeben, seit `preview_started_at`), `ok` (Variante `preview` liegt in S3,
  `attachment.has_preview` ist gesetzt) oder `failed` (kaputt, zu groß, Zeit- oder Speicherlimit, oder nach
  `preview_attempts` = 3 Versuchen; die Datei bleibt ein normaler Anhang ohne Vorschau). NULL = keine Vorschau nötig
  (Bilder haben sie schon beim Upload, andere Dateien bekommen keine). Hängt `rendering` länger als 10 Minuten, gibt
  der Worker die Zeile wieder frei.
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
ALTER TABLE file ADD COLUMN preview_status text CHECK (preview_status IN ('pending', 'rendering', 'ok', 'failed')),
  ADD COLUMN preview_started_at timestamptz, ADD COLUMN preview_attempts integer NOT NULL DEFAULT 0;
CREATE INDEX file_preview_pending ON file (created_at) WHERE preview_status IN ('pending', 'rendering');
UPDATE file SET preview_status = 'pending' WHERE mime = 'application/pdf' AND NOT variants ? 'preview';
""")


def downgrade() -> None:
    op.execute("""DROP INDEX file_preview_pending;
ALTER TABLE file DROP COLUMN preview_status, DROP COLUMN preview_started_at, DROP COLUMN preview_attempts;""")
