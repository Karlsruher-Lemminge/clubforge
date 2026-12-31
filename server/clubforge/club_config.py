"""Vereinskonfiguration als Daten (SPEC-plattform § 4.2/4.3): fester Schlüsselkatalog, Commands für Vereins-Admins,
wirksame Werte und Modulschalter.

Eine Zeile `club_setting` je Schlüssel aus CATALOG (Typen in packages/core/src/club-config.ts). Es gilt der Wert aus der
Datenbank, sonst der Startwert aus der Umgebung (`CLUB_*`, `CF_MODULES`), sonst der neutrale Standard im Code.
`config.set` ersetzt den Wert eines Schlüssels als Ganzes, `config.unset` fällt auf den Startwert zurück. Alle Werte
gehen per Sync an alle Mitglieder; Geheimnisse gehören nicht hierher.

Module: Ausgeschaltet heißt, die Commands und REST-Endpunkte der Funktion antworten mit `module_disabled`
(`require_command`, `require_module`), die App blendet sie aus; vorhandene Daten bleiben."""

import json
import time
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, field_validator, model_validator
from sqlalchemy import Connection, text

from . import authz, club_font, videoconv
from .audit import write as audit_write
from .config import CUSTOM_FONT, Club, settings
from .errors import Problem, current_locale, phrase, say
from .i18n import t
from .ids import stable
from .outbox import emit
from .terms import DEFAULT_TERMS, DEFAULT_TERMS_EN, Group

Key = Literal["terms", "brand", "modules", "profile", "info_pages", "menu_links", "event_defaults", "notify_defaults",
              "search", "legal", "chats", "members", "moderation", "files", "videos", "personal_api",
              "profile_fields", "calendar", "read_receipts", "real_names", "sign_in", "app_releases",
              "member_office"]

Color = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$", to_lower=True)]
Sha = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
# Begriffe stehen in Sätzen: Buchstaben, Leerzeichen, Bindestrich und Apostroph
Word = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40,
                                        pattern=r"^[A-Za-zÄÖÜäöüßÀ-ÿ' -]+$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---------------------------------------------------------------- Begriffe

TERM_KEYS = ("group", "department", "member", "event", "channel", "topic")


class Term(_Strict):
    one: Word
    other: Word
    gender: Literal["m", "f", "n"]
    compound: Word | None = None


class Terms(_Strict):
    group: Term | None = None
    department: Term | None = None
    member: Term | None = None
    event: Term | None = None
    channel: Term | None = None
    topic: Term | None = None


# ---------------------------------------------------------------- Marke

class Brand(_Strict):
    name: Name | None = None
    short_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30)] | None = None
    primary: Color | None = None
    dark: Color | None = None
    accent: Color | None = None
    signal: Color | None = None
    primary_dark: Color | None = None
    header_dark: Color | None = None
    signal_dark: Color | None = None
    logo: Sha | None = None  # für dunklen Grund
    logo_light: Sha | None = None  # für hellen Grund
    favicon: Sha | None = None
    # Schriftpaar aus FONT_SETS und Farbschema (SPEC-darstellung § 0): Vereinsfarben, eine Vereinsschrift oder „immer
    # dunkel“ kommen nur so in die App, nie als Standard des Produkts. `custom` ist die Schrift der Instanz
    # (club_font.py), nur wählbar, wenn der Betrieb sie eingerichtet hat
    font: Literal["fjalla-lato", "bigshoulders-barlow", "custom"] | None = None
    scheme: Literal["choice", "dark", "light"] | None = None
    # Start bei `choice`, solange eine Person nichts gewählt hat; `system` folgt dem Gerät
    scheme_default: Literal["system", "dark", "light"] | None = None


# ---------------------------------------------------------------- Module

MODULES = ("rides", "polls", "news", "attachments", "guests", "direct_messages", "directory", "ical", "integrations",
           "gcal", "link_previews", "attendance", "videos",
           "personal_api", "apps", "live_location", "drive")
MODULE_LABEL = {"rides": "Mitfahrten", "polls": "Umfragen", "news": "Neuigkeiten", "attachments": "Anhänge",
                "guests": "Gäste", "direct_messages": "Direktnachrichten", "directory": "Verzeichnis",
                "ical": "Kalender-Abo", "integrations": "Integrationen", "gcal": "Google-Kalender",
                "link_previews": "Linkvorschau", "attendance": "Anwesenheit", "videos": "Videos",
                "personal_api": "Zugriff für Programme", "apps": "Apps", "live_location": "Live-Standort",
                "drive": "Google Drive"}
