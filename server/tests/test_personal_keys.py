"""Persönliche API-Keys (Entwurf 0.9 § 4, Migration 0057): anlegen, benutzen, Grenzen, Ende, Verwaltung.

Angelegt werden eigene Personen (`make_member`); Freigabe und Module setzt das Modul am Ende zurück."""

import json
import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import psycopg
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge import access, auth, club_config, integrations, lifecycle, main
from clubforge.access import Access
from clubforge.auth import Principal, create_session, issue_access_token
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.integrations import current_integration, token_hash
from clubforge.personal import RIGHTS, keys
from clubforge.personal.oauth import current_assistant
from clubforge.personal.principal import current_caller, current_personal
from clubforge.plugins.session import current_plugin_user

from . import test_content
from . import test_privacy as privacy
from .conftest import PERSONAS, POWERSYNC, token_for
from .test_app_account import _calls, _routes
from .test_chats import wait_dispatched
from .test_content import alembic
from .test_delivery import mailpit
from .test_integrations import set_modules
from .test_login_email import mail_to
from .test_member_source import needs_db
from .test_privacy import make_member, q

ADA, TOM, MIA = (PERSONAS[k] for k in ("ada", "tom", "mia"))
_cleanup = privacy._cleanup
empty_db = test_content.empty_db
NOBODY = Access(everyone=False, club_admins=False, club_roles=[], rudel_ids=[], member_ids=[])
ALL = NOBODY.model_copy(update={"everyone": True})
ME, ADMIN = "/api/v1/me/personal-keys", "/api/v1/admin/personal-access"


def grants(owner, **rights: Access) -> None:
    """Freigabe je Recht setzen; nicht genannte bleiben, wie sie sind"""
    with owner.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
        for right, a in rights.items():
            access.write(c, ADA, f"personal:{right}", a)


@pytest.fixture(scope="module", autouse=True)
def _module(owner, _cleanup):
    """Alle Module an (sonst antworten ihre Routen vor der Prüfung der Anmeldung), alle Rechte frei."""
    started = datetime.now(UTC)
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")
    set_modules(owner, {**(before[0][0] if before else {}), **{m: True for m in club_config.MODULES}})
    grants(owner, **{r: ALL for r in RIGHTS})
    yield
    set_modules(owner, before[0][0] if before else None)
    grants(owner, read=NOBODY.model_copy(update={"club_admins": True}), write=NOBODY, people=NOBODY, publish=NOBODY)
    with owner.begin() as c:
        c.execute(text("DELETE FROM audit_log WHERE at >= :s AND action IN "
                       "('access.set', 'personal_key.create', 'personal_key.revoke')"), {"s": started})
        c.execute(text("DELETE FROM personal_key WHERE created_at >= :s"), {"s": started})
        c.execute(text("DELETE FROM notification_delivery WHERE rule_key = 'personal_key_created' "
                       "AND created_at >= :s"), {"s": started})
        c.execute(text("DELETE FROM notification WHERE type = 'personal_key_created' AND created_at >= :s"),
                  {"s": started})


@pytest.fixture
def paula(owner) -> UUID:
    return make_member(owner, "key")


def app(client, m: UUID, method: str, path: str, **kw):
    return client.request(method, path, headers={"Authorization": f"Bearer {token_for(m)}"}, **kw)


def create(client, m: UUID, rights=("read",), name="Skript", days=30):
    return app(client, m, "POST", ME, json={"name": name, "rights": list(rights), "days": days})


def new_key(client, m: UUID, rights=("read",), **kw) -> tuple[UUID, str]:
    r = create(client, m, rights, **kw)
    assert r.status_code == 201, r.text
    assert r.headers["cache-control"] == "no-store"
    return UUID(r.json()["id"]), r.json()["key"]


def login(key: str):
    from fastapi import Response

    return current_personal(Response(), f"Bearer {key}")


def refused(key: str) -> tuple[int, str]:
    with pytest.raises(Problem) as e:
        login(key)
    return e.value.status, e.value.code


def update(owner, sql: str, **p) -> None:
    with owner.begin() as c:
        c.execute(text(sql), p)


# ---------------------------------------------------------------- Anlegen


