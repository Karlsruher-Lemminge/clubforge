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
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date
from typing import Literal
from uuid import UUID

import httpx
from pydantic import BaseModel, Field, field_validator

# Adressarten in Priorität (SPEC.md § 8.2 Schritt 3); `other` = weitere Adresse aus dem CSV, `manual` = Admin/CLI
EMAIL_SOURCES = ("primary", "company", "company_invoice", "private", "workspace", "other", "manual")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s.]{2,}$")
_INVISIBLE = dict.fromkeys(map(ord, "​‌‍⁠﻿"))


def normalize_email(value: str | None) -> str | None:
    """Wie sync-easyverein: Unicode-NFC, Leerzeichen (auch innen und geschützte) entfernen, Kleinschreibung, Syntax
    prüfen; ungültig oder leer → None. Punkte in Gmail-Adressen bleiben (konservativ: eine anders geschriebene Adresse
    ist eine andere)."""
    if not value:
        return None
    v = "".join(unicodedata.normalize("NFC", value).translate(_INVISIBLE).split()).lower()
    if not v or len(v) > 320 or ".." in v or not _EMAIL.match(v):
        return None
    return v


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
    # weitere Zusatzfelder mit Adressen und Kennungen für die Anmeldung (SPEC-anmeldung § 3)
    email_fields: list[EmailField] = Field(default_factory=list, max_length=20)
    identity_fields: list[IdentityField] = Field(default_factory=list, max_length=10)
    # Mitglieder vorab in Zitadel anlegen, sperren und entsperren (SPEC-v2 § 7)
    provision_zitadel: bool = False
    # neu angelegte Zitadel-Konten bekommen eine Einladung per Mail (über Zitadels SMTP)
    invite_new: bool = False
    # Takt des geplanten Abgleichs mit easyVerein in Stunden; Austritte wirken spätestens nach dieser Zeit
    interval_hours: Literal[1, 6, 24] = 24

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

CSV_COLUMNS = ("externe_id", "vorname", "nachname", "status", "eintrittsjahr", "email", "email_2", "abteilungen")
CSV_REQUIRED = ("externe_id", "vorname", "nachname", "email")
CSV_TEMPLATE = (
    "externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen\n"
    "1001;Erika;Beispiel;aktiv;2019;erika.beispiel@example.org;;Triathlon|Laufen\n"
    "1002;Max;Muster;ausgetreten;2015;max.muster@example.org;max@example.net;Radsport\n"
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


def parse_csv(content: str) -> CsvResult:
    """Liest das feste Spaltenformat (Kopfzeile Pflicht, Trenner `;` oder `,`, Abteilungen mit `|` getrennt)."""
    errors: list[dict] = []
    warnings: list[dict] = []
    text = content.lstrip("﻿")
    first = text.split("\n", 1)[0]
    delim = ";" if first.count(";") >= first.count(",") else ","
    reader = csv.reader(io.StringIO(text), delimiter=delim)
    header = [h.strip().lower() for h in next(reader, [])]
    missing = [c for c in CSV_REQUIRED if c not in header]
    if missing:
        return CsvResult([], [{"line": 1, "error": "Spalten fehlen: " + ", ".join(missing)}], [])
    unknown = [h for h in header if h and h not in CSV_COLUMNS]
    if unknown:
        warnings.append({"line": 1, "warning": "Unbekannte Spalten werden ignoriert: " + ", ".join(unknown)})
    col = {name: header.index(name) for name in CSV_COLUMNS if name in header}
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
        year = cell("eintrittsjahr")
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
                                    int(year) if year else None, email_list(raw_mails), groups))
    return CsvResult(records, errors, warnings)


# ---------------------------------------------------------------- easyVerein

# Felder einer Mitgliederabfrage (API v2.0, Syntax wie sync-easyverein); Gruppen mit Name und Kürzel
EV_QUERY = ("{id,joinDate,resignationDate,"
            "contactDetails{firstName,familyName,primaryEmail,companyEmail,companyEmailInvoice,privateEmail},"
            "memberGroups{memberGroup{id,name,short}},customFields{value,customField{name}}}")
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

    def _pages(self, params: dict) -> Iterable[dict]:
        url: str | None = f"{self.base}/member"
        q: dict | None = {**params, "limit": EV_PAGE, "query": EV_QUERY}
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

    def members(self, today: date) -> list[dict]:
        """Aktive Mitglieder ohne Anträge. Zwei Abfragen, weil der Filter „kein Austritt oder Austritt ab heute“
        nicht in einer geht; Datum ohne Uhrzeit (die API lehnt Zeitpunkte ab)."""
        seen: dict[str, dict] = {}
        for params in ({"_isApplication": "false", "resignationDate__isnull": "true"},
                       {"_isApplication": "false", "resignationDate__gte": today.isoformat()}):
            for m in self._pages(params):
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


def _year(value: object) -> int | None:
    if isinstance(value, str) and len(value) >= 4 and value[:4].isdigit():
        return int(value[:4])
    return None


def easyverein_record(m: dict, today: date, workspace_field: str | None = None,
                      email_fields: Iterable[EmailField] = (),
                      identity_fields: Iterable[IdentityField] = ()) -> SourceRecord | None:
    """Ein Mitglied der API als SourceRecord; ohne ID → None. Zusatzfelder nach Namen (Adressen und Kennungen)."""
    if m.get("id") is None:
        return None
    c = m.get("contactDetails") if isinstance(m.get("contactDetails"), dict) else {}
    first = (c.get("firstName") or "").strip()[:100]
    last = (c.get("familyName") or "").strip()[:100]
    resigned = m.get("resignationDate")
    active = not (isinstance(resigned, str) and resigned[:10] < today.isoformat())
    custom: dict[str, str] = {}
    for row in m.get("customFields") or []:
        cf = row.get("customField") if isinstance(row, dict) else None
        if isinstance(cf, dict) and isinstance(cf.get("name"), str) and row.get("value") not in (None, ""):
            custom[cf["name"]] = str(row["value"]).strip()
    emails = email_list([("primary", c.get("primaryEmail")), ("company", c.get("companyEmail")),
                         ("company_invoice", c.get("companyEmailInvoice")), ("private", c.get("privateEmail")),
                         ("workspace", custom.get(workspace_field) if workspace_field else None),
                         *((f.source, custom.get(f.field)) for f in email_fields)])
    identities = tuple(dict.fromkeys((f.provider, custom[f.field][:255]) for f in identity_fields
                                     if custom.get(f.field)))
    groups: list[str] = []
    for mg in m.get("memberGroups") or []:
        g = mg.get("memberGroup") if isinstance(mg, dict) else None
        if isinstance(g, dict):
            groups += [str(v).strip() for v in (g.get("name"), g.get("short")) if v and str(v).strip()]
    return SourceRecord(str(m["id"]), first, last, active, _year(m.get("joinDate")), emails,
                        tuple(dict.fromkeys(groups)), identities)
