"""Kataloge für Mails, Glocke, Push und Problem-Texte. Standard ist Deutsch.

`t` lässt einen fehlenden Schlüssel auf `fallback` fallen (der bisherige deutsche Satz), damit Aufrufer umgestellt
werden können, ohne die Tests zu ändern. Platzhalter sind `{name}` ohne Punkt.
"""

import json
import re
from pathlib import Path

from fastapi import Request
from sqlalchemy import Connection, text

_DIR = Path(__file__).parent / "locales"
_CATALOGS: dict[str, dict] = {}
_VAR = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")


def _load() -> None:
    for loc in ("de", "en"):
        tree: dict = {}
        folder = _DIR / loc
        if folder.is_dir():
            for path in sorted(folder.glob("*.json")):
                tree[path.stem] = json.loads(path.read_text(encoding="utf-8"))
        _CATALOGS[loc] = tree


def reload() -> None:
    """Tests legen Dateien nach dem Import an."""
    _CATALOGS.clear()
    _load()


_load()


def pick(tag: str | None, default: str = "de") -> str:
    """Bevorzugte bekannte Sprache aus Accept-Language: nach `q` (ohne Angabe 1), bei Gleichstand die Reihenfolge.
    `*` und `q=0` zählen nicht, sonst `default`."""
    if not tag:
        return default
    ranked: list[tuple[float, int, str]] = []
    for i, part in enumerate(tag.split(",")):
        token, *params = (x.strip() for x in part.split(";"))
        q = 1.0
        for param in params:
            if param.lower().startswith("q="):
                try:
                    q = float(param[2:])
                except ValueError:
                    q = 0.0
        lang = token.lower()[:2]
        if q > 0 and lang in ("de", "en"):
            ranked.append((-q, i, lang))
    return min(ranked)[2] if ranked else default


def member_locale(conn: Connection, member_id) -> str:
    """Festlegung der Person. NULL oder fehlende Zeile: Deutsch. Die App legt Englisch nach dem ersten Sync selbst fest,
    wenn sie englisch läuft (`locale-sync.tsx`); Deutsch bleibt ohne Eintrag."""
    row = conn.execute(text("SELECT locale FROM member_setting WHERE member_id = :m"), {"m": member_id}).first()
    if row and row[0] in ("de", "en"):
        return row[0]
    return "de"


def request_locale(request: Request) -> str:
    return pick(request.headers.get("accept-language"))


def _dig(root: dict | None, parts: list[str]):
    cur = root
    for part in parts:
        if not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur


def template(locale: str, key: str) -> str:
    """Vorlage mit ihren Platzhaltern (`forget_name` sucht damit eingesetzte Namen)."""
    found = _dig(_CATALOGS.get(locale), key.split("."))
    if not isinstance(found, str):
        raise KeyError(key)
    return found


def _fill(template: str, vars: dict) -> str:
    def sub(m: re.Match[str]) -> str:
        name = m.group(1)
        if name in vars and vars[name] is not None:
            return str(vars[name])
        return m.group(0)

    return _VAR.sub(sub, template)


def fill(template: str, **vars: object) -> str:
    """Platzhalter ohne Nachschlagen einsetzen (für Vorlagen, die schon andere Platzhalter aufgelöst haben)."""
    return _fill(template, vars)


def _render(node, vars: dict, key: str) -> str:
    if isinstance(node, str):
        return _fill(node, vars)
    plural = isinstance(node, dict) and set(node) <= {"one", "other"}
    if plural and isinstance(node.get("one"), str) and isinstance(node.get("other"), str):
        count = vars.get("count")
        return _fill(node["one"] if count == 1 else node["other"], vars)
    return key


def t(locale: str | None, key: str, fallback: str | None = None, **vars) -> str:
    loc = locale if locale in ("de", "en") else "de"
    found = _dig(_CATALOGS.get(loc), key.split("."))
    if found is None:
        if fallback is not None:
            return _fill(fallback, vars)
        other = "en" if loc == "de" else "de"
        found = _dig(_CATALOGS.get(other), key.split("."))
        if found is None:
            return key
    return _render(found, vars, key)