def test_key_appears_once_and_only_its_hash_is_stored(client, owner, paula):
    r = create(client, paula, ("people", "read"), days=90)
    assert r.status_code == 201, r.text
    out = r.json()
    key = out["key"]
    assert re.fullmatch(r"cfk_[A-Za-z0-9_-]{43}", key)
    assert out["rights"] == ["read", "people"]
    left = datetime.fromisoformat(out["expires_at"]) - datetime.now(UTC)
    assert timedelta(days=89, hours=23) < left <= timedelta(days=90)
    row = q(owner, "SELECT * FROM personal_key WHERE id = :i", i=out["id"])[0]
    assert row.token_hash == token_hash(key) and key not in str(row)
    # weder Key noch Hash in Liste, Verwaltung, Protokoll, Ereignis und Export
    with owner.connect() as c:
        export = lifecycle.build_export(c, paula)
    assert [k["name"] for k in export["programme.json"]] == ["Skript"]
    assert "programme.json" in lifecycle.README and "personal_key" in lifecycle.OWN_ROWS
    said = [app(client, paula, "GET", ME).text, app(client, ADA, "GET", ADMIN).text, json.dumps(export, default=str),
            str(q(owner, "SELECT * FROM audit_log WHERE target_id = :i", i=out["id"])),
            str(q(owner, "SELECT * FROM domain_event WHERE aggregate_id = :i", i=out["id"]))]
    assert all(out["id"] in s for s in (said[0], said[1], said[3], said[4]))
    for s in said:
        assert key not in s and token_hash(key) not in s
    p = login(key)
    assert (p.member_id, p.via, p.label, p.rights) == (paula, "key", "Skript", {"read", "people"})


def test_the_api_cannot_read_hashes(api_engine):
    for sql in ("SELECT token_hash FROM personal_key", "UPDATE personal_key SET expires_at = now()",
                "DELETE FROM personal_key", "INSERT INTO personal_key (id, member_id, name, rights, token_hash, "
                "expires_at) VALUES (gen_random_uuid(), gen_random_uuid(), 'x', '{read}', 'x', now())"):
        with api_engine.connect() as c, pytest.raises(DBAPIError):
            c.execute(text(sql))


def test_only_the_person_and_club_admins_see_a_key(client, api_engine, paula):
    kid, _ = new_key(client, paula)
    for who, n in ((paula, 1), (ADA, 1), (MIA, 0), (None, 0)):
        with api_engine.connect() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who or "")})
            assert len(c.execute(text("SELECT id FROM personal_key WHERE id = :i"), {"i": kid}).all()) == n, who


def test_creating_needs_a_fresh_login(client, owner, paula):
    sid, _ = create_session(paula, "native", device="pytest", platform="test")
    head = {"Authorization": f"Bearer {issue_access_token(Principal(paula, sid))[0]}"}
    body = {"name": "Skript", "rights": ["read"], "days": 30}
    assert client.get(ME, headers=head).json()["fresh"] is True
    update(owner, "UPDATE session SET created_at = now() - interval '11 minutes' WHERE id = :s", s=sid)
    assert client.get(ME, headers=head).json()["fresh"] is False
    r = client.post(ME, headers=head, json=body)
    assert (r.status_code, r.json()["code"]) == (403, "login_required")
    # Verlängern ist keine Anmeldung
    raw = create_session(paula, "native")[1]
    update(owner, "UPDATE session SET created_at = now() - interval '11 minutes' WHERE id = :s", s=raw.split(".")[0])
    fresh = client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).json()["token"]
    r = client.post(ME, headers={"Authorization": f"Bearer {fresh}"}, json=body)
    assert (r.status_code, r.json()["code"]) == (403, "login_required")
    assert not q(owner, "SELECT 1 FROM personal_key WHERE member_id = :m", m=paula)


@pytest.mark.parametrize("body", [
    {"name": " ", "rights": ["read"], "days": 30}, {"name": "x" * 61, "rights": ["read"], "days": 30},
    {"name": "Skript", "rights": [], "days": 30}, {"name": "Skript", "rights": ["admin"], "days": 30},
    {"name": "Skript", "rights": ["read"], "days": 31}, {"name": "Skript", "rights": ["read"]},
    {"name": "Skript", "rights": ["read"], "days": 30, "member_id": str(ADA)}])
