"""Worker: Outbox-Verteiler mit Consumern (SPEC-v2 § 4.2) und das Sync-Fenster (SPEC-v2 § 2.3).

Lückenloser Verteiler: Ereignisse werden in Reihenfolge (txid, seq) gelesen, aber nur, wenn ihre Transaktion
älter ist als die älteste noch laufende (pg_snapshot_xmin). Eine reine seq-Watermark würde Ereignisse
überspringen, deren Transaktion später committet als eine mit höherer seq.
Im Spike ohne Procrastinate: ein einfacher Prozess mit LISTEN/NOTIFY und Polling.
"""

import logging
import select
import signal
import time
from collections.abc import Callable
from uuid import UUID

import psycopg
from sqlalchemy import Connection, text

from .db import engine
from .events import materialize_all
from .ids import stable, uuid7
from .outbox import emit

log = logging.getLogger("clubforge.worker")
BATCH = 500


# ---------------------------------------------------------------- Consumer


def _notify(conn: Connection, ev, recipient: UUID, title: str, body: str, url: str,
            message_id: UUID | None = None) -> None:
    # Deterministische ID: erneutes Abspielen erzeugt keine Dubletten
    conn.execute(
        text("""INSERT INTO notification (id, member_id, type, title, body, target_url, message_id)
                VALUES (:id, :m, :t, :ti, :b, :u, :msg) ON CONFLICT (id) DO NOTHING"""),
        {"id": stable("notification", ev.id, recipient), "m": recipient, "t": ev.type, "ti": title, "b": body,
         "u": url, "msg": message_id})


def rudel_notifications(conn: Connection, ev) -> None:
    """SPEC.md § 5 / F-RUD-03 AK1: Beitrittsanfrage an die Rudel-Admins, Entscheidung und Aufnahme an die Person."""
    p = ev.payload
    rudel = conn.execute(text("SELECT name FROM rudel WHERE id = :id"), {"id": ev.aggregate_id}).one_or_none()
    if rudel is None:
        return
    url = f"/rudel/{ev.aggregate_id}"
    if ev.type == "RudelJoinRequested":
        who = conn.execute(text("SELECT display_name FROM member WHERE id = :id"), {"id": p["member_id"]}).scalar_one()
        admins = conn.execute(text("SELECT member_id FROM rudel_membership WHERE rudel_id = :r AND role = 'admin'"),
                              {"r": ev.aggregate_id})
        for (admin,) in admins:
            _notify(conn, ev, admin, "Neue Beitrittsanfrage", f"{who} möchte dem Rudel {rudel.name} beitreten.", url)
    elif ev.type == "RudelJoinDecided":
        ok = p["approved"]
        _notify(conn, ev, UUID(p["member_id"]), "Beitritt bestätigt" if ok else "Beitrittsanfrage abgelehnt",
                f"{rudel.name}: " + ("Du bist jetzt Mitglied." if ok else "Deine Anfrage wurde abgelehnt."), url)
    elif ev.type == "RudelMemberAdded" and p["member_id"] != p["added_by"]:
        _notify(
            conn, ev, UUID(p["member_id"]), "Du wurdest ins Rudel geholt", f"{rudel.name}: Du bist jetzt Mitglied.", url
        )


def chat_notifications(conn: Connection, ev) -> None:
    """F-CHAT-01/03 AK4: Erwähnte Personen erfahren es immer (auch stumm), Direktnachrichten gehen an die übrigen
    Beteiligten, sofern sie nicht stummgeschaltet haben. Push und Mail folgen in P7."""
    msg = conn.execute(
        text("""SELECT m.id, m.body, m.mention_ids, m.deleted_at, c.id AS conv, c.kind, c.subject,
                       a.display_name AS author, m.author_id
                FROM message m JOIN conversation c ON c.id = m.conversation_id
                JOIN member a ON a.id = m.author_id WHERE m.id = :m"""), {"m": ev.payload["message_id"]}).one_or_none()
    if msg is None or msg.deleted_at is not None:
        return
    readers = {
        r[0] for r in conn.execute(text("SELECT cf_conversation_readers(:c)"), {"c": msg.conv})
    } - {msg.author_id}
    mentioned = readers if "*" in msg.mention_ids else {UUID(x) for x in msg.mention_ids if x != "*"} & readers
    url, snippet = f"/chats/{msg.conv}", msg.body[:140]
    for r in sorted(mentioned, key=str):
        _notify(conn, ev, r, f"{msg.author} hat dich erwähnt", snippet, url, msg.id)
    if msg.kind == "dm":
        muted_rows = conn.execute(
            text("SELECT member_id FROM conversation_participant WHERE conversation_id = :c AND muted"),
            {"c": msg.conv})
        muted = {r[0] for r in muted_rows}
        title = f"Neue Nachricht von {msg.author}" + (f" in {msg.subject}" if msg.subject else "")
        for r in sorted(readers - mentioned - muted, key=str):
            _notify(conn, ev, r, title, snippet, url, msg.id)


