"""Verwaltung der Plugins (Schnittstellen § 4 und § 9.1): installieren, freigeben, aktualisieren, zurückdrehen,
Token und Geheimnisse, Einstellungen, Ereignisse an den Dienst, Entfernen, Sicht der App.

Zugestellt wird im Testprozess an einen eigenen Empfänger (wie test_integrations.py); der Worker erreicht ihn nicht."""

import asyncio
import io
import json
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import db, lifecycle, webhooks
from clubforge.config import settings
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.integrations import token_hash
from clubforge.plugins import jobs, registry
from clubforge.plugins.admin import _body
from clubforge.plugins.api import allowed, write_by
from clubforge.plugins.headers import own_hosts
from clubforge.plugins.package import MAX_ZIP
from clubforge.plugins.scopes import ALWAYS_SENT, WEBHOOKS

from .conftest import PERSONAS, token_for
from .test_chats import wait_dispatched
from .test_delivery import Receiver
from .test_integrations import LATER, admin, api, deliveries, enqueue, fake_event, go, one, set_modules, stored_event
from .test_plugins_registry import example, remove_all
from .test_privacy import make_member

ADA, TOM, MIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole"))
SCHWIMMEN, KASSE = stable("rudel", "schwimmen"), stable("rudel", "kasse")  # offen, privat
URL = "https://dienst.example.org/clubforge"
JSON = {"Content-Type": "application/json"}


@pytest.fixture(scope="module")
def receiver():
    r = Receiver()
    yield r
    r.server.shutdown()


@pytest.fixture
def slug(owner):
    s = f"pytest-{str(uuid7())[-8:]}"
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'modules'")
    set_modules(owner, {**(before[0] if before else {}), "integrations": True})
    yield s
    remove_all(owner, [s, f"{s}-b"])
    set_modules(owner, before[0] if before else None)


def call(client, method: str, path: str = "", who: UUID = ADA, **kw):
    return client.request(method, f"/api/v1/admin/plugins{path}",
                          headers={"Authorization": f"Bearer {token_for(who)}", **kw.pop("headers", {})}, **kw)


def ok(r, status: int = 200) -> dict:
    assert r.status_code == status, r.text
    return r.json()


def problem(r) -> tuple[int, str]:
    return r.status_code, r.json()["code"]


def upload(client, doc: dict, **kw):
    return call(client, "POST", content=json.dumps(doc), headers=JSON, **kw)


def package(doc: dict, files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("clubforge-plugin.json", json.dumps(doc))
        for name, content in files.items():
            z.writestr(name, content)
    return buf.getvalue()


def upload_zip(client, doc: dict, files: dict[str, str], **kw):
    return call(client, "POST", content=package(doc, files), headers={"Content-Type": "application/zip"}, **kw)


def pages(doc: dict) -> dict[str, str]:
    return {p["path"]: "<!doctype html>" for p in doc["pages"] if p["kind"] == "app"}


def calendar(slug: str, version: str = "1.0.0", **changes) -> dict:
    return example("wettkampfkalender", slug, version=version, **changes)


def install(client, doc: dict, **body) -> dict:
    """Hochladen und mit allen Pflichtrechten freigeben, ohne andere Angabe auf Gruppen beschränkt"""
    assert ok(upload(client, doc), 201)["state"] == "review"
    service = {"service_url": URL} if doc.get("service", {}).get("mode") == "external" else {}
    return ok(call(client, "POST", f"/{doc['id']}/approve", json={
        "scopes": doc.get("scopes", []), "groups_bound": True, **service, **body}))


def entry(client, slug: str) -> dict:
    return next(p for p in ok(call(client, "GET"))["plugins"] if p["slug"] == slug)


def logged(owner, slug: str) -> list:
    with owner.connect() as c:
        return c.execute(text("SELECT action, before, after, note FROM audit_log WHERE note = :s ORDER BY at, id"),
                         {"s": slug}).all()


def point_to(owner, slug: str, receiver, status: int) -> tuple[UUID, UUID]:
    """Abo auf den Empfänger im Test umbiegen; die Verwaltung nimmt http und 127.0.0.1 nicht an. (Abo, Konto)"""
    with owner.begin() as c:
        return tuple(c.execute(text("""UPDATE webhook_subscription s SET url = :u FROM plugin p
                                       WHERE p.slug = :s AND s.account_id = p.account_id
                                       RETURNING s.id, s.account_id"""),
                               {"u": f"http://127.0.0.1:{receiver.port}/s/{status}/{slug}", "s": slug}).one())


# ---------------------------------------------------------------- Hochladen und Freigeben


def test_installieren_und_freigeben(client, owner, slug):
    doc = calendar(slug)
    first = ok(upload(client, doc), 201)
    assert (first["slug"], first["version"], first["state"], first["widened"]) == (slug, "1.0.0", "review", [])
    e = entry(client, slug)
    assert (e["version"], e["pending"]["version"], e["scopes"], e["token"]) == (None, "1.0.0", [], None)
    assert problem(call(client, "GET", f"/{slug}/settings")) == (409, "not_approved")
    done = ok(call(client, "POST", f"/{slug}/approve", json={
        "version": "1.0.0", "scopes": ["events:read", "events:write", "groups:read"], "service_url": URL + "/",
        "groups_bound": True, "group_ids": [str(SCHWIMMEN)]}))
    assert done["state"] == "active" and done["token"].startswith("cfi_")
    assert done["webhook_secret"].startswith("whsec_")
    e = entry(client, slug)
    assert (e["version"], e["pending"], e["service_url"], e["group_ids"]) == ("1.0.0", None, URL, [str(SCHWIMMEN)])
    assert e["webhook"]["url"] == f"{URL}/webhook" and e["settings_missing"] == ["region"]
    acc = one(owner, "SELECT a.* FROM service_account a JOIN plugin p ON p.account_id = a.id WHERE p.slug = :s", s=slug)
    assert acc.scopes == ["events:read", "events:write", "groups:read", f"ext:write:{slug}"]
    sub = one(owner, "SELECT event_types FROM webhook_subscription WHERE account_id = :a", a=acc.id)
    assert set(sub.event_types) == {"EventUpdated", "EventDeleted", *ALWAYS_SENT}
    # Geheimnisse stehen nur in der einen Antwort
    everything = json.dumps([ok(call(client, "GET")), [tuple(r) for r in logged(owner, slug)]], default=str)
    assert done["token"] not in everything and done["webhook_secret"] not in everything
    actions = [r.action for r in logged(owner, slug)]
    assert actions.count("access.set") == 1  # Freigabe für alle; gleiche Transaktion wie `plugin.upload`, Folge offen
    assert [a for a in actions if a != "access.set"] == ["plugin.upload", "plugin.approve", "plugin.activate"]


def test_nur_vereins_admins_und_nur_mit_modul(client, owner, slug):
    install(client, calendar(slug))
    for method, path in (("GET", ""), ("POST", ""), ("POST", f"/{slug}/approve"), ("PATCH", f"/{slug}"),
                         ("POST", f"/{slug}/token"), ("POST", f"/{slug}/webhook-secret"),
                         ("POST", f"/{slug}/webhook/enable"), ("GET", f"/{slug}/settings"),
                         ("PUT", f"/{slug}/settings"), ("POST", f"/{slug}/rollback"), ("DELETE", f"/{slug}/pending"),
                         ("DELETE", f"/{slug}")):
        body = json.dumps(calendar(f"{slug}-b")) if path == "" else json.dumps(
            {"scopes": []} if path.endswith("approve") else {"values": {}} if path.endswith("settings") else {})
        assert problem(call(client, method, path, who=TOM, content=body, headers=JSON)) == (403, "forbidden"), path
    set_modules(owner, {"integrations": False})
    assert problem(call(client, "GET")) == (403, "module_disabled")


def test_ungueltige_manifeste_nennen_die_stelle(client, slug):
    r = upload(client, {**calendar(slug), "scopes": ["events:read", "events:write", "erfunden"]})
    assert problem(r) == (422, "invalid_manifest")
    assert {"path": "/scopes/2", "message": "Dieses Recht gibt es nicht"} in r.json()["issues"]
    r = call(client, "POST", content=json.dumps({**calendar(slug), "id": "open"}),
             headers={**JSON, "Accept-Language": "en"})
    assert r.json()["issues"] == [{"path": "/id", "message": "This name is reserved"}]
    assert problem(upload(client, calendar(slug, min_clubforge="99.0.0"))) == (422, "clubforge_too_old")
    assert problem(upload(client, example("auslagen", slug))) == (422, "package_required")
    r = call(client, "POST", content="x", headers={"Content-Type": "text/plain"})
    assert problem(r) == (415, "unsupported_type")
    assert problem(call(client, "POST", content="[" * 300_000, headers=JSON)) == (413, "too_large")


@pytest.mark.parametrize(("body", "want"), [
    ({"scopes": ["events:read", "events:write"]}, (422, "scope_required")),
    ({"scopes": ["events:read", "events:write", "groups:read", "members:read"]}, (422, "invalid_scope")),
    ({"connect_hosts": ["fremd.example.org"]}, (422, "invalid_host")),
    ({"roles": {"kasse": {"member_ids": [str(MIA)]}}}, (422, "invalid_role")),
    ({"group_ids": [str(KASSE)]}, (422, "invalid_rudel")),
    ({"group_ids": [str(uuid7())]}, (422, "invalid_rudel")),
    ({"service_url": "http://dienst.example.org"}, (422, "invalid_url")),
    ({"service_url": "https://10.0.0.1"}, (422, "invalid_url")),
    ({"service_url": "https://dienst.example.org/x?y=1"}, (422, "invalid_url")),
    ({"service_url": None}, (422, "service_url_required")),
    ({"version": "9.9.9"}, (409, "version_changed")),
])
def test_freigabe_prueft_jede_angabe(client, slug, body, want):
    ok(upload(client, calendar(slug)), 201)
    r = call(client, "POST", f"/{slug}/approve",
             json={"scopes": ["events:read", "events:write", "groups:read"], "service_url": URL,
                   "groups_bound": True, **body})
    assert problem(r) == want
    assert entry(client, slug)["version"] is None  # nichts davon halb übernommen


def test_eigene_hosts_sind_nie_ein_ziel(client, slug):
    """`connect_hosts` und Dienst mit dem Host von App oder Sync"""
    own = sorted(own_hosts(settings.public_url, settings.sync_url))
    listed = ok(call(client, "GET"))["own_hosts"]
    assert listed == own and own
    if not any("." in h for h in own):
        pytest.skip("Der Stack läuft ohne Domain, ein Manifest kann den Host nicht nennen")
    host = next(h for h in own if "." in h)
    ok(upload(client, calendar(slug)), 201)
    r = call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "events:write", "groups:read"],
                                                       "service_url": f"https://{host}"})
    assert problem(r) == (422, "own_host")
    doc = example("trainingsstatistik", f"{slug}-b", connect_hosts=[host, "api.example.org"])
    ok(upload_zip(client, doc, pages(doc)), 201)
    body = {"scopes": doc["scopes"], "connect_hosts": [host]}
    assert problem(call(client, "POST", f"/{slug}-b/approve", json=body)) == (422, "own_host")
    ok(call(client, "POST", f"/{slug}-b/approve", json={**body, "connect_hosts": ["api.example.org"]}))
    assert problem(call(client, "PATCH", f"/{slug}-b", json={"connect_hosts": [host]})) == (422, "own_host")


def test_gleicher_name_zweimal(client, owner, slug):
    install(client, calendar(slug))
    install(client, calendar(f"{slug}-b"))
    names = [r[0] for r in (one(owner, """SELECT a.name FROM service_account a JOIN plugin p ON p.account_id = a.id
                                          WHERE p.slug = :s""", s=s) for s in (slug, f"{slug}-b"))]
    assert names[1] == f"{slug}-b" and names[0] in ("Wettkampfkalender", slug)
    assert entry(client, slug)["name"] == entry(client, f"{slug}-b")["name"]