def test_invalid_input(client, body):
    assert app(client, MIA, "POST", ME, json=body).status_code == 422


def test_ten_keys_at_most_even_at_once(client, owner, paula):
    ids = [new_key(client, paula, name=f"Key {i}")[0] for i in range(8)]
    codes: list[int] = []
    jobs = [threading.Thread(target=lambda: codes.append(create(httpx.Client(base_url=client.base_url, timeout=30),
                                                                paula).status_code)) for _ in range(5)]
    for j in jobs:
        j.start()
    for j in jobs:
        j.join()
    assert sorted(codes) == [201, 201, 409, 409, 409]
    # abgelaufene und widerrufene zählen nicht
    assert app(client, paula, "DELETE", f"{ME}/{ids[0]}").status_code == 204
    update(owner, "UPDATE personal_key SET expires_at = now() WHERE id = :i", i=ids[1])
    assert [create(client, paula).status_code for _ in range(3)] == [201, 201, 409]
    assert len(app(client, paula, "GET", ME).json()["keys"]) == 10


def test_mail_and_bell_for_every_key(client, owner, paula):
    addr = q(owner, "SELECT email FROM member WHERE id = :m", m=paula)[0][0]
    update(owner, "INSERT INTO notification_pref (id, member_id, event_type, mail) "
                  "VALUES (:i, :m, 'personal_key_created', false)", i=uuid7(), m=paula)  # lässt sich nicht abstellen
    kid, key = new_key(client, paula, name="Kalender-Skript")
    wait_dispatched(owner, kid)
    msg = mail_to(addr, timeout=40)
    try:
        assert "Kalender-Skript" in msg["Subject"] and "/profile/programs" in msg["Text"]
        assert key not in json.dumps(msg) and token_hash(key) not in json.dumps(msg)
    finally:
        mailpit("/api/v1/messages", "DELETE", json={"IDs": [msg["ID"]]})
    bell = q(owner, "SELECT title, target_url FROM notification WHERE member_id = :m", m=paula)
    assert bell == [("Neuer Schlüssel „Kalender-Skript“", "/profile/programs")]


# ---------------------------------------------------------------- Wirksam ist die Schnittmenge


def test_rights_are_checked_against_the_grant_every_time(client, owner, paula):
    _, key = new_key(client, paula, ("read", "people"))
    assert login(key).rights == {"read", "people"}  # nie mehr, als der Key hat
    try:
        grants(owner, people=NOBODY.model_copy(update={"club_admins": True}))
        assert login(key).rights == {"read"}
        r = create(client, paula, ("read", "people"))
        assert (r.status_code, r.json()["code"]) == (403, "right_not_granted")
        assert app(client, paula, "GET", ME).json()["allowed"] == ["read", "write", "publish"]
        grants(owner, read=NOBODY)
        assert login(key).rights == set()
        with pytest.raises(Problem) as e:
            login(key).need("read")
        assert (e.value.status, e.value.code) == (403, "missing_right") and "Vereins-Admins" in e.value.detail
    finally:
        grants(owner, read=ALL, people=ALL)
    assert login(key).rights == {"read", "people"}


def test_module_off(client, owner, paula):
    kid, key = new_key(client, paula)
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0][0]
    try:
        set_modules(owner, {k: v for k, v in before.items() if k != "personal_api"})  # ohne Wert gilt: aus
        assert refused(key) == (403, "module_disabled")
        assert create(client, paula).json()["code"] == "module_disabled"
        mine = app(client, paula, "GET", ME).json()
        assert mine["enabled"] is False and [k["id"] for k in mine["keys"]] == [str(kid)]
        assert app(client, paula, "DELETE", f"{ME}/{kid}").status_code == 204  # Widerrufen geht immer
    finally:
        set_modules(owner, before)
    assert refused(key) == (401, "key_revoked")


