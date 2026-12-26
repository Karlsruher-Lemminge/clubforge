"""Formulare für Leute ohne Konto (docs/plugins/referenz/oeffentlich.md): `GET|POST /formular/<plugin>/<formular>`.

Der einzige Weg, auf dem jemand ohne Anmeldung etwas in den Verein schreibt. Deshalb:

- Die Seite baut der Server allein aus dem Manifest: kein Skript, kein Code des Plugins, kein Cookie.
- Offen ist ein Formular erst, wenn ein Vereins-Admin genau diese Fassung geöffnet hat (`fingerprint`).
- Was ankommt, wartet in `plugin_submission`. Erst eine Person mit einer Rolle aus `review` macht daraus einen
  Datensatz, mit ihren eigenen Rechten. Vorher sieht es niemand sonst, auch der Dienst des Plugins nicht.
- Gegen Massen: signiertes Formular mit Mindestzeit, ein Feld, das niemand sieht, Grenzen je Anschluss und je Formular
  und höchstens 200 wartende. Kein fremder Dienst.
- Protokoll, Glocke und Audit-Log nennen nie Inhalte: Sonst verschickte der Verein die Texte Fremder."""

import hashlib
import hmac
import ipaddress
import json
import math
import time
from collections.abc import Sequence
from datetime import datetime
from typing import Any
from urllib.parse import parse_qs
from uuid import UUID

from fastapi import APIRouter, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from sqlalchemy import Connection, text

from .. import audit, club_config, login_email
from ..config import settings
from ..db import tx
from ..errors import Problem, phrase
from ..i18n import request_locale
from ..i18n import t as tr
from ..ids import uuid7
from ..outbox import emit
from . import records, registry
from .manifest import FormField, Manifest, PublicForm
from .record_schema import Issue, split_type, validate
from .records import Owner
from .registry import Plugin
from .session import CurrentPluginUser, PluginUser, plugin_tx

MIN_S = 3  # so schnell füllt niemand ein Formular aus
MAX_S = 24 * 3600
MAX_BODY = 200_000  # kodiert; der Datensatz selbst darf höchstens 64 KB haben
TRAP = "feld_x"  # kein Name, den der Browser für eine Adresse hält und selbst ausfüllt

page_router = APIRouter(include_in_schema=False)
router = APIRouter(prefix="/api/v1/plugins/{slug}/submissions", dependencies=[club_config.module_gate("integrations")])


def fingerprint(m: Manifest, form: PublicForm) -> str:
    """Prüfsumme über alles, was der Admin beim Öffnen gesehen hat: das Formular und die Regeln seiner Sammlung"""
    parts = [form.model_dump(mode="json"), m.collections[form.collection].model_dump(mode="json", by_alias=True)]
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()


def is_open(m: Manifest, form: PublicForm, stored: dict[str, str]) -> bool:
    return stored.get(form.id) == fingerprint(m, form)


def _load(conn: Connection, slug: str, form: str) -> tuple[Plugin, PublicForm] | None:
    """Unbekannt, zu, Plugin oder Modul aus: von außen nicht zu unterscheiden"""
    p = registry.load(conn, slug)
    f = next((x for x in p.manifest.public_forms if x.id == form), None) if p else None
    if p is None or f is None:
        return None
    stored = conn.execute(text("SELECT cf_plugin_open_forms(:p)"), {"p": p.id}).scalar_one()
    return (p, f) if is_open(p.manifest, f, stored) else None


# ---------------------------------------------------------------- Formular-Token


def _mac(plugin: UUID, form: str, id_: UUID) -> str:
    key = hmac.new(settings.secret_key.encode(), b"clubforge-plugin-form", hashlib.sha256).digest()
    return hmac.new(key, f"{plugin}|{form}|{id_}".encode(), hashlib.sha256).hexdigest()