# Standardmäßig aus, bis ein Admin sie einschaltet oder CF_MODULES sie nennt: Integrationen öffnen den Verein nach
# außen, der Google-Kalender-Abgleich gibt Termine an Google, Anwesenheit ist eine zusätzliche Erhebung über Personen,
# Videos brauchen viel Rechenzeit und Speicher, Keys lassen Programme als eine Person handeln, Apps bekommen Angaben zu
# Personen, der Live-Standort zeigt, wo jemand gerade ist, und Google Drive legt Pläne mit Namen bei Google ab
DEFAULT_OFF = ("integrations", "gcal", "attendance", "videos", "personal_api", "apps", "live_location", "drive")
# Commands je Modul (Präfix oder voller Name); Gäste prüft commitment.set selbst
MODULE_COMMANDS = {"rides": ("ride.",), "polls": ("poll.",), "news": ("news.",),
                   "direct_messages": ("conversation.create_dm", "conversation.add_participants", "conversation.leave"),
                   "attachments": ("attachment.", "route.update"),
                   "integrations": ("ext.",), "attendance": ("attendance.",)}


class Modules(_Strict):
    rides: bool | None = None
    polls: bool | None = None
    news: bool | None = None
    attachments: bool | None = None
    guests: bool | None = None
    direct_messages: bool | None = None
    directory: bool | None = None
    ical: bool | None = None
    integrations: bool | None = None
    gcal: bool | None = None
    link_previews: bool | None = None
    live_location: bool | None = None
    attendance: bool | None = None
    personal_api: bool | None = None
    apps: bool | None = None
    videos: bool | None = None
    drive: bool | None = None


# ---------------------------------------------------------------- Profil, Seiten, Links

PROFILE_FIELDS = ("phone", "contact_email", "birthday", "city", "address", "strava", "instagram", "about",
                  "disciplines")
OPT_IN_FIELDS = ("address",)  # nur, wenn der Verein sie ausdrücklich nennt (F-MEM-03 AK5)


class Discipline(_Strict):
    id: Slug
    label: Name


class Profile(_Strict):
    disciplines: list[Discipline] = Field(default_factory=list, max_length=40)
    # angebotene Felder; ohne Angabe alle außer OPT_IN_FIELDS
    fields: list[Literal["phone", "contact_email", "birthday", "city", "address", "strava", "instagram", "about",
                        "disciplines"]] | None = None

    @field_validator("disciplines")
    @classmethod
    def _unique(cls, v: list[Discipline]) -> list[Discipline]:
        if len({d.id for d in v}) != len(v):
            raise ValueError("Sportarten: jede ID nur einmal")
        return v


class OwnField(_Strict):
    """Eigenes Profilfeld des Vereins (Migration 0080), gespeichert als `own.<id>`. Der Wert ist immer Text: freier
    Text, eine der Möglichkeiten oder ein Datum. Eine umbenannte Möglichkeit lässt Gespeichertes stehen."""

    id: Slug
    label: Name
    kind: Literal["text", "select", "date"]
    options: list[Name] | None = Field(default=None, min_length=1, max_length=40)

    @model_validator(mode="after")
    def _options(self) -> "OwnField":
        if (self.kind == "select") != (self.options is not None):
            raise ValueError("Eigene Felder: Möglichkeiten gehören genau zu einer Auswahl")
        if self.options and len(set(self.options)) != len(self.options):
            raise ValueError("Eigene Felder: jede Möglichkeit nur einmal")
        return self


class ProfileFields(_Strict):
    """Eigener Schlüssel statt eines Felds in `profile`: Eine ältere App ersetzt `profile` als Ganzes und nähme die
    Felder mit, danach löschte der Worker die Angaben."""

    items: list[OwnField] = Field(default_factory=list, max_length=20)

    @field_validator("items")
    @classmethod
    def _unique(cls, v: list[OwnField]) -> list[OwnField]:
        if len({f.id for f in v}) != len(v):
            raise ValueError("Eigene Felder: jede ID nur einmal")
        return v


class InfoPage(_Strict):
    id: Slug
    title: Name
    hint: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)] | None = None
    body: Annotated[str, StringConstraints(max_length=20000)]


class InfoPages(_Strict):
    pages: list[InfoPage] = Field(default_factory=list, max_length=20)

    @field_validator("pages")
    @classmethod
    def _unique(cls, v: list[InfoPage]) -> list[InfoPage]:
        if len({p.id for p in v}) != len(v):
            raise ValueError("Info-Seiten: jede ID nur einmal")
        return v


HttpsUrl = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500,
                                           pattern=r"^https://[^\s/]+\.[^\s]+$")]


