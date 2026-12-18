"""Provisionierung nach Zitadel (SPEC-v2 § 7): Mitglieder der Quelle vorab anlegen, E-Mail nachziehen, bei Austritt
sperren (DeactivateUser), bei Wiedereintritt entsperren.

Der Worker nutzt das PAT des Bootstrap-Dienstkontos (Volume zitadel-bootstrap, nur lesend). Jeder Lauf vergleicht den
Sollzustand mit dem zuletzt geschickten Stand (member.idp_email, idp_locked) und schickt nur Unterschiede: idempotent
und billig. Fehler landen im Bericht und als Konflikt `provisioning`; der Abgleich selbst bleibt gültig.
Nicht angelegt werden Mitglieder ohne Adresse oder mit einer Adresse, die sich mehrere aktive Mitglieder teilen (das
ist ein Konflikt des Abgleichs und wird nie automatisch aufgelöst). Login-E-Mail ist die Adresse mit der höchsten
Priorität, als bestätigt markiert: Die Quelle ist führend. Gibt es den Benutzernamen schon, wird das Konto nur
übernommen, wenn es zur Person gehört (Metadaten member_id) oder ohne member_id eine bestätigte Adresse hat; sonst
Konflikt. Konten, die schon vor der Quelle verknüpft waren
(`zitadel_sub` aus einer Anmeldung), behalten beim ersten Lauf ihre Adresse; erst spätere Änderungen werden übertragen.
"""

import base64
import json
import os
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from .config import settings
from .db import engine
from .ids import uuid7
from .member_source import SourceConfig

API = os.environ.get("CF_ZITADEL_API", "http://zitadel-api:8080")


class ZitadelError(Exception):
    pass


class ZitadelMissing(ZitadelError):
    """Diese Instanz läuft ohne Zitadel (Profil zitadel aus, SPEC-anmeldung § 7). Ein fehlender Zugang bei laufendem
    Zitadel ist dagegen ein gewöhnlicher Fehler: Vorgemerkte Löschungen bleiben dann offen."""


