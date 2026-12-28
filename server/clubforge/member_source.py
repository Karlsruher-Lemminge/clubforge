"""Mitgliederquellen (SPEC.md § 8.2, SPEC-plattform § 6): Adapter im zentralen Image, pro Verein gewählt.

Ein Adapter liefert `SourceRecord`s; was daraus wird (anlegen, ändern, deaktivieren, Konflikte), entscheidet
member_sync für alle Quellen gleich. Adapter: CSV-Import mit festem Spaltenformat und easyVerein (API v2.0).

easyVerein über einen eigenen kleinen Client statt `python-easyverein`: Gebraucht werden nur zwei Aufrufe
(Mitgliederliste, Token erneuern). Die Bibliothek brächte `requests` und `email-validator` neben dem vorhandenen httpx
mit und eigene Pydantic-Modelle, deren Unions eingebettete Felder (customFields) beim Serialisieren verlieren; der
eigene Client lässt sich mit httpx.MockTransport gegen einen Fake im Format der API testen.
"""

import csv
import io
import json
import re
import time
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .address import clean, first_phone
from .errors import say

# Adressarten in Priorität (SPEC.md § 8.2 Schritt 3); `other` = weitere Adresse aus dem CSV, `manual` = Admin/CLI
EMAIL_SOURCES = ("primary", "company", "company_invoice", "private", "workspace", "other", "manual")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s.]{2,}$")
_INVISIBLE = dict.fromkeys(map(ord, "​‌‍⁠﻿"))


def normalize_email(value: str | None) -> str | None:
    """Wie sync-easyverein: Unicode-NFC, Leerzeichen (auch innen und geschützte) entfernen, Kleinschreibung, Syntax
    prüfen; ungültig oder leer → None. Punkte in Gmail-Adressen bleiben gespeichert; die
    Anmeldung vergleicht dort über `mail_key`."""
    if not value:
        return None
    v = "".join(unicodedata.normalize("NFC", value).translate(_INVISIBLE).split()).lower()
    if not v or len(v) > 320 or ".." in v or not _EMAIL.match(v):
        return None
    return v


def mail_key(email: str) -> str:
    """Vergleichsform für die Anmeldung, Spiegel von `cf_mail_key` (Migration 0087): gmail.com und googlemail.com,
    Punkte und Zusätze mit `+` führen bei Google in dasselbe Postfach."""
    local, _, domain = email.partition("@")
    if domain not in ("gmail.com", "googlemail.com"):
        return email
    return local.partition("+")[0].replace(".", "") + "@gmail.com"


@dataclass(frozen=True)
class SourceRecord:
    """Ein Mitglied, wie die Quelle es sieht."""

    external_id: str
    first_name: str
    last_name: str
    active: bool = True
    joined_year: int | None = None
    # (Art, normalisierte Adresse) in Priorität, ohne Dubletten
    emails: tuple[tuple[str, str], ...] = ()
    # Gruppen bzw. Abteilungen der Quelle (Name und Kürzel); die Zuordnung zu Abteilungen steht in der Konfiguration
    groups: tuple[str, ...] = ()
    # Kennungen für Anmeldewege (Weg, Kennung), z. B. die Google-Workspace-ID (SPEC-anmeldung § 3)
    identities: tuple[tuple[str, str], ...] = ()
    # Postanschrift (address.clean); nie in repr, Bericht oder Log
    address: dict[str, str] | None = field(default=None, repr=False)
    phone: str | None = field(default=None, repr=False)  # ebenso
    birthday: dict | None = field(default=None, repr=False)  # wie `profile._birthday`; ebenso
    traits: tuple[int | None, str | None] | None = field(default=None, repr=False)  # Jahrgang, Geschlecht; ebenso


def email_list(pairs: Iterable[tuple[str, str | None]]) -> tuple[tuple[str, str], ...]:
    """Normalisiert und entfernt Dubletten; die erste Nennung (höchste Priorität) gewinnt."""
    out: dict[str, str] = {}
    for kind, raw in pairs:
        addr = normalize_email(raw)
        if addr and addr not in out:
            out[addr] = kind
    return tuple((kind, addr) for addr, kind in out.items())