# Wie `LINK_ICONS` in core
LinkIcon = Literal["book", "calendar", "heart", "info", "mail", "message", "users"]


class MenuLink(_Strict):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    url: HttpsUrl
    hint: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)] | None = None
    icon: LinkIcon | None = None


class MenuLinks(_Strict):
    links: list[MenuLink] = Field(default_factory=list, max_length=20)


# ---------------------------------------------------------------- Datenschutz und Impressum

Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=r"^[^\r\n]+$")]
LegalBody = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20000)]


class LegalText(_Strict):
    de: LegalBody | None = None
    en: LegalBody | None = None


class Legal(_Strict):
    """Angaben der öffentlichen Seiten /privacy und /delete-account und der Links im Manifest (SPEC-plattform
    § 4.2 „Identität“). Was fehlt, kommt aus den Startwerten (`CF_CLUB_ADDRESS`, `CF_PRIVACY_CONTACT`, `CF_LEGAL_*`).
    `privacy_text` ergänzt den Standardtext je Sprache (Markdown-light, `markdown.to_html`); wer einen ganz eigenen
    Text will, verweist mit `privacy_url` auf die eigene Seite."""

    address: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)] | None = None
    contact: Line | None = None
    hosting: Line | None = None  # füllt „[Name des Hosting-Anbieters, Serverstandort]“ im Standardtext
    privacy_url: HttpsUrl | None = None
    imprint_url: HttpsUrl | None = None
    account_deletion_url: HttpsUrl | None = None
    privacy_text: LegalText | None = None


# ---------------------------------------------------------------- Standardwerte

REMINDER_MIN = (0, 30, 60, 120, 240, 1440)  # wie REMINDER_OPTIONS in packages/core; 0 = aus
DEFAULT_REMINDER_MIN = 120


class EventDefaults(_Strict):
    """Vorbelegung des Termin-Formulars und Standard-Vorlauf der Erinnerung (die Person kann ihn ändern)."""

    rsvp_deadline_min: int | None = Field(default=None, ge=0, le=43200)
    waitlist: bool | None = None
    allow_guests: bool | None = None
    reminder_min: int | None = None

    @field_validator("reminder_min")
    @classmethod
    def _reminder(cls, v: int | None) -> int | None:
        if v is not None and v not in REMINDER_MIN:
            raise ValueError(f"Erinnerung: eine von {', '.join(map(str, REMINDER_MIN))} Minuten")
        return v


class Channels(_Strict):
    push: bool | None = None
    mail: bool | None = None
    bell: bool | None = None


class NotifyDefaults(_Strict):
    """Standardkanäle je Regel für diesen Verein; die Einstellung der Person geht weiter vor."""

    rules: dict[str, Channels] = Field(default_factory=dict)

    @field_validator("rules")
    @classmethod
    def _known(cls, v: dict[str, Channels]) -> dict[str, Channels]:
        from .notify_rules import BY_KEY

        unknown = sorted(k for k in v if k not in BY_KEY)
        if unknown:
            raise ValueError(f"Unbekannte Regel: {', '.join(unknown)}")
        return v


Synonyms = Annotated[list[Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, min_length=2,
                                                           max_length=40, pattern=r"^[\wäöüß-]+$")]],
                     Field(min_length=2, max_length=10)]


class Search(_Strict):
    synonyms: list[Synonyms] = Field(default_factory=list, max_length=200)
    # Semantische Suche (F-SRCH-02): False schaltet sie ab, sonst an, sobald der Server sie anbietet (CF_EMBEDDINGS_URL)
    semantic: bool | None = None


class Chats(_Strict):
    # Gruppen-DM: Wer hinzukommt, sieht die bisherigen Nachrichten (Migration 0044; Standard nein, None = Standard)
    dm_history_for_new: bool | None = None


class ReadReceipts(_Strict):
    """Lesebestätigung (Migration 0092, `cf_receipts_from`), Standard an. Ein eigener Schlüssel statt eines Felds in
    `chats`: Ältere Apps speichern `chats` als Ganzes und schalteten sie sonst wieder ein."""
    enabled: bool


class RealNames(_Strict):
    """Klarnamen aus der Mitgliederverwaltung (Migration 0100, `cf_real_names`), Standard aus. Eigener Schlüssel aus
    demselben Grund wie bei `ReadReceipts`."""
    enabled: bool


class MemberOffice(_Strict):
    """Weg zur Mitgliederverwaltung: Wo die App an sie verweist, wird das Wort zum Link, auf die Seite zur
    Selbstbedienung (`url`, z. B. das Mitgliederportal der Vereinssoftware), sonst als Mail. Nur für angemeldete
    Mitglieder, nie im öffentlichen Manifest. In `email` nur Zeichen, die in `mailto:` nichts anhängen."""
    email: Annotated[str, StringConstraints(strip_whitespace=True, max_length=254,
                                            pattern=r"^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")
                     ] | None = None
    url: HttpsUrl | None = None


