"""Verwaltung › Apps und das Menü „Apps“.

Nur Vereins-Admins, nur online, nie als Command: Das Geheimnis stünde sonst in `command_log`. Die Antwort zeigt es genau
einmal, gespeichert ist der Hash. Audit nennt, dass es wechselte, nie den Wert.

Eine neue App hat keine Freigabe und bekommt keine Angaben: Beides schaltet der Admin bewusst ein."""

import re
import secrets
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from .. import access, audit, club_config, netguard
from ..access import Access
from ..auth import CurrentPrincipal
from ..config import oidc_extra_hosts
from ..db import tx
from ..errors import Problem
from ..ids import uuid7
from ..integrations import admin_tx, no_store, token_hash
from ..personal import RIGHTS, Right
from . import CLAIMS, MODULE, api, issuer

router = APIRouter(prefix="/api/v1/admin/apps", dependencies=[Depends(no_store)])
me_router = APIRouter(prefix="/api/v1/me/apps")

MAX_APPS, MAX_ROLES = 50, 30
SECRET_PREFIX = "cfs_"
Claim = Literal["name", "email", "roles", "groups", "external_id"]
Icon = Literal["app", "calendar", "wallet", "folder", "book", "message", "chart", "globe", "dumbbell", "camera"]
COLUMNS = """id, client_id, name, description, icon, start_url, redirect_uris, post_logout_redirect_uris,
             backchannel_logout_uri, require_pkce, claims, unconfirmed_email, api_rights, enabled, created_at"""

# ASCII ohne Leerraum, Anführungszeichen, Backslash, Fragment und Platzhalter: Alles andere lesen Browser, Python und
# die App womöglich verschieden
_PATH = r"(?:/[!$-)+-\[\]-~]*)?"
_HTTPS = re.compile(rf"https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{{1,5}})?{_PATH}")
_LOCAL = re.compile(rf"http://(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{{1,5}})?{_PATH}")


def is_local(uri: str) -> bool:
    return _LOCAL.fullmatch(uri) is not None


def check_uri(uri: str) -> str:
    """Adresse einer App: https, oder auf dem eigenen Rechner zum Entwickeln. Mit Pfad, denn verglichen wird
    zeichengleich, und ohne Schrägstrich schriebe jede Seite sie anders."""
    test = urlsplit(uri).netloc in oidc_extra_hosts() if uri.startswith("http://") else False
    if not (_HTTPS.fullmatch(uri) or is_local(uri) or test) or len(uri) > 500 or not urlsplit(uri).path:
        raise ValueError("Adressen beginnen mit https://, haben einen Pfad (mindestens „/“) und weder * noch #")
    return uri


Uri = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class AppIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""
    icon: Icon = "app"
    start_url: Uri
    redirect_uris: list[Uri] = Field(min_length=1, max_length=10)
    post_logout_redirect_uris: list[Uri] = Field(default_factory=list, max_length=10)
    backchannel_logout_uri: Uri | None = None
    require_pkce: bool = True
    claims: list[Claim] = Field(default_factory=list, max_length=5)
    unconfirmed_email: bool = False
    api_rights: list[Right] = Field(default_factory=list, max_length=4)  # höchstens das darf sie im Namen der Person
    enabled: bool = True

    @field_validator("start_url", "backchannel_logout_uri")
    @classmethod
    def _one(cls, v: str | None) -> str | None:
        return None if not v else check_uri(v)

    @field_validator("redirect_uris", "post_logout_redirect_uris")
    @classmethod
    def _many(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(check_uri(x) for x in v))

    @field_validator("claims")
    @classmethod
    def _claims(cls, v: list[str]) -> list[str]:
        return [c for c in CLAIMS if c in v]

    @field_validator("api_rights")
    @classmethod
    def _rights(cls, v: list[str]) -> list[str]:
        return [r for r in RIGHTS if r in v]

    @model_validator(mode="after")
    def _reachable(self) -> "AppIn":
        if not self.start_url:
            raise ValueError("Die Startadresse fehlt")
        if self.backchannel_logout_uri and netguard.url_problem(self.backchannel_logout_uri, oidc_extra_hosts()):
            raise ValueError("Die Abmeldeadresse muss im Internet über https auf Port 443 erreichbar sein")
        return self


class RoleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[a-z0-9_-]{1,40}$")]
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class RoleLabel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class RoleOut(BaseModel):
    id: UUID
    key: str
    label: str
    access: Access