def test_namespace_eines_dienstkontos_bleibt_seins(client, owner, slug):
    aid = UUID(ok(admin(client, "POST", "/accounts", json={"name": f"Alt {slug}", "scopes": [f"ext:write:{slug}"]}),
                  201)["id"])
    token = ok(admin(client, "POST", f"/accounts/{aid}/tokens", json={}), 201)["token"]
    ok(api(client, token, "PUT", f"/ext/{slug}/notiz/x", json={"owner_type": "club", "data": {"a": 1}}))
    assert problem(upload(client, calendar(slug))) == (409, "namespace_taken")
    ok(admin(client, "DELETE", f"/accounts/{aid}"))
    assert problem(upload(client, calendar(slug))) == (409, "namespace_taken")  # die Daten liegen noch da
    ok(admin(client, "DELETE", f"/namespaces/{slug}"))
    ok(upload(client, calendar(slug)), 201)


def test_paket_als_zip(client, owner, slug):
    doc = example("trainingsstatistik", slug, version="1.0.0")
    files = {**pages(doc), "app.js": "1"}
    as_zip = {"Content-Type": "application/zip"}
    assert problem(call(client, "POST", content=b"PK", headers=as_zip)) == (422, "invalid_manifest")
    r = upload_zip(client, doc, {"app.js": "1"})
    assert problem(r) == (422, "invalid_manifest") and r.json()["issues"][0]["path"].startswith("/pages/")
    assert problem(upload_zip(client, doc, files, who=TOM)) == (403, "forbidden")
    assert ok(upload_zip(client, doc, files), 201)["state"] == "review"
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": doc["scopes"]}))

    def script() -> bytes | None:
        r = one(owner, """SELECT f.content FROM plugin_file f JOIN plugin p ON p.active_version = f.version_id
                          WHERE p.slug = :s AND f.path = 'app.js'""", s=slug)
        return bytes(r[0]) if r else None

    assert script() == b"1"
    assert problem(upload_zip(client, doc, {**files, "app.js": "2"})) == (409, "version_exists")
    ok(call(client, "DELETE", f"/{slug}"))  # neu installiert liefert dieselbe Fassung die neue Datei
    ok(upload_zip(client, doc, {**files, "app.js": "2"}), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": doc["scopes"]}))
    assert script() == b"2"


# ---------------------------------------------------------------- Aktualisieren und Zurückdrehen


def test_update_ohne_ausweitung_wird_sofort_aktiv(client, owner, slug):
    install(client, calendar(slug))
    r = ok(upload(client, calendar(slug, "1.1.0", webhooks=["EventUpdated"])), 201)
    assert (r["state"], r["widened"]) == ("active", [])
    e = entry(client, slug)
    assert (e["version"], e["previous_version"], e["pending"]) == ("1.1.0", "1.0.0", None)
    assert "EventDeleted" not in one(owner, """SELECT event_types FROM webhook_subscription s JOIN plugin p
                                               ON p.account_id = s.account_id WHERE p.slug = :s""", s=slug)[0]
    assert problem(upload(client, calendar(slug, "1.1.0", webhooks=[]))) == (409, "version_exists")
    ok(upload(client, calendar(slug, "1.2.0", webhooks=["EventUpdated"])), 201)
    versions = one(owner, """SELECT array_agg(v.version ORDER BY v.version) FROM plugin_version v
                             JOIN plugin p ON p.id = v.plugin_id WHERE p.slug = :s""", s=slug)[0]
    assert versions == ["1.1.0", "1.2.0"]  # ältere Fassungen räumt der Server auf


def test_ausweitung_wartet_und_die_alte_laeuft_weiter(client, slug):
    install(client, calendar(slug))
    r = ok(upload(client, calendar(slug, "2.0.0", scopes=["events:read", "events:write", "groups:read", "news:read"],
                                   webhooks=["EventUpdated", "NewsPublished"])), 201)
    assert (r["state"], r["widened"]) == ("review", ["scopes/news:read", "webhooks/NewsPublished"])
    e = entry(client, slug)
    assert (e["version"], e["pending"]["widened"]) == ("1.0.0", r["widened"])
    assert "news:read" not in e["effective_scopes"]


def test_wechsel_auf_identitaet_wartet_ohne_neue_rechte(client, owner, slug):
    install(client, calendar(slug, identity="none"))
    ok(call(client, "PATCH", f"/{slug}", json={"public": True}))
    r = ok(upload(client, calendar(slug, "1.1.0")), 201)
    assert (r["state"], r["widened"]) == ("review", ["identity"])
    assert entry(client, slug)["manifest"]["identity"] == "none"
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "events:write", "groups:read"]}))
    e = entry(client, slug)
    assert (e["manifest"]["identity"], e["public"]) == ("required", False)  # öffentlich gilt dann nicht mehr


def test_bisher_abgelehntes_wahlrecht_wird_pflicht(client, slug):
    install(client, calendar(slug))  # notify:send ist freiwillig und nicht erteilt
    doc = calendar(slug, "1.1.0", scopes=["events:read", "events:write", "groups:read", "notify:send"],
                   optional_scopes=[])
    assert ok(upload(client, doc), 201)["state"] == "review"


def test_erstes_web_paket_ist_eine_ausweitung(client, slug):
    page = {"id": "start", "title": {"de": "Start"}, "kind": "blocks", "blocks": ["karte"]}
    block = {"id": "karte", "type": "ui.card", "title": {"de": "Hallo"}}
    install(client, calendar(slug, blocks=[block], pages=[page]))
    new = calendar(slug, "1.1.0", blocks=[block], pages=[
        {"id": "start", "title": {"de": "Start"}, "kind": "app", "path": "index.html"}])
    r = ok(upload_zip(client, new, pages(new)), 201)
    assert (r["state"], r["widened"]) == ("review", ["package"])


def test_zurueck_nimmt_rechte_weg_und_fragt_bei_mehr(client, slug):
    small = ["events:read"]
    service = dict(optional_scopes=[], webhooks=[])
    install(client, calendar(slug, scopes=small, **service))
    ok(upload(client, calendar(slug, "2.0.0", scopes=[*small, "groups:read"], **service)), 201)
    token = ok(call(client, "POST", f"/{slug}/token"), 201)["token"]
    assert problem(api(client, token, "GET", "/groups")) == (403, "missing_scope")
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": [*small, "groups:read"]}))
    names = [g["id"] for g in ok(api(client, token, "GET", "/groups"))["groups"]]
    assert str(SCHWIMMEN) in names and str(KASSE) not in names
    back = ok(call(client, "POST", f"/{slug}/rollback"))
    assert (back["version"], back["state"]) == ("1.0.0", "active")
    assert problem(api(client, token, "GET", "/groups")) == (403, "missing_scope")  # erteilt, aber nicht mehr verlangt
    e = entry(client, slug)
    assert (e["previous_version"], e["effective_scopes"]) == ("2.0.0", small)
    # wieder nach vorn: 2.0.0 verlangt mehr als die aktive, also nicht ohne Freigabe
    again = ok(call(client, "POST", f"/{slug}/rollback"))
    assert (again["state"], again["widened"]) == ("review", ["scopes/groups:read"])
    assert entry(client, slug)["version"] == "1.0.0"