class SourceError(Exception):
    """Die Quelle ist nicht erreichbar oder liefert Unbrauchbares; der Lauf scheitert mit diesem Text."""


class EmailField(BaseModel):
    """Zusatzfeld der Quelle mit einer weiteren Adresse (SPEC-anmeldung § 3), z. B. „Google Workspace E-Mail“."""
    field: str = Field(min_length=1, max_length=200)
    source: Literal["workspace", "private", "company", "other"] = "other"


class IdentityField(BaseModel):
    """Zusatzfeld mit der Kennung eines Anmeldewegs, z. B. „Google Workspace ID“ → Weg `google` (Wert = `sub`)."""
    field: str = Field(min_length=1, max_length=200)
    provider: str = Field(pattern=r"^[a-z][a-z0-9-]{1,30}$")


class SourceConfig(BaseModel):
    """Konfiguration der Quelle (member_source.config); fester Schlüsselkatalog, kein freies JSON."""

    # Gruppe bzw. Abteilung der Quelle (Name oder Kürzel, wie im Bericht angezeigt) → department.id
    departments: dict[str, UUID] = Field(default_factory=dict, max_length=200)
    easyverein_url: str = "https://easyverein.com/api/v2.0"
    # Name des Zusatzfelds in easyVerein mit der Workspace-Adresse (SPEC.md § 8.2 Schritt 3); leer = keins
    workspace_field: str | None = Field(default=None, max_length=200)
    # Kontaktfelder von easyVerein, deren Adresse nicht für die Anmeldung zählt
    skip_fields: list[Literal["company", "company_invoice", "private"]] = Field(default_factory=list, max_length=3)
    # CSV: Spalte je Angabe, wenn die Überschrift nicht von selbst erkannt wird (Angabe → Überschrift)
    csv_columns: dict[str, str] = Field(default_factory=dict, max_length=20)
    # Dienstkonto, das die Liste liefert (Quelle `service`)
    service_account: UUID | None = None
    # weitere Zusatzfelder mit Adressen und Kennungen für die Anmeldung (SPEC-anmeldung § 3)
    email_fields: list[EmailField] = Field(default_factory=list, max_length=20)
    identity_fields: list[IdentityField] = Field(default_factory=list, max_length=10)
    # Mitglieder vorab in Zitadel anlegen, sperren und entsperren (SPEC-v2 § 7)
    provision_zitadel: bool = False
    # neu angelegte Zitadel-Konten bekommen eine Einladung per Mail (über Zitadels SMTP)
    invite_new: bool = False
    # Takt des geplanten Abgleichs mit easyVerein in Stunden; Austritte wirken spätestens nach dieser Zeit
    interval_hours: Literal[1, 6, 24] = 24
    # Postanschrift ins Profilfeld „Adresse“ übernehmen (F-MEM-05 AK4); wirkt nur, wenn der Verein das Feld anbietet
    import_address: bool = False
    # Telefon ebenso, ins Feld „Telefon“
    import_phone: bool = False
    # Geburtsdatum ebenso, ins Feld „Geburtstag“
    import_birthday: bool = False
    # Jahrgang und Geschlecht für Ja/Nein-Fragen von Plugins (Migration 0110); in der App sieht sie niemand
    import_traits: bool = False

    @field_validator("csv_columns")
    @classmethod
    def _columns(cls, v: dict[str, str]) -> dict[str, str]:
        if unknown := set(v) - set(CSV_COLUMNS):
            raise ValueError(say("detail.csv_unknown_columns", "Unbekannte Angaben: {names}",
                                 names=", ".join(sorted(unknown))))
        return {k: h.strip().lower() for k, h in v.items()}  # leer = ausdrücklich keine Spalte

    @field_validator("easyverein_url")
    @classmethod
    def _https(cls, v: str) -> str:
        if not re.match(r"^https://[^\s/]+(/[^\s]*)?$", v):
            raise ValueError("Adresse muss mit https:// beginnen")
        from .webhooks import url_problem  # spät: webhooks zieht die Datenbank nach

        # Der Worker schickt das Token dorthin: dieselben Regeln wie für Webhooks (kein internes Ziel)
        if reason := url_problem(v):
            raise ValueError(reason)
        return v.rstrip("/")


