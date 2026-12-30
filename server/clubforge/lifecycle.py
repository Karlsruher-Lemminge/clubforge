"""Lebenszyklus der Daten im Worker (SPEC.md § 10.4/10.5): Anonymisierung nach Austritt, Aufbewahrungsfristen, Export.

Anonymisierung 30 Tage nach `deactivated_at` (Abgleich mit der Quelle oder Status von Hand, Trigger aus 0027): Name
„Ehemaliges Mitglied“, Profilfelder, Adressen, Einstellungen und Rudel-Mitgliedschaften weg, künftige Zusagen und
Mitfahrten entfernt (über dieselben Ereignisse wie in der App: Fahrer:in und Mitfahrende werden benachrichtigt, von der
Warteliste rückt nach), Sitzungen, Push und iCal weg. Danach die Zitadel-Konten (auch aus member_identity): Bis sie
gelöscht sind, merkt sie ein offener Konflikt `provisioning`; scheitert Zitadel, versucht der nächste Lauf es erneut.
Nachrichten bleiben ohne Personenbezug; mit dem Wunsch nach Art. 17 (Löschanfrage) wird ihr Inhalt gelöscht, der
Platzhalter „Nachricht gelöscht“ bleibt. Wer innerhalb der Frist wieder eintritt, ist aktiv und fällt aus der Auswahl
(unter der Sperre des Abgleichs erneut geprüft). Jede Person in eigener Transaktion, `anonymized_at` macht den Lauf
idempotent.

Wer nur das App-Konto löscht (`member.app_deletion_at`, Migration 0050), durchläuft nach 30 Tagen denselben Weg, bleibt
aber im Verein: Ein Sperreintrag (`account_block`) hält den Abgleich davon ab, die Person neu anzulegen.

Aufbewahrung, soweit nicht schon anderswo erledigt (Verzeichnis in docs/betrieb/datenschutz.md): Glocke und
Zustellaufträge 90 Tage, Sitzungen 90 Tage nach Ablauf, Zusagen 24 Monate nach dem Termin aggregiert
(occurrence_stats bleibt), Fehlerberichte 90 Tage, erledigte Löschanfragen 2 Jahre, Exporte nach Ablauf.
"""

import io
import json
import logging
import time
import zipfile
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from . import account_block, attendance, audit, club_config
from .commands import COMMITMENT_RETENTION, _promote_waitlist, _recount
from .config import settings
from .db import engine
from .forget_name import ANON_NAME, forget_name
from .i18n import member_locale, t
from .ids import uuid7
from .mail import MailPermanentError, build_notice_mail, send_mail
from .member_sync import deactivate_access, forget
from .notify_model import TZ, fmt_when
from .outbox import emit
from .rides import RideCancel, RideRef, ride_cancel, ride_leave
from .zitadel import Zitadel, ZitadelError, ZitadelMissing

log = logging.getLogger("clubforge.lifecycle")

ANON_FIRST, ANON_LAST = "Ehemaliges", "Mitglied"
ANONYMIZE_AFTER = timedelta(days=30)
GOODBYE_TTL = timedelta(days=7)
RETRY_AFTER_S = 600
_retry_at: dict[UUID, float] = {}  # cancel_deleted: gescheiterte Personen und ihr nächster Versuch
EXPORT_TTL = timedelta(hours=48)
EVENT_RETENTION = timedelta(days=396)  # 13 Monate (SPEC-v2 § 4.2)

# Tabellen mit Zeilen nur dieser Person, die mit der Anonymisierung wegfallen
OWN_ROWS = ["member_profile_field", "consent_log", "member_email", "member_setting", "notification_pref",
            "rudel_notification_pref", "event_notification_pref", "member_block", "member_department", "member_role",
            "rudel_join_request", "notification", "notification_delivery", "push_subscription", "ical_token",
            "session", "export_job", "member_mail_state", "member_identity", "login_ticket", "rules_acceptance",
            "command_log", "plugin_role", "plugin_consent", "plugin_session", "problem_report", "attendance_withdrawn",
            "access_grant", "personal_key", "personal_change", "oauth_code", "oauth_connection",
            "plugin_mute", "plugin_notice", "plugin_notice_to", "oidc_code", "oidc_login", "oidc_subject",
            "poll_ballot", "meet_space", "meet_cohost", "email_owner", "late_decline", "read_receipt",
            "live_location", "member_trait", "second_factor", "second_factor_code", "second_factor_grace"]


# ---------------------------------------------------------------- Anonymisierung


def due(conn: Connection, now: datetime) -> list[UUID]:
    """Austritt oder gelöschtes App-Konto (Migration 0050) vor 30 Tagen; treffen beide zu, zählt das frühere."""
    return list(conn.execute(text("""
        SELECT id FROM member WHERE anonymized_at IS NULL
          AND ((status = 'inactive' AND deactivated_at <= :cut) OR app_deletion_at <= :cut)
        ORDER BY least(deactivated_at, app_deletion_at)"""), {"cut": now - ANONYMIZE_AFTER}).scalars())


def _drop_commitment(conn: Connection, member_id: UUID, occurrence_id: UUID, now: datetime, source: str) -> None:
    occ = conn.execute(text("""
        SELECT o.id, o.start_at, coalesce(o.capacity_override, e.capacity) AS capacity, e.rsvp_deadline_min
        FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o FOR UPDATE OF o"""),
        {"o": occurrence_id}).one()
    prev = conn.execute(text("SELECT id, status FROM commitment WHERE occurrence_id = :o AND member_id = :m"),
                        {"o": occurrence_id, "m": member_id}).one_or_none()
    if prev is None:
        return
    conn.execute(text("DELETE FROM commitment_guest WHERE commitment_id = :c"), {"c": prev.id})
    conn.execute(text("DELETE FROM commitment WHERE id = :c"), {"c": prev.id})
    # set_by leer: keine Benachrichtigung „Zusage für dich gesetzt“; Nachrücken wie bei einer Absage. Die
    # Verantwortlichen erfahren es über die Regel commitment_removed (§ 10.4)
    emit(conn, "CommitmentChanged", "occurrence", occurrence_id, None,
         {"member_id": member_id, "status": "removed", "previous": prev.status, "set_by": None, "guests": 0,
          "source": source})
    if prev.status in ("going", "waitlist"):
        before_deadline = now < occ.start_at - timedelta(minutes=occ.rsvp_deadline_min)
        _promote_waitlist(conn, occurrence_id, occ.capacity, None, promote=prev.status == "going" and before_deadline)
    _recount(conn, occurrence_id)


def cancel_future(conn: Connection, member_id: UUID, now: datetime, source: str) -> dict:
    """Künftige Zusagen und Mitfahrten entfernen, mit denselben Ereignissen wie in der App. `source`: `anonymized`
    (Austritt) oder `app_deletion` (App-Konto gelöscht)."""
    out = {"commitments": 0, "rides_cancelled": 0, "rides_left": 0}
    future = conn.execute(text("""SELECT c.occurrence_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                                  WHERE c.member_id = :m AND o.start_at > :now ORDER BY o.start_at"""),
                          {"m": member_id, "now": now}).scalars().all()
    for occ in future:
        _drop_commitment(conn, member_id, occ, now, source)
    out["commitments"] = len(future)
    for ride in conn.execute(text("""SELECT r.id FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
                                     WHERE r.driver_id = :m AND r.status = 'active' AND o.end_at > :now"""),
                             {"m": member_id, "now": now}).scalars().all():
        ride_cancel(conn, member_id, RideCancel(ride_id=ride))
        out["rides_cancelled"] += 1
    for ride in conn.execute(text("""SELECT p.ride_id FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                                     JOIN occurrence o ON o.id = r.occurrence_id
                                     WHERE p.member_id = :m AND o.end_at > :now"""),
                             {"m": member_id, "now": now}).scalars().all():
        ride_leave(conn, member_id, RideRef(ride_id=ride))
        out["rides_left"] += 1
    return out


