import logging
import re
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from . import (
    app_account,
    archive,
    auth,
    auth_providers,
    chats,
    club_admin,
    club_config,
    club_font,
    club_roles,
    commands,
    config_history,
    diagnose,
    drive,
    event_history,
    events,
    files,
    gcal,
    google_groups,
    group_files,
    ical,
    image_approval,
    integrations,
    keys,
    live_location,
    login_broker,
    login_email,
    mail,
    manifest,
    meet,
    members_admin,
    moderation,
    news,
    participants,
    poll_results,
    privacy,
    profile,
    push,
    push_gateway,
    receipts,
    screens,
    search,
    second_factor,
    service_events,
    version,
    videos,
    web_calendars,
    webapp,
    wordfilter,
)
from .auth import CurrentPrincipal
from .body_budget import BodyBudget
from .config import SERVER_VERSION, settings
from .db import tx
from .errors import INVALID, Problem, RateLimited, problem_handler, push_locale, readable, reset_locale
from .i18n import request_locale
from .oidc import clients as oidc_clients
from .oidc import provider as oidc_provider
from .personal import api as personal_api
from .personal import keys as personal_keys
from .personal import mcp as personal_mcp
from .personal import oauth as personal_oauth
from .plugins import admin as plugin_admin
from .plugins import api as plugin_api
from .plugins import bridge as plugin_bridge
from .plugins import chat as plugin_chat
from .plugins import files as plugin_files
from .plugins import handoff as plugin_handoff
from .plugins import public_form as plugin_public_form
from .plugins import records as plugin_records
from .plugins import serve as plugin_serve
from .plugins import stats as plugin_stats
from .plugins import transfer as plugin_transfer
from .plugins.notices import Limited as NotifyLimited


class RedactTokens(logging.Filter):
    """Zugriffslog ohne Geheimnisse aus der URL: Export-Link (`token=`), Abmelde-Link (`t=`), signierte Datei-Links
    (`sig=`), OIDC-Rückkehr (`code=`, `state=`), Abmelden aus Apps
    (`id_token_hint=`), Anmelden an Apps (`login_hint=`, oft die Mailadresse), Kalender-Abo (`/ical/<token>`),
    Bildschirm (`/screen/<token>`), Kalender für die Website (`/embed/calendar/<token>`)."""

    PATTERNS = ((re.compile(r"([?&](?:t|token|sig|code|state|id_token_hint|login_hint)=)[^&#]*"), r"\1***"),
                (re.compile(r"(/ical/)[^/?#]+"), r"\1***.ics"), (re.compile(r"(/screen/)[^/?#]+"), r"\1***"),
                (re.compile(r"(/embed/calendar/)[^/?#]+"), r"\1***"),
                # Key oder Token, die nur in die Kopfzeile gehören und trotzdem in der URL stehen
                (re.compile(r"(cf[akors]_)[\w-]+"), r"\1***"))

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            path = args[2]
            for pat, repl in self.PATTERNS:
                path = pat.sub(repl, path)
            record.args = (*args[:2], path, *args[3:])
        return True


logging.getLogger("uvicorn.access").addFilter(RedactTokens())


@asynccontextmanager
async def lifespan(app: FastAPI):
    keys.check_secret_key()  # ohne gültigen CF_SECRET_KEY nicht starten (fälschbare Signaturen)
    # Schlüssel legt nur die API an; Worker und tests lesen /keys nur
    keys.signing_key()
    keys.vapid_key()
    keys.drop_old_oidc_keys()  # legt den ersten an
    files.ensure_bucket()  # Anhänge: Bucket anlegen, falls er fehlt (VaultS3); ohne S3 nichts
    if settings.maps.problem:  # Karten nur vom eigenen Server; sonst ohne Karte (Manifest `maps: false`)
        logging.getLogger("clubforge.maps").warning("Karte abgeschaltet: %s", settings.maps.problem)
    stop = threading.Event()
    push_gateway.start(stop)
    async with personal_mcp.serving(app):
        yield
    stop.set()


app = FastAPI(title="Clubforge", version=SERVER_VERSION, docs_url="/api/docs", openapi_url="/api/openapi.json",
              lifespan=lifespan, responses={422: INVALID})


@app.middleware("http")
async def _request_locale(request: Request, call_next):
    """Sprache für Problem-Texte und Validatoren. Gilt auch für die eingehängte Integrations-API."""
    token = push_locale(request_locale(request))
    try:
        return await call_next(request)
    finally:
        reset_locale(token)


app.add_middleware(BodyBudget)  # innerhalb von CORS, sonst sähe die Desktop-App statt der Antwort einen Netzfehler

# Desktop-App (SPEC-desktop § 2.3): eigene Herkunft, Anmeldung per Bearer-Token wie die Handy-App. Ohne
# `allow_credentials`: Die Cookie-Sitzung des Webs und ihr CSRF-Schutz (X-CF-CSRF) gelten für diese Herkunft nicht.
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.desktop_origins),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "Accept-Language", "Idempotency-Key"],
    expose_headers=["Content-Disposition", "Retry-After"],
    max_age=3600,
)