# ---------------------------------------------------------------- CSV

CSV_COLUMNS = ("externe_id", "vorname", "nachname", "status", "eintrittsjahr", "email", "email_2", "abteilungen",
               "strasse", "hausnummer", "plz", "ort", "land", "telefon", "geburtsdatum", "geschlecht")
CSV_REQUIRED = ("externe_id", "vorname", "nachname", "email")
# Überschriften anderer Programme, klein geschrieben; die eigene Bezeichnung gilt immer
CSV_ALIASES: dict[str, tuple[str, ...]] = {
    "externe_id": ("mitgliedsnummer", "mitglieds-nr", "mitglieds-nr.", "mitgliedsnr", "mitgliedsnr.", "mitglied-nr",
                   "mitgliednummer", "nr", "nr.", "id", "member id", "membership number"),
    "vorname": ("first name", "firstname", "rufname"),
    "nachname": ("name", "familienname", "last name", "lastname", "surname"),
    "status": ("mitgliedsstatus", "mitgliedstatus"),
    "eintrittsjahr": ("eintritt", "eintrittsdatum", "mitglied seit", "joined"),
    "email": ("e-mail", "mail", "e-mail-adresse", "email-adresse", "mailadresse", "e-mail 1", "email 1"),
    "email_2": ("e-mail 2", "email 2", "zweite e-mail", "e-mail privat", "private e-mail", "weitere e-mail"),
    "abteilungen": ("abteilung", "gruppe", "gruppen", "sparte", "sparten", "department", "groups"),
    "strasse": ("straße", "straße und hausnummer", "strasse und hausnummer", "straße & hausnummer",
                "straße hausnummer", "street", "street address"),
    "hausnummer": ("hausnr", "hausnr.", "hnr", "house number"),
    "plz": ("postleitzahl", "zip", "zip code", "postal code", "postcode"),
    "ort": ("wohnort", "stadt", "city", "town"),
    "land": ("country",),
    "telefon": ("handy", "mobil", "mobiltelefon", "mobilnummer", "telefonnummer", "telefon mobil", "telefon privat",
                "phone", "mobile", "mobile phone", "phone number"),
    "geburtsdatum": ("geburtstag", "geburtsjahr", "jahrgang", "geb.", "geb.-datum", "date of birth", "birthday",
                     "year of birth"),
    "geschlecht": ("gender", "sex"),
}
CSV_TEMPLATE = (
    "externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen;strasse;plz;ort;land;telefon\n"
    "1001;Erika;Beispiel;aktiv;2019;erika.beispiel@example.org;;Triathlon|Laufen;Musterweg 1;12345;Musterstadt;;"
    "0171 0000000\n"
    "1002;Max;Muster;ausgetreten;2015;max.muster@example.org;max@example.net;Radsport;;;;;\n"
)
CSV_MAX_ROWS = 20_000
_ACTIVE = {"", "aktiv", "active", "ja", "1"}
_INACTIVE = {"ausgetreten", "inaktiv", "inactive", "nein", "0"}


@dataclass(frozen=True)
class CsvResult:
    records: list[SourceRecord]
    # Fehler blockieren die Übernahme (eine übersprungene Zeile würde die Person sonst deaktivieren)
    errors: list[dict]
    warnings: list[dict]


def _csv_reader(content: str):
    text = content.lstrip("\ufeff")
    first = text.split("\n", 1)[0]
    delim = max(";,\t", key=first.count)  # bei Gleichstand das Semikolon
    return csv.reader(io.StringIO(text), delimiter=delim)


def csv_columns(header: list[str], chosen: dict[str, str] | None = None) -> dict[str, int]:
    """Angabe → Spalte: gewählt, sonst gleicher Name, sonst eine bekannte Überschrift. Keine Spalte zählt doppelt; eine
    leere Wahl heißt „keine Spalte“."""
    chosen = {c: h.strip().lower() for c, h in (chosen or {}).items()}
    out: dict[str, int] = {}
    for names in (lambda c: (chosen.get(c),), lambda c: (c,), lambda c: CSV_ALIASES.get(c, ())):
        for c in CSV_COLUMNS:
            if c in out or chosen.get(c) == "":
                continue
            for n in names(c):
                if n in header and header.index(n) not in out.values():
                    out[c] = header.index(n)
                    break
    return out


