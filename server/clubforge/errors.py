"""Fehler nach RFC 9457 mit stabilen Codes (SPEC.md § 7.1)."""

from fastapi import Request
from fastapi.responses import JSONResponse


class Problem(Exception):
    def __init__(self, status: int, code: str, detail: str = "", **extra: object) -> None:
        super().__init__(detail or code)
        self.status = status
        self.code = code
        self.detail = detail
        self.extra = extra

    def body(self) -> dict:
        return {"type": f"about:blank#{self.code}", "title": self.code, "status": self.status,
                "code": self.code, "detail": self.detail, **self.extra}


def readable(errors: list[dict]) -> str:
    """Meldung für Menschen aus Pydantic-Fehlern: eigene Prüftexte der Validatoren (deutsch) übernehmen, Typfehler und
    fehlende Felder nicht roh zeigen (die App zeigt `detail` an, SPEC.md § 7.1)."""
    own = [x["msg"].removeprefix("Value error, ") for x in errors if x.get("type") == "value_error"]
    return " ".join(dict.fromkeys(own)) or "Eine Angabe fehlt oder passt nicht. Bitte prüfe die Eingaben."


async def problem_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, Problem)
    return JSONResponse(exc.body(), status_code=exc.status, media_type="application/problem+json")