class SignIn(_Strict):
    """Wer außer den Vereins-Admins (immer) einen zweiten Schritt beim Anmelden braucht (Migration 0113)"""
    second_factor_all: bool | None = None
    second_factor_roles: Annotated[list[UUID], Field(max_length=200)] | None = None


class Members(_Strict):
    # Mitglieder ohne erste Anmeldung (Migration 0047): für andere verborgen (`cf_hidden_until_login`, `member.listed`)
    # bzw. ohne Mails (Benachrichtigungen, Zusammenfassung); None = Standard aus
    hidden_until_login: bool | None = None
    no_mail_until_login: bool | None = None


class Moderation(_Strict):
    # Bilder in Gruppenkanälen, Neuigkeiten, Terminen und Profilen erst nach Freigabe (Migration 0061); None = aus
    image_approval: bool | None = None


PERSON_GB = 2  # Speicher je Person ohne eigene Einstellung


class Files(_Strict):
    # Speicher je Person in GB für alles, was sie hochgeladen hat, gleich welcher Art (files._quota); None = PERSON_GB
    person_gb: int | None = Field(default=None, ge=1, le=1000)


# Vollständiger Name eines Servers im Internet, klein und ohne Port; so vergleicht personal/oauth.py ihn
Host = Annotated[str, StringConstraints(
    strip_whitespace=True, to_lower=True, max_length=253,
    pattern=r"^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]$")]
ASSISTANTS = ("claude.ai",)  # einziger Vorschlag; alle anderen trägt der Verein selbst ein


class PersonalApi(_Strict):
    # Zugang für Assistenten über /mcp (personal/mcp.py); None = an, solange das Modul personal_api an ist
    mcp: bool | None = None
    # Wer sich über die Anmeldeseite verbinden darf (personal/oauth.py): Server, auf denen der Anbieter sich ausweist.
    # None = ASSISTANTS, leer = niemand
    assistants: list[Host] | None = Field(default=None, max_length=20)
    # Programme auf dem eigenen Gerät (Rückleitung auf localhost), etwa Claude Code; None = aus. Wer dort zuhört, kann
    # clubforge nicht prüfen
    local_assistants: bool | None = None


VIDEO_SECONDS, VIDEO_PARALLEL = 30, 1


class Videos(_Strict):
    # Höchstdauer eines Videos im Chat und wie viele der Server gleichzeitig umwandelt (videos.py); None = Standard.
    # Mehr als videoconv.MAX_PARALLEL kann der Dienst nicht
    max_seconds: int | None = Field(default=None, ge=10, le=300)
    parallel: int | None = Field(default=None, ge=1, le=videoconv.MAX_PARALLEL)


# Bundesländer nach ISO 3166-2 und die Feiertage, die nur in einem Teil davon gelten; gerechnet wird in der App
# (packages/core/src/holidays.ts, beide gemeinsam ändern)
Region = Literal["DE-BW", "DE-BY", "DE-BE", "DE-BB", "DE-HB", "DE-HH", "DE-HE", "DE-MV", "DE-NI", "DE-NW", "DE-RP",
                 "DE-SL", "DE-SN", "DE-ST", "DE-SH", "DE-TH"]
LOCAL_HOLIDAYS: dict[str, tuple[str, ...]] = {
    "DE-BY": ("assumption", "peace_festival"), "DE-SN": ("corpus_christi",), "DE-TH": ("corpus_christi",)}


class Calendar(_Strict):
    # Gesetzliche Feiertage im Kalender; None = keine
    holidays: Region | None = None
    local_holidays: list[Literal["assumption", "peace_festival", "corpus_christi"]] = Field(default_factory=list,
                                                                                            max_length=3)

    @model_validator(mode="after")
    def _known(self) -> "Calendar":
        if set(self.local_holidays) - set(LOCAL_HOLIDAYS.get(self.holidays or "", ())):
            raise ValueError("Diesen Feiertag gibt es in diesem Bundesland nicht")
        return self


class AppRelease(_Strict):
    version: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20, pattern=r"^\d+\.\d+\.\d+$")]
    url: HttpsUrl


class AppReleases(_Strict):
    """Welche Version der installierten Apps wo bereitliegt (Hinweis „Version … gibt es jetzt“). Die Version des Servers
    sagt das nicht: Die Apps kommen über TestFlight, Stores oder eine Download-Seite, meist später."""
    ios: AppRelease | None = None
    android: AppRelease | None = None
    macos: AppRelease | None = None
    windows: AppRelease | None = None


