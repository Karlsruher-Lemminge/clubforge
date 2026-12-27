"""Verwaltung der Anmeldewege (SPEC-anmeldung § 2) und Profil › Anmeldewege (§ 4.1).

Über REST, nicht als Command: Client-Geheimnisse landeten sonst im `command_log`. Das Geheimnis ist nur schreibbar;
jede Änderung steht im Audit-Log.
"""

import re
from typing import Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Connection, text

from . import audit, authz
from .auth import CurrentPrincipal, login_age
from .config import settings
from .db import tx
from .errors import Problem, say
from .login_broker import (
    TEMPLATES,
    ProviderCfg,
    _row_to_cfg,
    create_link_ticket,
    discovery,
    encrypt_secret,
    invalidate_cache,
    load_providers,
    mail_required,
    methods,
    redeem_link,
    redirect_uri,
    usable,
)
from .login_email import email_sources
from .outbox import emit

router = APIRouter(prefix="/api/v1/admin/auth-providers")
me_router = APIRouter(prefix="/api/v1/me/identities")

EMAIL_SOURCES = ("primary", "company", "company_invoice", "private", "workspace", "other", "manual")
DOMAIN = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")


def _admin(conn: Connection, p) -> None:
    if not authz.db_is_club_admin(conn, p.member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


def provider_out(p: ProviderCfg) -> dict:
    return {"id": p.id, "type": p.type, "template": p.template, "label": p.label, "icon": p.icon,
            "issuer": p.issuer if p.template != "zitadel" or p.available else None, "client_id": p.client_id,
            "has_secret": p.has_secret, "scopes": p.scopes, "extra_params": p.extra_params,
            "link_by_email": p.link_by_email, "allowed_domains": p.allowed_domains,
            "required_claims": p.required_claims, "settings": p.settings, "enabled": p.enabled,
            "position": p.position, "available": p.available, "reason": p.reason,
            "redirect_uri": redirect_uri(p) if p.type == "oidc" else None}


class ProviderIn(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=80)
    icon: Literal["mail", "google", "microsoft", "key"] | None = None
    issuer: str | None = Field(default=None, max_length=300)
    client_id: str | None = Field(default=None, max_length=300)
    client_secret: str | None = Field(default=None, max_length=2000)
    scopes: str | None = Field(default=None, max_length=300)
    extra_params: dict[str, str] | None = None
    link_by_email: bool | None = None
    allowed_domains: list[str] | None = Field(default=None, max_length=20)
    required_claims: dict[str, str] | None = None
    sources: list[Literal[EMAIL_SOURCES]] | None = None  # type: ignore[valid-type]
    enabled: bool | None = None
    position: int | None = Field(default=None, ge=0, le=1000)

    @field_validator("issuer")
    @classmethod
    def _https(cls, v: str | None) -> str | None:
        if v and not v.startswith("https://"):
            raise ValueError("Der Aussteller muss mit https:// beginnen")
        return v  # unverändert: der Aussteller muss genau so im ID-Token stehen (Authentik mit Schrägstrich am Ende)

    @field_validator("allowed_domains")
    @classmethod
    def _domains(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return v
        out = [d.strip().lower() for d in v if d.strip()]
        for d in out:
            if not DOMAIN.match(d):
                raise ValueError(say("detail.invalid_domain", "Keine gültige Domain: {domain}", domain=d))
        return out

    @field_validator("extra_params", "required_claims")
    @classmethod
    def _small(cls, v: dict | None) -> dict | None:
        if v is not None and (len(v) > 10 or any(len(k) > 60 or len(x) > 200 for k, x in v.items())):
            raise ValueError("Zu viele oder zu lange Angaben")
        if v is not None and {"client_id", "redirect_uri", "state", "nonce", "code_challenge"} & set(v):
            raise ValueError("Diese Angaben setzt clubforge selbst")
        return v


class ProviderCreate(ProviderIn):
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{1,30}$")
    template: Literal["google", "microsoft", "authentik", "keycloak", "zitadel", "generic"]


def _full(conn: Connection, pid: str) -> dict | None:
    r = conn.execute(text("SELECT * FROM auth_provider WHERE id = :id"), {"id": pid}).one_or_none()
    return provider_out(_row_to_cfg(r)) if r is not None else None


def _snapshot(conn: Connection, pid: str) -> dict | None:
    """Stand fürs Audit-Log (ohne die abgeleitete Rückleitung)."""
    out = _full(conn, pid)
    if out is not None:
        out.pop("redirect_uri", None)
    return out


def _columns(body: ProviderIn, current_settings: dict) -> dict:
    cols: dict = {}
    for k in ("label", "icon", "issuer", "client_id", "scopes", "link_by_email", "enabled", "position"):
        v = getattr(body, k)
        if v is not None:
            cols[k] = v
    if body.extra_params is not None:
        cols["extra_params"] = body.extra_params
    if body.required_claims is not None:
        cols["required_claims"] = body.required_claims
    if body.allowed_domains is not None:
        cols["allowed_domains"] = body.allowed_domains
    if body.client_secret is not None:
        cols["client_secret_enc"] = encrypt_secret(body.client_secret) if body.client_secret else None
    if body.sources is not None:
        cols["settings"] = {**current_settings, "sources": list(body.sources) or None}
    return cols


def _write(conn: Connection, pid: str, cols: dict) -> None:
    import json

    assign = ", ".join(f"{k} = CAST(:{k} AS jsonb)" if k in ("extra_params", "required_claims", "settings")
                       else f"{k} = :{k}" for k in cols)
    params = {k: json.dumps(v) if k in ("extra_params", "required_claims", "settings") else v for k, v in cols.items()}
    conn.execute(text(f"UPDATE auth_provider SET {assign}, updated_at = now() WHERE id = :id"), {**params, "id": pid})


def _lock_all(conn: Connection) -> None:
    """Vor jeder Änderung, vor dem ersten Lesen: „Mail bleibt an“ und „ein Weg bleibt“ hängen von allen Zeilen ab, zwei
    gleichzeitige Änderungen gingen sonst beide durch. Die Zeile `email` gibt es immer, sie hält auch neue Wege auf."""
    conn.execute(text("SELECT id FROM auth_provider ORDER BY id FOR UPDATE"))


def _mail_missing(rows: list[ProviderCfg]) -> bool:
    return mail_required(rows) and not any(x.type == "email" and x.enabled for x in rows)


def _check_mail(rows: list[ProviderCfg], was_missing: bool) -> None:
    """Nur der Wechsel in diesen Zustand: Wer ihn von vor 0.8 hat, kann die Wege weiter bearbeiten."""
    if _mail_missing(rows) and not was_missing:
        raise Problem(409, "email_required", "Mit Google oder Microsoft muss auch der Link per Mail aktiv sein")


@router.get("")
def list_providers(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        rows = load_providers(conn)
    return {"providers": [provider_out(x) for x in rows], "smtp": bool(settings.smtp_host),
            "email_required": mail_required(rows),
            "templates": {k: {kk: vv for kk, vv in v.items() if kk != "hint"} for k, v in TEMPLATES.items()},
            "public_url": settings.public_url}


@router.post("", status_code=201)
def create_provider(body: ProviderCreate, p: CurrentPrincipal) -> dict:
    tpl = TEMPLATES[body.template]
    with tx(p.member_id) as conn:
        _admin(conn, p)
        _lock_all(conn)
        if conn.execute(text("SELECT 1 FROM auth_provider WHERE id = :id"), {"id": body.id}).first():
            raise Problem(409, "exists", "Diesen Kurznamen gibt es schon")
        was_missing = _mail_missing(load_providers(conn))
        conn.execute(text("""INSERT INTO auth_provider (id, type, template, label, icon, link_by_email, position,
                                                        enabled)
                             VALUES (:id, 'oidc', :t, :l, :i, :lbe,
                                     (SELECT coalesce(max(position), 0) + 1 FROM auth_provider), false)"""),
                     {"id": body.id, "t": body.template, "l": tpl["label"], "i": tpl["icon"],
                      "lbe": tpl.get("link_by_email", False)})
        cols = _columns(body, {})
        if "issuer" not in cols and tpl["issuer"].startswith("https://") and "<" not in tpl["issuer"] \
                and tpl["issuer"] != "https://":
            cols["issuer"] = tpl["issuer"]  # fester Aussteller (Google); Platzhalter füllt die Verwaltung
        if "extra_params" not in cols and tpl.get("extra_params"):
            cols["extra_params"] = tpl["extra_params"]
        if cols:
            _write(conn, body.id, cols)
        _check_mail(load_providers(conn), was_missing)
        after = _snapshot(conn, body.id)
        audit.write(conn, p.member_id, "auth_provider.create", "auth_provider", None, before=None, after=after,
                    note=body.id)
        out = _full(conn, body.id)
    invalidate_cache()
    return out or {}


@router.patch("/{pid}")
def update_provider(pid: str, body: ProviderIn, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        _lock_all(conn)
        r = conn.execute(text("SELECT type, issuer, settings FROM auth_provider WHERE id = :id"),
                         {"id": pid}).one_or_none()
        if r is None:
            raise Problem(404, "not_found", "Anmeldeweg nicht gefunden")
        if r.type == "email" and (body.issuer or body.client_id or body.client_secret):
            raise Problem(422, "invalid_input", "Der Weg per Mail hat keinen Anbieter")
        before = _snapshot(conn, pid)
        was_missing = _mail_missing(load_providers(conn))
        cols = _columns(body, dict(r.settings or {}))
        if "issuer" in cols and cols["issuer"] != r.issuer and body.client_secret is None:
            cols["client_secret_enc"] = None  # gehört zum alten Aussteller; der neue bekäme es bei der ersten Anmeldung
        if cols:
            _write(conn, pid, cols)
        after = _snapshot(conn, pid)
        rows = load_providers(conn)
        if not any(x.enabled and x.available for x in rows) and before and before["enabled"]:
            raise Problem(409, "last_method", "Mindestens ein Anmeldeweg muss aktiv bleiben")
        _check_mail(rows, was_missing)
        audit.write(conn, p.member_id, "auth_provider.update", "auth_provider", None, before=before, after=after,
                    note=pid)
        out = _full(conn, pid)
    invalidate_cache()
    return out or {}


@router.delete("/{pid}", status_code=204)
def delete_provider(pid: str, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        if pid == "email":
            raise Problem(409, "builtin", "Den Weg per Mail kann man nur abschalten")
        _lock_all(conn)
        before = _snapshot(conn, pid)
        if before is None:
            raise Problem(404, "not_found", "Anmeldeweg nicht gefunden")
        conn.execute(text("DELETE FROM auth_provider WHERE id = :id"), {"id": pid})
        if not any(x.enabled and x.available for x in load_providers(conn)):
            raise Problem(409, "last_method", "Mindestens ein Anmeldeweg muss aktiv bleiben")
        audit.write(conn, p.member_id, "auth_provider.delete", "auth_provider", None, before=before, after=None,
                    note=pid)
    invalidate_cache()
    return Response(status_code=204)


@router.post("/{pid}/test")
def test_provider(pid: str, p: CurrentPrincipal) -> dict:
    """Verbindung prüfen: Discovery des Ausstellers abrufen (ohne Anmeldung)."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        cfg = next((x for x in load_providers(conn) if x.id == pid), None)
    if cfg is None:
        raise Problem(404, "not_found", "Anmeldeweg nicht gefunden")
    if cfg.type == "email":
        return {"ok": bool(settings.smtp_host), "reason": None if settings.smtp_host else "no_smtp"}
    if not cfg.available:
        return {"ok": False, "reason": cfg.reason}
    try:
        doc = discovery(cfg.issuer or "")
    except (httpx.HTTPError, OSError, ValueError) as e:
        return {"ok": False, "reason": "discovery_failed", "detail": str(e)[:200]}
    return {"ok": True, "reason": None, "issuer": doc.get("issuer"), "has_secret": cfg.has_secret}


# ---------------------------------------------------------------- Profil › Anmeldewege


@me_router.get("")
def my_identities(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        rows = conn.execute(text("""SELECT i.id, i.provider, i.email, i.origin, i.created_at, i.last_used_at,
                                           a.label, a.icon
                                    FROM member_identity i JOIN auth_provider a ON a.id = i.provider
                                    WHERE i.member_id = :m ORDER BY a.position, i.created_at"""),
                            {"m": p.member_id}).all()
        emails = conn.execute(text("SELECT email_normalized FROM member_email WHERE member_id = :m ORDER BY priority"),
                              {"m": p.member_id}).scalars().all()
        age = login_age(conn, p.session_id)
    linked = {r.provider for r in rows}
    return {
        # Verknüpfen verlangt eine frische Anmeldung; `provider_stale`: Der Anbieter hat zuletzt nicht neu gefragt
        "fresh": age == "fresh", "provider_stale": age == "provider",
        "identities": [{"id": str(r.id), "provider": r.provider, "label": r.label, "icon": r.icon, "email": r.email,
                        "origin": r.origin, "created_at": r.created_at.isoformat(),
                        "last_used_at": r.last_used_at.isoformat() if r.last_used_at else None} for r in rows],
        "linkable": [m for m in methods() if m["type"] == "oidc" and m["id"] not in linked],
        "email": next((m for m in methods() if m["type"] == "email"), None) and {"addresses": emails},
    }


def keeps_login(member: str, gone: str) -> str:
    """SQL-Bedingung: Kommt `member` (Ausdruck) ohne die Zuordnungen `gone` (Bedingung über `i`) noch hinein? Über eine
    andere, deren Weg gerade nutzbar ist, oder über den Link per Mail; der geht nur an eine zugelassene Adresse, die
    kein anderes Mitglied hat. Mit App-Sperre geht gerade keiner; dann zählt, ob er nach dem Entsperren ginge (das
    fragen nur Admins, die alle Adressen sehen). Parameter: `login_ways()`."""
    return f"""(EXISTS (SELECT 1 FROM member_identity i WHERE i.member_id = {member} AND NOT ({gone})
                          AND i.provider = ANY(CAST(:ways AS text[])))
                OR (:mail AND EXISTS (SELECT 1 FROM member_email e WHERE e.member_id = {member}
                          AND (cf_email_login_member(e.email_normalized, CAST(:sources AS text[])) = {member}
                               OR (CAST(:sources AS text[]) IS NULL OR e.source = ANY(CAST(:sources AS text[])))
                                  AND EXISTS (SELECT 1 FROM member b
                                              WHERE b.id = {member} AND b.app_blocked_at IS NOT NULL)
                                  AND NOT EXISTS (SELECT 1 FROM member_email o JOIN member x ON x.id = o.member_id
                                                  WHERE o.email_normalized = e.email_normalized
                                                    AND x.id <> {member} AND x.status = 'active')))))"""


def login_ways() -> dict:
    usable_ways = [p for p in load_providers() if p.enabled and p.available]
    mail = next((p for p in usable_ways if p.type == "email"), None)
    return {"ways": [p.id for p in usable_ways if p.type == "oidc"], "mail": mail is not None,
            "sources": mail and email_sources(mail)}


def unlink_own(conn: Connection, actor: UUID, member_id: UUID) -> int:
    """Löst alle Wege, die nicht aus der Mitgliederquelle oder von Admins kommen (`origin = login`), mit Audit, Glocke
    und Mail je Weg. Für „Alle Sitzungen beenden“: erst danach aufrufen, dann ist kein Verknüpfen mehr unterwegs."""
    if not conn.execute(text(f"SELECT {keeps_login('CAST(:m AS uuid)', "i.origin = 'login'")}"),
                        {"m": member_id, **login_ways()}).scalar():
        raise Problem(409, "last_method", "Ohne diese Wege könnte sich die Person nicht mehr anmelden. "
                      "Es wurde nichts beendet, auch die Sitzungen nicht")
    rows = conn.execute(text("""DELETE FROM member_identity i USING auth_provider a
                                WHERE a.id = i.provider AND i.member_id = :m AND i.origin = 'login'
                                RETURNING i.provider, a.label"""), {"m": member_id}).all()
    for r in rows:
        _unlinked(conn, actor, member_id, r)
    return len(rows)


def _unlinked(conn: Connection, actor: UUID, member_id: UUID, r) -> None:
    audit.write(conn, actor, "member_identity.unlink", "member", member_id, before={"provider": r.provider},
                after=None)
    emit(conn, "IdentityUnlinked", "member", member_id, actor,
         {"provider": r.provider, "label": r.label, "by_admin": actor != member_id})


class LinkIn(BaseModel):
    provider: str = Field(max_length=31)
    client: Literal["web", "native"] = "web"
    challenge: str | None = Field(default=None, max_length=128)
    state: str | None = Field(default=None, max_length=256)
    redirect_uri: str | None = Field(default=None, max_length=300)
    redeem: bool = False  # App und Desktop ab 0.8.9 lösen den `link_code` selbst ein


@me_router.post("/link")
def link_identity(body: LinkIn, p: CurrentPrincipal) -> dict:
    """Start-Adresse zum Verknüpfen eines Wegs mit dem eigenen Konto (System-Browser bzw. dieselbe Seite)."""
    usable(body.provider, "oidc")
    if body.client == "native" and not body.redeem:  # sonst endete es nach der Anmeldung beim Anbieter ohne Meldung
        raise Problem(409, "app_too_old", "Bitte aktualisiere die App, um einen Anmeldeweg zu verknüpfen")
    raw = create_link_ticket(p.member_id, body.provider, p.session_id)
    from urllib.parse import urlencode

    q = {"client": body.client, "link": raw, "next": "/profile/sign-in", "challenge": body.challenge,
         "state": body.state, "redirect_uri": body.redirect_uri}
    return {"url": f"{settings.public_url}/api/v1/auth/oidc/{body.provider}/start?"
                   f"{urlencode({k: v for k, v in q.items() if v is not None})}"}


class LinkRedeemIn(BaseModel):
    code: str = Field(max_length=2000)
    code_verifier: str = Field(min_length=43, max_length=128)


@me_router.post("/link/redeem")
def link_redeem(body: LinkRedeemIn, p: CurrentPrincipal) -> dict:
    """Verknüpfen abschließen (App und Desktop): mit dem `link_code` der Rückleitung und dem PKCE-Prüfwert."""
    return {"linked": redeem_link(p, body.code, body.code_verifier)}


@me_router.delete("/{identity_id}", status_code=204)
def unlink_identity(identity_id: str, p: CurrentPrincipal) -> Response:
    with tx(p.member_id) as conn:
        r = conn.execute(text("SELECT i.provider, i.origin, a.label FROM member_identity i JOIN auth_provider a "
                              "ON a.id = i.provider WHERE i.id = CAST(:id AS uuid) AND i.member_id = :m"),
                         {"id": identity_id, "m": p.member_id}).one_or_none()
        if r is None:
            raise Problem(404, "not_found", "Anmeldeweg nicht gefunden")
        if r.origin == "source":
            raise Problem(409, "from_source", "Diese Zuordnung kommt aus der Mitgliederverwaltung des Vereins")
        if not conn.execute(text(f"SELECT {keeps_login('CAST(:m AS uuid)', 'i.id = CAST(:id AS uuid)')}"),
                            {"m": p.member_id, "id": identity_id, **login_ways()}).scalar():
            raise Problem(409, "last_method", "Ohne diesen Weg könntest du dich nicht mehr anmelden")
        conn.execute(text("DELETE FROM member_identity WHERE id = CAST(:id AS uuid)"), {"id": identity_id})
        _unlinked(conn, p.member_id, p.member_id, r)
    return Response(status_code=204)
