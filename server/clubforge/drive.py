"""Google Drive als Ablage (Modul `drive`, standardmäßig aus): Konto verbinden, Ordner wählen, PDFs ablegen.

- Der Worker ruft hier nur `Drive.put` und `Drive.access`. Mehr muss eine andere Ablage nicht können; Dokumente und
  Plugins wissen nichts von Google.
- clubforge ändert nur Dateien, die es selbst angelegt hat (`appProperties.clubforge`), und vergibt nie Freigaben: Wer
  etwas öffnen kann, bestimmt der Ordner.
- Verlangt wird die Berechtigung `drive`, weil ein Admin einen beliebigen bestehenden Ordner wählt. Mit einer
  OAuth-App nur für die eigene Organisation braucht das keine Prüfung durch Google (docs/betrieb/google-drive.md).
- Was das Konto sieht, bestimmt der Verein über die Ablagen, in die er es einträgt.
"""

import json
import logging
import re
import secrets
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Connection, text

from . import audit, google_account
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem
from .google_account import ConnectIn, Refused
from .plugins import registry

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")

API, UPLOAD = "https://www.googleapis.com/drive/v3", "https://www.googleapis.com/upload/drive/v3/files"
SCOPE = "https://www.googleapis.com/auth/drive"
FOLDER = "application/vnd.google-apps.folder"
FIELDS = "id,name,mimeType,trashed,driveId,parents,webViewLink,capabilities(canAddChildren,canTrashChildren)"
ALL = {"supportsAllDrives": "true"}
LISTED = {**ALL, "includeItemsFromAllDrives": "true"}
MAX_LISTED = 500  # Ordner je Ebene, Freigaben je Ordner

MESSAGES = {"drive_disconnected": "Die Verbindung zu Google gilt nicht mehr. Bitte das Konto neu verbinden.",
            "drive_refused": "Google hat die Anfrage abgelehnt. Der Grund steht unter „Verbindung“.",
            "drive_folder": "Diesen Ordner gibt es nicht, oder das verbundene Konto hat dort keinen Zugang"}


def http() -> httpx.Client:
    return httpx.Client(timeout=30, trust_env=False, follow_redirects=False)


link = google_account.GoogleAccount("drive", "Google Drive", SCOPE, "/admin/drive", lambda: http())


@dataclass(frozen=True)
class Stored:
    file_id: str
    url: str


def _quoted(v: str) -> str:
    return "'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'"