def test_rechte_die_sich_ueber_fassungen_ausschliessen(client, slug):
    service = dict(optional_scopes=[], webhooks=[])
    install(client, calendar(slug, scopes=["events:read", "commitments:read"], **service))
    ok(upload(client, calendar(slug, "2.0.0", scopes=["events:read", "stats:pseudonymous"], **service)), 201)
    r = call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "stats:pseudonymous"]})
    assert problem(r) == (409, "scope_conflict") and r.json()["scopes"] == ["stats:pseudonymous"]
    # auch über den Umweg eines freiwilligen Rechts in einer Fassung dazwischen
    ok(upload(client, calendar(slug, "3.0.0", scopes=["events:read"], optional_scopes=["stats:pseudonymous"],
                               webhooks=[])), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    r = call(client, "PATCH", f"/{slug}", json={"scopes": ["events:read", "stats:pseudonymous"]})
    assert problem(r) == (409, "scope_conflict")


# ---------------------------------------------------------------- Ändern


def shirts(slug: str, version: str, sync: bool | None) -> dict:
    """Eine Sammlung ohne Seiten und Blöcke; None: Die Fassung kennt sie nicht"""
    doc = {**example("trikotgroesse", slug, version=version), "blocks": [], "slots": [], "pages": [], "collections": {}}
    if sync is not None:
        doc["collections"] = {"liste": {"schema": {"type": "object", "properties": {"x": {"type": "string"}}},
                                        "owner": "club", "read": ["viewers"], "write": ["author"], "sync": sync}}
    return doc


def approve_all(client, doc: dict) -> None:
    ok(call(client, "POST", f"/{doc['id']}/approve", json={"scopes": doc.get("scopes", [])}))


def test_offline_verteiltes_wird_nicht_vertraulich(client, owner, slug):
    install(client, shirts(slug, "1.0.0", False))
    ok(upload(client, shirts(slug, "1.1.0", True)), 201)
    approve_all(client, shirts(slug, "1.1.0", True))
    r = upload(client, shirts(slug, "1.2.0", False))
    assert problem(r) == (409, "sync_fixed") and "liste" in r.json()["detail"]
    r = call(client, "POST", f"/{slug}/rollback", headers={"Accept-Language": "en"})  # 1.0.0 war noch nicht verteilt
    assert problem(r) == (409, "sync_fixed") and "new collection" in r.json()["detail"]
    e = entry(client, slug)
    assert (e["version"], e["pending"]) == ("1.1.0", None)
    # Umweg: weglassen und später anders wieder aufnehmen, solange es noch Datensätze gibt
    with owner.begin() as c:
        c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, data)
                          VALUES (:i, :n, 'liste', 'x', 'club', '{}')"""), {"i": uuid7(), "n": slug})
    for v in ("1.3.0", "1.4.0"):
        assert ok(upload(client, shirts(slug, v, None)), 201)["state"] == "active"
    assert problem(upload(client, shirts(slug, "1.5.0", False))) == (409, "sync_fixed")
    # Entfernen leert die Datensätze, danach beginnt der Name neu
    ok(call(client, "DELETE", f"/{slug}"))
    install(client, shirts(slug, "1.6.0", False))


def test_name_klingt_nicht_nach_der_app(client, slug):
    r = upload(client, {**calendar(slug), "name": {"de": "Kalender", "en": "Club-Forge Security"}})
    assert problem(r) == (422, "invalid_manifest")
    assert r.json()["issues"] == [{"path": "/name/en", "message": "Der Name darf nicht „clubforge“ enthalten"}]


def test_aendern_wirkt_sofort(client, owner, slug):
    install(client, calendar(slug))
    ok(call(client, "PATCH", f"/{slug}", json={
        "scopes": ["events:read", "events:write", "groups:read", "notify:send"],
        "service_url": "https://neu.example.org", "group_ids": [str(SCHWIMMEN)]}))
    e = entry(client, slug)
    assert "notify:send" in e["effective_scopes"] and e["webhook"]["url"] == "https://neu.example.org/webhook"
    assert e["group_ids"] == [str(SCHWIMMEN)]
    for body, want in (({"scopes": ["events:read"]}, (422, "scope_required")),
                       ({"service_url": "https://localhost"}, (422, "invalid_url")),
                       ({"public": True}, (422, "identity_required")),
                       ({"status": "removing"}, (422, "invalid_input"))):
        assert problem(call(client, "PATCH", f"/{slug}", json=body)) == want
    assert problem(call(client, "PATCH", "/gibt-es-nicht", json={})) == (404, "plugin_not_found")
    last = logged(owner, slug)[-1]
    assert last.action == "plugin.update" and last.before["service_url"] == URL
    assert "notify:send" in last.after["scopes"]


def test_rollen_ueber_vereinsrolle_und_person(client, owner, slug):
    doc = calendar(slug, roles=[{"id": "leitung", "label": {"de": "Leitung"}}])
    role = one(owner, """SELECT mr.club_role_id, mr.member_id FROM member_role mr JOIN member m ON m.id = mr.member_id
                         WHERE m.status = 'active' AND m.app_blocked_at IS NULL LIMIT 1""")
    done = install(client, doc, roles={"leitung": {"club_roles": [str(role.club_role_id)], "member_ids": [str(MIA)]}})
    assert entry(client, slug)["roles"] == {
        "leitung": {"club_roles": [str(role.club_role_id)], "member_ids": [str(MIA)]}}

    def named() -> tuple[dict, int]:
        own = ok(api(client, done["token"], "GET", "/plugin"))
        rows = one(owner, "SELECT count(*) FROM plugin_subject s JOIN plugin p ON p.id = s.plugin_id WHERE p.slug = :s",
                   s=slug)[0]
        return next(r for r in own["roles"] if r["role"] == "leitung"), rows

    # Ohne Zustimmung erfährt der Dienst nur, dass die Rolle besetzt ist, und es entsteht keine Kennung
    before, rows = named()
    assert (before["persons"], before["occupied"], rows) == ([], True, 0) and before["unnamed"] != 0
    with owner.begin() as c:
        c.execute(text("""INSERT INTO plugin_consent (plugin_id, member_id, kind, scope, background)
                          SELECT id, m, 'identity', 'identity', false FROM plugin, unnest(CAST(:m AS uuid[])) m
                          WHERE slug = :s"""), {"s": slug, "m": list({MIA, role.member_id, ADA})})
    own = ok(api(client, done["token"], "GET", "/plugin"))
    with owner.connect() as c:
        subjects = {str(r.subject): r.member_id for r in c.execute(text(
            "SELECT s.* FROM plugin_subject s JOIN plugin p ON p.id = s.plugin_id WHERE p.slug = :s"), {"s": slug})}
    people = {r["role"]: {subjects[x] for x in r["persons"]} for r in own["roles"]}
    assert {MIA, role.member_id} <= people["leitung"] and ADA in people["club_admin"]
    assert not {str(MIA), str(ADA)} & set(json.dumps(own).replace('"', " ").split())  # nie die Mitglieds-ID
    with owner.begin() as c:  # Widerruf: Die Kennung gibt es noch, genannt wird sie nicht mehr
        c.execute(text("DELETE FROM plugin_consent WHERE member_id = :m"), {"m": MIA})
    after, rows = named()
    assert MIA not in {subjects[x] for x in after["persons"]} and after["unnamed"] != 0 and rows == len(subjects)
    with owner.begin() as c:  # abgelaufen zählt wie widerrufen
        c.execute(text("UPDATE plugin_consent SET expires_at = now() - interval '1 minute' WHERE member_id = :m"),
                  {"m": role.member_id})
    assert role.member_id not in {subjects[x] for x in named()[0]["persons"]}


def test_ab_fuenf_ungenannten_steht_die_zahl(client, owner, slug):
    with owner.connect() as c:
        five = [str(m) for m in c.execute(text("SELECT id FROM member WHERE listed AND NOT is_club_admin "
                                               "AND app_blocked_at IS NULL ORDER BY id LIMIT 5")).scalars()]
    doc = calendar(slug, roles=[{"id": r, "label": {"de": r}} for r in ("viele", "wenige", "leer")])
    token = install(client, doc, roles={"viele": {"member_ids": five}, "wenige": {"member_ids": five[:4]}})["token"]
    got = {r["role"]: r for r in ok(api(client, token, "GET", "/plugin"))["roles"]}
    assert got["viele"] == {"role": "viele", "occupied": True, "unnamed": 5, "persons": []}
    assert got["wenige"] == {"role": "wenige", "occupied": True, "unnamed": None, "persons": []}
    assert got["leer"] == {"role": "leer", "occupied": False, "unnamed": 0, "persons": []}


def test_ausgetretene_und_private_gruppen_blockieren_das_speichern_nicht(client, owner, slug):
    """Die Verwaltung schickt den ganzen Stand zurück und kann beide nicht mehr anzeigen."""
    gone = make_member(owner, "plugin-rolle", inactive_days=1)
    install(client, calendar(slug, roles=[{"id": "team", "label": {"de": "Team"}}]), group_ids=[str(SCHWIMMEN)],
            roles={"team": {"member_ids": [str(MIA)]}})
    with owner.begin() as c:
        pid = c.execute(text("SELECT id FROM plugin WHERE slug = :s"), {"s": slug}).scalar()
        c.execute(text("INSERT INTO plugin_role (plugin_id, role, member_id) VALUES (:p, 'team', :m)"),
                  {"p": pid, "m": gone})
        c.execute(text("INSERT INTO plugin_group (plugin_id, rudel_id) VALUES (:p, :r)"), {"p": pid, "r": KASSE})
    e = entry(client, slug)
    assert str(gone) in e["roles"]["team"]["member_ids"] and str(KASSE) in e["group_ids"]
    ok(call(client, "PATCH", f"/{slug}", json={"roles": e["roles"], "group_ids": e["group_ids"]}))
    e = entry(client, slug)
    assert (e["roles"]["team"]["member_ids"], e["group_ids"]) == ([str(MIA)], sorted([str(SCHWIMMEN), str(KASSE)]))
    r = call(client, "PATCH", f"/{slug}", json={"roles": {"team": {"member_ids": [str(gone)]}}})
    assert problem(r) == (422, "invalid_role")  # neu zuordnen geht nicht


def test_abschalten_sperrt_dienst_und_app(client, owner, slug):
    token = install(client, calendar(slug))["token"]
    ok(api(client, token, "GET", "/plugin"))
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    assert api(client, token, "GET", "/plugin").status_code == 401
    assert slug not in [p["slug"] for p in ok(client.get("/api/v1/plugins", headers={
        "Authorization": f"Bearer {token_for(MIA)}"}))]
    ok(upload(client, calendar(slug, "1.0.1")), 201)  # ein Update schaltet nicht wieder ein
    assert entry(client, slug)["status"] == "disabled" and api(client, token, "GET", "/plugin").status_code == 401
    ok(call(client, "PATCH", f"/{slug}", json={"status": "enabled"}))
    ok(api(client, token, "GET", "/plugin"))
    assert {"plugin.disable", "plugin.enable"} <= {r.action for r in logged(owner, slug)}


# ---------------------------------------------------------------- Zugang


def test_token_wechseln(client, owner, slug):
    old = install(client, calendar(slug))["token"]
    new = ok(call(client, "POST", f"/{slug}/token"), 201)["token"]
    for t in (old, new):  # einen Tag lang gelten beide
        ok(api(client, t, "GET", "/plugin"))
    left = one(owner, "SELECT expires_at - now() FROM service_token WHERE token_hash = :h", h=token_hash(old))[0]
    assert timedelta(hours=23) < left <= timedelta(hours=24)
    with owner.begin() as c:
        c.execute(text("UPDATE service_token SET expires_at = now() - interval '1 second' WHERE token_hash = :h"),
                  {"h": token_hash(old)})
    assert api(client, old, "GET", "/plugin").json()["code"] == "token_expired"
    last = ok(call(client, "POST", f"/{slug}/token", json={"revoke": True}), 201)["token"]
    assert api(client, new, "GET", "/plugin").json()["code"] == "token_revoked"
    ok(api(client, last, "GET", "/plugin"))


def test_abgelaufenes_token_ersetzt_nur_wer_das_neue_zeigt(client, owner, slug):
    """Sonst entstünde beim Ändern ein Token, das niemand kennt, und die Warnung verschwände."""
    install(client, calendar(slug))
    ok(upload(client, calendar(slug, "1.1.0")), 201)
    with owner.begin() as c:
        c.execute(text("""UPDATE service_token t SET expires_at = now() - interval '1 day' FROM plugin p
                          WHERE p.slug = :s AND t.account_id = p.account_id"""), {"s": slug})

    def tokens() -> int:
        return one(owner, """SELECT count(*) FROM service_token t JOIN plugin p ON p.account_id = t.account_id
                             WHERE p.slug = :s""", s=slug)[0]

    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": []}))
    ok(call(client, "POST", f"/{slug}/rollback"))
    ok(upload(client, calendar(slug, "1.2.0")), 201)
    assert tokens() == 1 and entry(client, slug)["token"]["expires_soon"] is True
    ok(upload(client, calendar(slug, "2.0.0", webhooks=["EventUpdated", "EventDeleted", "EventCreated"])), 201)
    r = ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "events:write", "groups:read"]}))
    assert r["token"].startswith("cfi_") and entry(client, slug)["token"]["expires_soon"] is False


def test_ablauf_steht_in_der_verwaltung_und_in_der_glocke(client, owner, slug):
    token = install(client, calendar(slug))["token"]
    assert entry(client, slug)["token"]["expires_soon"] is False
    tid = one(owner, "SELECT id FROM service_token WHERE token_hash = :h", h=token_hash(token))[0]

    def notices() -> int:
        with owner.begin() as c:
            jobs.token_notices(c, datetime.now(UTC))
            return c.execute(text("SELECT count(*) FROM domain_event WHERE aggregate_id = :t"), {"t": tid}).scalar()

    assert notices() == 0
    with owner.begin() as c:
        c.execute(text("UPDATE service_token SET expires_at = now() + interval '29 days' WHERE id = :t"), {"t": tid})
    assert entry(client, slug)["token"]["expires_soon"] is True
    assert notices() == 1 and notices() == 1  # genau einmal je Token
    wait_dispatched(owner, tid)
    with owner.connect() as c:
        got = c.execute(text("""SELECT member_id, body FROM notification WHERE title LIKE '%Wettkampfkalender%'
                                AND created_at > now() - interval '2 minutes'""")).all()
    assert ADA in {r.member_id for r in got} and TOM not in {r.member_id for r in got}


def test_webhook_geheimnis_wechseln_und_wieder_einschalten(client, owner, slug):
    old = install(client, calendar(slug))["webhook_secret"]
    new = ok(call(client, "POST", f"/{slug}/webhook-secret"), 201)["webhook_secret"]
    row = one(owner, """SELECT s.id, s.secret_enc FROM webhook_subscription s
                        JOIN plugin p ON p.account_id = s.account_id WHERE p.slug = :s""", s=slug)
    assert webhooks.decrypt(row.secret_enc) == new != old
    with owner.begin() as c:
        c.execute(text("UPDATE webhook_subscription SET disabled_at = now(), failures = 20 WHERE id = :i"),
                  {"i": row.id})
    assert entry(client, slug)["webhook"]["disabled_at"] is not None
    ok(call(client, "POST", f"/{slug}/webhook/enable"))
    assert entry(client, slug)["webhook"] == {"url": f"{URL}/webhook", "failures": 0, "disabled_at": None}


def test_ohne_dienst_kein_zugang(client, slug):
    done = install(client, example("trikotgroesse", slug))
    assert "token" not in done and "webhook_secret" not in done
    assert problem(call(client, "POST", f"/{slug}/token")) == (409, "no_service")
    assert entry(client, slug)["token"] is None


def test_alte_verwaltung_aendert_kein_plugin(client, owner, slug):
    install(client, calendar(slug))
    aid, sid, tid = one(owner, """SELECT p.account_id, s.id, t.id FROM plugin p
                                  JOIN webhook_subscription s ON s.account_id = p.account_id
                                  JOIN service_token t ON t.account_id = p.account_id WHERE p.slug = :s""", s=slug)
    for method, path, body in (
            ("PATCH", f"/accounts/{aid}", {"scopes": ["members:read"]}), ("DELETE", f"/accounts/{aid}", None),
            ("POST", f"/accounts/{aid}/tokens", {}), ("DELETE", f"/tokens/{tid}", None),
            ("POST", f"/accounts/{aid}/webhooks", {"url": URL, "event_types": ["EventCreated"]}),
            ("PATCH", f"/webhooks/{sid}", {"enabled": False}), ("DELETE", f"/webhooks/{sid}", None),
            ("DELETE", f"/namespaces/{slug}", None)):
        assert problem(admin(client, method, path, json=body)) == (409, "plugin_account"), path
    state = one(owner, """SELECT s.disabled_at, t.revoked_at FROM webhook_subscription s, service_token t
                          WHERE s.id = :s AND t.id = :t""", s=sid, t=tid)
    assert tuple(state) == (None, None)  # nichts blieb halb geändert
    listed = next(a for a in ok(admin(client, "GET", ""))["accounts"] if a["id"] == str(aid))
    assert (listed["plugin"], listed["plugin_slug"]) == (True, slug)


# ---------------------------------------------------------------- Einstellungen


def settings_doc(slug: str, version: str = "1.0.0", kind: str = "secret") -> dict:
    return calendar(slug, version, settings=[
        {"key": "zugang", "type": kind, "label": {"de": "Zugang"}},
        {"key": "limit", "type": "number", "label": {"de": "Grenze"}, "required": True},
        {"key": "an", "type": "boolean", "label": {"de": "An"}}])


def test_einstellungen_geheimnis_nur_schreibend(client, owner, slug):
    token = install(client, settings_doc(slug))["token"]
    secret = f"geheim-{uuid7()}"
    r = ok(call(client, "PUT", f"/{slug}/settings", json={"values": {"zugang": secret, "limit": 5, "an": False}}))
    got = {s["key"]: (s["set"], s["value"]) for s in r["settings"]}
    assert got == {"zugang": (True, None), "limit": (True, 5), "an": (True, False)}
    assert ok(api(client, token, "GET", "/plugin"))["settings"] == {"zugang": secret, "limit": 5, "an": False}
    pid = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0]
    with owner.connect() as c:
        traces = c.execute(text("""SELECT payload::text FROM domain_event WHERE aggregate_id = :p
                                   UNION ALL SELECT concat(before, after, note) FROM audit_log WHERE target_id = :p
                                   UNION ALL SELECT concat(value, secret_enc) FROM plugin_setting
                                   WHERE plugin_id = :p"""),
                           {"p": pid}).scalars().all()
        ev = c.execute(text("SELECT * FROM domain_event WHERE aggregate_id = :p AND type = 'PluginSettingsChanged'"),
                       {"p": pid}).one()
        account = SimpleNamespace(id=UUID(ev.payload["account_id"]))
        data = webhooks.PLUGIN_CATALOG["PluginSettingsChanged"].build(c, ev, account)
    assert traces and not any(secret in t for t in traces)
    assert data == {"slug": slug}  # welches Plugin, aber nie Namen oder Werte der Einstellungen
    ok(call(client, "PUT", f"/{slug}/settings", json={"values": {"zugang": None}}))
    assert ok(api(client, token, "GET", "/plugin"))["settings"]["zugang"] is None


@pytest.mark.parametrize(("values", "code"), [
    ({"limit": "fünf"}, "invalid_setting"), ({"limit": True}, "invalid_setting"), ({"an": 1}, "invalid_setting"),
    ({"zugang": ""}, "invalid_setting"), ({"zugang": 5}, "invalid_setting"), ({"fremd": "x"}, "invalid_setting"),
    ({"limit": None}, "setting_required")])
def test_einstellungen_pruefen_den_typ(client, slug, values, code):
    install(client, settings_doc(slug))
    assert problem(call(client, "PUT", f"/{slug}/settings", json={"values": values})) == (422, code)


def test_aus_einem_geheimnis_wird_kein_lesbarer_text(client, owner, slug):
    token = install(client, settings_doc(slug))["token"]
    ok(call(client, "PUT", f"/{slug}/settings", json={"values": {"zugang": "geheim-alt", "limit": 5}}))
    ok(upload(client, settings_doc(slug, "1.1.0", "text")), 201)
    assert entry(client, slug)["version"] == "1.1.0"
    got = {s["key"]: (s["set"], s["value"]) for s in ok(call(client, "GET", f"/{slug}/settings"))["settings"]}
    assert got["zugang"] == (False, None) and got["limit"] == (True, 5)
    assert ok(api(client, token, "GET", "/plugin"))["settings"]["zugang"] is None
    ok(call(client, "PUT", f"/{slug}/settings", json={"values": {"zugang": "offen"}}))
    ok(call(client, "POST", f"/{slug}/rollback"))  # und zurück: der Text gilt nicht als Geheimnis
    assert ok(api(client, token, "GET", "/plugin"))["settings"]["zugang"] is None


def test_ohne_identitaet_erfaehrt_der_dienst_niemanden(client, owner, slug):
    doc = calendar(slug, identity="none", roles=[{"id": "team", "label": {"de": "Team"}}])
    token = install(client, doc, roles={"team": {"member_ids": [str(MIA)]}})["token"]
    own = ok(api(client, token, "GET", "/plugin"))
    assert all("persons" not in r for r in own["roles"]) and own["token_expires_at"]
    assert own["roles"][1] == {"role": "team", "occupied": True, "unnamed": None}
    assert one(owner, """SELECT count(*) FROM plugin_subject s JOIN plugin p ON p.id = s.plugin_id
                         WHERE p.slug = :s""", s=slug)[0] == 0


# ---------------------------------------------------------------- Ereignisse


def known(owner, slug: str, member: UUID) -> str:
    with owner.begin() as c:
        pid = c.execute(text("SELECT id FROM plugin WHERE slug = :s"), {"s": slug}).scalar()
        return str(registry.subject(c, pid, member))


def test_ereignisse_nennen_die_kennung_statt_der_person(client, owner, slug, receiver):
    install(client, calendar(slug, scopes=["events:read", "members:read"], optional_scopes=[],
                             webhooks=["CommitmentChanged", "RudelMemberJoined"]))
    sid, _ = point_to(owner, slug, receiver, 200)
    with owner.connect() as c:
        occ = c.execute(text("""SELECT o.id, e.participants_visibility = 'responsible' AS closed FROM occurrence o
                                JOIN event e ON e.id = o.event_id WHERE e.visibility = 'club' AND e.deleted_at IS NULL
                                ORDER BY 2""")).all()
    enqueue(owner, fake_event("RudelMemberJoined", SCHWIMMEN, {"member_id": str(MIA)}))
    enqueue(owner, fake_event("CommitmentChanged", next(o.id for o in occ if not o.closed),
                              {"member_id": str(MIA), "status": "going"}))
    if closed := next((o.id for o in occ if o.closed), None):
        enqueue(owner, fake_event("CommitmentChanged", closed, {"member_id": str(MIA), "status": "going"}))
    rows = [d.payload["data"] for d in deliveries(owner, sid)]
    assert len(rows) == 2 and str(MIA) not in json.dumps(rows)
    assert rows[0] == {"rudel_id": str(SCHWIMMEN), "person": None}  # nicht zugestimmt
    assert set(rows[1]) == {"occurrence_id", "event_id", "counts"}


@pytest.mark.parametrize("kind", ["RudelMemberJoined", "RudelMemberAdded", "RudelMemberLeft"])
def test_mitgliedschaft_nennt_nur_mit_zustimmung(client, owner, slug, receiver, kind):
    install(client, calendar(slug, scopes=["members:read"], optional_scopes=[], webhooks=[kind]))
    sid, _ = point_to(owner, slug, receiver, 200)
    pid, mia = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0], known(owner, slug, MIA)

    def sent():
        e = stored_event(owner, kind, SCHWIMMEN, {"member_id": str(MIA)})
        enqueue(owner, e)
        return next(d for d in deliveries(owner, sid) if d.event_id == e.id)

    def person(d) -> str | None:
        assert str(MIA) not in json.dumps(d.payload)
        return d.payload["data"]["person"]

    assert person(sent()) is None
    with owner.begin() as c:
        c.execute(text("""INSERT INTO plugin_consent (plugin_id, member_id, kind, scope, background)
                          VALUES (:p, :m, 'identity', 'identity', false)"""), {"p": pid, "m": MIA})
    first, waiting = sent(), sent()
    assert person(first) == person(waiting) == mia
    assert go(receiver, first.id) == 1
    with owner.begin() as c:
        c.execute(text("DELETE FROM plugin_consent WHERE plugin_id = :p"), {"p": pid})
    assert person(sent()) is None
    # was beim Widerruf noch wartet, geht ohne Namen hinaus
    assert go(receiver, waiting.id) == 1
    bodies = [json.loads(b)["data"]["person"] for path, _, b in receiver.got if path.endswith(slug)]
    assert bodies == [mia, None]


def test_austritt_erreicht_auch_abgeschaltete_plugins(client, owner, slug, receiver):
    install(client, calendar(slug))
    person = known(owner, slug, MIA)
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    sid, _ = point_to(owner, slug, receiver, 200)
    with owner.begin() as c:
        c.execute(text("UPDATE webhook_subscription SET disabled_at = now() WHERE id = :s"), {"s": sid})
    set_modules(owner, {"integrations": False})
    event = one(owner, "SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1")[0]
    enqueue(owner, fake_event("EventUpdated", event, {}))  # sonst kommt nichts durch
    enqueue(owner, fake_event("MemberDeactivated", MIA, {}))
    enqueue(owner, fake_event("MemberDeactivated", OLE, {}))  # kennt das Plugin nicht
    rows = deliveries(owner, sid)
    assert [(d.event_type, d.payload["data"]) for d in rows] == [("MemberDeactivated", {"person": person})]
    assert go(receiver, rows[0].id) == 1
    assert deliveries(owner, sid)[0].status == "sent"


@pytest.mark.parametrize("kind", ["MemberDeactivated", "MemberAnonymized", "ConsentRevoked"])
def test_abschied_vergibt_keine_kennung(client, owner, slug, receiver, kind):
    """Diese drei nennen eine Kennung auch ohne Zustimmung, auch im zweiten Versuch, aber nur eine schon vergebene."""
    install(client, calendar(slug))
    sid, _ = point_to(owner, slug, receiver, 200)
    pid = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0]
    payload = {"plugin_id": str(pid), "member_id": str(MIA), "kind": None, "scope": None}
    enqueue(owner, fake_event(kind, MIA, payload))
    assert deliveries(owner, sid) == []
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE plugin_id = :p", p=pid)[0] == 0
    mia = known(owner, slug, MIA)
    enqueue(owner, fake_event(kind, MIA, payload))
    (d,) = deliveries(owner, sid)
    assert go(receiver, d.id) == 1
    (body,) = [json.loads(b) for path, _, b in receiver.got if path.endswith(slug)]
    assert body["data"]["person"] == mia and str(MIA) not in json.dumps(body)


def test_zustimmung_entzogen_nur_an_das_eine_plugin(client, owner, slug):
    install(client, calendar(slug))
    install(client, calendar(f"{slug}-b"))
    person = known(owner, slug, MIA)
    known(owner, f"{slug}-b", MIA)
    pid = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0]
    ev = fake_event("ConsentRevoked", MIA, {"plugin_id": str(pid), "member_id": str(MIA), "kind": "act",
                                            "scope": "act:commitment.set"})
    enqueue(owner, ev)
    with owner.connect() as c:
        got = c.execute(text("SELECT payload->'data' FROM webhook_delivery WHERE event_id = :e"),
                        {"e": ev.id}).scalars().all()
    assert got == [{"person": person, "kind": "act", "scope": "act:commitment.set"}]


@pytest.mark.parametrize("kind", ["MemberAnonymized", "ConsentRevoked"])
def test_loeschungen_sieben_tage_versuchen(client, owner, slug, receiver, kind):
    install(client, calendar(slug))
    sid, _ = point_to(owner, slug, receiver, 500)
    known(owner, slug, MIA)
    pid = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0]
    enqueue(owner, fake_event(kind, MIA, {"plugin_id": str(pid), "member_id": str(MIA), "kind": None, "scope": None}))
    now, tries = LATER, []
    while (d := deliveries(owner, sid)[0]).status == "pending":
        now = max(now, d.not_before)
        tries.append(now)
        assert go(receiver, d.id, now=now) == 1 and len(tries) < 50
    assert timedelta(days=6) < tries[-1] - tries[0] <= timedelta(days=7) and d.reason == "max_attempts"
    sub = one(owner, "SELECT failures, disabled_at FROM webhook_subscription WHERE id = :s", s=sid)
    assert tuple(sub) == (0, None)  # schaltet das Abo nicht ab
    assert entry(client, slug)["deletions"] == {"open": 0, "failed": 1}


def test_kennung_bleibt_bis_der_dienst_bescheid_weiss(client, owner, slug, receiver):
    install(client, calendar(slug))
    sid, _ = point_to(owner, slug, receiver, 200)
    person = known(owner, slug, MIA)
    left = text("SELECT count(*) FROM plugin_subject WHERE subject = :s")
    with owner.connect() as c:  # alles in einer zurückgerollten Transaktion: Mia bleibt, wie sie ist
        c.execute(text("UPDATE member SET anonymized_at = now() WHERE id = :m"), {"m": MIA})
        ev = uuid7()
        c.execute(text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, payload)
                          VALUES (:i, 'MemberAnonymized', 'member', :m, '{}')"""), {"i": ev, "m": MIA})
        lifecycle.retention(c)
        assert c.execute(left, {"s": person}).scalar() == 1  # der Verteiler war noch nicht so weit
        c.execute(text("""UPDATE event_consumer_offset SET last_txid = pg_current_xact_id(), last_seq = 9e15
                          WHERE consumer = 'webhooks'"""))
        webhooks.consume(c, c.execute(text("SELECT * FROM domain_event WHERE id = :i"), {"i": ev}).one())
        lifecycle.retention(c)
        assert c.execute(left, {"s": person}).scalar() == 1  # noch nicht zugestellt
        n = c.execute(text("UPDATE webhook_delivery SET status = 'sent' WHERE event_id = :i AND subscription_id = :s"),
                      {"i": ev, "s": sid}).rowcount
        assert n == 1
        lifecycle.retention(c)
        assert c.execute(left, {"s": person}).scalar() == 0
        c.rollback()