@needs_db
def test_default_grant_and_downgrade(empty_db):
    """Frisch migriert: Nur Vereins-Admins dürfen lesen, alles Übrige niemand. Zurück und wieder vor."""
    name, dsn = empty_db
    alembic(name, "upgrade", "0057")
    with psycopg.connect(dsn, autocommit=True) as c:
        def rows(sql: str) -> list:
            return c.execute(sql).fetchall()

        granted = "SELECT target, subject_type FROM access_grant WHERE target LIKE 'personal:%'"
        assert rows(granted) == [("personal:read", "club_admins")]
        alembic(name, "downgrade", "-1")
        assert rows(granted) == [] and rows("SELECT to_regclass('personal_key')") == [(None,)]
        assert rows("SELECT proname FROM pg_proc WHERE proname ~ '^cf_(personal_login|trg_member_end_keys)$'") == []
        alembic(name, "upgrade", "0057")
        assert rows(granted) == [("personal:read", "club_admins")]
    assert "personal_api" in club_config.DEFAULT_OFF


# ---------------------------------------------------------------- Grenzen und Ende


def test_sixty_requests_a_minute_per_key(client, owner, paula):
    kid, key = new_key(client, paula)
    _, other = new_key(client, paula, name="zweiter")
    for _ in range(60):
        login(key)
    assert refused(key) == (429, "rate_limited")
    login(other)
    update(owner, "UPDATE personal_key SET rate_window = now() - interval '61 seconds' WHERE id = :i", i=kid)
    login(key)
    r = q(owner, "SELECT use_count, last_used_at FROM personal_key WHERE id = :i", i=kid)[0]
    assert r.use_count == 62 and datetime.now(UTC) - r.last_used_at < timedelta(minutes=1)


def test_expiry_and_revocation(client, owner, paula):
    kid, key = new_key(client, paula)
    update(owner, "UPDATE personal_key SET expires_at = now() WHERE id = :i", i=kid)
    assert refused(key) == (401, "key_expired")
    kid, key = new_key(client, paula)
    assert app(client, MIA, "DELETE", f"{ME}/{kid}").status_code == 404
    assert app(client, ADA, "DELETE", f"{ME}/{kid}").status_code == 404  # Admins nur über die Verwaltung
    login(key)
    assert app(client, paula, "DELETE", f"{ME}/{kid}").status_code == 204
    assert app(client, paula, "DELETE", f"{ME}/{kid}").status_code == 204
    assert refused(key) == (401, "key_revoked")
    assert refused("cfk_falsch") == (401, "invalid_key")


@pytest.mark.parametrize(("change", "back", "reason"), [
    ("status = 'inactive'", "status = 'active'", "member_inactive"),
    ("app_blocked_at = now()", "app_blocked_at = NULL", "app_blocked"),
    ("app_deletion_at = now()", "app_deletion_at = NULL", "app_deletion")])
def test_leaving_block_and_deletion_end_keys_for_good(client, owner, paula, change, back, reason):
    kid, key = new_key(client, paula)
    update(owner, f"UPDATE member SET {change} WHERE id = :m", m=paula)
    assert refused(key) == (401, "key_revoked")
    update(owner, f"UPDATE member SET {back} WHERE id = :m", m=paula)
    assert refused(key) == (401, "key_revoked")
    assert q(owner, "SELECT revoked_reason FROM personal_key WHERE id = :i", i=kid) == [(reason,)]


END = "UPDATE session SET revoked_at = now(), revoked_reason = 'admin' WHERE member_id = :m"
RACES = [("UPDATE member SET status = 'inactive' WHERE id = :m", "member_inactive"),
         ("UPDATE member SET app_blocked_at = now() WHERE id = :m", "app_blocked"),
         ("UPDATE member SET app_deletion_at = now() WHERE id = :m", "app_deletion"),
         # wie club_admin.member_end_sessions: erst die Sitzungen, dann die Keys
         (END, "club_admin")]
END_KEYS = "UPDATE personal_key SET revoked_at = now(), revoked_reason = 'club_admin' WHERE member_id = :m"


def _end(owner, paula, change: str, reason: str, before_commit=lambda: None) -> None:
    with owner.begin() as c:
        c.execute(text(change), {"m": paula})
        before_commit()
        if reason == "club_admin":
            c.execute(text(END_KEYS), {"m": paula})


