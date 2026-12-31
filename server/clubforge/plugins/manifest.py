"""Das Plugin-Manifest `clubforge-plugin.json`, Version 1 (Entwurf Plugin-System § 3.1, ADR 0004). Nicht zu verwechseln
mit dem Instanz-Manifest (`clubforge.manifest`).

Dieses Modell ist die einzige Quelle: `python -m clubforge.plugins.generate` schreibt daraus das JSON-Schema für
Editoren und Doku. Was JSON-Schema nicht ausdrücken kann (Verweise zwischen Teilen, Folgen von `identity`), prüft
`_cross`; ein Manifest ist erst gültig, wenn `parse_manifest` es annimmt.

Das Manifest kommt von Fremden und wird bei der Installation angezeigt. Texte dürfen deshalb keine Steuer- und
Richtungszeichen tragen, Adressen nur https sein. Innerhalb von `manifest: 1` kommen nur optionale Felder hinzu."""

import ipaddress
import json
import re
import unicodedata
from collections.abc import Iterator
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Discriminator,
    Field,
    StringConstraints,
    Tag,
    ValidationError,
    model_validator,
)
from pydantic_core import PydanticCustomError

from .. import netguard
from .record_schema import Issue, SchemaError, check_schema, has_files, split_type
from .scopes import SCOPES, WEBHOOKS

MAX_BYTES = 262_144
FILENAME = "clubforge-plugin.json"
# Liegen unter `/plugins/` oder gehören clubforge selbst; ein Plugin dieses Namens verdeckte sie
RESERVED_IDS = frozenset({"open", "return", "api", "admin", "clubforge", "ui"})
RESERVED_ROLES = frozenset({"club_admin", "author", "viewers", "editors", "plugin"})
CLUB_ADMIN = "club_admin"  # einzige vorgegebene Rolle

# Steuer- und Richtungszeichen und alles, was sich nicht sehen lässt: Zwei Plugins sähen sonst gleich aus
_HIDDEN = (r"\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F"
           r"\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB")
_TEXT = rf"^[^{_HIDDEN}]*$"
# Tag-Zeichen liegen über \uFFFF, das schreiben JSON-Schema und pydantic verschieden
_NOT_CLEAN = re.compile(rf"[{_HIDDEN}\U000E0000-\U000E0FFF]")


def _clean(v: str) -> str:
    if _NOT_CLEAN.search(v):
        raise ValueError("Der Text enthält unzulässige Zeichen")
    return v


def _https(v: str) -> str:
    try:
        u = urlsplit(v)
        ok = u.scheme == "https" and bool(u.hostname) and not u.username and not u.password and u.port in (None, 443)
    except ValueError:
        ok = False
    if not ok or "\\" in v or any(c.isspace() for c in v):
        raise ValueError("Nur https-Adressen ohne Zugangsdaten und ohne eigenen Port")
    return v


def _host(v: str) -> str:
    """Genau ein öffentlicher Hostname: kein Platzhalter, keine IP, kein Port. Er landet in der CSP des Pakets."""
    try:
        ipaddress.ip_address(v)
        numeric = True
    except ValueError:
        numeric = v.rsplit(".", 1)[-1].isdigit()
    if numeric or v.endswith((".local", ".internal", ".localhost")):
        raise ValueError("Nur ein öffentlicher Hostname ohne Port und Platzhalter")
    return v


def _path(v: str) -> str:
    if any(part in ("", ".", "..") or part.startswith(".") for part in v.split("/")):
        raise ValueError("Nur ein Pfad im Paket ohne Punkt-Ordner")
    return v


def _unique(v: list) -> list:
    if len(v) != len({json.dumps(x, default=str) for x in v}):
        raise ValueError("Ein Eintrag steht doppelt")
    return v


Id = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_-]{0,39}$")]
Field_ = Annotated[str, StringConstraints(min_length=1, max_length=60)]
Url = Annotated[str, StringConstraints(max_length=500), AfterValidator(_clean), AfterValidator(_https)]
Host = Annotated[str, StringConstraints(max_length=253, pattern=r"^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+$"),
                 AfterValidator(_host)]
FilePath = Annotated[str, StringConstraints(max_length=200, pattern=r"^[A-Za-z0-9._/-]+\.html$"), AfterValidator(_path)]
_NUM = r"(0|[1-9][0-9]{0,5})"
SemVer = Annotated[str, StringConstraints(max_length=20, pattern=rf"^{_NUM}\.{_NUM}\.{_NUM}$")]
RoleRef = Annotated[str, Field(description="Plugin-Rolle aus `roles` oder `club_admin`"),
                    StringConstraints(pattern=r"^[a-z][a-z0-9_-]{0,39}$")]
Right = Annotated[str, StringConstraints(pattern=r"^(author|viewers|editors|plugin|role:[a-z][a-z0-9_-]{0,39})$")]
ScopeKey = Annotated[str, StringConstraints(max_length=80), Field(description="Recht, siehe scopes.v1.json")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


def _line(n: int) -> Any:
    return Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=n, pattern=_TEXT),
                     AfterValidator(_clean)]


class Text(_Strict):
    """Kurzer Text; `de` ist Pflicht, ohne `en` zeigt die App überall den deutschen."""

    de: _line(80)
    en: _line(80) | None = None


class Name(_Strict):
    """Name des Plugins; so lang wie der Name eines Dienstkontos, unter dem es Termine und Neuigkeiten anlegt."""

    de: _line(60)
    en: _line(60) | None = None


class LongText(_Strict):
    """Längerer Text in einer Zeile, ohne Auszeichnung"""

    de: _line(1000)
    en: _line(1000) | None = None


class ToolText(_Strict):
    """Beschreibung für Assistenten in einer Zeile"""

    de: _line(300) = Field(description="Deutsch, Pflicht")
    en: _line(300) | None = Field(None, description="Englisch; ohne Angabe liest der Assistent den deutschen Text")


class Publisher(_Strict):
    name: _line(80)
    url: Url | None = None


# ---------------------------------------------------------------- Einstellungen und Rollen


class Option(_Strict):
    value: _line(60)
    label: Text


class Setting(_Strict):
    """Einstellung, die der Admin nach der Installation setzt. `secret` bekommt nur der Dienst zu sehen."""

    key: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
    type: Literal["text", "number", "boolean", "select", "secret"]
    label: Text
    help: LongText | None = None
    required: bool = False
    options: list[Option] | None = Field(default=None, min_length=1, max_length=50, description="nur bei `select`")
    page: bool = Field(default=False, description="auch das Web-Paket bekommt den Wert, also jeder, der es öffnet")


