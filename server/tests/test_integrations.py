"""Integrationen von außen (SPEC-plattform § 4.4): Dienstkonten und Tokens, Integrations-API, Erweiterungsdaten mit
Rechten und Sync, Benachrichtigungen, Webhooks (Katalog, Signatur, Wiederholung, SSRF), `ext.action` und Audit.

Webhooks werden hier im Testprozess zugestellt (`webhooks.deliver_due` mit eigenem Empfänger), nicht vom Worker: dessen
SSRF-Schutz lässt den Empfänger im Testnetz zu Recht nicht zu."""

import json
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge import netguard, webhooks, worker
from clubforge.config import plugin_internal_hosts
from clubforge.ids import stable, uuid7
from clubforge.integrations import MAX_PER_OWNER, new_token, record_id, token_hash

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import sync_until
from .test_chats import wait_dispatched
from .test_delivery import Receiver

ADA, TOM, MIA, PIA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia"))
STARTED = datetime.now(UTC)
TAG = str(uuid7())[-6:]
NS = f"pytest-{TAG}"
LATER = datetime.now(UTC) + timedelta(hours=2)
ACCOUNTS: list[UUID] = []


def admin(client, method: str, path: str, who: UUID = ADA, **kw):
    return client.request(method, f"/api/v1/admin/integrations{path}",
                          headers={"Authorization": f"Bearer {token_for(who)}"}, **kw)


def api(client, token: str, method: str, path: str, **kw):
    return client.request(method, f"/api/v1/integration{path}", headers={"Authorization": f"Bearer {token}"}, **kw)


def account(client, scopes: list[str], rudel_id: UUID | None = None, name: str | None = None) -> tuple[UUID, str]:
    """Dienstkonto mit Token über die Verwaltung (wie im Admin-Bereich)."""
    r = admin(client, "POST", "/accounts", json={"name": name or f"Pytest {uuid7()}", "scopes": scopes,
                                                 "rudel_id": str(rudel_id) if rudel_id else None})
    assert r.status_code == 201, r.text
    aid = UUID(r.json()["id"])
    ACCOUNTS.append(aid)
    t = admin(client, "POST", f"/accounts/{aid}/tokens", json={"days": 30})
    assert t.status_code == 201, t.text
    return aid, t.json()["token"]


def card(title: str = "Pytest-Karte", **extra) -> dict:
    return {"v": 1, "title": title, **extra}


def put(client, token: str, key: str, owner_type: str = "club", owner_id=None, data=None, type_: str = "ui.card",
        ns: str = NS):
    body = {"owner_type": owner_type, "data": data if data is not None else card()}
    if owner_id is not None:
        body["owner_id"] = str(owner_id)
    return api(client, token, "PUT", f"/ext/{ns}/{type_}/{key}", json=body)


def one(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).one_or_none()


def as_member(api_engine, m: UUID, sql: str, **p) -> list:
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
        return c.execute(text(sql), p).all()


def set_modules(owner, value: dict | None) -> None:
    """Schalter der Verwaltung (`club_setting` „modules“) direkt setzen; None = kein Wert, es gilt der Startwert."""
    with owner.begin() as c:
        c.execute(text("DELETE FROM club_setting WHERE key = 'modules'"))
        if value is not None:
            c.execute(text("INSERT INTO club_setting (id, key, value) VALUES (:id, 'modules', CAST(:v AS jsonb))"),
                      {"id": stable("club_setting", "modules"), "v": json.dumps(value)})


@pytest.fixture(scope="module", autouse=True)
def _module_on(owner):
    """Das Modul `integrations` ist standardmäßig aus; für diese Tests an, danach wieder der vorherige Stand."""
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'modules'")
    set_modules(owner, {**(before[0] if before else {}), "integrations": True})
    yield
    set_modules(owner, before[0] if before else None)


@pytest.fixture(autouse=True)
def _free_namespaces(owner):
    """Die Tests teilen sich NS, jeder mit eigenem Konto. Ein Namespace gehört aber genau einem (Migration 0052)."""
    with owner.begin() as c:
        c.execute(text("UPDATE service_namespace SET account_id = NULL WHERE namespace LIKE 'pytest-%'"))


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM service_namespace WHERE namespace LIKE 'pytest-%'"))
        c.execute(text("DELETE FROM extension_record WHERE namespace LIKE 'pytest-%'"))
        c.execute(text("DELETE FROM service_account WHERE id = ANY(:a)"), {"a": ACCOUNTS})
        c.execute(text("DELETE FROM notification WHERE type = 'integration_notice' AND created_at >= :s"),
                  {"s": STARTED})
        c.execute(text("DELETE FROM notification_delivery WHERE rule_key = 'integration_notice' AND created_at >= :s"),
                  {"s": STARTED})
        c.execute(text("""DELETE FROM domain_event WHERE occurred_at >= :s
                          AND type IN ('IntegrationNotice', 'ExtensionAction')"""), {"s": STARTED})
        c.execute(text("DELETE FROM audit_log WHERE action LIKE 'integration.%' AND at >= :s"), {"s": STARTED})
        c.execute(text("DELETE FROM audit_log WHERE action = 'integration.notify' AND target_id = ANY(:a)"),
                  {"a": ACCOUNTS})


# ---------------------------------------------------------------- Tokens, Rechte, Rate-Limit


def test_admin_answers_are_never_cached(client):
    """Token und Webhook-Geheimnis stehen nur einmal in der Antwort, kein Zwischenspeicher darf sie aufheben."""
    def send(method: str, path: str, **kw) -> dict:
        r = admin(client, method, path, **kw)
        assert r.is_success, r.text
        assert r.headers.get("cache-control") == "no-store", (method, path)
        return r.json() if r.content else {}

    aid = account(client, ["events:read"])[0]
    token = send("POST", f"/accounts/{aid}/tokens", json={"days": 30})
    hook = send("POST", f"/accounts/{aid}/webhooks", json={"url": "https://dienst.example.org/hook",
                                                           "event_types": ["EventUpdated"]})
    assert token["token"] and hook["secret"]
    for method, path in (("GET", ""), ("GET", "/deliveries"), ("DELETE", f"/tokens/{token['id']}"),
                         ("DELETE", f"/webhooks/{hook['id']}"), ("DELETE", f"/accounts/{aid}")):
        send(method, path)


def test_token_is_stored_only_as_hash(client, owner):
    raw, digest, prefix = new_token()
    assert raw.startswith("cfi_") and len(raw) > 40 and digest == token_hash(raw) and raw.startswith(prefix)
    aid, token = account(client, [])
    row = one(owner, "SELECT token_hash, prefix FROM service_token WHERE account_id = :a", a=aid)
    assert row.token_hash == token_hash(token) and token not in json.dumps(row._asdict())
    audit = one(owner, """SELECT count(*) AS n FROM audit_log WHERE action = 'integration.token.create'
                          AND target_id = :a AND after::text NOT LIKE :t""", a=aid, t=f"%{token}%")
    assert audit.n == 1
    me = api(client, token, "GET", "/me").json()
    assert (me["id"], me["scopes"]) == (str(aid), [])


def test_only_club_admins_manage_integrations(client, owner):
    assert admin(client, "GET", "", who=TOM).status_code == 403
    assert admin(client, "POST", "/accounts", who=MIA, json={"name": "x", "scopes": []}).status_code == 403
    assert admin(client, "POST", "/accounts", json={"name": "x", "scopes": ["admin:all"]}).status_code == 422
    aid, _ = account(client, ["events:read"])
    body = admin(client, "GET", "").json()
    mine = next(a for a in body["accounts"] if a["id"] == str(aid))
    assert mine["tokens"][0]["prefix"].startswith("cfi_") and "token_hash" not in json.dumps(body)
    assert any(e["type"] == "CommitmentChanged" for e in body["events"])
    assert admin(client, "GET", "/deliveries", who=TOM).status_code == 403


def test_rls_hides_management_tables_from_members(api_engine, client):
    account(client, ["events:read"])
    for t in ("service_account", "service_token", "webhook_subscription", "webhook_delivery"):
        assert as_member(api_engine, TOM, f"SELECT count(*) FROM {t}")[0][0] == 0, t
        assert as_member(api_engine, ADA, f"SELECT count(*) FROM {t}")[0][0] >= (1 if t in ("service_account",
                                                                                             "service_token") else 0)


def test_expired_revoked_disabled_and_scopes(client, owner):
    aid, token = account(client, ["events:read"])
    assert api(client, token, "GET", "/members").status_code == 403  # fehlendes Recht
    assert api(client, token, "GET", "/events").status_code == 200
    assert api(client, "cfi_falsch", "GET", "/me").status_code == 401
    assert api(client, token_for(MIA), "GET", "/me").status_code == 401  # Mitglieder-Token gilt hier nicht
    with owner.begin() as c:
        c.execute(text("UPDATE service_token SET expires_at = now() - interval '1 second' WHERE account_id = :a"),
                  {"a": aid})
    r = api(client, token, "GET", "/me")
    assert (r.status_code, r.json()["code"]) == (401, "token_expired")
    with owner.begin() as c:
        c.execute(text("UPDATE service_token SET expires_at = now() + interval '1 day' WHERE account_id = :a"),
                  {"a": aid})
    assert admin(client, "PATCH", f"/accounts/{aid}", json={"disabled": True}).status_code == 200
    assert api(client, token, "GET", "/me").json()["code"] == "token_revoked"
    assert admin(client, "PATCH", f"/accounts/{aid}", json={"disabled": False}).status_code == 200
    assert api(client, token, "GET", "/me").status_code == 200
    tid = one(owner, "SELECT id FROM service_token WHERE account_id = :a", a=aid).id
    assert admin(client, "DELETE", f"/tokens/{tid}").status_code == 200
    assert api(client, token, "GET", "/me").json()["code"] == "token_revoked"
    actions = {r.action for r in [*_audit(owner, aid)]}
    assert {"integration.account.create", "integration.token.create", "integration.account.update",
            "integration.token.revoke"} <= actions