@pytest.mark.parametrize(("change", "reason"), RACES)
def test_a_key_made_at_the_same_time_ends_too(owner, paula, monkeypatch, change, reason):
    """Der Key ist angelegt, aber noch nicht festgeschrieben: Wer das Konto sperrt, sähe ihn sonst nicht."""
    p = Principal(paula, create_session(paula, "native")[0])
    made, go_on = threading.Event(), threading.Event()

    def slow(*a) -> None:
        made.set()
        assert go_on.wait(20)

    monkeypatch.setattr(keys, "emit", slow)
    with ThreadPoolExecutor(2) as pool:
        key = pool.submit(keys.create_key, keys.KeyIn(name="Wettlauf", rights={"read"}, days=30), p)
        assert made.wait(20)
        ended = pool.submit(_end, owner, paula, change, reason)
        time.sleep(0.7)
        go_on.set()
        kid = key.result(20).id
        ended.result(20)
    assert q(owner, "SELECT revoked_reason FROM personal_key WHERE id = :i", i=kid) == [(reason,)]


@pytest.mark.parametrize(("change", "reason"), RACES)
def test_no_key_while_the_account_is_ending(owner, paula, change, reason):
    p = Principal(paula, create_session(paula, "native")[0])
    with ThreadPoolExecutor(1) as pool:
        running = []

        def start() -> None:
            running.append(pool.submit(keys.create_key, keys.KeyIn(name="Zu spät", rights={"read"}, days=30), p))
            time.sleep(0.7)

        _end(owner, paula, change, reason, start)
        with pytest.raises(Problem) as e:
            running[0].result(20)
    assert (e.value.status, e.value.code) == (403, "login_required")
    assert q(owner, "SELECT count(*) FROM personal_key WHERE member_id = :m", m=paula) == [(0,)]


def test_retention(owner, client, paula):
    old, recent, live = (new_key(client, paula, name=n)[0] for n in ("alt", "neu", "gültig"))
    with owner.connect() as c:
        tx = c.begin()
        for kid, days in ((old, 91), (recent, 89)):
            c.execute(text("UPDATE personal_key SET revoked_reason = 'self', revoked_at = now() - "
                           "make_interval(days => :d) WHERE id = :i"), {"d": days, "i": kid})
        lifecycle.retention(c)
        left = set(c.execute(text("SELECT id FROM personal_key WHERE member_id = :m"), {"m": paula}).scalars())
        tx.rollback()
    assert left == {recent, live}


# ---------------------------------------------------------------- Verwaltung


def test_admins_grant_list_and_revoke(client, owner, paula):
    kid, key = new_key(client, paula, name="Belegungsplan")
    login(key)
    for m, p, body in (("GET", "", None), ("PUT", "/grants/read", ALL.model_dump()), ("DELETE", f"/keys/{kid}", None)):
        assert app(client, MIA, m, ADMIN + p, json=body).status_code == 403
    out = app(client, ADA, "GET", ADMIN).json()
    assert set(out["grants"]) == set(RIGHTS)
    row = next(k for k in out["keys"] if k["id"] == str(kid))
    assert set(row) == {"id", "name", "member_id", "member", "last_used_at"}
    assert (row["name"], row["member_id"], row["member"]) == ("Belegungsplan", str(paula), "Paula key")
    assert row["last_used_at"]
    try:
        some = NOBODY.model_copy(update={"member_ids": [MIA]}).model_dump(mode="json")
        r = app(client, ADA, "PUT", f"{ADMIN}/grants/write", json=some)
        assert r.status_code == 200 and r.json() == some
        assert app(client, ADA, "PUT", f"{ADMIN}/grants/admin", json=some).status_code == 422
    finally:
        grants(owner, write=ALL)
    assert app(client, ADA, "DELETE", f"{ADMIN}/keys/{kid}").status_code == 204
    assert app(client, ADA, "DELETE", f"{ADMIN}/keys/{uuid7()}").status_code == 404
    assert refused(key) == (401, "key_revoked")
    assert q(owner, "SELECT revoked_reason FROM personal_key WHERE id = :i", i=kid) == [("club_admin",)]
    assert str(kid) not in app(client, ADA, "GET", ADMIN).text
    log = q(owner, "SELECT action, actor_id FROM audit_log WHERE target_id = :i ORDER BY at", i=kid)
    assert log == [("personal_key.create", paula), ("personal_key.revoke", ADA)]


# ---------------------------------------------------------------- Gilt nirgends sonst