def csv_header(content: str, chosen: dict[str, str] | None = None) -> tuple[list[str], dict[str, str]]:
    """Überschriften der Datei und die erkannte Zuordnung (Angabe → Überschrift)."""
    header = [h.strip() for h in next(_csv_reader(content), [])]
    found = csv_columns([h.lower() for h in header], chosen)
    return [h for h in header if h], {c: header[i] for c, i in found.items()}


def _joined(value: str) -> str:
    """Jahr oder Datum (31.12.2019, 2019-12-31) → Jahr."""
    if m := re.fullmatch(r"\d{1,2}\.\d{1,2}\.(\d{4})|(\d{4})-\d{2}-\d{2}", value):
        return m[1] or m[2]
    return value


_GENDER = {"m": "m", "männlich": "m", "male": "m", "mann": "m", "w": "w", "weiblich": "w", "f": "w", "female": "w",
           "frau": "w", "d": "d", "divers": "d", "diverse": "d", "x": "d"}


def traits(birth: object, gender: object) -> tuple[int | None, str | None] | None:
    """(Jahrgang, Geschlecht), soweit lesbar; Unbekanntes fehlt, statt den Datensatz aufzuhalten"""
    year = _joined(str(birth or "").strip()[:10])
    y = int(year) if re.fullmatch(r"(19|20)\d{2}", year) else None
    g = _GENDER.get(str(gender or "").strip().lower())
    return (y, g) if y or g else None


def birthday(raw: object) -> dict | None:
    """Volles Datum fürs Profil. Das Jahr sehen andere erst, wenn die Person es selbst freigibt."""
    v = str(raw or "").strip()
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", v) or re.fullmatch(r"(\d{1,2})\.(\d{1,2})\.(\d{4})", v)
    if not m:
        return None
    y, mon, d = map(int, m.groups() if len(m[1]) == 4 else m.groups()[::-1])
    try:
        ok = 1900 <= date(y, mon, d).year <= date.today().year
    except ValueError:
        return None
    return {"day": d, "month": mon, "day_month_only": True, "year": y} if ok else None


def parse_csv(content: str, chosen: dict[str, str] | None = None) -> CsvResult:
    """Liest die Liste (Kopfzeile Pflicht, Trenner `;`, `,` oder Tabulator, Abteilungen mit `|` getrennt)."""
    errors: list[dict] = []
    warnings: list[dict] = []
    reader = _csv_reader(content)
    header = [h.strip().lower() for h in next(reader, [])]
    col = csv_columns(header, chosen)
    missing = [c for c in CSV_REQUIRED if c not in col]
    if missing:
        return CsvResult([], [{"line": 1, "error": "Spalten fehlen: " + ", ".join(missing)}], [])
    unknown = [h for i, h in enumerate(header) if h and i not in col.values()]
    if unknown:
        warnings.append({"line": 1, "warning": "Unbekannte Spalten werden ignoriert: " + ", ".join(unknown)})
    records: list[SourceRecord] = []
    seen: dict[str, int] = {}
    for line, row in enumerate(reader, start=2):
        if not any(cell.strip() for cell in row):
            continue
        if len(records) + len(errors) >= CSV_MAX_ROWS:
            errors.append({"line": line, "error": f"Mehr als {CSV_MAX_ROWS} Zeilen"})
            break

        def cell(name: str, row: list[str] = row) -> str:
            i = col.get(name)
            return row[i].strip() if i is not None and i < len(row) else ""

        ext, first_name, last_name = cell("externe_id"), cell("vorname"), cell("nachname")
        problems = []
        if not ext or len(ext) > 100:
            problems.append("externe_id fehlt oder ist zu lang")
        elif ext in seen:
            problems.append(f"externe_id {ext} doppelt (auch Zeile {seen[ext]})")
        if not first_name or not last_name:
            problems.append("Vor- und Nachname sind Pflicht")
        status = cell("status").lower()
        if status not in _ACTIVE | _INACTIVE:
            problems.append(f"Status „{cell('status')}“ unbekannt (aktiv oder ausgetreten)")
        year = _joined(cell("eintrittsjahr"))
        if year and not (year.isdigit() and 1850 <= int(year) <= 2100):
            problems.append(f"Eintrittsjahr „{year}“ ungültig")
        if problems:
            errors.append({"line": line, "error": "; ".join(problems)})
            continue
        seen[ext] = line
        raw_mails = [("primary", cell("email")), ("other", cell("email_2"))]
        for _, raw in raw_mails:
            if raw and normalize_email(raw) is None:
                warnings.append({"line": line, "warning": f"Adresse „{raw}“ ungültig, übersprungen"})
        groups = tuple(g.strip() for g in cell("abteilungen").split("|") if g.strip())
        records.append(SourceRecord(ext, first_name[:100], last_name[:100], status not in _INACTIVE,
                                    int(year) if year else None, email_list(raw_mails), groups,
                                    address=clean({"street": f"{cell('strasse')} {cell('hausnummer')}",
                                                   "zip": cell("plz"), "city": cell("ort"),
                                                   "country": cell("land")}),
                                    phone=first_phone(cell("telefon")),
                                    birthday=birthday(cell("geburtsdatum")),
                                    traits=traits(cell("geburtsdatum"), cell("geschlecht"))))
    return CsvResult(records, errors, warnings)


