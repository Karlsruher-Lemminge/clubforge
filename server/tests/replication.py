"""Warten, bis PowerSync den aktuellen Stand der Datenbank repliziert hat. Nur für Tests und CI.

Direkt nach dem Seed liegen Hunderte MB WAL vor PowerSync. Die erste Replikation (Snapshot der noch leeren Datenbank)
ist dann längst fertig, `initial_replication_done` in der Diagnose also schon wahr, und PowerSync liefert Checkpoints
aus, denen Tabellen wie club_setting noch ganz fehlen. Maßgeblich ist darum die Position des Replikations-Slots: Hat
PowerSync die WAL-Position vom Start der Wartezeit bestätigt, ist alles bis dahin Geschriebene in den Buckets.

Aufruf in CI nach dem Seed: python -m tests.replication
"""

import sys
import time

from sqlalchemy import Engine, create_engine, text

SLOTS = text("""SELECT slot_name, active, pg_wal_lsn_diff(:target, confirmed_flush_lsn)::bigint AS behind
                FROM pg_replication_slots WHERE slot_name LIKE 'powersync%' ORDER BY slot_name""")


def wait_replicated(engine: Engine, timeout: float = 900) -> float:
    """Wartet, bis jeder aktive PowerSync-Slot die aktuelle WAL-Position bestätigt hat; liefert die Wartezeit in s."""
    t0 = time.monotonic()
    with engine.connect() as c:
        target = c.execute(text("SELECT pg_current_wal_lsn()::text")).scalar()
    while True:
        with engine.connect() as c:
            slots = c.execute(SLOTS, {"target": target}).all()
        active = [s for s in slots if s.active]
        if active and all(s.behind <= 0 for s in active):
            return time.monotonic() - t0
        if time.monotonic() - t0 > timeout:
            state = ", ".join(f"{s.slot_name} aktiv={s.active} zurück={s.behind} B" for s in slots) or "kein Slot"
            raise TimeoutError(f"PowerSync hat WAL-Position {target} nach {timeout:.0f} s nicht erreicht ({state})")
        time.sleep(1)


if __name__ == "__main__":
    from clubforge.config import settings

    try:
        waited = wait_replicated(create_engine(settings.db_url))
    except TimeoutError as e:
        sys.exit(str(e))
    print(f"PowerSync auf aktuellem Stand nach {waited:.0f} s")