def cancel_deleted(now: datetime | None = None, only: list[UUID] | None = None) -> int:
    """Worker, alle paar Sekunden: Zusagen und Fahrten gelöschter App-Konten absagen (Migration 0050). Hier statt in der
    Anfrage, weil die Person unter RLS den Termin mit ihrer Zusage aus dem Blick verlöre, bevor er neu gezählt ist."""
    now = now or datetime.now(UTC)
    with engine.connect() as conn:
        ids = conn.execute(text("""
            SELECT m.id FROM member m WHERE m.app_deletion_at IS NOT NULL AND m.anonymized_at IS NULL
              AND (:all OR m.id = ANY(:only)) AND (
                EXISTS (SELECT 1 FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                        WHERE c.member_id = m.id AND o.start_at > :now)
                OR EXISTS (SELECT 1 FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
                           WHERE r.driver_id = m.id AND r.status = 'active' AND o.end_at > :now)
                OR EXISTS (SELECT 1 FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                           JOIN occurrence o ON o.id = r.occurrence_id
                           WHERE p.member_id = m.id AND o.end_at > :now))"""),
            {"all": only is None, "only": only or [], "now": now}).scalars().all()
    done = 0
    for mid in ids:
        if _retry_at.get(mid, 0) > time.monotonic():
            continue
        try:
            with engine.begin() as conn:
                # gegen eine gleichzeitige Wiederherstellung: danach bleibt stehen, was noch da ist
                if conn.execute(text("""SELECT 1 FROM member WHERE id = :m AND app_deletion_at IS NOT NULL
                                        FOR NO KEY UPDATE"""), {"m": mid}).first():
                    cancel_future(conn, mid, now, "app_deletion")
                    done += 1
            _retry_at.pop(mid, None)
        except Exception:
            # der Lauf kommt alle paar Sekunden: diese Person erst in 10 Minuten wieder, die anderen jetzt
            _retry_at[mid] = time.monotonic() + RETRY_AFTER_S
            log.exception("Gelöschtes App-Konto %s: Zusagen und Fahrten nicht abgesagt (%d Personen offen)", mid,
                          len(_retry_at))
    return done