# ---------------------------------------------------------------- Entfernen


def test_entfernen_und_neu_installieren(client, owner, slug, receiver):
    token = install(client, calendar(slug), group_ids=[str(SCHWIMMEN)])["token"]
    ok(api(client, token, "PUT", f"/ext/{slug}/notiz/x",
           json={"owner_type": "rudel", "owner_id": str(SCHWIMMEN), "data": {"a": 1}}))
    person = known(owner, slug, MIA)
    sid, aid = point_to(owner, slug, receiver, 200)
    pid = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0]
    ok(call(client, "DELETE", f"/{slug}"))
    assert api(client, token, "GET", "/plugin").status_code == 401
    listing = ok(call(client, "GET"))
    assert slug not in [p["slug"] for p in listing["plugins"]] and str(pid) in [r["id"] for r in listing["removing"]]
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE subject = :s", s=person)[0] == 0
    install(client, calendar(slug))  # der Name ist sofort frei, die alte Zustellung läuft weiter

    def exists() -> int:
        with owner.begin() as c:
            jobs.purge_removed(c, datetime.now(UTC))
            return c.execute(text("SELECT count(*) FROM service_account WHERE id = :a"), {"a": aid}).scalar()

    wait_dispatched(owner, pid)
    with owner.begin() as c:  # der Worker kann den Empfänger nicht erreichen: Auftrag für den Test neu stellen
        ev = c.execute(text("SELECT * FROM domain_event WHERE aggregate_id = :p AND type = 'PluginUninstalled'"),
                       {"p": pid}).one()
        c.execute(text("DELETE FROM webhook_delivery WHERE event_id = :e"), {"e": ev.id})
    assert exists() == 1  # noch keine Zustellung angelegt
    # Neue ID in derselben Transaktion: Beide Aufträge hätten sonst dieselbe (aus Abo und Ereignis), und ein Worker, der
    # den gelöschten gerade noch bearbeitet, schriebe sein „gescheitert“ in den neuen
    with owner.begin() as c:
        webhooks.consume(c, ev)
        c.execute(text("""UPDATE webhook_delivery SET id = gen_random_uuid(), not_before = now() + interval '1 hour'
                          WHERE event_id = :e"""), {"e": ev.id})
    d = deliveries(owner, sid)[-1]
    assert (d.event_type, d.payload["data"]) == ("PluginUninstalled", {"slug": slug}) and exists() == 1
    assert go(receiver, d.id) == 1 and exists() == 0
    done = one(owner, "SELECT after FROM audit_log WHERE action = 'plugin.removed' AND target_id = :p", p=pid)
    assert done[0] == {"service_informed": True}
    assert entry(client, slug)["version"] == "1.0.0"  # die neue Installation ist unberührt