CATALOG: dict[str, type[BaseModel]] = {
    "terms": Terms, "brand": Brand, "modules": Modules, "profile": Profile, "info_pages": InfoPages,
    "menu_links": MenuLinks, "event_defaults": EventDefaults, "notify_defaults": NotifyDefaults, "search": Search,
    "legal": Legal, "chats": Chats, "members": Members, "moderation": Moderation, "files": Files,
    "personal_api": PersonalApi,
    "videos": Videos, "profile_fields": ProfileFields, "calendar": Calendar,
    "read_receipts": ReadReceipts, "real_names": RealNames, "sign_in": SignIn, "app_releases": AppReleases,
    "member_office": MemberOffice,
}


# ---------------------------------------------------------------- Lesen

def setting_id(key: str) -> UUID:
    return stable("club_setting", key)


def load(conn: Connection) -> dict[str, dict]:
    """Gespeicherte Werte (ohne Startwerte), auch ohne Mitglieds-Kontext (Manifest, Worker)."""
    return {r.key: r.value for r in conn.execute(text("SELECT key, value FROM cf_club_settings()"))}


_cache: tuple[float, dict[str, dict]] = (0.0, {})


def no_mail_until_login(conn: Connection) -> bool:
    """Keine Mails an Personen, die sich noch nie angemeldet haben (`members.no_mail_until_login`, Migration 0047)."""
    return bool(conn.execute(text("""SELECT (value->>'no_mail_until_login')::boolean FROM club_setting
                                     WHERE key = 'members'""")).scalar())


def person_gb(cfg: dict[str, dict]) -> int:
    """Speicher je Person in GB (`files.person_gb`)."""
    return (cfg.get("files") or {}).get("person_gb") or PERSON_GB


def mcp_on(cfg: dict[str, dict]) -> bool:
    """Schalter innerhalb des Moduls `personal_api`: aus gelten Keys nur noch unter /api/v1/personal."""
    return (cfg.get("personal_api") or {}).get("mcp") is not False


def assistants(cfg: dict[str, dict]) -> tuple[str, ...]:
    """Server der Assistenten, die sich über die Anmeldeseite verbinden dürfen."""
    listed = (cfg.get("personal_api") or {}).get("assistants")
    return ASSISTANTS if listed is None else tuple(listed)


def local_assistants(cfg: dict[str, dict]) -> bool:
    return (cfg.get("personal_api") or {}).get("local_assistants") is True


def video_seconds(cfg: dict[str, dict]) -> int:
    """Höchstdauer eines Videos in Sekunden (`videos.max_seconds`)."""
    return (cfg.get("videos") or {}).get("max_seconds") or VIDEO_SECONDS


def video_parallel(cfg: dict[str, dict]) -> int:
    return (cfg.get("videos") or {}).get("parallel") or VIDEO_PARALLEL


def cached(ttl: float = 5.0) -> dict[str, dict]:
    """Wie `load`, über eine eigene Verbindung und kurz zwischengespeichert: für Texte (Begriffe) und das Manifest.
    Ohne Datenbank (Kommandozeile, Tests ohne Stack) gelten die Startwerte."""
    global _cache
    if time.monotonic() - _cache[0] < ttl:
        return _cache[1]
    from .db import engine

    try:
        with engine.connect() as conn:
            values = load(conn)
    except Exception:  # noqa: BLE001 – ohne Datenbank gelten die Startwerte
        values = {}
    _cache = (time.monotonic(), values)
    return values


def forget() -> None:
    """Zwischenspeicher verwerfen (nach config.set im selben Prozess)."""
    global _cache
    _cache = (0.0, {})


def term(key: str, cfg: dict[str, dict], club: Club | None = None, locale: str = "de") -> Group:
    """Begriffe. `locale="en"` behält ein vom Verein gesetztes Nomen, bildet aber englische Artikel.

    Ohne gesetztes Gruppenwort wird daraus group/groups, nicht die deutsche „Gruppe“. `settings.club.group`
    ruft das ohne Sprache auf und bleibt Deutsch.
    """
    t = (cfg.get("terms") or {}).get(key)
    if t:
        gender = "n" if locale == "en" else t["gender"]
        return Group(t["one"], t["other"], gender, t.get("compound") or "", locale)
    base = club or settings.club
    if key == "group":
        if locale == "en":
            if base.group_one:
                g = base.env_group
                return Group(g.one, g.other, "n", g.compound_override, "en")
            return Group("group", "groups", "n", "", "en")
        return base.env_group
    if locale == "en":
        one, other, gender = DEFAULT_TERMS_EN[key]
        return Group(one, other, gender, "", "en")
    one, other, gender = DEFAULT_TERMS[key]
    return Group(one, other, gender)


