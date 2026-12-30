"""Dateien je Gruppe: Eine Gruppe liest einen Ordner aus dem Drive des Vereins in der App (Modul `drive`).

- Gelesen wird mit dem verbundenen Konto, auch für Mitglieder ohne Google-Konto. Wer in der Gruppe ist, sieht deshalb
  den Ordner und alles darunter; das sagt die Verwaltung vor dem Verbinden.
- Nie mehr als das: Jede Kennung aus einer Anfrage wird im Baum des Ordners nachgewiesen (`_climb`). Unterordner mit
  eingeschränktem Zugriff bleiben verborgen, denn das Konto des Vereins sieht mehr als die Gruppe.
- clubforge schreibt hier nichts. Der Inhalt kommt immer als Download, Google-Dokumente als PDF.
"""

import hashlib
import hmac
import json
import logging
import time
from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import quote, urlencode
from uuid import UUID

import httpx
from fastapi import APIRouter, Path, Query, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import Connection, text

from . import audit, authz, drive, google_account
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem
from .files import CSP
from .google_account import Refused

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")

FileId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{4,200}$")]
FIELDS = ("id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed,inheritedPermissionsDisabled,"
          "capabilities(canDownload)")
GOOGLE_TYPES = "application/vnd.google-apps."
EXPORTABLE = {GOOGLE_TYPES + k for k in ("document", "spreadsheet", "presentation", "drawing")}
MAX_BYTES = 50 * 1024 * 1024
MAX_DEPTH, MAX_FOLDERS, MAX_HITS, PER_QUERY = 12, 300, 50, 30
URL_TTL_S = 300


class Folder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    folder_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{5,200}$")]


def _not_found() -> Problem:
    return Problem(404, "not_found", "Diese Datei gibt es in diesem Ordner nicht")


class Tree(drive.Drive):
    """Der Ordner einer Gruppe und alles darunter"""

    def __init__(self, h: httpx.Client, account: Any) -> None:
        super().__init__(h, account)
        self.root = account.folder_id

    def item(self, file_id: str) -> dict:
        r = self._call("GET", f"{drive.API}/files/{file_id}", params={**drive.ALL, "fields": FIELDS})
        if r.status_code == 404:
            raise _not_found()
        if r.status_code != 200:
            raise Refused("drive_refused", google_account.reason(r))
        return r.json()

    def climb(self, f: dict) -> list[dict]:
        """Weg vom Ordner der Gruppe bis zu `f`, ohne die Wurzel; 404, wenn `f` nicht darunter liegt"""
        path: list[dict] = []
        while f["id"] != self.root:
            parents = f.get("parents") or []
            if f.get("trashed") or f.get("inheritedPermissionsDisabled") or not parents or len(path) >= MAX_DEPTH:
                raise _not_found()
            path.insert(0, f)
            f = self.item(parents[0]) if parents[0] != self.root else {"id": self.root}
        return path

    def _list(self, q: str) -> list[dict]:
        rows = self._pages(f"{drive.API}/files", "files", {
            **drive.LISTED, "q": f"{q} and trashed = false", "pageSize": "200", "orderBy": "folder,name_natural",
            "fields": f"nextPageToken,files({FIELDS})"})
        return [r for r in rows if not r.get("inheritedPermissionsDisabled")]

    def children(self, folder_id: str) -> list[dict]:
        return self._list(f"{drive._quoted(folder_id)} in parents")

    def search(self, words: str) -> tuple[list[dict], bool]:
        """Treffer im ganzen Baum und ob es mehr gibt. Google sucht nur je Ebene, also erst alle Ordner sammeln."""
        level, folders = [self.root], [self.root]
        while level and len(folders) < MAX_FOLDERS:
            level = [f["id"] for some in _chunks(level)
                     for f in self._list(f"{_among(some)} and mimeType = '{drive.FOLDER}'")]
            folders += level
        cut = len(folders) >= MAX_FOLDERS
        hits: list[dict] = []
        for some in _chunks(folders[:MAX_FOLDERS]):
            hits += self._list(f"{_among(some)} and name contains {drive._quoted(words)}")
            if len(hits) > MAX_HITS:
                return hits[:MAX_HITS], True
        return hits, cut

    def content(self, f: dict) -> tuple[bytes, str, str]:
        """Inhalt, Art und Dateiname; Google-Dokumente als PDF"""
        if f["mimeType"] in EXPORTABLE:
            r = self._call("GET", f"{drive.API}/files/{f['id']}/export", params={"mimeType": "application/pdf"})
            name, mime = f"{f['name']}.pdf", "application/pdf"
        else:
            if int(f.get("size") or 0) > MAX_BYTES:
                raise _too_large()
            r = self._call("GET", f"{drive.API}/files/{f['id']}", params={**drive.ALL, "alt": "media"})
            name, mime = f["name"], f["mimeType"]
        if r.status_code == 403 and "exportSizeLimitExceeded" in r.text:
            raise _too_large()
        if r.status_code != 200:
            raise Refused("drive_refused", google_account.reason(r))
        return r.content, mime, name


