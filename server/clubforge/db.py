"""Datenbankzugriff. Die API verbindet sich als cf_api (ohne BYPASSRLS) und setzt pro Transaktion
app.member_id, damit RLS greift (SPEC-v2 § 4.4)."""

from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from sqlalchemy import Connection, create_engine, text

from .config import settings

engine = create_engine(settings.db_url, pool_size=10, max_overflow=10, pool_pre_ping=True,
                       hide_parameters=True)  # Fehlermeldungen im Log nennen keine Werte (Adressen, Texte)


@contextmanager
def tx(member_id: UUID | None = None) -> Iterator[Connection]:
    """Eine Transaktion; mit member_id im RLS-Kontext dieses Mitglieds."""
    with engine.begin() as conn:
        if member_id is not None:
            conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member_id)})
        yield conn
