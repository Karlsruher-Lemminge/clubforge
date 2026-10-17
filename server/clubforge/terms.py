"""Begriffe des Vereins in Sätzen („Gruppe“, „Team“ …); Spiegel von packages/core/src/terms.ts (gleiche Regeln).

Einzahl, Mehrzahl und Geschlecht (`n`, `f`, `m`) kommen aus der Konfiguration (`CLUB_GROUP_*`, Manifest `terms.de`);
Artikel und Fälle bildet `Group`. Texte mit Platzhaltern (`{the.dat}`, `{one}`, `{compound}` …) setzt `fmt` ein.
"""

import re
from dataclasses import dataclass

_ARTICLES = {
    "the": {"m": ("der", "des", "dem", "den"), "f": ("die", "der", "der", "die"), "n": ("das", "des", "dem", "das")},
    "a": {"m": ("ein", "eines", "einem", "einen"), "f": ("eine", "einer", "einer", "eine"),
          "n": ("ein", "eines", "einem", "ein")},
    "this": {"m": ("dieser", "dieses", "diesem", "diesen"), "f": ("diese", "dieser", "dieser", "diese"),
             "n": ("dieses", "dieses", "diesem", "dieses")},
    "none": {"m": ("kein", "keines", "keinem", "keinen"), "f": ("keine", "keiner", "keiner", "keine"),
             "n": ("kein", "keines", "keinem", "kein")},
}
_CASES = ("nom", "gen", "dat", "acc")
_NEW = {"m": "Neuer", "f": "Neue", "n": "Neues"}


def _genitive(noun: str, gender: str) -> str:
    if gender == "f":
        return noun
    return noun + ("es" if re.search(r"[sßxz]$", noun, re.I) else "s")


@dataclass(frozen=True)
class Group:
    one: str = "Gruppe"
    other: str = "Gruppen"
    gender: str = "f"
    compound_override: str = ""
    locale: str = "de"

    @property
    def compound(self) -> str:
        """Vorderglied von Zusammensetzungen: „Rudel“ in „Rudel-Admin“, „Gruppen“ in „Gruppen-Admin“.

        Englisch hat keine Fälle: das Vorderglied ist die Einzahl, außer ein Verein setzt es selbst.
        """
        if self.locale == "en":
            return self.compound_override or self.one
        if self.compound_override:
            return self.compound_override
        return self.other if self.gender == "f" and self.other != self.one and self.other.endswith("n") else self.one

    def _en_article(self, kind: str) -> str:
        if kind == "a":
            return "an" if self.one[:1].lower() in "aeiou" else "a"
        return {"the": "the", "this": "this", "none": "no"}[kind]

    def _det(self, kind: str) -> dict[str, str]:
        if self.locale == "en":
            phrase = f"{self._en_article(kind)} {self.one}"
            return {c: phrase for c in _CASES}
        forms = _ARTICLES[kind][self.gender]
        return {
            c: f"{a} {_genitive(self.one, self.gender) if c == 'gen' else self.one}"
            for c, a in zip(_CASES, forms, strict=True)
        }

    @property
    def the(self) -> dict[str, str]:
        return self._det("the")

    @property
    def a(self) -> dict[str, str]:
        return self._det("a")

    @property
    def this(self) -> dict[str, str]:
        return self._det("this")

    @property
    def none(self) -> dict[str, str]:
        return self._det("none")

    @property
    def in_(self) -> str:
        if self.locale == "en":
            return f"in the {self.one}"
        return f"in der {self.one}" if self.gender == "f" else f"im {self.one}"

    @property
    def into(self) -> str:
        if self.locale == "en":
            return f"into the {self.one}"
        return f"ins {self.one}" if self.gender == "n" else f"in {_ARTICLES['the'][self.gender][3]} {self.one}"

    @property
    def to(self) -> str:
        """„zum Termin“, „zur Gruppe“; englisch „to the event“."""
        if self.locale == "en":
            return f"to the {self.one}"
        return f"zur {self.one}" if self.gender == "f" else f"zum {self.one}"

    @property
    def new(self) -> str:
        """„Neuer Termin“, „Neue Gruppe“, „Neues Thema“; englisch „New event“."""
        if self.locale == "en":
            return f"New {self.one}"
        return f"{_NEW[self.gender]} {self.one}"


# Neutrale Standardwerte der übrigen Begriffe; „Gruppe“ kommt aus CLUB_GROUP_* (config.Club), sonst ebenfalls neutral
DEFAULT_TERMS = {
    "department": ("Abteilung", "Abteilungen", "f"),
    "member": ("Mitglied", "Mitglieder", "n"),
    "event": ("Termin", "Termine", "m"),
    "channel": ("Kanal", "Kanäle", "m"),
    "topic": ("Thema", "Themen", "n"),
}

DEFAULT_TERMS_EN = {
    "department": ("department", "departments", "n"),
    "member": ("member", "members", "n"),
    "event": ("event", "events", "n"),
    "channel": ("channel", "channels", "n"),
    "topic": ("topic", "topics", "n"),
}


def cap(s: str) -> str:
    return s[:1].upper() + s[1:]


def fmt(template: str, g: Group, terms: dict[str, Group] | None = None) -> str:
    """Platzhalter einsetzen: `{one}`, `{other}`, `{compound}`, `{in}`, `{into}`, `{the.dat}` …; `{^…}` groß. Die
    übrigen Begriffe stehen mit Schlüssel davor (`{event.new}`, `{^event.the.nom}`) und kommen aus `terms`, sonst aus
    dem Standard. Spiegel von `fmtTerms` (packages/core/src/terms.ts)."""
    def sub(m: re.Match[str]) -> str:
        parts = m.group(2).split(".")
        t = g
        if len(parts) > 1 and (parts[0] in DEFAULT_TERMS or parts[0] == "group"):
            key = parts.pop(0)
            defaults = DEFAULT_TERMS_EN if g.locale == "en" else DEFAULT_TERMS
            t = (terms or {}).get(key) or (g if key == "group" else Group(*defaults[key], "", g.locale))
        if len(parts) > 2:
            return m.group(0)
        head, tail = parts[0], parts[1] if len(parts) > 1 else ""
        v = getattr(t, "in_" if head == "in" else head, None) if head not in ("one", "other") else getattr(t, head)
        if tail:
            v = v.get(tail) if isinstance(v, dict) else None
        return (cap(v) if m.group(1) else v) if isinstance(v, str) else m.group(0)
    return re.sub(r"\{(\^?)([a-z]+(?:\.[a-z]+){0,2})\}", sub, template)
