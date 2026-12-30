"""Worker: Outbox-Verteiler mit Consumern (SPEC-v2 § 4.2) und das Sync-Fenster (SPEC-v2 § 2.3).

Lückenloser Verteiler: Ereignisse werden in Reihenfolge (txid, seq) gelesen, aber nur, wenn ihre Transaktion
älter ist als die älteste noch laufende (pg_snapshot_xmin). Eine reine seq-Watermark würde Ereignisse
überspringen, deren Transaktion später committet als eine mit höherer seq.
Im Spike ohne Procrastinate: ein einfacher Prozess mit LISTEN/NOTIFY und Polling.
"""

import logging
import select
import signal
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime

import psycopg
from sqlalchemy import Connection, text

from . import (
    config_history,
    documents,
    embeddings,
    late_decline,
    lifecycle,
    link_preview,
    live_location,
    meet_cohosts,
    member_sync,
    service_events,
    videos,
)
from .commands import housekeeping as command_housekeeping
from .db import engine
from .delivery import deliver_once
from .digest import digest_once
from .events import materialize_all
from .files import cleanup_previews, make_previews, purge_files
from .gcal import consume as gcal_consume
from .gcal import loop as gcal_loop
from .google_groups import loop as google_groups_loop
from .ids import uuid7
from .integrations import housekeeping as ext_housekeeping
from .login_branding import consume as login_branding
from .moderation import moderation_once
from .news import publish_due
from .notify import notifications, reminders_once
from .oidc import logout as oidc_logout
from .outbox import emit
from .plugins import linked
from .plugins import updates as plugin_updates
from .plugins.jobs import housekeeping as plugin_housekeeping
from .plugins.jobs import schedules_once
from .polls import polls_once
from .reindex import reindex_once
from .rides import consume as rides
from .webhooks import consume as webhooks
from .webhooks import deliver_once as deliver_webhooks
from .webhooks import housekeeping as webhook_housekeeping

log = logging.getLogger("clubforge.worker")
BATCH = 500
MAX_ATTEMPTS = 3  # Fehlversuche je Ereignis und Consumer, danach überspringen (event_dead_letter)


# ---------------------------------------------------------------- Consumer
# `notifications` (Regel-Matrix, SPEC.md § 5) steht in notify.py, `rides` (Terminabsage → Fahrten) in rides.py,
# `webhooks` (Integrationen von außen, SPEC-plattform § 4.4) in webhooks.py,
# `login_branding` (Vereinsmarke → Zitadel-Anmeldeseite) in login_branding.py. Langsame Consumer, die auf fremde Dienste
# warten, laufen in einem eigenen Faden (`slow_loop`), damit sie Benachrichtigungen und Zustellung nicht aufhalten.


CONSUMERS: dict[str, Callable[[Connection, object], None]] = {"notifications": notifications, "rides": rides,
                                                              "webhooks": webhooks}
CONSUMERS["link_previews"] = link_preview.consume  # nur vormerken, den Abruf machen eigene Fäden
CONSUMERS["service_responsible"] = service_events.collect_responsible  # Dienste: gebündelt melden
CONSUMERS["late_decline"] = late_decline.collect  # nur vormerken, gemeldet wird nach kurzer Ruhe
CONSUMERS["gcal"] = gcal_consume  # Google-Kalender (F-CAL-02): Einzeltermine vormerken, nur wenn eingerichtet
CONSUMERS["plugin_links"] = linked.consume  # Helferpläne: Eintragungen und Zusagen abgleichen
SLOW_CONSUMERS: dict[str, Callable[[Connection, object], None]] = {"login_branding": login_branding}


def dispatch_once(consumers: dict[str, Callable[[Connection, object], None]] | None = None) -> int:
    """Alle Consumer einmal; ein Fehler in einem Consumer hält die anderen nicht auf."""
    handled = 0
    for name, fn in (CONSUMERS if consumers is None else consumers).items():
        try:
            handled += _dispatch(name, fn)
        except Exception:
            log.exception("Fehler im Consumer %s", name)
    return handled