class Drive:
    """Ablage mit dem Konto des Vereins, für die Dauer einer HTTP-Verbindung"""

    def __init__(self, h: httpx.Client, account: Any) -> None:
        self.h, self.a = h, account

    def _call(self, method: str, url: str, **kw: Any) -> httpx.Response:
        r = link.call(self.h, self.a, method, url, **kw)
        if r.status_code >= 500 or r.status_code == 429:
            r.raise_for_status()  # vorübergehend: später noch einmal
        return r

    def _json(self, method: str, url: str, **kw: Any) -> dict:
        r = self._call(method, url, **kw)
        if r.status_code == 404:
            raise Refused("drive_folder", "Google: Ordner oder Datei nicht gefunden")
        if r.status_code != 200:
            raise Refused("drive_refused", google_account.reason(r))
        return r.json()

    def _pages(self, url: str, key: str, params: dict) -> list[dict]:
        out: list[dict] = []
        token = None
        while len(out) < MAX_LISTED:
            d = self._json("GET", url, params={**params, **({"pageToken": token} if token else {})})
            out += d.get(key, [])
            token = d.get("nextPageToken")
            if not token:
                break
        return out[:MAX_LISTED]

    # ---------------------------------------------------------------- Ordner

    def drives(self) -> list[dict]:
        return self._pages(f"{API}/drives", "drives", {"pageSize": "100", "fields": "nextPageToken,drives(id,name)"})

    def folders(self, parent: str) -> list[dict]:
        return self._pages(f"{API}/files", "files", {
            **LISTED, "q": f"{_quoted(parent)} in parents and mimeType = '{FOLDER}' and trashed = false",
            "pageSize": "200", "orderBy": "name", "fields": f"nextPageToken,files({FIELDS})"})

    def folder(self, folder_id: str) -> dict:
        f = self._json("GET", f"{API}/files/{folder_id}", params={**ALL, "fields": FIELDS})
        if f.get("mimeType") != FOLDER or f.get("trashed"):
            raise Refused("drive_folder", "Der gewählte Ordner ist gelöscht oder kein Ordner")
        return f

    def _inside(self, parent: str, names: list[str]) -> str:
        """Unterordner der Reihe nach finden oder anlegen"""
        for name in names:
            found = self._json("GET", f"{API}/files", params={
                **LISTED, "q": f"{_quoted(parent)} in parents and mimeType = '{FOLDER}' and trashed = false "
                               f"and name = {_quoted(name)}", "pageSize": "1", "fields": "files(id)"})["files"]
            parent = found[0]["id"] if found else self._json(
                "POST", f"{API}/files", params={**ALL, "fields": "id"},
                json={"name": name, "mimeType": FOLDER, "parents": [parent]})["id"]
        return parent

    def access(self, folder_id: str) -> dict | None:
        """Wer den Ordner öffnen kann, ohne Adressen; None, wenn das Konto es nicht lesen darf"""
        try:
            rows = self._pages(f"{API}/files/{folder_id}/permissions", "permissions", {
                **ALL, "pageSize": "100", "fields": "nextPageToken,permissions(type,displayName,domain,deleted)"})
        except Refused as e:
            if e.code == "drive_disconnected":
                raise
            return None
        rows = [r for r in rows if not r.get("deleted")]
        return {"anyone": any(r["type"] == "anyone" for r in rows),
                "domains": sorted({r.get("domain") or r.get("displayName") or "" for r in rows
                                   if r["type"] == "domain"}),
                "groups": sorted({r.get("displayName") or "" for r in rows if r["type"] == "group"}),
                "people": sum(r["type"] == "user" for r in rows)}

    # ---------------------------------------------------------------- Dateien

    def put(self, folder_id: str, path: list[str], name: str, data: bytes, mark: str,
            file_id: str | None = None) -> Stored:
        """Datei anlegen oder dieselbe ersetzen: Link und Freigaben bleiben. `mark` erkennt sie wieder, wenn beim
        Anlegen nur die Antwort verloren ging. Aus dem Ordner verschobene Dateien wandern zurück."""
        self.folder(folder_id)
        parent = self._inside(folder_id, path)
        old = self._file(file_id) or self._marked(parent, mark)
        meta: dict[str, Any] = {"name": name}
        params = {**ALL, "uploadType": "multipart", "fields": "id,webViewLink"}
        if old is None:
            meta |= {"parents": [parent], "mimeType": "application/pdf", "appProperties": {"clubforge": mark}}
            f = self._upload("POST", UPLOAD, params, meta, data)
        else:
            if parent not in (old.get("parents") or []):
                params |= {"addParents": parent, "removeParents": ",".join(old.get("parents") or [])}
            f = self._upload("PATCH", f"{UPLOAD}/{old['id']}", params, meta, data)
        return Stored(f["id"], f.get("webViewLink") or f"https://drive.google.com/file/d/{f['id']}/view")

    def add(self, folder_id: str, name: str, data: bytes, mime: str, mark: str) -> Stored:
        """Neue Datei, nie eine Änderung an einer bestehenden: Das geht auch in einem Ordner, in dem das Konto nichts
        löschen darf. Liegt sie schon da, ging beim letzten Mal nur die Antwort verloren."""
        self.folder(folder_id)
        f = self._marked(folder_id, mark) or self._upload(
            "POST", UPLOAD, {**ALL, "uploadType": "multipart", "fields": "id,webViewLink"},
            {"name": name, "parents": [folder_id], "mimeType": mime, "appProperties": {"clubforge": mark}}, data, mime)
        return Stored(f["id"], f.get("webViewLink") or f"https://drive.google.com/file/d/{f['id']}/view")

    def _file(self, file_id: str | None) -> dict | None:
        """Die Datei von letztem Mal; None, wenn sie im Drive gelöscht wurde"""
        if not file_id:
            return None
        r = self._call("GET", f"{API}/files/{file_id}", params={**ALL, "fields": "id,parents,trashed"})
        if r.status_code == 404:
            return None
        if r.status_code != 200:
            raise Refused("drive_refused", google_account.reason(r))
        f = r.json()
        return None if f.get("trashed") else f

    def _marked(self, parent: str, mark: str) -> dict | None:
        q = f"{_quoted(parent)} in parents and trashed = false and " \
            f"appProperties has {{ key='clubforge' and value={_quoted(mark)} }}"
        found = self._json("GET", f"{API}/files", params={**LISTED, "q": q, "pageSize": "1",
                                                          "fields": "files(id,parents)"})["files"]
        return found[0] if found else None

    def _upload(self, method: str, url: str, params: dict, meta: dict, data: bytes,
                mime: str = "application/pdf") -> dict:
        b = f"cf-{secrets.token_hex(16)}"
        body = (f"--{b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{json.dumps(meta)}\r\n"
                f"--{b}\r\nContent-Type: {mime}\r\n\r\n").encode() + data + f"\r\n--{b}--\r\n".encode()
        return self._json(method, url, params=params, content=body,
                          headers={"Content-Type": f"multipart/related; boundary={b}"})


