"""Ausfuhr und Einfuhr der Sammlungen für Vereins-Admins, als JSON oder CSV (docs/plugins/referenz/sammlungen.md).

Beides läuft mit den Rechten der Person: Die Ausfuhr enthält, was sie auch in der App liest, und nennt, wie viel fehlt.
Sonst wäre sie der Weg an vertrauliche Einträge, die nur eine Rolle des Plugins lesen darf. Die Einfuhr schreibt als
diese Person; Einträge im Namen anderer entstehen so nie."""

import csv
import io
import json
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Connection, text

from .. import audit, club_config
from ..auth import CurrentPrincipal
from ..errors import Problem, phrase
from ..integrations import admin_tx, no_store
from . import records, registry
from .manifest import Collection
from .record_schema import split_type
from .records import Owner, PluginUser
from .session import identity_none

MAX_ROWS = 2000  # je Datei, in beiden Richtungen: Eine Ausfuhr lässt sich so immer am Stück einlesen
MAX_CHARS = 15_000_000
STOP_CHARS = 4_000_000  # ab hier kommt der Rest in die nächste Datei; eine Seite dazu passt immer noch in MAX_CHARS
PAGE = 100
MAX_ERRORS = 50
# Zellen mit diesen Anfängen führt eine Tabellenkalkulation als Formel aus
FORMULA = ("=", "+", "-", "@", "\t", "\r", "'")
META = ("id", "owner_id", "owner_name", "author", "author_name", "version", "created_at", "updated_at")

Format = Literal["json", "csv"]
CollectionId = Annotated[str, Path(max_length=40)]
router = APIRouter(prefix="/api/v1/admin/plugins/{slug}/records/{collection}",
                   dependencies=[club_config.module_gate("integrations"), Depends(no_store)])


class ImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: Format
    content: str = Field(max_length=MAX_CHARS)
    dry_run: bool = False


class _Undo(Exception):
    """Nimmt die Transaktion zurück und trägt das Ergebnis hinaus"""


def _user(conn: Connection, p, slug: str, collection: str) -> tuple[PluginUser, Collection]:
    who = PluginUser(registry.require(conn, slug), p.member_id, "app")
    if who.plugin.manifest.identity == "none":
        raise identity_none()
    conn.execute(text("SELECT set_config('app.plugin_id', :p, true)"), {"p": str(who.plugin.id)})
    records._as_app(conn)
    return who, records._collection(who, collection)


# ---------------------------------------------------------------- Ausfuhr


def _fields(c: Collection) -> list[str]:
    return list(c.schema_.get("properties", {}))


def _columns(c: Collection) -> list[str]:
    """Felder der Sammlung, die wie eine feste Spalte heißen, bekommen `data.` davor"""
    return [f"data.{f}" if f in META else f for f in _fields(c)]


def _cell(v: object) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int | float):
        return json.dumps(v)
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return f"'{s}" if s.startswith(FORMULA) else s


def _names(conn: Connection, rows: list[dict]) -> dict[str, str]:
    ids = {r["author"] for r in rows} | {r["owner"]["id"] for r in rows if r["owner"]["type"] == "member"}
    return {str(m.id): m.display_name for m in conn.execute(
        text("SELECT id, display_name FROM member WHERE id = ANY(CAST(:i AS uuid[]))"),
        {"i": [i for i in ids if i]})}


def _to_csv(conn: Connection, c: Collection, rows: list[dict]) -> str:
    names, out = _names(conn, rows), io.StringIO()
    w = csv.writer(out, delimiter=";", lineterminator="\r\n")
    w.writerow([*META, *_columns(c)])
    for r in rows:
        owner = r["owner"].get("id")
        w.writerow([r["id"], owner or "", _cell(names.get(owner or "")), r["author"] or "",
                    _cell(names.get(r["author"] or "")), r["version"], r["created_at"], r["updated_at"],
                    *(_cell(r["data"].get(f)) for f in _fields(c))])
    return "\ufeff" + out.getvalue()  # ohne BOM liest Excel die Umlaute falsch


def _hidden(conn: Connection, who: PluginUser, collection: str) -> int:
    """Wie viele Einträge der Sammlung die Person nicht lesen darf"""
    total = conn.execute(text("SELECT cf_plugin_record_count(:p, :c)"),
                         {"p": who.plugin.id, "c": collection}).scalar_one()
    sql = records.SYNCED if who.plugin.manifest.collections[collection].sync else records.ONLINE
    seen = conn.execute(text(f"SELECT count(*) FROM ({sql}) x"), records._params(who, collection)).scalar_one()
    return max(total - seen, 0)


@router.get("/export")
def export(slug: str, collection: CollectionId, p: CurrentPrincipal, format: Format = "json",  # noqa: A002
           cursor: str | None = None) -> dict:
    """Bis zu 2000 Einträge als Datei; `next` ist der `cursor` für den Rest."""
    with admin_tx(p) as conn:
        who, c = _user(conn, p, slug, collection)
        rows, size, nxt = [], 0, cursor
        while True:
            page, nxt = records.list_records(conn, who, collection, cursor=nxt, limit=PAGE)
            rows += records.outgoing(conn, who, page, "member")
            size += sum(len(records._dump(r.data)) for r in page)
            if nxt is None or len(rows) + PAGE > MAX_ROWS or size > STOP_CHARS:
                break
        content = _to_csv(conn, c, rows) if format == "csv" else json.dumps(
            {"plugin": slug, "collection": collection, "version": who.plugin.version, "records": rows},
            ensure_ascii=False)
        hidden = _hidden(conn, who, collection)
        audit.write(conn, p.member_id, "plugin.export", "plugin", who.plugin.id, note=slug,
                    after={"collection": collection, "format": format, "records": len(rows)})
    return {"format": format, "records": len(rows), "hidden": hidden, "next": nxt, "content": content}