class Role(_Strict):
    """Rolle des Plugins; Vereinsrollen oder Personen ordnet ihr der Admin bei der Installation zu."""

    id: Id
    label: Text


# ---------------------------------------------------------------- Sammlungen

Owner = Literal["club", "rudel", "event", "occurrence", "member"]


class LimitSetting(_Strict):
    """Obergrenze aus einer Einstellung vom Typ `number`; ohne Wert gilt `default`"""

    setting: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
    default: int = Field(ge=0, le=50_000)


class LimitRecord(_Strict):
    """Obergrenze aus einem Datensatz einer anderen Sammlung, etwa der Schicht mit ihrer Zahl der Plätze"""

    collection: Id
    id: Field_ = Field(description="Feld in `by`, in dem die `id` jenes Datensatzes steht")
    field: Field_ = Field(description="Feld jenes Datensatzes mit der Zahl")


class Overlap(_Strict):
    """Zeitraum aus zwei Feldern mit `format` `date` (Endtag zählt mit) oder `date-time` (Ende zählt nicht mit)"""

    from_: Field_ = Field(alias="from")
    to: Field_


def _max_kind(v: Any) -> str:
    """Nur eine der drei Formen prüfen, sonst nennt die Fehlerliste alle"""
    if isinstance(v, LimitSetting) or (isinstance(v, dict) and "setting" in v):
        return "setting"
    return "collection" if isinstance(v, dict | LimitRecord) else "number"


class Limit(_Strict):
    """Höchstens `max` Datensätze mit gleichen Werten in `by`. Der Server hält das auch ein, wenn mehrere gleichzeitig
    speichern, und zählt mit, was die Person nicht lesen darf."""

    id: Id
    within: Literal["owner", "collection"] = Field(
        description="je Besitzer (etwa je Termin) oder über die ganze Sammlung")
    by: Annotated[list[Field_], AfterValidator(_unique)] = Field(default_factory=list, max_length=5)
    author: bool = Field(default=False, description="zusätzlich je Person, die den Datensatz angelegt hat")
    overlap: Overlap | None = None
    max: Annotated[Annotated[Annotated[int, Field(strict=True, ge=1, le=50_000)], Tag("number")]
                   | Annotated[LimitSetting, Tag("setting")] | Annotated[LimitRecord, Tag("collection")],
                   Discriminator(_max_kind)]


class Files(_Strict):
    """Dateien in Feldern mit `format: file`"""

    max_mb: int = Field(default=10, ge=1, le=20, description="Größe je Datei; Bilder nimmt clubforge nur bis 10 MB")
    types: Annotated[list[Literal["image", "pdf", "office"]], AfterValidator(_unique)] = Field(
        default=["image", "pdf"], min_length=1, max_length=3, description="was sich hochladen lässt")


class EventLink(_Strict):
    """Jeder Datensatz ist eine Veranstaltung der Gruppe. Steht der Tag fest, hält clubforge dazu einen Termin aktuell;
    was dort geändert wird, kommt zurück. Genannt sind Felder des Schemas."""

    kind: Literal["event"]
    title: Field_
    place: Field_ | None = None
    start_date: Field_ = Field(description="`format: date`; fehlt der Wert, ist der Tag noch offen")
    start_time: Field_ | None = Field(default=None, description="`HH:MM`; ohne Wert ganztägig")
    end_date: Field_ | None = Field(default=None, description="`format: date`; ohne Wert endet es am selben Tag")
    end_time: Field_ | None = Field(default=None, description="`HH:MM`")
    minimum: Field_ | None = Field(default=None, description="ganze Zahl: so viele werden gebraucht")
    decline_until_days: int | None = Field(
        default=None, ge=0, le=365, description="so viele Tage vorher trägt sich zuletzt jemand selbst aus")
    remind_days: Annotated[list[Annotated[int, Field(ge=1, le=365)]], AfterValidator(_unique)] = Field(
        default_factory=list, max_length=5,
        description="so viele Tage vorher erinnert clubforge die ganze Gruppe, wenn noch jemand fehlt")


class SignupLink(_Strict):
    """Jeder Datensatz ist die Eintragung der Person, die ihn anlegt, und zugleich ihre Zusage zum Termin."""

    kind: Literal["signup"]
    collection: Id = Field(description="Sammlung mit `link.kind: event`")
    record: Field_ = Field(description="Feld mit der `id` der Veranstaltung")
    role: Field_ | None = Field(default=None, description="Feld mit der Aufgabe (`enum`)")
    default_role: str | None = Field(default=None, max_length=40, description="Aufgabe nach einer Zusage in der App")
    max_by_role: dict[Annotated[str, StringConstraints(max_length=40)], Field_] = Field(
        default_factory=dict, max_length=10,
        description="Aufgabe und das Zahlenfeld der Veranstaltung, das nennt, wie viele sie höchstens haben")


class Collection(_Strict):
    """Datensätze des Plugins. `read` und `write` nennen, wer sie sieht und schreibt: `author`, `viewers` (wer den
    Besitzer sieht), `editors` (wer ihn bearbeiten darf), `role:<rolle>`, `plugin` (der Dienst)."""

    schema_: dict[str, Any] = Field(alias="schema", description="Teilmenge von JSON-Schema, oberste Ebene ein Objekt")
    owner: Owner
    read: Annotated[list[Right], AfterValidator(_unique)] = Field(min_length=1, max_length=20)
    write: Annotated[list[Right], AfterValidator(_unique)] = Field(min_length=1, max_length=20)
    sync: bool = Field(default=False, description=(
        "offline verfügbar; nur mit `read: [\"viewers\"]`. Von true auf false geht es nicht mehr, dafür eine neue "
        "Sammlung anlegen"))
    limits: list[Limit] = Field(default_factory=list, max_length=10, description="Obergrenzen, die der Server einhält")
    files: Files | None = Field(default=None, description="genau dann, wenn ein Feld `format: file` hat; nur online")
    link: Annotated[EventLink | SignupLink, Field(discriminator="kind")] | None = Field(
        default=None, description="Verknüpfung mit Terminen der Gruppe; nur mit `private_group`")


# ---------------------------------------------------------------- Blöcke und Seiten


class FormField(_Strict):
    field: Field_
    label: Text
    kind: Literal["text", "multiline", "number", "date", "select", "boolean", "member"]
    help: LongText | None = None
    options: list[Option] | None = Field(default=None, min_length=1, max_length=200, description="nur bei `select`")


