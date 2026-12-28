"""Aussehen der Mails: Farben und Logo des Vereins, Datumsformen und die Bausteine, aus denen `templates/mail.*` eine
Mail zusammensetzt.

Das Logo steckt als PNG in der Mail (`cid:`). Nachgeladen wird nichts: Niemand erfährt, ob eine Mail geöffnet wurde.
Farben kommen aus der Verwaltung (`brand`) vor CLUB_*; Schrift darauf und der Knopf auf der Karte bleiben auch bei
hellen Vereinsfarben lesbar. Für dunkle Mailprogramme gibt es eigene Töne (`prefers-color-scheme`).
"""

import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from . import club_config
from .config import CLUBFORGE_INK, settings
from .i18n import t
from .notify_model import TZ
from .terms import fmt

INK, CARD, CARD_DARK = "#1c1917", "#ffffff", "#24201d"
LOGO_CID = "vereinslogo@clubforge"
LOGO_PX = 120  # angezeigt mit 40 px, scharf auf dichten Bildschirmen

WEEKDAYS = {"de": ("Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"), "en": ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")}
MONTHS = {
    "de": ("Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November",
           "Dezember"),
    "en": ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"),
}


# ---------------------------------------------------------------- Farben


def _rgb(c: str) -> tuple[int, int, int]:
    return int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)


