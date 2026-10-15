"""Audit-Log (SPEC.md F-ADM-09): wer hat wann was geändert, mit Stand vorher und nachher.

Platzhalter mit derselben Schnittstelle wie in der Moderation (feat/moderation, Migration 0021: Tabelle audit_log,
Funktion cf_audit). Bis zum Zusammenführen schreibt er nur ins Log; danach ersetzt deren Modul diese Datei, die
Aufrufe bleiben unverändert.
"""

import json
import logging
from uuid import UUID

from sqlalchemy import Connection

from .ids import uuid7

log = logging.getLogger("clubforge.audit")


def write(conn: Connection, actor: UUID | None, action: str, target_type: str | None = None,
          target_id: UUID | None = None, *, rudel_id: UUID | None = None, before: dict | None = None,
          after: dict | None = None, note: str | None = None) -> UUID:
    """Einen Eintrag schreiben. `action` ist ein stabiler Schlüssel wie `member_source.update`."""
    entry = uuid7()
    log.info("audit %s", json.dumps({"id": entry, "actor": actor, "action": action, "target_type": target_type,
                                     "target_id": target_id, "rudel_id": rudel_id, "before": before, "after": after,
                                     "note": note}, default=str))
    return entry