class FormBlock(_Strict):
    """Formular, das einen Datensatz der Sammlung anlegt"""

    id: Id
    type: Literal["ui.form"]
    title: Text
    text: LongText | None = None
    collection: Id
    fields: list[FormField] = Field(min_length=1, max_length=30)
    submit: Text | None = None


class PublicForm(_Strict):
    """Formular auf einer eigenen Seite, ohne Anmeldung. Es ist zu, bis ein Vereins-Admin es öffnet; jede Einsendung
    wartet, bis eine Person mit einer der Rollen sie übernimmt."""

    id: Id
    title: Text
    text: LongText | None = None
    collection: Id = Field(description="mit `owner: \"club\"`")
    fields: list[FormField] = Field(min_length=1, max_length=30, description="ohne `kind: member` und ohne Dateien")
    submit: Text | None = Field(default=None, description="Beschriftung des Knopfs")
    done: LongText | None = Field(default=None, description="steht nach dem Absenden da")
    review: Annotated[list[RoleRef], AfterValidator(_unique)] = Field(
        min_length=1, max_length=10,
        description="wer Einsendungen prüft; jede Rolle muss auch unter `write` der Sammlung stehen (`role:<rolle>`)")
    keep_days: int = Field(default=30, ge=1, le=90, description="Tage, nach denen eine ungeprüfte Einsendung verfällt")


class Column(_Strict):
    field: Field_
    label: Text


class TableBlock(_Strict):
    """Datensätze einer Sammlung, soweit die Person sie lesen darf"""

    id: Id
    type: Literal["ui.table"]
    title: Text
    collection: Id
    columns: list[Column] = Field(min_length=1, max_length=8)


class CardLink(_Strict):
    label: Text
    page: Id | None = None
    url: Url | None = None


class CardBlock(_Strict):
    """Fester Inhalt. Veränderlichen schreibt der Dienst als Erweiterungsdaten (`ui.card`, `ui.section`)."""

    id: Id
    type: Literal["ui.card", "ui.section"]
    title: Text
    text: LongText | None = None
    link: CardLink | None = None


Block = Annotated[FormBlock | TableBlock | CardBlock, Field(discriminator="type")]


class AppPage(_Strict):
    """Seite aus dem Web-Paket, im Web eingebettet, auf dem Handy im System-Browser"""

    id: Id
    title: Text
    kind: Literal["app"]
    path: FilePath


class BlocksPage(_Strict):
    """Seite aus Blöcken, auf allen Geräten in der App"""

    id: Id
    title: Text
    kind: Literal["blocks"]
    blocks: Annotated[list[Id], AfterValidator(_unique)] = Field(min_length=1, max_length=20)


class ExternalPage(_Strict):
    """`external_app`: eingebettete Anwendung mit eigenem Ursprung (Freigabe durch den Betrieb nötig); `link`: öffnet im
    Browser"""

    id: Id
    title: Text
    kind: Literal["external_app", "link"]
    url: Url


Page = Annotated[AppPage | BlocksPage | ExternalPage, Field(discriminator="kind")]

# Stelle → Besitzer, deren Sammlungen dort einen Bezug haben; None: nimmt eine Seite statt eines Blocks auf
SLOTS: dict[str, frozenset[str] | None] = {
    "home.card": frozenset({"club", "member"}),
    "event.section": frozenset({"event", "occurrence"}),
    "event.aside": frozenset({"event", "occurrence"}),
    "event.form": frozenset({"event", "occurrence"}),
    "group.section": frozenset({"rudel"}),
    "profile.section": frozenset({"member"}),
    "nav.sidebar": None,
    "nav.more": None,
    "admin.page": None,
}


class Slot(_Strict):
    """Wo eine Seite oder ein Block erscheint. `visible_to` blendet nur aus; Daten schützt der Server."""

    slot: Literal["home.card", "event.section", "event.aside", "event.form", "group.section", "profile.section",
                  "nav.sidebar", "nav.more", "admin.page"]
    page: Id | None = None
    block: Id | None = None
    icon: Id | None = None
    hint: Text | None = None
    visible_to: Annotated[list[RoleRef], AfterValidator(_unique)] | None = Field(default=None, min_length=1,
                                                                                max_length=20)


class Stats(_Strict):
    """Wer im Web-Paket Statistik sieht. Nötig, weil die Zahlen keiner Person „gehören“, deren Rechte sonst gälten."""

    visible_to: Annotated[list[RoleRef], AfterValidator(_unique)] = Field(min_length=1, max_length=20)


class Service(_Strict):
    """`proxied`: Container neben clubforge; `external`: eigener Server. Ohne `url` trägt sie der Admin ein."""

    mode: Literal["external", "proxied"]
    url: Url | None = None
    egress_hosts: Annotated[list[Host], AfterValidator(_unique)] = Field(
        default_factory=list, max_length=10,
        description="nur bei `proxied`: Hosts, die der Container per https erreichen möchte; der Betrieb gibt sie frei")