def _dispatch(name: str, fn: Callable[[Connection, object], None]) -> int:
    """Ein Stapel eines Consumers. Jedes Ereignis läuft in einem Savepoint: Wirft es, wird es in `event_dead_letter`
    gezählt und der Stapel endet davor (der Offset bleibt, der nächste Durchlauf versucht es erneut). Nach
    `MAX_ATTEMPTS` Fehlschlägen wird es übersprungen, damit ein einziges kaputtes Ereignis nicht alle folgenden
    aufhält (Poison Message)."""
    with engine.begin() as conn:
        off = conn.execute(text("SELECT last_txid, last_seq FROM event_consumer_offset WHERE consumer = :c "
                                "FOR UPDATE"), {"c": name}).one_or_none()
        if off is None:
            # Startwert bewusst „ab jetzt“: ein neuer Consumer spielt die Historie nicht ab (SPEC-v2 § 4.2)
            conn.execute(text("""INSERT INTO event_consumer_offset (consumer, last_txid, last_seq)
                                 SELECT :c, coalesce(max(txid), '0'::xid8), coalesce(max(seq), 0)
                                 FROM domain_event"""),
                         {"c": name})
            return 0
        rows = conn.execute(
            text("""SELECT id, type, aggregate_type, aggregate_id, actor_id, payload, occurred_at, txid, seq
                    FROM domain_event
                    WHERE (txid, seq) > (:t, :s) AND txid < pg_snapshot_xmin(pg_current_snapshot())
                    ORDER BY txid, seq LIMIT :n"""),
            {"t": off.last_txid, "s": off.last_seq, "n": BATCH},
        ).all()
        failed = set(conn.execute(text("SELECT event_id FROM event_dead_letter WHERE consumer = :c"),
                                  {"c": name}).scalars()) if rows else set()
        done = None
        for ev in rows:
            try:
                with conn.begin_nested():
                    fn(conn, ev)
            except Exception as e:  # noqa: BLE001 – jedes Ereignis für sich, der Rest des Stapels bleibt erhalten
                attempts = conn.execute(
                    text("""INSERT INTO event_dead_letter (consumer, event_id, error) VALUES (:c, :e, :err)
                            ON CONFLICT (consumer, event_id) DO UPDATE SET attempts = event_dead_letter.attempts + 1,
                              error = excluded.error, failed_at = now()
                            RETURNING attempts"""),
                    {"c": name, "e": ev.id, "err": f"{type(e).__name__}: {e}"[:500]}).scalar_one()
                if attempts < MAX_ATTEMPTS:
                    log.exception("Consumer %s: Ereignis %s (%s) fehlgeschlagen, Versuch %d", name, ev.id, ev.type,
                                  attempts)
                    break
                log.exception("Consumer %s: Ereignis %s (%s) nach %d Versuchen übersprungen", name, ev.id, ev.type,
                              attempts)
            else:
                if ev.id in failed:  # beim erneuten Versuch geklappt: kein offener Fall mehr
                    conn.execute(text("DELETE FROM event_dead_letter WHERE consumer = :c AND event_id = :e"),
                                 {"c": name, "e": ev.id})
            done = ev
        if done is not None:
            conn.execute(text("""UPDATE event_consumer_offset SET last_txid = :t, last_seq = :s, updated_at = now()
                                 WHERE consumer = :c"""), {"t": done.txid, "s": done.seq, "c": name})
    return 0 if done is None else rows.index(done) + 1


def extend_series() -> None:
    """Serien-Horizont (18 Monate) nachziehen; danach setzt refresh_windows das Sync-Fenster."""
    with engine.begin() as conn:
        n = materialize_all(conn)
    if n:
        log.info("%d Serientermine vorausberechnet", n)


def refresh_windows() -> None:
    """Sync-Fenster: Termine −30 Tage … +12 Monate, Terminvorschau heute … +90 Tage, Nachrichten 90 Tage, Glocke
    90 Tage; Aufräumen gelöschter Texte."""
    with engine.begin() as conn:
        conn.execute(text("""UPDATE occurrence SET in_window = w, updated_at = now() FROM (
                               SELECT id, (
                                   start_at >= now() - interval '30 days' AND start_at < now() + interval '12 months'
                               ) AS w
                               FROM occurrence) x WHERE occurrence.id = x.id AND occurrence.in_window <> x.w"""))
        conn.execute(text("""UPDATE message SET in_window = false, updated_at = now()
                             WHERE in_window AND created_at < now() - interval '90 days'"""))
        # Terminvorschau (0032): Fenster heute … +90 Tage nachziehen
        conn.execute(text("SELECT cf_refresh_event_preview(NULL)"))
        # gelöschte Nachrichten: Text nach 30 Tagen endgültig entfernen (F-CHAT-03 AK6)
        conn.execute(text("""UPDATE message SET deleted_body = NULL WHERE deleted_body IS NOT NULL
                             AND deleted_at < now() - interval '30 days'"""))
        # Bearbeitungsverlauf (0039) gelöschter und entfernter Nachrichten mit derselben Frist
        conn.execute(text("""DELETE FROM message_edit e USING message m WHERE m.id = e.message_id
                             AND m.deleted_at < now() - interval '30 days'"""))
        conn.execute(text("""UPDATE notification SET in_window = false, updated_at = now()
                             WHERE in_window AND created_at < now() - interval '90 days'"""))
        # Gästenamen 3 Monate nach dem Termin entfernen (SPEC.md § 10); die Zahl der Gäste bleibt
        conn.execute(text("""UPDATE commitment_guest g SET name = 'Gast', note = NULL, updated_at = now()
                             FROM occurrence o WHERE o.id = g.occurrence_id AND o.end_at < now() - interval '3 months'
                               AND (g.name <> 'Gast' OR g.note IS NOT NULL)"""))
        member_sync.cleanup(conn)