def terms(cfg: dict[str, dict], club: Club | None = None, locale: str = "de") -> dict[str, Group]:
    return {k: term(k, cfg, club, locale) for k in TERM_KEYS}


def _env_modules(club: Club) -> dict[str, bool]:
    """Startwert aus CF_MODULES: genau die genannten Module des Katalogs. Ohne Angabe und bei der alten Liste vor dem
    Admin-Bereich (events, rudel, chat …) sind alle an außer `DEFAULT_OFF`."""
    listed = set(club.modules)
    if not listed & set(MODULES) or listed & {"events", "rudel", "chat", "notifications"}:
        return {m: m not in DEFAULT_OFF or m in listed for m in MODULES}
    return {m: m in listed for m in MODULES}


NO_S3, NO_VIDEO = "Kein Speicher für Dateien (S3) eingerichtet", "Der Dienst zum Umwandeln von Videos läuft nicht"
REASON_KEY = {NO_S3: "errors.no_s3", NO_VIDEO: "errors.no_video"}
# Ein Modul, das ein anderes braucht: ist jenes aus, ist es auch aus
REQUIRES = {"videos": "attachments"}


def real_names(conn: Connection) -> bool:
    return (load(conn).get("real_names") or {}).get("enabled") is True


def read_receipts(conn: Connection) -> bool:
    return (load(conn).get("read_receipts") or {}).get("enabled") is not False


def unavailable(s: Any = None) -> dict[str, str]:
    """Module, die technisch nicht gehen, mit Grund (bleiben aus, auch wenn eingeschaltet). Anhänge brauchen S3, Videos
    dazu den Dienst `video` (deploy/videos.sh)."""
    out: dict[str, str] = {}
    if not (s or settings).s3.enabled:
        out["attachments"] = out["videos"] = NO_S3
    elif not videoconv.ready():
        out["videos"] = NO_VIDEO
    return out


def modules(cfg: dict[str, dict], club: Club | None = None) -> dict[str, bool]:
    """Wirksame Schalter: Datenbank vor Startwert, technisch Unmögliches bleibt aus."""
    on = _env_modules(club or settings.club)
    on.update({k: v for k, v in (cfg.get("modules") or {}).items() if v is not None and k in on})
    for m in unavailable():
        on[m] = False
    for m, needs in REQUIRES.items():
        on[m] = on[m] and on[needs]
    return on


def require_module(conn: Connection, name: str, *, switch_only: bool = False) -> None:
    """403 `module_disabled`, wenn das Modul aus ist: vom Admin ausgeschaltet oder technisch nicht verfügbar (dann mit
    dem Grund). `switch_only` prüft nur den Schalter; die technische Prüfung macht dann der Aufrufer selbst."""
    if name in REQUIRES:
        require_module(conn, REQUIRES[name], switch_only=switch_only)
    cfg = load(conn)
    loc = current_locale()
    label = t(loc, f"modules.{name}", MODULE_LABEL[name])
    if name in unavailable() and not switch_only:
        raw = unavailable()[name]
        reason = t(loc, REASON_KEY[raw], raw)
        german = f"„{MODULE_LABEL[name]}“ gibt es auf diesem Server nicht: {raw}"
        raise Problem(403, "module_disabled", say("errors.module_unavailable", german, label=label, reason=reason))
    on = _env_modules(settings.club)
    on.update({k: v for k, v in (cfg.get("modules") or {}).items() if v is not None and k in on})
    if not on.get(name, True):
        german = f"„{MODULE_LABEL[name]}“ ist in diesem Verein ausgeschaltet"
        raise Problem(403, "module_disabled", say("errors.module_off", german, label=label))


def module_gate(name: str, *, switch_only: bool = False) -> Any:
    """Abhängigkeit für REST-Router eines Moduls (`include_router(…, dependencies=[module_gate("ical")])`)."""
    def check() -> None:
        from .db import engine

        with engine.connect() as conn:
            require_module(conn, name, switch_only=switch_only)
    return Depends(check)


def require_command(conn: Connection, command: str) -> None:
    """Vor jedem Command (commands.run): gehört er zu einem ausgeschalteten Modul?"""
    for module, prefixes in MODULE_COMMANDS.items():
        if any(command == p or (p.endswith(".") and command.startswith(p)) for p in prefixes):
            require_module(conn, module)


