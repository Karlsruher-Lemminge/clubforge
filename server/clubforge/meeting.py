"""Videotreffen am Termin (F-EVT-19): Link, dazu wahlweise Telefonnummer, Meeting-ID und PIN oder Kenncode.

- Gespeichert als JSON an `event.meeting`, abweichend am Einzeltermin `occurrence.meeting_override` (NULL: wie die
  Serie, `{}`: dieses Mal keins). Den Dienst nennt nie die Datenbank, er folgt aus dem Host des Links.
- Vor 0.8.7 stand der Link im Freitext „Ort“ und steht dort bei alten Apps weiter. `split` erkennt bekannte Dienste
  dort, ohne die Daten anzufassen; unbekannte Links bleiben ein Ort.
- Der Link ist der Zugang zum Treffen. Er geht an Personen, die den Termin sehen (Sync, Kalender-Abo, eigener
  API-Schlüssel), nicht auf Bildschirme und in den gemeinsamen Google-Kalender nur, wenn der Admin es einschaltet.
- Gegenstück in der App: `packages/core/src/meeting.ts` (gleiche Hosts, gleiche Grenzen).
"""

import json
import re
from typing import Annotated, Any, NamedTuple
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator

SERVICES = {
    "Google Meet": ("meet.google.com",), "Microsoft Teams": ("teams.microsoft.com", "teams.live.com"),
    "Zoom": ("zoom.us", "zoom.com"), "Jitsi": ("meet.jit.si",), "Webex": ("webex.com",)}
BARE = re.compile(r"^[a-z0-9-]+(\.[a-z0-9-]+)+/\S+$", re.I)

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60,
                                         pattern=r"^[^\x00-\x1f\x7f]+$")]


class Meeting(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]
    phone: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^\+?[0-9][0-9 ()/-]{4,28}$")] | None = None
    id: Short | None = None
    pin: Short | None = None

    @field_validator("url")
    @classmethod
    def _url(cls, v: str) -> str:
        if not valid_url(v):
            raise ValueError("Das ist kein gültiger Link für ein Videotreffen (https://…)")
        return v


class Place(NamedTuple):
    meeting: dict | None
    location: str | None  # ohne den Link


def valid_url(v: str) -> bool:
    """Nur https, ohne Zugangsdaten vor dem Host und ohne Zeichen, die in einer Adresse nichts zu suchen haben"""
    if re.search(r"[\s<>\"\\\x00-\x1f\x7f]", v):
        return False
    try:
        u = urlsplit(v)
        return u.scheme == "https" and bool(u.hostname) and "." in (u.hostname or "") and "@" not in u.netloc
    except ValueError:
        return False


def service(url: str) -> str | None:
    host = (urlsplit(url).hostname or "").lower()
    return next((n for n, hosts in SERVICES.items() if any(host == h or host.endswith("." + h) for h in hosts)), None)


def split(meeting: dict | None, location: str | None) -> Place:
    """Treffen und Ort eines Termins; ein Link eines bekannten Dienstes im Feld „Ort“ zählt als Treffen"""
    loc = (location or "").strip() or None
    url = loc and (loc if loc.lower().startswith("https://") else f"https://{loc}" if BARE.match(loc) else None)
    linked = {"url": url} if url and valid_url(url) and service(url) else None
    own = linked if meeting is None else meeting or None  # `{}`: dieses Mal keins
    return Place(own, None if linked else loc)


def label(meeting: dict | None, location: str | None) -> str | None:
    """Ort für Mitteilungen und Bildschirme: nie der Link, statt seiner der Dienst"""
    p = split(meeting, location)
    return p.location or (service(p.meeting["url"]) or "Video" if p.meeting else None)


def to_db(m: Meeting | None) -> str | None:
    return json.dumps(m.model_dump(exclude_none=True)) if m else None


def lines(m: dict[str, Any]) -> list[str]:
    """Zeilen für die Beschreibung im Kalender"""
    dial = [m["phone"]] if m.get("phone") else []
    dial += [f"ID {m['id']}"] if m.get("id") else []
    dial += [f"PIN {m['pin']}"] if m.get("pin") else []
    return [f"{service(m['url']) or 'Video'}: {m['url']}", *([", ".join(dial)] if dial else [])]