def anonymize_member(conn: Connection, member_id: UUID, now: datetime | None = None) -> dict | None:
    """Eine Person anonymisieren; die Zitadel-Konten merkt sie als offene Konflikte vor (gelöscht werden sie danach,
    `delete_zitadel_accounts`). None, wenn nichts zu tun ist."""
    now = now or datetime.now(UTC)
    # wie der Abgleich (member_sync.execute): nie gleichzeitig mit einem Wiedereintritt über die Quelle (M1)
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_member_sync'))"))
    # NO KEY: Danach werden Termine gesperrt, während eine Zusage ihren Termin schon hält und über den Fremdschlüssel
    # auf diese Zeile wartet (Verklemmung)
    m = conn.execute(text("""SELECT id, status, deactivated_at, anonymized_at, external_id, email, app_deletion_at,
                               app_deletion_erase, display_name, first_name, last_name FROM member
                             WHERE id = :m FOR NO KEY UPDATE"""), {"m": member_id}).one_or_none()
    # unter der Sperre erneut: inzwischen wieder eingetreten, Konto wiederhergestellt oder die Frist noch nicht um
    cut = now - ANONYMIZE_AFTER
    if m is None or m.anonymized_at is not None:
        return None
    left = m.status == "inactive" and m.deactivated_at is not None and m.deactivated_at <= cut
    if not left and (m.app_deletion_at is None or m.app_deletion_at > cut):
        return None
    if m.app_deletion_at is not None:
        # Noch im Verein: Eintrag, damit der Abgleich die Person nicht neu anlegt (nimmt Sperren mit, vor dem Löschen).
        # Auch wenn sie gerade erst aus der Quelle verschwunden ist: Ein einzelner fehlerhafter Lauf darf Sperren nicht
        # abwaschen; war es der Austritt, verfällt der Eintrag im Abgleich von selbst
        if not left:
            account_block.create(conn, member_id, m.external_id)
        if m.email and settings.smtp_host:
            conn.execute(text("INSERT INTO goodbye_mail (id, kind, email, locale) "
                              "VALUES (gen_random_uuid(), 'done', :e, :l)"),
                         {"e": m.email, "l": member_locale(conn, member_id)})
    asked = conn.execute(text("""SELECT 1 FROM deletion_request WHERE member_id = :m AND erase_messages
                                 AND status IN ('open', 'done')"""), {"m": member_id}).first()
    erase = bool(asked) or (m.app_deletion_at is not None and m.app_deletion_erase)
    out = {**cancel_future(conn, member_id, now, "anonymized"), "rudel": 0, "messages_erased": 0}

    # Verantwortung und Einladungen für Kommendes: „Ehemaliges Mitglied“ bleibt sonst als Ansprechperson stehen.
    # Vergangene Termine behalten den Eintrag (wie Zusagen), die Zeile ist danach pseudonym.
    conn.execute(text("""DELETE FROM occurrence_responsible r USING occurrence o
                         WHERE o.id = r.occurrence_id AND r.member_id = :m AND o.start_at > :now"""),
                 {"m": member_id, "now": now})
    for table in ("event_responsible", "event_invitee"):
        conn.execute(text(f"""DELETE FROM {table} x WHERE x.member_id = :m AND EXISTS (
                                SELECT 1 FROM occurrence o WHERE o.event_id = x.event_id AND o.start_at > :now)"""),
                     {"m": member_id, "now": now})

    # Vergangene Zusagen bleiben als „Ehemaliges Mitglied“, ohne freien Text; Gäste zählen weiter mit, ohne Namen (wie
    # nach drei Monaten, worker.refresh_windows). Fahrten sind jetzt alle vorbei oder abgesagt: ihre Texte weg
    conn.execute(text("UPDATE commitment SET comment = NULL, updated_at = now() "
                      "WHERE member_id = :m AND comment IS NOT NULL"), {"m": member_id})
    conn.execute(text("""UPDATE commitment_guest SET name = 'Gast', note = NULL, updated_at = now()
                         WHERE host_member_id = :m AND (name <> 'Gast' OR note IS NOT NULL)"""), {"m": member_id})
    conn.execute(text("""UPDATE ride SET meeting_point = '–', note = NULL, cancel_reason = NULL, updated_at = now()
                         WHERE driver_id = :m"""), {"m": member_id})

    for rid in conn.execute(text("DELETE FROM rudel_membership WHERE member_id = :m RETURNING rudel_id"),
                            {"m": member_id}).scalars().all():
        emit(conn, "RudelMemberLeft", "rudel", rid, None, {"member_id": member_id, "removed_by": None,
                                                            "source": "anonymized"})
        out["rudel"] += 1

    # Profilbild (0022); über die Funktion wie in der API: Anhang weg, Datei zum Löschen vorgemerkt (Recht: 0030)
    conn.execute(text("SELECT cf_drop_attachments('member', ARRAY[CAST(:m AS uuid)], interval '0')"),
                 {"m": str(member_id)})
    if erase:
        # Art. 17: Anhänge eigener Nachrichten sofort, nicht erst 30 Tage nach dem Löschen (Trigger der Nachricht);
        # Dateien schon gelöschter Nachrichten hängen an keinem Anhang mehr und werden direkt vorgemerkt
        conn.execute(text("""SELECT cf_drop_attachments('message', ARRAY(SELECT id FROM message WHERE author_id = :m),
                                                        interval '0')"""), {"m": member_id})
        conn.execute(text("""UPDATE file f SET purge_after = now()
                             WHERE f.uploaded_by = :m AND f.purge_after > now()
                               AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = f.id)"""),
                     {"m": member_id})
        ids = conn.execute(text("""
            UPDATE message SET body = '', deleted_body = NULL, mention_ids = '[]',
              deleted_at = coalesce(deleted_at, :now), deleted_by = coalesce(deleted_by, author_id), updated_at = now()
            WHERE author_id = :m AND (body <> '' OR deleted_body IS NOT NULL) RETURNING id"""),
            {"m": member_id, "now": now}).scalars().all()
        if ids:
            conn.execute(text("UPDATE notification SET body = NULL, updated_at = now() WHERE message_id = ANY(:i)"),
                         {"i": ids})
            conn.execute(text("UPDATE notification_delivery SET body = NULL, updated_at = now() "
                              "WHERE message_id = ANY(:i)"), {"i": ids})
        out["messages_erased"] = len(ids)
        conn.execute(text("""DELETE FROM message_edit e USING message m WHERE m.id = e.message_id
                             AND m.author_id = :m"""), {"m": member_id})
        # eigene Umfragen gehen mit der Nachricht (Trigger cf_trg_message_poll); eigene Optionen in fremden Umfragen
        # verlieren den Text, die Stimmen der anderen darauf bleiben
        conn.execute(text("UPDATE poll_option SET label = '' WHERE added_by = :m AND label <> ''"), {"m": member_id})

    forget_name(conn, member_id, {m.display_name, f"{m.first_name} {m.last_name}"})
    subs = conn.execute(text("""SELECT zitadel_sub FROM member WHERE id = :m AND zitadel_sub IS NOT NULL
                                UNION SELECT subject FROM member_identity
                                WHERE member_id = :m AND provider = 'zitadel'"""),
                        {"m": member_id}).scalars().all()
    forget(conn, member_id, m.external_id, subs)
    for sub in subs:
        conn.execute(text("""
            INSERT INTO sync_conflict (id, kind, key, member_ids, zitadel_sub, detail)
            VALUES (:id, 'provisioning', :k, ARRAY[CAST(:m AS uuid)], :s, :d)
            ON CONFLICT (kind, key) DO UPDATE SET last_seen_at = now(), resolved_at = NULL, resolution = NULL,
              detail = excluded.detail"""),
            {"id": uuid7(), "k": f"anonymize:{sub}", "m": str(member_id), "s": sub,
             "d": "Anonymisiert: Zitadel-Konto wird gelöscht"})
    deactivate_access(conn, member_id)
    # Anwesenheit (0051): Einträge der Person weg, die Zahl je Termin bleibt
    attendance.freeze(conn, member_id=member_id)
    # Apps des Vereins löschen selbst; die Vereins-Admins sehen, um welche Kennung es geht (0071)
    conn.execute(text("""INSERT INTO oidc_forgotten (app_id, subject) SELECT app_id, subject FROM oidc_subject
                         WHERE member_id = :m ON CONFLICT DO NOTHING"""), {"m": member_id})
    for table in OWN_ROWS:
        conn.execute(text(f"DELETE FROM {table} WHERE member_id = :m"), {"m": member_id})
    # Moderation (0021): eigene Meldungen bleiben (reporter_id für Auswertung und Frist), aber ohne Kommentar; Meldungen
    # gegen die Person behalten ihren Beleg (snapshot) bis zur Frist (moderation.housekeeping); Sanktionen entfallen
    conn.execute(text("UPDATE report SET comment = NULL WHERE reporter_id = :m AND comment IS NOT NULL"),
                 {"m": member_id})
    conn.execute(text("DELETE FROM member_sanction WHERE member_id = :m"), {"m": member_id})
    # Datensätze der Plugins von ihr und an ihr (0054).
    conn.execute(text("DELETE FROM plugin_record WHERE author_id = :m OR (owner_type = 'member' AND owner_id = :m)"),
                 {"m": member_id})
    # Dokumente, in denen sie steht (0116): neu bauen und ablegen, der Name kommt erst dabei dazu
    conn.execute(text("""UPDATE document SET due_at = now(), waiting_since = now(), tries = 0
                         WHERE strpos(content::text, :m) > 0"""), {"m": str(member_id)})
    # hochgeladene Dateien ohne Datensatz (0078); an Einträgen anderer bleiben sie, wie deren Text
    conn.execute(text("DELETE FROM plugin_record_file WHERE uploaded_by = :m AND record_id IS NULL"), {"m": member_id})
    # Erweiterungsdaten an der Person (Integrationen, 0026) und von ihr (0054): weich löschen wie `ext.delete`, damit
    # Geräte und Integrationen es mitbekommen; der Inhalt geht sofort, die Zeile nach 30 Tagen
    # (`integrations.housekeeping`)
    conn.execute(text("""UPDATE extension_record SET data = '{}', deleted_at = coalesce(deleted_at, now()),
                           updated_at = now(), author_id = nullif(author_id, :m)
                         WHERE author_id = :m OR (owner_type = 'member' AND owner_id = :m AND deleted_at IS NULL)"""),
                 {"m": member_id})
    for table in ("plugin_record", "extension_record"):  # fremde Einträge, die sie zuletzt vergrößert hat
        conn.execute(text(f"UPDATE {table} SET bytes_by = NULL WHERE bytes_by = :m"), {"m": member_id})
    conn.execute(text("""
        UPDATE member SET display_name = :n, first_name = :f, last_name = :l, email = NULL, external_id = NULL,
          zitadel_sub = NULL, idp_email = NULL, idp_locked = false, joined_year = NULL, avatar_color = NULL,
          is_club_admin = false, status = 'inactive', app_deletion_at = NULL, app_blocked_at = NULL,
          app_blocked_reason = NULL, anonymized_at = :now, updated_at = now()
        WHERE id = :m"""), {"n": ANON_NAME, "f": ANON_FIRST, "l": ANON_LAST, "now": now, "m": member_id})
    conn.execute(text("UPDATE deletion_request SET note = NULL WHERE member_id = :m AND note IS NOT NULL"),
                 {"m": member_id})
    conn.execute(text("""UPDATE deletion_request SET status = 'done', done_at = :now, updated_at = now(),
                           admin_note = coalesce(admin_note, 'anonymisiert')
                         WHERE member_id = :m AND status = 'open'"""), {"m": member_id, "now": now})
    audit.write(conn, None, "member.anonymize", "member", member_id,
                before={"deactivated_at": m.deactivated_at, "app_deletion_at": m.app_deletion_at},
                after={**out, "erase_messages": erase})
    emit(conn, "MemberAnonymized", "member", member_id, None, {**out, "erase_messages": erase})
    return out


def anonymize_due(now: datetime | None = None, only: list[UUID] | None = None, z: Zitadel | None = None) -> int:
    """Alle fälligen Personen, jede in eigener Transaktion; danach die Zitadel-Konten (M1: erst die Datenbank, ein
    Ausfall von Zitadel hält die Anonymisierung nicht auf)."""
    now = now or datetime.now(UTC)
    with engine.connect() as conn:
        ids = [i for i in due(conn, now) if only is None or i in only]
    done = failed = 0
    for mid in ids:
        try:
            with engine.begin() as conn:
                if anonymize_member(conn, mid, now) is not None:
                    done += 1
        except Exception:
            failed += 1
            log.exception("Anonymisierung von %s gescheitert", mid)
    if done:
        log.info("%d ehemalige Mitglieder anonymisiert", done)
    if failed:
        log.error("%d von %d fälligen Personen nicht anonymisiert, nächster Versuch in einer Stunde", failed, len(ids))
    delete_zitadel_accounts(z)
    return done


def _account_mail(r):
    """`started`: Löschung begonnen, falls jemand anders am Gerät war; `done`: abgeschlossen."""
    if r.kind == "done":
        return build_notice_mail(
            to=r.email, title=t(r.locale, "mail.goodbye_title", "Dein App-Konto ist gelöscht"),
            body=t(r.locale, "mail.goodbye_body",
                   "Dein Konto in der App ist jetzt gelöscht. Name, Profil und Adressen sind entfernt. Deine "
                   "Mitgliedschaft im Verein ist davon nicht berührt. Willst du die App wieder nutzen, wende dich "
                   "an den Verein."), locale=r.locale)
    day = (r.started_at + ANONYMIZE_AFTER).astimezone(TZ).strftime("%d.%m.%Y")
    return build_notice_mail(
        to=r.email, title=t(r.locale, "mail.deletion_started_title",
                            "App-Konto gelöscht, bis {day} wiederherstellbar", day=day),
        body=t(r.locale, "mail.deletion_started_body",
               "Dein App-Konto wurde gelöscht ({when}). Du bist auf allen Geräten abgemeldet. Bis {day} kannst du es "
               "zurückholen: Melde dich in der App oder unter {url} an und wähle „Konto wiederherstellen“. Danach wird "
               "es endgültig gelöscht. Warst du das nicht? Dann stell das Konto wieder her und sag dem Verein "
               "Bescheid.",
               when=fmt_when(r.started_at, r.locale), day=day, url=settings.public_url), locale=r.locale)