# Unterhaltungen, die zu einem Modul gehören: Schreiben dort (message.send) prüft das Modul
CONVERSATION_MODULE = {"dm": "direct_messages", "news": "news", "ride": "rides"}


def require_conversation(conn: Connection, kind: str) -> None:
    """In message.send: Direktnachrichten, Kommentare zu Neuigkeiten und Fahrt-Chats nur bei eingeschaltetem Modul."""
    if module := CONVERSATION_MODULE.get(kind):
        require_module(conn, module)


def disciplines(cfg: dict[str, dict]) -> list[str]:
    return [d["id"] for d in (cfg.get("profile") or {}).get("disciplines", [])]


def profile_fields(cfg: dict[str, dict]) -> tuple[str, ...]:
    fields = (cfg.get("profile") or {}).get("fields")
    return tuple(f for f in PROFILE_FIELDS if (f not in OPT_IN_FIELDS if fields is None else f in fields))


OWN = "own."  # Vorsilbe in member_profile_field; ein Verein kann so nie den Namen eines festen Felds belegen


def own_fields(cfg: dict[str, dict]) -> dict[str, dict]:
    """Eigene Profilfelder: gespeicherter Name → Feld"""
    return {OWN + f["id"]: f for f in (cfg.get("profile_fields") or {}).get("items", [])}


def reminder_min(cfg: dict[str, dict]) -> int:
    v = (cfg.get("event_defaults") or {}).get("reminder_min")
    return DEFAULT_REMINDER_MIN if v is None else v


def rsvp_deadline_min(cfg: dict[str, dict]) -> int:
    """Anmeldeschluss eines Termins, wenn das Formular keinen Wert schickt: Vereinsstandard, sonst keiner (0)."""
    v = (cfg.get("event_defaults") or {}).get("rsvp_deadline_min")
    return 0 if v is None else v


def rule_channels(cfg: dict[str, dict], key: str) -> dict[str, bool]:
    """Abweichende Standardkanäle einer Regel für diesen Verein (nur gesetzte Kanäle)."""
    c = ((cfg.get("notify_defaults") or {}).get("rules") or {}).get(key) or {}
    return {ch: v for ch, v in c.items() if v is not None}


def synonyms(cfg: dict[str, dict]) -> list[list[str]]:
    return (cfg.get("search") or {}).get("synonyms", [])


def legal(cfg: dict[str, dict], s: Any = None) -> dict[str, Any]:
    """Wirksame Angaben für Datenschutz und Impressum: je Feld die Verwaltung vor dem Startwert aus der Umgebung.
    Leere Zeichenkette = keine Angabe (die Seite zeigt dann den Platzhalter bzw. die eigene Seite des Servers)."""
    s = s or settings
    v = cfg.get("legal") or {}
    text_ = v.get("privacy_text") or {}
    return {
        "address": v.get("address") or s.club_address,
        "contact": v.get("contact") or s.privacy_contact,
        "hosting": v.get("hosting") or "",
        "privacy_url": v.get("privacy_url") or s.legal_privacy_url,
        "imprint_url": v.get("imprint_url") or s.legal_imprint_url,
        "account_deletion_url": v.get("account_deletion_url") or s.legal_account_deletion_url,
        "privacy_text": {k: text_[k] for k in ("de", "en") if text_.get(k)},
    }


# ---------------------------------------------------------------- Commands

class ConfigSet(BaseModel):
    key: Key
    value: dict[str, Any]


class ConfigUnset(BaseModel):
    key: Key


def _admin(conn: Connection, actor: UUID) -> None:
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Nur Vereins-Admins dürfen den Verein einstellen")


def audit(conn: Connection, actor: UUID, action: str, target_type: str, target_id: UUID | None,
          before: Any = None, after: Any = None) -> None:
    """Eintrag im Audit-Log (F-ADM-09, `audit.write`); Listen und Werte stehen dort als {"value": …}."""
    wrap = lambda v: v if v is None or isinstance(v, dict) else {"value": v}  # noqa: E731
    audit_write(conn, actor, action, target_type, target_id, before=wrap(before), after=wrap(after))


def _config_msg(err: dict) -> str:
    """Eigene Prüftexte der Validatoren in der Sprache der Anfrage, Pydantics eigene Meldungen unverändert."""
    if err.get("type") == "value_error":
        return phrase(err["msg"].removeprefix("Value error, "))
    return err["msg"]


def validate(key: str, value: dict[str, Any]) -> dict[str, Any]:
    try:
        model = CATALOG[key].model_validate(value)
    except ValidationError as e:
        msgs = "; ".join(f"{'.'.join(map(str, x['loc']))}: {_config_msg(x)}" for x in e.errors(include_url=False))
        raise Problem(422, "invalid_config", msgs[:500]) from None
    return model.model_dump(mode="json", exclude_none=True)


