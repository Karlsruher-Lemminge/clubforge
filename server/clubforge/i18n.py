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
    """Erstes `en…` oder `de…` aus Accept-Language. `*` wird übersprungen, sonst `default`."""
    if not tag:
        return default
    for part in tag.split(","):
        token = part.split(";", 1)[0].strip().lower()
        if not token or token == "*":
            continue
        if token.startswith("en"):
            return "en"
        if token.startswith("de"):
            return "de"
    return default


def member_locale(conn: Connection, member_id) -> str:
    """Festlegung der Person. NULL oder fehlende Zeile: Deutsch (die App folgt bis dahin dem Gerät)."""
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


def _fill(template: str, vars: dict) -> str:
    def sub(m: re.Match[str]) -> str:
        name = m.group(1)
        if name in vars and vars[name] is not None:
            return str(vars[name])
        return m.group(0)

    return _VAR.sub(sub, template)


def _render(node, vars: dict, key: str) -> str:
    if isinstance(node, str):
        return _fill(node, vars)
    if isinstance(node, dict) and isinstance(node.get("one"), str) and isinstance(node.get("other"), str) and set(node) <= {"one", "other"}:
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