def send_goodbyes(only: list[str] | None = None, now: datetime | None = None) -> int:
    """Mails an gelöschte App-Konten (Migration 0050) zu Beginn und Abschluss, außerhalb der Transaktion. Scheitert der
    Versand, bleibt die Adresse für den nächsten Versuch in 10 Minuten, höchstens 7 Tage. `only`: Adressen in Tests."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM goodbye_mail WHERE created_at < :t"), {"t": now - GOODBYE_TTL})
        rows = conn.execute(text("""SELECT id, kind, email, locale, started_at FROM goodbye_mail
                                    WHERE next_at <= :now AND (:all OR email = ANY(:o))"""),
                            {"now": now, "all": only is None, "o": only or []}).all()
    sent = 0
    for r in rows:
        try:
            send_mail(_account_mail(r))
        except MailPermanentError:
            log.warning("Mail über ein gelöschtes App-Konto endgültig abgelehnt")
        except Exception as e:
            log.warning("Mail über ein gelöschtes App-Konto nicht versendet (%s)", type(e).__name__)
            with engine.begin() as conn:
                conn.execute(text("UPDATE goodbye_mail SET next_at = :t WHERE id = :id"),
                             {"id": r.id, "t": now + timedelta(seconds=RETRY_AFTER_S)})
            continue
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM goodbye_mail WHERE id = :id"), {"id": r.id})
        sent += 1
    return sent


def delete_zitadel_accounts(z: Zitadel | None = None) -> int:
    """Vorgemerkte Zitadel-Konten anonymisierter Personen löschen (offene Konflikte `provisioning`, Schlüssel
    `anonymize:<sub>`); gelöscht oder schon weg heißt behoben, sonst bleibt der Konflikt für den nächsten Lauf."""
    with engine.connect() as conn:
        rows = conn.execute(text("""SELECT id, zitadel_sub FROM sync_conflict
                                    WHERE kind = 'provisioning' AND key LIKE 'anonymize:%' AND resolved_at IS NULL
                                      AND zitadel_sub IS NOT NULL ORDER BY first_seen_at""")).all()
    deleted = 0
    for r in rows:
        try:
            z = z or Zitadel()
            z.delete(r.zitadel_sub)
        except ZitadelMissing:
            # ohne Zitadel gibt es kein Konto mehr zu löschen (Instanz ohne Profil zitadel): erledigt, nicht offen
            with engine.begin() as conn:
                conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolution = 'behoben',
                                     detail = 'Anonymisiert; diese Instanz hat kein Zitadel' WHERE id = :id"""),
                             {"id": r.id})
            continue
        except ZitadelError as e:
            log.warning("Zitadel-Konto %s nicht gelöscht: %s", r.zitadel_sub, e)
            with engine.begin() as conn:
                conn.execute(text("""UPDATE sync_conflict SET last_seen_at = now(), detail = :d WHERE id = :id"""),
                             {"id": r.id, "d": f"Anonymisiert, Zitadel-Konto noch nicht gelöscht ({str(e)[:200]})"})
            continue
        with engine.begin() as conn:
            conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolution = 'behoben'
                                 WHERE id = :id"""), {"id": r.id})
        deleted += 1
    return deleted


# ---------------------------------------------------------------- Aufbewahrung


def retention_once() -> None:
    with engine.begin() as conn:
        retention(conn)


def retention(conn: Connection, now: datetime | None = None) -> dict:
    """Fristen aus § 10.4, die kein anderer Job erledigt (Meldungen, Sperren und Audit-Log: moderation.housekeeping;
    gelöschte Nachrichten, Gästenamen und Sync-Fenster: worker.refresh_windows)."""
    now = now or datetime.now(UTC)
    out = {}
    out["notifications"] = conn.execute(text("DELETE FROM notification WHERE created_at < :t"),
                                        {"t": now - timedelta(days=90)}).rowcount
    out["deliveries"] = conn.execute(text("DELETE FROM notification_delivery WHERE created_at < :t"),
                                     {"t": now - timedelta(days=90)}).rowcount
    out["meet_spaces"] = conn.execute(text("DELETE FROM meet_space WHERE created_at < :t"),
                                      {"t": now - timedelta(days=2)}).rowcount
    out["sessions"] = conn.execute(text("""DELETE FROM session WHERE least(coalesce(revoked_at, 'infinity'),
                                             expires_at, max_expires_at) < :t"""),
                                   {"t": now - timedelta(days=90)}).rowcount
    # Zusagen 24 Monate nach dem Termin: Zählungen festhalten, dann Zusagen und Gäste löschen
    cut = now - COMMITMENT_RETENTION
    conn.execute(text("""
        INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist, guests, updated_at)
        SELECT o.id, c.going, c.maybe, c.declined, c.waitlist, c.guests, now()
        FROM occurrence o CROSS JOIN LATERAL cf_occurrence_counts(o.id) c
        WHERE o.end_at < :cut AND EXISTS (SELECT 1 FROM commitment x WHERE x.occurrence_id = o.id)
        ON CONFLICT (id) DO UPDATE SET going = excluded.going, maybe = excluded.maybe, declined = excluded.declined,
          waitlist = excluded.waitlist, guests = excluded.guests, updated_at = now()"""), {"cut": cut})
    conn.execute(text("""DELETE FROM commitment_guest g USING occurrence o
                         WHERE o.id = g.occurrence_id AND o.end_at < :cut"""), {"cut": cut})
    out["commitments"] = conn.execute(text("""DELETE FROM commitment c USING occurrence o
                                              WHERE o.id = c.occurrence_id AND o.end_at < :cut"""),
                                      {"cut": cut}).rowcount
    # Anwesenheit (0051) mit derselben Frist: Die Zahl bleibt in `attendance_total`, das nicht in den Sync geht
    out["attendance"] = attendance.freeze(conn, before=cut)
    attendance.forget_withdrawals(conn, now)
    # Eigene Profilfelder, die der Verein gestrichen hat: Ohne Definition sieht sie auch die Person selbst nicht mehr
    out["profile_fields"] = conn.execute(
        text("DELETE FROM member_profile_field WHERE field LIKE 'own.%' AND NOT field = ANY(:keep)"),
        {"keep": list(club_config.own_fields(club_config.load(conn)))}).rowcount
    # Anmeldung (SPEC-anmeldung § 6): Links, Codes und Zählungen der Grenzen höchstens einen Tag
    out["login_tickets"] = conn.execute(text("DELETE FROM login_ticket WHERE expires_at < :t"),
                                        {"t": now - timedelta(days=1)}).rowcount
    conn.execute(text("DELETE FROM login_attempt WHERE created_at < :t"), {"t": now - timedelta(days=1)})
    # Plugin-Seiten im System-Browser gelten eine Stunde; abgelaufene Zustimmungen fragt die App neu
    out["plugin_sessions"] = conn.execute(text("DELETE FROM plugin_session WHERE expires_at < :t"),
                                          {"t": now - timedelta(days=1)}).rowcount
    # Grenzen der Plugin-Benachrichtigungen zählen höchstens einen Tag zurück
    for table in ("plugin_notice", "plugin_notice_to"):
        conn.execute(text(f"DELETE FROM {table} WHERE created_at < :t"), {"t": now - timedelta(days=2)})
    # Persönliche Keys: beendete noch 90 Tage, damit sich ein Missbrauch zuordnen lässt
    out["personal_keys"] = conn.execute(text("""DELETE FROM personal_key
                                                WHERE least(coalesce(revoked_at, 'infinity'), expires_at) < :t"""),
                                        {"t": now - timedelta(days=90)}).rowcount
    # erst Codes, dann Verbindungen: Reihenfolge der Sperren aus Migration 0062
    conn.execute(text("DELETE FROM oauth_code WHERE expires_at < :t"), {"t": now - timedelta(days=1)})
    out["oauth_connections"] = conn.execute(text("""DELETE FROM oauth_connection
                                                    WHERE least(coalesce(revoked_at, 'infinity'), expires_at) < :t"""),
                                            {"t": now - timedelta(days=90)}).rowcount
    # Verbrauchte Erneuerungstoken bleiben bis zu ihrem Ablauf: Nur so fällt ein zweiter Gebrauch auf
    conn.execute(text("DELETE FROM oauth_token WHERE expires_at < :t"), {"t": now})
    # Anmeldungen an Apps (0070): Danach kann clubforge sie dort nicht mehr beenden
    conn.execute(text("DELETE FROM oidc_code WHERE expires_at < :t"), {"t": now - timedelta(days=1)})
    out["oidc_logins"] = conn.execute(text("DELETE FROM oidc_login WHERE created_at < :t"),
                                      {"t": now - timedelta(days=30)}).rowcount
    conn.execute(text("DELETE FROM oidc_logout WHERE status <> 'pending' AND created_at < :t"),
                 {"t": now - timedelta(days=30)})
    conn.execute(text("DELETE FROM oidc_forgotten WHERE at < :t"), {"t": now - timedelta(days=90)})
    # so lange erkennt der Server eine wiederholte Änderung (`request_id`), wie die Antwort im `command_log`
    out["personal_changes"] = conn.execute(text("DELETE FROM personal_change WHERE created_at < :t"),
                                           {"t": now - timedelta(days=30)}).rowcount
    # nie bestätigte Vorschauen: Ihr Code gilt nur fünf Minuten
    out["personal_previews"] = conn.execute(text("""DELETE FROM personal_change
                                                    WHERE used_at IS NULL AND created_at < :t"""),
                                            {"t": now - timedelta(days=1)}).rowcount
    out["deletion_requests"] = conn.execute(text("""DELETE FROM deletion_request WHERE status <> 'open'
                                                    AND coalesce(done_at, updated_at) < :t"""),
                                            {"t": now - timedelta(days=730)}).rowcount
    out["problem_reports"] = conn.execute(text("DELETE FROM problem_report WHERE created_at < :t"),
                                          {"t": now - timedelta(days=90)}).rowcount
    conn.execute(text("""UPDATE export_job SET status = 'expired', data = NULL
                         WHERE status = 'ready' AND expires_at < :now"""), {"now": now})
    conn.execute(text("DELETE FROM export_job WHERE created_at < :t"), {"t": now - timedelta(days=30)})
    # Kennungen der Plugins (Migration 0052): erst weg, wenn der Dienst von der Anonymisierung weiß oder nicht mehr zu
    # erreichen war; ohne die Kennung wüsste er nicht, wen er löschen soll. Deshalb nicht in OWN_ROWS
    out["plugin_subjects"] = conn.execute(text("""
        DELETE FROM plugin_subject s USING member m, plugin p
        WHERE m.id = s.member_id AND m.anonymized_at IS NOT NULL AND p.id = s.plugin_id
          AND NOT EXISTS (SELECT 1 FROM domain_event e JOIN event_consumer_offset o ON o.consumer = 'webhooks'
                          WHERE e.type = 'MemberAnonymized' AND e.aggregate_id = m.id
                            AND (e.txid, e.seq) > (o.last_txid, o.last_seq))
          AND NOT EXISTS (SELECT 1 FROM webhook_delivery d JOIN domain_event e ON e.id = d.event_id
                          WHERE d.account_id = p.account_id AND d.status = 'pending' AND e.type = 'MemberAnonymized'
                            AND e.aggregate_id = m.id)""")).rowcount
    # Ereignisse (SPEC-v2 § 4.2): 13 Monate, und nur was alle Consumer schon verarbeitet haben; ein hängender Consumer
    # verliert so nichts, hält aber die Frist auf. Die IDs sind UUIDv7 (outbox.emit): Die Grenze über den
    # Primärschlüssel erspart den Scan der ganzen Tabelle, `occurred_at` entscheidet.
    cut = now - EVENT_RETENTION
    out["events"] = conn.execute(text("""DELETE FROM domain_event e WHERE e.id < :bound AND e.occurred_at < :t
                                         AND NOT EXISTS (SELECT 1 FROM event_consumer_offset o
                                                         WHERE (e.txid, e.seq) > (o.last_txid, o.last_seq))"""),
                                 {"t": cut, "bound": UUID(int=int(cut.timestamp() * 1000) << 80)}).rowcount
    # Übersprungene Ereignisse (worker.dispatch_once) mit derselben Frist wie die Ereignisse selbst
    out["dead_letters"] = conn.execute(text("DELETE FROM event_dead_letter WHERE failed_at < :t"),
                                       {"t": cut}).rowcount
    return out


# ---------------------------------------------------------------- Datenexport (§ 10.5)


def _rows(conn: Connection, sql: str, **params) -> list[dict]:
    return [dict(r) for r in conn.execute(text(sql), params).mappings()]


def _optional(conn: Connection, table: str) -> bool:
    return conn.execute(text("SELECT to_regclass(:t) IS NOT NULL"), {"t": table}).scalar()


def build_export(conn: Connection, member_id: UUID) -> dict[str, object]:
    """Alles, was zur Person gehört, als Dateiname → JSON-Inhalt. Nur eigene Zeilen, keine fremden Inhalte: Bei
    Nachrichten nur die selbst geschriebenen, bei Meldungen nicht den gemeldeten Inhalt, keine Glocke (ihre Texte
    zitieren Nachrichten anderer), bei Umfragen nicht die Frage."""
    m = dict(member_id=member_id)
    files: dict[str, object] = {}
    files["profil.json"] = {
        "mitglied": _rows(conn, """SELECT id, display_name, first_name, last_name, email, status, joined_year,
                                          external_id, is_club_admin, app_help, created_at, first_login_at,
                                          deactivated_at, app_deletion_at, app_blocked_at, app_blocked_reason, idp_email
                                   FROM member WHERE id = :member_id""", **m)[0],
        "adressen": _rows(conn, "SELECT email_normalized, source, priority, confirmed_at FROM member_email "
                                "WHERE member_id = :member_id ORDER BY priority", **m),
        # geteilte Adressen, die ein Admin ihr zugeordnet hat (Migration 0089)
        "festgelegte_adressen": _rows(conn, "SELECT email_normalized, created_at FROM email_owner "
                                            "WHERE member_id = :member_id ORDER BY 1", **m),
        # verknüpfte Anmeldekonten (SPEC-anmeldung § 3): Anbieter, Kennung, Adresse, Herkunft, letzte Nutzung
        "anmeldewege": _rows(conn, """SELECT provider, subject, email, origin, created_at, last_used_at
                                     FROM member_identity WHERE member_id = :member_id ORDER BY created_at""", **m),
        # ohne Schlüssel und Kennungen der Geräte
        "zweiter_schritt": _rows(conn, """SELECT kind, name, created_at, last_used_at FROM second_factor
                                         WHERE member_id = :member_id ORDER BY created_at""", **m),
        "zweiter_schritt_frist": _rows(conn, "SELECT due_at FROM second_factor_grace "
                                             "WHERE member_id = :member_id", **m),
        "profilfelder": _rows(conn, "SELECT field, value, visibility, origin, updated_at FROM member_profile_field "
                                    "WHERE member_id = :member_id", **m),
        # aus der Mitgliederquelle, nur für Ja/Nein-Fragen von Plugins (Migration 0110)
        "jahrgang_geschlecht": _rows(conn, "SELECT birth_year AS jahrgang, gender AS geschlecht FROM member_trait "
                                           "WHERE member_id = :member_id", **m),
        "freigaben_verlauf": _rows(conn, "SELECT field, old_visibility, new_visibility, at FROM consent_log "
                                         "WHERE member_id = :member_id ORDER BY at", **m),
        "abteilungen": _rows(conn, """SELECT d.name FROM member_department md
                                      JOIN department d ON d.id = md.department_id
                                      WHERE md.member_id = :member_id""", **m),
        "vereinsrollen": _rows(conn, """SELECT r.name FROM member_role mr JOIN club_role r ON r.id = mr.club_role_id
                                        WHERE mr.member_id = :member_id""", **m),
        "rudel": _rows(conn, """SELECT r.name, rm.role, rm.source, rm.created_at FROM rudel_membership rm
                                JOIN rudel r ON r.id = rm.rudel_id WHERE rm.member_id = :member_id""", **m),
        "beitrittsanfragen": _rows(conn, """SELECT r.name, j.status, j.created_at, j.decided_at
                                            FROM rudel_join_request j JOIN rudel r ON r.id = j.rudel_id
                                            WHERE j.member_id = :member_id
                                            ORDER BY j.created_at""", **m),
        "rechte_in_rudeln": _rows(conn, """SELECT r.name, g.capability AS recht FROM rudel_capability_grant g
                                           JOIN rudel r ON r.id = g.rudel_id
                                           WHERE g.subject_type = 'member' AND g.subject_id = :member_id
                                           ORDER BY 1, 2""", **m),
        "verhaltensregeln": _rows(conn, "SELECT rules_version AS fassung, accepted_at FROM rules_acceptance "
                                        "WHERE member_id = :member_id ORDER BY 1", **m),
        # Verwarnungen und Sperren gegen sie, ohne wer sie verhängt oder gemeldet hat
        "massnahmen": _rows(conn, """SELECT s.kind, r.name AS rudel, s.reason, s.until, s.created_at, s.lifted_at
                                     FROM member_sanction s LEFT JOIN rudel r ON r.id = s.rudel_id
                                     WHERE s.member_id = :member_id ORDER BY s.created_at""", **m),
    }
    files["zusagen.json"] = _rows(conn, """
        SELECT c.status, c.waitlist_pos, c.comment, c.created_at, c.updated_at, o.start_at,
               coalesce(o.title_override, e.title) AS termin,
               (SELECT coalesce(json_agg(json_build_object('name', g.name, 'notiz', g.note) ORDER BY g.pos), '[]')
                FROM commitment_guest g WHERE g.commitment_id = c.id) AS gaeste
        FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id JOIN event e ON e.id = o.event_id
        WHERE c.member_id = :member_id ORDER BY o.start_at""", **m)
    files["anwesenheit.json"] = _rows(conn, """
        SELECT coalesce(o.title_override, e.title) AS termin, o.start_at, a.present AS anwesend,
               a.marked_at AS erfasst_am, a.received_at AS eingegangen_am
        FROM attendance a JOIN occurrence o ON o.id = a.occurrence_id JOIN event e ON e.id = o.event_id
        WHERE a.member_id = :member_id ORDER BY o.start_at""", **m)
    files["beteiligung.json"] = {
        "verantwortlich": _rows(conn, """
            SELECT e.title AS termin, NULL::timestamptz AS start_at FROM event_responsible r
            JOIN event e ON e.id = r.event_id WHERE r.member_id = :member_id
            UNION ALL
            SELECT coalesce(o.title_override, e.title), o.start_at FROM occurrence_responsible x
            JOIN occurrence o ON o.id = x.occurrence_id JOIN event e ON e.id = o.event_id
            WHERE x.member_id = :member_id ORDER BY 2 NULLS FIRST, 1""", **m),
        "eingeladen": _rows(conn, """SELECT e.title AS termin FROM event_invitee i JOIN event e ON e.id = i.event_id
                                     WHERE i.member_id = :member_id ORDER BY e.created_at""", **m),
        "spaete_absagen": _rows(conn, """
            SELECT coalesce(o.title_override, e.title) AS termin, o.start_at, d.was AS vorher, d.changed_at,
                   d.reported_at
            FROM late_decline d JOIN occurrence o ON o.id = d.occurrence_id JOIN event e ON e.id = o.event_id
            WHERE d.member_id = :member_id ORDER BY o.start_at""", **m),
        "anwesenheit_zurueckgenommen": _rows(conn, """
            SELECT coalesce(o.title_override, e.title) AS termin, o.start_at, w.marked_at AS erfasst_am
            FROM attendance_withdrawn w JOIN occurrence o ON o.id = w.occurrence_id JOIN event e ON e.id = o.event_id
            WHERE w.member_id = :member_id ORDER BY o.start_at""", **m),
        "orte_angelegt": _rows(conn, """SELECT name, address, lat, lon, created_at, archived_at FROM place
                                        WHERE created_by = :member_id ORDER BY created_at""", **m),
        "umfrageoptionen": _rows(conn, """SELECT poll_id, label, starts_at, ends_at, created_at FROM poll_option
                                          WHERE added_by = :member_id ORDER BY created_at""", **m),
    }
    # nur mit verbundenem Google-Konto: Als Co-Host geht ihre Adresse an Google
    files["videotreffen.json"] = {
        "co_host": _rows(conn, """SELECT code AS treffen, email, error AS fehler, tried_at FROM meet_cohost
                                  WHERE member_id = :member_id ORDER BY tried_at""", **m),
        "angelegt": _rows(conn, "SELECT created_at FROM meet_space WHERE member_id = :member_id ORDER BY 1", **m),
    }
    files["nachrichten.json"] = _rows(conn, """
        SELECT msg.id, msg.conversation_id, c.kind AS unterhaltung, msg.body, msg.reply_to_id,
               msg.created_at, msg.edited_at, msg.deleted_at, msg.link_preview - 'held' AS linkvorschau,
               (SELECT coalesce(json_agg(json_build_object('text', e.old_body, 'bis', e.at) ORDER BY e.at), '[]')
                FROM message_edit e WHERE e.message_id = msg.id) AS fruehere_fassungen
        FROM message msg JOIN conversation c ON c.id = msg.conversation_id
        WHERE msg.author_id = :member_id ORDER BY msg.created_at""", **m)
    files["reaktionen.json"] = {
        "nachrichten": _rows(conn, "SELECT message_id, emoji, created_at FROM message_reaction "
                                   "WHERE member_id = :member_id", **m),
        "neuigkeiten": _rows(conn, "SELECT news_post_id, emoji, created_at FROM news_reaction "
                                   "WHERE member_id = :member_id", **m),
    }
    files["umfragen.json"] = _rows(conn, """
        SELECT v.poll_id, p.kind, o.label AS option, o.starts_at, v.answer, v.anonymous, v.created_at, v.updated_at
        FROM poll_vote v JOIN poll p ON p.id = v.poll_id JOIN poll_option o ON o.id = v.option_id
        WHERE v.member_id = :member_id ORDER BY v.created_at""", **m)
    # nur dass, nicht wie: Die Wahl kennt der Server nicht
    files["geheime-wahlen.json"] = _rows(conn, """
        SELECT b.poll_id FROM poll_ballot b JOIN poll p ON p.id = b.poll_id
        WHERE b.member_id = :member_id ORDER BY p.created_at""", **m)
    files["mitfahrten.json"] = {
        "als_fahrer": _rows(conn, """SELECT r.depart_at, r.meeting_point, r.seats, r.note, r.return_at, r.status,
                                            r.cancel_reason, r.created_at FROM ride r WHERE r.driver_id = :member_id
                                     ORDER BY r.depart_at""", **m),
        "als_mitfahrer": _rows(conn, """SELECT r.depart_at, r.meeting_point, p.joined_at FROM ride_passenger p
                                        JOIN ride r ON r.id = p.ride_id WHERE p.member_id = :member_id
                                        ORDER BY r.depart_at""", **m),
    }
    files["neuigkeiten.json"] = _rows(conn, """
        SELECT id, title, body, audience, important, important_until, published, published_at, created_at, edited_at
        FROM news_post WHERE author_id = :member_id ORDER BY created_at""", **m)
    files["termine.json"] = _rows(conn, """SELECT id, title, description, created_at, deleted_at FROM event
                                           WHERE created_by = :member_id ORDER BY created_at""", **m)
    files["einstellungen.json"] = {
        "benachrichtigungen": _rows(conn, "SELECT event_type, push, mail, bell FROM notification_pref "
                                          "WHERE member_id = :member_id", **m),
        "ruhezeit": _rows(conn, "SELECT quiet_enabled, quiet_from, quiet_to, locale, digest, onboarded_at, "
                                "dismissed_hints FROM member_setting "
                                "WHERE member_id = :member_id", **m),
        "rudel": _rows(conn, "SELECT rudel_id, subscribe_new_topics FROM rudel_notification_pref "
                             "WHERE member_id = :member_id", **m),
        "termine": _rows(conn, "SELECT event_id, notify_new_occurrences, reminder_min FROM event_notification_pref "
                               "WHERE member_id = :member_id", **m),
        # mit Lesestand: nur der eigene, nie der anderer
        "unterhaltungen": _rows(conn, """
            SELECT p.conversation_id, c.kind, p.notify_level, p.archived, p.joined_at, p.last_read_message_id,
                   p.last_read_at, coalesce(c.created_by = :member_id, false) AS selbst_angelegt
            FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id
            WHERE p.member_id = :member_id ORDER BY p.joined_at""", **m),
        # der Link selbst bleibt draußen: Er ist ein Schlüssel
        "kalender_abo": _rows(conn, "SELECT scope AS auswahl, created_at, revoked_at FROM ical_token "
                                    "WHERE member_id = :member_id ORDER BY created_at", **m),
        "mailzustellung": _rows(conn, "SELECT bounce_count AS unzustellbar, last_bounce_at FROM member_mail_state "
                                      "WHERE member_id = :member_id", **m),
        # nur der letzte Punkt laufender Freigaben, einen Verlauf gibt es nicht
        "live_standort": _rows(conn, "SELECT conversation_id, started_at, expires_at, lat, lon, accuracy, at "
                                     "FROM live_location WHERE member_id = :member_id", **m),
        "lesebestaetigung": _rows(conn, "SELECT enabled, since FROM read_receipt WHERE member_id = :member_id", **m),
        "blockiert": _rows(conn, """SELECT x.display_name, b.created_at FROM member_block b
                                    JOIN member x ON x.id = b.blocked_member_id WHERE b.member_id = :member_id""", **m),
    }
    files["geraete.json"] = {
        "sitzungen": _rows(conn, """SELECT kind, device_name, platform, app_version, os_major, created_at,
                                           last_used_at, revoked_at FROM session
                                    WHERE member_id = :member_id ORDER BY created_at""",
                           **m),
        "push": _rows(conn, """SELECT device_name, user_agent, split_part(endpoint, '/', 3) AS dienst, created_at
                               FROM push_subscription WHERE member_id = :member_id""", **m),
    }
    files["loeschanfragen.json"] = _rows(conn, """SELECT erase_messages, note, status, created_at, done_at
                                                  FROM deletion_request WHERE member_id = :member_id""", **m)
    files["fehlerberichte.json"] = _rows(conn, """SELECT id, note, data, status, created_at, done_at FROM problem_report
                                                  WHERE member_id = :member_id ORDER BY created_at""", **m)
    files["erweiterungen.json"] = _rows(conn, """
        SELECT namespace, type, key, owner_type, owner_id, data, created_at, updated_at,
               CASE WHEN author_id = :member_id THEN official END AS im_amt,
               CASE WHEN author_id = :member_id THEN unnamed END AS ohne_zustimmung
        FROM extension_record
        WHERE (author_id = :member_id OR (owner_type = 'member' AND owner_id = :member_id)) AND deleted_at IS NULL
        ORDER BY namespace, type, key""",
                                        **m)
    files["dateien.json"] = _rows(conn, """
        SELECT f.id, f.kind, f.purpose, f.mime, f.size, f.original_size, f.name, f.created_at, f.purge_after,
               CASE WHEN x.record_id IS NULL THEN a.owner_type ELSE 'plugin_record' END AS angehaengt_an,
               coalesce(a.owner_id, x.record_id) AS angehaengt_an_id, p.slug AS plugin
        FROM file f LEFT JOIN attachment a ON a.file_id = f.id
        LEFT JOIN plugin_record_file x ON x.id = f.id LEFT JOIN plugin p ON p.id = x.plugin_id
        WHERE f.uploaded_by = :member_id ORDER BY f.created_at""", **m)
    # auch, was andere oder der Dienst über sie angelegt haben; wer das war, steht nicht dabei.
    # `im_amt` und `ohne_zustimmung` deshalb nur an eigenen Zeilen: An fremden verriete es die Rolle anderer
    files["plugin_daten.json"] = _rows(conn, """
        SELECT p.slug AS plugin, r.collection, r.owner_type, r.owner_id, r.data, r.created_at, r.updated_at,
               CASE WHEN r.author_id = :member_id THEN r.official END AS im_amt,
               CASE WHEN r.author_id = :member_id THEN r.unnamed END AS ohne_zustimmung
        FROM plugin_record r JOIN plugin p ON p.id = r.plugin_id
        WHERE r.author_id = :member_id OR (r.owner_type = 'member' AND r.owner_id = :member_id)
        ORDER BY p.slug, r.collection, r.created_at, r.id""", **m)
    # welche Plugins die Person kennen und als was; ihre Daten beim Dienst kennt clubforge nicht
    files["plugins.json"] = {
        "bekannt": _rows(conn, """SELECT p.slug AS plugin, s.created_at AS seit FROM plugin_subject s
                                  JOIN plugin p ON p.id = s.plugin_id
                                  WHERE s.member_id = :member_id ORDER BY s.created_at""", **m),
        "rollen": _rows(conn, """SELECT p.slug AS plugin, r.role AS rolle FROM plugin_role r
                                 JOIN plugin p ON p.id = r.plugin_id
                                 WHERE r.member_id = :member_id ORDER BY 1, 2""", **m),
        # nur, wo sie selbst eingetragen ist; für `personal:*` ohne Plugin
        "freigaben": _rows(conn, """SELECT g.target AS ziel, p.slug AS plugin FROM access_grant g
                                    LEFT JOIN plugin p ON p.id = g.plugin_id
                                    WHERE g.member_id = :member_id AND g.target NOT IN ('app', 'app_role')
                                    ORDER BY 1, 2""", **m),
        "stummgeschaltet": _rows(conn, """SELECT p.slug AS plugin, x.created_at AS seit FROM plugin_mute x
                                          JOIN plugin p ON p.id = x.plugin_id
                                          WHERE x.member_id = :member_id ORDER BY 1""", **m),
        "zustimmungen": _rows(conn, """SELECT p.slug AS plugin, c.scope AS recht, c.background AS im_hintergrund,
                                              c.granted_at, c.expires_at FROM plugin_consent c
                                       JOIN plugin p ON p.id = c.plugin_id
                                       WHERE c.member_id = :member_id ORDER BY 1, c.kind DESC, 2""", **m),
        # Einträge anderer, deren Größe ihr zählt; ohne Inhalt und ohne, von wem sie sind
        "vergroessert": _rows(conn, """
            SELECT p.slug AS plugin, r.collection AS sammlung, r.id FROM plugin_record r
            JOIN plugin p ON p.id = r.plugin_id
            WHERE r.bytes_by = :member_id AND r.author_id IS DISTINCT FROM :member_id
            UNION ALL
            SELECT namespace, type, id FROM extension_record
            WHERE bytes_by = :member_id AND author_id IS DISTINCT FROM :member_id AND deleted_at IS NULL
            ORDER BY 1, 2, 3""", **m)}
    # Apps des Vereins, an denen sie sich über clubforge anmeldet; was die App selbst speichert, weiß nur die App
    files["apps.json"] = {
        "bekannt": _rows(conn, """SELECT a.name AS app, s.subject AS kennung, s.seen_claims AS angaben,
                                         s.api_rights AS darf, s.seen_at AS stand
                                  FROM oidc_subject s JOIN oidc_app a ON a.id = s.app_id
                                  WHERE s.member_id = :member_id ORDER BY 1""", **m),
        "anmeldungen": _rows(conn, """SELECT a.name AS app, l.roles AS rollen, l.created_at, l.ended_at,
                                             l.ended_reason AS beendet_durch
                                      FROM oidc_login l JOIN oidc_app a ON a.id = l.app_id
                                      WHERE l.member_id = :member_id ORDER BY l.created_at""", **m),
        "freigaben": _rows(conn, """SELECT a.name AS app, r.label AS rolle FROM access_grant g
                                    LEFT JOIN oidc_app_role r ON r.id = g.app_role_id
                                    JOIN oidc_app a ON a.id = coalesce(g.app_id, r.app_id)
                                    WHERE g.member_id = :member_id ORDER BY 1, 2 NULLS FIRST""", **m)}
    # Keys für Programme; der Hash bleibt draußen, er taugte nur dazu, einen gefundenen Key zuzuordnen
    files["programme.json"] = _rows(conn, """
        SELECT name, rights AS rechte, created_at, expires_at, last_used_at, use_count AS nutzungen, revoked_at,
               revoked_reason AS beendet_durch
        FROM personal_key WHERE member_id = :member_id ORDER BY created_at""", **m)
    files["assistenten.json"] = _rows(conn, """
        SELECT client_name AS name, client_id AS programm, redirect_host AS rueckleitung, rights AS rechte, created_at,
               expires_at, last_used_at, use_count AS nutzungen, revoked_at, revoked_reason AS beendet_durch
        FROM oauth_connection WHERE member_id = :member_id ORDER BY created_at""", **m)
    files["programme-aenderungen.json"] = _rows(conn, """
        SELECT c.operation AS funktion, k.name AS key, o.client_name AS assistent, c.request_id, c.created_at,
               c.used_at AS ausgefuehrt
        FROM personal_change c LEFT JOIN personal_key k ON k.id = c.credential_id
        LEFT JOIN oauth_connection o ON o.id = c.credential_id
        WHERE c.member_id = :member_id ORDER BY c.created_at""", **m)
    if _optional(conn, "report"):  # Meldungen (Moderation, Migration 0021)
        files["meldungen.json"] = _rows(conn, """SELECT target_type, reason, comment, status, outcome, created_at,
                                                        decided_at FROM report WHERE reporter_id = :member_id
                                                 ORDER BY created_at""", **m)
    return files


README = """Datenexport aus {club}