# ---------------------------------------------------------------- Dienst (Plugin)


class ServiceMember(BaseModel):
    """Ein Mitglied in der Lieferung eines Dienstes (`PUT /api/v1/integration/member-source`)."""
    model_config = ConfigDict(extra="forbid")
    external_id: str = Field(min_length=1, max_length=100, description="Unveränderliche Kennung in der Quelle")
    first_name: str = Field(max_length=100)
    last_name: str = Field(max_length=100)
    active: bool = Field(default=True, description="`false` = ausgetreten")
    joined_year: int | None = Field(default=None, ge=1850, le=2100)
    emails: list[Annotated[str, StringConstraints(max_length=320)]] = Field(
        default_factory=list, max_length=10, description="Adressen für die Anmeldung, die wichtigste zuerst")
    groups: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]] = Field(
        default_factory=list, max_length=50, description="Gruppen der Quelle; ein Admin ordnet sie Abteilungen zu")

    @model_validator(mode="after")
    def _printable(self) -> "ServiceMember":
        if any(ord(c) < 32 or ord(c) == 127
               for v in (self.external_id, self.first_name, self.last_name, *self.emails, *self.groups) for c in v):
            raise ValueError("Steuerzeichen sind nicht erlaubt")
        return self


class ServiceMembers(BaseModel):
    model_config = ConfigDict(extra="forbid")
    members: list[ServiceMember] = Field(min_length=1, max_length=CSV_MAX_ROWS,
                                         description="Immer die ganze Liste: Wer fehlt, gilt als ausgetreten")

    @field_validator("members")
    @classmethod
    def _unique(cls, v: list[ServiceMember]) -> list[ServiceMember]:
        if len({m.external_id for m in v}) != len(v):
            raise ValueError("external_id kommt mehrfach vor")
        return v


def parse_service(content: str) -> CsvResult:
    warnings: list[dict] = []
    records = []
    for m in ServiceMembers.model_validate_json(content).members:
        if not m.first_name.strip() and not m.last_name.strip():
            warnings.append({"external_id": m.external_id, "warning": "ohne Namen"})
        for raw in m.emails:
            if normalize_email(raw) is None:
                warnings.append({"external_id": m.external_id, "warning": f"Adresse „{raw}“ ungültig, übersprungen"})
        records.append(SourceRecord(m.external_id, m.first_name.strip(), m.last_name.strip(), m.active, m.joined_year,
                                    email_list([("primary" if i == 0 else "other", e) for i, e in enumerate(m.emails)]),
                                    tuple(dict.fromkeys(m.groups))))
    return CsvResult(records, [], warnings)