def seal(plugin: UUID, form: str, id_: UUID | None = None) -> str:
    """Die ID der späteren Einsendung, signiert. Als UUIDv7 trägt sie zugleich den Zeitpunkt des Aufrufs."""
    id_ = id_ or uuid7()
    return f"{id_}.{_mac(plugin, form, id_)}"


def unseal(plugin: UUID, form: str, token: str, now: float) -> tuple[UUID | None, str | None]:
    """(ID, None) oder (None, Grund: `expired` oder `too_fast`)"""
    raw, _, mac = token.partition(".")
    try:
        id_ = UUID(raw)
    except ValueError:
        return None, "expired"
    if id_.version != 7 or not hmac.compare_digest(mac.encode(), _mac(plugin, form, id_).encode()):
        return None, "expired"
    age = now - (id_.int >> 80) / 1000
    if age < MIN_S:
        return None, "too_fast"
    return (id_, None) if age <= MAX_S else (None, "expired")


# ---------------------------------------------------------------- Eingaben


def _value(sub: dict, raw: str) -> Any:
    """Text aus dem Formular im Typ des Felds. Was sich nicht umwandeln lässt, bleibt Text und fällt beim Prüfen auf."""
    kind = split_type(sub)[0]
    if kind in ("number", "integer"):
        try:
            n = float(raw.replace(",", "."))
        except ValueError:
            return raw
        return raw if not math.isfinite(n) else int(n) if n.is_integer() else n
    return raw


def read(form: PublicForm, schema: dict, given: dict[str, list[str]]) -> dict[str, Any]:
    """Nur Felder des Formulars; leere fehlen im Datensatz"""
    out: dict[str, Any] = {}
    for f in form.fields:
        raw = given.get(f"f.{f.field}", [""])[0].replace("\r\n", "\n").strip()
        if f.kind == "boolean":
            out[f.field] = bool(raw)
        elif raw:
            out[f.field] = _value(schema["properties"][f.field], raw)
    return out


def _not_offered(form: PublicForm, given: dict[str, list[str]]) -> list[Issue]:
    """Auswahl außerhalb der Liste: Das Schema der Sammlung muss sie nicht kennen, und die Anfrage kann jeder bauen"""
    return [Issue(f"/{f.field}", "Der Wert steht nicht zur Auswahl") for f in form.fields
            if f.options and (v := given.get(f"f.{f.field}", [""])[0].strip())
            and v not in {o.value for o in f.options}]


def _source(request: Request) -> str:
    """Anschluss für die Grenze; bei IPv6 das /64, sonst hätte jeder Anschluss beliebig viele"""
    raw = request.client.host if request.client else "unknown"
    try:
        ip = ipaddress.ip_address(raw)
    except ValueError:
        return raw
    return str(ipaddress.ip_network(f"{ip}/64", strict=False)) if ip.version == 6 else raw


# ---------------------------------------------------------------- Seite


def _text(t, loc: str) -> str:
    return (t.en if loc == "en" and t.en else t.de) if t else ""


def _page(request: Request, kind: str, status: int = 200, **ctx: object) -> Response:
    legal = club_config.legal(club_config.cached(), settings)
    r = login_email.page(request, kind, status, template="plugin_form",
                         privacy_url=legal["privacy_url"] or "/datenschutz", **ctx)
    r.headers["X-Robots-Tag"] = "noindex"
    return r


def _missing(request: Request) -> Response:
    return _page(request, "missing", 404)


def _field(f: FormField, schema: dict, loc: str, given: dict[str, list[str]], errors: dict[str, str]) -> dict:
    sub = schema["properties"][f.field]
    options = [{"value": o.value, "label": _text(o.label, loc)} for o in f.options or []]
    return {"name": f"f.{f.field}", "kind": f.kind, "label": _text(f.label, loc), "help": _text(f.help, loc),
            "options": options, "value": given.get(f"f.{f.field}", [""])[0], "error": errors.get(f.field),
            # „Pflicht“ bei Ja/Nein hieße, dass man zustimmen muss; ein Haken ist hier aber eine Antwort
            "required": f.kind != "boolean" and f.field in schema.get("required", []),
            "max": sub.get("maxLength")}