Erstellt am {at} für {name}. Die Dateien sind JSON (UTF-8):

profil.json         Stammdaten, Adressen, Anmeldewege, zweiter Schritt, Profilfelder, Verlauf der Freigaben,
                    Abteilungen, Rollen, Gruppen, bestätigte Verhaltensregeln, Verwarnungen und Sperren
zusagen.json        Zusagen zu Terminen, mit Gästen
anwesenheit.json    eingetragene Anwesenheit bei Terminen
beteiligung.json    Termine, für die du verantwortlich bist oder eingeladen wurdest, vorgemerkte späte Absagen,
                    zurückgenommene Anwesenheit, von dir angelegte Orte und Umfrageoptionen
videotreffen.json   Videotreffen, bei denen du Co-Host bist (mit der Adresse, die Google bekommt), und wann du welche
                    angelegt hast
nachrichten.json    selbst geschriebene Nachrichten, mit früheren Fassungen bearbeiteter Nachrichten
reaktionen.json     eigene Reaktionen
umfragen.json       eigene Stimmen
geheime-wahlen.json geheime Wahlen, an denen du teilgenommen hast; wie du gewählt hast, weiß der Server nicht
mitfahrten.json     angebotene Fahrten und Mitfahrten
neuigkeiten.json    selbst geschriebene Neuigkeiten
termine.json        selbst angelegte Termine
einstellungen.json  Benachrichtigungen, Ruhezeit, Unterhaltungen mit deinem Lesestand, Kalender-Abo, Blockierungen
geraete.json        Sitzungen und Push-Geräte
loeschanfragen.json Löschanfragen
fehlerberichte.json gesendete Fehlerberichte (höchstens 90 Tage alt)
meldungen.json      eigene Meldungen (ohne den gemeldeten Inhalt), falls vorhanden
erweiterungen.json  Daten, die Integrationen und Plugins des Vereins zur eigenen Person speichern oder die du dort
                    eingetragen hast; im_amt: über eine Rolle im Plugin oder als Admin eingetragen; ohne_zustimmung:
                    auf einer Seite des Plugins, die nicht wusste, wer du bist (beide leer, wenn der Eintrag nicht von
                    dir ist)
