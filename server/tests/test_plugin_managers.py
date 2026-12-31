"""Plugins betreuen ohne Vereins-Admin zu sein (Migration 0118, docs/plugins/betrieb.md).

Geprüft wird vor allem, was Betreuer nicht dürfen, über die Schnittstelle und direkt als `cf_api`: Fehlt eine Prüfung
in Python, halten Policies und Trigger."""

import json
import os
from contextlib import contextmanager

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError

from clubforge.config import settings
from clubforge.ids import uuid7

from .conftest import token_for
from .test_chats import wait_dispatched
from .test_integrations import one, set_modules
from .test_plugins_admin import (
    ADA,
    JSON,
    MIA,
    OLE,
    SCHWIMMEN,
    TOM,
    calendar,
    call,
    entry,
    install,
    logged,
    ok,
    problem,
    slug,  # noqa: F401
    upload,
)
from .test_privacy import make_member

FORBIDDEN = (403, "forbidden")


@pytest.fixture
def tx(api_engine):
    """Transaktion als `cf_api` im Kontext einer Person, also unter RLS"""
    @contextmanager
    def run(member):
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member)})
            yield c
    return run


@pytest.fixture(autouse=True)
def no_managers(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM access_grant WHERE target IN ('plugin_manage', 'plugins_manage')"))


@pytest.fixture
def role(owner):
    rid = uuid7()
    with owner.begin() as c:
        c.execute(text("INSERT INTO club_role (id, name, sort) VALUES (:i, 'Pytest Technik', 99)"), {"i": rid})
        c.execute(text("INSERT INTO member_role (id, member_id, club_role_id) VALUES (:id, :m, :i)"),
                  {"id": uuid7(), "m": MIA, "i": rid})
    yield rid
    with owner.begin() as c:
        c.execute(text("DELETE FROM access_grant WHERE club_role = :i"), {"i": rid})
        c.execute(text("DELETE FROM member_role WHERE club_role_id = :i"), {"i": rid})
        c.execute(text("DELETE FROM club_role WHERE id = :i"), {"i": rid})


def manage(client, slug: str | None, *people, roles=(), who=ADA):  # noqa: F811
    return call(client, "PUT", f"/{slug}/managers" if slug else "/managers", who=who,
                json={"club_roles": [str(r) for r in roles], "member_ids": [str(m) for m in people]})


def off(client, who) -> dict:
    return ok(client.get("/api/v1/plugins/off", headers={"Authorization": f"Bearer {token_for(who)}"}))


def plugin(owner, slug: str):  # noqa: F811
    return one(owner, "SELECT * FROM plugin WHERE slug = :s", s=slug)


# ---------------------------------------------------------------- Vergeben


def test_vergeben_und_entziehen_wirkt_sofort(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    assert problem(call(client, "GET", who=TOM)) == FORBIDDEN and off(client, TOM)["manages"] is False
    assert ok(manage(client, slug, TOM)) == {"club_roles": [], "member_ids": [str(TOM)]}
    seen = ok(call(client, "GET", who=TOM))
    assert [p["slug"] for p in seen["plugins"]] == [slug] and (seen["admin"], seen["all"]) == (False, False)
    assert "managers" not in seen and "managers" not in seen["plugins"][0]  # wer sonst betreut, geht nur Admins an
    assert off(client, TOM)["manages"] is True and off(client, OLE)["manages"] is False
    mine = ok(call(client, "GET"))
    assert (mine["admin"], mine["all"], mine["managers"]) == (True, True, {"club_roles": [], "member_ids": []})
    assert entry(client, slug)["managers"]["member_ids"] == [str(TOM)]
    row = next(r for r in logged(owner, slug) if r.action == "plugin.managers")
    assert row.after["member_ids"] == [str(TOM)] and row.before["member_ids"] == []
    ok(manage(client, slug))
    assert problem(call(client, "GET", who=TOM)) == FORBIDDEN and off(client, TOM)["manages"] is False


def test_vereinsrolle_betreut(client, owner, slug, role):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, roles=[role]))
    ok(manage(client, None, roles=[role]))
    assert ok(call(client, "GET", who=MIA))["all"] is True
    headers = {"Authorization": f"Bearer {token_for(ADA)}"}
    info = ok(client.get("/api/v1/admin/club-roles", headers=headers))
    rights = next(r for r in info["roles"] if r["id"] == str(role))["rights"]
    assert [(r["kind"], r["key"]) for r in rights] == [("plugin_manage", "*"), ("plugin_manage", slug)]
    named = ok(client.get(f"/api/v1/admin/club-roles/{role}/access", headers=headers))["plugins"]
    assert [p["slug"] for p in named] == [slug]
    with owner.begin() as c:
        c.execute(text("DELETE FROM member_role WHERE club_role_id = :r"), {"r": role})
    assert problem(call(client, "GET", who=MIA)) == FORBIDDEN