def _audit(owner, target: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT action FROM audit_log WHERE target_id = :t"), {"t": target}).all()


def test_rate_limit_per_token(client, owner):
    aid, token = account(client, [])
    assert api(client, token, "GET", "/me").status_code == 200
    with owner.begin() as c:
        c.execute(text("UPDATE service_token SET rate_count = 10000, rate_window = now() WHERE account_id = :a"),
                  {"a": aid})
    r = api(client, token, "GET", "/me")
    assert (r.status_code, r.headers.get("retry-after"), r.json()["code"]) == (429, "60", "rate_limited")
    with owner.begin() as c:  # neues Fenster nach einer Minute
        c.execute(text("UPDATE service_token SET rate_window = now() - interval '61 seconds' WHERE account_id = :a"),
                  {"a": aid})
    assert api(client, token, "GET", "/me").status_code == 200


# ---------------------------------------------------------------- Erweiterungsdaten


def test_records_follow_their_owner(client, owner, api_engine):
    _, token = account(client, [f"ext:write:{NS}"])
    assert put(client, token, "verein").status_code == 200
    r = put(client, token, "mia", "member", MIA, card("Nur Mia"))
    assert r.status_code == 200 and r.json()["owner_id"] == str(MIA)  # ohne Plugin Mitglieds-IDs, keine Kennung
    rid = record_id(NS, "ui.card", "verein")
    assert as_member(api_engine, PIA, "SELECT id FROM extension_record WHERE id = :i", i=rid)
    mia_card = record_id(NS, "ui.card", "mia")
    assert as_member(api_engine, MIA, "SELECT id FROM extension_record WHERE id = :i", i=mia_card)
    assert not as_member(api_engine, PIA, "SELECT id FROM extension_record WHERE id = :i", i=mia_card)
    # Mitglieder schreiben nie direkt
    try:
        changed = as_member(api_engine, MIA, "UPDATE extension_record SET data = '{}' WHERE id = :i RETURNING id",
                            i=mia_card)
    except DBAPIError:
        changed = []
    assert changed == []
    listed = api(client, token, "GET", f"/ext/{NS}").json()["records"]
    assert {r["key"] for r in listed} == {"verein", "mia"}
    assert api(client, token, "DELETE", f"/ext/{NS}/ui.card/verein").json()["deleted"] is True
    assert not as_member(api_engine, PIA, "SELECT id FROM extension_record WHERE id = :i", i=rid)
    assert {r["key"] for r in api(client, token, "GET", f"/ext/{NS}").json()["records"]} == {"mia"}
    actions = {r.action for r in _audit(owner, rid)}
    assert {"integration.ext.put", "integration.ext.delete"} <= actions


def test_namespace_belongs_to_one_account(client, owner, api_engine):
    """Zwei Konten mit demselben Recht: Wer zuerst schreibt, bekommt den Namespace; das andere kommt nicht heran"""
    ns = f"pytest-eigen-{TAG}"
    first, a = account(client, [f"ext:write:{ns}"])
    second, b = account(client, [f"ext:write:{ns}"])
    assert put(client, a, "x", ns=ns).status_code == 200
    for r in (put(client, b, "x", ns=ns), put(client, b, "y", ns=ns), api(client, b, "GET", f"/ext/{ns}"),
              api(client, b, "DELETE", f"/ext/{ns}/ui.card/x")):
        assert (r.status_code, r.json()["code"]) == (403, "namespace_taken")
    with api_engine.begin() as c:  # auch die Policy allein lehnt ab, nicht nur der Endpunkt
        c.execute(text("SELECT set_config('app.integration_id', :a, true)"), {"a": str(second)})
        assert c.execute(text("SELECT count(*) FROM extension_record WHERE namespace = :n"), {"n": ns}).scalar() == 0
        assert c.execute(text("UPDATE extension_record SET data = '{}' WHERE namespace = :n"), {"n": ns}).rowcount == 0
    assert api(client, a, "GET", f"/ext/{ns}").json()["records"][0]["data"]["title"] == "Pytest-Karte"
    assert admin(client, "DELETE", f"/accounts/{first}").status_code == 200  # ohne Konto wieder frei
    assert put(client, b, "x", ns=ns).status_code == 200
    assert one(owner, "SELECT account_id FROM service_namespace WHERE namespace = :n", n=ns)[0] == second


def test_record_validation_and_limits(client, owner):
    aid, token = account(client, [f"ext:write:{NS}"])
    assert put(client, token, "x", ns="fremd").status_code == 403  # anderer Namespace
    bad = [card(link={"label": "x", "url": "http://example.org"}),  # nur https
           card(unknown=1), {"v": 2, "title": "x"}, card(metrics=[{"label": "a", "value": "1"}] * 5),
           card(button={"label": "x", "action": "Nicht Erlaubt"})]
    for data in bad:
        assert put(client, token, "x", data=data).status_code == 422, data
    assert put(client, token, "x", type_="ui.unbekannt").status_code == 422
    assert put(client, token, "x", type_="ui.section").status_code == 422  # Abschnitt gehört an einen Termin
    big = {"text": "x" * 17000}
    r = put(client, token, "gross", type_="daten", data=big)
    assert (r.status_code, r.json()["code"]) == (422, "invalid_record")
    assert put(client, token, "klein", type_="daten", data={"a": 1}).status_code == 200
    private = one(owner, "SELECT id FROM event WHERE visibility = 'private' AND deleted_at IS NULL LIMIT 1").id
    r = put(client, token, "privat", "event", private, {"v": 1, "title": "x"}, type_="ui.section")
    assert (r.status_code, r.json()["code"]) == (422, "invalid_owner")
    assert put(client, token, "niemand", "member", uuid7(), card()).status_code == 422
    with owner.begin() as c:  # Grenze je Besitzer
        for i in range(MAX_PER_OWNER):
            c.execute(text("""INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, owner_id,
                                                            data)
                              VALUES (:id, :a, :ns, 'daten', :k, 'member', :m, '{}')"""),
                      {"id": uuid7(), "a": aid, "ns": NS, "k": f"voll-{i}", "m": PIA})
    r = put(client, token, "zuviel", "member", PIA, {"a": 1}, type_="daten")
    assert (r.status_code, r.json()["code"]) == (422, "too_many_records")
    with owner.begin() as c:
        c.execute(text("DELETE FROM extension_record WHERE namespace = :ns AND key LIKE 'voll-%'"), {"ns": NS})


def test_malformed_requests_are_problems(client):
    """Jeder Fehler hat `code`, einen Satz und die Stellen; nie die Liste von FastAPI oder Python-Text"""
    _, token = account(client, ["events:read", "notify:send", f"ext:write:{NS}"])
    path = f"/ext/{NS}/ui.card/form"

    def wrong(method: str, path: str, code: str, places: dict[str, str], lang: str = "de", **kw) -> str:
        r = client.request(method, f"/api/v1/integration{path}",
                           headers={"Authorization": f"Bearer {token}", "Accept-Language": lang,
                                    "Content-Type": "application/json"}, **kw)
        out = r.json()
        assert (r.status_code, out.get("code")) == (422, code), out
        assert r.headers["content-type"] == "application/problem+json"
        assert {i["path"]: i["message"] for i in out["issues"]} == places
        assert isinstance(out["detail"], str) and not any(c in out["detail"] for c in "[{'")
        return out["detail"]

    assert wrong("PUT", path, "invalid_input", {"/data": "Dieses Feld ist Pflicht"}, json={"owner_type": "club"}) \
        == "Eine Angabe fehlt oder passt nicht. Bitte prüfe die Eingaben."
    assert "Please" in wrong("PUT", path, "invalid_input", {"/data": "This field is required"}, "en",
                             json={"owner_type": "club"})
    wrong("PUT", path, "invalid_input", {"/owner_type": "Der Wert steht nicht zur Auswahl",
                                         "/fremd": "Dieses Feld gibt es nicht"},
          json={"owner_type": "verein", "data": {}, "fremd": 1})
    rule = "owner_id genau dann, wenn owner_type nicht club ist"
    assert wrong("PUT", path, "invalid_input", {"": rule}, json={"owner_type": "member", "data": {}}) == rule
    wrong("PUT", path, "invalid_input", {"": "Kein gültiges JSON"}, content=b"{")
    wrong("GET", f"/ext/{NS}?limit=x", "invalid_input", {"/limit": "Hier fehlt eine ganze Zahl"})
    wrong("GET", "/events?from=morgen", "invalid_input", {"/from": "Der Text hat nicht das verlangte Format"})
    wrong("POST", "/notify", "invalid_input", {"/title": "Dieses Feld ist Pflicht"}, json={"audience": "club"})

    block = "Der Baustein passt nicht zu seinem Schema"
    assert wrong("PUT", path, "invalid_record", {"/title": "Dieses Feld ist Pflicht"},
                 json={"owner_type": "club", "data": {"v": 1}}) == block
    bad = card(link={"label": "x", "url": "http://example.org"}, unknown=1, metrics=[{"label": "a"}])
    wrong("PUT", path, "invalid_record", {"/link": "nur https-Links", "/unknown": "Dieses Feld gibt es nicht",
                                          "/metrics/0/value": "Dieses Feld ist Pflicht"},
          json={"owner_type": "club", "data": bad})
    many = put(client, token, "form", data=card(**{f"x{i}": 1 for i in range(100)})).json()
    assert len(many["issues"]) == 20
    # was erst die Datenbank merkt
    r = put(client, token, "gross", type_="daten", data={"text": "x" * 17000})
    assert (r.status_code, r.json()["code"], r.json()["detail"]) == (422, "invalid_record", "Die Daten sind zu groß")
    for raw in (rb'"a\u0000b"', rb'"\ud800"', b"NaN"):
        r = client.put(f"/api/v1/integration/ext/{NS}/daten/zeichen",
                       headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                       content=b'{"owner_type": "club", "data": {"text": ' + raw + b"}}")
        assert (r.status_code, r.headers["content-type"]) == (422, "application/problem+json"), (raw, r.text)
        assert r.json()["code"] == "invalid_record"


def test_records_can_be_paged(client, owner):
    aid, token = account(client, [f"ext:write:{NS}"])
    # Umlaute, Emoji, Zeichen, die JSON maskiert, und die längsten Schlüssel
    keys = ["a", "ä", "Z", 'x"\\', "\U0001f3ca" * 100, "\x01" * 100, "k/1", "k 2"]
    rows = [(t, k) for t in ("daten", "notiz") for k in keys]
    with owner.begin() as c:
        c.execute(text("DELETE FROM extension_record WHERE namespace = :ns"), {"ns": NS})
        c.execute(text("UPDATE service_namespace SET account_id = :a WHERE namespace = :ns"), {"a": aid, "ns": NS})
        for t, k in rows:
            c.execute(text("""INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, data)
                              VALUES (:id, :a, :ns, :t, :k, 'club', '{}')"""),
                      {"id": uuid7(), "a": aid, "ns": NS, "t": t, "k": k})

    def page(**params) -> dict:
        r = api(client, token, "GET", f"/ext/{NS}", params=params)
        assert r.status_code == 200, r.text
        return r.json()

    def walk(**params) -> list[tuple[str, str]]:
        seen, cursor = [], None
        for _ in range(20):
            out = page(**params, **({"cursor": cursor} if cursor else {}))
            assert out["records"], "eine leere Seite am Ende hilft niemandem"
            seen += [(r["type"], r["key"]) for r in out["records"]]
            cursor = out["next_cursor"]
            if cursor is None:
                return seen
        raise AssertionError("hört nicht auf")

    full = page()
    assert full["next_cursor"] is None and len(full["records"]) == len(rows)
    order = [(r["type"], r["key"]) for r in full["records"]]
    assert sorted(order) == sorted(rows)
    short = page(limit=3)  # ohne `cursor` wie bisher, nur dass die Antwort sagt, dass etwas fehlt
    assert [(r["type"], r["key"]) for r in short["records"]] == order[:3] and short["next_cursor"]
    for size in (1, 3, len(rows) - 1, len(rows)):
        assert walk(limit=size) == order, size
    assert walk(limit=3, type="notiz") == [x for x in order if x[0] == "notiz"]
    for raw in ("abc", "W10", "bnVsbA", "WzEsMl0", "WyJhIiwiXHUwMDAwIl0", "WyJhIiwiXHVkODAwIl0", "W" * 999):
        r = api(client, token, "GET", f"/ext/{NS}", params={"cursor": raw})
        assert (r.status_code, r.json()["code"]) == (422, "invalid_cursor"), raw
    with owner.begin() as c:
        c.execute(text("DELETE FROM extension_record WHERE namespace = :ns"), {"ns": NS})


def test_rudel_restriction(client, owner):
    schwimmen, kasse = stable("rudel", "schwimmen"), stable("rudel", "kasse")
    _, token = account(client, [f"ext:write:{NS}", "events:read", "notify:send"], rudel_id=schwimmen)
    assert put(client, token, "r1", "rudel", schwimmen).status_code == 200
    assert put(client, token, "r2", "rudel", kasse).json()["code"] == "invalid_owner"
    assert put(client, token, "r3").json()["code"] == "invalid_owner"  # Verein
    occs = api(client, token, "GET", "/events", params={"from": STARTED.isoformat(),
                                                         "to": (STARTED + timedelta(days=60)).isoformat()}).json()
    with owner.connect() as c:
        for o in occs["occurrences"]:
            aud = c.execute(text("SELECT aud_club, aud_rudel FROM occurrence WHERE id = :o"), {"o": o["id"]}).one()
            assert aud.aud_club or str(schwimmen) in aud.aud_rudel
        club, own = (c.execute(text(f"""SELECT o.id, o.event_id FROM occurrence o JOIN event e ON e.id = o.event_id
                                        WHERE e.deleted_at IS NULL AND {w} LIMIT 1"""), {"r": str(schwimmen)}).one()
                     for w in ("o.aud_club AND e.aud_club",
                               "NOT o.aud_club AND o.aud_rudel @> jsonb_build_array(CAST(:r AS text))"))
    # lesen ja, beschriften nein: Das sähe der ganze Verein
    for kind, oid in (("occurrence", club.id), ("event", club.event_id)):
        assert put(client, token, "r4", kind, oid, type_="notiz").json()["code"] == "invalid_owner"
    assert put(client, token, "r5", "occurrence", own.id, type_="notiz").status_code == 200
    r = api(client, token, "POST", "/notify", json={"title": "x", "audience": "club"})
    assert r.status_code == 403


def test_events_and_members_read(client, owner):
    _, token = account(client, ["events:read", "members:read"])
    occs = api(client, token, "GET", "/events", params={"from": STARTED.isoformat(),
                                                         "to": (STARTED + timedelta(days=90)).isoformat()}).json()
    ids = [o["id"] for o in occs["occurrences"]]
    assert ids
    with owner.connect() as c:
        vis = {r.visibility for r in c.execute(text("""SELECT DISTINCT e.visibility FROM occurrence o JOIN event e
                                                         ON e.id = o.event_id WHERE o.id = ANY(:i)"""), {"i": ids})}
    assert "private" not in vis
    assert api(client, token, "GET", "/events", params={"from": "2026-01-01T00:00:00"}).status_code == 422
    members = api(client, token, "GET", "/members").json()["members"]
    by_id = {m["id"]: m for m in members}
    with owner.connect() as c:
        hidden = c.execute(text("""SELECT member_id, field FROM member_profile_field WHERE visibility <> 'members'
                                   LIMIT 20""")).all()
    for h in hidden:
        assert h.field not in by_id.get(str(h.member_id), {}).get("fields", {}), h


def test_records_reach_the_device(client):
    """Sync: eine Karte am Verein kommt bei Mitgliedern an, eine an einer Person nur bei ihr."""
    _, token = account(client, [f"ext:write:{NS}"])
    assert put(client, token, "sync-verein", data=card("Pytest-Sync")).status_code == 200
    assert put(client, token, "sync-pia", "member", PIA, card("Nur Pia")).status_code == 200
    want, pia_only = str(record_id(NS, "ui.card", "sync-verein")), str(record_id(NS, "ui.card", "sync-pia"))
    got = sync_until(POWERSYNC, token_for(MIA), lambda r, _: want in r["extension_record"])[0]["extension_record"]
    assert want in got and pia_only not in got
    _, data = sync_until(POWERSYNC, token_for(PIA), lambda r, _: pia_only in r["extension_record"])
    row = data["extension_record"][pia_only]
    assert json.loads(row["data"])["title"] == "Nur Pia" and "aud_members" not in row


def test_device_sees_the_account_name_and_follows_a_rename(client, owner):
    """Die App nennt die Herkunft mit dem Namen des Dienstkontos (Migration 0033), nicht dem Namespace. Umbenennen zieht
    nach; sonst kommt nichts vom Konto aufs Gerät."""
    name = f"Pytest Halle {TAG}"
    aid, token = account(client, [f"ext:write:{NS}"], name=name)
    assert put(client, token, "quelle", data=card("Pytest-Quelle")).status_code == 200
    rid = str(record_id(NS, "ui.card", "quelle"))
    _, data = sync_until(POWERSYNC, token_for(MIA), lambda r, _: rid in r["extension_record"])
    row = data["extension_record"][rid]
    assert row["source_name"] == name
    assert not {"account_id", "scopes", "rudel_id", "disabled_at", "created_by"} & row.keys()

    renamed = f"Pytest Hallenplan {TAG}"
    assert admin(client, "PATCH", f"/accounts/{aid}", json={"name": renamed}).status_code == 200
    assert one(owner, "SELECT source_name FROM extension_record WHERE id = :id", id=rid).source_name == renamed
    _, data = sync_until(POWERSYNC, token_for(MIA),
                         lambda _, d: d.get("extension_record", {}).get(rid, {}).get("source_name") == renamed)
    assert data["extension_record"][rid]["source_name"] == renamed

    # Konto gelöscht: der zuletzt bekannte Name bleibt an der Zeile
    assert admin(client, "DELETE", f"/accounts/{aid}").status_code == 200
    assert one(owner, "SELECT source_name FROM extension_record WHERE id = :id", id=rid).source_name == renamed


# ---------------------------------------------------------------- Benachrichtigungen


def test_notify_sends_bell_with_fixed_sender(client, owner):
    schwimmen = stable("rudel", "schwimmen")
    aid, token = account(client, ["notify:send"], name=f"Hallenwart {TAG}")
    r = api(client, token, "POST", "/notify", json={"title": "Halle 1 gesperrt", "body": "Wasserschaden (fiktiv)",
                                                    "audience": "rudel", "rudel_ids": [str(schwimmen)],
                                                    "url": "/groups"})
    assert r.status_code == 202, r.text
    wait_dispatched(owner, aid)
    with owner.connect() as c:
        rows = c.execute(text("""SELECT member_id, title FROM notification WHERE type = 'integration_notice'
                                 AND created_at >= :s"""), {"s": STARTED}).all()
        members = {r[0] for r in c.execute(text("SELECT member_id FROM rudel_membership WHERE rudel_id = :r"),
                                           {"r": schwimmen})}
    assert rows and {r.member_id for r in rows} <= members
    assert all(r.title == f"Integration Hallenwart {TAG}: Halle 1 gesperrt" for r in rows)
    assert api(client, token, "POST", "/notify", json={"title": "x", "audience": "rudel"}).status_code == 422
    assert api(client, token, "POST", "/notify", json={"title": "x", "audience": "club",
                                                       "url": "https://evil.example"}).status_code == 422
    assert "integration.notify" in {a.action for a in _audit(owner, aid)}


# ---------------------------------------------------------------- Webhooks


def test_url_rules():
    bad = ["http://example.org/hook", "https://example.org:8443/hook", "https://127.0.0.1/hook", "https://10.1.2.3/",
           "https://[::1]/", "https://localhost/", "https://user:pw@example.org/", "https://169.254.169.254/latest",
           "https://intranet/", "https://printer.local/", "https://100.64.0.1/", "ftp://example.org/"]
    for u in bad:
        assert webhooks.url_problem(u, frozenset()) is not None, u
    assert webhooks.url_problem("https://hooks.example.org/clubforge", frozenset()) is None
    for ip in ("127.0.0.1", "10.0.0.1", "192.168.1.1", "172.16.0.1", "::1", "fe80::1", "::ffff:127.0.0.1",
               "100.64.0.1", "224.0.0.1", "0.0.0.0"):
        assert not netguard.ip_allowed(ip), ip
    assert netguard.ip_allowed("93.184.216.34")


def test_guarded_backend_blocks_private_resolution():
    """Auch ein öffentlich aussehender Name, der auf eine private Adresse zeigt, kommt nicht durch (DNS-Rebinding)."""
    backend = netguard.GuardedBackend(frozenset())
    with pytest.raises(webhooks.Blocked):
        backend.connect_tcp("localhost", 443, timeout=2)


def test_admin_rejects_private_webhook_urls(client):
    aid, _ = account(client, ["events:read"])
    r = admin(client, "POST", f"/accounts/{aid}/webhooks",
              json={"url": "https://127.0.0.1/hook", "event_types": ["EventCreated"]})
    assert (r.status_code, r.json()["code"]) == (422, "invalid_url")
    r = admin(client, "POST", f"/accounts/{aid}/webhooks",
              json={"url": "https://hooks.example.org/x", "event_types": ["NewsPublished"]})
    assert (r.status_code, r.json()["code"]) == (422, "missing_scope")
    r = admin(client, "POST", f"/accounts/{aid}/webhooks",
              json={"url": "https://hooks.example.org/x", "event_types": ["Erfunden"]})
    assert r.status_code == 422
    r = admin(client, "POST", f"/accounts/{aid}/webhooks",
              json={"url": "https://hooks.example.org/x", "event_types": ["EventCreated"]})
    assert r.status_code == 201 and r.json()["secret"].startswith("whsec_")
    assert "secret" not in json.dumps(admin(client, "GET", "").json()).replace('"secret_', "")


@pytest.fixture(scope="module")
def receiver():
    r = Receiver()
    yield r
    r.server.shutdown()


def subscription(owner, client, receiver, status: int, types: list[str], scopes: list[str],
                 rudel_id: UUID | None = None, account_id: UUID | None = None) -> tuple[UUID, UUID, str]:
    """Abo direkt in der Datenbank: die Verwaltung lässt den Empfänger im Testnetz (http, 127.0.0.1) nicht zu."""
    aid = account_id or account(client, scopes, rudel_id=rudel_id)[0]
    secret, sid = f"whsec_{uuid7()}", uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                          VALUES (:id, :a, :u, :s, :t)"""),
                  {"id": sid, "a": aid, "u": f"http://127.0.0.1:{receiver.port}/s/{status}/{sid}",
                   "s": webhooks.encrypt(secret), "t": types})
    return aid, sid, secret


def fake_event(type_: str, aggregate_id: UUID, payload: dict) -> SimpleNamespace:
    return SimpleNamespace(id=uuid7(), type=type_, aggregate_type="x", aggregate_id=aggregate_id, actor_id=None,
                           payload=payload, occurred_at=datetime.now(UTC))


def stored_event(owner, type_: str, aggregate_id: UUID, payload: dict) -> SimpleNamespace:
    """Wie `fake_event`, aber in der Tabelle, weil Zustellungen an Plugins vor dem Senden neu gebaut werden. `txid` 0:
    Der laufende Worker hält es für längst verarbeitet."""
    ev = fake_event(type_, aggregate_id, payload)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO domain_event (id, txid, type, aggregate_type, aggregate_id, payload, occurred_at)
                          VALUES (:i, '0'::xid8, :t, 'x', :a, CAST(:p AS jsonb), :o)"""),
                  {"i": ev.id, "t": type_, "a": aggregate_id, "p": json.dumps(payload), "o": ev.occurred_at})
    return ev