@pytest.mark.parametrize("service", [False, True])
def test_entfernen_endet_auch_ohne_erfolg(client, owner, slug, service):
    """Ohne Dienst gleich, mit Dienst nach der letzten gescheiterten Zustellung"""
    install(client, calendar(slug) if service else example("trikotgroesse", slug))
    pid, aid = one(owner, "SELECT id, account_id FROM plugin WHERE slug = :s", s=slug)
    ok(call(client, "DELETE", f"/{slug}"))
    wait_dispatched(owner, pid)
    with owner.begin() as c:
        n = c.execute(text("""UPDATE webhook_delivery SET status = 'failed', reason = 'max_attempts'
                              WHERE account_id = :a"""), {"a": aid}).rowcount
        jobs.purge_removed(c, datetime.now(UTC))
    assert n == int(service)
    assert one(owner, "SELECT count(*) FROM service_account WHERE id = :a", a=aid)[0] == 0
    assert str(pid) not in [r["id"] for r in ok(call(client, "GET"))["removing"]]
    done = one(owner, "SELECT after FROM audit_log WHERE action = 'plugin.removed' AND target_id = :p", p=pid)
    assert done[0]["service_informed"] is (False if service else None)


# ---------------------------------------------------------------- Sicht der App


def test_app_sieht_nur_ihre_stellen(client, owner, slug):
    doc = example("trikotgroesse", slug)
    block = doc["blocks"][0]["id"]
    owner_ = doc["collections"][doc["blocks"][0]["collection"]]["owner"]
    slot = {"member": "profile.section", "club": "home.card"}[owner_]
    install(client, {**doc, "roles": [{"id": "wart", "label": {"de": "Zeugwart"}}], "slots": [
        {"slot": slot, "block": block}, {"slot": slot, "block": block, "icon": "shirt", "visible_to": ["wart"]}]},
        roles={"wart": {"member_ids": [str(TOM)]}})

    def seen(who: UUID) -> dict:
        r = client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(who)}"})
        return next(p for p in ok(r) if p["slug"] == slug)

    assert seen(MIA)["publisher"] == doc["publisher"]["name"]
    assert len(seen(TOM)["slots"]) == 2 and len(seen(MIA)["slots"]) == 1
    assert "wart" not in json.dumps(seen(MIA)["slots"]) and seen(MIA)["consent"] == []
    set_modules(owner, {"integrations": False})
    assert ok(client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(MIA)}"})) == []


def test_untertitel_und_fuer_wen(client, owner, slug):
    doc = example("trikotgroesse", slug)
    page = {"id": "hilfe", "kind": "link", "url": "https://example.org/hilfe", "title": {"de": "Hilfe"}}
    entry_ = {"slot": "nav.more", "page": "hilfe", "hint": {"de": "Was wohin gehört"}, "visible_to": ["wart"]}
    install(client, {**doc, "roles": [{"id": "wart", "label": {"de": "Zeugwart"}}], "pages": [*doc["pages"], page],
                     "slots": [entry_]}, roles={"wart": {"member_ids": [str(TOM)]}})

    def slots(who: UUID) -> list[dict]:
        r = client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(who)}"})
        return next(p for p in ok(r) if p["slug"] == slug)["slots"]

    assert slots(TOM) == [{"slot": "nav.more", "page": "hilfe", "hint": {"de": "Was wohin gehört"},
                           "for_roles": [{"de": "Zeugwart"}]}]
    assert slots(MIA) == []


def test_eintraege_ausblenden(client, owner, slug):
    """Weg sind nur Menü und Karten; die Seite bleibt über ihre Adresse erreichbar."""
    doc = example("trikotgroesse", slug)
    block = doc["blocks"][0]
    slot = {"member": "profile.section", "club": "home.card"}[doc["collections"][block["collection"]]["owner"]]
    install(client, {**doc, "slots": [{"slot": slot, "block": block["id"]}]})
    pid = one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0]

    def seen() -> dict:
        r = client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(MIA)}"})
        return next(p for p in ok(r) if p["slug"] == slug)

    before = seen()
    assert len(before["slots"]) == 1 and entry(client, slug)["show_entries"] is True
    ok(call(client, "PATCH", f"/{slug}", json={"show_entries": False}))
    after = seen()
    assert after["slots"] == [] and after["pages"] == before["pages"] and entry(client, slug)["show_entries"] is False
    log = one(owner, """SELECT before, after FROM audit_log WHERE action = 'plugin.update' AND target_id = :p
                        ORDER BY at DESC LIMIT 1""", p=pid)
    assert (log[0]["show_entries"], log[1]["show_entries"]) == (True, False)
    ok(call(client, "PATCH", f"/{slug}", json={"show_entries": True}))
    assert len(seen()["slots"]) == 1
    # Nur Vereins-Admins
    r = client.patch(f"/api/v1/admin/plugins/{slug}", json={"show_entries": False},
                     headers={"Authorization": f"Bearer {token_for(MIA)}"})
    assert r.status_code in (403, 404)


RIGHTS = json.loads((Path(__file__).parent / "plugin_records" / "rights.json").read_text())["cases"]


@pytest.mark.parametrize("case", RIGHTS, ids=lambda c: "+".join(c["write"]))
def test_schreibrecht_ohne_besitzer(case):
    """Dieselben Fälle prüft `cf_plugin_may` (0054)."""
    for who, roles in (("member", set()), ("kasse", {"kasse"}), ("club_admin", {"club_admin"})):
        assert allowed(case["write"], roles) is case[who], who


OWNERS = json.loads((Path(__file__).parent / "plugin_records" / "owners.json").read_text())["cases"]


@pytest.mark.parametrize(("rights", "roles", "by_role", "needs_edit"), [
    (["author"], set(), False, False),
    (["viewers", "editors"], set(), False, False),
    (["author", "role:kasse"], {"kasse"}, True, False),
    (["author", "role:kasse"], {"club_admin"}, False, False),
    (["role:club_admin"], {"club_admin"}, True, False),
    (["editors", "plugin"], set(), False, True),
    (["editors", "role:kasse"], {"wart"}, False, True),
    (["editors", "role:kasse"], {"kasse"}, True, False),
    (["plugin"], {"kasse"}, False, False),
])
def test_wodurch_die_person_schreibt(rights, roles, by_role, needs_edit):
    got = write_by(rights, roles)
    assert (got["write_by_role"], got["write_needs_edit"]) == (by_role, needs_edit)


def test_wodurch_die_person_schreibt_passt_zu_den_faellen():
    """Die Fälle nennen die Angaben als Eingabe. Mit einer Rolle entscheidet `write_needs_edit` dort nichts."""
    seen = {(c["write_by_role"], c["write_needs_edit"]) for c in OWNERS}
    for by_role, needs_edit in seen:
        got = write_by(["editors" if needs_edit else "author", "role:kasse"], {"kasse"} if by_role else set())
        assert got == {"write": True, "write_by_role": by_role, "write_needs_edit": needs_edit and not by_role}


