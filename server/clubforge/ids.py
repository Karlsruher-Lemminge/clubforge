"""IDs: UUIDv7 (zeitlich sortierbar) und deterministische UUIDv5 (SPEC-v2 § 2.6)."""

import os
import time
import uuid

NAMESPACE = uuid.UUID("6f2b8d0e-3c1a-4e57-9a51-0c1f0b7d2a10")


def uuid7() -> uuid.UUID:
    ms = time.time_ns() // 1_000_000
    rand_a = int.from_bytes(os.urandom(2), "big") & 0xFFF
    rand_b = int.from_bytes(os.urandom(8), "big") & ((1 << 62) - 1)
    value = (ms & ((1 << 48) - 1)) << 80 | 0x7 << 76 | rand_a << 64 | 0b10 << 62 | rand_b
    return uuid.UUID(int=value)


def stable(*parts: object) -> uuid.UUID:
    """Deterministische ID aus mehreren Teilen, z. B. für Reaktionen oder Benachrichtigungen."""
    return uuid.uuid5(NAMESPACE, "/".join(str(p) for p in parts))


def seed_group_dm_id(name: str) -> uuid.UUID:
    """Feste ID einer Gruppen-DM der Testdaten, in der Form zufälliger IDs: Berechnete (UUIDv5) lehnt der Chat bei
    Gruppen ab (`chats._own_id`)."""
    low = stable("dm-group", name).int & ((1 << 76) - 1)
    return uuid.UUID(int=1_767_225_600_000 << 80 | 0x7 << 76 | low)