def enqueue(owner, ev) -> None:
    with owner.begin() as c:
        webhooks.consume(c, ev)
        # nicht vom Worker zustellen lassen
        c.execute(text("UPDATE webhook_delivery SET not_before = now() + interval '1 hour' WHERE event_id = :e"),
                  {"e": ev.id})


def deliveries(owner, sid: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT * FROM webhook_delivery WHERE subscription_id = :s ORDER BY created_at"),
                         {"s": sid}).all()


def go(receiver, *ids: UUID, now: datetime = LATER) -> int:
    return webhooks.deliver_due(now, only=list(ids), extra_hosts=frozenset({f"127.0.0.1:{receiver.port}"}))


def test_changes_from_cursor_to_cursor(client, owner):
    """Dieselben Meldungen wie Webhooks, ohne stille Lücken. Der Verteiler läuft hier im Test in eigener Transaktion;
    `event_id` ist eindeutig je Konto, der Worker des Stacks stört also nicht."""
    aid, token = account(client, ["events:read"])

    def get(cursor: str | None = None, **more):
        return api(client, token, "GET", "/changes", params={**more, **({"cursor": cursor} if cursor else {})})

    def feed(type_: str, aggregate: UUID, payload: dict) -> UUID:
        ev = fake_event(type_, aggregate, payload)
        with owner.begin() as c:
            webhooks.consume(c, ev)
        return ev.id

    def mine(page: dict, *ids: UUID) -> list[str]:  # anderes am Verein geschieht daneben
        return [x["id"] for x in page["changes"] if x["id"] in {str(i) for i in ids}]

    with owner.connect() as c:
        occ = {v: c.execute(text("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                                    WHERE e.visibility = :v AND e.deleted_at IS NULL LIMIT 1"""), {"v": v}).scalar_one()
               for v in ("club", "private")}
    going = {"member_id": str(MIA), "status": "going", "guests": 0, "comment": "privat"}
    early = feed("CommitmentChanged", occ["club"], going)  # vor dem ersten Abruf: wird nicht mitgeschrieben
    first = get().json()
    assert first["changes"] == [] and first["more"] is False
    cur = first["next_cursor"]
    ids = [feed("CommitmentChanged", occ["club"], going) for _ in range(3)]
    hidden = [feed("CommitmentChanged", occ["private"], going),
              feed("RudelMemberJoined", stable("rudel", "schwimmen"), {"member_id": str(MIA)})]  # ohne members:read
    page = get(cur, limit=500).json()
    assert mine(page, *ids, *hidden, early) == [str(i) for i in ids]
    assert "privat" not in json.dumps(page)
    assert get(cur, limit=500).json()["changes"][:len(page["changes"])] == page["changes"]  # Wiederholen schadet nicht
    got, c1, more = [], cur, True
    while more:
        p = get(c1, limit=1).json()
        assert len(p["changes"]) <= 1
        got, c1, more = got + mine(p, *ids), p["next_cursor"], p["more"]
    assert got == [str(i) for i in ids]
    assert mine(get(c1).json(), *ids) == []

    # Recht entzogen: nichts mehr davon, der Cursor geht trotzdem weiter
    with owner.begin() as c:
        c.execute(text("UPDATE service_account SET scopes = '{members:read}' WHERE id = :a"), {"a": aid})
    assert get(cur, limit=500).json()["changes"] == []
    assert int(get(cur, limit=500).json()["next_cursor"][1:]) >= int(c1[1:])

    def expired(cursor: str) -> bool:
        r = get(cursor)
        return (r.status_code, r.json().get("code")) == (410, "cursor_expired")

    assert expired("c999999999999") and get("quatsch").status_code == 422
    with owner.begin() as c:  # anderer Zuschnitt: von vorn
        c.execute(text("UPDATE service_account SET rudel_id = :r, scopes = '{events:read}' WHERE id = :a"),
                  {"a": aid, "r": stable("rudel", "schwimmen")})
    assert expired(cur) and expired(c1)
    cur = get().json()["next_cursor"]
    assert get(cur).status_code == 200
    with owner.begin() as c:  # 31 Tage alt: weg, und wer davor stehen blieb, erfährt es
        c.execute(text("""INSERT INTO service_change (account_id, event_id, event_type, payload, created_at)
                          VALUES (:a, :e, 'CommitmentChanged', '{}', now() - interval '31 days')"""),
                  {"a": aid, "e": uuid7()})
        webhooks.housekeeping(c, datetime.now(UTC))
    assert expired(cur)
    cur = get().json()["next_cursor"]
    with owner.begin() as c:  # lange nicht abgerufen: Es wird nicht weiter mitgeschrieben
        c.execute(text("UPDATE service_account SET changes_at = now() - interval '31 days' WHERE id = :a"), {"a": aid})
        webhooks.housekeeping(c, datetime.now(UTC))
    assert expired(cur)
    lost = feed("CommitmentChanged", occ["club"], going)
    with owner.connect() as c:
        assert not c.execute(text("SELECT 1 FROM service_change WHERE event_id = :e"), {"e": lost}).first()