def _form(request: Request, p: Plugin, form: PublicForm, status: int = 200, *, note: str | None = None,
          given: dict[str, list[str]] | None = None, issues: Sequence[Issue] = ()) -> Response:
    loc = request_locale(request)
    schema = p.manifest.collections[form.collection].schema_
    errors: dict[str, str] = {}
    for i in issues:
        errors.setdefault(i.path.strip("/").split("/")[0], phrase(i.message))
    fields = [_field(f, schema, loc, given or {}, errors) for f in form.fields]
    if issues and note is None:
        note = "check"
    whole = next((phrase(i.message) for i in issues if not i.path.strip("/")), None)
    return _page(request, "form", status, form_title=_text(form.title, loc), form_text=_text(form.text, loc),
                 fields=fields, token=seal(p.id, form.id), trap=TRAP, submit=_text(form.submit, loc),
                 note=whole or (tr(loc, f"plugin_form.note.{note}") if note else None),
                 labels={k: tr(loc, f"plugin_form.label.{k}") for k in ("optional", "choose", "trap", "privacy")},
                 keep=tr(loc, "plugin_form.label.keep", count=form.keep_days))


@page_router.get("/formular/{slug}/{form}")
def show(slug: str, form: str, request: Request) -> Response:
    with tx() as conn:
        found = _load(conn, slug, form)
    return _form(request, *found) if found else _missing(request)


@page_router.post("/formular/{slug}/{form}")
async def submit(slug: str, form: str, request: Request) -> Response:
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY:
            return _page(request, "too_big", 413)
    try:
        given = parse_qs(body.decode(), keep_blank_values=True, max_num_fields=60, errors="strict")
    except ValueError:  # auch UnicodeDecodeError
        return _page(request, "too_big", 400)
    return await run_in_threadpool(accept_form, request, slug, form, given, time.time())


def accept_form(request: Request, slug: str, form: str, given: dict[str, list[str]], now: float) -> Response:
    with tx() as conn:
        found = _load(conn, slug, form)
    if found is None:
        return _missing(request)
    p, f = found
    id_, reason = unseal(p.id, f.id, given.get("token", [""])[0][:200], now)
    if given.get(TRAP, [""])[0].strip():
        reason = "trap"  # mit Hinweis statt still: Ein Browser, der das Feld ausfüllt, verlöre sonst echte Eingaben
    if id_ is None or reason:
        return _form(request, p, f, 409, note=reason or "expired", given=given)
    schema = p.manifest.collections[f.collection].schema_
    data = read(f, schema, given)
    if issues := [*_not_offered(f, given), *validate(schema, data)]:
        return _form(request, p, f, 422, given=given, issues=issues)
    with tx() as conn:  # eigene Transaktion: Der Versuch zählt, auch wenn danach etwas scheitert
        hit = login_email.over_limit(conn, "form_ip", _source(request))
        hit = login_email.over_limit(conn, "form", f"{p.id}|{f.id}") or hit
    if hit:
        return _form(request, p, f, 429, note="limit", given=given)
    with tx() as conn:
        out = conn.execute(text("SELECT cf_plugin_submit(:i, :p, :f, :c, CAST(:d AS jsonb))"), {
            "i": id_, "p": p.id, "f": f.id, "c": fingerprint(p.manifest, f),
            "d": json.dumps(data, ensure_ascii=False)}).scalar_one()
        if out == "first":
            emit(conn, "PluginSubmitted", "plugin", p.id, None, {"form": f.id})
    if out == "closed":
        return _missing(request)
    if out == "full":
        return _form(request, p, f, 503, note="limit", given=given)
    loc = request_locale(request)
    return _page(request, "done", form_title=_text(f.title, loc), done=_text(f.done, loc))


# ---------------------------------------------------------------- Prüfen (in der App)