def test_app_kennt_nur_erreichbare_sammlungen(client, slug):
    schema = {"type": "object", "properties": {"x": {"type": "string"}}}

    def collection(read: list[str], write: list[str]) -> dict:
        return {"schema": schema, "owner": "club", "read": read, "write": write}

    doc = example("trikotgroesse", slug)
    names = {"offen": (["viewers"], ["role:wart"]), "briefkasten": (["role:wart"], ["author"]),
             "wart": (["role:wart"], ["role:wart"]), "dienst": (["plugin"], ["plugin"])}
    doc = {**doc, "roles": [{"id": "wart", "label": {"de": "Zeugwart"}}], "blocks": [], "slots": [], "pages": [],
           "service": {"mode": "external"}, "collections": {n: collection(*r) for n, r in names.items()}}
    install(client, doc, roles={"wart": {"member_ids": [str(TOM)]}})

    def seen(who: UUID) -> dict:
        r = client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(who)}"})
        return next(p for p in ok(r) if p["slug"] == slug)["collections"]

    assert {n: c["write"] for n, c in seen(MIA).items()} == {"offen": False, "briefkasten": True}
    assert {n: c["write"] for n, c in seen(TOM).items()} == {"offen": True, "briefkasten": True, "wart": True}
    assert seen(MIA)["offen"] == {"schema": schema, "owner": "club", "sync": False, "write": False,
                                    "write_by_role": False, "write_needs_edit": False}
    assert seen(TOM)["offen"]["write_by_role"] is True


def test_app_kennt_freigegebene_gruppen(client, owner, slug):
    """`null` nur, wenn der Admin die Beschränkung ausdrücklich aufgehoben hat; leer heißt nirgends."""
    service = dict(optional_scopes=[], webhooks=[])
    install(client, calendar(slug, scopes=["events:read"], **service))

    def groups(who: UUID = MIA) -> list | None:
        r = client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(who)}"})
        return next(p for p in ok(r) if p["slug"] == slug)["group_ids"]

    def private() -> None:  # ausgewählt und inzwischen privat
        with owner.begin() as c:
            c.execute(text("INSERT INTO plugin_group (plugin_id, rudel_id) SELECT id, :r FROM plugin WHERE slug = :s"),
                      {"r": KASSE, "s": slug})

    assert groups() == []  # neu heißt beschränkt, bis der Admin es aufhebt
    ok(call(client, "PATCH", f"/{slug}", json={"groups_bound": False}))
    assert groups() is None
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(SCHWIMMEN)]}))
    assert groups() == [str(SCHWIMMEN)]
    private()
    insider = one(owner, """SELECT m.id FROM rudel_membership r JOIN member m ON m.id = r.member_id
                            WHERE r.rudel_id = :r AND m.status = 'active' AND m.app_blocked_at IS NULL LIMIT 1""",
                  r=KASSE)[0]
    assert groups() == [str(SCHWIMMEN)] == groups(insider)  # auch wer die private sieht, erfährt nichts von ihr
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(KASSE)]}))  # übrig bleibt nur die private
    assert groups() == [] == groups(insider)
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": []}))
    assert groups() == []  # leer heißt keine, die Beschränkung endet nur ausdrücklich
    ok(call(client, "PATCH", f"/{slug}", json={"groups_bound": False}))
    assert groups() is None
    assert problem(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(KASSE)]})) == (422, "invalid_rudel")
    ok(upload(client, calendar(slug, "2.0.0", scopes=["events:read", "commitments:read"], **service)), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "commitments:read"], "group_ids": []}))
    assert groups() == []  # das Recht verlangt eine Freigabe, und es gibt keine


# ---------------------------------------------------------------- Beschränkung auf Gruppen


PLAIN = dict(optional_scopes=[], webhooks=[])


def allowed_groups(owner, slug: str) -> list | None:
    return one(owner, "SELECT cf_plugin_groups(id) FROM plugin WHERE slug = :s", s=slug)[0]


def test_beschraenkung_endet_nie_von_selbst(client, owner, slug):
    """Fällt das Recht weg, das eine Freigabe verlangt, dürfte das Plugin sonst plötzlich überall schreiben."""
    install(client, calendar(slug, scopes=["events:read", "events:write"], **PLAIN), group_ids=[])
    assert allowed_groups(owner, slug) == [] and entry(client, slug)["groups_bound"] is True
    r = call(client, "PATCH", f"/{slug}", json={"groups_bound": False})  # mit dem Recht geht es nicht ohne
    assert problem(r) == (422, "restriction_required")
    assert ok(upload(client, calendar(slug, "1.1.0", scopes=["events:read"], **PLAIN)), 201)["state"] == "active"
    assert allowed_groups(owner, slug) == []
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(SCHWIMMEN)]}))
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": []}))
    for status in ("disabled", "enabled"):
        ok(call(client, "PATCH", f"/{slug}", json={"status": status}))
    assert allowed_groups(owner, slug) == []
    assert problem(call(client, "PATCH", f"/{slug}", json={"groups_bound": False, "group_ids": [str(SCHWIMMEN)]})) \
        == (422, "invalid_restriction")
    ok(call(client, "PATCH", f"/{slug}", json={"groups_bound": False}))
    assert allowed_groups(owner, slug) is None
    last = logged(owner, slug)[-1]
    assert (last.action, last.before["groups_bound"], last.after["groups_bound"]) == ("plugin.update", True, False)


def test_beschraenkung_bleibt_beim_zurueckdrehen(client, owner, slug):
    install(client, calendar(slug, scopes=["events:read"], **PLAIN), groups_bound=False)
    assert allowed_groups(owner, slug) is None
    ok(upload(client, calendar(slug, "2.0.0", scopes=["events:read", "events:write"], **PLAIN)), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "events:write"]}))
    assert ok(call(client, "POST", f"/{slug}/rollback"))["state"] == "active"
    assert allowed_groups(owner, slug) == []


def test_beschraenkung_bleibt_ohne_freiwilliges_recht(client, owner, slug):
    install(client, calendar(slug, scopes=["events:read"], optional_scopes=["events:write"], webhooks=[]),
            groups_bound=False)
    for scopes in (["events:read", "events:write"], ["events:read"]):
        ok(call(client, "PATCH", f"/{slug}", json={"scopes": scopes}))
        assert allowed_groups(owner, slug) == []


def test_geloeschte_gruppe_hebt_die_beschraenkung_nicht_auf(client, owner, slug):
    install(client, calendar(slug, scopes=["events:read"], **PLAIN), group_ids=[str(SCHWIMMEN)])
    with owner.begin() as c:  # wie ON DELETE CASCADE
        c.execute(text("DELETE FROM plugin_group g USING plugin p WHERE p.id = g.plugin_id AND p.slug = :s"),
                  {"s": slug})
    assert allowed_groups(owner, slug) == []


TRIKOTS = {"trikots": {"schema": {"type": "object", "properties": {"x": {"type": "string"}}}, "owner": "rudel",
                       "read": ["viewers"], "write": ["author"]}}


@pytest.mark.parametrize(("changes", "granted"), [
    ({"scopes": ["events:read", "events:write"]}, []),
    ({"scopes": ["events:read"], "optional_scopes": ["events:write"]}, ["events:write"]),
    ({"scopes": ["events:read"], "collections": TRIKOTS, "service": None}, []),
    ({"scopes": ["events:read"]}, []),  # nur Karten: Der Dienst hat `ext:write:<ns>` immer
    ({"scopes": ["events:read"], "collections": TRIKOTS}, []),
])
def test_erste_freigabe_verlangt_die_wahl(client, owner, slug, changes, granted):
    """Ganzer Verein oder nur diese Gruppen: Ohne Angabe gilt keins von beiden, auch nicht mit einer Auswahl."""
    doc = calendar(slug, **{**PLAIN, "blocks": [], "slots": [], "pages": [], "collections": {}, **changes})
    body = {"scopes": [*doc["scopes"], *granted], "service_url": URL}
    if doc["service"] is None:
        del doc["service"], body["service_url"]
    ok(upload(client, doc), 201)
    for extra in ({}, {"group_ids": []}, {"group_ids": [str(SCHWIMMEN)]}, {"groups_bound": None}):
        assert problem(call(client, "POST", f"/{slug}/approve", json={**body, **extra})) == (422, "restriction_choice")
        assert entry(client, slug)["version"] is None
    ok(call(client, "POST", f"/{slug}/approve", json={**body, "groups_bound": True, "group_ids": [str(SCHWIMMEN)]}))
    assert allowed_groups(owner, slug) == [SCHWIMMEN]


def test_ohne_gruppenbezug_keine_wahl(client, owner, slug):
    doc = calendar(slug, scopes=["events:read"], optional_scopes=[], webhooks=[], collections={},
                   blocks=[], slots=[], pages=[])
    del doc["service"]
    ok(upload(client, doc), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    assert allowed_groups(owner, slug) == []  # ein Update mit Sammlung, Dienst oder Recht fängt so bei nirgends an


def test_neu_installiert_verlangt_die_wahl_erneut(client, owner, slug):
    """Die alte Freigabe lebt nicht wieder auf, auch nicht aus dem Audit-Log."""
    doc = calendar(slug, **{**PLAIN, "scopes": ["events:read"], "collections": TRIKOTS, "blocks": [], "slots": [],
                            "pages": []})
    install(client, doc, groups_bound=False)
    assert allowed_groups(owner, slug) is None
    ok(call(client, "DELETE", f"/{slug}"))
    ok(upload(client, doc), 201)
    body = {"scopes": ["events:read"], "service_url": URL}
    assert problem(call(client, "POST", f"/{slug}/approve", json=body)) == (422, "restriction_choice")
    ok(call(client, "POST", f"/{slug}/approve", json={**body, "groups_bound": True}))
    assert allowed_groups(owner, slug) == []


def test_dienst_unterscheidet_nirgends_und_unbeschraenkt(client, owner, slug):
    token = install(client, calendar(slug, scopes=["events:read"], **PLAIN))["token"]

    def groups() -> list | None:
        got = ok(api(client, token, "GET", "/plugin"))["groups"]
        return got if got is None else [g["id"] for g in got]

    assert groups() == []
    ok(call(client, "PATCH", f"/{slug}", json={"groups_bound": False}))
    assert groups() is None
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(SCHWIMMEN)]}))
    assert groups() == [str(SCHWIMMEN)]
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": []}))
    assert groups() == []


def test_archivierte_gruppe_gilt_nirgends_als_freigegeben(client, owner, slug):
    token = install(client, calendar(slug), group_ids=[str(SCHWIMMEN)])["token"]
    with owner.connect() as c:  # wird zurückgerollt
        c.execute(text("UPDATE rudel SET archived_at = now() WHERE id = :r"), {"r": SCHWIMMEN})
        assert registry.load(c, slug).group_ids == frozenset()
        c.execute(text("SELECT set_config('app.integration_id', account_id::text, true) FROM plugin WHERE slug = :s"),
                  {"s": slug})
        assert c.execute(text("SELECT cf_plugin_service(NULL)->'groups'")).scalar() == []
        c.rollback()
    assert [g["id"] for g in ok(api(client, token, "GET", "/plugin"))["groups"]] == [str(SCHWIMMEN)]


# ---------------------------------------------------------------- Wartende Fassung, Dienst, Abschalten


