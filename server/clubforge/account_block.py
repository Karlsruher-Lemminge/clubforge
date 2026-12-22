"""Sperreinträge gelöschter App-Konten (Migration 0050, Entwurf Store-Reife § 4.4).

Wer sein App-Konto löscht, bleibt im Verein und steht weiter in der Mitgliederquelle. Damit der Abgleich die Person
nicht neu anlegt, bleibt ein HMAC ihrer externen ID, ohne externe ID einer je Adresse. Ohne CF_SECRET_KEY lässt sich
daraus niemand erkennen; `key_id` zeigt, mit welchem Schlüssel ein Eintrag entstand (nach einem Wechsel ist er unlesbar
und verfällt nicht still, siehe `member_sync.plan`). App- und Schreibsperren stehen am Eintrag, damit Löschen und
Zurückkommen sie nicht abwäscht.
"""

import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from uuid import UUID

from sqlalchemy import Connection, text

from . import audit, keys
from .config import settings
from .ids import uuid7


@lru_cache(maxsize=4)
def _key(secret: str) -> bytes:  # `secret` nur als Schlüssel des Zwischenspeichers
    return keys.derived_fernet_key("app-account-block")


def _mac(kind: str, value: str) -> str:
    return hmac.new(_key(settings.secret_key), f"{kind}|{value}".encode(), hashlib.sha256).hexdigest()


def key_id() -> str:
    return _mac("key", "")[:16]


def ext_hash(external_id: str) -> str:
    return _mac("ext", external_id.strip())


def mail_hash(address: str) -> str:
    return _mac("mail", address)


@dataclass(frozen=True)
class Block:
    id: UUID
    ext_hash: str | None = None
    mail_hashes: frozenset[str] = frozenset()
    released: bool = False
    readable: bool = True


def load(conn: Connection) -> list[Block]:
    now = key_id()
    return [Block(r.id, r.ext_hash, frozenset(r.mail_hashes), r.released_at is not None, r.key_id == now)
            for r in conn.execute(text("SELECT id, key_id, ext_hash, mail_hashes, released_at "
                                       "FROM app_account_block ORDER BY id"))]


def create(conn: Connection, member_id: UUID, external_id: str | None) -> bool:
    """Eintrag für eine Person anlegen, bevor ihre Angaben und Maßnahmen gelöscht werden. Ohne externe ID und
    ohne Adresse kann der Abgleich sie nicht wiedererkennen: kein Eintrag."""
    mails = [] if external_id else conn.execute(
        text("SELECT email_normalized FROM member_email WHERE member_id = :m"), {"m": member_id}).scalars().all()
    if not external_id and not mails:
        return False
    m = conn.execute(text("SELECT app_blocked_at, app_blocked_reason FROM member WHERE id = :m"),
                     {"m": member_id}).one()
    sanctions = conn.execute(text("""
        SELECT coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'rudel_id', rudel_id, 'until', until,
                                                     'reason', reason, 'created_by', created_by,
                                                     'created_at', created_at) ORDER BY created_at), '[]')
        FROM member_sanction WHERE member_id = :m AND kind IN ('mute', 'block') AND lifted_at IS NULL
          AND (until IS NULL OR until > now())"""), {"m": member_id}).scalar_one()
    conn.execute(text("""INSERT INTO app_account_block (id, key_id, ext_hash, mail_hashes, app_blocked_at,
                                                        app_blocked_reason, sanctions)
                         VALUES (gen_random_uuid(), :k, :x, :e, :b, :r, CAST(:s AS jsonb))"""),
                 {"k": key_id(), "x": ext_hash(external_id) if external_id else None,
                  "e": [mail_hash(a) for a in mails], "b": m.app_blocked_at, "r": m.app_blocked_reason,
                  "s": json.dumps(sanctions)})
    return True


def learn(conn: Connection, block_id: UUID, external_id: str) -> None:
    """Über eine Adresse erkannt: ab jetzt zählt die externe ID, damit eine geänderte Adresse nichts mehr ausmacht."""
    conn.execute(text("UPDATE app_account_block SET ext_hash = :x, mail_hashes = '{}' WHERE id = :id"),
                 {"x": ext_hash(external_id), "id": block_id})


def give_back(conn: Connection, block_id: UUID, member_id: UUID) -> None:
    """Zurückgeholte Person ist wieder angelegt: bestehende Sperren übertragen (ohne neue Mitteilung), Eintrag
    löschen."""
    b = conn.execute(text("DELETE FROM app_account_block WHERE id = :id RETURNING *"), {"id": block_id}).one()
    n = 0
    for s in b.sanctions:
        if s["until"] and datetime.fromisoformat(s["until"]) <= datetime.now().astimezone():
            continue
        conn.execute(text("""INSERT INTO member_sanction (id, member_id, kind, rudel_id, until, reason, created_by,
                                                          created_at)
                             VALUES (:id, :m, :k, :r, :u, :t, :by, :at)"""),
                     {"id": uuid7(), "m": member_id, "k": s["kind"], "r": s["rudel_id"], "u": s["until"],
                      "t": s["reason"], "by": s["created_by"], "at": s["created_at"]})
        n += 1
    if b.app_blocked_at is not None:
        conn.execute(text("""UPDATE member SET app_blocked_at = :b, app_blocked_reason = :r, updated_at = now()
                             WHERE id = :m"""), {"b": b.app_blocked_at, "r": b.app_blocked_reason, "m": member_id})
    audit.write(conn, None, "app_account.returned", "member", member_id,
                after={"app_blocked": b.app_blocked_at is not None, "sanctions": n})