def test_webhook_test_and_retry(client, owner, receiver):
    aid, sid, _ = subscription(owner, client, receiver, 200, ["CommitmentChanged"], ["events:read"])

    def hold(did: UUID) -> None:
        """Dem Worker des Stacks wegnehmen; kam er zuvor, scheiterte er am Ziel im Testnetz"""
        with owner.begin() as c:
            c.execute(text("""UPDATE webhook_delivery SET not_before = now() + interval '1 hour', status = 'pending',
                                reason = NULL, attempts = 0 WHERE id = :d"""), {"d": did})

    with owner.begin() as c:
        c.execute(text("UPDATE webhook_subscription SET disabled_at = now() WHERE id = :s"), {"s": sid})
    assert admin(client, "POST", f"/webhooks/{sid}/test").json()["code"] == "webhook_disabled"
    with owner.begin() as c:
        c.execute(text("UPDATE webhook_subscription SET disabled_at = NULL WHERE id = :s"), {"s": sid})
        occ = c.execute(text("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                                WHERE e.visibility = 'club' AND e.deleted_at IS NULL LIMIT 1""")).scalar_one()
    assert admin(client, "POST", f"/webhooks/{sid}/test", MIA).status_code == 403
    ev = stored_event(owner, "CommitmentChanged", occ, {"member_id": str(MIA), "status": "going", "guests": 0})
    enqueue(owner, ev)
    d = deliveries(owner, sid)[0]
    again = f"/deliveries/{d.id}/retry"
    assert admin(client, "POST", again).json()["code"] == "delivery_pending"
    go(receiver, d.id)
    assert deliveries(owner, sid)[0].status == "sent"
    assert admin(client, "POST", again, MIA).status_code == 403
    assert admin(client, "POST", again).status_code == 202
    hold(d.id)
    go(receiver, d.id)
    row = deliveries(owner, sid)[0]
    assert (row.id, row.status, row.attempts, row.again) == (d.id, "sent", 1, True)
    with owner.begin() as c:  # inzwischen darf das Konto den Termin nicht mehr sehen: das Ereignis ist weg
        c.execute(text("DELETE FROM domain_event WHERE id = :e"), {"e": ev.id})
    assert admin(client, "POST", again).status_code == 202
    hold(d.id)
    go(receiver, d.id)
    row = deliveries(owner, sid)[0]
    assert (row.status, row.reason) == ("cancelled", "no_longer_allowed")
    assert admin(client, "POST", f"/deliveries/{uuid7()}/retry").status_code == 404
    # Die Probe trägt keine Daten und braucht kein Recht
    with owner.begin() as c:
        c.execute(text("UPDATE service_account SET scopes = '{}' WHERE id = :a"), {"a": aid})
    did = UUID(admin(client, "POST", f"/webhooks/{sid}/test").json()["delivery_id"])
    hold(did)
    go(receiver, did)
    probe = next(x for x in deliveries(owner, sid) if x.id == did)
    assert probe.status == "sent" and probe.payload["type"] == "WebhookTest" and probe.payload["data"] == {}


