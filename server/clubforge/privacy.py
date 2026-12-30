"""Datenschutz in der API (SPEC.md § 10.5, SPEC-v2 § 3.7): Löschanfrage, Datenexport, öffentliche Seiten.

- „Konto und Daten löschen“: Konten legt der Verein an, nicht die App. Die Anfrage geht an die Vereins-Admins (Glocke
  und Mail, Audit-Log), die sie in der Mitgliederverwaltung umsetzen; 30 Tage nach dem Austritt anonymisiert der
  Worker (lifecycle). Online über REST (Command-Katalog: `account.request_deletion` ohne Offline).
- Datenexport: Die API legt einen Auftrag an und wartet kurz auf den Worker; kleine Exporte sind so sofort fertig,
  große melden sich mit der Glocke. Der Export liegt 48 Stunden bereit. Der Download-Link ist signiert, damit ihn auch
  die native App im Browser öffnen kann, und gilt 10 Minuten (die App holt beim Tippen einen neuen). Höchstens ein
  laufender und drei Exporte in 24 Stunden.
- /privacy und /delete-account: öffentliche Seiten ohne Anmeldung (Google Play verlangt eine Webseite zur
  Kontolöschung), Inhalt aus der Vereinskonfiguration; hat der Verein eigene Seiten, leiten sie dorthin weiter.
  /datenschutz und /konto-loeschen bleiben gültig: Sie sind außerhalb hinterlegt (Google-Anmeldung, Stores).
"""

import asyncio
import base64
import hashlib
import hmac
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from jinja2 import Environment, FileSystemLoader, select_autoescape
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from . import audit, authz, club_config, club_font, markdown
from .auth import CurrentPrincipal
from .chats import _iso
from .config import CUSTOM_FONT, settings
from .db import tx
from .errors import Problem, say
from .i18n import request_locale, t
from .ids import uuid7
from .outbox import emit
from .push import gateway_host

router = APIRouter()

EXPORT_WAIT_S = 6.0
EXPORTS_PER_DAY = 3
LINK_TTL_S = 600  # Gültigkeit eines Download-Links (Review 2026-10, wie die URLs von Anhängen)


