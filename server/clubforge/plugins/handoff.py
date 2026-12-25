"""Seite im System-Browser für Handys und Desktop-App (Entwurf § 7.3): `GET /plugins/open`.

Apps betten fremden Code nicht ein. Sie öffnen diese Seite mit einem Einmal-Code oder, bei `identity: none`, mit
einem Zugang ohne Person im Fragment, das kein Server zu sehen bekommt. Das Skript kommt aus
`apps/mobile/src/plugins/open`, gebaut im Dockerfile. Fest und ohne Eingaben: Name, Farben und Begriffe holt es selbst.

Die Seite trägt die Adresse des Vereins. Ihre Richtlinie erlaubt deshalb nur dieses eine Skript, nicht `'self'`:
Darunter liegen auch die Dateien der Pakete."""

from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, Request, Response

from ..config import settings
from .headers import TEMPLATE, etag

HERE = Path(__file__).parent
router = APIRouter(tags=["plugins"], include_in_schema=False)


def page_headers(app_origin: str) -> dict[str, str]:
    script = f"{app_origin}/plugins/open.js"
    return {
        "Content-Security-Policy": "; ".join([
            "default-src 'none'", f"script-src {script}", "style-src 'unsafe-inline'", "connect-src 'self'",
            f"frame-src {app_origin}/plugins/", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"]),
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "X-Robots-Tag": "none",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": TEMPLATE["package"]["Permissions-Policy"],
    }


@lru_cache
def _read(name: str) -> bytes | None:
    path = HERE / name
    return path.read_bytes() if path.is_file() else None


def _send(name: str, mime: str, request: Request) -> Response:
    headers = page_headers(settings.public_url.rstrip("/"))
    content = _read(name)
    if content is None:  # Server ohne Web-Build, etwa das Test-Image
        return Response("Nicht gefunden", 404, headers, "text/plain; charset=utf-8")
    headers["ETag"] = etag(content, headers)
    if request.headers.get("if-none-match", "").removeprefix("W/") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return Response(content, headers=headers, media_type=mime)


@router.api_route("/plugins/open", methods=["GET", "HEAD"])
def page(request: Request) -> Response:
    return _send("open.html", "text/html; charset=utf-8", request)


@router.api_route("/plugins/open.js", methods=["GET", "HEAD"])
def script(request: Request) -> Response:
    return _send("open.js", "text/javascript; charset=utf-8", request)