class Zitadel:
    def __init__(self, transport: httpx.BaseTransport | None = None, boot_dir: str | None = None) -> None:
        if not settings.zitadel_enabled:
            raise ZitadelMissing("Zitadel ist auf diesem Server nicht eingerichtet (Compose-Profil zitadel)")
        boot = Path(boot_dir or Path(settings.oidc_bootstrap).parent)
        try:
            pat = (boot / "admin.pat").read_text().strip()
            oidc = json.loads((boot / "oidc.json").read_text())
        except OSError as e:
            raise ZitadelError(f"Zitadel-Zugang fehlt ({e.__class__.__name__}): Volume zitadel-bootstrap eingebunden?"
                               ) from None
        self.org_id = oidc["org_id"]
        self.issuer = oidc["issuer"].rstrip("/")
        # Zitadel ordnet Anfragen der Instanz über den Host zu (wie deploy/zitadel/bootstrap.py)
        host = urlsplit(oidc["issuer"]).hostname or ""
        self.http = httpx.Client(base_url=API, timeout=20, transport=transport,
                                 headers={"Authorization": f"Bearer {pat}", "Host": host, "X-Forwarded-Proto": "https"})

    def call(self, method: str, path: str, body: dict | None = None, ok_already: bool = False) -> dict:
        try:
            r = self.http.request(method, path, json=body)
        except httpx.HTTPError as e:
            raise ZitadelError(f"Zitadel nicht erreichbar: {type(e).__name__}") from None
        if r.status_code < 300:
            return r.json() if r.content else {}
        data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        # „schon gesperrt“ bzw. „nichts geändert“ meldet Zitadel als code 9 (FailedPrecondition)
        if ok_already and r.status_code == 400 and data.get("code") == 9:
            return {}
        raise ZitadelError(f"{method} {path.split('/')[2] if path.count('/') > 1 else path} → {r.status_code}: "
                           f"{str(data.get('message') or r.text)[:200]}")

    def find_by_email(self, email: str) -> list[str]:
        data = self.call("POST", "/v2/users", {"queries": [
            {"emailQuery": {"emailAddress": email, "method": "TEXT_QUERY_METHOD_EQUALS_IGNORE_CASE"}},
            {"organizationIdQuery": {"organizationId": self.org_id}}]})
        return [u["userId"] for u in data.get("result") or []]

    def create(self, member_id: UUID, external_id: str | None, email: str, first: str, last: str) -> str | None:
        """Neues Konto mit bestätigter Login-E-Mail und Metadaten; None, wenn es den Benutzernamen schon gibt."""
        meta = [{"key": "member_id", "value": base64.b64encode(str(member_id).encode()).decode()}]
        if external_id:
            meta.append({"key": "external_id", "value": base64.b64encode(external_id.encode()).decode()})
        try:
            data = self.call("POST", "/v2/users/human", {
                "username": email, "organization": {"orgId": self.org_id},
                "profile": {"givenName": first or "-", "familyName": last or "-", "preferredLanguage": "de"},
                "email": {"email": email, "isVerified": True}, "metadata": meta})
        except ZitadelError as e:
            if "409" in str(e):
                return None
            raise
        return data["userId"]

    def may_take_over(self, user_id: str, member_id: UUID) -> bool:
        """Ein vorhandenes Konto gehört zu dieser Person, wenn die Metadaten member_id passen; ohne member_id reicht
        eine bestätigte Adresse. Ein Konto einer anderen Person oder mit unbestätigter Adresse bleibt unberührt."""
        meta = self.call("POST", f"/v2/users/{user_id}/metadata/search", {}).get("metadata") or []
        owner = next((base64.b64decode(m.get("value") or "").decode(errors="replace") for m in meta
                      if m.get("key") == "member_id"), None)
        if owner is not None:
            return owner == str(member_id)
        email = ((self.call("GET", f"/v2/users/{user_id}").get("user") or {}).get("human") or {}).get("email") or {}
        return bool(email.get("isVerified"))

    def set_email(self, user_id: str, email: str) -> None:
        self.call("POST", f"/v2/users/{user_id}/email", {"email": email, "isVerified": True})
        self.call("PUT", f"/v2/users/human/{user_id}", {"username": email})

    def deactivate(self, user_id: str) -> None:
        self.call("POST", f"/v2/users/{user_id}/deactivate", {}, ok_already=True)

    def reactivate(self, user_id: str) -> None:
        self.call("POST", f"/v2/users/{user_id}/reactivate", {}, ok_already=True)

    def delete(self, user_id: str) -> None:
        """Konto endgültig löschen (Anonymisierung, SPEC.md § 10.4); schon gelöscht zählt als erledigt."""
        try:
            self.call("DELETE", f"/v2/users/{user_id}")
        except ZitadelError as e:
            if "→ 404" not in str(e):
                raise

    def invite(self, user_id: str) -> None:
        """Einladung mit Einmal-Code per Mail (Zitadels SMTP). Ohne Vorlage zeigte der Link auf die alte
        Login-Oberfläche und den Host ohne Port; die Vorlage führt in Login V2 (`/verify` mit `invite=true`), dort
        richtet die Person Passkey oder Passwort ein."""
        url = (f"{self.issuer}/ui/v2/login/verify?userId={{{{.UserID}}}}&code={{{{.Code}}}}&invite=true"
               f"&organization={{{{.OrgID}}}}")
        self.call("POST", f"/v2/users/{user_id}/invite_code",
                  {"sendCode": {"applicationName": settings.club.name, "urlTemplate": url}})

    def registration_allowed(self) -> bool:
        return bool(self.call("GET", "/v2/settings/login").get("settings", {}).get("allowRegister"))