def lock_assistants(conn: Connection, *, shared: bool) -> None:
    """Liste der Assistenten ändern (exklusiv) oder nach ihr eine Verbindung anlegen (geteilt, personal/oauth.py)"""
    conn.execute(text(f"SELECT pg_advisory_xact_lock{'_shared' if shared else ''}(hashtext('cf_oauth_assistants'))"))


def end_unlisted(conn: Connection, actor: UUID, value: dict | None) -> int:
    """Verbindungen beenden, die der neue Stand nicht mehr zulässt: Wer einen Server entfernt oder Programme auf
    dem eigenen Gerät abschaltet, erwartet, dass der Zugang weg ist und später nicht still wiederkommt."""
    cfg = {"personal_api": value or {}}
    n = conn.execute(text("SELECT cf_oauth_end_unlisted(:h, :l)"),
                     {"h": list(assistants(cfg)), "l": local_assistants(cfg)}).scalar_one()
    if n:
        audit(conn, actor, "assistant.end_unlisted", "club_setting", setting_id("personal_api"),
              after={"connections": n})
    return n


def _ms(t: datetime) -> str:
    """Zeitpunkt wie im Sync (UTC, Millisekunden, abgeschnitten) zum Vergleich mit `club_setting.updated_at`."""
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def config_set(conn: Connection, actor: UUID, cmd: ConfigSet) -> dict:
    _admin(conn, actor)
    value = validate(cmd.key, cmd.value)
    if cmd.key == "brand":
        shas = [value[k] for k in ("logo", "logo_light", "favicon") if k in value]
        known = set(conn.execute(text("SELECT sha256 FROM club_asset WHERE sha256 = ANY(:s)"), {"s": shas}).scalars())
        if missing := [s for s in shas if s not in known]:
            raise Problem(422, "invalid_config",
                          say("detail.file_not_uploaded", "Datei nicht hochgeladen: {id}…", id=missing[0][:12]))
        if value.get("font") == CUSTOM_FONT and club_font.load() is None:
            raise Problem(422, "invalid_config", "Auf diesem Server ist keine eigene Schrift eingerichtet")
    sid = setting_id(cmd.key)
    if cmd.key == "personal_api":
        lock_assistants(conn, shared=False)
    # `updated_at` in der Antwort: Daran erkennt die App, wann der Sync diesen Stand erreicht hat (optimistisch)
    row = conn.execute(text("SELECT value, updated_at FROM club_setting WHERE id = :id FOR UPDATE"),
                       {"id": sid}).first()
    before = row.value if row else None
    if row and before == value:
        return {"key": cmd.key, "value": value, "updated_at": _ms(row.updated_at)}
    params = {"id": sid, "k": cmd.key, "v": json.dumps(value), "by": actor}
    if row is None:
        updated = conn.execute(text("""INSERT INTO club_setting (id, key, value, updated_by)
                                       VALUES (:id, :k, CAST(:v AS jsonb), :by) RETURNING updated_at"""),
                               params).scalar()
    else:
        updated = conn.execute(text("""UPDATE club_setting SET value = CAST(:v AS jsonb), updated_by = :by,
                                       updated_at = now() WHERE id = :id RETURNING updated_at"""),
                               params).scalar()
    emit(conn, "ClubConfigChanged", "club_setting", sid, actor, {"key": cmd.key})
    audit(conn, actor, "config.set", "club_setting", sid, before=before, after=value)
    if cmd.key == "personal_api":
        end_unlisted(conn, actor, value)
    forget()
    return {"key": cmd.key, "value": value, "updated_at": _ms(updated)}


def config_unset(conn: Connection, actor: UUID, cmd: ConfigUnset) -> dict:
    _admin(conn, actor)
    sid = setting_id(cmd.key)
    if cmd.key == "personal_api":
        lock_assistants(conn, shared=False)
    before = conn.execute(text("DELETE FROM club_setting WHERE id = :id RETURNING value"), {"id": sid}).scalar()
    if before is not None:
        emit(conn, "ClubConfigChanged", "club_setting", sid, actor, {"key": cmd.key})
        audit(conn, actor, "config.unset", "club_setting", sid, before=before)
        if cmd.key == "personal_api":
            end_unlisted(conn, actor, None)
        forget()
    return {"key": cmd.key}


HANDLERS: dict = {
    "config.set": (ConfigSet, config_set),
    "config.unset": (ConfigUnset, config_unset),
}
