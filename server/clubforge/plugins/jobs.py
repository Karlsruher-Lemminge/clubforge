"""Aufgaben des Workers für Plugins: stündlich aufräumen (Schnittstellen § 2 und § 9.1), jede Minute der Zeitplan."""

import logging
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import Connection, text

from .. import audit, club_config
from ..db import engine
from ..outbox import emit
from .admin import TOKEN_WARN
from .scopes import ALWAYS_SENT, LAST_SENT

log = logging.getLogger("clubforge.plugins")
TZ = ZoneInfo("Europe/Berlin")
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


def last_due(s: dict, now: datetime) -> datetime:
    """Letzter Zeitpunkt des Zeitplans `s` (Manifest `schedule`) bis `now`. Gibt es die Uhrzeit an einem Tag wegen der
    Zeitumstellung nicht, gilt der Augenblick, den zoneinfo daraus macht; doppelte zählen einmal."""
    hour, minute = map(int, s["at"].split(":"))
    if s["every"] == "hour":  # in Weltzeit, sonst verschwände bei der Umstellung im Herbst eine Stunde
        at = now.astimezone(UTC).replace(minute=minute, second=0, microsecond=0)
        return at if at <= now else at - timedelta(hours=1)
    day = now.astimezone(TZ).date()
    while True:
        fits = {"day": True, "week": day.isoweekday() == s.get("weekday"), "month": day.day == s.get("day")}[s["every"]]
        at = datetime.combine(day, time(hour, minute), TZ).astimezone(UTC)
        if fits and at <= now:
            return at
        day -= timedelta(days=1)


def run_schedules(conn: Connection, now: datetime) -> int:
    """`PluginScheduled` für fällige Zeiten. Nach einem Ausfall kommt nur die letzte versäumte, und ein neuer Zeitplan
    beginnt mit seiner nächsten Zeit statt sofort."""
    on = club_config.modules(club_config.load(conn))
    if not on["integrations"]:
        return 0
    rows = conn.execute(text("""
        SELECT p.id, p.slug, p.account_id, v.manifest->'schedule' AS schedule FROM plugin p
        JOIN plugin_version v ON v.id = p.active_version
        WHERE p.status = 'enabled' AND p.service_url IS NOT NULL AND jsonb_array_length(v.manifest->'schedule') > 0
        ORDER BY p.id FOR UPDATE OF p SKIP LOCKED""")).all()
    n = 0
    for r in rows:
        ids = [s["id"] for s in r.schedule]
        conn.execute(text("DELETE FROM plugin_schedule_run WHERE plugin_id = :p AND NOT schedule_id = ANY(:i)"),
                     {"p": r.id, "i": ids})
        for s in r.schedule:
            due = last_due(s, now)
            plan = "|".join(str(s.get(k)) for k in ("every", "at", "weekday", "day"))  # geändert: wie neu
            was = conn.execute(text("""SELECT due_at, plan FROM plugin_schedule_run
                                       WHERE plugin_id = :p AND schedule_id = :i"""), {"p": r.id, "i": s["id"]}).first()
            if was is not None and was.plan == plan and was.due_at >= due:
                continue
            conn.execute(text("""INSERT INTO plugin_schedule_run (plugin_id, schedule_id, plan, due_at)
                                 VALUES (:p, :i, :pl, :d) ON CONFLICT (plugin_id, schedule_id)
                                 DO UPDATE SET plan = excluded.plan, due_at = excluded.due_at"""),
                         {"p": r.id, "i": s["id"], "pl": plan, "d": due})
            if was is not None and was.plan == plan:
                emit(conn, "PluginScheduled", "plugin", r.id, None,
                     {"account_id": r.account_id, "slug": r.slug, "schedule": s["id"],
                      "due_at": due.isoformat(timespec="milliseconds")})
                n += 1
    return n


def schedules_once() -> int:
    with engine.begin() as conn:
        return run_schedules(conn, datetime.now(UTC))


def housekeeping(conn: Connection, now: datetime) -> None:
    if n := purge_removed(conn, now):
        log.info("%d entfernte Plugins gelöscht", n)
    end_hooks(conn)
    token_notices(conn, now)
    # Ungeprüfte Einsendungen aus öffentlichen Formularen, Frist je Formular
    conn.execute(text("DELETE FROM plugin_submission WHERE expires_at < :t"), {"t": now})