# Routen ohne Anmeldung: Anmeldung selbst, Auskünfte über den Verein, Dateien und Links mit eigener Signatur. Mit Key
# antworten sie nicht anders als ohne. Eine neue Route ohne Anmeldung gehört hierher, sonst schlägt der Test fehl.
PUBLIC = {
    "GET /.well-known/clubforge.json", "GET /api/v1/auth/callback", "GET /api/v1/auth/config",
    "GET /api/v1/auth/email/link", "POST /api/v1/auth/email/link", "POST /api/v1/auth/email/start",
    "POST /api/v1/auth/email/verify", "GET /api/v1/auth/jwks.json", "GET /api/v1/auth/login",
    "POST /api/v1/auth/native/email", "POST /api/v1/auth/native/redeem", "GET /api/v1/auth/oidc/{pid}/callback",
    "GET /api/v1/auth/oidc/{pid}/start", "POST /api/v1/auth/refresh", "GET /api/v1/branding/font/{file}",
    "GET /api/v1/branding/{sha}", "GET /api/v1/exports/{export_id}/download",
    "GET /api/v1/files/{attachment_id}/raw", "GET /api/v1/healthz", "GET /api/v1/ical/{token}.ics",
    "GET /api/v1/meet/callback", "GET /api/v1/drive/callback",
    "GET /api/v1/drive/groups/{rudel_id}/files/{file_id}/raw",
    "GET /api/v1/notifications/unsubscribe", "POST /api/v1/notifications/unsubscribe",
    "GET /api/v1/plugins/{slug}/public", "POST /api/v1/plugins/{slug}/session",
    "GET /api/v1/push/vapid-key", "GET /api/v1/readyz", "GET /api/v1/version",
    "GET /api/v1/version/notes",
    "GET /api/v1/webapp/manifest.webmanifest", "GET /api/v1/webapp/{file}", "GET /privacy",
    "GET /delete-account", "GET /plugins/{path:path}", "GET /plugins/open", "GET /plugins/open.js",
    "GET /mcp", "DELETE /mcp",  # immer 405
    # öffentliche Formulare der Plugins: kennen keine Anmeldung, nur ein geöffnetes Formular
    "GET /form/{slug}/{form}", "POST /form/{slug}/{form}",
    "GET /datenschutz", "GET /konto-loeschen",  # frühere Adressen, außerhalb hinterlegt
    # Seite für den zweiten Schritt im Browser: nur mit dem versiegelten Ticket aus der App
    "GET /api/v1/auth/second-factor/browser", "POST /api/v1/auth/second-factor/browser/options",
    "POST /api/v1/auth/second-factor/browser/finish",
    "GET /screen/{token}",  # Bildschirm im Vereinsheim: der Link ist der Zugang
    "GET /embed/calendar/{token}", "GET /embed/calendar/{token}.ics",  # Kalender der Website: ebenso
    # Anmeldeseite für Assistenten: Sitzung nur aus dem Cookie, Token nur gegen Code oder Erneuerungstoken
    "GET /.well-known/oauth-authorization-server", "GET /.well-known/oauth-protected-resource",
    "GET /.well-known/oauth-protected-resource/mcp", "GET /api/v1/oauth/authorize", "POST /api/v1/oauth/authorize",
    "POST /api/v1/oauth/token",
    # Anmeldedienst für Apps: die Person über das Cookie, die App über ihr Geheimnis
    "GET /api/v1/oidc/.well-known/openid-configuration", "GET /api/v1/oidc/jwks.json", "GET /api/v1/oidc/authorize",
    "POST /api/v1/oidc/authorize", "POST /api/v1/oidc/authorize/confirm",
    "GET /api/v1/oidc/logout", "POST /api/v1/oidc/logout", "POST /api/v1/oidc/logout/confirm",
}
PERSONAL = "/api/v1/personal"
LOGIN = {auth.current, auth.current_any, current_integration, current_plugin_user}


def _fill(path: str) -> str:
    return re.sub(r"\{([^}:]+)(:[^}]*)?\}", lambda m: "x" if "slug" in m[1] else str(uuid7()), path)


