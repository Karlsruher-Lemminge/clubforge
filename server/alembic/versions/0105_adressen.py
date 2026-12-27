"""Englische Seitenadressen: gespeicherte Benachrichtigungen führen auf die neuen.

Die Adressen der App sind seit dieser Fassung englisch (`/events/<id>` statt `/termin/<id>`), Weiterleitungen gibt es
nicht. Links in der Glocke und in offenen Zustellungen liegen als Text in der Datenbank und liefen sonst ins Leere.

Revision ID: 0105
"""

from alembic import op

revision = "0105"
down_revision = "0104"
branch_labels = None
depends_on = None

# Erst die Unterseiten, dann die Seiten; jeweils bis zum nächsten Zeichen, das keinen Namen fortsetzt
SUB = {
    "termin": {"bearbeiten": "edit", "neu": "new"},
    "neuigkeiten": {"bearbeiten": "edit", "neu": "new"},
    "chats": {"umfragen": "polls", "umfrage": "poll", "archiv": "archive"},
    "profil": {"anmeldewege": "sign-in", "benachrichtigungen": "notifications", "daten": "data", "geraete": "devices",
               "meldungen": "reports", "programme": "programs", "regeln": "rules"},
    "admin": {"fehlerberichte": "problem-reports", "integrationen": "integrations",
              "loeschanfragen": "deletion-requests", "meldungen": "reports", "mitgliederquelle": "member-source",
              "mitglieder": "members", "protokoll": "audit-log", "videotreffen": "video-meetings"},
}
TOP = {"termin": "events", "rudel": "groups", "neuigkeiten": "news", "profil": "profile", "kalender": "calendar",
       "meldungen": "reports", "erweiterung": "plugin", "einsendungen": "submissions", "verzeichnis": "members",
       "verein": "club", "glocke": "notifications", "vorschau": "preview"}


def _pairs() -> list[tuple[str, str]]:
    end = "(?![A-Za-z0-9_-])"
    pairs = [(f"^/{a}/{b}{end}", f"/{a}/{c}") for a, subs in SUB.items() for b, c in subs.items()]
    pairs += [(f"^/{a}{end}", f"/{b}") for a, b in TOP.items()]
    return [*pairs, (r"([?&])ziel=", r"\1target=")]


def upgrade() -> None:
    for table in ("notification", "notification_delivery"):
        value = "target_url"
        for old, new in _pairs():
            value = f"regexp_replace({value}, '{old}', '{new}')"
        op.execute(f"UPDATE {table} SET target_url = {value} WHERE target_url IS DISTINCT FROM {value}")


def downgrade() -> None:
    """Bleibt englisch: Die alte Fassung zeigt für diese Einträge „nicht gefunden“, verloren geht nichts."""
