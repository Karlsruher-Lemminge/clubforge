"""Commands rund um Benachrichtigungen (SPEC.md F-NOT-02, SPEC-v2 § 4.5): Einstellungen und Glocke.

Alle laufen offline in der App und sind idempotent („letzte Änderung gewinnt“). Gespeichert werden nur Abweichungen
vom Standard der Regel-Matrix; wer alles auf Standard zurückstellt, hat danach keine Zeile mehr.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, field_validator
from sqlalchemy import Connection, text

from .errors import Problem, say_group
from .ids import stable
from .notify_model import result_bundle
from .notify_rules import BY_KEY

HM = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"


class NotificationPrefSet(BaseModel):
    event_type: str
    push: bool | None = None  # None = Standard der Regel
    mail: bool | None = None
    bell: bool | None = None

    @field_validator("event_type")
    @classmethod
    def _known(cls, v: str) -> str:
        if v not in BY_KEY:
            raise ValueError("unbekannter Ereignistyp")
        return v


class QuietHoursSet(BaseModel):
    enabled: bool
    start: str = Field(pattern=HM)
    end: str = Field(pattern=HM)


class DigestSet(BaseModel):
    frequency: Literal["off", "daily", "weekly"]


class OnboardingDone(BaseModel):
    """Onboarding erledigt oder übersprungen (F-AUTH-04 AK6); ein zweiter Aufruf ändert nichts."""


# Hinweise, die sich je Person dauerhaft wegklicken lassen (core: DISMISSIBLE_HINTS)
DISMISSIBLE_HINTS = ("hint:calendar-groups", "hint:home-nav", "hint:read-receipts", "hint:setup")


# Hinweis zum eigenen Profilbild (F-MEM-04), gilt für genau dieses Bild (Anhang-ID)
PHOTO_HINT = "hint:photo:"


class HintDismiss(BaseModel):
    key: Literal[DISMISSIBLE_HINTS] | Annotated[str, StringConstraints(
        pattern=r"^hint:photo:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")]


class RudelPrefSet(BaseModel):
    rudel_id: UUID
    subscribe_new_topics: bool


class EventPrefSet(BaseModel):
    event_id: UUID
    notify_new_occurrences: bool = False
    reminder_min: int | None = Field(default=None, ge=0, le=2880)  # None = Standard (2 h), 0 = aus


class NotificationRef(BaseModel):
    notification_id: UUID


class MarkAllRead(BaseModel):
    up_to: datetime | None = None  # Zeitpunkt der neuesten Glocken-Zeile, die die Person gesehen hat (Serverzeit)


def notification_pref_set(conn: Connection, actor: UUID, cmd: NotificationPrefSet) -> dict:
    if cmd.push is None and cmd.mail is None and cmd.bell is None:
        conn.execute(text("DELETE FROM notification_pref WHERE member_id = :m AND event_type = :t"),
                     {"m": actor, "t": cmd.event_type})
    else:
        conn.execute(
            text("""INSERT INTO notification_pref (id, member_id, event_type, push, mail, bell)
                    VALUES (:id, :m, :t, :p, :ma, :b)
                    ON CONFLICT (member_id, event_type) DO UPDATE SET push = excluded.push, mail = excluded.mail,
                      bell = excluded.bell, updated_at = now()"""),
            {"id": stable("notification_pref", actor, cmd.event_type), "m": actor, "t": cmd.event_type,
             "p": cmd.push, "ma": cmd.mail, "b": cmd.bell})
    return {"event_type": cmd.event_type}


def quiet_hours_set(conn: Connection, actor: UUID, cmd: QuietHoursSet) -> dict:
    conn.execute(
        text("""INSERT INTO member_setting (id, member_id, quiet_enabled, quiet_from, quiet_to)
                VALUES (:id, :m, :e, :f, :t)
                ON CONFLICT (member_id) DO UPDATE SET quiet_enabled = excluded.quiet_enabled,
                  quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, updated_at = now()"""),
        {"id": stable("member_setting", actor), "m": actor, "e": cmd.enabled, "f": cmd.start, "t": cmd.end})
    return {"enabled": cmd.enabled}


def digest_set(conn: Connection, actor: UUID, cmd: DigestSet) -> dict:
    """Häufigkeit der Mail-Zusammenfassung (F-NOT-01): aus, täglich 07:00, wöchentlich Montag 07:00."""
    conn.execute(
        text("""INSERT INTO member_setting (id, member_id, digest) VALUES (:id, :m, :d)
                ON CONFLICT (member_id) DO UPDATE SET digest = excluded.digest, updated_at = now()"""),
        {"id": stable("member_setting", actor), "m": actor, "d": cmd.frequency})
    return {"frequency": cmd.frequency}


class LocaleSet(BaseModel):
    locale: Literal["de", "en"]


def locale_set(conn: Connection, actor: UUID, cmd: LocaleSet) -> dict:
    """Sprache für Mails, Glocke und Push. Die App folgt dem Gerät, solange hier nichts steht."""
    conn.execute(
        text("""INSERT INTO member_setting (id, member_id, locale) VALUES (:id, :m, :l)
                ON CONFLICT (member_id) DO UPDATE SET locale = excluded.locale, updated_at = now()"""),
        {"id": stable("member_setting", actor), "m": actor, "l": cmd.locale})
    return {"locale": cmd.locale}


def onboarding_done(conn: Connection, actor: UUID, cmd: OnboardingDone) -> dict:
    conn.execute(
        text("""INSERT INTO member_setting (id, member_id, onboarded_at) VALUES (:id, :m, now())
                ON CONFLICT (member_id) DO UPDATE SET onboarded_at = coalesce(member_setting.onboarded_at, now()),
                  updated_at = now()"""),
        {"id": stable("member_setting", actor), "m": actor})
    return {}


def hint_dismiss(conn: Connection, actor: UUID, cmd: HintDismiss) -> dict:
    """Weggeklickt bleibt weggeklickt, auf allen Geräten und nach neuer Anmeldung; ein zweiter Aufruf ändert nichts."""
    if cmd.key.startswith(PHOTO_HINT):  # nur der zum letzten Bild bleibt, sonst wüchse die Liste mit jedem neuen
        conn.execute(text("""UPDATE member_setting SET dismissed_hints =
                               (SELECT coalesce(jsonb_agg(h), '[]'::jsonb)
                                FROM jsonb_array_elements_text(dismissed_hints) h
                                WHERE h NOT LIKE 'hint:photo:%' OR h = :k)
                             WHERE member_id = :m"""), {"m": actor, "k": cmd.key})
    conn.execute(
        text("""WITH k AS (SELECT jsonb_build_array(CAST(:k AS text)) AS v)
                INSERT INTO member_setting (id, member_id, dismissed_hints) SELECT :id, :m, v FROM k
                ON CONFLICT (member_id) DO UPDATE SET
                  dismissed_hints = CASE WHEN member_setting.dismissed_hints @> excluded.dismissed_hints
                                         THEN member_setting.dismissed_hints
                                         ELSE member_setting.dismissed_hints || excluded.dismissed_hints END,
                  updated_at = now()"""),
        {"id": stable("member_setting", actor), "m": actor, "k": cmd.key})
    return {"key": cmd.key}


def rudel_pref_set(conn: Connection, actor: UUID, cmd: RudelPrefSet) -> dict:
    if not conn.execute(text("SELECT 1 FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"),
                        {"r": cmd.rudel_id, "m": actor}).first():
        raise Problem(403, "forbidden", say_group("detail.not_group_member", "Du bist kein Mitglied {this.gen}"))
    conn.execute(
        text("""INSERT INTO rudel_notification_pref (id, member_id, rudel_id, subscribe_new_topics)
                VALUES (:id, :m, :r, :s)
                ON CONFLICT (member_id, rudel_id) DO UPDATE SET subscribe_new_topics = excluded.subscribe_new_topics,
                  updated_at = now()"""),
        {"id": stable("rudel_notification_pref", actor, cmd.rudel_id), "m": actor, "r": cmd.rudel_id,
         "s": cmd.subscribe_new_topics})
    return {"rudel_id": str(cmd.rudel_id)}


def event_pref_set(conn: Connection, actor: UUID, cmd: EventPrefSet) -> dict:
    if not conn.execute(text("SELECT 1 FROM event WHERE id = :e AND deleted_at IS NULL"),
                        {"e": cmd.event_id}).first():  # RLS: nur sichtbare Termine
        raise Problem(404, "not_found", "Termin nicht gefunden")
    if not cmd.notify_new_occurrences and cmd.reminder_min is None:
        conn.execute(text("DELETE FROM event_notification_pref WHERE member_id = :m AND event_id = :e"),
                     {"m": actor, "e": cmd.event_id})
    else:
        conn.execute(
            text("""INSERT INTO event_notification_pref (id, member_id, event_id, notify_new_occurrences, reminder_min)
                    VALUES (:id, :m, :e, :n, :r)
                    ON CONFLICT (member_id, event_id) DO UPDATE SET
                      notify_new_occurrences = excluded.notify_new_occurrences, reminder_min = excluded.reminder_min,
                      updated_at = now()"""),
            {"id": stable("event_notification_pref", actor, cmd.event_id), "m": actor, "e": cmd.event_id,
             "n": cmd.notify_new_occurrences, "r": cmd.reminder_min})
    return {"event_id": str(cmd.event_id)}


def notification_mark_read(conn: Connection, actor: UUID, cmd: NotificationRef) -> dict:
    conn.execute(text("""UPDATE notification SET read_at = now(), updated_at = now()
                         WHERE id = :i AND member_id = :m AND read_at IS NULL"""),
                 {"i": cmd.notification_id, "m": actor})
    return {"notification_id": str(cmd.notification_id)}


def notification_mark_all_read(conn: Connection, actor: UUID, cmd: MarkAllRead) -> dict:
    """Setzt nur, was die Person gesehen hat (`up_to`): Eintragungen, die offline erst danach eintrafen, bleiben
    ungelesen. Ein zweiter Aufruf ändert nichts."""
    res = conn.execute(
        text("""UPDATE notification SET read_at = now(), updated_at = now()
                WHERE member_id = :m AND read_at IS NULL
                  AND (CAST(:u AS timestamptz) IS NULL OR date_trunc('milliseconds', created_at) <= :u)"""),
        {"m": actor, "u": cmd.up_to})
    return {"marked": res.rowcount}


class CommandSeen(BaseModel):
    """Ergebnisse eigener Commands, deren Hinweis (Toast) die Person bei geöffneter App gesehen hat (Issue #7)."""

    ids: list[UUID] = Field(min_length=1, max_length=50)


def command_seen(conn: Connection, actor: UUID, cmd: CommandSeen) -> dict:
    """Merkt sich „gesehen“ am Protokoll des Commands (`command_log.seen_at`): Der Zustell-Job verwirft danach Push und
    Mail zu diesem Ergebnis (`delivery._precheck`), die Glocke wird gelesen. Hat der Worker sie noch nicht angelegt,
    legt er sie gleich gelesen an (`notify_recipients.commitment_rejected`). Nur eigene Commands; fremde und unbekannte
    IDs ändern still nichts. Wiederholungen ebenso."""
    ids = list(dict.fromkeys(cmd.ids))
    seen = conn.execute(text("""UPDATE command_log SET seen_at = now()
                                WHERE id = ANY(:ids) AND member_id = :m AND seen_at IS NULL"""),
                        {"ids": ids, "m": actor}).rowcount
    conn.execute(text("""UPDATE notification SET read_at = now(), updated_at = now()
                         WHERE id = ANY(:b) AND member_id = :m AND read_at IS NULL"""),
                 {"b": [stable("notification", "bundle", result_bundle(i), actor) for i in ids], "m": actor})
    return {"seen": seen}


HANDLERS: dict = {
    "notification_pref.set": (NotificationPrefSet, notification_pref_set),
    "notification_quiet_hours.set": (QuietHoursSet, quiet_hours_set),
    "notification_digest.set": (DigestSet, digest_set),
    "onboarding.done": (OnboardingDone, onboarding_done),
    "hint.dismiss": (HintDismiss, hint_dismiss),
    "member_locale.set": (LocaleSet, locale_set),
    "rudel_notification_pref.set": (RudelPrefSet, rudel_pref_set),
    "event_notification_pref.set": (EventPrefSet, event_pref_set),
    "notification.mark_read": (NotificationRef, notification_mark_read),
    "notification.mark_all_read": (MarkAllRead, notification_mark_all_read),
    "command.seen": (CommandSeen, command_seen),
}
