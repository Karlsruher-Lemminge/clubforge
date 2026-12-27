"""Dateien an Datensätzen der Plugins (Migration 0078, docs/plugins/referenz/sammlungen.md).

Hochladen geht nur online und nur mit Zustimmung: Die Datei steht unter dem Namen der Person in `file`, und eine Seite
ohne Zustimmung soll nichts tun, was auf sie zurückführt. Angehängt wird sie mit dem Datensatz (`attach`, aus
`records.create` und `records.update`), gelesen nur über ihn. Den Inhalt reicht die API selbst durch, ohne Link: Ein
kurzlebiger gälte weiter, wenn das Recht schon weg ist."""

from collections.abc import Iterable
from datetime import timedelta
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Query, Request
from fastapi.responses import Response
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from .. import files
from ..errors import Problem, phrase, say
from ..storage import Client
from . import records, registry
from .api import allowed
from .manifest import Collection
from .manifest import Files as Rules
from .records import CollectionId, RecordId, Who
from .session import CurrentPluginUser, PluginUser, plugin_tx

KEEP = timedelta(hours=24)  # so lange wartet eine Datei auf ihren Datensatz
MAX_BYTES = 5_000_000_000  # je Plugin
PERSON_SHARE = 4  # je Mitglied höchstens dieser Teil
KINDS = {"image": "Bilder", "pdf": "PDF", "office": "Office-Dateien"}

router = APIRouter(prefix="/api/v1/plugins/{slug}")
Variant = Annotated[Literal["full", "preview"], Query(description="`preview`: kleine Fassung eines Bildes")]


def _kind(info: dict) -> str | None:
    if info["kind"] == "image":
        return "image"
    if info["mime"] == "application/pdf":
        return "pdf"
    return "office" if info["mime"] in {*files.OFFICE.values(), *files.OLE.values()} else None


def _accept(rules: Rules, info: dict) -> None:
    if _kind(info) not in rules.types:
        raise Problem(415, "unsupported_type",
                      say("detail.plugin_file_types", "Hier gehen nur: {types}",
                          types=", ".join(phrase(KINDS[t]) for t in rules.types)))
    if len(info["variants"]["full"][0]) > rules.max_mb * 1024 * 1024:
        raise Problem(413, "too_large", say("detail.plugin_file_size", "Hier sind Dateien bis {mb} MB erlaubt",
                                            mb=rules.max_mb))


def _may_upload(u: PluginUser, collection: str) -> Collection:
    with plugin_tx(u) as conn:
        c = records._collection(u, collection)
        if c.files is None:
            raise Problem(422, "no_files", "Diese Sammlung nimmt keine Dateien an")
        if records._unnamed_page(conn, u):
            raise records._consent_required()
        # an welchem Besitzer, steht noch nicht fest: Das prüft erst der Datensatz
        if not allowed(c.write, registry.roles(conn, u.plugin.id, u.member_id)):
            raise records._forbidden()
        return c


def _insert(u: PluginUser, collection: str, file_id: UUID, info: dict) -> dict:
    size = len(info["variants"]["full"][0])
    out = {"id": file_id, "kind": info["kind"], "mime": info["mime"], "size": size, "name": info["name"],
           "width": info["width"], "height": info["height"]}
    with plugin_tx(u) as conn:
        records._lock(conn, u)
        used = conn.execute(text("SELECT * FROM cf_plugin_file_bytes(:p)"), {"p": u.plugin.id}).one()
        if used.total + size > MAX_BYTES or used.person + size > MAX_BYTES // PERSON_SHARE:
            raise Problem(422, "quota_exceeded", "Der Platz für Dateien in diesem Plugin ist aufgebraucht")
        # die Vorschau eines PDF macht der Worker nur für Anhänge
        files.insert_file(conn, u.member_id, file_id, "plugin", size, {**info, "preview_status": None}, KEEP)
        conn.execute(text("""INSERT INTO plugin_record_file (id, plugin_id, collection, uploaded_by, kind, mime,
                                                             size, name, width, height)
                             VALUES (:id, :p, :c, :m, :kind, :mime, :size, :name, :width, :height)"""),
                     {**out, "p": u.plugin.id, "c": collection, "m": u.member_id})
    return {**out, "id": str(file_id)}


@router.post("/files/{collection}", status_code=201)
async def upload(request: Request, collection: CollectionId, u: CurrentPluginUser,
                 name: Annotated[str, Query(min_length=1, max_length=200)]) -> dict:
    """Datei hochladen (rohe Bytes im Body). Die `id` gehört danach in ein Feld mit `format: file`; bis zum Speichern
    des Datensatzes hält der Server sie 24 Stunden."""
    c = await run_in_threadpool(_may_upload, u, collection)
    out: dict = {}
    with files.receiving(u.member_id):
        info = await files.receive(request, u.member_id, name, "plugin", accept=lambda i: _accept(c.files, i))
        await files.store(info, lambda i: out.update(_insert(u, collection, i, info)))
    return out


def attach(conn: Connection, who: Who, record: UUID, ids: Iterable[UUID]) -> None:
    """Nach dem Schreiben des Datensatzes, in derselben Transaktion: neue Dateien anhängen, nicht mehr genannte weg."""
    if not conn.execute(text("SELECT cf_plugin_files_set(:p, :r, :i)"),
                        {"p": who.plugin.id, "r": record, "i": list(ids)}).scalar_one():
        raise Problem(422, "unknown_file", "Eine Datei gibt es nicht mehr, oder jemand anders hat sie hochgeladen")


def of_records(conn: Connection, ids: list[UUID]) -> dict[UUID, list[dict]]:
    out: dict[UUID, list[dict]] = {}
    for r in conn.execute(text("""SELECT record_id, id, name, kind, mime, size, width, height FROM plugin_record_file
                                  WHERE record_id = ANY(:i) ORDER BY id"""), {"i": ids}).mappings():
        out.setdefault(r["record_id"], []).append({**{k: v for k, v in r.items() if k != "record_id"},
                                                   "id": str(r["id"])})
    return out


def content(conn: Connection, who: Who, collection: str, id_: UUID, file: UUID, variant: str) -> tuple[str, str, str]:
    """(Schlüssel in S3, Typ, Name); 404, wenn die Person den Datensatz nicht liest oder er die Datei nicht nennt"""
    files._need_s3()
    records.get(conn, who, collection, id_)
    f = conn.execute(text("SELECT kind, mime, name FROM plugin_record_file WHERE id = :f AND record_id = :r"),
                     {"f": file, "r": id_}).one_or_none()
    if f is None or (variant == "preview" and f.kind != "image"):
        raise Problem(404, "not_found", "Datei nicht gefunden")
    return files.object_key(file, variant), f.mime, f.name


def answer(key: str, mime: str, name: str) -> Response:
    try:
        data = Client().get(key)
    except FileNotFoundError:
        raise Problem(404, "not_found", "Datei nicht gefunden") from None
    return Response(data, media_type=mime, headers={
        "cache-control": "private, no-store", "x-content-type-options": "nosniff",
        "content-security-policy": files.CSP,
        "content-disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}"})


@router.get("/records/{collection}/{id_}/files/{file_id}")
def download(collection: CollectionId, id_: RecordId, file_id: RecordId, u: CurrentPluginUser,
             variant: Variant = "full") -> Response:
    with plugin_tx(u) as conn:
        found = content(conn, u, collection, id_, file_id, variant)
    return answer(*found)