class Schedule(_Strict):
    """Zu festen Zeiten bekommt der Dienst den Webhook `PluginScheduled`. Ortszeit des Vereins."""

    id: Id
    every: Literal["hour", "day", "week", "month"] = Field(
        description="stündlich, täglich, wöchentlich oder monatlich")
    at: Annotated[str, StringConstraints(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")] = Field(
        description="Uhrzeit `HH:MM`; bei `hour` zählen nur die Minuten")
    weekday: Annotated[int, Field(ge=1, le=7)] | None = Field(
        default=None, description="genau bei `week`: 1 ist Montag, 7 ist Sonntag")
    day: Annotated[int, Field(ge=1, le=28)] | None = Field(
        default=None, description="genau bei `month`: Tag des Monats, höchstens 28, damit es ihn immer gibt")


class Check(_Strict):
    """Feste Bedingung zu Alter und Geschlecht, die `members.check` je Person beantwortet. Sie steht im Manifest, damit
    der Admin sie sieht und niemand mit immer neuen Grenzen das Alter abzählt."""

    id: Id
    label: Text
    gender: Literal["m", "w"] | None = Field(default=None, description="nur dieses Geschlecht")
    min_age: int | None = Field(default=None, ge=1, le=120, description=(
        "Mindestalter, das die Person im gefragten Jahr erreicht (Jahr minus Geburtsjahr)"))
    max_age: int | None = Field(default=None, ge=1, le=120, description="Höchstalter, ebenso gerechnet")


class NoticeTemplate(_Strict):
    """Benachrichtigung, die eine Seite des Plugins auslösen darf (`notify.send`). Der Text steht fest, damit niemand
    über ein Plugin beliebige Nachrichten verschickt."""

    id: Id
    to: Annotated[str, StringConstraints(pattern=r"^(self|role:[a-z][a-z0-9_-]{0,39})$")] = Field(
        description="`self`: die Person selbst; `role:<rolle>`: alle mit dieser Rolle des Plugins")
    title: Text
    body: LongText | None = None
    page: Id | None = Field(default=None, description="diese Seite des Plugins öffnet sich beim Antippen")


class DocumentKind(_Strict):
    """Art von Dokument, die eine Seite des Plugins übergibt (`documents.put`). clubforge baut daraus ein PDF und legt
    es in den Ordner, den ein Vereins-Admin je Art wählt."""

    id: Id
    title: Text = Field(description="Name in der Verwaltung, etwa „Jahresplan“")
    write: Annotated[list[Right], AfterValidator(_unique)] = Field(
        min_length=1, max_length=20, description="wer es übergibt: `viewers` (alle, die das Plugin nutzen dürfen) oder "
                                                 "`role:<rolle>`")
    read: Annotated[list[Right], AfterValidator(_unique)] = Field(
        min_length=1, max_length=20, description="wer das PDF in clubforge öffnet; wer schreiben darf, darf es immer")


# ---------------------------------------------------------------- Manifest


class AssistantTool(_Strict):
    """Werkzeug, mit dem ein Assistent (MCP) eine Sammlung liest"""

    id: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,19}$")] = Field(description="Eindeutiger Name")
    description: ToolText = Field(description="wozu es dient und was ein Eintrag bedeutet; der Assistent liest sie")
    collection: Id
    fields: Annotated[list[Field_], AfterValidator(_unique)] | None = Field(
        default=None, min_length=1, max_length=50, description="nur diese Felder; ohne Angabe alle")


class Manifest(_Strict):
    model_config = ConfigDict(title="clubforge-Plugin-Manifest, Version 1")

    schema_ref: Annotated[str, StringConstraints(max_length=300), AfterValidator(_clean)] | None = Field(
        default=None, alias="$schema", description="nur für Editoren, ohne Wirkung")
    manifest: Literal[1]
    id: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9-]{1,39}$")] = Field(
        description="zugleich der Namespace; ändert sich nie")
    version: SemVer
    min_clubforge: SemVer
    name: Name
    description: LongText
    publisher: Publisher
    identity: Literal["required", "none"] = Field(
        default="required", description="`none`: das ganze Plugin erfährt nie, wer es benutzt")
    private_group: bool = Field(default=False, description=(
        "Das Plugin gehört zu genau einer Gruppe, auch einer privaten. Ein Vereins-Admin wählt sie; nur ihre "
        "Mitglieder können es nutzen, und alle Sammlungen hängen an ihr"))
    scopes: Annotated[list[ScopeKey], AfterValidator(_unique)] = Field(default_factory=list, max_length=40)
    optional_scopes: Annotated[list[ScopeKey], AfterValidator(_unique)] = Field(default_factory=list, max_length=40)
    settings: list[Setting] = Field(default_factory=list, max_length=40)
    roles: list[Role] = Field(default_factory=list, max_length=20)
    collections: dict[Id, Collection] = Field(default_factory=dict, max_length=20)
    blocks: list[Block] = Field(default_factory=list, max_length=40)
    pages: list[Page] = Field(default_factory=list, max_length=20)
    slots: list[Slot] = Field(default_factory=list, max_length=40)
    public_forms: list[PublicForm] = Field(default_factory=list, max_length=10,
                                           description="Formulare für Leute ohne Konto")
    notices: list[NoticeTemplate] = Field(
        default_factory=list, max_length=20,
        description="Benachrichtigungen, die eine Seite auslösen darf; braucht `notify:member` oder `notify:roles`")
    documents: list[DocumentKind] = Field(
        default_factory=list, max_length=10,
        description="Dokumente, die clubforge als PDF bereithält und ablegt; braucht `documents:write`")
    checks: list[Check] = Field(default_factory=list, max_length=5, description=(
        "Bedingungen zu Alter und Geschlecht für `members.check`; braucht `members:checks`"))
    stats: Stats | None = None
    connect_hosts: Annotated[list[Host], AfterValidator(_unique)] = Field(
        default_factory=list, max_length=10,
        description="Hosts, die das Web-Paket außer dem eigenen Dienst per https ansprechen darf; der Admin bestätigt")
    service: Service | None = None
    webhooks: Annotated[list[Annotated[str, StringConstraints(max_length=60)]], AfterValidator(_unique)] = Field(
        default_factory=list, max_length=40)
    tools: list[AssistantTool] = Field(
        default_factory=list, max_length=10,
        description="Sammlungen, die ein Assistent (MCP) lesen darf, sobald der Admin es einschaltet")
    update_url: Url | None = Field(
        default=None, description="JSON-Datei mit der neuesten Fassung; clubforge sucht dort nur, wenn der Admin will")
    schedule: list[Schedule] = Field(
        default_factory=list, max_length=10, description="feste Zeiten, zu denen clubforge den Dienst weckt")

    @property
    def has_package(self) -> bool:
        """Braucht das Plugin ein Web-Paket (ZIP statt nur Manifest)?"""
        return any(p.kind == "app" for p in self.pages)

    @model_validator(mode="after")
    def _references(self) -> "Manifest":
        if issues := _cross(self):
            raise PydanticCustomError("manifest", "Manifest", {"issues": issues})
        return self


def _single(c: Collection, field: str) -> dict | None:
    """Schema eines Pflichtfelds der obersten Ebene mit genau einem Wert, nie null; sonst None. Ohne diese Bedingung
    müsste eine Grenze entscheiden, was „fehlt“ bedeutet."""
    fields, required = c.schema_.get("properties"), c.schema_.get("required")
    sub = fields.get(field) if isinstance(fields, dict) else None
    if not isinstance(sub, dict) or not isinstance(required, list) or field not in required:
        return None
    kind, nullable = split_type(sub)
    return None if nullable or kind in (None, "object", "array") else sub