class SubmissionOut(BaseModel):
    id: UUID
    data: dict[str, Any]
    created_at: datetime
    expires_at: datetime


class SubmissionsOut(BaseModel):
    """Je Formular, das die Person prüft, auch ohne wartende"""

    id: str
    title: dict[str, str]
    fields: list[dict[str, Any]]
    waiting: list[SubmissionOut]


def reviewed(m: Manifest, roles: frozenset[str]) -> list[PublicForm]:
    return [f for f in m.public_forms if roles & set(f.review)]


def waiting(conn: Connection, p: Plugin, roles: frozenset[str]) -> int | None:
    """Wartende Einsendungen; None: Die Person prüft hier nichts"""
    if not reviewed(p.manifest, roles):
        return None
    return conn.execute(text("SELECT count(*) FROM plugin_submission WHERE plugin_id = :p"), {"p": p.id}).scalar_one()


def _app_only(u: PluginUser) -> None:
    if u.via != "app":  # eine Seite des Plugins liest nur, was übernommen ist
        raise Problem(403, "app_required", "Das geht nur aus der App")


@router.get("", summary="Wartende Einsendungen aus öffentlichen Formularen")
def pending(u: CurrentPluginUser) -> list[SubmissionsOut]:
    _app_only(u)
    with plugin_tx(u) as conn:
        roles = registry.roles(conn, u.plugin.id, u.member_id)
        rows = conn.execute(text("""SELECT id, form, data, created_at, expires_at FROM plugin_submission
                                    WHERE plugin_id = :p ORDER BY created_at"""), {"p": u.plugin.id}).all()
    schemas = {name: c.schema_["properties"] for name, c in u.plugin.manifest.collections.items()}
    shown = {"field", "label", "options"}
    return [SubmissionsOut(id=f.id, title=f.title.model_dump(exclude_none=True),
                           fields=[{**x.model_dump(mode="json", exclude_none=True, include=shown),
                                    "schema": schemas[f.collection][x.field]} for x in f.fields],
                           waiting=[SubmissionOut.model_validate(r._asdict()) for r in rows if r.form == f.id])
            for f in reviewed(u.plugin.manifest, roles)]


def _take(conn: Connection, u: PluginUser, id_: UUID):
    """Gleichzeitig entscheiden geht nur einmal: Wer die Zeile löscht, hat entschieden."""
    r = conn.execute(text("DELETE FROM plugin_submission WHERE id = :i AND plugin_id = :p RETURNING form, data"),
                     {"i": id_, "p": u.plugin.id}).one_or_none()
    if r is None:
        raise Problem(404, "submission_not_found", "Diese Einsendung gibt es nicht mehr")
    return r


@router.post("/{submission}/accept", summary="Einsendung übernehmen: Daraus wird ein Datensatz")
def accept(submission: UUID, u: CurrentPluginUser) -> dict[str, UUID]:
    """Schreibt als diese Person, mit allen Prüfungen wie bei einem eigenen Eintrag. Scheitert das, wartet
    sie weiter."""
    _app_only(u)
    with plugin_tx(u) as conn:
        records._as_app(conn)
        r = _take(conn, u, submission)
        form = next(f for f in u.plugin.manifest.public_forms if f.id == r.form)
        record, _ = records.create(conn, u, form.collection, Owner("club", None), r.data, id=submission)
        audit.write(conn, u.member_id, "plugin_submission.accept", "plugin", u.plugin.id, note=u.plugin.slug,
                    after={"form": form.id, "record": str(record.id)})
    return {"id": record.id}


@router.delete("/{submission}", summary="Einsendung ablehnen und löschen")
def reject(submission: UUID, u: CurrentPluginUser) -> dict:
    _app_only(u)
    with plugin_tx(u) as conn:
        r = _take(conn, u, submission)
        audit.write(conn, u.member_id, "plugin_submission.reject", "plugin", u.plugin.id, note=u.plugin.slug,
                    after={"form": r.form})
    return {}