def expire_messages(batch: int = 1000) -> int:
    """Selbstlöschende Nachrichten (F-CHAT-09 AK5): abgelaufene Nachrichten hart löschen, unabhängig vom Sync-Fenster.

    Reaktionen gehen per Kaskade mit, `reply_to_id` der Antworten zeigt danach ins Leere, Glocke-Einträge
    behalten ihre Zeile, verlieren aber die Vorschau. Der Suchindex folgt der Tabelle. Pro Lauf ein Ereignis
    `MessagesExpired`; ohne abgelaufene Nachrichten bleibt es still. Idempotent."""
    total, conversations = 0, set()
    while True:
        with engine.begin() as conn:
            rows = conn.execute(text("""SELECT id, conversation_id FROM message WHERE expires_at <= now()
                                        ORDER BY expires_at LIMIT :n FOR UPDATE SKIP LOCKED"""), {"n": batch}).all()
            if not rows:
                break
            ids = [r.id for r in rows]
            conn.execute(text("SELECT cf_before_message_expiry(:i)"), {"i": ids})  # Haken für P6 (Meldungen)
            conn.execute(text("UPDATE notification SET body = NULL, updated_at = now() "
                              "WHERE message_id = ANY(:i) AND body IS NOT NULL"), {"i": ids})
            # Zustellaufträge zu abgelaufenen Nachrichten: Text weg, offene werden verworfen (F-CHAT-09)
            conn.execute(text("""UPDATE notification_delivery SET body = NULL, updated_at = now(),
                                   status = CASE WHEN status = 'pending' THEN 'suppressed' ELSE status END,
                                   reason = CASE WHEN status = 'pending' THEN 'message_expired' ELSE reason END
                                 WHERE message_id = ANY(:i)"""), {"i": ids})
            conn.execute(text("DELETE FROM message WHERE id = ANY(:i)"), {"i": ids})
            total += len(ids)
            conversations.update(r.conversation_id for r in rows)
    if total:
        with engine.begin() as conn:
            emit(conn, "MessagesExpired", "message", uuid7(), None,
                 {"count": total, "conversations": sorted(str(c) for c in conversations)})
        log.info("%d abgelaufene Nachrichten gelöscht", total)
    return total


def webhook_loop(stop: Callable[[], bool]) -> None:
    """Webhooks in einem eigenen Thread: langsame Empfänger der Integrationen halten Push und Mail nicht auf."""
    while not stop():
        try:
            if deliver_webhooks():
                continue
        except Exception:
            log.exception("Fehler bei der Zustellung von Webhooks")
        time.sleep(2)


def slow_loop(stopped: Callable[[], bool]) -> None:
    """Zweiter Faden: Anmeldeseite (Zitadel) und Neuindizierung der Suche (F-ADM-08), alle 2 s."""
    while not stopped():
        try:
            dispatch_once(SLOW_CONSUMERS)
        except Exception:
            log.exception("Fehler bei den langsamen Consumern")
        try:
            reindex_once()
        except Exception:
            log.exception("Fehler bei der Neuindizierung der Suche")
        try:
            plugin_updates.daily()  # höchstens eines je Durchlauf, seine Gesamtfrist sind 20 s
        except Exception:
            log.exception("Fehler bei der Suche nach neuen Plugin-Fassungen")
        time.sleep(2)