def test_a_key_works_on_no_other_route(client):
    """Alle Routen der App samt der Unteranwendung `/api/v1/integration`, mit dem gültigen Key einer Vereins-Admin."""
    _, key = new_key(client, ADA, RIGHTS)
    assert login(key).rights == set(RIGHTS)  # sonst sagte die Ablehnung nichts
    for path, route in _routes(main.app.routes):
        calls, mcp = _calls(route.dependant), path == "/mcp" and "POST" in route.methods
        assert (current_caller in calls, current_assistant in calls) == (path.startswith(PERSONAL + "/"), mcp), path
        assert current_personal not in calls, path  # nur über die beiden davor
    refused_elsewhere(client, key, but=lambda p: p.startswith(PERSONAL + "/") or p == "/mcp")


def refused_elsewhere(client, key: str, but) -> None:
    """Jede Route außer `but` lehnt den Zugang ab oder antwortet wie ohne ihn (`PUBLIC`)."""
    seen, wrong, public = set(), [], set()
    for path, route in _routes(main.app.routes):
        if but(path) and not (path == "/mcp" and "POST" not in route.methods):
            continue
        for method in route.methods - {"HEAD", "OPTIONS"}:
            seen.add(path)
            url = _fill(path)
            with_key = client.request(method, url, headers={"Authorization": f"Bearer {key}"})
            if with_key.status_code == 401:
                continue
            if path == "/api/v1/auth/token":  # nimmt nur das Cookie der Sitzung
                assert (with_key.status_code, with_key.json()["code"]) == (403, "cookie_required")
                continue
            without = client.request(method, url)
            # 422 kommt erst nach der Anmeldung, zählt also nur, wo es keine gibt
            if without.status_code == with_key.status_code and not _calls(route.dependant) & LOGIN:
                public.add(f"{method} {path}")
            else:
                wrong.append(f"{method} {path}: {with_key.status_code}")
    assert not wrong
    expected = {x for x in PUBLIC if x.endswith(" /mcp") or not but(x.split(" ", 1)[1])}
    assert public == expected, (public - expected, expected - public)
    # die Aufzählung hat nichts ausgelassen
    documented = set(main.app.openapi()["paths"])
    documented |= {f"/api/v1/integration{p}" for p in integrations.api.openapi()["paths"]}
    assert {p for p in documented if not but(p)} <= seen and len(documented) > 100


def test_a_key_is_no_session(client):
    """Auch nicht als Cookie, Erneuerungstoken oder Einmal-Code, und nicht am Sync"""
    _, key = new_key(client, ADA, RIGHTS)
    for raw in (key, f"{uuid7()}.{key}"):
        for name in (auth.SESSION_COOKIE, auth.LEGACY_SESSION_COOKIE):
            for path in ("/api/v1/auth/token", "/api/v1/me", ME):
                r = httpx.get(str(client.base_url).rstrip("/") + path, headers={"Cookie": f"{name}={raw}"})
                r = r if r.status_code != 405 else httpx.post(str(client.base_url).rstrip("/") + path,
                                                              headers={"Cookie": f"{name}={raw}", "X-CF-CSRF": "1"})
                assert r.status_code == 401, (name, path, r.text)
        assert client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).status_code == 401
    r = client.post("/api/v1/auth/native/redeem", json={"code": key, "code_verifier": "x" * 43})
    assert r.status_code in (400, 401), r.text
    for scheme in ("Token", "Bearer"):
        r = httpx.post(f"{POWERSYNC}/sync/stream", json={"buckets": []}, headers={"Authorization": f"{scheme} {key}"})
        assert r.status_code == 401, r.text


def test_a_session_is_no_key():
    from fastapi import Response

    for value in (None, "", f"Bearer {token_for(ADA)}", "Bearer cfi_x", "Bearer cfp_x", "Basic cfk_x"):
        with pytest.raises(Problem) as e:
            current_personal(Response(), value)
        assert (e.value.status, e.value.code) == (401, "unauthenticated"), value


def test_a_key_in_the_url_stays_out_of_the_log():
    flt = next(f for f in logging.getLogger("uvicorn.access").filters if isinstance(f, main.RedactTokens))
    for path in ("/api/v1/personal/my_agenda?key=cfk_geheim-1_x&a=1", "/api/v1/personal/cfk_geheim-1_x",
                 "/mcp?access_token=cfo_geheim-1", "/mcp?x=cfr_geheim-1"):
        rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                                ("10.0.0.1:1", "GET", path, "1.1", 404), None)
        assert flt.filter(rec) and "geheim" not in rec.getMessage()
