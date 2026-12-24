"""Domain Events in derselben Transaktion wie die Fachdaten (SPEC-v2 § 4.2, Katalog § 4.6)."""

import json
from contextvars import ContextVar
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Connection, text

from .ids import uuid7


@dataclass(frozen=True)
class Via:
    """Worüber eine Änderung kam, wenn nicht aus der App: ein persönlicher Key (später ein Assistent). Steht im Ereignis
    und mit `operation` und Ziel im Audit-Log (`commands.run`)."""

    kind: str
    id: UUID
    name: str
    operation: str
    target_type: str
    target_id: UUID

    def public(self) -> dict:
        return {"kind": self.kind, "id": str(self.id), "name": self.name}


via: ContextVar[Via | None] = ContextVar("cf_via", default=None)


def emit(conn: Connection, type_: str, aggregate_type: str, aggregate_id: UUID, actor_id: UUID | None,
         payload: dict) -> None:
    if (v := via.get()) is not None:
        payload = {**payload, "via": v.public()}
    conn.execute(
        text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, actor_id, payload)
                VALUES (:id, :t, :at, :aid, :actor, CAST(:p AS jsonb))"""),
        {"id": uuid7(), "t": type_, "at": aggregate_type, "aid": aggregate_id, "actor": actor_id,
         "p": json.dumps(payload, default=str)},
    )
    conn.execute(text("SELECT pg_notify('cf_outbox', '')"))