def _admin(conn: Connection, p) -> None:
    if not authz.db_is_club_admin(conn, p.member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


# ---------------------------------------------------------------- Löschanfrage


class DeletionIn(BaseModel):
    erase_messages: bool = False
    note: str | None = Field(default=None, max_length=1000)


class DoneIn(BaseModel):
    note: str | None = Field(default=None, max_length=1000)


def _request_out(r) -> dict:
    return {"id": str(r.id), "erase_messages": r.erase_messages, "note": r.note, "status": r.status,
            "created_at": _iso(r.created_at), "done_at": _iso(r.done_at), "admin_note": r.admin_note}


@router.get("/api/v1/me/deletion-request")
def my_deletion_request(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        r = conn.execute(text("""SELECT * FROM deletion_request WHERE member_id = :m
                                 ORDER BY (status = 'open') DESC, created_at DESC LIMIT 1"""),
                         {"m": p.member_id}).one_or_none()
    return {"request": _request_out(r) if r else None}


@router.post("/api/v1/me/deletion-request")
def request_deletion(body: DeletionIn, p: CurrentPrincipal) -> dict:
    note = (body.note or "").strip() or None
    with tx(p.member_id) as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_deletion_request'), hashtext(:m))"),
                     {"m": str(p.member_id)})
        open_ = conn.execute(text("SELECT * FROM deletion_request WHERE member_id = :m AND status = 'open'"),
                             {"m": p.member_id}).one_or_none()
        if open_ is None:
            rid = uuid7()
            # Anfragen und Zurückziehen im Wechsel: Mail und Glocke höchstens einmal je Stunde, die Liste zeigt alles
            told = conn.execute(text("""SELECT 1 FROM deletion_request WHERE member_id = :m
                                          AND created_at > now() - interval '1 hour' LIMIT 1"""),
                                {"m": p.member_id}).first()
            conn.execute(text("""INSERT INTO deletion_request (id, member_id, erase_messages, note)
                                 VALUES (:id, :m, :e, :n)"""),
                         {"id": rid, "m": p.member_id, "e": body.erase_messages, "n": note})
            if not told:
                emit(conn, "DeletionRequested", "member", p.member_id, p.member_id,
                     {"request_id": rid, "erase_messages": body.erase_messages})
            audit.write(conn, p.member_id, "deletion_request.create", "member", p.member_id,
                        after={"erase_messages": body.erase_messages})
        else:
            rid = open_.id
            conn.execute(text("""UPDATE deletion_request SET erase_messages = :e, note = :n, updated_at = now()
                                 WHERE id = :id"""), {"e": body.erase_messages, "n": note, "id": rid})
            if open_.erase_messages != body.erase_messages:
                audit.write(conn, p.member_id, "deletion_request.update", "member", p.member_id,
                            before={"erase_messages": open_.erase_messages},
                            after={"erase_messages": body.erase_messages})
        r = conn.execute(text("SELECT * FROM deletion_request WHERE id = :id"), {"id": rid}).one()
    return {"request": _request_out(r)}


@router.delete("/api/v1/me/deletion-request")
def withdraw_deletion(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        rid = conn.execute(text("""UPDATE deletion_request SET status = 'withdrawn', updated_at = now()
                                   WHERE member_id = :m AND status = 'open' RETURNING id"""),
                           {"m": p.member_id}).scalar()
        if rid is None:
            raise Problem(404, "not_found", "Keine offene Löschanfrage")
        audit.write(conn, p.member_id, "deletion_request.withdraw", "member", p.member_id)
    return {"withdrawn": True}


@router.get("/api/v1/admin/deletion-requests")
def admin_deletion_requests(p: CurrentPrincipal, status: Literal["open", "all"] = "open") -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        rows = conn.execute(text("""
            SELECT d.*, m.display_name, m.first_name, m.last_name, m.status AS member_status, m.deactivated_at,
                   m.anonymized_at, pv.external_id
            FROM deletion_request d JOIN member m ON m.id = d.member_id
            LEFT JOIN cf_member_private() pv ON pv.id = m.id
            WHERE :all OR d.status = 'open' ORDER BY (d.status = 'open') DESC, d.created_at DESC LIMIT 200"""),
            {"all": status == "all"}).all()
    return {"requests": [{
        **_request_out(r), "member_id": str(r.member_id), "name": f"{r.first_name} {r.last_name}".strip(),
        "display_name": r.display_name, "member_status": r.member_status, "external_id": r.external_id,
        "deactivated_at": _iso(r.deactivated_at), "anonymized_at": _iso(r.anonymized_at),
        "anonymize_at": _iso(r.deactivated_at + timedelta(days=30)) if r.deactivated_at and not r.anonymized_at
        else None} for r in rows]}


@router.post("/api/v1/admin/deletion-requests/{request_id}/done")
def admin_deletion_done(request_id: UUID, body: DoneIn, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        r = conn.execute(text("""UPDATE deletion_request SET status = 'done', done_at = now(), done_by = :a,
                                   admin_note = :n, updated_at = now()
                                 WHERE id = :id AND status = 'open' RETURNING member_id"""),
                         {"a": p.member_id, "n": (body.note or "").strip() or None, "id": request_id}).one_or_none()
        if r is None:
            raise Problem(404, "not_found", "Keine offene Löschanfrage")
        audit.write(conn, p.member_id, "deletion_request.done", "member", r.member_id, note=body.note)
    return {"done": True}


# ---------------------------------------------------------------- Datenexport


def _mac(export_id: UUID, exp: int) -> str:
    if not settings.secret_key:
        raise RuntimeError("CF_SECRET_KEY fehlt")
    key = hashlib.sha256(b"clubforge-export|" + settings.secret_key.encode()).digest()
    mac = hmac.new(key, f"{export_id}|{exp}".encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).decode().rstrip("=")


def _sign(export_id: UUID, now: float | None = None) -> str:
    """Link-Token mit Ablauf: Der Export bleibt 48 Stunden liegen, ein Link gilt aber nur LINK_TTL lang. Die App holt
    ihn beim Tippen frisch (`GET /me/export`); ein weitergeleiteter oder mitgeloggter Link ist danach wertlos."""
    exp = int(now if now is not None else time.time()) + LINK_TTL_S
    return f"{exp}.{_mac(export_id, exp)}"


def _job_out(j) -> dict:
    ready = j.status == "ready" and j.expires_at and j.expires_at > datetime.now(UTC)
    return {"id": str(j.id), "status": "expired" if j.status == "ready" and not ready else j.status, "size": j.size,
            "created_at": _iso(j.created_at), "finished_at": _iso(j.finished_at), "expires_at": _iso(j.expires_at),
            "download_url": f"/api/v1/exports/{j.id}/download?token={_sign(j.id)}" if ready else None}


JOB_COLS = "id, status, size, created_at, finished_at, expires_at"


@router.get("/api/v1/me/export")
def my_exports(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        rows = conn.execute(text(f"SELECT {JOB_COLS} FROM export_job WHERE member_id = :m "
                                 "ORDER BY created_at DESC LIMIT 10"), {"m": p.member_id}).all()
    return {"exports": [_job_out(r) for r in rows]}


def _queue_export(member_id: UUID) -> UUID:
    with tx(member_id) as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_export'), hashtext(:m))"),
                     {"m": str(member_id)})
        recent = conn.execute(text("""SELECT count(*) FILTER (WHERE status IN ('queued', 'running')) AS pending,
                                             count(*) AS total
                                      FROM export_job
                                      WHERE member_id = :m AND created_at > now() - interval '1 day'"""),
                              {"m": member_id}).one()
        if recent.pending:
            raise Problem(409, "export_pending", "Ein Export wird gerade erstellt")
        if recent.total >= EXPORTS_PER_DAY:
            raise Problem(429, "rate_limited",
                          say("detail.export_limit", "Höchstens {max} Exporte in 24 Stunden", max=EXPORTS_PER_DAY))
        jid = uuid7()
        conn.execute(text("INSERT INTO export_job (id, member_id) VALUES (:id, :m)"), {"id": jid, "m": member_id})
        conn.execute(text("SELECT pg_notify('cf_outbox', '')"))  # weckt den Worker
    return jid


def _export_job(member_id: UUID, jid: UUID):
    with tx(member_id) as conn:
        return conn.execute(text(f"SELECT {JOB_COLS} FROM export_job WHERE id = :id"), {"id": jid}).one()


@router.post("/api/v1/me/export")
async def request_export(p: CurrentPrincipal) -> dict:
    jid = await run_in_threadpool(_queue_export, p.member_id)
    # kurz warten: kleine Exporte sind dann schon fertig, große melden sich über die Glocke. Das Warten belegt
    # keinen Faden des Threadpools, nur die DB-Abfragen.
    deadline = time.monotonic() + EXPORT_WAIT_S
    while True:
        j = await run_in_threadpool(_export_job, p.member_id, jid)
        if j.status not in ("queued", "running") or time.monotonic() > deadline:
            return _job_out(j)
        await asyncio.sleep(0.25)


@router.get("/api/v1/exports/{export_id}/download", include_in_schema=False)
def download_export(export_id: UUID, token: str) -> Response:
    exp_raw, _, mac = token.partition(".")
    exp = int(exp_raw) if exp_raw.isascii() and exp_raw.isdigit() and len(exp_raw) <= 12 else 0
    if not exp or not hmac.compare_digest(mac.encode(), _mac(export_id, exp).encode()):  # Bytes: Nicht-ASCII → 403
        raise Problem(403, "invalid_token", "Der Link ist ungültig")
    if exp < time.time():
        raise Problem(410, "link_expired",
                      "Der Link ist abgelaufen; bitte in der App erneut auf „Herunterladen“ tippen")
    with tx() as conn:
        f = conn.execute(text("SELECT member_id, data, created_at FROM cf_export_file(:id)"),
                         {"id": export_id}).one_or_none()
    if f is None:
        raise Problem(410, "export_expired", "Der Export ist abgelaufen; bitte in der App neu anfordern")
    name = f"datenexport-{f.created_at.astimezone(UTC):%Y-%m-%d}.zip"
    return Response(bytes(f.data), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store",
                             "Referrer-Policy": "no-referrer"})


# ---------------------------------------------------------------- Öffentliche Seiten


def _env() -> Environment:
    return Environment(loader=FileSystemLoader(Path(__file__).parent / "templates"),
                       autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)


def _drive_on(on: dict[str, bool]) -> bool:
    """Modul an und Konto verbunden, erst dann geht etwas an Google Drive."""
    if not on["drive"]:
        return False
    with tx() as conn:
        return bool(conn.execute(text("SELECT cf_drive_connected()")).scalar_one())


def legal_context(cfg: dict | None = None, locale: str = "de") -> dict:
    """Werte für die Standardtexte aus der Verwaltung (`legal`), sonst aus den Startwerten (CF_*). Fehlende Angaben
    zeigen die Vorlagen als sichtbaren Platzhalter in eckigen Klammern. Die Ergänzung des Vereins gibt es je Sprache;
    fehlt die englische, steht die deutsche auf der englischen Seite (mit `lang="de"`)."""
    s = settings
    cfg = club_config.cached() if cfg is None else cfg
    v = club_config.legal(cfg, s)
    on = club_config.modules(cfg)
    contact = v["contact"].strip()
    own = v["privacy_text"].get(locale) or v["privacy_text"].get("de")
    own_lang = locale if v["privacy_text"].get(locale) else "de"
    # Vereinsname wie im Manifest: Marke aus der Verwaltung vor CF_CLUB_NAME
    return {"club": (cfg.get("brand") or {}).get("name") or s.club_name,
            "address_lines": [x.strip() for x in v["address"].splitlines() if x.strip()],
            "contact": contact, "contact_is_mail": "@" in contact and " " not in contact,
            # Google Meet hat keinen Schalter, und ob ein Konto verbunden ist, lesen nur Admins: Der Satz ist bedingt
            **{m: on[m] for m in ("link_previews", "attendance", "gcal")}, "drive": _drive_on(on),
            "push_gateway": gateway_host(),
            "hosting": v["hosting"], "imprint": v["imprint_url"] or None, "host": s.host,
            "privacy_url": v["privacy_url"] or "/privacy",
            "deletion_url": v["account_deletion_url"] or "/delete-account",
            "own_text": markdown.to_html(own, heading_offset=2) if own else None, "own_lang": own_lang,
            # Schrift der Instanz, wenn der Verein sie gewählt hat (Caddy erlaubt dafür font-src 'self')
            "font_css": club_font.font_face_css()
            if club_font.effective(cfg.get("brand") or {}, s.club) == CUSTOM_FONT else ""}


def _legal_locale(request: Request) -> str:
    """`?lang=en|de` gewinnt, sonst Accept-Language. Ohne Angabe bleibt die Seite Deutsch."""
    lang = request.query_params.get("lang")
    if lang in ("de", "en"):
        return lang
    return request_locale(request)


def _page(template: str, locale: str, cfg: dict | None = None) -> HTMLResponse:
    name = template
    if locale == "en":
        name = template.removesuffix(".html") + ".en.html"
    ctx = legal_context(cfg, locale)
    ctx.update({
        "lang": locale,
        "privacy_label": t(locale, "legal.privacy", "Datenschutz"),
        "deletion_label": t(locale, "legal.deletion", "Konto und Daten löschen"),
        "imprint_label": t(locale, "legal.imprint", "Impressum"),
    })
    return HTMLResponse(_env().get_template(name).render(**ctx),
                        headers={"Cache-Control": "public, max-age=300"})


@router.get("/privacy", include_in_schema=False)
@router.get("/datenschutz", include_in_schema=False)
def privacy_page(request: Request) -> Response:
    if url := club_config.legal(club_config.cached())["privacy_url"]:
        return RedirectResponse(url, status_code=302)
    return _page("datenschutz.html", _legal_locale(request))


@router.get("/delete-account", include_in_schema=False)
@router.get("/konto-loeschen", include_in_schema=False)
def deletion_page(request: Request) -> Response:
    if url := club_config.legal(club_config.cached())["account_deletion_url"]:
        return RedirectResponse(url, status_code=302)
    return _page("konto-loeschen.html", _legal_locale(request))