def preview_loop(stop: Callable[[], bool], pause: float = 5) -> None:
    """PDF-Vorschau in eigenem Faden und Takt: langsames Rendern hält Verteiler, Push und Mail nicht auf."""
    try:
        cleanup_previews()
    except Exception:
        log.exception("Fehler beim Aufräumen der PDF-Vorschau")
    while not stop():
        try:
            if make_previews():
                continue
        except Exception:
            log.exception("Fehler bei der PDF-Vorschau")
        time.sleep(pause)


def start_threads(stop: Callable[[], bool]) -> list[threading.Thread]:
    threads = [threading.Thread(target=preview_loop, args=(stop,), name="previews", daemon=True)]
    for t in threads:
        t.start()
    return threads


def _guarded(what: str, fn: Callable[[], object]) -> object:
    """Ein Job der Hauptschleife für sich: ein Fehler wird gemeldet und hält die übrigen Jobs nicht auf."""
    try:
        return fn()
    except Exception:
        log.exception("Fehler bei %s", what)
        return None


def _housekeeping() -> None:
    with engine.begin() as conn:  # vor dem Zustell-Log: Es sagt, ob der Dienst vom Entfernen weiß
        plugin_housekeeping(conn, datetime.now(UTC))
        linked.hourly(conn, datetime.now(UTC))
    with engine.begin() as conn:
        webhook_housekeeping(conn, datetime.now(UTC))
        ext_housekeeping(conn, datetime.now(UTC))  # gelöschte Erweiterungsdaten nach 30 Tagen
        service_events.housekeeping(conn, datetime.now(UTC))


def tick(last: dict[str, float]) -> bool:
    """Ein Durchlauf der Hauptschleife; True = gleich weiter (es gab etwas zu tun). Jeder Job hat einen eigenen
    Fehlerblock: ein kaputter Job darf Verteiler und die anderen Jobs nicht anhalten. Push und Mail stellt ein
    eigener Faden zu (`delivery_loop`)."""
    if time.time() - last.get("window", 0) > 3600:
        _guarded("abgelaufenen Nachrichten", expire_messages)
        _guarded("der Vorausberechnung der Serien", extend_series)
        _guarded("dem Sync-Fenster", refresh_windows)
        _guarded("dem Aufräumen von Webhooks und Erweiterungen", _housekeeping)
        last["window"] = time.time()
    if time.time() - last.get("reminders", 0) > 60:
        _guarded("Fristende oder Erinnerung der Umfragen", polls_once)  # F-POLL-03
        _guarded("dem Bündeln neuer Verantwortlicher", service_events.bundle_once)
        _guarded("dem Löschen von Dateien", purge_files)  # entfernte Anhänge, nie angehängte Uploads
        _guarded("den Termin-Erinnerungen", reminders_once)
        _guarded("dem Löschen abgelaufener Standorte", live_location.sweep_once)
        _guarded("den späten Absagen", late_decline.report_once)
        _guarded("den Zeitplänen der Plugins", schedules_once)
        _guarded("dem Anlegen der Mail-Zusammenfassungen", digest_once)  # täglich bzw. wöchentlich ab 07:00 (F-NOT-01)
        _guarded("Eskalation oder Aufbewahrung der Meldungen", moderation_once)  # nach 24 h (F-CHAT-08)
        last["reminders"] = time.time()
    # Geplante Neuigkeiten (F-NEWS-01 AK3): billig über den Teilindex; das Ereignis geht im selben Lauf raus
    if _guarded("geplanten Neuigkeiten", publish_due):
        log.info("geplante Neuigkeiten veröffentlicht")
    n = _guarded("dem Verteilen der Ereignisse", dispatch_once) or 0
    if n:
        log.info("%d Ereignisse verteilt", n)
    return bool(n)


def delivery_loop(stop: Callable[[], bool], pause: float = 1) -> None:
    """Push und Mail in eigenem Faden: ein hängender SMTP-Server oder Push-Dienst hält Verteiler und Erinnerungen
    nicht auf (SPEC-v2 § 4.6). Neue Aufträge legt der Verteiler an; der Faden schaut jede Sekunde nach."""
    while not stop():
        try:
            if deliver_once():
                continue
        except Exception:
            log.exception("Fehler bei der Zustellung")
        time.sleep(pause)


def setup_logging() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    # httpx nennt auf INFO jede Adresse: Links aus Nachrichten, Webhooks, Push-Endpunkte
    logging.getLogger("httpx").setLevel(logging.WARNING)


