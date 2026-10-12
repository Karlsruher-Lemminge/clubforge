"""Domain Events in derselben Transaktion wie die Fachdaten (SPEC-v2 § 4.2, Katalog § 4.6)."""

import json
from uuid import UUID

from sqlalchemy import Connection, text

from .ids import uuid7


def emit(conn: Connection, type_: str, aggregate_type: str, aggregate_id: UUID, actor_id: UUID | None,
         payload: dict) -> None:
    conn.execute(
        text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, actor_id, payload)
                VALUES (:id, :t, :at, :aid, :actor, CAST(:p AS jsonb))"""),
        {"id": uuid7(), "t": type_, "at": aggregate_type, "aid": aggregate_id, "actor": actor_id,
         "p": json.dumps(payload, default=str)},
    )
    conn.execute(text("SELECT pg_notify('cf_outbox', '')"))