def test_catalog_filters_and_signs(client, owner, receiver):
    aid, sid, secret = subscription(owner, client, receiver, 200, ["CommitmentChanged", "EventDeleted"],
                                    ["events:read"])
    with owner.connect() as c:
        club = c.execute(text("""SELECT o.id, o.event_id FROM occurrence o JOIN event e ON e.id = o.event_id
                                 WHERE e.visibility = 'club' AND e.deleted_at IS NULL LIMIT 1""")).one()
        private = c.execute(text("""SELECT o.id, o.event_id FROM occurrence o JOIN event e ON e.id = o.event_id
                                    WHERE e.visibility = 'private' AND e.deleted_at IS NULL LIMIT 1""")).one()
    ok_ev = fake_event("CommitmentChanged", club.id, {"member_id": str(MIA), "status": "going", "guests": 1,
                                                      "comment": "privat"})
    enqueue(owner, ok_ev)
    enqueue(owner, fake_event("CommitmentChanged", private.id, {"member_id": str(MIA), "status": "going"}))
    enqueue(owner, fake_event("NewsPublished", uuid7(), {}))  # nicht abonniert
    rows = deliveries(owner, sid)
    assert len(rows) == 1
    enqueue(owner, ok_ev)  # Wiederholung: keine Dublette
    assert len(deliveries(owner, sid)) == 1
    data = rows[0].payload["data"]
    assert data == {"occurrence_id": str(club.id), "event_id": str(club.event_id), "member_id": str(MIA),
                    "status": "going", "previous": None, "guests": 1}
    assert go(receiver, rows[0].id) == 1
    assert deliveries(owner, sid)[0].status == "sent", deliveries(owner, sid)[0].last_error
    path, headers, body = next(g for g in receiver.got if g[0].endswith(str(sid)))
    assert headers["x-clubforge-event"] == "CommitmentChanged" and headers["x-clubforge-delivery"] == str(rows[0].id)
    assert webhooks.verify(secret, headers["x-clubforge-signature"], body)
    assert not webhooks.verify(secret, headers["x-clubforge-signature"], body.replace(b"going", b"declined"))
    assert not webhooks.verify("whsec_falsch", headers["x-clubforge-signature"], body)
    assert not webhooks.verify(secret, headers["x-clubforge-signature"], body, now=int(time.time()) + 3600)
    assert json.loads(body)["data"]["status"] == "going"


def test_expired_lease_is_taken_over(client, owner, receiver, monkeypatch):
    """Ein hängender Versuch gibt den Auftrag nach dem Lease frei. Sein später Fehler ändert das Ergebnis nicht mehr."""
    _, sid, _ = subscription(owner, client, receiver, 500, ["EventDeleted"], ["events:read"])
    ev_id = one(owner, "SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1").id
    enqueue(owner, fake_event("EventDeleted", ev_id, {}))
    did, sign = deliveries(owner, sid)[0].id, webhooks.sign

    def hang(*args):
        monkeypatch.setattr(webhooks, "sign", sign)
        assert go(receiver, did) == 0  # noch beansprucht
        with owner.begin() as c:
            c.execute(text("UPDATE webhook_subscription SET url = replace(url, '/s/500/', '/s/200/') WHERE id = :s"),
                      {"s": sid})
        assert go(receiver, did, now=LATER + webhooks.LEASE + timedelta(seconds=1)) == 1
        return sign(*args)

    monkeypatch.setattr(webhooks, "sign", hang)
    assert go(receiver, did) == 1
    d = deliveries(owner, sid)[0]
    assert (d.status, d.attempts, d.last_status) == ("sent", 2, 200)
    assert one(owner, "SELECT failures FROM webhook_subscription WHERE id = :s", s=sid).failures == 0


def test_retry_backoff_redirect_and_disable(client, owner, receiver):
    _, sid, _ = subscription(owner, client, receiver, 500, ["EventDeleted"], ["events:read"])
    with owner.connect() as c:
        ev_id = c.execute(text("SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1")) \
            .scalar()
    enqueue(owner, fake_event("EventDeleted", ev_id, {}))
    d = deliveries(owner, sid)[0]
    go(receiver, d.id)
    d = deliveries(owner, sid)[0]
    assert (d.status, d.attempts, d.last_status) == ("pending", 1, 500)
    assert d.not_before > LATER + timedelta(seconds=50)
    with owner.begin() as c:  # letzter Versuch
        c.execute(text("""UPDATE webhook_delivery SET attempts = :n, not_before = now() + interval '1 hour'
                          WHERE id = :d"""),
                  {"n": webhooks.MAX_ATTEMPTS - 1, "d": d.id})
    go(receiver, d.id)
    d = deliveries(owner, sid)[0]
    assert (d.status, d.reason) == ("failed", "max_attempts")
    # Weiterleitung gilt als Fehler; nach DISABLE_AFTER Fehlversuchen in Folge ist das Abo aus
    _, sid2, _ = subscription(owner, client, receiver, 302, ["EventDeleted"], ["events:read"])
    with owner.begin() as c:
        c.execute(text("UPDATE webhook_subscription SET failures = :n WHERE id = :s"),
                  {"n": webhooks.DISABLE_AFTER - 1, "s": sid2})
    enqueue(owner, fake_event("EventDeleted", ev_id, {}))
    d2 = deliveries(owner, sid2)[0]
    go(receiver, d2.id)
    d2 = deliveries(owner, sid2)[0]
    assert d2.last_error == "Weiterleitung nicht erlaubt"
    sub = one(owner, "SELECT disabled_at, disabled_reason FROM webhook_subscription WHERE id = :s", s=sid2)
    assert sub.disabled_at is not None and "Fehlversuche" in sub.disabled_reason
    enqueue(owner, fake_event("EventDeleted", ev_id, {}))  # abgeschaltet: keine neuen Aufträge
    assert len(deliveries(owner, sid2)) == 1
    log = admin(client, "GET", "/deliveries").json()["deliveries"]
    assert any(x["id"] == str(d2.id) and x["last_error"] == "Weiterleitung nicht erlaubt" for x in log)


def test_occurred_at_survives_delay_and_retry(client, owner, receiver):
    """`occurred_at` nennt das Ereignis, `created_at` die Zustellung, auch wenn der Worker Stunden später dran ist"""
    _, sid, _ = subscription(owner, client, receiver, 500, ["EventDeleted"], ["events:read"])
    with owner.connect() as c:
        event = c.execute(text("SELECT id FROM event WHERE visibility = 'club' LIMIT 1")).scalar()
    ev = fake_event("EventDeleted", event, {})
    ev.occurred_at = datetime(2026, 10, 15, 9, 0, 0, 123987, tzinfo=UTC)
    enqueue(owner, ev)
    (d,) = deliveries(owner, sid)
    for i in range(2):
        assert go(receiver, d.id, now=LATER + timedelta(days=i)) == 1
    first, second = (json.loads(g[2]) for g in receiver.got if json.loads(g[2])["delivery_id"] == str(d.id))
    assert first == second and first["occurred_at"] == "2026-10-15T09:00:00.123+00:00"
    assert datetime.fromisoformat(first["created_at"]) == d.created_at


