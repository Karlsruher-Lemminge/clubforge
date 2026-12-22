"""Stündliche Aufgaben des Workers für Plugins (Schnittstellen § 2 und § 9.1)."""

import logging
from datetime import datetime, timedelta

from sqlalchemy import Connection, text

from .. import audit, club_config
from ..outbox import emit
from .admin import TOKEN_WARN
from .scopes import ALWAYS_SENT, LAST_SENT

log = logging.getLogger("clubforge.plugins")
GIVE_UP = timedelta(days=8)  # nur falls der Verteiler `PluginUninstalled` nie verarbeitet


def purge_removed(conn: Connection, now: datetime) -> int:
    """Entfernte Plugins samt Dienstkonto löschen, sobald die letzte Zustellung erledigt oder gescheitert ist. An dem
    Konto hängen Abo und Zustellungen (ON DELETE CASCADE), früher gelöscht erführe der Dienst nichts."""
    rows = conn.execute(text("""
        SELECT p.id, p.account_id, a.name,
               (SELECT d.status FROM webhook_delivery d
                WHERE d.account_id = p.account_id AND d.event_type = 'PluginUninstalled' LIMIT 1) AS last
        FROM plugin p JOIN service_account a ON a.id = p.account_id
        WHERE p.status = 'removing'
          AND NOT EXISTS (SELECT 1 FROM webhook_delivery d WHERE d.account_id = p.account_id AND d.status = 'pending')
          AND (p.updated_at < :old
               OR NOT EXISTS (SELECT 1 FROM webhook_subscription s WHERE s.account_id = p.account_id)
               OR EXISTS (SELECT 1 FROM webhook_delivery d
                          WHERE d.account_id = p.account_id AND d.event_type = 'PluginUninstalled'))
        FOR UPDATE OF p SKIP LOCKED"""), {"old": now - GIVE_UP}).all()
    for r in rows:
        conn.execute(text("DELETE FROM plugin WHERE id = :p"), {"p": r.id})
        conn.execute(text("DELETE FROM service_account WHERE id = :a"), {"a": r.account_id})
        audit.write(conn, None, "plugin.removed", "plugin", r.id, note=r.name,
                    after={"service_informed": None if r.last is None else r.last == "sent"})
    return len(rows)


def end_hooks(conn: Connection) -> int:
    """Hat die aktive Fassung keinen Dienst mehr (`admin._sync`), das Abo löschen, sobald seine letzten Hinweise
    zugestellt oder gescheitert sind und der Verteiler alle bisherigen Ereignisse gesehen hat."""
    return conn.execute(text("""
        DELETE FROM webhook_subscription s USING plugin p
        WHERE p.account_id = s.account_id AND p.status <> 'removing' AND s.event_types <@ CAST(:last AS text[])
          AND NOT EXISTS (SELECT 1 FROM webhook_delivery d WHERE d.subscription_id = s.id AND d.status = 'pending')
          AND NOT EXISTS (SELECT 1 FROM domain_event e JOIN event_consumer_offset o ON o.consumer = 'webhooks'
                          WHERE e.type = ANY(:always) AND (e.txid, e.seq) > (o.last_txid, o.last_seq))"""),
                        {"last": sorted(LAST_SENT), "always": sorted(ALWAYS_SENT)}).rowcount


def token_notices(conn: Connection, now: datetime) -> int:
    """Einmal je Token melden, dass es in den nächsten 30 Tagen abläuft. Es zählt das am längsten gültige: Nach einem
    Wechsel läuft das alte absichtlich aus."""
    if not club_config.modules(club_config.load(conn))["integrations"]:
        return 0
    rows = conn.execute(text("""
        SELECT DISTINCT ON (p.id) p.id, p.slug, v.manifest->'name' AS name, t.id AS token, t.expires_at
        FROM plugin p JOIN plugin_version v ON v.id = p.active_version
        JOIN service_token t ON t.account_id = p.account_id AND t.revoked_at IS NULL
        WHERE p.status = 'enabled' ORDER BY p.id, t.expires_at DESC"""), {}).all()
    n = 0
    for r in rows:
        if r.expires_at > now + TOKEN_WARN or conn.execute(
                text("SELECT 1 FROM domain_event WHERE type = 'PluginTokenExpiring' AND aggregate_id = :t"),
                {"t": r.token}).first():
            continue
        emit(conn, "PluginTokenExpiring", "service_token", r.token, None,
             {"plugin_id": r.id, "slug": r.slug, "name": r.name, "expires_at": r.expires_at.isoformat()})
        n += 1
    return n


def housekeeping(conn: Connection, now: datetime) -> None:
    if n := purge_removed(conn, now):
        log.info("%d entfernte Plugins gelöscht", n)
    end_hooks(conn)
    token_notices(conn, now)