def _limits(m: Manifest, c: Collection) -> Iterator[tuple[str, str]]:
    """Fehler in `limits` als (Pfad, Meldung)"""
    if len({x.id for x in c.limits}) != len(c.limits):
        yield "", "Eine ID kommt mehrfach vor"
    for i, x in enumerate(c.limits):
        for j, f in enumerate(x.by):
            if _single(c, f) is None:
                yield f"/{i}/by/{j}", "Eine Grenze braucht ein Pflichtfeld mit einem einzelnen Wert"
        if x.overlap is not None:
            ends = [(_single(c, f) or {}).get("format") for f in (x.overlap.from_, x.overlap.to)]
            if ends[0] != ends[1] or ends[0] not in ("date", "date-time") or x.overlap.from_ == x.overlap.to:
                yield f"/{i}/overlap", "Ein Zeitraum braucht zwei Pflichtfelder, beide date oder beide date-time"
        if isinstance(x.max, LimitSetting):
            if not any(s.key == x.max.setting and s.type == "number" for s in m.settings):
                yield f"/{i}/max/setting", "Eine Einstellung vom Typ number mit diesem Namen gibt es nicht"
        elif isinstance(x.max, LimitRecord):
            other = m.collections.get(x.max.collection)
            if other is None:
                yield f"/{i}/max/collection", "Diese Sammlung gibt es im Manifest nicht"
            elif split_type(_single(other, x.max.field) or {})[0] != "integer":
                yield f"/{i}/max/field", "Dort fehlt ein Pflichtfeld mit einer ganzen Zahl"
            if x.max.id not in x.by or (_single(c, x.max.id) or {}).get("format") != "uuid":
                yield f"/{i}/max/id", "Dieses Feld muss in by stehen und das Format uuid haben"


# Empfänger einer Vorlage → Recht
NOTIFY = {"self": "notify:member", "role": "notify:roles"}


def _link(m: Manifest, c: Collection) -> Iterator[tuple[str, str]]:
    """Fehler in `link` als (Pfad, Meldung)"""
    if c.link is None:
        return
    if not m.private_group:
        yield "", "Verknüpfte Sammlungen gibt es nur mit private_group"

    def kind(col: Collection, field: str | None, want: str, fmt: str | None = None) -> bool:
        props = col.schema_.get("properties")
        sub = props.get(field) if field is not None and isinstance(props, dict) else None
        return isinstance(sub, dict) and split_type(sub)[0] == want and (fmt is None or sub.get("format") == fmt)

    wrong = "Dieses Feld fehlt im Schema oder hat die falsche Art"
    x = c.link
    if isinstance(x, EventLink):
        if _single(c, x.title) is None or not kind(c, x.title, "string"):
            yield "/title", wrong
        for part, want, fmt in (("place", "string", None), ("start_date", "string", "date"),
                                ("end_date", "string", "date"), ("start_time", "string", None),
                                ("end_time", "string", None), ("minimum", "integer", None)):
            field = getattr(x, part)
            if field is None:
                continue
            if not kind(c, field, want, fmt):
                yield f"/{part}", wrong
            elif field in (c.schema_.get("required") or []) and part not in ("place", "minimum"):
                yield f"/{part}", "Dieses Feld darf nicht Pflicht sein"
        return
    target = m.collections.get(x.collection)
    if target is None or not isinstance(target.link, EventLink):
        yield "/collection", "Diese Sammlung ist mit keinem Termin verknüpft"
        return
    if (_single(c, x.record) or {}).get("format") != "uuid":
        yield "/record", wrong
    roles = (_single(c, x.role) or {}).get("enum") if x.role is not None else []
    if not isinstance(roles, list):
        yield "/role", wrong
        return
    if (x.role is None) != (x.default_role is None) or (x.role is not None and x.default_role not in roles):
        yield "/default_role", "Diese Aufgabe steht nicht zur Auswahl"
    for role, field in x.max_by_role.items():
        if role not in roles or not kind(target, field, "integer"):
            yield f"/max_by_role/{role}", wrong
    # Eine Zusage in der App legt den Datensatz ohne weitere Angaben an
    if set(c.schema_.get("required") or []) - {x.record, x.role}:
        yield "", "Außer Veranstaltung und Aufgabe darf kein Feld Pflicht sein"