def provision(cfg: SourceConfig, z: Zitadel | None = None, sleep=time.sleep) -> dict:
    """Zitadel an den Bestand angleichen (nach einem Abgleich, außerhalb seiner Transaktion)."""
    out: dict = {"created": 0, "linked": 0, "email_updated": 0, "locked": 0, "unlocked": 0, "invited": 0,
                 "errors": [], "warnings": []}
    try:
        z = z or Zitadel()
        if z.registration_allowed():
            out["warnings"].append("Selbstregistrierung ist in Zitadel an: Mit einer aktiven Quelle sollte sie aus "
                                   "sein (Login-Richtlinie der Organisation)")
    except ZitadelError as e:
        out["errors"].append({"member_id": None, "name": "Zitadel", "error": str(e)})
        return out
    with engine.connect() as conn:
        rows = conn.execute(text("""
            SELECT m.id, m.external_id, m.first_name, m.last_name, m.email, m.status, m.zitadel_sub, m.idp_email,
                   m.idp_locked,
                   EXISTS (SELECT 1 FROM member o WHERE o.id <> m.id AND o.status = 'active' AND o.email = m.email)
                     AS shared
            FROM member m WHERE m.external_id IS NOT NULL ORDER BY m.id""")).all()
    ok: list[UUID] = []
    for r in rows:
        try:
            _one(z, cfg, r, out, sleep)
            ok.append(r.id)
        except (ZitadelError, IntegrityError) as e:
            msg = str(e.orig) if isinstance(e, IntegrityError) else str(e)
            name = f"{r.first_name} {r.last_name}".strip()
            out["errors"].append({"member_id": str(r.id), "name": name, "error": msg[:300]})
            with engine.begin() as conn:
                conn.execute(text("""
                    INSERT INTO sync_conflict (id, kind, key, member_ids, email, detail)
                    VALUES (:id, 'provisioning', :k, ARRAY[CAST(:m AS uuid)], :e, :d)
                    ON CONFLICT (kind, key) DO UPDATE SET detail = excluded.detail, email = excluded.email,
                      last_seen_at = now(), resolved_at = NULL, resolution = NULL"""),
                    {"id": uuid7(), "k": f"member:{r.id}", "m": str(r.id), "e": r.email,
                     "d": f"Zitadel ({name}): {msg[:250]}"})
    with engine.begin() as conn:
        conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolution = 'behoben'
                             WHERE kind = 'provisioning' AND resolved_at IS NULL AND member_ids[1] = ANY(:ok)"""),
                     {"ok": ok})
    return out


def _one(z: Zitadel, cfg: SourceConfig, r, out: dict, sleep) -> None:
    def save(**cols: object) -> None:
        assign = ", ".join(f"{k} = :{k}" for k in cols)
        with engine.begin() as conn:
            conn.execute(text(f"UPDATE member SET {assign}, updated_at = now() WHERE id = :id"), {**cols, "id": r.id})

    if r.status != "active":
        if r.zitadel_sub and not r.idp_locked:
            z.deactivate(r.zitadel_sub)
            save(idp_locked=True)
            out["locked"] += 1
        return
    if r.zitadel_sub is None:
        if not r.email or r.shared:
            return
        uid = z.create(r.id, r.external_id, r.email, r.first_name, r.last_name)
        created = uid is not None
        if uid is None:
            # Benutzername vergeben: vorhandenes Konto derselben Adresse übernehmen (Suche ist leicht verzögert)
            ids: list[str] = []
            for _ in range(3):
                ids = z.find_by_email(r.email)
                if ids:
                    break
                sleep(1)
            if len(ids) != 1:
                raise ZitadelError(f"Konto zu {r.email} nicht eindeutig ({len(ids)} Treffer)")
            uid = ids[0]
            if not z.may_take_over(uid, r.id):
                raise ZitadelError(f"Konto zu {r.email} gibt es schon, Adresse unbestätigt oder einer anderen Person "
                                   "zugeordnet: nicht übernommen, bitte prüfen")
        save(zitadel_sub=uid, idp_email=r.email, idp_locked=False)
        with engine.begin() as conn:  # Zuordnung für die Anmeldung über den Weg `zitadel` (SPEC-anmeldung § 3)
            conn.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, email, origin)
                                 SELECT gen_random_uuid(), 'zitadel', :s, :m, :e, 'source'
                                 WHERE EXISTS (SELECT 1 FROM auth_provider WHERE id = 'zitadel')
                                 ON CONFLICT (provider, subject) DO NOTHING"""),
                         {"s": uid, "m": r.id, "e": r.email})
        out["created" if created else "linked"] += 1
        if created and cfg.invite_new:
            z.invite(uid)
            out["invited"] += 1
        return
    if r.idp_locked:
        z.reactivate(r.zitadel_sub)
        save(idp_locked=False)
        out["unlocked"] += 1
    if r.idp_email is None:
        if r.email:
            save(idp_email=r.email)  # Ausgangsstand übernehmen, nichts überschreiben
        return
    if r.email and r.email != r.idp_email and not r.shared:
        z.set_email(r.zitadel_sub, r.email)
        save(idp_email=r.email)
        out["email_updated"] += 1
        _notify_email_change(r, out)


def _notify_email_change(r, out: dict) -> None:
    """Info-Mail an die alte und die neue Adresse (SPEC-v2 § 7): Wer die alte Adresse noch liest, merkt so eine
    Änderung, die nicht von ihr selbst kam. Scheitert der Versand, bleibt die Änderung bestehen."""
    if not settings.smtp_host:
        return
    from . import mail
    from .i18n import member_locale, t

    with engine.connect() as conn:
        locale = member_locale(conn, r.id)
    title = t(locale, "mail.email_changed_title", "Deine Anmelde-Adresse wurde geändert")
    body = t(locale, "mail.email_changed_body",
             "Du meldest dich ab jetzt mit {new} an, nicht mehr mit {old}. Die Änderung kommt aus der "
             "Mitgliederverwaltung des Vereins. Stimmt das nicht, wende dich bitte an den Verein.",
             new=r.email, old=r.idp_email)
    for to in (r.idp_email, r.email):
        try:
            mail.send_mail(mail.build_notice_mail(to=to, title=title, body=body, locale=locale))
        except Exception as e:  # noqa: BLE001 - Mail ist nur ein Hinweis
            out["warnings"].append(f"Info-Mail an {to} nicht verschickt: {str(e)[:200]}")