app.add_exception_handler(Problem, problem_handler)
app.add_exception_handler(RateLimited, personal_api.rate_limited)
app.add_exception_handler(NotifyLimited, integrations.notify_limited)


@app.exception_handler(RequestValidationError)
async def _invalid_input(request: Request, exc: RequestValidationError):
    """Ungültige Anfrage an REST-Endpunkte als Problem mit lesbarem Text statt der rohen Liste von FastAPI."""
    return await problem_handler(request, Problem(422, "invalid_input", readable(list(exc.errors()))))


app.include_router(auth.router)
# Anmeldewege (SPEC-anmeldung): OIDC-Anbieter, Link per Mail, Verwaltung, Profil › Anmeldewege
app.include_router(login_broker.router)
app.include_router(second_factor.router)
app.include_router(second_factor.admin_router)
app.include_router(login_email.router)
app.include_router(auth_providers.router)
app.include_router(auth_providers.me_router)
app.include_router(meet.router)
app.include_router(commands.router)
app.include_router(search.router)
app.include_router(screens.router)
app.include_router(screens.page_router)
app.include_router(web_calendars.router)
app.include_router(web_calendars.page_router)
app.include_router(ical.router, dependencies=[club_config.module_gate("ical")])
app.include_router(events.router)
app.include_router(archive.router)
app.include_router(chats.router)
app.include_router(profile.router)
app.include_router(manifest.router)
# Web-App-Manifest und App-Symbole je Verein (PWA installieren)
app.include_router(webapp.router)
app.include_router(version.router)
app.include_router(push.router)
app.include_router(mail.router)
app.include_router(moderation.router)
app.include_router(image_approval.router)
app.include_router(wordfilter.router)
app.include_router(integrations.router)
app.include_router(plugin_admin.router)
app.include_router(plugin_transfer.router)
app.include_router(plugin_api.router)
app.include_router(plugin_records.router)
app.include_router(plugin_files.router)
# Integrations-API: eigene Anwendung mit eigener OpenAPI-Beschreibung (/api/v1/integration/openapi.json)
app.mount("/api/v1/integration", service_events.api)  # mit den Endpunkten aus service_events
app.include_router(participants.router)
app.include_router(event_history.router)
app.include_router(receipts.router)
app.include_router(live_location.router)  # Modul-Schalter je Route: Beenden geht immer
app.include_router(poll_results.router, dependencies=[club_config.module_gate("polls")])
app.include_router(google_groups.router)
app.include_router(gcal.router, dependencies=[club_config.module_gate("gcal")])
app.include_router(config_history.router)
app.include_router(drive.router, dependencies=[club_config.module_gate("drive")])
app.include_router(group_files.router, dependencies=[club_config.module_gate("drive")])
app.include_router(news.router, dependencies=[club_config.module_gate("news")])
# ohne S3 antwortet files selbst mit 503 `attachments_off`; der Schalter der Verwaltung gilt zusätzlich
app.include_router(files.router, dependencies=[club_config.module_gate("attachments", switch_only=True)])
app.include_router(videos.router)  # prüft das Modul `videos` selbst, zusammen mit der Größe
# Admin-Bereich (F-ADM): Mitglieder, Logos
app.include_router(club_admin.router)
app.include_router(club_roles.router)
app.include_router(club_font.router)
# Mitgliederquelle (F-ADM-04): easyVerein/CSV, Probelauf, Konflikte
app.include_router(members_admin.router)
app.include_router(privacy.router)
# Plugin-System (ADR 0004): Brücke, Profil › Plugins, Dateien der Pakete
app.include_router(plugin_bridge.router)
app.include_router(plugin_stats.router)
app.include_router(plugin_bridge.me_router)
app.include_router(plugin_chat.router)
app.include_router(plugin_public_form.router)
app.include_router(plugin_public_form.page_router)
app.include_router(plugin_handoff.router)  # vor plugin_serve, das unter /plugins/ alles übrige beantwortet
app.include_router(plugin_serve.router)
app.include_router(app_account.router)
# Versionen im Einsatz und Fehlerberichte
app.include_router(diagnose.router)
# Programme handeln als die Person (Entwurf 0.9): Keys, Freigabe, Funktionen
app.include_router(personal_keys.me_router)
app.include_router(personal_keys.admin_router)
app.include_router(personal_api.router)
app.include_router(personal_mcp.router)
app.include_router(personal_oauth.router)
# clubforge als Anmeldedienst für andere Apps des Vereins (docs/apps)
app.include_router(oidc_provider.router)
app.include_router(oidc_clients.router)
app.include_router(oidc_clients.me_router)


@app.get("/api/v1/healthz")
def healthz() -> dict:
    return {"ok": True}


@app.get("/api/v1/readyz")
def readyz() -> dict:
    with tx() as conn:
        conn.execute(text("SELECT 1"))
    return {"ok": True}


@app.get("/api/v1/me")
def me(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        m = conn.execute(text("SELECT id, display_name, first_name, last_name, is_club_admin FROM member WHERE id = :id"),  # noqa: E501
                         {"id": p.member_id}).one()
    return {**{k: str(v) if k == "id" else v for k, v in m._mapping.items()}, "session_id": str(p.session_id)}