# ---------------------------------------------------------------- Einfuhr


def _bad_file(detail: str) -> Problem:
    return Problem(422, "invalid_import", detail)


def _value(schema: dict, raw: str) -> object:
    """Zelle nach dem Typ des Feldes. Was nicht passt, bleibt Text; den Fehler meldet dann das Schema."""
    kind, _ = split_type(schema)
    s = raw[1:] if raw[:1] == "'" and raw[1:].startswith(FORMULA) else raw
    try:
        if kind == "integer":
            return int(s)
        if kind == "number":
            return float(s.replace(",", ".")) if not s.lstrip("-").isdigit() else int(s)
        if kind in ("object", "array"):
            return json.loads(s)
    except (ValueError, RecursionError):
        return s
    if kind == "boolean":
        return {"true": True, "wahr": True, "ja": True, "yes": True, "1": True,
                "false": False, "falsch": False, "nein": False, "no": False, "0": False}.get(s.strip().lower(), s)
    return s


def _from_csv(c: Collection, content: str) -> list[dict]:
    content = content.removeprefix("\ufeff")
    head = content.split("\n", 1)[0]
    try:
        lines = list(csv.reader(io.StringIO(content, newline=""),
                                delimiter=max(";,\t", key=head.count), strict=True))
    except csv.Error:
        raise _bad_file("Die Datei ist kein lesbares CSV") from None
    if not lines:
        raise _bad_file("Die Datei ist leer")
    names, by = [n.strip() for n in lines[0]], dict(zip(_columns(c), _fields(c), strict=True))
    if len(set(names)) != len(names) or any(n not in by and n not in META for n in names):
        raise _bad_file("Die erste Zeile nennt Spalten, die es in der Sammlung nicht gibt, oder eine doppelt")
    props, out = c.schema_.get("properties", {}), []
    for line in lines[1:]:
        if not any(x.strip() for x in line):
            continue
        if len(line) > len(names):
            raise _bad_file("Eine Zeile hat mehr Spalten als die erste")
        cells = dict(zip(names, line, strict=False))
        out.append({"id": cells.get("id", "").strip() or None,
                    "owner": {"id": cells.get("owner_id", "").strip() or None},
                    "data": {by[n]: _value(props[by[n]], v) for n, v in cells.items() if n in by and v != ""}})
    return out


def _from_json(content: str) -> list[dict]:
    try:
        doc = json.loads(content.removeprefix("\ufeff"))
    except (ValueError, RecursionError):
        raise _bad_file("Die Datei ist kein lesbares JSON") from None
    rows = doc.get("records") if isinstance(doc, dict) else doc
    if not isinstance(rows, list) or not all(
            isinstance(r, dict) and isinstance(r.get("data"), dict) and isinstance(r.get("owner") or {}, dict)
            for r in rows):
        raise _bad_file("Erwartet wird eine Liste `records`, jeder Eintrag mit `data`")
    return rows


def _uuid(raw: object) -> UUID | None:
    if raw is None:
        return None
    try:
        return UUID(str(raw))
    except ValueError:
        raise _bad_file("Hier fehlt eine gültige ID") from None


def _write(conn: Connection, who: PluginUser, collection: str, c: Collection, row: dict) -> str:
    id_, owner_id = _uuid(row.get("id")), _uuid((row.get("owner") or {}).get("id"))
    if c.owner == "member" and owner_id is None:
        owner_id = who.member_id
    owner = Owner(c.owner, None if c.owner == "club" else owner_id)
    data = records.incoming(conn, who, collection, row["data"], "member")
    old = records._find(conn, who, collection, id_) if id_ else None
    if old is not None:
        if (old.owner, old.data) == (owner, data):
            return "unchanged"
        records.update(conn, who, collection, old.id, data, owner=owner)
        return "updated"
    try:
        records.create(conn, who, collection, owner, data, id=id_)
    except Problem as e:
        # Gelöschte Einträge synchronisierter Sammlungen behalten ihre ID; eine Sicherung bekommt dann neue
        if not (c.sync and id_ and e.code == "record_id_taken"):
            raise
        records.create(conn, who, collection, owner, data)
    return "created"


@router.post("/import")
def import_(slug: str, collection: CollectionId, body: ImportIn, p: CurrentPrincipal) -> dict:
    """Alles oder nichts. Eine bekannte `id` ersetzt den Eintrag, sonst entsteht ein neuer; `dry_run` prüft nur."""
    count = {"created": 0, "updated": 0, "unchanged": 0}
    errors: list[dict] = []
    try:
        with admin_tx(p) as conn:
            who, c = _user(conn, p, slug, collection)
            rows = _from_csv(c, body.content) if body.format == "csv" else _from_json(body.content)
            if len(rows) > MAX_ROWS:
                raise _bad_file("Eine Datei darf höchstens 2000 Einträge haben")
            for n, row in enumerate(rows, 1):
                try:
                    with conn.begin_nested():
                        count[_write(conn, who, collection, c, row)] += 1
                except Problem as e:
                    errors.append({"row": n, "code": e.code, "detail": phrase(e.detail),
                                   "issues": e.extra.get("issues", [])})
                    if len(errors) >= MAX_ERRORS:
                        break
            if errors or body.dry_run:
                raise _Undo
            audit.write(conn, p.member_id, "plugin.import", "plugin", who.plugin.id, note=slug,
                        after={"collection": collection, "format": body.format, **count})
    except _Undo:
        pass
    return {"done": not errors and not body.dry_run, **count, "errors": errors}