def test_wartende_fassung_ablehnen(client, owner, slug):
    ok(upload(client, calendar(slug)), 201)
    assert problem(call(client, "DELETE", f"/{slug}/pending")) == (409, "not_approved")  # dafür gibt es Entfernen
    ok(call(client, "POST", f"/{slug}/approve", json={
        "scopes": calendar(slug)["scopes"], "service_url": URL, "groups_bound": True}))
    assert problem(call(client, "DELETE", f"/{slug}/pending")) == (409, "nothing_to_approve")
    more = calendar(slug, "2.0.0", scopes=[*calendar(slug)["scopes"], "news:read"])
    ok(upload(client, more), 201)
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(SCHWIMMEN)]}))  # die aktive bleibt bedienbar
    assert problem(call(client, "DELETE", f"/{slug}/pending?version=1.9.0")) == (409, "version_changed")
    ok(call(client, "DELETE", f"/{slug}/pending?version=2.0.0"))
    e = entry(client, slug)
    assert (e["version"], e["pending"], e["group_ids"]) == ("1.0.0", None, [str(SCHWIMMEN)])
    last = logged(owner, slug)[-1]
    assert (last.action, last.after) == ("plugin.reject", {"version": "2.0.0"})
    assert ok(upload(client, more), 201)["state"] == "review"  # später doch: wieder mit Rückfrage


def reader(slug: str, version: str, service: bool = True) -> dict:
    """Liest nur Termine, das geht auch ohne Dienst"""
    doc = calendar(slug, version, scopes=["events:read"], optional_scopes=[],
                   webhooks=["EventUpdated"] if service else [])
    if not service:
        del doc["service"]
    return doc


def test_ohne_dienst_kommen_offene_loeschhinweise_noch_an(client, owner, slug, receiver):
    token = install(client, reader(slug, "1.0.0"))["token"]
    r = ok(upload(client, reader(slug, "2.0.0", False)), 201)
    assert (r["state"], r["widened"]) == ("review", ["service/removed"])
    known(owner, slug, MIA)
    sid, aid = point_to(owner, slug, receiver, 200)
    event = one(owner, "SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1")[0]
    enqueue(owner, fake_event("EventUpdated", event, {}))
    enqueue(owner, fake_event("MemberAnonymized", MIA, {}))
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    assert api(client, token, "GET", "/plugin").status_code == 401

    def left() -> int:
        with owner.begin() as c:
            jobs.end_hooks(c)
            return c.execute(text("SELECT count(*) FROM webhook_subscription WHERE id = :s"), {"s": sid}).scalar()

    e = entry(client, slug)
    assert left() == 1 and (e["token"], e["webhook"], e["deletions"]["open"]) == (None, None, 1)
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": []}))  # jede Änderung gleicht das Abo ab
    enqueue(owner, fake_event("EventUpdated", event, {}))  # Neues bekommt der Dienst nicht mehr
    rows = deliveries(owner, sid)
    assert [d.event_type for d in rows] == ["EventUpdated", "MemberAnonymized"]
    assert go(receiver, *[d.id for d in rows]) == 2
    assert [json.loads(b)["type"] for path, _, b in receiver.got if path.endswith(slug)] == ["MemberAnonymized"]
    wait_dispatched(owner, one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug)[0])
    gone = left() == 0
    assert gone, ([(d.event_type, d.status, d.reason) for d in deliveries(owner, sid)],
                  one(owner, """SELECT array_agg(e.type || ' ' || e.aggregate_id) FROM domain_event e
                                JOIN event_consumer_offset o ON o.consumer = 'webhooks'
                                WHERE (e.txid, e.seq) > (o.last_txid, o.last_seq)"""))


def test_zeitplan_rechnet_in_ortszeit():
    def due(now: str, **s) -> str:
        return jobs.last_due(s, datetime.fromisoformat(now)).isoformat()

    day = {"every": "day", "at": "06:00"}
    assert due("2026-12-26T04:59:59+00:00", **day) == "2026-12-25T05:00:00+00:00"
    assert due("2026-12-26T05:00:00+00:00", **day) == "2026-12-26T05:00:00+00:00"
    assert due("2026-07-01T04:00:00+00:00", **day) == "2026-07-01T04:00:00+00:00"  # Sommerzeit
    assert due("2026-12-26T10:00:00+00:00", every="week", at="08:30", weekday=1) == "2026-12-21T07:30:00+00:00"
    assert due("2026-12-26T10:00:00+00:00", every="month", at="00:15", day=28) == "2026-11-27T23:15:00+00:00"
    assert due("2026-12-26T10:14:00+00:00", every="hour", at="00:15") == "2026-12-26T09:15:00+00:00"
    # Umstellung: 02:30 gibt es am 29.03.2026 nicht und am 25.10.2026 zweimal, gezählt wird einmal am Tag
    for d in ("2026-03-29", "2026-10-25"):
        hours = [datetime.fromisoformat(f"{d}T00:00:00+00:00") + timedelta(minutes=10 * i) for i in range(144)]
        assert len({x for h in hours if (x := jobs.last_due({"every": "day", "at": "02:30"}, h)) >= hours[0]}) == 1


@pytest.mark.parametrize(("plan", "path"), [
    ({"every": "week"}, "/schedule/0/weekday"), ({"every": "day", "weekday": 1}, "/schedule/0/weekday"),
    ({"every": "month"}, "/schedule/0/day"), ({"every": "month", "day": 31}, "/schedule/0/day"),
    ({"every": "day", "at": "24:00"}, "/schedule/0/at")])
def test_zeitplan_im_manifest(client, slug, plan, path):
    r = upload(client, {**reader(slug, "1.0.0"), "schedule": [{"id": "a", "at": "06:00", **plan}]})
    assert r.status_code == 422 and path in [i["path"] for i in r.json()["issues"]], r.text


def test_zeitplan_weckt_den_dienst(client, owner, slug, receiver):
    plan = [{"id": "morgens", "every": "day", "at": "06:00"}]
    install(client, {**reader(slug, "1.0.0"), "schedule": plan})
    sid, _ = point_to(owner, slug, receiver, 200)
    at = datetime(2031, 5, 5, 3, 0, tzinfo=UTC)  # 05:00 Ortszeit; der Worker des Stacks bleibt in seiner Zeit zurück

    def scheduled() -> list:
        with owner.connect() as c:
            return c.execute(text("""SELECT e.* FROM domain_event e JOIN plugin p ON p.id = e.aggregate_id
                                     WHERE p.slug = :s AND e.type = 'PluginScheduled' ORDER BY e.seq"""),
                             {"s": slug}).all()

    def run(now: datetime, fresh: bool = False) -> int:
        before = len(scheduled())
        with owner.begin() as c:
            if fresh:  # der Worker des Stacks kann ihn schon gesehen haben
                c.execute(text("""DELETE FROM plugin_schedule_run r USING plugin p
                                  WHERE p.id = r.plugin_id AND p.slug = :s"""), {"s": slug})
            jobs.run_schedules(c, now)
        return len(scheduled()) - before

    assert run(at, fresh=True) == 0  # neu: beginnt mit der nächsten Zeit
    assert run(at + timedelta(minutes=59)) == 0
    assert run(at + timedelta(minutes=60)) == 1
    assert run(at + timedelta(minutes=61)) == 0
    assert run(at + timedelta(days=5)) == 1  # nach einem Ausfall nur die letzte
    assert [e.payload["due_at"] for e in scheduled()] == ["2031-05-05T04:00:00.000+00:00",
                                                          "2031-05-09T04:00:00.000+00:00"]
    enqueue(owner, scheduled()[-1])
    (d,) = [x for x in deliveries(owner, sid) if x.event_id == scheduled()[-1].id]
    go(receiver, d.id)
    assert next(x for x in deliveries(owner, sid) if x.id == d.id).payload["data"] == {
        "slug": slug, "schedule": "morgens", "due_at": "2031-05-09T04:00:00.000+00:00"}
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    assert run(at + timedelta(days=6)) == 0