# ---------------------------------------------------------------- Unterordner

PLACEHOLDER = re.compile(r"\{([^{}]*)\}")
NAMES = {"Jahr": "year", "year": "year", "Gruppe": "group", "group": "group"}


def subfolders(template: str, year: int, group: str | None) -> list[str]:
    """`Liga {Jahr}/{Gruppe}` → `["Liga 2027", "Rennteam"]`. Ein Schrägstrich in der Gruppe legt keinen Ordner an."""
    values = {"year": str(year), "group": (group or "").replace("/", "-")}
    parts = [PLACEHOLDER.sub(lambda m: values[NAMES[m[1]]], p).strip() for p in template.split("/")]
    return [p for p in parts if p]


# ---------------------------------------------------------------- Verwaltung


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")

    folder_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{5,200}$")]
    subfolder: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""


class KindOut(BaseModel):
    plugin: str
    plugin_name: dict
    kind: str
    title: dict
    group: str | None = None  # private Gruppe des Plugins
    folder_id: str | None = None
    folder_name: str | None = None
    subfolder: str = ""
    access: dict | None = None
    documents: list[dict] = Field(default_factory=list)


def account(conn: Connection):
    return link.row(conn)


def _kinds(conn: Connection) -> list[KindOut]:
    targets = {(r.plugin_id, r.kind): r for r in conn.execute(text("SELECT * FROM document_target"))}
    docs: dict[tuple, list[dict]] = {}
    for r in conn.execute(text("""SELECT plugin_id, kind, title, changed_at, stored_at, url, error, due_at
                                  FROM document ORDER BY changed_at DESC LIMIT 500""")):
        docs.setdefault((r.plugin_id, r.kind), []).append(
            {"title": r.title, "changed_at": r.changed_at, "stored_at": r.stored_at, "url": r.url, "error": r.error,
             "waiting": r.due_at is not None})
    groups = dict(conn.execute(text("""SELECT p.id, r.name FROM plugin p
                                         JOIN rudel r ON r.id = p.private_group""")).all())
    out = []
    for p in registry.load_all(conn):
        for d in p.manifest.documents if "documents:write" in p.scopes else []:
            t = targets.get((p.id, d.id))
            out.append(KindOut(
                plugin=p.slug, plugin_name=p.name.model_dump(exclude_none=True), kind=d.id,
                title=d.title.model_dump(exclude_none=True), group=groups.get(p.id),
                documents=docs.get((p.id, d.id), [])[:20],
                **({"folder_id": t.folder_id, "folder_name": t.folder_name, "subfolder": t.subfolder,
                    "access": t.access} if t else {})))
    return out


@router.get("/admin/drive")
def status(p: CurrentPrincipal) -> dict:
    """Stand für die Verwaltung; Geheimnisse gibt es nie zurück"""
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        a, login = account(conn), link.login_client(conn)
        kinds = _kinds(conn)
    return {"connected": bool(a), "email": a.email if a else None, "last_error": a.last_error if a else None,
            "connected_at": a.connected_at if a else None, "login_client": bool(login),
            "redirect_uri": link.redirect_uri(), "kinds": kinds}


@router.post("/admin/drive/connect")
def connect(body: ConnectIn, p: CurrentPrincipal) -> Response:
    return link.connect(body, p.member_id)


@router.get("/drive/callback")
def callback(request: Request, code: str = "", state: str = "", error: str = "") -> Response:
    return link.callback(request, code, state, error)


@router.delete("/admin/drive", status_code=204)
def disconnect(p: CurrentPrincipal) -> Response:
    """Abgelegte Dateien bleiben im Drive, die gewählten Ordner bleiben gemerkt."""
    return link.disconnect(p.member_id)


def _ask(p: CurrentPrincipal, fn: Any) -> Any:
    """Google für die Verwaltung fragen, außerhalb der Transaktion"""
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        a = account(conn)
    if a is None:
        raise Problem(409, "drive_not_connected", "Es ist noch kein Google-Konto verbunden")
    try:
        with http() as h:
            return fn(Drive(h, a))
    except Refused as e:
        if e.code != "drive_folder":
            with tx(p.member_id) as conn:
                conn.execute(text("UPDATE drive_account SET last_error = :e WHERE id = :i"),
                             {"e": e.reason[:300], "i": link.id})
        raise Problem(404 if e.code == "drive_folder" else 502, e.code, MESSAGES[e.code]) from None
    except (httpx.HTTPError, ValueError, KeyError):
        log.warning("Google Drive nicht erreichbar", exc_info=True)
        raise Problem(502, "drive_unreachable", "Google antwortet gerade nicht. Bitte später noch einmal "
                                                "versuchen.") from None


