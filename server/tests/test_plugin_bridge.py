"""Endpunkte hinter der Brücke (plugins/bridge.py) über die laufende API: Token, Zustimmung, Zugang ohne Person,
Übergabe, Lesewege."""

import json
import re
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import jwt
import pytest
from sqlalchemy import text

from clubforge import auth, keys, lifecycle
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.plugins import anonymous, consent, tokens
from clubforge.plugins.session import token_hash

from .conftest import PERSONAS, POWERSYNC, token_for
from .test_integrations import one, set_modules
from .test_plugins_registry import (  # noqa: F401
    ADA,
    MIA,
    OLE,
    _clean,
    ctx,
    example,
    insert,
    slug,
)

TOM = PERSONAS["tom"]
NAMES = ["identity:name", "identity:roles"]


@pytest.fixture(scope="module")
def web():
    """Kopfzeilen mit Sitzungs-Cookie je Person, wie in der Web-App."""
    made = {}

    def make(member) -> dict:
        if member not in made:
            made[member] = {"Cookie": f"{auth.SESSION_COOKIE}={auth.create_session(member, 'web')[1]}",
                            "X-CF-CSRF": "1"}
        return made[member]

    return make


@pytest.fixture
def api(client, web, slug):  # noqa: F811
    def call(method: str, path: str, member=MIA, name: str | None = None, **kw) -> httpx.Response:
        return client.request(method, f"/api/v1/plugins/{name or slug}{path}", headers=web(member), **kw)

    return call


def agree(api, *scopes: str, member=MIA, **kw) -> httpx.Response:
    r = api("PUT", "/consent", member, json={"grants": [{"scope": s} for s in scopes]}, **kw)
    assert r.status_code == 200, r.text
    return r


def code(r: httpx.Response) -> tuple[int, str]:
    return r.status_code, r.json()["code"]


def claims(token: str, aud: str) -> dict:
    return jwt.decode(token, keys.signing_key()[0].public_key(), algorithms=["EdDSA"], audience=aud)


def revoked(owner, pid) -> list[tuple]:
    with owner.connect() as c:
        return [(e["kind"], e["scope"]) for e in c.execute(text(
            """SELECT payload FROM domain_event WHERE type = 'ConsentRevoked' AND payload->>'plugin_id' = :p
               ORDER BY seq"""), {"p": str(pid)}).scalars()]


# ---------------------------------------------------------------- Token und Zustimmung


def test_token_erst_nach_zustimmung(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), NAMES)
    r = api("POST", "/token")
    assert code(r) == (403, "consent_required") and r.json()["missing"] == ["identity", *NAMES]
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE plugin_id = :p", p=pid)[0] == 0  # noch unbekannt
    assert agree(api, "identity", "identity:name").json()["missing"] == ["identity:roles"]
    assert api("POST", "/token").json()["missing"] == ["identity:roles"]
    agree(api, "identity:roles")
    assert api("POST", "/token").status_code == 200
    assert code(api("POST", "/token", OLE)) == (403, "consent_required")  # nur für die eigene Person


def test_inhalt_des_tokens(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [*NAMES, "members:external_id", "events:read"],
                    roles=(("kasse", None, MIA),))
    agree(api, "identity", *NAMES, "members:external_id")
    r = api("POST", "/token")
    assert r.headers["cache-control"] == "no-store"
    c = claims(r.json()["token"], f"plugin:{slug}")
    assert set(c) == {"iss", "aud", "sub", "iat", "exp", "ver", "name", "roles", "groups", "external_id"}
    assert c["iss"] == settings.public_url and c["ver"] == "1.0.0" and c["roles"] == ["kasse"]
    assert 290 <= c["exp"] - time.time() <= 300 and str(MIA) not in json.dumps(c)
    subject = one(owner, "SELECT subject FROM plugin_subject WHERE plugin_id = :p AND member_id = :m", p=pid, m=MIA)[0]
    assert c["sub"] == str(subject)
    private = one(owner, "SELECT count(*) FROM rudel WHERE id::text = ANY(:g) AND visibility = 'private'",
                  g=c["groups"])[0]
    assert c["groups"] and private == 0
    assert datetime.fromisoformat(r.json()["expires_at"]).timestamp() == c["exp"]


def test_ohne_recht_nur_die_kennung(owner, api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), ["events:read"])
    agree(api, "identity")
    before = time.time()
    c = claims(api("POST", "/token").json()["token"], f"plugin:{slug}")
    assert set(c) == {"iss", "aud", "sub", "iat", "exp", "ver"}
    # Millisekunden, abgerundet: Der Dienst vergleicht mit `occurred_at` des Widerrufs
    assert before - 0.001 <= c["iat"] <= time.time() and round(c["iat"] * 1000) / 1000 == c["iat"]
    assert c["exp"] == int(c["iat"]) + 300


def test_ausgestellt_zaehlt_ab_der_pruefung(monkeypatch):
    """`iat` liegt nie nach der Prüfung der Zustimmung: Sonst sähe ein Token von vor dem Widerruf neuer aus als er."""
    checked = []

    def missing(*_) -> list:
        checked.append(time.time())
        time.sleep(0.05)
        return []

    monkeypatch.setattr(tokens.consent, "missing", missing)
    monkeypatch.setattr(tokens.registry, "subject", lambda *_: "x")
    plugin = SimpleNamespace(id=uuid7(), slug="probe", version="1.0.0", scopes=[])
    token, _ = tokens.issue(None, SimpleNamespace(plugin=plugin, member_id=MIA))
    assert claims(token, "plugin:probe")["iat"] <= checked[0]