class LogoutState(BaseModel):
    """Wie die Abmeldungen der letzten 30 Tage bei der App ankamen"""

    open: int
    failed: int
    last_error: str | None


class AppOut(BaseModel):
    id: UUID
    client_id: str
    name: str
    description: str
    icon: str
    start_url: str
    redirect_uris: list[str]
    post_logout_redirect_uris: list[str]
    backchannel_logout_uri: str | None
    require_pkce: bool
    claims: list[Claim]
    unconfirmed_email: bool
    api_rights: list[Right]
    enabled: bool
    created_at: datetime
    local: bool  # eine Adresse zeigt auf den eigenen Rechner: nur zum Entwickeln
    access: Access
    roles: list[RoleOut]
    people: int  # verschiedene Personen, die sich in den letzten 30 Tagen angemeldet haben
    logout: LogoutState


class Forgotten(BaseModel):
    app: str
    subject: str
    at: datetime


class AppsOut(BaseModel):
    enabled: bool  # Modul an
    issuer: str
    api_enabled: bool  # Modul „Zugriff für Programme“ an: Nur dann wirkt `api_rights`
    apps: list[AppOut]
    forgotten: list[Forgotten]  # Kennungen anonymisierter Personen: Die App löscht nicht von selbst


class SecretOut(BaseModel):
    app: AppOut
    client_secret: str  # nur in dieser Antwort


# ---------------------------------------------------------------- Lesen


def _out(conn: Connection, r) -> AppOut:
    roles = conn.execute(text("SELECT id, key, label FROM oidc_app_role WHERE app_id = :a ORDER BY key"),
                         {"a": r["id"]}).mappings().all()
    n = conn.execute(text("""SELECT count(*) FILTER (WHERE status = 'pending') AS open,
                                    count(*) FILTER (WHERE status = 'failed') AS failed,
                                    (array_agg(last_error ORDER BY updated_at DESC)
                                       FILTER (WHERE last_error IS NOT NULL AND status <> 'sent'))[1] AS last_error
                             FROM oidc_logout WHERE app_id = :a"""), {"a": r["id"]}).mappings().one()
    people = conn.execute(text("SELECT count(DISTINCT member_id) FROM oidc_login WHERE app_id = :a"),
                          {"a": r["id"]}).scalar_one()
    uris = [r["start_url"], *r["redirect_uris"], *r["post_logout_redirect_uris"]]
    return AppOut(**r, local=any(is_local(u) for u in uris), access=access.read(conn, access.APP, r["id"]),
                  roles=[RoleOut(**x, access=access.read(conn, access.APP_ROLE, x["id"])) for x in roles],
                  people=people, logout=LogoutState(**n))


def _get(conn: Connection, app: UUID, *, lock: bool = False) -> AppOut:
    r = conn.execute(text(f"SELECT {COLUMNS} FROM oidc_app WHERE id = :a AND deleted_at IS NULL"
                          f"{' FOR UPDATE' if lock else ''}"), {"a": app}).mappings().one_or_none()
    if r is None:
        raise Problem(404, "app_not_found", "Diese App gibt es nicht mehr")
    return _out(conn, r)


def _audited(a: AppOut) -> dict:
    return a.model_dump(mode="json", exclude={"access", "roles", "people", "logout", "local", "created_at", "id"})


@router.get("")
def overview(p: CurrentPrincipal) -> AppsOut:
    with admin_tx(p) as conn:
        rows = conn.execute(text(f"SELECT {COLUMNS} FROM oidc_app WHERE deleted_at IS NULL "
                                 "ORDER BY lower(name), id")).mappings().all()
        gone = conn.execute(text("""SELECT a.name AS app, f.subject, f.at FROM oidc_forgotten f
                                    JOIN oidc_app a ON a.id = f.app_id WHERE a.deleted_at IS NULL
                                    ORDER BY f.at DESC, f.subject LIMIT 200""")).mappings()
        return AppsOut(enabled=club_config.modules(club_config.load(conn))[MODULE], issuer=issuer(),
                       api_enabled=api.on(conn), apps=[_out(conn, r) for r in rows],
                       forgotten=[Forgotten(**r) for r in gone])


# ---------------------------------------------------------------- Schreiben


def _secret() -> str:
    return SECRET_PREFIX + secrets.token_urlsafe(32)