plugin_daten.json   ebenso, was nur auf dem Server liegt (nie auf den Geräten)
plugins.json        Plugins, die dich kennen, Rollen darin, Freigaben auf deinen Namen (auch für Programme und
                    Assistenten), deine Zustimmungen und Einträge anderer, die du vergrößert hast; was der
                    Dienst eines Plugins selbst gespeichert hat, steht nicht hier
apps.json           Apps des Vereins, an denen du dich mit clubforge anmeldest: deine Kennung dort, die Angaben, die sie
                    bekommen, und deine Anmeldungen der letzten 30 Tage; was die App selbst speichert, steht nicht hier
programme.json      deine Keys für Programme (Name, Rechte, letzte Nutzung), nie der Key selbst
assistenten.json    Assistenten, denen du Zugriff gegeben hast, auch getrennte (höchstens 90 Tage alt)
programme-aenderungen.json
                    was Programme in den letzten 30 Tagen in deinem Namen geändert oder als Vorschau abgerufen haben
dateien.json        hochgeladene Bilder, Dateien und Strecken als Liste (Name, Art, Größe, wo angehängt),
                    ohne Inhalt: Die Dateien selbst lassen sich in der App öffnen und speichern

Stammdaten wie Name und Austrittsdatum kommen aus der Mitgliederverwaltung des Vereins;
dort lassen sie sich berichtigen.
"""


def export_zip(conn: Connection, member_id: UUID, now: datetime) -> bytes:
    files = build_export(conn, member_id)
    name = files["profil.json"]["mitglied"]["display_name"]  # type: ignore[index]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("LIESMICH.txt", README.format(club=settings.club_name, at=now.isoformat(timespec="minutes"),
                                                 name=name))
        for fn, content in files.items():
            z.writestr(fn, json.dumps(content, ensure_ascii=False, indent=2, default=str))
    return buf.getvalue()


def export_once(now: datetime | None = None) -> int:
    """Wartende Exporte bauen; danach Glocke „Export bereit“ (Ereignis DataExportReady)."""
    now = now or datetime.now(UTC)
    n = 0
    while True:
        with engine.begin() as conn:
            job = conn.execute(text("""SELECT id, member_id FROM export_job WHERE status = 'queued'
                                       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED""")).one_or_none()
            if job is None:
                return n
            try:
                with conn.begin_nested():
                    data = export_zip(conn, job.member_id, now)
            except Exception as e:
                log.exception("Export %s fehlgeschlagen", job.id)
                conn.execute(text("""UPDATE export_job SET status = 'failed', error = :e, finished_at = now()
                                     WHERE id = :id"""), {"e": type(e).__name__, "id": job.id})
                continue
            conn.execute(text("""UPDATE export_job SET status = 'ready', data = :d, size = :s, finished_at = now(),
                                   expires_at = :exp WHERE id = :id"""),
                         {"d": data, "s": len(data), "exp": now + EXPORT_TTL, "id": job.id})
            emit(conn, "DataExportReady", "member", job.member_id, job.member_id, {"export_id": job.id})
            n += 1
