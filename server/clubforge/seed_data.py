"""Überlagerung für das Seed-Thema `triathlon` aus einer Datei außerhalb des Repos (`CF_SEED_DATA=/pfad/datei.json`).

Die Datei trägt, was eine Testinstanz wie der eigene Verein aussehen lässt: Name, Begriffe, Gruppennamen, Orte,
Wettkämpfe und Textbausteine. Personen stehen nie darin (Testpersonen und erzeugte Mitglieder bleiben fiktiv).
Format und Beispiel: docs/betrieb/testdaten.md, docs/beispiele/seed-data.example.json. Ohne Datenbank prüfbar
(tests/test_seed_data.py)."""

import datetime as dt
import json
import os
import re
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from .club_config import Color, Terms
from .seed_triathlon import GROUPS, PLACES, TEXT_KEYS

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
# Seiten (Verhaltensregeln, Info-Seite) dürfen so lang sein wie in der Verwaltung (moderation.RulesUpdate,
# club_config), alle anderen Textbausteine landen in Nachrichten und bleiben bei deren Grenze.
LongText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20000)]
PAGE_TEXTS = ("rules", "info_verein")
MESSAGE_MAX = 4000
Key = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")]


class SeedDataError(Exception):
    """Datei fehlt, ist kein JSON oder passt nicht zum Format; die Meldung nennt Datei und Feld."""


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Club(_Strict):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    short_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30)] | None = None


class Group(_Strict):
    """Anzeige einer Gruppe des Themas; der Schlüssel (z. B. `schwimmen`) bleibt."""

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)] | None = None
    description: LongText | None = None
    color: Color | None = None


class Place(_Strict):
    """Trainings- oder Wettkampfort. Bekannte Schlüssel ändern den Ort des Themas, neue brauchen einen Namen."""

    name: Text | None = None
    address: Text | None = None
    lat: Annotated[float, Field(ge=-90, le=90)] | None = None
    lon: Annotated[float, Field(ge=-180, le=180)] | None = None

    @model_validator(mode="after")
    def _both_coords(self) -> "Place":
        if (self.lat is None) != (self.lon is None):
            raise ValueError("lat und lon nur zusammen angeben")
        return self


class Competition(_Strict):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    date: dt.date
    time: dt.time = dt.time(9, 0)
    duration_min: Annotated[int, Field(ge=15, le=2880)] = 240
    location: Text | None = None
    place: Key | None = None
    # Gruppen des Themas; leer = Termin für den ganzen Verein
    groups: list[Key] = Field(default_factory=list, max_length=12)
    description: LongText | None = None
    league: Text | None = None
    # Mitfahrten anbieten (auswärts); beim eigenen Wettkampf aus
    rides: bool = True
    # fester Schlüssel für die Termin-ID; ohne Angabe aus Titel und Datum
    key: Key | None = None

    def slug(self) -> str:
        if self.key:
            return self.key
        base = re.sub(r"[^a-z0-9]+", "-", self.title.lower().translate(str.maketrans("äöüß", "aous"))).strip("-")
        return f"{base[:40]}-{self.date.isoformat()}"


class SeedData(_Strict):
    club: Club | None = None
    terms: Terms | None = None
    groups: dict[Key, Group] = Field(default_factory=dict)
    places: dict[Key, Place] = Field(default_factory=dict)
    competitions: list[Competition] = Field(default_factory=list, max_length=400)
    # true: nur die Wettkämpfe aus der Datei, sonst zusätzlich zu den allgemeinen des Themas
    replace_competitions: bool = False
    texts: dict[str, LongText] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _known_keys(self) -> "SeedData":
        unknown = sorted(set(self.groups) - set(GROUPS))
        if unknown:
            raise ValueError(f"unbekannte Gruppen {unknown}; erlaubt: {sorted(GROUPS)}")
        for key, p in self.places.items():
            if key not in PLACES and not p.name:
                raise ValueError(f"neuer Ort {key!r} braucht einen Namen")
        unknown = sorted(set(self.texts) - set(TEXT_KEYS))
        if unknown:
            raise ValueError(f"unbekannte Textbausteine {unknown}; erlaubt: {sorted(TEXT_KEYS)}")
        long = sorted(k for k, v in self.texts.items() if k not in PAGE_TEXTS and len(v) > MESSAGE_MAX)
        if long:
            raise ValueError(f"Textbausteine {long} länger als {MESSAGE_MAX} Zeichen")
        places = set(PLACES) | set(self.places)
        seen: set[str] = set()
        for i, c in enumerate(self.competitions):
            bad = sorted(set(c.groups) - set(GROUPS))
            if bad:
                raise ValueError(f"competitions[{i}] ({c.title}): unbekannte Gruppen {bad}")
            if c.place and c.place not in places:
                raise ValueError(f"competitions[{i}] ({c.title}): unbekannter Ort {c.place!r}")
            if c.slug() in seen:
                raise ValueError(f"competitions[{i}] ({c.title}): doppelt (gleicher Titel und Tag oder key)")
            seen.add(c.slug())
        return self


def _where(loc: tuple) -> str:
    return ".".join(str(x) for x in loc) or "(Wurzel)"


def parse(raw: str, source: str = "Seed-Daten") -> SeedData:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        raise SeedDataError(f"{source}: kein gültiges JSON (Zeile {e.lineno}, Spalte {e.colno}): {e.msg}") from None
    try:
        return SeedData.model_validate(data)
    except ValidationError as e:
        lines = [f"  {_where(err['loc'])}: {err['msg']}" for err in e.errors()]
        head = f"{source}: passt nicht zum Format (docs/betrieb/testdaten.md)"
        raise SeedDataError("\n".join([head, *lines])) from None


def load(path: str | os.PathLike) -> SeedData:
    p = Path(path)
    try:
        raw = p.read_text(encoding="utf-8")
    except OSError as e:
        raise SeedDataError(f"{p}: nicht lesbar ({e.strerror})") from None
    return parse(raw, str(p))


def from_env() -> SeedData | None:
    path = os.environ.get("CF_SEED_DATA", "").strip()
    return load(path) if path else None