def test_nur_vereins_admins_vergeben(client, owner, slug, tx):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, None, TOM))
    ok(manage(client, slug, TOM))
    for target in (slug, None):
        assert problem(manage(client, target, TOM, OLE, who=TOM)) == FORBIDDEN
        assert problem(manage(client, target, who=OLE)) == FORBIDDEN
    r = call(client, "PUT", "/managers", json={"club_roles": [], "member_ids": [], "everyone": True})
    assert r.status_code == 422
    assert problem(manage(client, slug, uuid7())) == (422, "invalid_role")
    with pytest.raises(DBAPIError), owner.begin() as c:  # auch ohne API nie für alle oder eine Gruppe
        c.execute(text("INSERT INTO access_grant (id, target, subject_type) VALUES (:i, 'plugins_manage', 'everyone')"),
                  {"i": uuid7()})
    with pytest.raises(DBAPIError), tx(TOM) as c:
        c.execute(text("""INSERT INTO access_grant (id, target, subject_type, member_id)
                          VALUES (:i, 'plugins_manage', 'member', :m)"""), {"i": uuid7(), "m": OLE})


def test_gesperrte_und_ausgetretene_betreuen_nichts(client, owner, slug, tx):  # noqa: F811
    install(client, calendar(slug))
    paula = make_member(owner, "betreuer")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO access_grant (id, target, plugin_id, subject_type, member_id)
                          SELECT :i, 'plugin_manage', id, 'member', :m FROM plugin WHERE slug = :s"""),
                  {"i": uuid7(), "m": paula, "s": slug})
    may = "SELECT cf_manages_any_plugin()"
    with tx(paula) as c:
        assert c.execute(text(may)).scalar_one() is True
    for change in ("app_blocked_at = now()", "app_blocked_at = NULL, status = 'inactive'"):
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET {change} WHERE id = :m"), {"m": paula})
        with tx(paula) as c:
            assert c.execute(text(may)).scalar_one() is False


def test_zweiter_schritt_wie_vereins_admins(client, owner, slug, role):  # noqa: F811
    def required(m) -> bool:
        return one(owner, "SELECT cf_second_factor_required(:m)", m=m)[0]

    install(client, calendar(slug))
    before = required(TOM), required(MIA)
    if before != (False, False):
        pytest.skip("Der Verein verlangt den zweiten Schritt schon von allen")
    ok(manage(client, slug, TOM))
    ok(manage(client, None, roles=[role]))
    assert (required(TOM), required(MIA), required(OLE)) == (True, True, False)


# ---------------------------------------------------------------- Was Betreuer dürfen


def test_update_ohne_neue_rechte_geht_sofort(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    r = ok(upload(client, calendar(slug, "1.1.0"), who=TOM), 201)
    assert (r["state"], r["widened"]) == ("active", [])
    assert entry(client, slug)["version"] == "1.1.0"
    assert one(owner, """SELECT v.uploaded_by FROM plugin p JOIN plugin_version v ON v.id = p.active_version
                         WHERE p.slug = :s""", s=slug).uploaded_by == TOM
    assert ok(call(client, "POST", f"/{slug}/rollback", who=TOM))["state"] == "active"
    assert entry(client, slug)["version"] == "1.0.0"
    acc = one(owner, "SELECT a.scopes FROM service_account a JOIN plugin p ON p.account_id = a.id WHERE p.slug = :s",
              s=slug)
    assert acc.scopes == ["events:read", "events:write", "groups:read", f"ext:write:{slug}"]


def test_abschalten_einstellen_und_webhook(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    assert ok(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "disabled"}))["status"] == "disabled"
    assert ok(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "enabled"}))["status"] == "enabled"
    fields = ok(call(client, "GET", f"/{slug}/settings", who=TOM))["settings"]
    region = next(s for s in fields if s["key"] == "region")
    value = region["options"][0]["value"] if region.get("options") else "Nord"
    ok(call(client, "PUT", f"/{slug}/settings", who=TOM, json={"values": {"region": value}}))
    assert next(s for s in ok(call(client, "GET", f"/{slug}/settings"))["settings"]
                if s["key"] == "region")["value"] == value
    assert ok(call(client, "POST", f"/{slug}/webhook/enable", who=TOM))["enabled"] is True
    assert {r.action for r in logged(owner, slug)} >= {"plugin.disable", "plugin.enable", "plugin.settings"}


def account_off(owner, slug) -> bool:  # noqa: F811
    return one(owner, "SELECT a.disabled_at FROM service_account a JOIN plugin p ON p.account_id = a.id "
                      "WHERE p.slug = :s", s=slug).disabled_at is not None


LOCKED = (403, "disabled_by_admin")


def test_vom_admin_abgeschaltet_bleibt_aus(client, owner, slug, tx):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    ok(manage(client, None, TOM))

    def still_off():
        row = plugin(owner, slug)
        assert (row.status, row.disabled_by_admin, account_off(owner, slug)) == ("disabled", True, True)

    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    still_off()
    mine = next(p for p in ok(call(client, "GET", who=TOM))["plugins"] if p["slug"] == slug)
    assert mine["disabled_by_admin"] is True
    # weder direkt noch über nochmaliges Abschalten
    assert problem(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "enabled"})) == LOCKED
    ok(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "disabled"}))
    assert problem(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "enabled"})) == LOCKED
    still_off()
    # neue Fassung und Zurückdrehen gehen, schalten aber nicht ein
    r = ok(upload(client, calendar(slug, "1.1.0"), who=TOM), 201)
    assert (r["state"], r["status"]) == ("active", "disabled") and entry(client, slug)["version"] == "1.1.0"
    still_off()
    r = ok(call(client, "POST", f"/{slug}/rollback", who=TOM))
    assert (r["state"], r["status"]) == ("active", "disabled") and entry(client, slug)["version"] == "1.0.0"
    still_off()
    # an Python vorbei
    a = plugin(owner, slug).account_id
    for sql, values in (("UPDATE plugin SET status = 'enabled' WHERE slug = :s", {"s": slug}),
                        ("UPDATE plugin SET status = 'enabled', disabled_by_admin = false WHERE slug = :s",
                         {"s": slug}),
                        ("UPDATE plugin SET disabled_by_admin = false WHERE slug = :s", {"s": slug}),
                        ("UPDATE service_account SET disabled_at = NULL WHERE id = :a", {"a": a})):
        with pytest.raises(DBAPIError) as e, tx(TOM) as c:
            c.execute(text(sql), values)
        assert e.value.orig.sqlstate == "42501", sql
    still_off()
    assert ok(call(client, "PATCH", f"/{slug}", json={"status": "enabled"}))["status"] == "enabled"
    row = plugin(owner, slug)
    assert (row.status, row.disabled_by_admin, account_off(owner, slug)) == ("enabled", False, False)
    # die Sperre ist damit weg: Betreuer schalten wieder ab und ein
    for status in ("disabled", "enabled"):
        assert ok(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": status}))["status"] == status


def test_admin_sperrt_was_ein_betreuer_abgeschaltet_hat(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    ok(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "disabled"}))
    assert plugin(owner, slug).disabled_by_admin is False
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    assert plugin(owner, slug).disabled_by_admin is True
    assert problem(call(client, "PATCH", f"/{slug}", who=TOM, json={"status": "enabled"})) == LOCKED


def test_mehr_rechte_warten_und_melden_sich(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    pid = plugin(owner, slug).id
    wider = calendar(slug, "1.1.0", scopes=["events:read", "events:write", "groups:read", "members:read"])
    for _ in range(2):  # noch einmal dieselbe Fassung: keine zweite Meldung
        assert ok(upload(client, wider, who=TOM), 201)["state"] == "review"
    e = entry(client, slug)
    assert (e["version"], e["pending"]["version"]) == ("1.0.0", "1.1.0") and "members:read" not in e["scopes"]
    assert problem(call(client, "POST", f"/{slug}/approve", who=TOM, json={"scopes": wider["scopes"]})) == FORBIDDEN
    wait_dispatched(owner, pid)
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM domain_event WHERE aggregate_id = :p "
                              "AND type = 'PluginReviewWaiting'"), {"p": pid}).scalar_one() == 1
        who = c.execute(text("""SELECT n.member_id FROM notification n WHERE n.type = 'plugin_review'
                                  AND n.body LIKE '%1.1.0%'
                                  AND n.created_at > now() - interval '1 minute'""")).scalars()
        admins = c.execute(text("SELECT id FROM member WHERE is_club_admin AND status = 'active'")).scalars()
        assert set(who) == set(admins)
    assert ok(call(client, "DELETE", f"/{slug}/pending", who=TOM))["rejected"] == "1.1.0"


def test_admin_uploads_melden_nichts(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    assert one(owner, "SELECT count(*) FROM domain_event WHERE aggregate_id = :p AND type = 'PluginReviewWaiting'",
               p=plugin(owner, slug).id)[0] == 0


def test_neues_plugin_nur_mit_recht_fuer_alle(client, owner, slug):  # noqa: F811
    other = f"{slug}-b"
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    assert problem(upload(client, calendar(other), who=TOM)) == FORBIDDEN and plugin(owner, other) is None
    ok(manage(client, None, TOM))
    assert ok(upload(client, calendar(other), who=TOM), 201)["state"] == "review"
    row = plugin(owner, other)
    assert (row.active_version, row.scopes, row.installed_by) == (None, [], TOM)
    e = entry(client, other)
    assert e["access"]["everyone"] is True and e["version"] is None  # Vorschlag für die Freigabe
    body = {"scopes": calendar(other)["scopes"], "groups_bound": True, "service_url": "https://dienst.example.org"}
    assert problem(call(client, "POST", f"/{other}/approve", who=TOM, json=body)) == FORBIDDEN
    ok(call(client, "POST", f"/{other}/approve", json=body))
    assert one(owner, "SELECT subject_type FROM access_grant WHERE plugin_id = :p AND target = 'plugin'",
               p=row.id).subject_type == "everyone"
    assert ok(upload(client, calendar(other, "1.0.1"), who=TOM), 201)["state"] == "active"


# ---------------------------------------------------------------- Was sie nicht dürfen


@pytest.mark.parametrize("body", [
    {"scopes": ["events:read", "events:write", "groups:read"]}, {"connect_hosts": []}, {"roles": {}},
    {"group_ids": [str(SCHWIMMEN)]}, {"group_ids": []}, {"private_group": str(SCHWIMMEN)}, {"groups_bound": False},
    {"groups_bound": True}, {"service_url": "https://fremd.example.org"}, {"public": True}, {"public": False},
    {"show_entries": False}, {"assistant": True}, {"public_forms": []},
    {"access": {"everyone": True, "club_admins": False, "club_roles": [], "rudel_ids": [], "member_ids": []}},
    {"status": "disabled", "scopes": []},
])
def test_keine_angabe_eines_vereins_admins(client, owner, slug, body):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    ok(manage(client, None, TOM))
    before = plugin(owner, slug)
    assert problem(call(client, "PATCH", f"/{slug}", who=TOM, json=body)) == FORBIDDEN
    assert plugin(owner, slug) == before


def test_nichts_entfernen_kein_token_kein_fremdes(client, owner, slug):  # noqa: F811
    other = f"{slug}-b"
    install(client, calendar(slug))
    install(client, calendar(other))
    ok(manage(client, slug, TOM))
    for method, path in (("DELETE", f"/{slug}"), ("POST", f"/{slug}/token"), ("POST", f"/{slug}/webhook-secret"),
                         ("POST", f"/{slug}/adopt-events")):
        assert problem(call(client, method, path, who=TOM)) == FORBIDDEN, path
    assert problem(upload(client, calendar(other, "2.0.0"), who=TOM)) == FORBIDDEN
    for method, path, body in (("PATCH", "", {"status": "disabled"}), ("GET", "/settings", None),
                               ("PUT", "/settings", {"values": {"region": None}}), ("POST", "/rollback", None),
                               ("DELETE", "/pending", None), ("POST", "/webhook/enable", None),
                               ("POST", "/update/check", None), ("POST", "/update", {"version": "2.0.0"})):
        content = {"content": json.dumps(body), "headers": JSON} if body is not None else {}
        assert problem(call(client, method, f"/{other}{path}", who=TOM, **content)) == FORBIDDEN, path
        # ob es ein Plugin gibt, verrät die Antwort nicht
        assert problem(call(client, method, f"/{slug}-gibt-es-nicht{path}", who=TOM, **content)) == FORBIDDEN, path
    assert plugin(owner, slug).status == plugin(owner, other).status == "enabled"
    assert plugin(owner, other).previous_version is None


def test_ohne_modul_auch_fuer_betreuer_zu(client, owner, slug):  # noqa: F811
    install(client, calendar(slug))
    ok(manage(client, slug, TOM))
    set_modules(owner, {"integrations": False})
    assert problem(call(client, "GET", who=TOM)) == (403, "module_disabled")


@pytest.mark.parametrize("sql", [
    "UPDATE plugin SET scopes = scopes || '{members:read}' WHERE slug = :s",
    "UPDATE plugin SET scopes_ever = '{}' WHERE slug = :s",
    "UPDATE plugin SET connect_hosts = '{fremd.example.org}' WHERE slug = :s",
    "UPDATE plugin SET service_url = 'https://fremd.example.org' WHERE slug = :s",
    "UPDATE plugin SET public = true WHERE slug = :s",
    "UPDATE plugin SET assistant = NOT assistant WHERE slug = :s",
    "UPDATE plugin SET show_entries = NOT show_entries WHERE slug = :s",
    "UPDATE plugin SET public_forms = '{\"x\": \"y\"}' WHERE slug = :s",
    "UPDATE plugin SET installed_by = cf_member() WHERE slug = :s",
    "UPDATE plugin SET status = 'removing' WHERE slug = :s",
    "UPDATE plugin SET status = 'disabled', disabled_by_admin = true WHERE slug = :s",
    "UPDATE plugin SET active_version = pending_version WHERE slug = :s",
    "UPDATE service_account SET scopes = scopes || '{members:read}' WHERE id = :a",
    "UPDATE service_account SET scopes = scopes || '{ext:write:fremd}' WHERE id = :a",
    "UPDATE webhook_subscription SET url = 'https://fremd.example.org' WHERE account_id = :a",
    "UPDATE webhook_subscription SET secret_enc = 'x' WHERE account_id = :a",
    "UPDATE service_token SET expires_at = now() + interval '9 years' WHERE account_id = :a",
    "INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at, created_by) "
    "VALUES (gen_random_uuid(), :a, 'x', 'x', now() + interval '1 day', cf_member())",
    "INSERT INTO plugin_group (plugin_id, rudel_id) SELECT id, :g FROM plugin WHERE slug = :s",
    "INSERT INTO plugin_role (plugin_id, role, member_id) SELECT id, 'x', cf_member() FROM plugin WHERE slug = :s",
    "INSERT INTO access_grant (id, target, plugin_id, subject_type) "
    "SELECT gen_random_uuid(), 'plugin', id, 'everyone' FROM plugin WHERE slug = :s",
])
def test_datenbank_haelt_betreuer_auf(client, owner, slug, tx, sql):  # noqa: F811
    """Direkt als `cf_api` im Kontext eines Betreuers aller Plugins, an den Prüfungen in Python vorbei"""
    install(client, calendar(slug))
    ok(upload(client, calendar(slug, "1.1.0", scopes=["events:read", "events:write", "groups:read", "members:read"])),
       201)
    ok(manage(client, None, TOM))
    row = plugin(owner, slug)
    with pytest.raises(DBAPIError) as e, tx(TOM) as c:
        # die Zeile muss er sehen, sonst bewiese der Test nichts
        assert c.execute(text("SELECT 1 FROM plugin WHERE slug = :s"), {"s": slug}).first()
        values = {"s": slug, "a": row.account_id, "g": SCHWIMMEN}
        c.execute(text(sql), {k: v for k, v in values.items() if f":{k}" in sql})
    assert e.value.orig.sqlstate == "42501"
    assert plugin(owner, slug) == row


def test_datenbank_zeigt_fremde_plugins_nicht(client, owner, slug, tx):  # noqa: F811
    other = f"{slug}-b"
    install(client, calendar(slug))
    install(client, calendar(other))
    ok(manage(client, slug, TOM))
    account = plugin(owner, other).account_id
    with tx(TOM) as c:
        assert c.execute(text("SELECT slug FROM plugin WHERE slug IN (:a, :b)"),
                         {"a": slug, "b": other}).scalars().all() == [slug]
        assert c.execute(text("UPDATE plugin SET update_check = false WHERE slug = :s"), {"s": other}).rowcount == 0
        assert c.execute(text("UPDATE service_account SET name = 'x' WHERE id = :a"), {"a": account}).rowcount == 0
        assert c.execute(text("DELETE FROM plugin WHERE slug = :s"), {"s": slug}).rowcount == 0
        for table in ("service_token", "webhook_subscription", "webhook_delivery", "event_source"):
            assert c.execute(text(f"SELECT count(*) FROM {table} WHERE account_id = :a"),
                             {"a": account}).scalar_one() == 0, table
        assert c.execute(text("SELECT count(*) FROM audit_log")).scalar_one() == 0


def test_neues_plugin_nie_gleich_mit_rechten(client, owner, slug, tx):  # noqa: F811
    ok(manage(client, None, TOM))
    for extra, value in (("scopes", "'{events:read}'"), ("service_url", "'https://fremd.example.org'"),
                         ("public", "true"), ("connect_hosts", "'{fremd.example.org}'")):
        with pytest.raises(DBAPIError) as e, tx(TOM) as c:
            a = uuid7()
            c.execute(text("INSERT INTO service_account (id, name, scopes, created_by) VALUES (:i, :n, '{}', :m)"),
                      {"i": a, "n": slug, "m": TOM})
            c.execute(text("INSERT INTO service_namespace (namespace, account_id) VALUES (:n, :a)"),
                      {"n": slug, "a": a})
            c.execute(text(f"INSERT INTO plugin (id, slug, account_id, installed_by, {extra}) "
                           f"VALUES (:i, :s, :a, :m, {value})"), {"i": uuid7(), "s": slug, "a": a, "m": TOM})
        assert e.value.orig.sqlstate == "42501", extra
    with pytest.raises(DBAPIError), tx(TOM) as c:
        c.execute(text("INSERT INTO service_account (id, name, scopes, created_by) "
                       "VALUES (:i, :n, '{members:read}', :m)"), {"i": uuid7(), "n": slug, "m": TOM})
    assert plugin(owner, slug) is None


@pytest.mark.parametrize("sql", [
    "UPDATE plugin SET update_checked_at = now() WHERE account_id = :a",
    "UPDATE service_account SET changes_dropped = changes_dropped WHERE id = :a",
    "UPDATE webhook_subscription SET failures = failures + 1 WHERE account_id = :a",
])
def test_waechter_halten_den_worker_nicht_auf(client, owner, slug, sql):  # noqa: F811
    """Der Worker zählt gescheiterte Webhooks und vermerkt die Suche nach Updates; Rechte wie im Betrieb (0119)"""
    install(client, calendar(slug))
    worker = create_engine(settings.db_url.replace(f"{settings.db_user}:", "cf_worker:", 1).replace(
        settings.db_password, os.environ["CF_WORKER_DB_PASSWORD"], 1))
    try:
        with worker.connect() as c:
            assert c.execute(text(sql), {"a": plugin(owner, slug).account_id}).rowcount == 1
            c.rollback()
    finally:
        worker.dispose()