def main() -> None:
    setup_logging()
    stop = False

    def _stop(*_: object) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _stop)
    url = engine.url.set(drivername="postgresql").render_as_string(hide_password=False)
    listen = psycopg.connect(url, autocommit=True)
    listen.execute("LISTEN cf_outbox")
    last: dict[str, float] = {}
    start_threads(lambda: stop)
    threading.Thread(target=delivery_loop, args=(lambda: stop,), name="delivery", daemon=True).start()
    threading.Thread(target=webhook_loop, args=(lambda: stop,), name="webhooks", daemon=True).start()
    # Google-Kalender (F-CAL-02) im eigenen Faden: ein langsames oder gestörtes Google hält den Worker nicht auf
    threading.Thread(target=gcal_loop, args=(lambda: stop,), name="gcal", daemon=True).start()
    threading.Thread(target=meet_cohosts.loop, args=(lambda: stop,), name="meet-cohosts", daemon=True).start()
    threading.Thread(target=config_history.loop, args=(lambda: stop,), name="config-history", daemon=True).start()
    threading.Thread(target=documents.loop, args=(lambda: stop,), name="documents", daemon=True).start()
    threading.Thread(target=google_groups_loop, args=(lambda: stop,), name="google-groups", daemon=True).start()
    threading.Thread(target=slow_loop, args=(lambda: stop,), name="slow", daemon=True).start()
    for i in range(link_preview.THREADS):  # wartet auf fremde Seiten
        threading.Thread(target=link_preview.loop, args=(lambda: stop,), name=f"link-preview-{i}", daemon=True).start()
    videos.start_threads(lambda: stop)  # ein 4K-Video dauert Minuten
    # Wer den Zugang verliert, fliegt auch aus den Apps des Vereins; wartet auf fremde Server
    threading.Thread(target=oidc_logout.loop, args=(lambda: stop,), name="oidc", daemon=True).start()
    # Vektoren der semantischen Suche (F-SRCH-02): eigener Faden, der Dienst darf langsam sein oder fehlen
    threading.Thread(target=embeddings.loop, args=(lambda: stop,), name="embeddings", daemon=True).start()
    # Abgleich mit der Mitgliederquelle in eigenem Faden: easyVerein kann dauern, Zustellung und Verteiler laufen weiter
    member_thread: threading.Thread | None = None
    # Datenexport (die API wartet kurz darauf), stündlich Anonymisierung und Aufbewahrung (SPEC.md § 10.4/10.5)
    privacy_thread: threading.Thread | None = None
    last_lifecycle = 0.0

    def privacy_jobs() -> None:
        nonlocal last_lifecycle
        # gelöschte App-Konten: Zusagen und Fahrten sofort absagen, Mails zu Beginn und Abschluss
        jobs = [lifecycle.export_once, lifecycle.cancel_deleted, lifecycle.send_goodbyes]
        if time.time() - last_lifecycle > 3600:
            last_lifecycle = time.time()
            # command_housekeeping: Protokoll der Commands (Antwort 30 Tage, Schlüssel bis zur Schlüsselfrist)
            jobs += [lifecycle.anonymize_due, lifecycle.retention_once, command_housekeeping]
        for job in jobs:  # einzeln: Ein Fehler hält die übrigen Datenschutz-Jobs nicht auf
            try:
                job()
            except Exception:
                log.exception("Fehler bei Export, Anonymisierung oder Aufbewahrung (%s)", job.__name__)

    def member_jobs() -> None:
        try:
            member_sync.check_token()  # höchstens einmal am Tag (prüft selbst)
            member_sync.sync_once()
        except Exception:
            log.exception("Fehler beim Abgleich der Mitgliederquelle")

    log.info("Worker gestartet")
    while not stop:
        try:
            if time.time() - last.get("sync", 0) > 5 and (member_thread is None or not member_thread.is_alive()):
                member_thread = threading.Thread(target=member_jobs, name="member-sync", daemon=True)
                member_thread.start()
                last["sync"] = time.time()
            if time.time() - last.get("privacy", 0) > 1 and (privacy_thread is None or not privacy_thread.is_alive()):
                last["privacy"] = time.time()
                privacy_thread = threading.Thread(target=privacy_jobs, name="privacy", daemon=True)
                privacy_thread.start()
            if tick(last):
                continue
        except Exception:
            log.exception("Fehler im Verteiler")
            time.sleep(2)
        # warten auf NOTIFY, spätestens nach 2 s erneut prüfen (Absicherung durch Polling)
        if select.select([listen.fileno()], [], [], 2.0)[0]:
            for _ in listen.notifies(timeout=0):
                pass


if __name__ == "__main__":
    main()

