"""Beispiel: eine kleine Vereins-App, die sich über clubforge anmeldet (docs/apps/README.md).

    pip install "authlib>=1.9" fastapi httpx itsdangerous joserfc python-multipart uvicorn
    ISSUER=https://verein.example.org/api/v1/oidc CLIENT_ID=app-… CLIENT_SECRET=cfs_… \
    APP_URL=http://localhost:8000 uvicorn app:app --port 8000

In clubforge einzutragen (Verwaltung › Apps), hier mit APP_URL http://localhost:8000:
    Startadresse                      http://localhost:8000/anmelden
    Rückleitung                       http://localhost:8000/anmelden/zurueck
    Rückleitung nach dem Abmelden     http://localhost:8000/
    Abmeldeadresse                    https://…/abgemeldet   (nur im Internet erreichbar, siehe Anleitung)
"""

import os
import secrets
import time
from html import escape
from typing import Annotated
from urllib.parse import urlencode

from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import FastAPI, Form, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from starlette.middleware.sessions import SessionMiddleware

ISSUER, CLIENT_ID = os.environ["ISSUER"], os.environ["CLIENT_ID"]
APP_URL = os.environ["APP_URL"].rstrip("/")
SECURE = APP_URL.startswith("https://")
MAX_AGE = 12 * 3600  # spätestens dann fragt die App clubforge neu
COOKIE = "kasse"

app = FastAPI()
# Nur für die Minuten zwischen Hinweg und Rückweg (state, nonce, PKCE); die Anmeldung selbst steht in SESSIONS
app.add_middleware(SessionMiddleware, secret_key=os.environ.get("APP_KEY") or secrets.token_urlsafe(32),
                   session_cookie="kasse_login", max_age=600, same_site="lax", https_only=SECURE)
clubforge = OAuth().register(
    "clubforge", client_id=CLIENT_ID, client_secret=os.environ["CLIENT_SECRET"],
    server_metadata_url=f"{ISSUER}/.well-known/openid-configuration",
    client_kwargs={"scope": "openid profile email", "code_challenge_method": "S256"})

# Anmeldungen auf dem Server, damit clubforge sie beenden kann. In einer echten App: eine Tabelle
SESSIONS: dict[str, dict] = {}


def current(request: Request) -> dict | None:
    s = SESSIONS.get(request.cookies.get(COOKIE, ""))
    return s if s and s["until"] > time.time() else None


def page(body: str, status: int = 200) -> HTMLResponse:
    return HTMLResponse(f'<!doctype html><html lang="de"><meta charset="utf-8"><title>Kasse</title>{body}', status)


@app.get("/")
def home(request: Request) -> Response:
    me = current(request)
    if me is None:
        return page('<h1>Kasse</h1><p id="out">Nicht angemeldet</p><a id="login" href="/anmelden">Anmelden</a>')
    # Was jemand darf, entscheidet die App anhand der Rollen aus clubforge
    may = "darf auszahlen" if "kasse" in me["roles"] else "darf nur einreichen"
    return page(f'<h1>Kasse</h1><p id="me">{escape(me["name"])} {may}</p>'
                '<form method="post" action="/abmelden"><button id="logout">Abmelden</button></form>')


@app.get("/anmelden")
async def login(request: Request) -> Response:
    return await clubforge.authorize_redirect(request, f"{APP_URL}/anmelden/zurueck")


@app.get("/anmelden/zurueck")
async def callback(request: Request) -> Response:
    try:
        token = await clubforge.authorize_access_token(request)  # prüft state, nonce, PKCE und das ID-Token
    except OAuthError as e:
        # z. B. access_denied: abgebrochen
        return page(f'<p id="error">Anmeldung nicht möglich: {escape(str(e.error))}</p>'
                    '<a href="/anmelden">Noch einmal</a>', 400)
    who = token["userinfo"]
    key = secrets.token_urlsafe(32)
    # Personen an `sub` erkennen, nie an Name oder E-Mail: Beides kann sich ändern oder fehlen
    SESSIONS[key] = {"sub": who["sub"], "sid": who["sid"], "name": who.get("name", "Mitglied"),
                     "roles": who.get("roles", []), "id_token": token["id_token"], "until": time.time() + MAX_AGE}
    out = RedirectResponse("/", 303)
    out.set_cookie(COOKIE, key, max_age=MAX_AGE, httponly=True, secure=SECURE, samesite="lax")
    return out


@app.post("/abmelden")
async def logout(request: Request) -> Response:
    """Hier abmelden und clubforge Bescheid geben; dort lässt sich auch die Vereinsanmeldung beenden."""
    s = SESSIONS.pop(request.cookies.get(COOKIE, ""), None)
    meta = await clubforge.load_server_metadata()
    where = "/" if s is None else meta["end_session_endpoint"] + "?" + urlencode(
        {"id_token_hint": s["id_token"], "post_logout_redirect_uri": f"{APP_URL}/"})
    out = RedirectResponse(where, 303)
    out.delete_cookie(COOKIE)
    return out


@app.post("/abgemeldet")
async def backchannel(logout_token: Annotated[str, Form()]) -> Response:
    """clubforge meldet: Diese Anmeldung gilt nicht mehr (Austritt, Sperre, Freigabe oder Rolle entzogen)."""
    try:
        keys = KeySet.import_key_set(await clubforge.fetch_jwk_set())
        token = jwt.decode(logout_token, keys, algorithms=["RS256"])
        c = token.claims
        fresh = c["iat"] - 60 <= time.time() <= c["exp"] + 60
        event = "http://schemas.openid.net/event/backchannel-logout" in c["events"]
        if c["iss"] != ISSUER or c["aud"] != CLIENT_ID or not fresh or not event or "nonce" in c \
                or token.header.get("typ") != "logout+jwt":
            raise ValueError("Inhalt")
    except (JoseError, KeyError, ValueError):
        return Response(status_code=400)
    for key in [k for k, s in SESSIONS.items() if s["sid"] == c["sid"]]:
        del SESSIONS[key]
    return Response(status_code=200, headers={"Cache-Control": "no-store"})