# ---------------------------------------------------------------- easyVerein

# Felder einer Mitgliederabfrage (API v2.0, Syntax wie sync-easyverein); Gruppen mit Name und Kürzel
EV_QUERY = ("{id,joinDate,resignationDate,"
            "contactDetails{firstName,familyName,primaryEmail,companyEmail,companyEmailInvoice,privateEmail},"
            "memberGroups{memberGroup{id,name,short}},customFields{value,customField{name}}}")
# nur bei eingeschalteter Übernahme abgefragt; Namen laut Referenz der API v2.0 (contact-details)
EV_ADDRESS = {"street": "street", "zip": "zip", "city": "city", "country": "country"}
EV_PHONE = ("mobilePhone", "privatePhone")  # die erste zählt; Firmennummern bleiben außen vor
EV_GENDER = ("integrationLsbGender", "integrationDosbGender")  # am Mitglied, nicht am Kontakt; die erste zählt


def ev_query(address: bool = False, phone: bool = False, traits: bool = False,
             birthday: bool = False) -> str:
    extra = [*(EV_ADDRESS.values() if address else ()), *(EV_PHONE if phone else ()),
             *(("dateOfBirth",) if traits or birthday else ())]
    query = EV_QUERY.replace("{id,", ",".join(["{id", *EV_GENDER, ""]), 1) if traits else EV_QUERY
    return query.replace("privateEmail}", ",".join(["privateEmail", *extra]) + "}")


EV_PAGE = 100
EV_MAX_RESPONSE = 20 * 1024 * 1024  # je Seite (100 Mitglieder); mehr ist kein easyVerein