def test_abo_endet_erst_wenn_der_verteiler_so_weit_ist(client, owner, slug):
    install(client, reader(slug, "1.0.0"))
    ok(upload(client, reader(slug, "2.0.0", False)), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    left = text("""SELECT count(*) FROM webhook_subscription s JOIN plugin p ON p.account_id = s.account_id
                   WHERE p.slug = :s""")
    with owner.connect() as c:  # wird zurückgerollt
        c.execute(text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, payload)
                          VALUES (:i, 'MemberAnonymized', 'member', :m, '{}')"""), {"i": uuid7(), "m": MIA})
        jobs.end_hooks(c)
        assert c.execute(left, {"s": slug}).scalar() == 1
        c.execute(text("""UPDATE event_consumer_offset SET last_txid = pg_current_xact_id(), last_seq = 9e15
                          WHERE consumer = 'webhooks'"""))
        jobs.end_hooks(c)
        assert c.execute(left, {"s": slug}).scalar() == 0
        c.rollback()


def test_entfernt_waehrend_das_abo_auslaeuft(client, owner, slug):
    """Der frühere Dienst soll dann alles löschen, nicht nur die offenen Hinweise bekommen"""
    install(client, reader(slug, "1.0.0"))
    ok(upload(client, reader(slug, "2.0.0", False)), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    pid, sid = one(owner, """SELECT p.id, s.id FROM plugin p JOIN webhook_subscription s ON s.account_id = p.account_id
                             WHERE p.slug = :s""", s=slug)
    ok(call(client, "DELETE", f"/{slug}"))
    wait_dispatched(owner, pid)
    assert [d.event_type for d in deliveries(owner, sid)] == ["PluginUninstalled"]


def test_neuer_dienst_nach_dem_alten_bekommt_ein_eigenes_geheimnis(client, owner, slug):
    first = install(client, reader(slug, "1.0.0"))["webhook_secret"]
    ok(upload(client, reader(slug, "2.0.0", False)), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    ok(upload(client, reader(slug, "3.0.0")), 201)
    again = ok(call(client, "POST", f"/{slug}/approve",
                    json={"scopes": ["events:read"], "service_url": URL}))
    assert again["webhook_secret"] != first and again["token"]


def pause_service(client, owner, slug: str) -> tuple[str, UUID]:
    """Fassung ohne Dienst freigeben, während ein Löschhinweis offen ist: (bisheriges Geheimnis, Abo)"""
    old = install(client, reader(slug, "1.0.0"))["webhook_secret"]
    known(owner, slug, MIA)
    sid = one(owner, """SELECT s.id FROM webhook_subscription s JOIN plugin p ON p.account_id = s.account_id
                        WHERE p.slug = :s""", s=slug)[0]
    enqueue(owner, fake_event("MemberAnonymized", MIA, {}))
    ok(upload(client, reader(slug, "2.0.0", False)), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"]}))
    assert entry(client, slug)["deletions"] == {"open": 1, "failed": 0}
    return old, sid


def test_dienst_kommt_zurueck_und_bekommt_offene_loeschhinweise(client, owner, slug):
    old, sid = pause_service(client, owner, slug)
    assert ok(call(client, "POST", f"/{slug}/rollback"))["state"] == "review"
    done = ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"], "service_url": URL}))
    assert done["token"] and done["webhook_secret"] != old
    e = entry(client, slug)
    assert e["deletions"] == {"open": 1, "failed": 0} and e["webhook"]["url"] == f"{URL}/webhook"
    row = one(owner, "SELECT id, secret_enc, event_types FROM webhook_subscription WHERE id = :s", s=sid)
    assert webhooks.decrypt(row.secret_enc) == done["webhook_secret"] and "EventUpdated" in row.event_types


def test_anderer_dienst_laesst_offene_loeschhinweise_scheitern(client, owner, slug):
    """Der frühere behält womöglich Daten der gelöschten Person; das muss der Admin sehen."""
    old, sid = pause_service(client, owner, slug)
    ok(call(client, "POST", f"/{slug}/rollback"))
    done = ok(call(client, "POST", f"/{slug}/approve",
                   json={"scopes": ["events:read"], "service_url": "https://anderswo.example.org"}))
    assert done["webhook_secret"] != old
    assert entry(client, slug)["deletions"] == {"open": 0, "failed": 1}
    assert [(d.status, d.reason) for d in deliveries(owner, sid)] == [("failed", "service_replaced")]


def test_wechsel_waehrend_der_zustellung_laesst_den_hinweis_gescheitert(client, owner, slug, receiver, monkeypatch):
    """Der Versuch beim bisherigen Dienst endet erst nach dem Wechsel; sein Fehler darf nichts wieder öffnen."""
    _, sid = pause_service(client, owner, slug)
    ok(call(client, "POST", f"/{slug}/rollback"))
    point_to(owner, slug, receiver, 500)
    sign = webhooks.sign

    def switch(*args):
        ok(call(client, "POST", f"/{slug}/approve",
                json={"scopes": ["events:read"], "service_url": "https://anderswo.example.org"}))
        return sign(*args)

    monkeypatch.setattr(webhooks, "sign", switch)
    assert go(receiver, *[d.id for d in deliveries(owner, sid)]) == 1
    assert [path for path, _, _ in receiver.got if path.endswith(slug)] == [f"/s/500/{slug}"]
    assert [(d.status, d.reason) for d in deliveries(owner, sid)] == [("failed", "service_replaced")]
    assert entry(client, slug)["deletions"] == {"open": 0, "failed": 1}


@pytest.mark.parametrize("via", ["PATCH", "approve"])
def test_anderer_host_bekommt_neue_zugangsdaten(client, slug, via):
    first = install(client, calendar(slug))
    ok(call(client, "PATCH", f"/{slug}", json={"service_url": URL + "/neu"}))  # derselbe Host
    assert api(client, first["token"], "GET", "/plugin").status_code == 200
    body = {"service_url": "https://umgezogen.example.org"}
    if via == "PATCH":
        r = ok(call(client, "PATCH", f"/{slug}", json=body))
    else:
        more = [*calendar(slug)["scopes"], "news:read"]
        ok(upload(client, calendar(slug, "2.0.0", scopes=more)), 201)
        r = ok(call(client, "POST", f"/{slug}/approve", json={**body, "scopes": more}))
    assert api(client, first["token"], "GET", "/plugin").status_code == 401
    assert api(client, r["token"], "GET", "/plugin").status_code == 200
    assert r["webhook_secret"] != first["webhook_secret"]
    again = ok(call(client, "PATCH", f"/{slug}", json=body))  # unverändert: nichts Neues
    assert "token" not in again and api(client, r["token"], "GET", "/plugin").status_code == 200


def test_zugangsdaten_stehen_nur_in_der_antwort(client, owner, slug):
    """Im Klartext nirgends gespeichert, und kein Zwischenspeicher hebt die Antwort auf."""
    ok(upload(client, calendar(slug)), 201)
    scopes = calendar(slug)["scopes"]
    seen = []
    for method, path, body in (
            ("POST", "/approve", {"scopes": scopes, "service_url": URL, "groups_bound": True}),
            ("PATCH", "", {"service_url": "https://umgezogen.example.org"}),
            ("POST", "/token", {}), ("POST", "/webhook-secret", None)):
        r = call(client, method, f"/{slug}{path}", **({} if body is None else {"json": body}))
        assert r.is_success and r.headers.get("cache-control") == "no-store", (method, path)
        seen += [r.json()[k] for k in ("token", "webhook_secret") if k in r.json()]
    assert len(seen) == 6
    with owner.connect() as c:
        for table in ("audit_log", "command_log", "domain_event", "webhook_delivery", "webhook_subscription",
                      "service_token", "service_account", "plugin"):
            for value in seen:
                assert not c.execute(text(f"SELECT count(*) FROM {table} t WHERE strpos(t::text, :v) > 0"),
                                     {"v": value}).scalar(), table


def test_neuinstallation_zaehlt_alte_datensaetze_nicht(client, owner, slug):
    """Entferntes bleibt 30 Tage als gelöscht für die Geräte stehen, belegt aber keinen Platz mehr."""
    doc = shirts(slug, "1.0.0", True)
    usage = text("""SELECT u.records, u.bytes, u.by_person, u.by_pages, u.person_bytes, u.pages_bytes
                    FROM plugin p, cf_plugin_usage(p.id, true, 'liste', 'club', NULL, NULL) u WHERE p.slug = :s""")

    def used() -> tuple:
        with db.tx(MIA) as c:
            return tuple(int(x) for x in c.execute(usage, {"s": slug}).one())

    def send(name: str, id_: UUID, **more):
        body = {"plugin": slug, "collection": "liste", "id": str(id_), **more}
        return client.post(f"/api/v1/commands/{name}", json=body, headers={
            "Authorization": f"Bearer {token_for(MIA)}", "Idempotency-Key": str(uuid7())})

    form = {"owner_type": "club", "data": {"x": "a"}}
    install(client, doc, groups_bound=False)
    kept, gone = uuid7(), uuid7()
    for i in (kept, gone):
        ok(send("ext.submit", i, **form), 202)
    ok(send("ext.delete", gone), 202)
    assert (used()[0], used()[2]) == (2, 2)  # innerhalb einer Installation zählt Gelöschtes weiter
    ok(call(client, "DELETE", f"/{slug}"))
    install(client, doc, groups_bound=False)
    assert used() == (0, 0, 0, 0, 0, 0)
    with owner.connect() as c:  # die Geräte erfahren das Löschen, der Export nennt nichts mehr
        rows = c.execute(text("SELECT data, deleted_at FROM extension_record WHERE namespace = :s"), {"s": slug}).all()
        assert len(rows) == 2 and all(r.data == {} and r.deleted_at for r in rows)
        out = lifecycle.build_export(c, MIA)
        assert slug not in json.dumps([out["erweiterungen.json"], out["plugins.json"]["vergroessert"]], default=str)
    r = ok(send("ext.submit", kept, **form), 202)  # späte Wiederholung vom Gerät: weder Fehler noch neuer Eintrag
    assert r["result"]["deleted"] is True and used()[0] == 0
    ok(send("ext.submit", uuid7(), **form), 202)
    assert (used()[0], used()[2]) == (1, 1)


def test_geaenderte_dienstadresse_bleibt_beim_update(client, slug):
    mine = "https://eigen.example.org"

    def doc(version: str, url: str, **more) -> dict:
        return calendar(slug, version, service={"mode": "external", "url": url}, **more)

    scopes = calendar(slug)["scopes"]
    install(client, doc("1.0.0", "https://a.example.org"), service_url=None)
    assert entry(client, slug)["service_url"] == "https://a.example.org"
    ok(call(client, "PATCH", f"/{slug}", json={"service_url": mine}))
    ok(upload(client, doc("1.1.0", "https://a.example.org", webhooks=["EventUpdated", "EventCreated"])), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": scopes}))
    e = entry(client, slug)
    assert (e["service_url"], e["webhook"]["url"]) == (mine, f"{mine}/webhook")
    # Das Manifest nennt eine neue: Der Admin entscheidet, geraten wird nicht
    r = ok(upload(client, doc("1.2.0", "https://c.example.org", webhooks=["EventUpdated"])), 201)
    assert r["widened"] == ["service"]
    r = call(client, "POST", f"/{slug}/approve", json={"scopes": scopes})
    assert problem(r) == (422, "service_url_choice")
    assert (r.json()["current"], r.json()["suggested"]) == (mine, "https://c.example.org")
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": scopes, "service_url": mine}))
    assert entry(client, slug)["service_url"] == mine


def test_abgeschaltetes_plugin_nimmt_keinen_knopf_und_kein_formular(client, owner, slug):
    doc = {**shirts(slug, "1.0.0", True), "service": {"mode": "external"}}
    token = install(client, doc, groups_bound=False)["token"]
    card = {"v": 1, "title": "Hallo", "button": {"label": "Los", "action": "los"}}
    rid = ok(api(client, token, "PUT", f"/ext/{slug}/ui.card/x", json={"owner_type": "club", "data": card}))["id"]
    mia = {"Authorization": f"Bearer {token_for(MIA)}"}

    def press():
        return client.post("/api/v1/commands/ext.action", json={"record_id": rid, "action": "los"},
                           headers={**mia, "Idempotency-Key": str(uuid7())})

    def off() -> list[str]:
        return ok(client.get("/api/v1/plugins/off", headers=mia))["slugs"]

    ok(press(), 202)
    assert slug not in off()
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    assert problem(press()) == (409, "plugin_disabled") and slug in off()
    r = client.post(f"/api/v1/plugins/{slug}/records/liste", headers=mia,
                    json={"id": str(uuid7()), "owner": {"type": "club"}, "data": {"x": "a"}})
    assert problem(r) == (404, "plugin_not_found") and "abgeschaltet" in r.json()["detail"]
    ok(call(client, "PATCH", f"/{slug}", json={"status": "enabled"}))
    ok(press(), 202)
    assert slug not in off()


def test_name_und_herausgeber_wechseln_nur_mit_freigabe(client, slug):
    install(client, calendar(slug))
    r = ok(upload(client, {**calendar(slug, "1.1.0"), "name": {"de": "Vereinskasse"},
                           "publisher": {"name": "Jemand anders"}}), 201)
    assert (r["state"], r["widened"]) == ("review", ["name", "publisher"])


def test_veralteter_stand_ueberschreibt_nichts(client, slug):
    install(client, calendar(slug, scopes=["events:read"], **PLAIN))
    seen = entry(client, slug)["updated_at"]
    ok(call(client, "PATCH", f"/{slug}", json={"group_ids": [str(SCHWIMMEN)], "updated_at": seen}))
    stale = {"groups_bound": False, "group_ids": [], "updated_at": seen}
    assert problem(call(client, "PATCH", f"/{slug}", json=stale)) == (409, "stale")
    assert entry(client, slug)["group_ids"] == [str(SCHWIMMEN)]
    ok(upload(client, calendar(slug, "2.0.0", scopes=["events:read", "news:read"], **PLAIN)), 201)
    r = call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read", "news:read"], "updated_at": seen})
    assert problem(r) == (409, "stale")


def test_freigabe_sagt_ob_das_plugin_laeuft(client, slug):
    install(client, calendar(slug))
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    assert ok(upload(client, calendar(slug, "1.0.1")), 201)["status"] == "disabled"
    ok(upload(client, calendar(slug, "2.0.0", scopes=[*calendar(slug)["scopes"], "news:read"])), 201)
    r = ok(call(client, "POST", f"/{slug}/approve", json={"scopes": [*calendar(slug)["scopes"], "news:read"]}))
    assert (r["state"], r["status"]) == ("active", "disabled")


def test_ereignisse_stehen_in_worten_da(client, slug):
    """Der Vorstand liest die Freigabe: Schlüssel wie `RudelMemberJoined` sagen ihm nichts."""
    de = {e["type"]: e["label"] for e in ok(call(client, "GET"))["events"]}
    en = {e["type"]: e["label"] for e in ok(call(client, "GET", headers={"Accept-Language": "en"}))["events"]}
    assert set(de) == set(en) == set(WEBHOOKS)
    assert not any("{" in v or v == k for x in (de, en) for k, v in x.items())
    assert all(de[k] != en[k] for k in de)


def test_zu_grosses_paket_bricht_die_api_selbst_ab(client):
    """Ohne Caddy davor, und ohne `Content-Length` zu glauben"""
    read = 0

    class Stream:
        async def stream(self):
            nonlocal read
            while True:
                read += 1_000_000
                yield b"x" * 1_000_000

    with pytest.raises(Problem) as e:
        asyncio.run(_body(Stream(), MAX_ZIP))
    assert e.value.status == 413 and read == MAX_ZIP + 1_000_000
    r = call(client, "POST", content=b"x" * (MAX_ZIP + 1), headers={"Content-Type": "application/zip"})
    assert problem(r) == (413, "too_large")


def test_export_nennt_plugins_ohne_kennung(client, owner, slug):
    install(client, calendar(slug, roles=[{"id": "team", "label": {"de": "Team"}}]),
            roles={"team": {"member_ids": [str(MIA)]}})
    person = known(owner, slug, MIA)
    with owner.connect() as c:
        got = lifecycle.build_export(c, MIA)["plugins.json"]
    assert slug in [x["plugin"] for x in got["bekannt"]] and {"plugin": slug, "rolle": "team"} in got["rollen"]
    assert person not in json.dumps(got, default=str)