def _luminance(c: str) -> float:
    r, g, b = (v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in (x / 255 for x in _rgb(c)))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: str, b: str) -> float:
    hi, lo = sorted((_luminance(a), _luminance(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def ink_on(c: str) -> str:
    """Schrift auf `c`: Weiß, sobald es gut lesbar ist, sonst Schwarz (eines von beiden hat immer 4,5:1)."""
    return "#ffffff" if contrast("#ffffff", c) >= 4.5 else "#000000"


def _lighten(c: str, ground: str, least: float) -> str:
    """`c` so weit zu Weiß mischen, bis es sich von `ground` abhebt."""
    for step in range(11):
        mixed = "#" + "".join(f"{round(x + (255 - x) * step / 10):02x}" for x in _rgb(c))
        if contrast(mixed, ground) >= least:
            return mixed
    return "#ffffff"


def _color(*values: str | None) -> str:
    """Erste gültige Farbe; Werte aus der Umgebung prüft sonst niemand, und sie landen im Stil der Mail."""
    return next((v.lower() for v in values if v and re.fullmatch(r"#[0-9a-fA-F]{6}", v)), CLUBFORGE_INK)


def _for_white(c: str) -> str:
    """Kräftige Farbe so weit abdunkeln, dass Weiß darauf lesbar ist; helle bleiben."""
    if contrast(c, CARD) < 3:
        return c
    for step in range(11):
        mixed = "#" + "".join(f"{round(x * (1 - step / 20)):02x}" for x in _rgb(c))
        if contrast(mixed, "#ffffff") >= 4.5:
            return mixed
    return c


@dataclass(frozen=True)
class Look:
    club: str
    bar: str  # Balken der Karte und Kopf des Kalenderblatts
    on_bar: str
    button: str
    on_button: str
    dark: str  # Balken, Kalenderblatt und Knopf im dunklen Mailprogramm
    on_dark: str
    privacy_url: str
    imprint_url: str | None
    logo: bytes | None = field(default=None, repr=False)


def look(cfg: dict | None = None) -> Look:
    from . import webapp  # erst hier: webapp → manifest → Anmeldung → mail

    cfg = club_config.cached() if cfg is None else cfg
    b, c = cfg.get("brand") or {}, settings.club
    primary = _for_white(_color(b.get("primary"), c.primary))
    deep = _color(b.get("dark"), c.dark)
    button = next(x for x in (primary, deep, INK) if contrast(x, CARD) >= 3)
    dark = _lighten(_color(b.get("primary_dark"), None if b.get("primary") else c.primary_dark, primary), CARD_DARK, 3)
    legal = club_config.legal(cfg)
    return Look(club=b.get("name") or settings.club_name, bar=primary, on_bar=ink_on(primary), button=button,
                on_button=ink_on(button), dark=dark, on_dark=ink_on(dark),
                privacy_url=legal["privacy_url"] or settings.public_url + "/privacy",
                imprint_url=legal["imprint_url"] or None, logo=webapp.icon(cfg, "any", LOGO_PX)[0])


# ---------------------------------------------------------------- Texte und Datum


def lang(locale: str | None) -> str:
    return "en" if locale == "en" else "de"


def say(locale: str | None, key: str, german: str) -> str:
    """Fester Satz mit den Begriffen des Vereins (`{event.one}` …). Nie mit Texten von Personen füllen."""
    terms = club_config.terms(club_config.cached(), locale=lang(locale))
    return fmt(t(locale, key, german), terms["group"], terms)


def day(dt: datetime, locale: str | None = None, *, weekday: bool = True) -> str:
    """„Do 7. Januar“, englisch „Thu 7 January“."""
    d, loc = dt.astimezone(TZ), lang(locale)
    text = f"{d.day}{'.' if loc == 'de' else ''} {MONTHS[loc][d.month - 1]}"
    return f"{WEEKDAYS[loc][d.weekday()]} {text}" if weekday else text


def clock(dt: datetime, locale: str | None = None, *, unit: bool = True) -> str:
    d = dt.astimezone(TZ)
    return f"{d.hour}:{d.minute:02d}" + (" Uhr" if unit and lang(locale) == "de" else "")


def tile(dt: datetime, locale: str | None = None, *, off: bool = False) -> dict[str, Any]:
    """Kalenderblatt; `off`: rot und durchgestrichen."""
    d, loc = dt.astimezone(TZ), lang(locale)
    return {"weekday": WEEKDAYS[loc][d.weekday()], "day": d.day, "month": MONTHS[loc][d.month - 1][:3], "off": off}


def one_line(s: str, n: int) -> str:
    """Einzeilig und höchstens `n` Zeichen, gekürzt an einer Wortgrenze."""
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) <= n:
        return s
    cut = s[: n - 1]
    return (cut.rsplit(" ", 1)[0] if " " in cut[n // 2:] else cut).rstrip(" ,;:–-") + "…"


# ---------------------------------------------------------------- Inhalt


@dataclass
class Content:
    """Inhalt einer Mail, unabhängig vom Rahmen. `blocks` sind Wörterbücher mit `kind`:

    `text` (text, soft) · `rich` (html als Markup, text) · `code` (code) · `event` (tile, title, rows mit label/old/new)
    · `person` (initial, name, sub) · `quote` (text) · `warn` (title, text) · `tag` (text) · `section` (text)
    · `item` (tile, title, sub, chip, on, url)
    """

    subject: str
    heading: str
    blocks: list[dict[str, Any]] = field(default_factory=list)
    button: str | None = None  # None: nach dem Ziel (mail.button_for)
    after: str | None = None  # leiser Satz unter dem Knopf
    preheader: str | None = None


def para(text: str, *, soft: bool = False) -> dict[str, Any]:
    return {"kind": "text", "text": text, "soft": soft}


def event(dt: datetime, title: str, rows: list[dict[str, Any] | None], locale: str | None = None, *,
          off: bool = False) -> dict[str, Any]:
    return {"kind": "event", "tile": tile(dt, locale, off=off), "date": day(dt, locale), "title": one_line(title, 200),
            "rows": [r for r in rows if r]}


def row(new: str | None, old: str | None = None, label: str | None = None, *, strong: bool = False) -> dict | None:
    """Zeile unter dem Titel eines Termins; `old` steht durchgestrichen davor."""
    if not new and not old:
        return None
    return {"new": one_line(new, 200) if new else None, "old": one_line(old, 200) if old else None, "label": label,
            "strong": strong or old is not None}


def person(name: str, sub: str) -> dict[str, Any]:
    name = one_line(name, 80)
    return {"kind": "person", "initial": name[:1].upper(), "name": name, "sub": one_line(sub, 160)}


def warning(body: str, locale: str | None = None) -> list[dict[str, Any]]:
    """„… Warst du das nicht? Dann …“ aus den Hinweisen zum Konto: der zweite Teil steht in einem eigenen Kasten."""
    question = t(locale, "mail.not_you", "Warst du das nicht?")
    first, found, rest = body.partition(question)
    if not found:
        return [para(body)]
    box = {"kind": "warn", "title": question, "text": rest.strip()}
    return [para(first.strip()), box] if first.strip() else [box]