def notifications(conn: Connection, ev) -> None:
    """Regeln aus SPEC.md § 5, im Spike: Zusage für mich gesetzt, Nachgerückt (in die Glocke), Rudel-Beitritt."""
    p = ev.payload
    if ev.type.startswith("Rudel"):
        return rudel_notifications(conn, ev)
    if ev.type == "MessagePosted":
        return chat_notifications(conn, ev)
    if ev.type == "CommitmentChanged" and p.get("set_by") and p["set_by"] != p["member_id"]:
        recipient = UUID(p["member_id"])
        title = "Zusage für dich gesetzt"
        body = {"going": "Dabei", "maybe": "Vielleicht", "declined": "Nicht dabei",
                "waitlist": "Warteliste"}.get(p["status"], p["status"])
    elif ev.type == "WaitlistPromoted":
        recipient = UUID(p["member_id"])
        title, body = "Du bist nachgerückt", "Ein Platz ist frei geworden – du bist jetzt dabei."
    else:
        return
    occ = conn.execute(
        text("""SELECT o.id, coalesce(o.title_override, e.title) AS title FROM occurrence o
                JOIN event e ON e.id = o.event_id WHERE o.id = :id"""), {"id": ev.aggregate_id}
    ).one_or_none()
    # Deterministische ID: erneutes Abspielen erzeugt keine Dubletten
    conn.execute(
        text("""INSERT INTO notification (id, member_id, type, title, body, target_url)
                VALUES (:id, :m, :t, :ti, :b, :u) ON CONFLICT (id) DO NOTHING"""),
        {"id": stable("notification", ev.id, recipient), "m": recipient, "t": ev.type,
         "ti": title, "b": f"{occ.title if occ else 'Termin'}: {body}",
         "u": f"/termin/{ev.aggregate_id}"},
    )


CONSUMERS: dict[str, Callable[[Connection, object], None]] = {"notifications": notifications}


def dispatch_once() -> int:
    handled = 0
    for name, fn in CONSUMERS.items():
        with engine.begin() as conn:
            off = conn.execute(text("SELECT last_txid, last_seq FROM event_consumer_offset WHERE consumer = :c "
                                    "FOR UPDATE"), {"c": name}).one_or_none()
            if off is None:
                # Startwert bewusst „ab jetzt“: ein neuer Consumer spielt die Historie nicht ab (SPEC-v2 § 4.2)
                conn.execute(text("""INSERT INTO event_consumer_offset (consumer, last_txid, last_seq)
                                     SELECT :c, coalesce(max(txid), '0'::xid8), coalesce(max(seq), 0)
                                     FROM domain_event"""),
                             {"c": name})
                continue
            rows = conn.execute(
                text("""SELECT id, type, aggregate_type, aggregate_id, actor_id, payload, txid, seq FROM domain_event
                        WHERE (txid, seq) > (:t, :s) AND txid < pg_snapshot_xmin(pg_current_snapshot())
                        ORDER BY txid, seq LIMIT :n"""),
                {"t": off.last_txid, "s": off.last_seq, "n": BATCH},
            ).all()
            for ev in rows:
                fn(conn, ev)
            if rows:
                conn.execute(text("""UPDATE event_consumer_offset SET last_txid = :t, last_seq = :s, updated_at = now()
                                     WHERE consumer = :c"""), {"t": rows[-1].txid, "s": rows[-1].seq, "c": name})
            handled += len(rows)
    return handled


def extend_series() -> None:
    """Serien-Horizont (18 Monate) nachziehen; danach setzt refresh_windows das Sync-Fenster."""
    with engine.begin() as conn:
        n = materialize_all(conn)
    if n:
        log.info("%d Serientermine vorausberechnet", n)


def refresh_windows() -> None:
    """Sync-Fenster: Termine −30 Tage … +12 Monate, Nachrichten 90 Tage, Glocke 90 Tage; Aufräumen gelöschter Texte."""
    with engine.begin() as conn:
        conn.execute(text("""UPDATE occurrence SET in_window = w, updated_at = now() FROM (
                               SELECT id, (
                                   start_at >= now() - interval '30 days' AND start_at < now() + interval '12 months'
                               ) AS w
                               FROM occurrence) x WHERE occurrence.id = x.id AND occurrence.in_window <> x.w"""))
        conn.execute(text("""UPDATE message SET in_window = false, updated_at = now()
                             WHERE in_window AND created_at < now() - interval '90 days'"""))
        # gelöschte Nachrichten: Text nach 30 Tagen endgültig entfernen (F-CHAT-03 AK6)
        conn.execute(text("""UPDATE message SET deleted_body = NULL WHERE deleted_body IS NOT NULL
                             AND deleted_at < now() - interval '30 days'"""))
        conn.execute(text("""UPDATE notification SET in_window = false, updated_at = now()
                             WHERE in_window AND created_at < now() - interval '90 days'"""))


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
            conn.execute(text("DELETE FROM message WHERE id = ANY(:i)"), {"i": ids})
            total += len(ids)
            conversations.update(r.conversation_id for r in rows)
    if total:
        with engine.begin() as conn:
            emit(conn, "MessagesExpired", "message", uuid7(), None,
                 {"count": total, "conversations": sorted(str(c) for c in conversations)})
        log.info("%d abgelaufene Nachrichten gelöscht", total)
    return total


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    stop = False

    def _stop(*_: object) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _stop)
    url = engine.url.set(drivername="postgresql").render_as_string(hide_password=False)
    listen = psycopg.connect(url, autocommit=True)
    listen.execute("LISTEN cf_outbox")
    last_window = 0.0
    log.info("Worker gestartet")
    while not stop:
        try:
            if time.time() - last_window > 3600:
                expire_messages()
                extend_series()
                refresh_windows()
                last_window = time.time()
            n = dispatch_once()
            if n:
                log.info("%d Ereignisse verteilt", n)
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