def _too_large() -> Problem:
    return Problem(413, "drive_file_too_large", "Diese Datei ist zu groß für die App. Öffne sie in Google Drive.")


def _chunks(ids: list[str]) -> list[list[str]]:
    return [ids[i:i + PER_QUERY] for i in range(0, len(ids), PER_QUERY)]


def _among(ids: list[str]) -> str:
    return "(" + " or ".join(f"{drive._quoted(i)} in parents" for i in ids) + ")"


def _openable(f: dict) -> bool:
    """Ob die App den Inhalt liefern kann; Formulare, Verknüpfungen und Gesperrtes öffnet nur Google selbst"""
    if not (f.get("capabilities") or {}).get("canDownload", True):
        return False
    if f["mimeType"].startswith(GOOGLE_TYPES):
        return f["mimeType"] in EXPORTABLE
    return int(f.get("size") or 0) <= MAX_BYTES


def _out(f: dict) -> dict:
    folder = f["mimeType"] == drive.FOLDER
    return {"id": f["id"], "name": f["name"], "mime": f["mimeType"], "folder": folder,
            "size": int(f["size"]) if f.get("size") else None, "modified_at": f.get("modifiedTime"),
            "url": f.get("webViewLink"), "openable": not folder and _openable(f)}


def _ask(member: UUID, rudel_id: UUID, fn: Any) -> Any:
    """Google für ein Mitglied der Gruppe fragen, außerhalb der Transaktion"""
    with tx(member) as conn:
        a = conn.execute(text("SELECT * FROM cf_group_drive(:r)"), {"r": rudel_id}).one_or_none()
    if a is None:
        raise Problem(404, "no_group_folder", "Hier ist kein Ordner verbunden")
    try:
        with drive.http() as h:
            return fn(Tree(h, a))
    except Refused as e:
        log.warning("Ordner einer Gruppe nicht lesbar: %s", e.reason)
        raise Problem(502, "group_folder_failed", "Der Ordner lässt sich gerade nicht öffnen. Ein Vereins-Admin sieht "
                                                  "den Grund in der Verwaltung.") from None
    except (httpx.HTTPError, ValueError, KeyError):
        log.warning("Google Drive nicht erreichbar", exc_info=True)
        raise Problem(502, "drive_unreachable", "Google antwortet gerade nicht. Bitte später noch einmal "
                                                "versuchen.") from None


# ---------------------------------------------------------------- Für die Gruppe


@router.get("/drive/groups")
def groups(p: CurrentPrincipal) -> dict:
    """Welche eigenen Gruppen einen Ordner haben: Danach zeigt die App den Reiter und die Auswahl"""
    with tx(p.member_id) as conn:
        ids = conn.execute(text("""SELECT f.rudel_id FROM rudel_folder f
                                   JOIN rudel_membership m ON m.rudel_id = f.rudel_id AND m.member_id = :m
                                   WHERE cf_drive_connected()"""), {"m": p.member_id}).scalars().all()
    return {"groups": [str(i) for i in ids]}


@router.get("/drive/groups/{rudel_id}/files")
def files(rudel_id: UUID, p: CurrentPrincipal,
          folder: Annotated[str | None, Query(pattern=r"^[A-Za-z0-9_-]{4,200}$")] = None,
          q: Annotated[str, Query(max_length=100)] = "") -> dict:
    """Eine Ebene des Ordners oder mit `q` die Treffer im ganzen Ordner"""
    def ask(t: Tree) -> dict:
        if q.strip():
            hits, more = t.search(q.strip())
            return {"name": t.a.folder_name, "path": [], "files": [_out(f) for f in hits], "more": more}
        path = []
        if folder and folder != t.root:
            f = t.item(folder)
            if f["mimeType"] != drive.FOLDER:
                raise _not_found()
            path = [{"id": x["id"], "name": x["name"]} for x in t.climb(f)]
        rows = t.children(folder or t.root)
        return {"name": t.a.folder_name, "path": path, "files": [_out(f) for f in rows],
                "more": len(rows) >= drive.MAX_LISTED}

    return _ask(p.member_id, rudel_id, ask)


def _sig(rudel_id: UUID, file_id: str, member: UUID, exp: int) -> str:
    key = hmac.new(settings.secret_key.encode(), b"clubforge-group-file", hashlib.sha256).digest()
    return hmac.new(key, f"{rudel_id}\n{file_id}\n{member}\n{exp}".encode(), hashlib.sha256).hexdigest()


