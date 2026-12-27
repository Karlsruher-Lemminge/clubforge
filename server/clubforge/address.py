"""Postanschrift im Profil (F-MEM-03, F-MEM-05 AK4): eine Form für die Eingabe in der App und die Mitgliederquelle."""

import re

LIMITS = {"street": 128, "zip": 20, "city": 100, "country": 60}
REQUIRED = ("street", "zip", "city")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def clean(raw: dict) -> dict[str, str] | None:
    """Getrimmte Anschrift ohne leere Teile. None, wenn ein Pflichtteil fehlt oder ein Teil nicht passt: Eine halbe
    Anschrift nützt niemandem."""
    out = {}
    for key, limit in LIMITS.items():
        v = raw.get(key)
        if v is None:
            continue
        if not isinstance(v, str) or len(v.strip()) > limit or CONTROL.search(v.strip()):
            return None
        if v.strip():
            out[key] = v.strip()
    return out if all(k in out for k in REQUIRED) else None
