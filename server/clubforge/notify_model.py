"""Regel-Matrix: Bausteine ohne Datenbankzugriff (SPEC.md § 5, F-NOT-01…04).

Die Entscheidung, wer über welchen Kanal etwas bekommt, ist eine reine Funktion (`decide`): Regel, Einstellungen der
Person, Ruhezeit und Uhrzeit rein, Auftrag raus. Dadurch lässt sie sich mit einer vorgegebenen Uhr testen.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Berlin")
Priority = Literal["low", "normal", "high"]
WEEKDAYS = ("Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa.", "So.")
WEEKDAYS_EN = ("Mon.", "Tue.", "Wed.", "Thu.", "Fri.", "Sat.", "Sun.")

# F-NOT-04: Standard-Ruhezeit
QUIET_FROM, QUIET_TO = "22:00", "07:00"
# F-NOT-04 AK1: „Termin heute abgesagt“ durchbricht die Ruhezeit nur, wenn der Termin innerhalb der nächsten 12 h liegt
URGENT_WITHIN = timedelta(hours=12)
MAIL_SOON_WITHIN = timedelta(hours=48)  # „Termin geändert“: Mail nur, wenn der Termin in weniger als 48 h beginnt
UNREAD_MAIL_AFTER = timedelta(hours=24)  # „@Erwähnung“: Mail, wenn nach 24 h noch ungelesen
# Ergebnis eines eigenen Commands (Zusage abgelehnt, Warteliste): Push und Mail erst nach dieser Frist und nur, wenn das
# Gerät den Hinweis bis dahin nicht als gesehen gemeldet hat (`command.seen`, delivery._precheck). Wer die App offen
# hat, sieht nur den Toast (Issue #7).
SEEN_GRACE = timedelta(minutes=2)
# Mitteilung über die App-Sperre: die einzige Mail, die eine gesperrte Person noch bekommt (delivery._precheck)
APP_BLOCKED_TAG = "app_blocked"


def fmt_when(dt: datetime, locale: str | None = None) -> str:
    """„Mi., 14.10., 18:30 Uhr“ in der Vereinszeit (Benachrichtigungen sind Texte, kein Client rechnet sie um).
    Ohne Sprache bleibt das deutsche Format mit „Uhr“."""
    d = dt.astimezone(TZ)
    if locale == "en":
        return f"{WEEKDAYS_EN[d.weekday()]}, {d.day:02d}.{d.month:02d}., {d.hour:02d}:{d.minute:02d}"
    return f"{WEEKDAYS[d.weekday()]}, {d.day:02d}.{d.month:02d}., {d.hour:02d}:{d.minute:02d} Uhr"


def result_bundle(command_id: UUID | str) -> str:
    """Glocken-Schlüssel für das Ergebnis eines Commands: Consumer und `command.seen` kommen so auf dieselbe Zeile."""
    return f"command/{command_id}"


def starts_within(limit: timedelta) -> Callable[["Notice", datetime], bool]:
    """Bedingung „Termin beginnt in weniger als `limit`“ (und liegt noch vor uns)."""

    def check(n: "Notice", now: datetime) -> bool:
        return n.starts_at is not None and now <= n.starts_at < now + limit

    return check


def urgent(starts_at: datetime | None, now: datetime) -> Priority:
    """Priorität „hoch wenn < 12 h“ (Absage eines nahen Termins)."""
    return "high" if starts_at is not None and now <= starts_at < now + URGENT_WITHIN else "normal"


@dataclass(frozen=True)
class Notice:
    """Was eine Regel für eine Person ergibt, unabhängig von Kanälen und Einstellungen."""

    member_id: UUID
    title: str
    body: str | None
    url: str
    priority: Priority = "normal"
    starts_at: datetime | None = None  # Beginn des betroffenen Termins, für Bedingungen der Matrix
    message_id: UUID | None = None
    conversation_id: UUID | None = None
    tag: str | None = None  # Bündelung im Push (Unterhaltung)
    # Titel, wenn mehrere Push im Bündelfenster zusammenkommen; {n} ist die Zahl („{n} neue Nachrichten in X“)
    bundle_title: str | None = None
    no_preview: bool = False  # Unterhaltung mit Frist: kein Nachrichtentext in Push und Mail
    bundle: str | None = None  # Glocke: ein Eintrag je Schlüssel, der aktualisiert wird (Reaktionen)
    mail_body: str | None = None  # eigener, längerer Text nur für die Mail („Wichtig“: der ganze Text), sonst `body`
    command_id: UUID | None = None  # Ergebnis dieses Commands: Push und Mail entfallen, wenn das Gerät es gesehen hat
    plugin_id: UUID | None = None  # Absender ist ein Plugin: Der Versand prüft die Freigabe der Person erneut
    plugin_to: str | None = None  # `person`, `self` oder `role:<rolle>`: Der Versand prüft auch das erneut
    details: dict | None = None  # nur für die Mail: was beim Versand nicht mehr nachzuschlagen ist (mail_content.py)
    read: bool = False  # Glocke gleich als gelesen anlegen (Ergebnis schon auf dem Gerät gesehen)


@dataclass(frozen=True)
class Rule:
    """Eine Zeile der Matrix aus SPEC.md § 5. Ohne `recipients` ist sie nur vorbereitet."""

    key: str
    label: str
    group: str
    events: tuple[str, ...] = ()
    push: bool = False
    mail: bool = False
    bell: bool = False
    digest: bool = False  # nur Kennzeichen für den Mail-Digest (A5), hier ohne Wirkung
    recipients: Callable | None = None  # (conn, ev, now) -> Iterable[Notice]
    push_when: Callable[[Notice, datetime], bool] | None = None
    mail_when: Callable[[Notice, datetime], bool] | None = None
    mail_delay: timedelta | None = None
    push_delay: timedelta | None = None
    only_if_unread: bool = False  # verzögerte Mail wird verworfen, wenn die Unterhaltung inzwischen gelesen ist
    mail_forced: bool = False  # Mail auch bei abgeschalteter Mail (Neuigkeit „Wichtig“, SPEC.md § 5 „✓ (immer)“)
    hint: str = ""  # Zusatz für die Einstellungsseite, z. B. „Mail nur bei Beginn in weniger als 48 h“
    # Die Meldung darf an die handelnde Person selbst gehen (Ergebnis ihres eigenen Commands); sonst nie an sie
    to_actor: bool = False


@dataclass(frozen=True)
class Pref:
    """Abweichung einer Person vom Standard; None = Standard der Regel."""

    push: bool | None = None
    mail: bool | None = None
    bell: bool | None = None


@dataclass(frozen=True)
class Quiet:
    enabled: bool = True
    start: str = QUIET_FROM
    end: str = QUIET_TO


@dataclass(frozen=True)
class DeliverySpec:
    channel: Literal["push", "mail"]
    status: Literal["pending", "suppressed"]
    reason: str | None
    not_before: datetime


@dataclass(frozen=True)
class Plan:
    bell: bool
    deliveries: tuple[DeliverySpec, ...] = field(default_factory=tuple)


def _hm(v: str) -> time:
    h, m = v.split(":")
    return time(int(h), int(m))


def in_quiet_hours(now: datetime, quiet: Quiet | None) -> bool:
    """Liegt `now` in der Ruhezeit? Die Zeitspanne darf über Mitternacht gehen (22:00–07:00); Beginn = Ende heißt
    „nie“. Die Uhrzeit ist die Vereinszeit Europe/Berlin."""
    q = quiet or Quiet()
    if not q.enabled:
        return False
    start, end, t = _hm(q.start), _hm(q.end), now.astimezone(TZ).time()
    if start == end:
        return False
    return start <= t < end if start < end else (t >= start or t < end)


def decide(rule: Rule, notice: Notice, pref: Pref | None, quiet: Quiet | None, now: datetime) -> Plan:
    """Kanäle für eine Benachrichtigung: Standard der Regel, überschrieben durch die Einstellung der Person.

    Push in der Ruhezeit wird verworfen (`suppressed`/`quiet_hours`), außer bei Priorität hoch (F-NOT-04 AK1); mit
    `push_delay` zählt die Uhrzeit, zu der er fällig wird.
    Eine Regel mit `mail_forced` schickt die Mail unabhängig von der Einstellung der Person.
    Die Glocke kennt keine Ruhezeit, Mails auch nicht."""
    p = pref or Pref()
    want = {
        "push": rule.push if p.push is None else p.push,
        "mail": rule.mail if p.mail is None or rule.mail_forced else p.mail,
        "bell": rule.bell if p.bell is None else p.bell,
    }
    out: list[DeliverySpec] = []
    if want["push"] and (rule.push_when is None or rule.push_when(notice, now)):
        at = now + (rule.push_delay or timedelta())
        if notice.priority != "high" and in_quiet_hours(at, quiet):
            out.append(DeliverySpec("push", "suppressed", "quiet_hours", at))
        else:
            out.append(DeliverySpec("push", "pending", None, at))
    if want["mail"] and (rule.mail_when is None or rule.mail_when(notice, now)):
        out.append(DeliverySpec("mail", "pending", None, now + (rule.mail_delay or timedelta())))
    return Plan(want["bell"], tuple(out))