def _cross(m: Manifest) -> list[Issue]:
    out: list[Issue] = []

    def bad(path: str, message: str) -> None:
        out.append(Issue(path, message))

    if m.id in RESERVED_IDS:
        bad("/id", "Dieser Name ist reserviert")
    anonymous = m.identity == "none"

    for part, ids in (("settings", [s.key for s in m.settings]), ("roles", [r.id for r in m.roles]),
                      ("blocks", [b.id for b in m.blocks]), ("pages", [p.id for p in m.pages]),
                      ("public_forms", [f.id for f in m.public_forms]),
                      ("notices", [n.id for n in m.notices]), ("tools", [t.id for t in m.tools])):
        if len(set(ids)) != len(ids):
            bad(f"/{part}", "Eine ID kommt mehrfach vor")
    for i, s in enumerate(m.settings):
        if (s.type == "select") != (s.options is not None):
            bad(f"/settings/{i}/options", "options gehört genau zu select")
        if s.type == "secret" and m.service is None:
            bad(f"/settings/{i}", "Ein Geheimnis braucht einen Dienst, der es verwendet")
        if s.type == "secret" and s.page:
            bad(f"/settings/{i}/page", "Ein Geheimnis geht nie an das Web-Paket")

    roles = {r.id for r in m.roles}
    if clash := roles & RESERVED_ROLES:
        bad(f"/roles/{[r.id in clash for r in m.roles].index(True)}", "Dieser Name ist reserviert")
    roles.add(CLUB_ADMIN)

    # Rechte
    wanted = {*m.scopes, *m.optional_scopes}
    for part, keys in (("scopes", m.scopes), ("optional_scopes", m.optional_scopes)):
        for i, key in enumerate(keys):
            path, scope = f"/{part}/{i}", SCOPES.get(key)
            if key.startswith("ext:write:"):
                bad(path, "Der eigene Namespace braucht kein Recht, ein fremder ist nicht erlaubt")
            elif scope is None:
                bad(path, "Dieses Recht gibt es nicht")
            else:
                if scope.identity and anonymous:
                    bad(path, "Ohne Identität ist dieses Recht nicht möglich")
                if scope.service and m.service is None:
                    bad(path, "Dieses Recht kann nur ein Dienst nutzen")
                if key in NOTIFY.values() and m.service is None and not m.notices:
                    bad(path, "Dieses Recht braucht einen Dienst oder eine Vorlage unter notices")
                if not set(scope.requires) <= wanted:
                    bad(path, "Dieses Recht wirkt nur zusammen mit einem weiteren")
                if wanted & set(scope.excludes):
                    bad(path, "Dieses Recht geht nicht zusammen mit einem anderen verlangten")
    for i, key in enumerate(m.optional_scopes):
        if key in m.scopes:
            bad(f"/optional_scopes/{i}", "Das Recht steht schon unter scopes")
    if any(k.startswith("stats:") for k in wanted) and m.has_package and m.stats is None:
        bad("/stats", "Statistik im Web-Paket braucht stats.visible_to")
    if m.stats and anonymous:
        bad("/stats", "Ohne Identität lässt sich keine Rolle prüfen")
    for i, r in enumerate(m.stats.visible_to if m.stats else []):
        if r not in roles:
            bad(f"/stats/visible_to/{i}", "Diese Rolle gibt es im Manifest nicht")

    # Werkzeuge für Assistenten
    if m.tools and anonymous:
        bad("/tools", "Ohne Identität kann kein Assistent im Namen einer Person lesen")
    for i, t in enumerate(m.tools):
        c = m.collections.get(t.collection)
        props = c.schema_.get("properties") if c else None
        if c is None:
            bad(f"/tools/{i}/collection", "Diese Sammlung gibt es im Manifest nicht")
        for j, f in enumerate(t.fields or [] if isinstance(props, dict) else []):
            if f not in props:
                bad(f"/tools/{i}/fields/{j}", "Dieses Feld gibt es in der Sammlung nicht")

    # Vorlagen für Benachrichtigungen
    if m.notices and anonymous:
        bad("/notices", "Ohne Identität kann eine Seite niemanden benachrichtigen")
    if m.notices and not m.has_package:
        bad("/notices", "notices gilt nur für ein Web-Paket")
    for i, n in enumerate(m.notices):
        kind, _, role = n.to.partition(":")
        if role and role not in roles - {CLUB_ADMIN}:
            bad(f"/notices/{i}/to", "Diese Rolle gibt es im Manifest nicht")
        if NOTIFY[kind] not in wanted:
            bad(f"/notices/{i}/to", "Dafür fehlt das Recht")
        if n.page is not None and not any(p.id == n.page and p.kind == "app" for p in m.pages):
            bad(f"/notices/{i}/page", "Diese Seite gibt es im Manifest nicht")

    # Dokumente
    if bool(m.documents) != ("documents:write" in wanted):
        bad("/documents", "documents und das Recht documents:write gehören zusammen")
    if m.documents and not m.has_package:
        bad("/documents", "documents gilt nur für ein Web-Paket")
    if len({d.id for d in m.documents}) != len(m.documents):
        bad("/documents", "Eine ID kommt mehrfach vor")
    for i, d in enumerate(m.documents):
        for part, rights in (("read", d.read), ("write", d.write)):
            for j, r in enumerate(rights):
                if r.startswith("role:") and r[5:] not in roles:
                    bad(f"/documents/{i}/{part}/{j}", "Diese Rolle gibt es im Manifest nicht")
                elif r != "viewers" and not r.startswith("role:"):
                    bad(f"/documents/{i}/{part}/{j}", "Hier gibt es nur viewers und Rollen")

    # Dienst und Ereignisse
    if m.service is not None and m.service.mode == "proxied" and m.service.url is not None:
        bad("/service/url", "Ein Container neben clubforge hat keine eigene Adresse")
    if m.service is not None and m.service.mode != "proxied" and m.service.egress_hosts:
        bad("/service/egress_hosts", "Ausgehende Ziele gibt es nur für einen Container neben clubforge")
    if m.webhooks and m.service is None:
        bad("/webhooks", "Webhooks brauchen einen Dienst")
    if m.schedule and m.service is None:
        bad("/schedule", "Ein Zeitplan braucht einen Dienst")
    if len({s.id for s in m.schedule}) != len(m.schedule):
        bad("/schedule", "Eine ID kommt mehrfach vor")
    for i, s in enumerate(m.schedule):
        if (s.weekday is not None) != (s.every == "week"):
            bad(f"/schedule/{i}/weekday", "weekday gehört genau zu every: week")
        if (s.day is not None) != (s.every == "month"):
            bad(f"/schedule/{i}/day", "day gehört genau zu every: month")
    for i, name in enumerate(m.webhooks):
        if name not in WEBHOOKS:
            bad(f"/webhooks/{i}", "Dieses Ereignis gibt es nicht")
        elif WEBHOOKS[name] is not None and WEBHOOKS[name] not in wanted:
            bad(f"/webhooks/{i}", "Für dieses Ereignis fehlt das Recht")
        elif anonymous and name in ("ExtensionAction", "ExtensionSubmitted", "ExtensionDeleted"):
            bad(f"/webhooks/{i}", "Ohne Identität gibt es dieses Ereignis nicht")
    if m.connect_hosts and not m.has_package:
        bad("/connect_hosts", "connect_hosts gilt nur für ein Web-Paket")

    # Sammlungen
    if m.collections and anonymous:
        bad("/collections", "Ohne Identität gibt es keine Sammlungen")
    for name, c in m.collections.items():
        path = f"/collections/{name}"
        try:
            check_schema(c.schema_)
        except SchemaError as e:
            bad(f"{path}/schema{e.issue.path}", e.issue.message)
        for part, rights in (("read", c.read), ("write", c.write)):
            for i, r in enumerate(rights):
                if r.startswith("role:") and r[5:] not in roles:
                    bad(f"{path}/{part}/{i}", "Diese Rolle gibt es im Manifest nicht")
                if r == "editors" and c.owner in ("club", "member"):
                    bad(f"{path}/{part}/{i}", "editors gibt es nur an Gruppe, Termin und Einzeltermin")
                if r == "plugin" and m.service is None:
                    bad(f"{path}/{part}/{i}", "plugin meint den Dienst, das Manifest nennt keinen")
        if c.sync and c.read != ["viewers"]:
            bad(f"{path}/read", "Offline verfügbar geht nur mit read: viewers")
        if (c.files is not None) != has_files(c.schema_):
            bad(f"{path}/files", "files gehört genau zu Feldern mit format: file")
        elif c.files is not None and c.sync:
            bad(f"{path}/files", "Dateien gibt es nur in Sammlungen ohne sync")
        for at, message in _limits(m, c):
            bad(f"{path}/limits{at}", message)

        for at, message in _link(m, c):
            bad(f"{path}/link{at}", message)
    if bool(m.checks) != ("members:checks" in wanted):
        bad("/checks", "checks und das Recht members:checks gehören zusammen")
    if len({c.id for c in m.checks}) != len(m.checks):
        bad("/checks", "Eine ID kommt mehrfach vor")
    for i, c in enumerate(m.checks):
        if c.gender is None and c.min_age is None and c.max_age is None:
            bad(f"/checks/{i}", "Eine Bedingung braucht gender, min_age oder max_age")
        elif c.min_age is not None and c.max_age is not None and c.min_age > c.max_age:
            bad(f"/checks/{i}/max_age", "max_age liegt unter min_age")
    if m.private_group:
        for part, there in (("identity", anonymous), ("service", m.service), ("public_forms", m.public_forms),
                            ("tools", m.tools), ("stats", m.stats)):
            if there:
                bad(f"/{part}", "Das geht nicht zusammen mit private_group")
        if wanted - {"identity:name", "members:checks", "documents:write"}:
            bad("/scopes", "Mit private_group gibt es nur die Rechte identity:name, members:checks und documents:write")
        for name, c in m.collections.items():
            if c.owner != "rudel" or c.sync:
                bad(f"/collections/{name}", "Mit private_group hängt jede Sammlung an der Gruppe, ohne sync")

    # Blöcke
    blocks = {b.id: b for b in m.blocks}
    pages = {p.id: p for p in m.pages}
    for i, b in enumerate(m.blocks):
        path = f"/blocks/{i}"
        if isinstance(b, CardBlock):
            if b.link and (b.link.page is None) == (b.link.url is None):
                bad(f"{path}/link", "Genau eins von page und url angeben")
            elif b.link and b.link.page is not None and b.link.page not in pages:
                bad(f"{path}/link/page", "Diese Seite gibt es im Manifest nicht")
        elif b.collection not in m.collections:
            bad(f"{path}/collection", "Diese Sammlung gibt es im Manifest nicht")
        else:
            _block_fields(b, m.collections[b.collection], path, bad)

    # Öffentliche Formulare
    for i, f in enumerate(m.public_forms):
        path, c = f"/public_forms/{i}", m.collections.get(f.collection)
        if c is None:
            bad(f"{path}/collection", "Diese Sammlung gibt es im Manifest nicht")
            continue
        if c.owner != "club":
            bad(f"{path}/collection", "Ein öffentliches Formular schreibt nur in eine Sammlung des Vereins")
        _block_fields(f, c, path, bad)
        for j, x in enumerate(f.fields):
            if x.kind == "member":
                bad(f"{path}/fields/{j}/kind", "Ein öffentliches Formular nennt keine Mitglieder")
        for j, r in enumerate(f.review):
            if r not in roles:
                bad(f"{path}/review/{j}", "Diese Rolle gibt es im Manifest nicht")
            elif f"role:{r}" not in c.write:
                bad(f"{path}/review/{j}", "Diese Rolle darf in der Sammlung nicht schreiben")

    # Seiten und Stellen
    for i, p in enumerate(m.pages):
        for j, ref in enumerate(p.blocks if isinstance(p, BlocksPage) else []):
            if ref not in blocks:
                bad(f"/pages/{i}/blocks/{j}", "Diesen Block gibt es im Manifest nicht")
    for i, s in enumerate(m.slots):
        path, owners = f"/slots/{i}", SLOTS[s.slot]
        for r in s.visible_to or []:
            if r not in roles:
                bad(f"{path}/visible_to", "Diese Rolle gibt es im Manifest nicht")
        if owners is None:
            if s.page is None or s.block is not None:
                bad(path, "Diese Stelle nimmt eine Seite auf (page)")
            elif s.page not in pages:
                bad(f"{path}/page", "Diese Seite gibt es im Manifest nicht")
            continue
        if s.block is None or s.page is not None:
            bad(path, "Diese Stelle nimmt einen Block auf (block)")
            continue
        if s.hint is not None:
            bad(f"{path}/hint", "Einen Untertitel (hint) hat nur ein Eintrag mit Seite")
        block = blocks.get(s.block)
        if block is None:
            bad(f"{path}/block", "Diesen Block gibt es im Manifest nicht")
        elif s.slot == "event.form" and not isinstance(block, FormBlock):
            bad(f"{path}/block", "Hier geht nur ein Formular")
        elif not isinstance(block, CardBlock) and (c := m.collections.get(block.collection)) \
                and c.owner not in owners:
            bad(f"{path}/block", "Die Sammlung hängt an etwas anderem als diese Stelle")
    return out