def test_worker_hands_occurred_at_to_the_consumer(owner):
    seen = []
    with owner.begin() as c:
        c.execute(text("DELETE FROM event_consumer_offset WHERE consumer = 'pytest_occurred'"))
    try:
        worker._dispatch("pytest_occurred", lambda c, e: None)  # Startwert „ab jetzt“
        with owner.begin() as c:
            i, at = c.execute(text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, payload)
                                      VALUES (:i, 'PytestOccurred', 'x', :i, '{}') RETURNING id, occurred_at"""),
                              {"i": uuid7()}).one()
        for _ in range(50):
            worker._dispatch("pytest_occurred", lambda c, e: seen.append(e))
            if any(e.id == i for e in seen):
                break
            time.sleep(0.2)
        assert [e.occurred_at for e in seen if e.id == i] == [at]
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM event_consumer_offset WHERE consumer = 'pytest_occurred'"))
            c.execute(text("DELETE FROM domain_event WHERE type = 'PytestOccurred'"))


def test_rudel_restricted_account_gets_only_its_events(client, owner, receiver):
    schwimmen = stable("rudel", "schwimmen")
    _, sid, _ = subscription(owner, client, receiver, 200, ["EventCreated", "RudelMemberJoined"], ["events:read",
                                                                                                  "members:read"],
                             rudel_id=schwimmen)
    with owner.connect() as c:
        own = c.execute(text("""SELECT e.id FROM event e JOIN event_rudel er ON er.event_id = e.id
                                WHERE er.rudel_id = :r AND e.visibility = 'rudel' LIMIT 1"""),
                        {"r": schwimmen}).scalar()
        other = c.execute(text("""SELECT e.id FROM event e WHERE e.visibility = 'rudel' AND NOT EXISTS (
                                    SELECT 1 FROM event_rudel er WHERE er.event_id = e.id AND er.rudel_id = :r)
                                  LIMIT 1"""), {"r": schwimmen}).scalar()
    enqueue(owner, fake_event("EventCreated", own, {}))
    enqueue(owner, fake_event("EventCreated", other, {}))
    enqueue(owner, fake_event("RudelMemberJoined", stable("rudel", "kasse"), {"member_id": str(MIA)}))
    assert [d.payload["data"].get("event_id") for d in deliveries(owner, sid)] == [str(own)]


def wait_webhooks_consumed(owner, aggregate: UUID, timeout: float = 15.0) -> None:
    """Wartet, bis der laufende Worker die Ereignisse auch für Webhooks verarbeitet hat."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        with owner.connect() as c:
            behind = c.execute(text("""SELECT count(*) FROM domain_event e WHERE e.aggregate_id = :a AND e.seq >
                                       coalesce((SELECT last_seq FROM event_consumer_offset
                                                 WHERE consumer = 'webhooks'), 0)"""), {"a": aggregate}).scalar_one()
        if not behind:
            return
        time.sleep(0.2)
    raise AssertionError("Worker hat die Ereignisse nicht rechtzeitig verarbeitet")


def test_ext_action_reaches_only_the_owning_account(client, owner, receiver):
    aid, token = account(client, [f"ext:write:{NS}"])
    assert put(client, token, "knopf", data=card("Knopf", button={"label": "Ich komme", "action": "join"})) \
        .status_code == 200
    rec = record_id(NS, "ui.card", "knopf")
    cmd = lambda who, action, rid=rec: client.post(  # noqa: E731
        "/api/v1/commands/ext.action", json={"record_id": str(rid), "action": action},
        headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(uuid7())})
    assert cmd(MIA, "leave").status_code == 422
    assert cmd(MIA, "join", uuid7()).status_code == 404
    assert cmd(PIA, "join", record_id(NS, "ui.card", "mia")).status_code == 404  # Karte nur für Mia
    # offline gesammelt und später gesendet: derselbe Idempotency-Key zählt nur einmal
    key = str(uuid7())
    for _ in range(2):
        r = client.post("/api/v1/commands/ext.action", json={"record_id": str(rec), "action": "join"},
                        headers={"Authorization": f"Bearer {token_for(MIA)}", "Idempotency-Key": key})
        assert r.status_code == 202, r.text
    assert one(owner, "SELECT count(*) AS n FROM domain_event WHERE type = 'ExtensionAction' AND aggregate_id = :r",
               r=rec).n == 1
    # Abos erst danach: der laufende Worker soll das echte Ereignis nicht an den Testempfänger schicken
    wait_webhooks_consumed(owner, rec)
    _, sid, secret = subscription(owner, client, receiver, 200, ["ExtensionAction"], [], account_id=aid)
    _, other_sid, _ = subscription(owner, client, receiver, 200, ["ExtensionAction"], [])
    with owner.connect() as c:
        ev = c.execute(text("""SELECT id, type, aggregate_type, aggregate_id, actor_id, payload, occurred_at
                             FROM domain_event
                               WHERE type = 'ExtensionAction' AND aggregate_id = :r ORDER BY seq DESC LIMIT 1"""),
                       {"r": rec}).one()
    assert ev.payload["member_id"] == str(MIA) and ev.payload["account_id"] == str(aid)
    assert ev.payload["action"] == "join" and ev.payload["namespace"] == NS
    enqueue(owner, ev)
    d = deliveries(owner, sid)
    assert len(d) == 1 and d[0].payload["data"]["action"] == "join"
    assert d[0].payload["data"]["member_id"] == str(MIA) and "person" not in d[0].payload["data"]
    assert not deliveries(owner, other_sid)
    go(receiver, d[0].id)
    assert deliveries(owner, sid)[0].status == "sent", deliveries(owner, sid)[0].last_error
    _, headers, body = next(g for g in receiver.got if g[0].endswith(str(sid)))
    assert webhooks.verify(secret, headers["x-clubforge-signature"], body)


# ---------------------------------------------------------------- Nacharbeiten aus dem Review

KASSE = stable("rudel", "kasse")  # privates Rudel im Seed („Orga Kasse“)
SCHWIMMEN = stable("rudel", "schwimmen")


def club_event(owner) -> UUID:
    with owner.connect() as c:
        return c.execute(text("SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1")).scalar()


def _kasse_event(owner) -> SimpleNamespace:
    with owner.connect() as c:
        return c.execute(text("""SELECT o.id, o.event_id FROM occurrence o JOIN event e ON e.id = o.event_id
                                 JOIN event_rudel er ON er.event_id = o.event_id
                                 WHERE er.rudel_id = :r AND e.deleted_at IS NULL AND o.start_at > now()
                                 ORDER BY o.start_at LIMIT 1"""), {"r": KASSE}).one()


def test_private_rudel_stay_invisible(client, owner, receiver):
    """M1: Dienstkonten sehen keine privaten Rudel (SPEC.md § 4.1 Regel 2), auch ohne Rudel-Beschränkung."""
    kasse = _kasse_event(owner)
    _, token = account(client, ["events:read", f"ext:write:{NS}"])
    occs = api(client, token, "GET", "/events", params={"from": STARTED.isoformat(),
                                                         "to": (STARTED + timedelta(days=120)).isoformat()}).json()
    assert str(kasse.id) not in {o["id"] for o in occs["occurrences"]}
    assert all(str(KASSE) not in o["rudel_ids"] for o in occs["occurrences"])
    # keine Bausteine an das private Rudel oder seine Termine
    assert put(client, token, "kasse", "rudel", KASSE).json()["code"] == "invalid_owner"
    assert put(client, token, "kasse-termin", "event", kasse.event_id, card(),
               type_="ui.section").json()["code"] == "invalid_owner"
    # Webhooks zu Terminen und Zusagen des privaten Rudels gehen nicht hinaus
    _, sid, _ = subscription(owner, client, receiver, 200, ["EventUpdated", "CommitmentChanged"], ["events:read"])
    enqueue(owner, fake_event("EventUpdated", kasse.event_id, {}))
    enqueue(owner, fake_event("CommitmentChanged", kasse.id, {"member_id": str(PIA), "status": "going"}))
    assert deliveries(owner, sid) == []
    # Beschränkung auf ein privates Rudel lehnt die Verwaltung ab
    r = admin(client, "POST", "/accounts", json={"name": f"Pytest {uuid7()}", "scopes": [], "rudel_id": str(KASSE)})
    assert (r.status_code, r.json()["code"]) == (422, "invalid_rudel")
    aid, _ = account(client, ["members:read"])
    r = admin(client, "PATCH", f"/accounts/{aid}", json={"rudel_id": str(KASSE)})
    assert (r.status_code, r.json()["code"]) == (422, "invalid_rudel")


def test_rudel_turned_private_closes_the_restricted_account(client, owner, receiver):
    """M1: Wird das Rudel eines beschränkten Kontos nachträglich privat, sieht das Konto seine Mitglieder und Beitritte
    nicht mehr (hier: Beschränkung direkt in der Datenbank auf das private Rudel gesetzt)."""
    aid, sid, _ = subscription(owner, client, receiver, 200, ["RudelMemberJoined"], ["members:read"],
                               rudel_id=SCHWIMMEN)
    t = admin(client, "POST", f"/accounts/{aid}/tokens", json={"days": 1}).json()["token"]
    assert api(client, t, "GET", "/members").json()["members"]
    with owner.begin() as c:
        c.execute(text("UPDATE service_account SET rudel_id = :r WHERE id = :a"), {"r": KASSE, "a": aid})
    assert api(client, t, "GET", "/members").json()["members"] == []
    enqueue(owner, fake_event("RudelMemberJoined", KASSE, {"member_id": str(PIA)}))
    assert deliveries(owner, sid) == []


def test_single_occurrence_like_the_list(client, owner):
    _, token = account(client, ["events:read"])
    span = {"from": STARTED.isoformat(), "to": (STARTED + timedelta(days=90)).isoformat()}
    for o in api(client, token, "GET", "/events", params=span).json()["occurrences"][:5]:
        assert api(client, token, "GET", f"/occurrences/{o['id']}").json() == o
    private = one(owner, """SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                            WHERE e.visibility = 'private' LIMIT 1""")[0]
    for oid in (private, uuid7()):
        assert api(client, token, "GET", f"/occurrences/{oid}").status_code == 404
    assert api(client, account(client, [])[1], "GET", f"/occurrences/{private}").status_code == 403


def test_group_members_only_of_open_groups(client, owner):
    _, token = account(client, ["groups:read", "members:read"])
    groups = {g["id"] for g in api(client, token, "GET", "/groups").json()["groups"]}
    with owner.connect() as c:
        rows = c.execute(text("""SELECT r.id, r.visibility = 'private' AS private,
                                   array(SELECT rm.member_id FROM rudel_membership rm JOIN sync_member_public p
                                           ON p.id = rm.member_id JOIN member m ON m.id = p.id
                                         WHERE rm.rudel_id = r.id AND m.app_blocked_at IS NULL) AS people
                                 FROM rudel r WHERE r.archived_at IS NULL""")).all()
    assert {r.private for r in rows} == {True, False}
    for r in rows:
        got = api(client, token, "GET", f"/groups/{r.id}/members")
        assert (str(r.id) in groups) is not r.private
        assert got.status_code == (404 if r.private else 200)
        if not r.private:
            assert set(got.json()["member_ids"]) == {str(m) for m in r.people}
    open_, other = [r.id for r in rows if not r.private][:2]
    _, bound = account(client, ["groups:read", "members:read"], rudel_id=open_)
    assert api(client, bound, "GET", f"/groups/{open_}/members").status_code == 200
    assert api(client, bound, "GET", f"/groups/{other}/members").status_code == 404
    for scopes in (["groups:read"], ["members:read"]):
        assert api(client, account(client, scopes)[1], "GET", f"/groups/{open_}/members").status_code == 403


