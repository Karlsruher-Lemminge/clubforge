"""Paket und Zustimmung zusammen mit Verwaltung, Verteiler und App-Liste (Schnittstellen § 9.1): was der Dienst nach
einem Widerruf bekommt, und welche Datei nach einer Neuinstallation kommt."""

import time

from sqlalchemy import text

from .test_plugin_bridge import agree, api, web  # noqa: F401
from .test_plugins_admin import MIA, OLE, URL, call, install, known, ok, pages, slug, upload_zip  # noqa: F401
from .test_plugins_registry import example


def told(owner, slug: str, want: int) -> list[dict]:  # noqa: F811
    """Was der Verteiler des Workers zu `ConsentRevoked` für den Dienst angelegt hat"""
    q = text("""SELECT d.payload->'data' FROM webhook_delivery d JOIN domain_event e ON e.id = d.event_id
                JOIN webhook_subscription s ON s.id = d.subscription_id JOIN plugin p ON p.account_id = s.account_id
                WHERE p.slug = :s AND e.type = 'ConsentRevoked' ORDER BY e.seq""")
    behind = text("""SELECT EXISTS (SELECT 1 FROM domain_event e, event_consumer_offset o WHERE o.consumer = 'webhooks'
                     AND e.type = 'ConsentRevoked' AND e.payload->>'plugin_id' = (SELECT id::text FROM plugin
                     WHERE slug = :s) AND (e.txid, e.seq) > (o.last_txid, o.last_seq))""")
    for _ in range(60):
        with owner.connect() as c:
            if not c.execute(behind, {"s": slug}).scalar():
                break
        time.sleep(0.5)
    else:
        raise AssertionError("Worker hat ConsentRevoked nicht verteilt")
    with owner.connect() as c:
        rows = list(c.execute(q, {"s": slug}).scalars())
    assert len(rows) == want, rows
    return rows


def member_plugin(slug: str) -> dict:  # noqa: F811
    return example("wettkampfkalender", slug, identity="required", webhooks=[], optional_scopes=[], roles=[],
                   scopes=["identity:name", "events:read", "commitments:read", "act:commitment.set"])


def test_widerruf_erreicht_den_dienst(client, owner, api, slug):  # noqa: F811
    install(client, member_plugin(slug))
    agree(api, "identity", "identity:name", "act:commitment.set")
    ok(api("POST", "/token"))
    person = known(owner, slug, MIA)
    ok(api("DELETE", "/consent", params={"scope": "act:commitment.set"}))
    act = {"person": person, "kind": "act", "scope": "act:commitment.set"}
    assert told(owner, slug, 1) == [act]
    # abgeschaltet: Widerrufen geht weiter und kommt an, denn der Dienst kennt die Person noch
    ok(call(client, "PATCH", f"/{slug}", json={"status": "disabled"}))
    ok(api("DELETE", "/consent"))
    assert told(owner, slug, 2) == [act, {"person": person, "kind": None, "scope": None}]


def test_ohne_kennung_erfaehrt_der_dienst_nichts(client, owner, api, slug):  # noqa: F811
    """Wer nie ein Token bekam, dessen Interesse bleibt unbekannt, auch nach dem Widerruf"""
    install(client, member_plugin(slug))
    agree(api, "identity", member=OLE)
    ok(api("DELETE", "/consent", OLE))
    assert told(owner, slug, 0) == []
    with owner.connect() as c:
        assert not c.execute(text("""SELECT count(*) FROM plugin_subject s JOIN plugin p ON p.id = s.plugin_id
                                     WHERE p.slug = :s"""), {"s": slug}).scalar()


def test_neuinstallation_derselben_fassung_liefert_die_neue_datei(client, slug):  # noqa: F811
    doc = example("auslagen", slug, min_clubforge="0.1.0")
    url = f"/plugins/{slug}/{doc['version']}/app.js"

    def put(code: str) -> None:
        ok(upload_zip(client, doc, {**pages(doc), "app.js": code}), 201)
        service = {"service_url": URL} if doc["service"]["mode"] == "external" else {}
        ok(call(client, "POST", f"/{slug}/approve", json={"scopes": doc["scopes"], "groups_bound": True, **service}))

    put("alt")
    old = client.get(url)
    assert (old.status_code, old.text) == (200, "alt")
    same = {"If-None-Match": old.headers["etag"]}
    assert client.get(url, headers=same).status_code == 304
    ok(call(client, "DELETE", f"/{slug}"))
    assert client.get(url, headers=same).status_code == 404
    put("neu")
    new = client.get(url, headers=same)
    assert (new.status_code, new.text) == (200, "neu")


def test_liste_der_app_nennt_die_eigenen_zustimmungen(client, api, web, slug):  # noqa: F811
    install(client, member_plugin(slug))
    agree(api, "identity", "commitments:read")

    def mine(member) -> list[str]:
        return next(p["consent"] for p in ok(client.get("/api/v1/plugins", headers=web(member))) if p["slug"] == slug)

    assert mine(MIA) == ["commitments:read", "identity"] and mine(OLE) == []