class EasyVerein:
    """Schlanker Client für die easyVerein-API v2.0.

    Token: Nähert sich der Ablauf, setzt die API auf jeder Antwort `tokenRefreshNeeded: True`. Solange das alte Token
    gilt, liefert `GET /refresh-token` ein neues ({"Bearer": …}); das alte ist danach sofort ungültig. Deshalb wird das
    neue über `on_refresh` gespeichert, **bevor** der Client es benutzt."""

    def __init__(self, base_url: str, token: str, on_refresh: Callable[[str], None],
                 transport: httpx.BaseTransport | None = None, sleep: Callable[[float], None] = time.sleep) -> None:
        self.base = base_url.rstrip("/")
        self.token = token
        self.on_refresh = on_refresh
        self.refresh_needed = False
        self.sleep = sleep
        if transport is None:
            from .webhooks import client  # löst selbst auf und verbindet nur zu öffentlichen Adressen

            self.http = client()
            self.http.timeout = httpx.Timeout(30)
        else:
            self.http = httpx.Client(timeout=30, transport=transport, follow_redirects=False)

    def _get(self, url: str, params: dict | None = None) -> dict:
        from .webhooks import Blocked

        for attempt in range(4):
            try:
                with self.http.stream("GET", url, params=params,
                                      headers={"Authorization": f"Bearer {self.token}"}) as r:
                    body = bytearray()
                    for part in r.iter_bytes():
                        body += part
                        if len(body) > EV_MAX_RESPONSE:
                            raise SourceError("easyVerein: Antwort zu groß")
            except httpx.HTTPError as e:
                raise SourceError(f"easyVerein nicht erreichbar: {type(e).__name__}") from None
            except Blocked:
                raise SourceError("easyVerein: Adresse zeigt auf ein internes Netz") from None
            if r.headers.get("tokenRefreshNeeded", "").lower() == "true":
                self.refresh_needed = True
            if r.status_code == 429 and attempt < 3:
                try:
                    wait = min(float(r.headers.get("Retry-After", "5")), 60.0)
                except ValueError:
                    wait = 5.0
                self.sleep(wait)
                continue
            if r.status_code in (401, 403):
                raise SourceError("easyVerein lehnt das Token ab (abgelaufen oder ohne Rechte): in easyVerein unter "
                                  "Einstellungen › API ein neues erzeugen und hier eintragen")
            if r.status_code != 200:
                raise SourceError(f"easyVerein antwortet mit {r.status_code}")
            try:
                return json.loads(body)
            except ValueError:
                raise SourceError("easyVerein liefert kein JSON") from None
        raise SourceError("easyVerein: zu viele Anfragen (429)")

    def _pages(self, params: dict, query: str = EV_QUERY) -> Iterable[dict]:
        url: str | None = f"{self.base}/member"
        q: dict | None = {**params, "limit": EV_PAGE, "query": query}
        pages = 0
        while url:
            # `next` muss auf denselben Dienst zeigen, sonst ginge das Token an einen fremden Host
            if not url.startswith(self.base + "/"):
                raise SourceError("easyVerein: unerwartete Folgeseite")
            data = self._get(url, q)
            results = data.get("results")
            if not isinstance(results, list):
                raise SourceError("easyVerein: unerwartetes Antwortformat")
            yield from (m for m in results if isinstance(m, dict))
            url, q = data.get("next"), None
            pages += 1
            if pages > 1000:
                raise SourceError("easyVerein: zu viele Seiten")

    def members(self, today: date, address: bool = False, phone: bool = False,
                traits: bool = False, birthday: bool = False) -> list[dict]:
        """Aktive Mitglieder ohne Anträge. Zwei Abfragen, weil der Filter „kein Austritt oder Austritt ab heute“
        nicht in einer geht; Datum ohne Uhrzeit (die API lehnt Zeitpunkte ab)."""
        seen: dict[str, dict] = {}
        for params in ({"_isApplication": "false", "resignationDate__isnull": "true"},
                       {"_isApplication": "false", "resignationDate__gte": today.isoformat()}):
            for m in self._pages(params, ev_query(address, phone, traits, birthday)):
                seen.setdefault(str(m.get("id")), m)
        return list(seen.values())

    def check(self) -> None:
        """Billige Abfrage, damit die API den Token-Status meldet (täglicher Job im Worker)."""
        self._get(f"{self.base}/member", {"limit": 1, "query": "{id}"})

    def refresh_if_needed(self) -> bool:
        if not self.refresh_needed:
            return False
        data = self._get(f"{self.base}/refresh-token")
        new = data.get("Bearer") if isinstance(data, dict) else None
        if not isinstance(new, str) or len(new) < 20:
            raise SourceError("easyVerein: Token-Erneuerung ohne neues Token")
        self.on_refresh(new)
        self.token = new
        self.refresh_needed = False
        return True


EV_MAIL_FIELDS = {"primary": "primaryEmail", "company": "companyEmail", "company_invoice": "companyEmailInvoice",
                  "private": "privateEmail"}
# Zusatzfelder, in denen meist die Adresse einer anderen Person steht
_OTHER_PERSON = re.compile(
    r"notfall|kontaktperson|ansprech|eltern|erziehung|mutter|vater|partner|betreu|emergency|parent", re.IGNORECASE)