@router.get("/drive/groups/{rudel_id}/files/{file_id}/url")
def file_url(rudel_id: UUID, file_id: FileId, p: CurrentPrincipal) -> dict:
    """Kurzlebige Adresse zum Herunterladen wie bei Anhängen: Browser und Teilen-Blatt schicken keine Anmeldung mit"""
    def ask(t: Tree) -> str:
        f = t.item(file_id)
        t.climb(f)
        if f["mimeType"] == drive.FOLDER or not _openable(f):
            raise Problem(422, "drive_not_openable", "Diese Datei lässt sich nur in Google Drive öffnen")
        return f"{f['name']}.pdf" if f["mimeType"] in EXPORTABLE else f["name"]

    name = _ask(p.member_id, rudel_id, ask)
    exp = int(time.time()) + URL_TTL_S
    query = urlencode({"m": p.member_id, "exp": exp, "sig": _sig(rudel_id, file_id, p.member_id, exp)})
    return {"url": f"{settings.public_url}/api/v1/drive/groups/{rudel_id}/files/{file_id}/raw?{query}", "name": name,
            "expires_at": datetime.fromtimestamp(exp, UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")}


@router.get("/drive/groups/{rudel_id}/files/{file_id}/raw")
def raw(rudel_id: UUID, file_id: FileId, m: UUID, exp: int, sig: str) -> Response:
    """Inhalt mit gültiger Signatur. Mitgliedschaft und Lage im Ordner werden dabei noch einmal geprüft."""
    if exp < time.time() or not hmac.compare_digest(sig.encode(), _sig(rudel_id, file_id, m, exp).encode()):
        raise Problem(403, "forbidden", "Der Link ist abgelaufen")

    def ask(t: Tree) -> tuple[bytes, str, str]:
        f = t.item(file_id)
        t.climb(f)
        if f["mimeType"] == drive.FOLDER or not _openable(f):
            raise _not_found()
        return t.content(f)

    data, mime, name = _ask(m, rudel_id, ask)
    return Response(data, media_type=mime, headers={
        "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": CSP,
        "content-disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}"})


# ---------------------------------------------------------------- Verwaltung


def overview(conn: Connection) -> list[dict]:
    """Gruppen für die Seite der Verwaltung; fremde private kennt auch ein Vereins-Admin hier nicht (RLS)"""
    return [dict(r) for r in conn.execute(text("""
        SELECT r.id, r.name, r.color, f.folder_id, f.folder_name, f.access FROM rudel r
        LEFT JOIN rudel_folder f ON f.rudel_id = r.id
        WHERE r.archived_at IS NULL OR f.rudel_id IS NOT NULL ORDER BY r.name""")).mappings()]


@router.get("/admin/drive/groups")
def admin_groups(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        return {"groups": overview(conn)}


def _group(conn: Connection, admin: UUID, rudel_id: UUID) -> None:
    google_account.require_admin(conn, admin)
    if not authz.db_visible_rudel(conn, [rudel_id]):
        raise Problem(404, "not_found", "Nicht gefunden")


@router.put("/admin/drive/groups/{rudel_id}")
def set_folder(rudel_id: UUID, body: Folder, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _group(conn, p.member_id, rudel_id)

    def look(d: drive.Drive) -> tuple[dict, dict | None]:
        f = d.folder(body.folder_id)
        return f, d.access(f["id"])

    f, access = drive._ask(p, look)
    with tx(p.member_id) as conn:
        _group(conn, p.member_id, rudel_id)
        old = conn.execute(text("DELETE FROM rudel_folder WHERE rudel_id = :r RETURNING folder_id, folder_name"),
                           {"r": rudel_id}).mappings().one_or_none()
        new = {"folder_id": f["id"], "folder_name": f["name"][:300]}
        conn.execute(text("""INSERT INTO rudel_folder (rudel_id, folder_id, folder_name, access)
                             VALUES (:r, :folder_id, :folder_name, cast(:a AS jsonb))"""),
                     {"r": rudel_id, **new, "a": json.dumps(access) if access is not None else None})
        audit.write(conn, p.member_id, "drive.group_set", "rudel", rudel_id, before=dict(old) if old else None,
                    after=new)
    return {"folder_name": f["name"], "access": access}


@router.delete("/admin/drive/groups/{rudel_id}", status_code=204)
def clear_folder(rudel_id: UUID, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        _group(conn, p.member_id, rudel_id)
        old = conn.execute(text("DELETE FROM rudel_folder WHERE rudel_id = :r RETURNING folder_id, folder_name"),
                           {"r": rudel_id}).mappings().one_or_none()
        if old:
            audit.write(conn, p.member_id, "drive.group_delete", "rudel", rudel_id, before=dict(old))
    return Response(status_code=204)