@router.post("", status_code=201)
def create(body: AppIn, p: CurrentPrincipal) -> SecretOut:
    raw, app = _secret(), uuid7()
    with admin_tx(p) as conn:
        club_config.require_module(conn, MODULE)
        if conn.execute(text("SELECT count(*) FROM oidc_app WHERE deleted_at IS NULL")).scalar_one() >= MAX_APPS:
            raise Problem(409, "too_many_apps", "Mehr als 50 Apps gehen nicht")
        conn.execute(text("""INSERT INTO oidc_app (id, client_id, secret_hash, name, description, icon, start_url,
                                                   redirect_uris, post_logout_redirect_uris, backchannel_logout_uri,
                                                   require_pkce, claims, unconfirmed_email, api_rights, enabled)
                             VALUES (:id, :client_id, :secret, :name, :description, :icon, :start_url, :redirect_uris,
                                     :post_logout_redirect_uris, :backchannel_logout_uri, :require_pkce, :claims,
                                     :unconfirmed_email, :api_rights, :enabled)"""),
                     {**body.model_dump(), "id": app, "client_id": f"app-{secrets.token_hex(8)}",
                      "secret": token_hash(raw)})
        out = _get(conn, app)
        audit.write(conn, p.member_id, "app.create", "oidc_app", app, after=_audited(out))
        return SecretOut(app=out, client_secret=raw)


@router.put("/{app}")
def update(app: UUID, body: AppIn, p: CurrentPrincipal) -> AppOut:
    with admin_tx(p) as conn:
        before = _get(conn, app, lock=True)
        conn.execute(text("""UPDATE oidc_app SET name = :name, description = :description, icon = :icon,
                               start_url = :start_url, redirect_uris = :redirect_uris,
                               post_logout_redirect_uris = :post_logout_redirect_uris,
                               backchannel_logout_uri = :backchannel_logout_uri, require_pkce = :require_pkce,
                               claims = :claims, unconfirmed_email = :unconfirmed_email, api_rights = :api_rights,
                               enabled = :enabled,
                               updated_at = now() WHERE id = :id"""), {**body.model_dump(), "id": app})
        after = _get(conn, app)
        if _audited(before) != _audited(after):
            audit.write(conn, p.member_id, "app.update", "oidc_app", app, before=_audited(before),
                        after=_audited(after))
        return after


@router.post("/{app}/secret")
def new_secret(app: UUID, p: CurrentPrincipal) -> SecretOut:
    """Neues Geheimnis; das alte gilt ab sofort nicht mehr. Wer angemeldet ist, bleibt es."""
    raw = _secret()
    with admin_tx(p) as conn:
        out = _get(conn, app, lock=True)
        conn.execute(text("UPDATE oidc_app SET secret_hash = :h, updated_at = now() WHERE id = :a"),
                     {"h": token_hash(raw), "a": app})
        audit.write(conn, p.member_id, "app.secret", "oidc_app", app, note=out.name)
        return SecretOut(app=out, client_secret=raw)


@router.delete("/{app}", status_code=204)
def delete(app: UUID, p: CurrentPrincipal) -> None:
    """Ab sofort kennt clubforge die App nicht mehr. Die Zeile räumt der Worker weg, sobald sie alle abgemeldet hat."""
    with admin_tx(p) as conn:
        before = _get(conn, app, lock=True)
        conn.execute(text("UPDATE oidc_app SET deleted_at = now(), enabled = false WHERE id = :a"), {"a": app})
        audit.write(conn, p.member_id, "app.delete", "oidc_app", app, before=_audited(before))


@router.put("/{app}/access")
def set_access(app: UUID, body: Access, p: CurrentPrincipal) -> Access:
    with admin_tx(p) as conn:
        access.write(conn, p.member_id, access.APP, body, app)
        return access.read(conn, access.APP, app)


# ---------------------------------------------------------------- Rollen


def _role(conn: Connection, app: UUID, role: UUID) -> dict:
    r = conn.execute(text("SELECT id, key, label FROM oidc_app_role WHERE id = :r AND app_id = :a"),
                     {"r": role, "a": app}).mappings().one_or_none()
    if r is None:
        raise Problem(404, "app_role_not_found", "Diese Rolle gibt es in der App nicht mehr")
    return dict(r)