def test_news_with_text(client, owner):
    open_, private = (one(owner, """SELECT id FROM rudel WHERE archived_at IS NULL AND (visibility = 'private') = :p
                                    LIMIT 1""", p=p)[0] for p in (False, True))
    posts = {k: uuid7() for k in ("club", "open", "private", "both", "draft")}
    with owner.begin() as c:
        for n, (k, i) in enumerate(posts.items()):
            at = None if k == "draft" else datetime.now(UTC) + timedelta(seconds=n)
            c.execute(text("""INSERT INTO news_post (id, title, body, audience, author_id, published, published_at)
                              VALUES (:i, :t, 'Text', :a, :m, :p, :at)"""),
                      {"i": i, "t": f"Pytest {k}", "a": "club" if k in ("club", "draft") else "rudel", "m": ADA,
                       "p": at is not None, "at": at})
            for r in {"open": [open_], "private": [private], "both": [open_, private]}.get(k, []):
                c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:i, :n, :r)"),
                          {"i": uuid7(), "n": i, "r": r})
    try:
        _, token = account(client, ["news:read:text"])
        page = api(client, token, "GET", "/news", params={"limit": 2}).json()
        rest = api(client, token, "GET", "/news", params={"limit": 100, "cursor": page["next_cursor"]}).json()
        seen = {n["id"]: n for n in page["news"] + rest["news"]}
        mine = {k for k, i in posts.items() if str(i) in seen}
        assert mine == {"club", "open", "both"} and [n["id"] for n in page["news"]] == [str(posts["both"]),
                                                                                         str(posts["open"])]
        assert seen[str(posts["both"])]["rudel_ids"] == [str(open_)], "die private Gruppe bleibt ungenannt"
        assert str(ADA) not in str(seen[str(posts["club"])])
        assert api(client, account(client, ["news:read"])[1], "GET", "/news").status_code == 403
        assert api(client, token, "GET", "/news", params={"cursor": "quatsch"}).status_code == 422
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM news_post WHERE id = ANY(:i)"), {"i": list(posts.values())})


def test_members_read_skips_app_blocked(client, owner):
    _, token = account(client, ["members:read"])
    assert str(PIA) in {m["id"] for m in api(client, token, "GET", "/members").json()["members"]}
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_blocked_at = now() WHERE id = :m"), {"m": PIA})
    try:
        assert str(PIA) not in {m["id"] for m in api(client, token, "GET", "/members").json()["members"]}
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL WHERE id = :m"), {"m": PIA})


def test_commitment_webhook_without_person_when_list_is_restricted(client, owner, receiver):
    """M2: Ist die Teilnehmerliste nur für Verantwortliche, geht nur die Zählung hinaus, keine Person."""
    _, sid, _ = subscription(owner, client, receiver, 200, ["CommitmentChanged"], ["events:read"])
    with owner.connect() as c:
        occ = c.execute(text("""SELECT o.id, o.event_id FROM occurrence o JOIN event e ON e.id = o.event_id
                                WHERE e.visibility = 'club' AND e.deleted_at IS NULL AND o.start_at > now()
                                ORDER BY o.start_at LIMIT 1""")).one()
    with owner.begin() as c:
        c.execute(text("UPDATE event SET participants_visibility = 'responsible' WHERE id = :e"), {"e": occ.event_id})
    try:
        enqueue(owner, fake_event("CommitmentChanged", occ.id, {"member_id": str(MIA), "status": "going",
                                                                "previous": "maybe", "guests": 1}))
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET participants_visibility = 'all' WHERE id = :e"), {"e": occ.event_id})
    data = deliveries(owner, sid)[0].payload["data"]
    assert "member_id" not in data and "status" not in data and str(MIA) not in json.dumps(data)
    assert data["occurrence_id"] == str(occ.id) and set(data["counts"]) == {"going", "maybe", "waitlist", "guests"}


def _notify(client, token: str, title: str, body: str = "fiktiv", audience: str = "rudel"):
    payload = {"title": title, "body": body, "audience": audience}
    if audience == "rudel":
        payload["rudel_ids"] = [str(SCHWIMMEN)]
    return api(client, token, "POST", "/notify", json=payload)


def test_notify_quota_duplicates_and_race(client, owner):
    """M3: höchstens 6 je Stunde (auch bei gleichzeitigen Anfragen), Dubletten mit 200 quittiert."""
    from concurrent.futures import ThreadPoolExecutor

    aid, token = account(client, ["notify:send"])
    with ThreadPoolExecutor(8) as pool:
        codes = sorted(pool.map(lambda i: _notify(client, token, f"Pytest-Kontingent {i}").status_code, range(8)))
    assert codes == [202] * 6 + [429] * 2
    r = _notify(client, token, "Pytest-Kontingent 9")
    assert (r.status_code, r.json()["code"]) == (429, "notify_limit") and r.headers.get("retry-after")
    first = one(owner, """SELECT after FROM audit_log WHERE action = 'integration.notify' AND target_id = :a
                          ORDER BY at LIMIT 1""", a=aid).after
    again = _notify(client, token, first["title"])
    assert again.status_code == 200 and again.json() == {"id": first["notice_id"], "duplicate": True}
    assert one(owner, "SELECT count(*) AS n FROM audit_log WHERE action = 'integration.notify' AND target_id = :a",
               a=aid).n == 6


def test_notify_club_audience_twice_a_day(client, owner):
    """M3: an den ganzen Verein höchstens 2 am Tag (frühere Sendungen hier direkt im Audit-Log, ohne Glocke an alle)."""
    aid, token = account(client, ["notify:send"])
    with owner.begin() as c:
        for i in range(2):
            c.execute(text("""INSERT INTO audit_log (id, at, action, target_type, target_id, after)
                              VALUES (:id, now() - interval '5 hours', 'integration.notify', 'service_account', :a,
                                      CAST(:af AS jsonb))"""),
                      {"id": uuid7(), "a": aid, "af": json.dumps({"title": f"früher {i}", "audience": "club"})})
    r = _notify(client, token, "Pytest an alle", audience="club")
    assert (r.status_code, r.json()["code"]) == (429, "notify_limit")
    assert _notify(client, token, "Pytest an das Rudel").status_code == 202  # Rudel zählt nur gegen die 6 je Stunde


def test_notify_url_only_inside_the_app(client):
    _, token = account(client, ["notify:send"])
    good = ("/", "/groups", "/events/a-1?target=b")
    for url in (*good, "//evil.example/x", "/.//evil.example", "/api/v1/me", "/Plugins/x", "/join?host=boese.example"):
        r = api(client, token, "POST", "/notify", json={"title": f"Pytest-Ziel {url}", "audience": "rudel",
                                                        "rudel_ids": [str(SCHWIMMEN)], "url": url})
        assert r.status_code == (202 if url in good else 422), (url, r.text)
    r = api(client, token, "POST", "/notify", json={"title": "x", "audience": "rudel", "rudel_ids": [str(KASSE)]})
    assert (r.status_code, r.json()["code"]) == (422, "invalid_rudel")  # privates Rudel


def test_ip_allowed_blocks_translation_prefixes():
    for ip in ("64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b:1::5db8:d822", "2002:c0a8:101::1", "2002:5db8:d822::1",
               "2001:0:4136:e378:8000:63bf:3fff:fdd2"):
        assert not netguard.ip_allowed(ip), ip
    assert netguard.ip_allowed("64:ff9b::5db8:d822")  # NAT64 einer öffentlichen IPv4
    assert netguard.ip_allowed("2606:4700:4700::1111")


def test_webhooks_ignore_push_test_hosts(monkeypatch):
    monkeypatch.setenv("CF_PUSH_EXTRA_HOSTS", "hooks.test:8080")
    monkeypatch.delenv("CF_WEBHOOK_EXTRA_HOSTS", raising=False)
    assert webhooks.url_problem("http://hooks.test:8080/x") is not None
    monkeypatch.setenv("CF_WEBHOOK_EXTRA_HOSTS", "hooks.test:8080")
    assert webhooks.url_problem("http://hooks.test:8080/x") is None


def test_webhook_von_hand_erreicht_keinen_plugin_container(monkeypatch):
    """`CF_PLUGIN_INTERNAL_HOSTS` gilt nur für das Abo des Plugins selbst (`webhooks._process`)."""
    monkeypatch.setenv("CF_PLUGIN_INTERNAL_HOSTS", "kasse, zettel")
    url = webhooks.proxied_url("kasse") + "/webhook"
    assert webhooks.url_problem(url) is not None
    inside = plugin_internal_hosts()
    assert inside == {"plugin-kasse:8080", "plugin-zettel:8080"}
    assert webhooks.url_problem(url, inside) is None
    assert webhooks.url_problem("http://plugin-kasse:9000/webhook", inside) is not None
    assert webhooks.url_problem("http://plugin-andere:8080/webhook", inside) is not None


class Dripper:
    """Empfänger, der die Antwort Byte für Byte tröpfelt (jede Lesepause unter der Lese-Frist)."""

    def __init__(self) -> None:
        import socket
        import threading

        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.port = self.sock.getsockname()[1]
        self.stop = False
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        import threading

        while not self.stop:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self._drip, args=(conn,), daemon=True).start()

    def _drip(self, conn) -> None:
        try:
            conn.recv(65536)
            for b in b"HTTP/1.1 200 OK\r\nX-Slow: " + b"x" * 60:
                if self.stop:
                    break
                conn.sendall(bytes([b]))
                time.sleep(0.5)
        except OSError:
            pass
        finally:
            conn.close()

    def close(self) -> None:
        self.stop = True
        self.sock.close()