def test_private_gruppe_steht_nicht_im_token(owner, api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), ["identity:roles"])
    row = one(owner, """SELECT rm.member_id, r.id FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
                        JOIN member m ON m.id = rm.member_id AND m.status = 'active' AND m.app_blocked_at IS NULL
                        WHERE r.visibility = 'private' ORDER BY 1, 2 LIMIT 1""")
    agree(api, "identity", "identity:roles", member=row.member_id)
    c = claims(api("POST", "/token", row.member_id).json()["token"], f"plugin:{slug}")
    assert str(row.id) not in c["groups"]


def test_plugin_token_ist_ueberall_sonst_wertlos(owner, api, client, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    agree(api, "identity")
    h = {"Authorization": f"Bearer {api('POST', '/token').json()['token']}"}
    for path in ("/api/v1/me", f"/api/v1/plugins/{slug}/consent", "/api/v1/integration/events"):
        assert client.get(path, headers=h).status_code == 401, path
    assert client.post(f"/api/v1/plugins/{slug}/token", headers=h).status_code == 401


def powersync_status(token: str) -> int:
    with httpx.stream("POST", f"{POWERSYNC}/sync/stream", timeout=15, json={"buckets": [], "include_checksum": True},
                      headers={"Authorization": f"Token {token}"}) as r:
        return r.status_code


def test_powersync_lehnt_beide_ab(owner, api, slug):  # noqa: F811
    try:
        httpx.get(f"{POWERSYNC}/probes/liveness", timeout=3)
    except httpx.HTTPError:
        pytest.skip("kein PowerSync")
    insert(owner, example("auslagen", slug), [])
    agree(api, "identity")
    assert powersync_status(token_for(MIA)) == 200
    assert powersync_status(api("POST", "/token").json()["token"]) == 401
    assert powersync_status(anonymous.issue(slug)[0]) == 401


def test_zustimmen_nur_zu_erteiltem(owner, api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), ["events:read"])
    for scope, background in (("events:read", False), ("identity:name", False), ("act:event.create", False),
                              ("identity", True), ("unfug", False)):
        r = api("PUT", "/consent", json={"grants": [{"scope": scope, "background": background}]})
        assert code(r) == (422, "invalid_scope"), scope
    assert api("GET", "/consent").json() == {"possible": ["identity"], "missing": ["identity"], "grants": []}


def test_handeln_auf_zwei_stufen(owner, ctx, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug, scopes=["act:commitment.set"], optional_scopes=[], webhooks=[]),
                    ["act:commitment.set"])
    act = "act:commitment.set"

    def state() -> tuple[bool, bool]:
        c = ctx("dienst")
        return consent.granted(c, pid, MIA, act), consent.granted(c, pid, MIA, act, background=True)

    assert state() == (False, False)
    agree(api, act)
    assert state() == (True, False)
    r = api("PUT", "/consent", json={"grants": [{"scope": act, "background": True}]})
    assert state() == (True, True)
    until = datetime.fromisoformat(r.json()["grants"][0]["expires_at"]) - datetime.now(UTC)
    assert timedelta(days=364) < until <= timedelta(days=365)
    with owner.begin() as c:
        c.execute(text("UPDATE plugin_consent SET expires_at = now() WHERE plugin_id = :p"), {"p": pid})
    assert state() == (False, False) and api("GET", "/consent").json()["grants"] == []


def test_zusagen_freigeben_ohne_seite(owner, ctx, client, web, api, slug):  # noqa: F811
    """Plugin nur mit Dienst: Es gibt keine Seite, die fragen könnte, also geht es über Profil › Plugins."""
    doc = example("auslagen", slug, pages=[], slots=[], blocks=[], collections={},
                  scopes=["events:read", "commitments:read"], optional_scopes=[], webhooks=[])
    pid, _ = insert(owner, doc, ["events:read", "commitments:read"])
    mine = {p["slug"]: p for p in client.get("/api/v1/me/plugins", headers=web(MIA)).json()}[slug]
    assert mine["enabled"] and mine["possible"] == ["identity", "commitments:read"] and mine["grants"] == []
    assert (mine["version"], mine["publisher"]) == (doc["version"], doc["publisher"]["name"])
    assert not consent.granted(ctx("dienst"), pid, MIA, "commitments:read", background=True)
    agree(api, "identity", "commitments:read")
    assert consent.granted(ctx("dienst"), pid, MIA, "commitments:read", background=True)
    assert not consent.granted(ctx("dienst"), pid, OLE, "commitments:read", background=True)


# ---------------------------------------------------------------- Widerruf