def _custom(m: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    for row in m.get("customFields") or []:
        cf = row.get("customField") if isinstance(row, dict) else None
        if isinstance(cf, dict) and isinstance(cf.get("name"), str) and row.get("value") not in (None, ""):
            out[cf["name"]] = str(row["value"]).strip()
    return out


def _group_names(m: dict) -> list[list[str]]:
    """Je Gruppe ihre Bezeichnungen (Name, Kürzel)."""
    out = []
    for mg in m.get("memberGroups") or []:
        g = mg.get("memberGroup") if isinstance(mg, dict) else None
        if isinstance(g, dict) and (names := [str(v).strip() for v in (g.get("name"), g.get("short"))
                                              if v and str(v).strip()]):
            out.append(names)
    return out


def _counted(groups: Iterable[Iterable[str]]) -> list[dict]:
    n = Counter(name for g in groups for name in set(g))
    return [{"name": k, "count": c} for k, c in sorted(n.items(), key=lambda x: (-x[1], x[0]))]


def inspect_records(records: list[SourceRecord]) -> dict:
    """Was eine CSV-Datei oder ein Dienst liefert: nur Zahlen und Gruppennamen, keine Personen."""
    active = [r for r in records if r.active]
    return {"members": len(active), "groups": _counted(r.groups for r in active), "fields": []}


def inspect_easyverein(raw: list[dict]) -> dict:
    """Welche Felder Adressen enthalten und welche Gruppen es gibt; nur Zahlen und Feldnamen, keine Personen. `only`:
    Mitglieder, bei denen „E-Mail“ leer ist. `suggested` ist aus, wenn ein Feld nach fremden Adressen aussieht: Name
    des Felds, oder die Adresse gehört bei mindestens jedem fünften Eintrag schon jemand anderem."""
    contacts = [m["contactDetails"] if isinstance(m.get("contactDetails"), dict) else {} for m in raw]
    primary = [normalize_email(c.get("primaryEmail")) for c in contacts]
    owner = {a: i for i, a in enumerate(primary) if a}
    columns: list[tuple[str, str | None, list[str | None]]] = [
        (k, None, [normalize_email(c.get(f)) for c in contacts]) for k, f in EV_MAIL_FIELDS.items()]
    customs = [_custom(m) for m in raw]
    for name in sorted({n for c in customs for n in c}):
        values = [c.get(name) for c in customs]
        mails = [normalize_email(v) if v and "@" in v else None for v in values]
        if sum(a is not None for a in mails) * 2 >= sum(v is not None for v in values):
            columns.append(("custom", name, mails))
    fields = []
    for key, name, mails in columns:
        filled = sum(a is not None for a in mails)
        if not filled and key != "primary":
            continue
        foreign = sum(a is not None and owner.get(a, i) != i for i, a in enumerate(mails))
        other = key == "custom" and (bool(_OTHER_PERSON.search(name or "")) or foreign * 5 >= filled)
        fields.append({"key": key, "field": name, "filled": filled, "suggested": not other,
                       "only": sum(a is not None and primary[i] is None for i, a in enumerate(mails))})
    # Kürzel zählen nicht als eigene Gruppe: zugeordnet wird über den Namen
    return {"members": len(raw), "custom_fields": len({n for c in customs for n in c}), "fields": fields,
            "groups": _counted([names[0] for names in _group_names(m)] for m in raw)}


def _year(value: object) -> int | None:
    if isinstance(value, str) and len(value) >= 4 and value[:4].isdigit():
        return int(value[:4])
    return None


def easyverein_record(m: dict, today: date, workspace_field: str | None = None,
                      email_fields: Iterable[EmailField] = (),
                      identity_fields: Iterable[IdentityField] = (),
                      skip_fields: Iterable[str] = ()) -> SourceRecord | None:
    """Ein Mitglied der API als SourceRecord; ohne ID → None. Zusatzfelder nach Namen (Adressen und Kennungen)."""
    if m.get("id") is None:
        return None
    c = m.get("contactDetails") if isinstance(m.get("contactDetails"), dict) else {}
    first = (c.get("firstName") or "").strip()[:100]
    last = (c.get("familyName") or "").strip()[:100]
    resigned = m.get("resignationDate")
    active = not (isinstance(resigned, str) and resigned[:10] < today.isoformat())
    custom = _custom(m)
    skip = set(skip_fields)
    emails = email_list([*((k, c.get(f)) for k, f in EV_MAIL_FIELDS.items() if k not in skip),
                         ("workspace", custom.get(workspace_field) if workspace_field else None),
                         *((f.source, custom.get(f.field)) for f in email_fields)])
    identities = tuple(dict.fromkeys((f.provider, custom[f.field][:255]) for f in identity_fields
                                     if custom.get(f.field)))
    groups = [n for names in _group_names(m) for n in names]
    return SourceRecord(str(m["id"]), first, last, active, _year(m.get("joinDate")), emails,
                        tuple(dict.fromkeys(groups)), identities,
                        clean({k: c.get(f) for k, f in EV_ADDRESS.items()}),
                        first_phone(*(c.get(f) for f in EV_PHONE)),
                        birthday(c.get("dateOfBirth")),
                        traits(c.get("dateOfBirth"), next((m[f] for f in EV_GENDER if m.get(f)), None)))