def test_slow_receivers_do_not_hold_up_others(client, owner, receiver, monkeypatch):
    """Gesamtfrist je Zustellung; Zustellungen laufen parallel, ein langsamer Empfänger hält die anderen nicht auf."""
    monkeypatch.setattr(webhooks, "TOTAL", 2.0)
    slow = Dripper()
    try:
        aid, _ = account(client, ["events:read"])
        subs = []
        for port, path in ((slow.port, "slow1"), (slow.port, "slow2"), (receiver.port, "s/200/fast")):
            sid = uuid7()
            with owner.begin() as c:
                c.execute(text("""INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                                  VALUES (:id, :a, :u, :s, ARRAY['EventDeleted'])"""),
                          {"id": sid, "a": aid, "u": f"http://127.0.0.1:{port}/{path}/{sid}",
                           "s": webhooks.encrypt("whsec_x")})
            subs.append(sid)
        with owner.connect() as c:
            ev_id = c.execute(text("SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1")) \
                .scalar()
        enqueue(owner, fake_event("EventDeleted", ev_id, {}))
        ids = [deliveries(owner, s)[0].id for s in subs]
        started = time.monotonic()
        webhooks.deliver_due(LATER, only=ids,
                             extra_hosts=frozenset({f"127.0.0.1:{slow.port}", f"127.0.0.1:{receiver.port}"}))
        took = time.monotonic() - started
    finally:
        slow.close()
    assert took < 2.0 * 3, took  # parallel und begrenzt, nicht 2 × 30 s (Spielraum für einen ausgelasteten Host)
    states = [deliveries(owner, s)[0] for s in subs]
    assert [d.status for d in states] == ["pending", "pending", "sent"], [(d.status, d.last_error) for d in states]
    assert all("Gesamtfrist" in (d.last_error or "") for d in states[:2]), [d.last_error for d in states]


def test_deadline_stream_covers_tls(tmp_path):
    """Echte Ziele gehen über https: auch der TLS-Handschlag läuft über die Gesamtfrist (`DeadlineStream.start_tls`)."""
    import socket
    import ssl
    import threading

    import httpcore
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(1).not_valid_before(datetime.now(UTC) - timedelta(days=1))
            .not_valid_after(datetime.now(UTC) + timedelta(days=1)).sign(key, hashes.SHA256()))
    (tmp_path / "c.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (tmp_path / "k.pem").write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                       serialization.NoEncryption()))
    server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_ctx.load_cert_chain(tmp_path / "c.pem", tmp_path / "k.pem")
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(4)
    port = listener.getsockname()[1]

    def serve() -> None:
        for _ in range(2):
            try:
                conn, _ = listener.accept()
                with server_ctx.wrap_socket(conn, server_side=True) as tls:
                    tls.sendall(tls.recv(64))
            except (OSError, ssl.SSLError):
                pass

    threading.Thread(target=serve, daemon=True).start()
    client_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client_ctx.check_hostname, client_ctx.verify_mode = False, ssl.CERT_NONE
    backend = netguard.GuardedBackend(frozenset({f"127.0.0.1:{port}"}))
    try:
        stream = backend.connect_tcp("127.0.0.1", port, timeout=5)
        tls = stream.start_tls(client_ctx, "localhost", timeout=5)
        assert isinstance(tls, netguard.DeadlineStream)
        tls.write(b"ping", timeout=5)
        assert tls.read(64, timeout=5) == b"ping"
        tls.close()
        stream = backend.connect_tcp("127.0.0.1", port, timeout=5)
        netguard.deadline.at = time.monotonic() - 1
        with pytest.raises(httpcore.ReadTimeout):
            stream.start_tls(client_ctx, "localhost", timeout=5)
        stream.close()
    finally:
        netguard.deadline.at = None
        listener.close()


def test_delivery_cancelled_when_right_or_subscription_is_gone(client, owner, receiver):
    aid, sid, _ = subscription(owner, client, receiver, 200, ["EventDeleted", "EventUpdated"], ["events:read"])
    ev_id = club_event(owner)
    enqueue(owner, fake_event("EventDeleted", ev_id, {}))
    enqueue(owner, fake_event("EventUpdated", ev_id, {}))
    first, second = deliveries(owner, sid)
    assert admin(client, "PATCH", f"/accounts/{aid}", json={"scopes": []}).status_code == 200  # Recht entzogen
    go(receiver, first.id)
    d = deliveries(owner, sid)[0]
    assert (d.status, d.reason) == ("cancelled", "missing_scope")
    with owner.begin() as c:  # Recht zurück, aber Ereignisart abbestellt
        c.execute(text("UPDATE service_account SET scopes = ARRAY['events:read'] WHERE id = :a"), {"a": aid})
        c.execute(text("UPDATE webhook_subscription SET event_types = ARRAY['EventDeleted'] WHERE id = :s"), {"s": sid})
    go(receiver, second.id)
    d = next(x for x in deliveries(owner, sid) if x.id == second.id)
    assert (d.status, d.reason) == ("cancelled", "unsubscribed")


def test_namespace_totals(client, owner):
    """Gesamtgrenze je Namespace (Zeilen und Größe), unabhängig von der Grenze je Besitzer."""
    ns = f"pytest-voll-{TAG}"
    _, token = account(client, [f"ext:write:{ns}"])
    with owner.begin() as c:
        c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, owner_id, data)
                          SELECT gen_random_uuid(), :ns, 'daten', 'n' || i, 'member', :pia, '{}'
                          FROM generate_series(1, 5000) i"""), {"ns": ns, "pia": PIA})
    r = put(client, token, "mia", "member", MIA, {"a": 1}, type_="daten", ns=ns)
    assert (r.status_code, r.json()["code"]) == (422, "namespace_full"), r.text
    with owner.begin() as c:
        c.execute(text("DELETE FROM extension_record WHERE namespace = :ns"), {"ns": ns})
        c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, owner_id, data)
                          SELECT gen_random_uuid(), :ns, 'daten', 'g' || i, 'member', :pia,
                                 jsonb_build_object('x', repeat('x', 15000))
                          FROM generate_series(1, 150) i"""), {"ns": ns, "pia": PIA})
    r = put(client, token, "mia", "member", MIA, {"a": 1}, type_="daten", ns=ns)
    assert (r.status_code, r.json()["code"]) == (422, "namespace_full"), r.text


def test_soft_deleted_records_are_purged_after_30_days(owner):
    from clubforge import integrations

    ns = f"pytest-alt-{TAG}"
    old, recent = uuid7(), uuid7()
    with owner.begin() as c:
        for rid, age in ((old, 31), (recent, 10)):
            c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, data, deleted_at)
                              VALUES (:id, :ns, 'daten', :k, 'club', '{}', now() - make_interval(days => :d))"""),
                      {"id": rid, "ns": ns, "k": str(rid), "d": age})
    with owner.begin() as c:
        integrations.housekeeping(c, datetime.now(UTC))
    left = {r.id for r in owner.connect().execute(text("SELECT id FROM extension_record WHERE namespace = :ns"),
                                                  {"ns": ns})}
    assert left == {recent}


def test_ext_action_rate_limit(client):
    _, token = account(client, [f"ext:write:{NS}"])
    assert put(client, token, "flut", data=card("Flut", button={"label": "Los", "action": "go"})).status_code == 200
    rec = record_id(NS, "ui.card", "flut")
    codes = [client.post("/api/v1/commands/ext.action", json={"record_id": str(rec), "action": "go"},
                         headers={"Authorization": f"Bearer {token_for(TOM)}", "Idempotency-Key": str(uuid7())})
             for _ in range(11)]
    assert [r.status_code for r in codes] == [202] * 10 + [429]
    assert codes[-1].json()["code"] == "rate_limited"


def test_module_gate_is_wired(owner, monkeypatch):
    """M4 (vorbereitet): ist das Modul aus, legt der Consumer nichts an und die Integrations-API antwortet 404."""
    from clubforge import integrations

    monkeypatch.setattr(integrations, "module_on", lambda conn=None: False)
    ev_id = club_event(owner)
    with owner.connect() as c:
        before = c.execute(text("SELECT count(*) FROM webhook_delivery")).scalar()
    with owner.begin() as c:
        webhooks.consume(c, fake_event("EventDeleted", ev_id, {}))
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM webhook_delivery")).scalar() == before
    with pytest.raises(integrations.Problem) as e:
        integrations.require_module()
    assert e.value.status == 404


def test_module_off_by_default_and_switchable(client, owner):
    """Modul „Integrationen“ (Verwaltung › Module): Standard aus. Aus heißt Verwaltung und Integrations-API 404,
    `ext.action` 403 `module_disabled`, Manifest ohne „integrations“; eingeschaltet ist alles wieder da."""
    from clubforge import club_config, integrations

    assert "integrations" in club_config.MODULES and club_config.modules({})["integrations"] is False
    _, token = account(client, ["events:read"])
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0]
    try:
        set_modules(owner, {k: v for k, v in before.items() if k != "integrations"})
        with owner.connect() as c:
            assert integrations.module_on(c) is False
        assert admin(client, "GET", "").status_code == 404
        assert api(client, token, "GET", "/me").status_code == 404
        r = client.post("/api/v1/commands/ext.action", json={"record_id": str(uuid7()), "action": "join"},
                        headers={"Authorization": f"Bearer {token_for(MIA)}", "Idempotency-Key": str(uuid7())})
        assert r.status_code == 403 and r.json()["code"] == "module_disabled", r.text
        assert manifest_says(client, False)
    finally:
        set_modules(owner, before)
    assert admin(client, "GET", "").status_code == 200
    assert api(client, token, "GET", "/me").status_code == 200
    assert manifest_says(client, True)


def manifest_says(client, on: bool) -> bool:
    """Das Manifest liest die Konfiguration mit kurzem Zwischenspeicher (`club_config.cached`, 5 s)."""
    deadline = time.monotonic() + 8
    while ("integrations" in client.get("/.well-known/clubforge.json").json()["modules"]) != on:
        if time.monotonic() > deadline:
            return False
        time.sleep(0.5)
    return True