@router.get("/admin/drive/folders")
def folders(p: CurrentPrincipal,
            parent: Annotated[str | None, Query(pattern=r"^[A-Za-z0-9_-]{4,200}$")] = None) -> dict:
    """Ordner zum Auswählen. Ohne `parent` die geteilten Ablagen und „Meine Ablage“ des Kontos, mit `parent` dessen
    Unterordner und wer ihn öffnen kann."""
    def ask(d: Drive) -> dict:
        if parent is None:
            return {"folders": [{"id": x["id"], "name": x["name"], "drive": True} for x in d.drives()]
                    + [{"id": "root", "name": None, "drive": True}]}
        here = d.folder(parent)
        return {"id": here["id"], "name": here["name"], "access": d.access(here["id"]),
                "writable": bool((here.get("capabilities") or {}).get("canAddChildren")),
                "folders": [{"id": x["id"], "name": x["name"], "drive": False} for x in d.folders(here["id"])]}

    return _ask(p, ask)


def _kind(conn: Connection, slug: str, kind: str) -> registry.Plugin:
    plugin = registry.load(conn, slug)
    if plugin is None or kind not in {d.id for d in plugin.manifest.documents}:
        raise Problem(404, "not_found", "Diese Art von Dokument gibt es nicht")
    return plugin


@router.put("/admin/drive/targets/{slug}/{kind}")
def set_target(slug: str, kind: str, body: Target, p: CurrentPrincipal) -> dict:
    """Ordner für eine Art von Dokument. Schon abgelegte Dateien verschiebt der Worker dorthin."""
    if any(m not in NAMES for m in PLACEHOLDER.findall(body.subfolder)) or body.subfolder.count("/") > 4:
        raise Problem(422, "invalid_subfolder", "Erlaubt sind {Jahr} und {Gruppe} und höchstens fünf Ebenen")
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        _kind(conn, slug, kind)

    def look(d: Drive) -> tuple[dict, dict | None]:
        f = d.folder(body.folder_id)
        return f, d.access(f["id"])

    f, access = _ask(p, look)
    if not (f.get("capabilities") or {}).get("canAddChildren"):
        raise Problem(422, "drive_read_only", "Das verbundene Konto darf in diesem Ordner nichts ablegen")
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        plugin = _kind(conn, slug, kind)
        key = {"p": plugin.id, "k": kind}
        old = conn.execute(text("""SELECT folder_id, folder_name, subfolder FROM document_target
                                   WHERE plugin_id = :p AND kind = :k"""), key).mappings().one_or_none()
        conn.execute(text("DELETE FROM document_target WHERE plugin_id = :p AND kind = :k"), key)
        new = {"folder_id": f["id"], "folder_name": f["name"][:300], "subfolder": body.subfolder}
        conn.execute(text("""INSERT INTO document_target (plugin_id, kind, folder_id, folder_name, subfolder, access,
                                                          access_at)
                             VALUES (:p, :k, :folder_id, :folder_name, :subfolder, cast(:a AS jsonb), now())"""),
                     {**key, **new, "a": json.dumps(access) if access is not None else None})
        conn.execute(text("""UPDATE document SET due_at = now(), waiting_since = now(), tries = 0, error = NULL
                             WHERE plugin_id = :p AND kind = :k"""), key)
        audit.write(conn, p.member_id, "drive.target_set", "plugin", plugin.id, note=f"{slug}/{kind}",
                    before=dict(old) if old else None, after=new)
    return {"folder_name": f["name"], "access": access}


@router.delete("/admin/drive/targets/{slug}/{kind}", status_code=204)
def clear_target(slug: str, kind: str, p: CurrentPrincipal) -> Response:
    """Nicht mehr ablegen; was schon im Drive liegt, bleibt dort."""
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        plugin = _kind(conn, slug, kind)
        old = conn.execute(text("""DELETE FROM document_target WHERE plugin_id = :p AND kind = :k
                                   RETURNING folder_id, folder_name, subfolder"""),
                           {"p": plugin.id, "k": kind}).mappings().one_or_none()
        if old:
            audit.write(conn, p.member_id, "drive.target_delete", "plugin", plugin.id, note=f"{slug}/{kind}",
                        before=dict(old))
    return Response(status_code=204)


def filename(title: str, final: datetime | None = None) -> str:
    """Schrägstriche verwirren beim Herunterladen, Steuerzeichen kennt der Titel nicht"""
    name = re.sub(r'[\\/:*?"<>|]+', "-", title).strip(" .")[:150] or "Dokument"
    return f"{name}, {final:%Y-%m-%d}.pdf" if final else f"{name}.pdf"