@router.post("/{app}/roles", status_code=201)
def add_role(app: UUID, body: RoleIn, p: CurrentPrincipal) -> AppOut:
    with admin_tx(p) as conn:
        a = _get(conn, app, lock=True)
        if len(a.roles) >= MAX_ROLES:
            raise Problem(409, "too_many_roles", "Mehr als 30 Rollen je App gehen nicht")
        role = uuid7()
        try:
            with conn.begin_nested():
                conn.execute(text("INSERT INTO oidc_app_role (id, app_id, key, label) VALUES (:i, :a, :k, :l)"),
                             {"i": role, "a": app, "k": body.key, "l": body.label})
        except IntegrityError:
            raise Problem(409, "app_role_exists", "Diese Rolle gibt es in der App schon") from None
        audit.write(conn, p.member_id, "app.role_create", "oidc_app", app, note=a.name, after=body.model_dump())
        return _get(conn, app)


@router.put("/{app}/roles/{role}")
def rename_role(app: UUID, role: UUID, body: RoleLabel, p: CurrentPrincipal) -> AppOut:
    """Nur die Bezeichnung: Den Schlüssel kennt die App."""
    with admin_tx(p) as conn:
        a, before = _get(conn, app, lock=True), _role(conn, app, role)
        if before["label"] != body.label:
            conn.execute(text("UPDATE oidc_app_role SET label = :l WHERE id = :r"), {"l": body.label, "r": role})
            audit.write(conn, p.member_id, "app.role_update", "oidc_app", app, note=a.name,
                        before={"key": before["key"], "label": before["label"]},
                        after={"key": before["key"], "label": body.label})
        return _get(conn, app)


@router.delete("/{app}/roles/{role}")
def delete_role(app: UUID, role: UUID, p: CurrentPrincipal) -> AppOut:
    with admin_tx(p) as conn:
        a, before = _get(conn, app, lock=True), _role(conn, app, role)
        conn.execute(text("DELETE FROM oidc_app_role WHERE id = :r"), {"r": role})
        audit.write(conn, p.member_id, "app.role_delete", "oidc_app", app, note=a.name,
                    before={"key": before["key"], "label": before["label"]})
        return _get(conn, app)


@router.put("/{app}/roles/{role}/access")
def set_role_access(app: UUID, role: UUID, body: Access, p: CurrentPrincipal) -> Access:
    with admin_tx(p) as conn:
        _role(conn, app, role)
        access.write(conn, p.member_id, access.APP_ROLE, body, role)
        return access.read(conn, access.APP_ROLE, role)


# ---------------------------------------------------------------- Menü „Apps“


class MyApp(BaseModel):
    id: UUID
    name: str
    description: str
    icon: str
    start_url: str
    claims: list[Claim]  # was sie erfährt, sobald man sich dort anmeldet
    known: bool  # schon einmal angemeldet
    last_login: datetime | None
    api_rights: list[Right]  # was die Person ihr erlaubt hat


@me_router.get("")
def my_apps(p: CurrentPrincipal) -> list[MyApp]:
    """Apps, die der Verein der Person freigibt; leer, solange das Modul aus ist."""
    with tx(p.member_id) as conn:
        if not club_config.modules(club_config.load(conn))[MODULE]:
            return []
        rows = conn.execute(text("SELECT * FROM cf_my_apps()")).mappings().all()
        agreed = dict(conn.execute(text("SELECT app_id, api_rights FROM oidc_subject WHERE member_id = :m"),
                                   {"m": p.member_id}).tuples().all())
        same = ("id", "name", "description", "icon", "start_url", "claims", "last_login")
        return [MyApp(**{k: r[k] for k in same}, known=r["seen_claims"] is not None,
                      api_rights=[x for x in RIGHTS if x in agreed.get(r["id"], [])]) for r in rows]


@me_router.delete("/{app}/api", status_code=204)
def end_api(app: UUID, p: CurrentPrincipal) -> None:
    """Die App darf nicht mehr im Namen der Person handeln. Angemeldet bleibt sie dort, das entscheidet die App."""
    with tx(p.member_id) as conn:
        had = conn.execute(text("SELECT api_rights FROM oidc_subject WHERE app_id = :a AND member_id = :m"),
                           {"a": app, "m": p.member_id}).scalar() or []
        if conn.execute(text("SELECT cf_oidc_api_end(:a)"), {"a": app}).scalar_one() or had:
            audit.write(conn, p.member_id, "app.api_end", "oidc_app", app, before={"rights": had})