_KINDS = {"text": ("string",), "multiline": ("string",), "date": ("string",), "member": ("string",),
          "select": ("string", "number", "integer"), "number": ("number", "integer"), "boolean": ("boolean",)}
_FORMAT = {"date": "date", "member": "uuid"}


def _block_fields(b: FormBlock | TableBlock | PublicForm, c: Collection, path: str, bad) -> None:
    """Felder eines Formulars oder einer Tabelle gegen das Schema der Sammlung. Ein Formular, das nie einen gültigen
    Datensatz liefern kann, fällt so bei der Installation auf und nicht erst beim Absenden."""
    props = c.schema_.get("properties")
    if not isinstance(props, dict):
        return  # das Schema selbst ist schon gemeldet
    if isinstance(b, TableBlock):
        for j, col in enumerate(b.columns):
            if col.field not in props:
                bad(f"{path}/columns/{j}/field", "Dieses Feld steht nicht im Schema der Sammlung")
            elif has_files(props[col.field]):
                bad(f"{path}/columns/{j}/field", "Dateien zeigt nur eine Seite des Plugins")
        return
    names = [f.field for f in b.fields]
    if len(set(names)) != len(names):
        bad(f"{path}/fields", "Ein Feld kommt mehrfach vor")
    required = c.schema_.get("required")
    if isinstance(required, list) and any(r not in names for r in required):
        bad(f"{path}/fields", "Ein Pflichtfeld der Sammlung fehlt im Formular")
    for j, f in enumerate(b.fields):
        at, sub = f"{path}/fields/{j}", props.get(f.field)
        if (f.kind == "select") != (f.options is not None):
            bad(f"{at}/options", "options gehört genau zu select")
        if not isinstance(sub, dict):
            bad(f"{at}/field", "Dieses Feld steht nicht im Schema der Sammlung")
        elif has_files(sub):
            bad(f"{at}/field", "Dateien nimmt nur eine Seite des Plugins an")
        elif split_type(sub)[0] not in _KINDS[f.kind] or sub.get("format") != _FORMAT.get(f.kind, sub.get("format")):
            bad(f"{at}/kind", "Die Art des Feldes passt nicht zum Schema der Sammlung")
        elif f.options and isinstance(sub.get("enum"), list) \
                and not {o.value for o in f.options} <= {str(v) for v in sub["enum"]}:
            bad(f"{at}/options", "Eine Auswahl steht nicht im Schema der Sammlung")


