"""Fehler nach RFC 9457 mit stabilen Codes (SPEC.md § 7.1)."""

import json
from contextvars import ContextVar, Token
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

from .i18n import fill, request_locale, t
from .terms import fmt

# Sprache der laufenden Anfrage. Ohne Middleware (Worker, direkter Aufruf) bleibt sie leer: dann Deutsch.
_locale: ContextVar[str | None] = ContextVar("cf_request_locale", default=None)
_READABLE = "Eine Angabe fehlt oder passt nicht. Bitte prüfe die Eingaben."


def push_locale(locale: str | None) -> Token:
    return _locale.set(locale)


def reset_locale(token: Token) -> None:
    _locale.reset(token)


def current_locale() -> str | None:
    return _locale.get()


def say(key: str, german: str, **vars: object) -> str:
    """Satz in der Sprache der Anfrage. `german` ist der bisherige Wortlaut und der Ersatz, wenn der Schlüssel fehlt."""
    return t(current_locale(), key, german, **vars)


def say_group(key: str, german: str, **vars: object) -> str:
    """Wie `say`, dazu der Gruppenbegriff des Vereins in der Sprache der Anfrage (`{one}`, `{^the.nom}`, `{this.dat}`,
    `{compound}` …, siehe `terms.fmt`). Erst die Begriffe, dann die Werte: Namen gelten so nie als Platzhalter."""
    from . import club_config  # club_config importiert errors

    loc = current_locale()
    group = club_config.term("group", club_config.cached(), locale="en" if loc == "en" else "de")
    return fill(fmt(t(loc, key, german), group), **vars)


def _phrases() -> dict[str, str]:
    """Englische Sätze, Schlüssel ist der deutsche Wortlaut. Unabhängig von `t`: die Schlüssel enthalten Punkte."""
    path = Path(__file__).parent / "locales" / "en" / "problems.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    return {k: v for k, v in data.items() if isinstance(v, str)}


_PHRASES = _phrases()


def phrase(detail: str, locale: str | None = None) -> str:
    """Festen deutschen Satz ins Englische holen, wenn die Anfrage englisch ist. Sonst unverändert."""
    loc = current_locale() if locale is None else locale
    if loc == "en":
        return _PHRASES.get(detail, detail)
    return detail


class Problem(Exception):
    logged: "Problem | None" = None  # was `command_log` statt der Antwort behält, wenn sie dort zu viel verriete

    def __init__(self, status: int, code: str, detail: str = "", **extra: object) -> None:
        super().__init__(detail or code)
        self.status = status
        self.code = code
        self.detail = detail
        self.extra = extra

    def body(self) -> dict:
        detail = phrase(self.detail)
        return {"type": f"about:blank#{self.code}", "title": self.code, "status": self.status,
                "code": self.code, "detail": detail, **self.extra}


# Statt des Formats von FastAPI, das nie ankommt (`_invalid_input` in main.py und integrations.py)
_TEXT = {"type": "string"}
INVALID = {"description": "Eingabe ungültig; `issues` nennt, wo möglich, die Stellen", "content": {
    "application/problem+json": {"schema": {
        "title": "Problem", "type": "object", "required": ["type", "title", "status", "code", "detail"],
        "properties": {
            "type": _TEXT, "title": _TEXT, "status": {"type": "integer"}, "code": _TEXT, "detail": _TEXT,
            "issues": {"type": "array", "items": {"type": "object", "required": ["path", "message"],
                                                  "properties": {"path": _TEXT, "message": _TEXT}}}}}}}}


def readable(errors: list[dict], locale: str | None = None) -> str:
    """Meldung für Menschen aus Pydantic-Fehlern: eigene Prüftexte der Validatoren übernehmen, Typfehler und
    fehlende Felder nicht roh zeigen (die App zeigt `detail` an, SPEC.md § 7.1). Ohne Sprache bleibt der deutsche
    Satz."""
    loc = current_locale() if locale is None else locale
    own = [x["msg"].removeprefix("Value error, ") for x in errors if x.get("type") == "value_error"]
    own = list(dict.fromkeys(own))
    if own:
        if loc == "en":
            own = [_PHRASES.get(m, m) for m in own]
        return " ".join(own)
    return t(loc, "errors.readable", _READABLE)


_KINDS = {
    "missing": "Dieses Feld ist Pflicht", "extra_forbidden": "Dieses Feld gibt es nicht",
    "json_invalid": "Kein gültiges JSON", "literal_error": "Der Wert steht nicht zur Auswahl",
    "string_type": "Hier fehlt ein Text", "list_type": "Hier fehlt eine Liste",
    **dict.fromkeys(("string_too_short", "string_too_long"), "Der Text ist zu kurz oder zu lang"),
    **dict.fromkeys(("too_short", "too_long"), "Die Liste hat zu wenige oder zu viele Einträge"),
    **dict.fromkeys(("dict_type", "model_type", "model_attributes_type"), "Hier fehlt ein Objekt"),
    **dict.fromkeys(("int_type", "int_parsing", "int_from_float"), "Hier fehlt eine ganze Zahl"),
    **dict.fromkeys(("greater_than", "greater_than_equal", "less_than", "less_than_equal"),
                    "Die Zahl liegt außerhalb des erlaubten Bereichs"),
    **dict.fromkeys(("string_pattern_mismatch", "uuid_parsing", "uuid_type", "datetime_type", "datetime_parsing",
                     "datetime_from_date_parsing", "datetime_object_invalid"),
                    "Der Text hat nicht das verlangte Format"),
}


def issues(errors: list[dict], skip: int = 0) -> list[dict]:
    """Pydantic-Fehler wie `issues` eines Datensatzes: Stelle als Pfad und ein fester Satz. `skip` lässt Teile des
    Pfads weg, die nur FastAPI kennt (`body`, `query`)."""
    out = []
    for x in errors[:20]:
        kind = x.get("type", "")
        # der Name kommt aus der Eingabe, deshalb nur gekürzt zurückgeben; bei kaputtem JSON steht dort nur die Stelle
        at = [] if kind == "json_invalid" else [str(p)[:60] for p in x["loc"][skip:]]
        text = x["msg"].removeprefix("Value error, ") if kind == "value_error" else \
            _KINDS.get(kind, "Der Wert passt nicht")
        out.append({"path": "".join(f"/{p}" for p in at), "message": phrase(text)})
    return out


class RateLimited(Problem):
    """429 mit `Retry-After` in Sekunden"""

    def __init__(self, code: str, detail: str, retry_after: int = 60) -> None:
        super().__init__(429, code, detail)
        self.retry_after = retry_after


async def problem_handler(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, Problem)
    token = push_locale(request_locale(request))
    try:
        return JSONResponse(exc.body(), status_code=exc.status, media_type="application/problem+json")
    finally:
        reset_locale(token)
