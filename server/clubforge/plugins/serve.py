"""Dateien der Plugin-Pakete ausliefern: `GET /plugins/<id>/<fassung>/<pfad>` (Schnittstellen § 4).

Ohne Anmeldung: Ein Rahmen ohne Ursprung schickt keine, und der Inhalt ist nicht geheim. Die Kopfzeilen kommen **nur**
aus `package_headers`, auch bei 404: Sonst liefe unter dieser Adresse eine Antwort ohne Sandbox. Die Richtlinie hängt an
der Zustimmung des Admins; das ETag umfasst sie deshalb, und ein entzogener Host kommt beim nächsten Aufruf an.

Nur für den Rahmen: Als eigene Seite geöffnet, trüge das Paket die Adresse des Vereins, etwa für eine nachgebaute
Anmeldung. Browser ohne `Sec-Fetch-Dest` bekommen die Datei; dort hält allein die Sandbox der Antwort."""

from urllib.parse import urlsplit

from fastapi import APIRouter, Request, Response
from sqlalchemy import Connection, text

from ..config import settings
from ..db import tx
from . import registry
from .headers import _HOST, _ID, _VERSION, etag, own_hosts, package_headers
from .registry import Plugin

VARY = {"Vary": "Sec-Fetch-Dest"}
router = APIRouter(tags=["plugins"], include_in_schema=False)


def _origins() -> tuple[str, str]:
    """Aus der Konfiguration, nie aus `Host` der Anfrage: Der bestimmte sonst die Richtlinie."""
    return settings.public_url.rstrip("/"), settings.sync_url.rstrip("/")


def _hosts(p: Plugin, declared: list[str], proxied: bool) -> set[str]:
    """Erlaubte fremde Hosts: erteilt, im aktiven **und** im Manifest der ausgelieferten Fassung, dazu der eigene
    Dienst. Eigene Hosts fallen weg; `approve` weist sie ab, aber die Adresse der App kann sich später ändern."""
    hosts = set(p.connect_hosts) & set(declared)
    if p.service_url and not proxied:
        u = urlsplit(p.service_url)
        if u.scheme == "https" and u.port in (None, 443):
            hosts.add(u.hostname or "")
    return {h for h in hosts if _HOST.fullmatch(h)} - own_hosts(*_origins())


def _find(conn: Connection, slug: str, version: str, path: str) -> tuple[bytes, dict[str, str]] | None:
    p = registry.load(conn, slug)
    f = conn.execute(text("SELECT content, mime, connect_hosts, proxied FROM cf_plugin_file(:s, :v, :p)"),
                     {"s": slug, "v": version, "p": path}).one_or_none() if p else None
    if p is None or f is None:
        return None
    headers = package_headers(*_origins(), slug, version, own_service=f.proxied,
                              connect_hosts=_hosts(p, f.connect_hosts, f.proxied))
    content = bytes(f.content)
    headers["Content-Type"] = f.mime
    return content, {**headers, "ETag": etag(content, headers)}


@router.api_route("/plugins/{path:path}", methods=["GET", "HEAD"])
def package_file(path: str, request: Request) -> Response:
    slug, _, rest = path.partition("/")
    version, _, file = rest.partition("/")
    known = _ID.fullmatch(slug) and _VERSION.fullmatch(version)
    found = None
    if known and file and request.headers.get("sec-fetch-dest") != "document":
        with tx() as conn:
            found = _find(conn, slug, version, file)
    if found is None:
        # Platzhalter statt der Eingabe: In der Richtlinie steht nur, was `package_headers` annimmt
        headers = package_headers(*_origins(), *((slug, version) if known else ("unbekannt", "0.0.0")))
        return Response("Nicht gefunden", 404, {**headers, **VARY}, "text/plain; charset=utf-8")
    content, headers = found[0], {**found[1], **VARY}
    sent = {t.strip().removeprefix("W/") for t in request.headers.get("if-none-match", "").split(",")}
    if headers["ETag"] in sent:
        return Response(status_code=304, headers={k: v for k, v in headers.items() if k != "Content-Type"})
    return Response(content, headers=headers)
