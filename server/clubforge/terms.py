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

    @property
    def compound(self) -> str:
        """Vorderglied von Zusammensetzungen: „Rudel“ in „Rudel-Admin“, „Gruppen“ in „Gruppen-Admin“."""
        if self.compound_override:
            return self.compound_override
        return self.other if self.gender == "f" and self.other != self.one and self.other.endswith("n") else self.one

    def _det(self, kind: str) -> dict[str, str]:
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
        return f"in der {self.one}" if self.gender == "f" else f"im {self.one}"

    @property
    def into(self) -> str:
        return f"ins {self.one}" if self.gender == "n" else f"in {_ARTICLES['the'][self.gender][3]} {self.one}"


def cap(s: str) -> str:
    return s[:1].upper() + s[1:]


def fmt(template: str, g: Group) -> str:
    """Platzhalter einsetzen: `{one}`, `{other}`, `{compound}`, `{in}`, `{into}`, `{the.dat}` …; `{^…}` groß."""
    def sub(m: re.Match[str]) -> str:
        path = m.group(2)
        head, _, tail = path.partition(".")
        v = getattr(g, "in_" if head == "in" else head, None) if head not in ("one", "other") else getattr(g, head)
        if tail and isinstance(v, dict):
            v = v.get(tail)
        return (cap(v) if m.group(1) else v) if isinstance(v, str) else m.group(0)
    return re.sub(r"\{(\^?)([a-z]+(?:\.[a-z]+)?)\}", sub, template)