# ---------------------------------------------------------------- Lesen


class ManifestError(ValueError):
    """Ein Manifest ist ungültig; `issues` nennt alle gefundenen Stellen mit festen deutschen Sätzen."""

    def __init__(self, issues: list[Issue]) -> None:
        super().__init__("; ".join(f"{i.path or '/'}: {i.message}" for i in issues))
        self.issues = issues


# Meldungen von pydantic sind englisch und technisch; für die häufigen Fälle ein eigener Satz
_PYDANTIC = {"missing": "Dieses Feld ist Pflicht", "extra_forbidden": "Dieses Feld gibt es nicht",
             "string_pattern_mismatch": "Der Text hat nicht das verlangte Format",
             "literal_error": "Der Wert steht nicht zur Auswahl",
             "union_tag_invalid": "Der Wert steht nicht zur Auswahl"}
_FALLBACK = "Der Wert ist hier nicht erlaubt"


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    d = dict(pairs)
    if len(d) != len(pairs):
        raise ValueError("duplicate")  # zwei Leser könnten verschiedene Fassungen sehen
    return d


def _no_constant(name: str) -> None:
    raise ValueError(name)  # NaN, Infinity


# Zeichen, die im Namen wie ein Buchstabe von „clubforge“ aussehen; i, l und 1 sind eins
_LOOKALIKE = str.maketrans({
    "i": "l", "1": "l", "|": "l", "!": "l", "ı": "l", "і": "l", "ӏ": "l", "ι": "l", "0": "o", "о": "o",
    "ο": "o", "σ": "o", "օ": "o", "с": "c", "ϲ": "c", "υ": "u", "ս": "u", "ь": "b",
    "в": "b", "ƅ": "b", "8": "b", "6": "b", "β": "b", "ғ": "f", "г": "r", "ց": "g", "9": "g",
    "е": "e", "ε": "e", "3": "e", "є": "e", "€": "e"})
# Kapitälchen, gedrehte, durchgestrichene und eingerahmte Buchstaben: Der Name des Zeichens nennt den Grundbuchstaben
_LETTER = re.compile(r"(?:LATIN|REGIONAL INDICATOR).* LETTER (?:[A-Z]+ )*?([A-Z])(?: |$)")
_APP = "clubforge".translate(_LOOKALIKE)
_FOREIGN = "?"  # Buchstabe einer anderen Schrift, der jedem ähnlich sehen kann


def _plain(v: str) -> str:
    out = []
    # erst die Tabelle, dann NFKD: Das machte aus dem griechischen „ϲ“ ein Sigma
    for c in unicodedata.normalize("NFKD", v.casefold().translate(_LOOKALIKE)).casefold().translate(_LOOKALIKE):
        if m := None if c.isascii() else _LETTER.search(unicodedata.name(c, "")):
            c = m[1].lower().translate(_LOOKALIKE)
        if c.isalnum():
            out.append(c if c.isascii() or unicodedata.name(c, "").startswith("LATIN") else _FOREIGN)
    return "".join(out)


def _sounds_like_app(v: str) -> bool:
    """„clubforge“ an irgendeiner Stelle, wobei höchstens drei Buchstaben aus einer anderen Schrift stammen: Ganz
    kyrillische oder griechische Namen bleiben erlaubt."""
    v = _plain(v)
    return any(all(a in (b, _FOREIGN) for a, b in zip(part, _APP, strict=True)) and part.count(_FOREIGN) <= 3
               for part in (v[i:i + len(_APP)] for i in range(len(v) - len(_APP) + 1)))


def _names(m: Manifest) -> list[Issue]:
    """Name und Herausgeber stehen in den Dialogen der App, der Kurzname in der Adresse; dort soll sich niemand als
    clubforge ausgeben. Nicht im Modell: Ein schon installiertes Manifest muss lesbar bleiben."""
    found = {"/id": m.id, "/name/de": m.name.de, "/name/en": m.name.en or "", "/publisher/name": m.publisher.name}
    return [Issue(path, "Der Name darf nicht „clubforge“ enthalten") for path, v in found.items()
            if _sounds_like_app(v)]


def _public_urls(m: Manifest) -> list[Issue]:
    """Adressen, die der Server selbst aufruft, nach derselben Regel wie bei der Freigabe und der Suche nach Updates.
    Nicht im Modell, wie `_names`: Ein schon installiertes Manifest muss lesbar bleiben."""
    found = {"/service/url": m.service and m.service.url, "/update_url": m.update_url}
    return [Issue(path, reason) for path, url in found.items() if url and (reason := netguard.url_problem(url))]


def parse_manifest(raw: bytes) -> Manifest:
    """Rohdatei lesen und vollständig prüfen; wirft `ManifestError`."""
    if len(raw) > MAX_BYTES:
        raise ManifestError([Issue("", "Das Manifest ist zu groß")])
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicates, parse_constant=_no_constant)
    except (ValueError, RecursionError):
        raise ManifestError([Issue("", "Das Manifest ist kein gültiges JSON in UTF-8")]) from None
    try:
        m = Manifest.model_validate(data)
    except ValidationError as e:
        issues: list[Issue] = []
        for err in e.errors(include_url=False, include_input=False):
            if err["type"] == "manifest":
                issues += err["ctx"]["issues"]
                continue
            message = (err["msg"].removeprefix("Value error, ") if err["type"] == "value_error"
                       else _PYDANTIC.get(err["type"], _FALLBACK))
            issues.append(Issue("".join(f"/{str(p)[:60]}" for p in err["loc"]), message))
        raise ManifestError(issues[:50]) from None
    if issues := _names(m) + _public_urls(m):
        raise ManifestError(issues)
    return m


def json_schema() -> dict:
    """JSON-Schema für Editoren und Doku. Es ist notwendig, nicht hinreichend: `_cross` prüft mehr."""
    schema = Manifest.model_json_schema(by_alias=True)
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", "$comment":
            "Erzeugt aus server/clubforge/plugins/manifest.py, nicht von Hand ändern", **schema}