def test_widerruf_nennt_was_entfaellt(owner, api, slug):  # noqa: F811
    act = "act:commitment.set"
    pid, _ = insert(owner, example("auslagen", slug, scopes=["identity:name", act], optional_scopes=[], webhooks=[]),
                    ["identity:name", act])
    agree(api, "identity", "identity:name", act)
    agree(api, "identity", "identity:name", member=OLE)
    assert api("DELETE", "/consent", params={"scope": act}).status_code == 200
    assert api("DELETE", "/consent", params={"scope": act}).status_code == 200  # nichts mehr da, keine zweite Meldung
    assert api("DELETE", "/consent", params={"scope": "identity:name"}).status_code == 200
    assert api("POST", "/token").json()["missing"] == ["identity:name"]
    assert api("DELETE", "/consent").status_code == 200
    assert revoked(owner, pid) == [("act", act), ("identity", "identity:name"), (None, None)]
    assert api("POST", "/token", OLE).status_code == 200  # andere bleiben unberührt
    agree(api, "identity")
    api("DELETE", "/consent", params={"scope": "identity"})
    assert revoked(owner, pid)[3:] == [(None, None)] and api("GET", "/consent").json()["grants"] == []


def test_widerruf_bei_abgeschaltetem_plugin(owner, client, web, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    agree(api, "identity")
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": pid})
    assert code(api("POST", "/token")) == (404, "plugin_not_found")
    set_modules(owner, {"integrations": False})

    def mine() -> dict:
        return {p["slug"]: p for p in client.get("/api/v1/me/plugins", headers=web(MIA)).json()}

    assert mine()[slug]["enabled"] is False and [g["scope"] for g in mine()[slug]["grants"]] == ["identity"]
    assert api("DELETE", "/consent").status_code == 200
    assert revoked(owner, pid) == [(None, None)] and slug not in mine()
    assert code(api("DELETE", "/consent", OLE)) == (404, "plugin_not_found")  # kannte das Plugin nie


def acted(owner, pid, member=MIA) -> bool:
    return one(owner, "SELECT acted_at IS NOT NULL FROM plugin_subject WHERE plugin_id = :p AND member_id = :m",
               p=pid, m=member)[0]


def press(owner, pid, member=MIA) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO plugin_subject (plugin_id, member_id, acted_at) VALUES (:p, :m, now())
                          ON CONFLICT (plugin_id, member_id) DO UPDATE SET acted_at = now()"""),
                  {"p": pid, "m": member})


def test_formulare_und_knoepfe_beenden(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), NAMES)
    assert api("DELETE", "/actions").json() == {"ended": False}
    assert revoked(owner, pid) == []
    press(owner, pid)
    press(owner, pid, TOM)
    agree(api, "identity", *NAMES)
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": pid})
    assert api("DELETE", "/actions").json() == {"ended": True}
    assert revoked(owner, pid) == [("actions", None)]
    assert (acted(owner, pid), acted(owner, pid, TOM)) == (False, True)  # nur die eigene
    assert one(owner, "SELECT count(*) FROM plugin_consent WHERE plugin_id = :p", p=pid)[0] == 3
    assert code(api("DELETE", "/actions", name="gibt-es-nicht")) == (404, "plugin_not_found")


def test_alles_widerrufen_beendet_auch_formulare(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), NAMES)
    press(owner, pid)  # ohne je zugestimmt zu haben
    assert api("DELETE", "/consent").status_code == 200
    assert not acted(owner, pid)
    assert sorted(revoked(owner, pid), key=str) == [("actions", None), (None, None)]


def test_widerruf_beendet_plugin_sitzungen(owner, client, api, slug):  # noqa: F811
    from clubforge.db import tx
    from clubforge.plugins import registry, session

    insert(owner, example("auslagen", slug), [])
    agree(api, "identity")
    with tx(MIA) as c:
        raw, _ = session.create_session(c, registry.require(c, slug), MIA, "start")
    h = {"Authorization": f"Bearer {raw}"}
    assert client.post(f"/api/v1/plugins/{slug}/token", headers=h).status_code == 200
    api("DELETE", "/consent")
    assert client.post(f"/api/v1/plugins/{slug}/token", headers=h).status_code == 401


@pytest.mark.parametrize("end", ["disable", "logout"])
def test_abschalten_und_abmelden_beenden_plugin_sitzungen(owner, client, api, slug, end):  # noqa: F811
    from clubforge.db import tx
    from clubforge.plugins import registry, session

    pid, _ = insert(owner, example("auslagen", slug), [])
    raws = {}
    for m in (MIA, OLE):
        agree(api, "identity", member=m)
        with tx(m) as c:
            raws[m] = session.create_session(c, registry.require(c, slug), m, "start")[0]
        assert api("POST", "/open", m, json={"page": "start"}).status_code == 200

    def works(m) -> bool:
        r = client.post(f"/api/v1/plugins/{slug}/token", headers={"Authorization": f"Bearer {raws[m]}"})
        assert r.status_code in (200, 401), r.text
        return r.status_code == 200

    def codes(m) -> int:
        return one(owner, "SELECT count(*) FROM login_ticket WHERE plugin_id = :p AND member_id = :m", p=pid, m=m)[0]

    assert works(MIA) and works(OLE) and codes(MIA) == codes(OLE) == 1
    if end == "disable":
        for status in ("disabled", "enabled"):
            with owner.begin() as c:
                c.execute(text("UPDATE plugin SET status = :s WHERE id = :p"), {"s": status, "p": pid})
        assert not works(MIA) and not works(OLE) and codes(MIA) == codes(OLE) == 0
    else:
        raw = auth.create_session(MIA, "web")[1]
        r = client.post("/api/v1/auth/logout", headers={"Cookie": f"{auth.SESSION_COOKIE}={raw}", "X-CF-CSRF": "1"})
        assert r.status_code in (200, 204)
        assert not works(MIA) and codes(MIA) == 0
        assert works(OLE) and codes(OLE) == 1  # nur die eigene Person


def test_export_und_fristen(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), NAMES)
    agree(api, "identity", "identity:name")
    agree(api, "identity:roles", member=OLE)
    with owner.begin() as c:
        rows = lifecycle.build_export(c, MIA)["plugins.json"]["zustimmungen"]
        assert [r["recht"] for r in rows if r["plugin"] == slug] == ["identity", "identity:name"]
        c.execute(text("""INSERT INTO plugin_session (id, token_hash, plugin_id, member_id, page, expires_at) VALUES
                          (gen_random_uuid(), :a, :p, :m, 'start', now() - interval '2 days'),
                          (gen_random_uuid(), :b, :p, :m, 'start', now())"""),
                  {"a": f"{slug}-a", "b": f"{slug}-b", "p": pid, "m": MIA})
        lifecycle.retention(c)
        left = c.execute(text("SELECT token_hash FROM plugin_session WHERE plugin_id = :p"), {"p": pid}).scalars().all()
        c.rollback()
    assert left == [f"{slug}-b"]
    assert {"plugin_consent", "plugin_session"} <= set(lifecycle.OWN_ROWS)


# ---------------------------------------------------------------- Einmal-Code


def test_einmal_code_bindet_plugin_seite_und_ziel(owner, api, slug):  # noqa: F811
    # `pruefen` sieht nur die Kasse
    pid, _ = insert(owner, example("auslagen", slug), [], roles=(("kasse", None, MIA),))
    url = api("POST", "/open", json={"page": "pruefen", "target": "beleg-7"}).json()["url"]
    base, _, value = url.partition("#")
    assert base == f"{settings.public_url}/plugins/open"
    assert re.fullmatch(rf"{slug}\.pruefen\.[A-Za-z0-9_-]{{43}}\.beleg-7", value)
    t = one(owner, """SELECT kind, member_id, plugin_id, page, used_at, expires_at - created_at AS ttl
                      FROM login_ticket WHERE token_hash = :h""", h=token_hash(value))
    assert tuple(t[:5]) == ("plugin", MIA, pid, "pruefen", None) and t.ttl <= timedelta(minutes=2, seconds=1)
    assert one(owner, "SELECT count(*) FROM login_ticket WHERE token_hash = :h",
               h=token_hash(value.replace("pruefen", "start")))[0] == 0
    assert code(api("POST", "/open", json={"page": "fehlt"})) == (404, "page_not_found")
    assert api("POST", "/open", json={"page": "start", "target": "a.b"}).status_code == 422


def test_einmal_code_meldet_nicht_an(owner, client, api, slug):  # noqa: F811
    """Die übrigen Einlösestellen der Anmeldung kennen diese Art nicht."""
    insert(owner, example("auslagen", slug), [])
    value = api("POST", "/open", json={"page": "start"}).json()["url"].partition("#")[2]
    r = client.post("/api/v1/auth/native/redeem", json={"code": value, "code_verifier": "x" * 43})
    assert r.status_code in (400, 401, 422) and "token" not in r.json()
    r = client.post("/api/v1/auth/email/verify", data={"token": value}, follow_redirects=False)
    assert "set-cookie" not in r.headers
    assert one(owner, "SELECT used_at FROM login_ticket WHERE token_hash = :h", h=token_hash(value))[0] is None


def handoff(api, member=MIA, **body) -> str:
    r = api("POST", "/open", member, json={"page": "start", **body})
    assert r.status_code == 200, r.text
    return r.json()["url"].partition("#")[2]


def redeem(client, slug: str, value: str, **headers) -> httpx.Response:  # noqa: F811
    return client.post(f"/api/v1/plugins/{slug}/session", json={"code": value}, headers=headers)


def test_code_einloesen(owner, client, api, web, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), NAMES)
    value = handoff(api, target="beleg-7")
    r = redeem(client, slug, value, **web(OLE))  # wer im Browser sonst angemeldet ist, zählt nicht
    assert r.status_code == 200 and "set-cookie" not in r.headers and r.headers["cache-control"] == "no-store"
    out = r.json()
    name = one(owner, "SELECT display_name FROM member WHERE id = :m", m=MIA)[0]
    assert (out["display_name"], out["slug"], out["page"], out["target"]) == (name, slug, "start", "beleg-7")
    assert [p["id"] for p in out["pages"]] == ["start"]  # `pruefen` sieht nur die Kasse
    assert out["scopes"] == sorted(NAMES) and str(MIA) not in r.text
    assert 3500 < (datetime.fromisoformat(out["expires_at"]) - datetime.now(UTC)).total_seconds() <= 3600
    # Die Sitzung öffnet dieses Plugin und sonst nichts, auch keinen weiteren Code
    h = bearer(out["token"])
    assert client.get(f"/api/v1/plugins/{slug}/consent", headers=h).status_code == 200
    assert client.get("/api/v1/me", headers=h).status_code == 401
    assert client.get("/api/v1/plugins", headers=h).status_code == 401
    assert code(client.post(f"/api/v1/plugins/{slug}/open", headers=h, json={"page": "start"})) == (403, "app_required")
    # Nur einmal
    assert code(redeem(client, slug, value)) == (410, "code_expired")
    assert one(owner, "SELECT count(*) FROM plugin_session WHERE member_id = :m AND token_hash = :h", m=MIA,
               h=token_hash(out["token"]))[0] == 1


def test_seite_nennt_den_namen_der_mitgliederliste(owner, client, api, slug):  # noqa: F811
    """Den Anzeigenamen wählt jede Person selbst; ein fremder Link soll nicht nach dem eigenen Konto aussehen."""
    insert(owner, example("auslagen", slug), NAMES)
    before = one(owner, "SELECT display_name, first_name, last_name FROM member WHERE id = :m", m=MIA)
    listed = f"{before.first_name} {before.last_name}"
    try:
        for shown, want in ((listed, None), ("Jemand Anderes", listed)):
            with owner.begin() as c:
                c.execute(text("UPDATE member SET display_name = :n WHERE id = :m"), {"n": shown, "m": MIA})
            value = api("POST", "/open", json={"page": "start"}).json()["url"].partition("#")[2]
            out = redeem(client, slug, value).json()
            assert (out["display_name"], out["listed_as"]) == (shown, want)
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET display_name = :n WHERE id = :m"), {"n": before.display_name, "m": MIA})


def test_code_gilt_nur_unveraendert_und_kurz(owner, client, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [], roles=(("kasse", None, MIA),))
    value = handoff(api, target="beleg-7")
    for other in (value.replace(".start.", ".pruefen."), value.replace("beleg-7", "beleg-8"), value + "x", "x", ""):
        assert code(redeem(client, slug, other)) == (410, "code_expired"), other
    assert redeem(client, slug, "x" * 301).status_code == 422
    with owner.begin() as c:
        c.execute(text("UPDATE login_ticket SET expires_at = now() WHERE plugin_id = :p"), {"p": pid})
    assert code(redeem(client, slug, value)) == (410, "code_expired")
    assert one(owner, "SELECT count(*) FROM plugin_session WHERE plugin_id = :p", p=pid)[0] == 0


def test_code_eines_anderen_plugins(owner, client, api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    insert(owner, example("auslagen", f"{slug}-b"), [])
    value = handoff(api)
    assert code(redeem(client, f"{slug}-b", value)) == (410, "code_expired")
    assert redeem(client, slug, value).status_code == 200  # der Fehlversuch verbraucht ihn nicht


def test_rechte_zaehlen_beim_einloesen(owner, client, api, slug):  # noqa: F811
    """Zwischen Tippen und Einlösen kann sich alles ändern: Rolle weg, abgemeldet, abgeschaltet, gesperrt."""
    from clubforge.db import tx

    pid, _ = insert(owner, example("auslagen", slug), [], roles=(("kasse", None, MIA),))
    value = handoff(api, page="pruefen")
    with owner.begin() as c:
        c.execute(text("DELETE FROM plugin_role WHERE plugin_id = :p"), {"p": pid})
    assert code(redeem(client, slug, value)) == (404, "page_not_found")

    value = handoff(api, OLE)
    raw = auth.create_session(OLE, "web")[1]
    client.post("/api/v1/auth/logout", headers={"Cookie": f"{auth.SESSION_COOKIE}={raw}", "X-CF-CSRF": "1"})
    assert code(redeem(client, slug, value)) == (410, "code_expired")

    # Die Sperre beendet die App-Sitzungen und räumt damit den Code ab; ohne App-Sitzung lehnt das Einlösen selbst ab
    value = handoff(api)
    with tx(ADA) as c:
        assert c.execute(text("SELECT cf_set_app_access(:m, true, 'Probe')"), {"m": MIA}).scalar()
    try:
        assert redeem(client, slug, value).status_code in (404, 410)
    finally:
        with owner.begin() as c:  # die Tokens der übrigen Tests hängen an denselben Sitzungen
            c.execute(text("UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = :m"),
                      {"m": MIA})
            c.execute(text("""UPDATE session SET revoked_at = NULL, revoked_reason = NULL
                              WHERE member_id = :m AND revoked_reason = 'app_blocked'"""), {"m": MIA})
    value = handoff(api)
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": pid})
    assert redeem(client, slug, value).status_code == 410
    assert one(owner, "SELECT count(*) FROM plugin_session WHERE plugin_id = :p", p=pid)[0] == 0


def test_seite_im_browser(client):
    """Eigene Kopfzeilen: Caddy setzt unter /plugins/ keine, und `'self'` erlaubte die Skripte der Pakete."""
    app = settings.public_url.rstrip("/")
    r = client.get("/plugins/open", headers={"Sec-Fetch-Dest": "document"})
    assert r.status_code == 200 and r.headers["content-type"] == "text/html; charset=utf-8"
    csp = dict(p.split(" ", 1) for p in r.headers["content-security-policy"].split("; "))
    assert (csp["script-src"], csp["frame-src"], csp["frame-ancestors"]) == (
        f"{app}/plugins/open.js", f"{app}/plugins/", "'none'")
    assert csp["default-src"] == csp["base-uri"] == csp["form-action"] == "'none'"
    assert (r.headers["referrer-policy"], r.headers["x-content-type-options"], r.headers["x-frame-options"]) == (
        "no-referrer", "nosniff", "DENY")
    assert 'src="/plugins/open.js"' in r.text and r.text.count("<script") == 1 and "set-cookie" not in r.headers
    assert client.get("/plugins/open", headers={"If-None-Match": r.headers["etag"]}).status_code == 304
    # Das Skript baut nur das Laufzeit-Image; im Test-Image fehlt es, die Richtlinie steht trotzdem da
    js = client.get("/plugins/open.js")
    assert js.status_code in (200, 404) and "script-src" in js.headers["content-security-policy"]


# ---------------------------------------------------------------- Zugang ohne Person


@pytest.fixture
def anon(owner, slug):  # noqa: F811
    doc = example("kummerkasten", slug)
    doc["settings"].append({"key": "hinweis", "type": "text", "label": {"de": "Hinweis"}, "page": True})
    doc["settings"].append({"key": "intern", "type": "text", "label": {"de": "Intern"}})
    pid, _ = insert(owner, doc, [])
    with owner.begin() as c:
        c.execute(text("""INSERT INTO plugin_setting (plugin_id, key, value, secret_enc) VALUES
                          (:p, 'hinweis', '"Hallo"', NULL), (:p, 'intern', '"nur Verwaltung"', NULL),
                          (:p, 'empfaenger', NULL, 'x')"""), {"p": pid})
    return pid


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_zugang_ist_fuer_alle_gleich(anon, api, slug):  # noqa: F811
    a, b = api("GET", "/access", MIA), api("GET", "/access", TOM)
    if a.content != b.content:  # genau über den Wechsel des Fensters
        a, b = api("GET", "/access", MIA), api("GET", "/access", TOM)
    assert a.content == b.content and set(a.json()) == {"token", "expires_at"}
    assert a.headers["cache-control"] == "no-store"
    token = a.json()["token"]
    c = claims(token, f"plugin-anonym:{slug}")
    assert set(c) == {"aud", "exp"} and c["exp"] % 3600 == 0 and 3600 < c["exp"] - time.time() <= 7200
    assert set(jwt.get_unverified_header(token)) == {"alg", "typ", "kid"}


def test_raster():
    first = anonymous.issue("a", 7200)
    assert anonymous.issue("a", 10799) == first and first[1].timestamp() == 14400
    assert anonymous.issue("a", 10800)[0] != first[0] != anonymous.issue("b", 7200)[0]


@pytest.mark.parametrize(("column", "who"), [("app_blocked_at", OLE), ("app_deletion_at", PERSONAS["pia"])])
def test_zugang_nur_mit_anmeldung_und_ohne_sperre(owner, anon, api, client, slug, column, who):  # noqa: F811
    assert client.get(f"/api/v1/plugins/{slug}/access").status_code == 401
    assert client.get(f"/api/v1/plugins/{slug}/access", headers=bearer(anonymous.issue(slug)[0])).status_code == 401
    assert api("GET", "/access", who).status_code == 200
    with owner.begin() as c:
        c.execute(text(f"UPDATE member SET {column} = now() WHERE id = :m"), {"m": who})
    try:
        assert api("GET", "/access", who).status_code in (401, 403)
    finally:
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET {column} = NULL WHERE id = :m"), {"m": who})


def test_zugang_gilt_sonst_nirgends(anon, client, slug):  # noqa: F811
    h = bearer(anonymous.issue(slug)[0])
    for method, path in (("GET", "/api/v1/me"), ("POST", f"/api/v1/plugins/{slug}/token"),
                         ("GET", f"/api/v1/plugins/{slug}/consent"), ("GET", f"/api/v1/plugins/{slug}/events"),
                         ("GET", "/api/v1/me/plugins"), ("GET", "/api/v1/integration/events")):
        assert client.request(method, path, headers=h).status_code in (401, 422), path


def test_mit_identitaet_kein_zugang_ohne_person(owner, api, client, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    assert code(api("GET", "/access")) == (409, "identity_required")
    assert client.get(f"/api/v1/plugins/{slug}/public?page=start",
                      headers=bearer(anonymous.issue(slug)[0])).status_code == 404


def test_oeffentliche_seite_nur_mit_zugang(owner, anon, client, web, slug):  # noqa: F811
    url = f"/api/v1/plugins/{slug}/public?page=start"
    good = anonymous.issue(slug)[0]
    r = client.get(url, headers=bearer(good))
    assert r.status_code == 200 and "set-cookie" not in r.headers
    assert r.json() == {"slug": slug, "version": "1.0.0", "name": {"de": "Kummerkasten", "en": "Confidential contact"},
                        "publisher": r.json()["publisher"], "scopes": [],
                        "page": {"title": {"de": "Kummerkasten", "en": "Confidential contact"}, "path": "index.html"},
                        "settings": {"hinweis": "Hallo"}}
    header, _, signature = good.split(".")
    other = anonymous.issue(slug, time.time() + 90_000)[0].split(".")[1]
    refused = {"ohne": {}, "abgelaufen": bearer(anonymous.issue(slug, time.time() - 7200)[0]),
               "fremd": bearer(anonymous.issue(f"{slug}-b")[0]), "Sitzung": web(MIA), "Unfug": bearer("x"),
               "Token der App": bearer(token_for(MIA)), "verändert": bearer(f"{header}.{other}.{signature}")}
    for why, h in refused.items():
        assert code(client.get(url, headers=h)) == (401, "access_required"), why
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET public = true WHERE id = :p"), {"p": anon})
    r = client.get(url)
    assert r.status_code == 200 and anonymous.valid(slug, r.json()["access"]["token"])
    assert "access" not in client.get(url, headers=bearer(good)).json()
    assert client.get(f"/api/v1/plugins/{slug}/public?page=fehlt").status_code == 404
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": anon})
    assert client.get(url, headers=bearer(good)).status_code == 404


def snapshot(owner) -> dict[str, list[str]]:
    """Ganzer Inhalt jeder Tabelle, die eine Person nennt, dazu Ereignisse und Audit. Ohne die Zustellaufträge: Die
    ändert der Worker des Stacks nebenher, wenn er Mitteilungen früherer Tests zustellt."""
    with owner.connect() as c:
        tables = c.execute(text("""
            SELECT DISTINCT table_name FROM information_schema.columns JOIN pg_class ON relname = table_name
            WHERE table_schema = 'public' AND relkind = 'r'
              AND (column_name IN ('member_id', 'actor_id', 'author_id') OR table_name IN ('domain_event', 'audit_log'))
              AND table_name <> 'notification_delivery'
            ORDER BY 1""")).scalars().all()
        assert {"session", "login_ticket", "plugin_consent", "plugin_subject", "plugin_session", "audit_log",
                "domain_event"} <= set(tables)
        return {t: sorted(c.execute(text(f'SELECT md5(x::text) FROM "{t}" x')).scalars()) for t in tables}


def test_ohne_identitaet_bleibt_nichts_zurueck(owner, anon, api, client, web, slug):  # noqa: F811
    web(MIA)
    before = snapshot(owner)
    token = api("GET", "/access").json()["token"]
    assert client.get(f"/api/v1/plugins/{slug}/public?page=start", headers=bearer(token)).status_code == 200
    for _ in range(2):
        assert api("GET", "/access").status_code == 200
    assert snapshot(owner) == before
    # Gegenprobe: Jeder andere Aufruf schreibt die Sitzung fort, und der Vergleich merkt es
    api("GET", "/consent")
    assert [t for t, v in snapshot(owner).items() if v != before[t]] == ["session"]


def test_ohne_identitaet_kein_weg_zu_einer_zeile(owner, anon, api, slug):  # noqa: F811
    calls = [("POST", "/token", None), ("GET", "/consent", None), ("DELETE", "/consent", None),
             ("PUT", "/consent", {"grants": [{"scope": "identity"}]}), ("POST", "/open", {"page": "start"})]
    before = {k: v for k, v in snapshot(owner).items() if k != "session"}
    for method, path, body in calls:
        assert code(api(method, path, **({"json": body} if body else {}))) == (409, "identity_none"), path
    assert {k: v for k, v in snapshot(owner).items() if k != "session"} == before


# ---------------------------------------------------------------- Lesewege


def span(days: int = 60) -> dict[str, str]:
    now = datetime.now(UTC)
    return {"from": now.isoformat(), "to": (now + timedelta(days=days)).isoformat()}


def test_termine_sind_die_schnittmenge(owner, ctx, api, slug):  # noqa: F811
    _, aid = insert(owner, example("auslagen", slug), ["events:read"])
    params = span()
    got = api("GET", "/events", params=params).json()
    ids = {o["id"] for o in got["occurrences"]}
    q = {"f": params["from"], "t": params["to"]}
    plugin = set(map(str, ctx({"app.integration_id": str(aid)}).execute(
        text("SELECT id FROM cf_integration_occurrences(:f, :t)"), q).scalars()))
    person = set(map(str, ctx("mitglied").execute(
        text("SELECT id FROM occurrence WHERE start_at >= :f AND start_at < :t"), q).scalars()))
    assert got["next_cursor"] is None and ids == plugin & person and ids
    assert person - plugin, "der Testverein braucht private Termine von Mia, sonst prüft der Vergleich nichts"
    assert set(got["occurrences"][0]) == {
        "id", "event_id", "title", "start_at", "end_at", "all_day", "location", "cancelled_at", "cancel_reason",
        "rudel_ids", "capacity", "going", "maybe", "waitlist"}


def test_termine_seitenweise(owner, api, slug, monkeypatch):  # noqa: F811
    insert(owner, example("auslagen", slug), ["events:read"])
    everything = [o["id"] for o in api("GET", "/events", params=span(300)).json()["occurrences"]]
    assert len(everything) > 5
    from clubforge.plugins import bridge

    row = api("GET", "/events", params=span(300)).json()["occurrences"][2]

    cursor = bridge.make_cursor(datetime.fromisoformat(row["start_at"]), row["id"])
    rest = api("GET", "/events", params={**span(300), "cursor": cursor}).json()["occurrences"]
    # Nach vielen anderen Tests liegen mehr Termine da, als auf eine Seite passen; dann reicht die zweite weiter
    assert [o["id"] for o in rest][:len(everything) - 3] == everything[3:]
    assert len(rest) == len(everything) - 3 or len(everything) == bridge.EVENTS_LIMIT
    for bad in ("x", "W10=", "eyJhIjoxfQ=="):
        assert code(api("GET", "/events", params={**span(), "cursor": bad})) == (422, "invalid_query")
    assert api("GET", "/events", params=span(500)).status_code == 422


def test_mitglieder_suche_nur_mit_eigener_zustimmung(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug, scopes=["members:read"], optional_scopes=[], webhooks=[]),
                    ["members:read"])

    def search(**params) -> httpx.Response:
        return api("GET", "/members", params=params)

    assert code(search(query="er")) == (403, "consent_required")
    agree(api, "identity", member=TOM)  # die Zustimmung einer anderen Person hilft nicht
    assert code(search(query="er")) == (403, "consent_required")
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE plugin_id = :p", p=pid)[0] == 0
    agree(api, "identity")
    assert search(query="er").status_code == 200
    api("DELETE", "/consent")
    assert code(search(query="er")) == (403, "consent_required")


def test_mitglieder_suche_nennt_kennungen_nur_mit_zustimmung(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug, scopes=["members:read"], optional_scopes=[], webhooks=[]),
                    ["members:read"])
    agree(api, "identity")
    name = one(owner, "SELECT display_name FROM member WHERE id = :m", m=TOM)[0]

    def person():
        r = api("GET", "/members", params={"query": name[:6]}).json()["members"]
        assert str(TOM) not in json.dumps(r)
        hit = next(x for x in r if x["display_name"] == name)
        assert set(hit) == {"person", "display_name"}
        return hit["person"]

    known = "SELECT member_id FROM plugin_subject WHERE plugin_id = :p AND member_id <> :m"
    assert person() is None  # der Name steht da, eine Kennung entsteht nicht
    assert len(api("GET", "/members", params={"query": "er", "limit": 50}).json()["members"]) > 5
    with owner.connect() as c:
        assert c.execute(text(known), {"p": pid, "m": MIA}).all() == []
    agree(api, "identity", member=TOM)
    s = person()
    assert one(owner, "SELECT member_id FROM plugin_subject WHERE plugin_id = :p AND subject = :s", p=pid,
               s=s)[0] == TOM
    api("DELETE", "/consent", TOM)
    assert person() is None  # auch eine schon bekannte Kennung kommt nach dem Widerruf nicht mehr

    for query in ("%%", "__", "\\\\"):
        assert api("GET", "/members", params={"query": query}).json()["members"] == [], query
    assert api("GET", "/members", params={"query": "  "}).status_code == 422
    assert len(api("GET", "/members", params={"query": "er", "limit": 3}).json()["members"]) == 3
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_blocked_at = now() WHERE id = :m"), {"m": TOM})
    try:
        r = api("GET", "/members", params={"query": name}).json()["members"]
        assert name not in [x["display_name"] for x in r]
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL WHERE id = :m"), {"m": TOM})


def test_termine_und_gruppen_ohne_zustimmung_und_ohne_personen(owner, api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug, scopes=["events:read", "groups:read"], optional_scopes=[],
                                   webhooks=[]), ["events:read", "groups:read"])
    rows = api("GET", "/events", params=span()).json()["occurrences"]
    assert rows and set(rows[0]) == {
        "id", "event_id", "title", "start_at", "end_at", "all_day", "location", "cancelled_at", "cancel_reason",
        "rudel_ids", "capacity", "going", "maybe", "waitlist"}
    found = api("GET", "/groups").json()["groups"]
    assert found and set(found[0]) == {"id", "name"}
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE plugin_id = :p", p=pid)[0] == 0


def test_gruppen_ohne_private(owner, api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug, scopes=["groups:read"], optional_scopes=[], webhooks=[]), ["groups:read"])
    got = {g["id"] for g in api("GET", "/groups", ADA).json()["groups"]}
    with owner.connect() as c:
        want = c.execute(text("SELECT id::text FROM rudel WHERE visibility <> 'private' AND archived_at IS NULL"))
        assert got == set(want.scalars())


def test_lesen_verlangt_das_recht(owner, api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    for path, params in (("/events", span()), ("/members", {"query": "ab"}), ("/groups", {})):
        assert code(api("GET", path, params=params)) == (403, "missing_scope"), path


def test_bedenkzeit_beendet_den_zugang_und_die_zustimmung_kommt_zurueck(owner, client, slug):  # noqa: F811
    """App-Konto gelöscht (0050): kein Token, keine neue Zustimmung. Nach dem Wiederherstellen und einer neuen Anmeldung
    geht es ohne neue Frage weiter."""
    insert(owner, example("auslagen", slug), ["identity:name"])
    pia = PERSONAS["pia"]

    def login() -> dict:
        return {"Cookie": f"{auth.SESSION_COOKIE}={auth.create_session(pia, 'web')[1]}", "X-CF-CSRF": "1"}

    def deleted(at: str) -> None:
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET app_deletion_at = {at} WHERE id = :m"), {"m": pia})

    def ask(headers: dict) -> list[int]:
        body = {"grants": [{"scope": "identity"}, {"scope": "identity:name"}]}
        return [client.post(f"/api/v1/plugins/{slug}/token", headers=headers).status_code,
                client.put(f"/api/v1/plugins/{slug}/consent", headers=headers, json=body).status_code]

    h = login()
    assert ask(h) == [403, 200]  # erst ohne Zustimmung
    assert ask(h) == [200, 200]
    deleted("now()")
    try:
        for headers in (h, login()):  # die alte Sitzung und eine neue Anmeldung in der Bedenkzeit
            assert all(s in (401, 403) for s in ask(headers))
    finally:
        deleted("NULL")
    assert client.post(f"/api/v1/plugins/{slug}/token", headers=login()).status_code == 200
