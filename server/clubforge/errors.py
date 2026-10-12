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


async def problem_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, Problem)
    return JSONResponse(exc.body(), status_code=exc.status, media_type="application/problem+json")
