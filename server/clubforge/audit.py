"""Audit-Log (SPEC.md F-ADM-09, F-CHAT-08 AK11): wer hat wann was geändert, mit Stand vorher und nachher.

Geschrieben wird nur über `cf_audit` (Migration 0021, SECURITY DEFINER), in derselben Transaktion wie die Änderung;
die API darf die Tabelle nicht direkt schreiben. Lesen dürfen Vereins-Admins (RLS). Aufbewahrung 2 Jahre (§ 10.4,
`moderation.housekeeping`).
"""

import json
from uuid import UUID

from sqlalchemy import Connection, text

from .ids import uuid7


def write(conn: Connection, actor: UUID | None, action: str, target_type: str | None = None,
          target_id: UUID | None = None, *, rudel_id: UUID | None = None, before: dict | None = None,
          after: dict | None = None, note: str | None = None) -> UUID:
    """Einen Eintrag schreiben. `action` ist ein stabiler Schlüssel wie `report.decide` oder `rules.update`."""
    entry = uuid7()
    conn.execute(
        text("""SELECT cf_audit(:id, :a, :act, :tt, :tid, :r, CAST(:b AS jsonb), CAST(:af AS jsonb), :n)"""),
        {"id": entry, "a": actor, "act": action, "tt": target_type, "tid": target_id, "r": rudel_id,
         "b": None if before is None else json.dumps(before, default=str),
         "af": None if after is None else json.dumps(after, default=str), "n": note})
    return entry
