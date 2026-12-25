"""Sammlungen der Plugins über REST, Dienst und Command (plugins/records.py, Schnittstellen § 4 bis 7). Die Rechte in
der Datenbank prüft test_plugin_records_db.py."""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from clubforge import db, integrations, lifecycle
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.plugins import records, registry
from clubforge.plugins.session import PluginUser

from .conftest import POWERSYNC, token_for
from .syncclient import sync_until
from .test_content import words  # noqa: F401
from .test_integrations import (  # noqa: F401
    api,
    deliveries,
    enqueue,
    fake_event,
    go,
    one,
    receiver,
    stored_event,
    wait_webhooks_consumed,
)
from .test_plugin_records_db import coll, consent, manifest
from .test_plugin_web import as_api, execute, handoff  # noqa: F401
from .test_plugins_registry import ADA, KASSE, MIA, OLE, PIA, SCHWIMMEN, TOM, _clean, ctx, insert, slug  # noqa: F401
from .test_privacy import make_member

FORM = {"id": "f", "type": "ui.form", "title": {"de": "Probe"}, "fields": [
    {"field": "text", "label": {"de": "Text"}, "kind": "text"},
    {"field": "wer", "label": {"de": "Wer"}, "kind": "member"}]}


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    """Beleg an der Person (nur Kasse und Dienst), Notiz am Verein (alle, auf den Geräten), Liste an der Gruppe"""
    doc = manifest(slug, {
        "beleg": coll("member", ["author", "role:kasse", "plugin"], ["author", "plugin"]),
        "notiz": coll("club", ["viewers"], ["author", "plugin"], True),
        "liste": coll("rudel", ["viewers"], ["author", "editors"]),
    }, blocks=[{**FORM, "id": f"f-{c}", "collection": c} for c in ("beleg", "notiz", "liste")])
    pid, aid = insert(owner, doc, [], roles=(("kasse", None, TOM),))
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    return pid, aid, raw


def call(client, who: UUID | str, method: str, slug: str, path: str, **kw):  # noqa: F811
    token = who if isinstance(who, str) else token_for(who)
    return client.request(method, f"/api/v1/plugins/{slug}/records/{path}",
                          headers={"Authorization": f"Bearer {token}"}, **kw)


def ok(r, status: int = 200):
    assert r.status_code == status, r.text
    return r.json()


def problem(r) -> tuple[int, str]:
    return r.status_code, r.json()["code"]


def person(owner, pid: UUID, m: UUID) -> str:
    with owner.begin() as c:
        return str(registry.subject(c, pid, m))


def command(client, who: UUID, payload: dict, key: UUID | None = None):
    return client.post("/api/v1/commands/ext.submit", json=payload, headers={
        "Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key or uuid7())})


def silent(owner, slug: str, m: UUID, data: dict) -> dict:  # noqa: F811
    """Beleg an der Person, ohne dass ein Formular oder eine Zustimmung sie genannt hätte"""
    with owner.connect() as c:
        u = PluginUser(registry.require(c, slug), m, "app")
    with records.app_tx(u) as c:
        return {"id": str(records.create(c, u, "beleg", records.Owner("member", m), data)[0].id),
                "collection": "beleg"}


def revoke(owner, pid: UUID, m: UUID) -> None:
    execute(owner, "DELETE FROM plugin_consent WHERE plugin_id = :p AND member_id = :m", p=pid, m=m)


ME = {"type": "member"}
CLUB = {"type": "club"}


# ---------------------------------------------------------------- Anlegen, lesen, ändern, löschen


def test_ein_datensatz_von_anfang_bis_ende(client, owner, slug, plugin):  # noqa: F811
    for m in (MIA, TOM, OLE, ADA):
        consent(owner, plugin[0], m)
    r = ok(call(client, MIA, "POST", slug, "beleg", json={"owner": ME, "data": {"text": "Fahrt"}}), 201)
    me = person(owner, plugin[0], MIA)
    assert (r["collection"], r["owner"], r["author"], r["mine"], r["version"]) == \
        ("beleg", {"type": "member", "id": me}, me, True, 1)
    assert set(r) == {"id", "collection", "owner", "author", "mine", "data", "version", "created_at", "updated_at"}
    assert r["created_at"].endswith("Z")
    one_ = f"beleg/{r['id']}"
    assert ok(call(client, MIA, "GET", slug, one_)) == r
    assert ok(call(client, TOM, "GET", slug, one_)) == {**r, "mine": False}  # die Kasse
    for other in (OLE, ADA):  # auch der Vereins-Admin nicht
        assert problem(call(client, other, "GET", slug, one_)) == (404, "not_found")
        assert ok(call(client, other, "GET", slug, "beleg"))["records"] == []
    # ändern: nur mit der Fassung, die man kennt
    new = ok(call(client, MIA, "PUT", slug, one_, json={"data": {"text": "Zug"}, "version": 1}))
    assert (new["version"], new["data"]) == (2, {"text": "Zug"})
    assert problem(call(client, MIA, "PUT", slug, one_, json={"data": {}, "version": 1})) == (409, "version_conflict")
    assert problem(call(client, TOM, "PUT", slug, one_, json={"data": {}})) == (403, "forbidden")
    assert problem(call(client, OLE, "PUT", slug, one_, json={"data": {}})) == (404, "not_found")
    assert problem(call(client, MIA, "PUT", slug, one_, json={"data": {}, "owner": CLUB})) == (422, "invalid_owner")
    assert problem(call(client, MIA, "DELETE", slug, one_, params={"version": 1})) == (409, "version_conflict")
    assert problem(call(client, TOM, "DELETE", slug, one_)) == (403, "forbidden")
    assert ok(call(client, MIA, "DELETE", slug, one_, params={"version": 2})) == {}
    assert problem(call(client, MIA, "GET", slug, one_)) == (404, "not_found")


def test_sync_sammlung_liegt_in_extension_record(client, owner, slug, plugin):  # noqa: F811
    for m in (MIA, OLE):
        consent(owner, plugin[0], m)
    r = ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": {"text": "a"}}), 201)
    row = one(owner, "SELECT namespace, type, key, author_id, aud_club FROM extension_record WHERE id = :i", i=r["id"])
    assert row[:] == (slug, "notiz", r["id"], MIA, True) and r["owner"] == {"type": "club"}
    # wer es war, sehen andere nicht: Es steht auch auf keinem fremden Gerät
    assert ok(call(client, OLE, "GET", slug, f"notiz/{r['id']}")) == {**r, "author": None, "mine": False}
    assert ok(call(client, MIA, "GET", slug, "notiz"))["records"] == [r]
    put = ok(call(client, MIA, "PUT", slug, f"notiz/{r['id']}", json={"data": {"text": "b"}, "version": 1}))
    assert put["version"] == 2
    assert problem(call(client, MIA, "PUT", slug, f"notiz/{r['id']}", json={"data": {}, "version": 1}))[0] == 409
    assert ok(call(client, MIA, "DELETE", slug, f"notiz/{r['id']}")) == {}
    assert ok(call(client, MIA, "GET", slug, "notiz"))["records"] == []


@pytest.mark.parametrize("name", ["beleg", "notiz"])
def test_key_legt_nur_einmal_an(client, owner, slug, plugin, name):  # noqa: F811
    """Auch nach dem Neuladen (andere `id` der Brücke) und gleichzeitig; ohne Zustimmung: test_plugin_records_page.py"""
    for m in (MIA, OLE):
        consent(owner, plugin[0], m)
    own = ME if name == "beleg" else CLUB

    def add(who=MIA, text_: str = "x", key: str = "k-1", to: str = name, body: dict | None = None):
        return call(client, who, "POST", slug, to,
                    json={"id": str(uuid7()), "key": key, "owner": own, "data": {"text": text_}, **(body or {})})

    with ThreadPoolExecutor(4) as pool:
        got = list(pool.map(lambda _: add(), range(4)))
    assert sorted(r.status_code for r in got) == [200, 200, 200, 201]
    first = got[0].json()
    assert all(r.json() == first for r in got) and UUID(first["id"]).version == 8
    # ein anderer Inhalt ändert nichts, und die Seite erfährt es
    assert problem(add(text_="y")) == (409, "record_key_used")
    assert ok(call(client, MIA, "GET", slug, f"{name}/{first['id']}"))["data"] == {"text": "x"}
    # andere Person, anderer Schlüssel: eigene Datensätze, niemand erfährt vom Schlüssel der anderen
    others = [ok(add(OLE), 201), ok(add(OLE, key="k-2", text_="y"), 201), ok(add(key="k-2"), 201)]
    assert len({first["id"], *(r["id"] for r in others)}) == 4
    n = one(owner, """SELECT count(*) FROM domain_event WHERE type = 'ExtensionSubmitted'
                      AND payload->>'record_id' = :i""", i=first["id"])[0]
    assert n == 1
    # die erste Antwort ging verloren, als es den Schlüssel noch nicht gab: zählt über die `id`
    rid = str(uuid7())
    ok(call(client, MIA, "POST", slug, name, json={"id": rid, "owner": own, "data": {"text": "x"}}), 201)
    assert ok(add(key="k-3", body={"id": rid}), 200)["id"] == rid
    assert problem(add(key="k-3", text_="y", body={"id": rid})) == (409, "record_key_used")


@pytest.fixture
def kasten(owner, slug):  # noqa: F811
    """Was die Person nur schreibt: am Verein liest die Kasse, an der Gruppe (auf den Geräten) nur, wer dabei ist"""
    doc = manifest(slug, {"kasten": coll("club", ["role:kasse"], ["author", "role:kasse"]),
                          "aushang": coll("rudel", ["viewers"], ["role:kasse"], True)})
    pid, _ = insert(owner, doc, [], roles=(("kasse", None, TOM), ("kasse", None, ADA)))
    for m in (MIA, TOM, ADA):
        consent(owner, pid, m)
    return pid


@pytest.mark.parametrize("by", [{}, {"key": "k"}], ids=["id", "key"])
def test_wiederholen_verraet_nichts_ueber_unlesbares(client, owner, slug, kasten, by):  # noqa: F811
    """Sonst fragte die Seite mit geratenem Inhalt ab, was die Rolle inzwischen eingetragen hat"""
    rid = str(uuid7())

    def add(data: dict):
        # mit `key` nach dem Neuladen, also unter einer neuen `id`
        return call(client, MIA, "POST", slug, "kasten",
                    json={"id": str(uuid7()) if by else rid, **by, "owner": CLUB, "data": data})

    made = ok(add({"text": "offen"}), 201)
    guess = ({"text": "offen"}, {"text": "bezahlt"}, {"text": "abgelehnt"})
    before = [add(d) for d in guess]
    ok(call(client, TOM, "PUT", slug, f"kasten/{made['id']}", json={"data": {"text": "bezahlt"}}))
    got = before + [add(d) for d in guess]
    assert {(r.status_code, r.text) for r in got} == {(409, got[0].text)}
    assert problem(got[0]) == (409, "record_id_taken")


def test_geloeschtes_klingt_wie_unlesbares(client, owner, slug, kasten):  # noqa: F811
    """Mit `sync` bleibt die Zeile stehen: Auch das Löschen durch andere erfährt nicht, wer nicht lesen darf"""
    with owner.connect() as c:
        group = c.execute(text("""SELECT r.id FROM rudel r WHERE r.visibility <> 'private' AND r.archived_at IS NULL
                                  AND r.kind <> 'all_members' AND NOT EXISTS (SELECT 1 FROM rudel_membership m
                                    WHERE m.rudel_id = r.id AND m.member_id = :t) LIMIT 1"""), {"t": TOM}).scalar_one()
    body = {"key": "k", "owner": {"type": "rudel", "id": str(group)}, "data": {"text": "x"}}
    r = ok(call(client, TOM, "POST", slug, "aushang", json=body), 201)
    assert problem(call(client, TOM, "GET", slug, f"aushang/{r['id']}")) == (404, "not_found")
    assert problem(call(client, TOM, "POST", slug, "aushang", json=body)) == (409, "record_id_taken")
    execute(owner, "UPDATE extension_record SET deleted_at = now() WHERE id = :i", i=r["id"])
    assert problem(call(client, TOM, "POST", slug, "aushang", json=body)) == (409, "record_id_taken")


def test_key_und_geloeschtes(client, owner, slug, plugin):  # noqa: F811
    """Ohne `sync` ist der Schlüssel danach wieder frei; mit `sync` bleibt die gelöschte Zeile 30 Tage stehen."""
    consent(owner, plugin[0], MIA)
    for name, own in (("beleg", ME), ("notiz", CLUB)):
        body = {"key": "k", "owner": own, "data": {"text": "x"}}
        r = ok(call(client, MIA, "POST", slug, name, json=body), 201)
        ok(call(client, MIA, "DELETE", slug, f"{name}/{r['id']}"))
        again = call(client, MIA, "POST", slug, name, json=body)
        if name == "beleg":
            assert ok(again, 201)["version"] == 1
        else:
            assert problem(again) == (409, "record_key_used")
            assert ok(call(client, MIA, "GET", slug, name))["records"] == []


@pytest.mark.parametrize("key", ["", "a b", "ä", "a/b", "x" * 65, 1, "a\n"])
def test_unzulaessiger_key(client, slug, plugin, key):  # noqa: F811
    body = {"key": key, "owner": CLUB, "data": {"text": "x"}}
    assert problem(call(client, MIA, "POST", slug, "notiz", json=body)) == (422, "invalid_input")


@pytest.mark.parametrize("name", ["beleg", "notiz"])
def test_wiederholen_ist_gefahrlos_und_verraet_nichts(client, owner, slug, plugin, name):  # noqa: F811
    """Ohne Zustimmung: test_plugin_records_page.py"""
    for m in (MIA, OLE):
        consent(owner, plugin[0], m)
    own = ME if name == "beleg" else CLUB
    body = {"id": str(uuid7()), "owner": own, "data": {"text": "x"}}
    first = ok(call(client, MIA, "POST", slug, name, json=body), 201)
    assert ok(call(client, MIA, "POST", slug, name, json=body), 200) == first
    answers = [call(client, MIA, "POST", slug, name, json={**body, "data": {"text": "y"}}),
               call(client, OLE, "POST", slug, name, json=body)]
    assert {problem(a) for a in answers} == {(409, "record_id_taken")}
    assert answers[0].json() == answers[1].json()  # kein Hinweis, wem er gehört
    assert problem(call(client, MIA, "POST", slug, name, json={**body, "id": str(uuid4())})) == (422, "invalid_record")
    n = one(owner, """SELECT count(*) FROM domain_event WHERE type = 'ExtensionSubmitted'
                      AND payload->>'record_id' = :i""", i=body["id"])[0]
    assert n == 1


def test_gleichzeitige_wiederholung(client, owner, slug, plugin):  # noqa: F811
    """Browser wiederholen einen POST nach einem Abriss selbst, auch während der erste noch läuft."""
    consent(owner, plugin[0], MIA)
    for name, own in (("beleg", ME), ("notiz", CLUB)):
        body = {"id": str(uuid7()), "owner": own, "data": {"text": "x"}}
        with ThreadPoolExecutor(6) as pool:
            got = list(pool.map(lambda _: call(client, MIA, "POST", slug, name, json=body), range(6)))  # noqa: B023
        assert sorted(r.status_code for r in got) == [200] * 5 + [201], [r.text for r in got]
        assert len({r.text for r in got}) == 1


def test_besitzer(client, slug, plugin):  # noqa: F811
    def post(who, name, own):
        return call(client, who, "POST", slug, name, json={"owner": own, "data": {}})

    for bad in ({"type": "rudel", "id": str(KASSE)}, {"type": "rudel", "id": str(uuid7())}, {"type": "rudel"}, CLUB):
        assert problem(post(ADA, "liste", bad)) == (422, "invalid_owner"), bad  # privat klingt wie unbekannt
    assert problem(post(MIA, "beleg", {"type": "member", "id": str(MIA)})) == (422, "invalid_owner")  # keine Kennung
    assert problem(post(MIA, "gibt-es-nicht", CLUB)) == (404, "collection_not_found")
    assert ok(post(ADA, "liste", {"type": "rudel", "id": str(SCHWIMMEN)}), 201)["owner"]["id"] == str(SCHWIMMEN)


def test_an_einer_anderen_person_legt_niemand_etwas_an(client, owner, slug, plugin):  # noqa: F811
    consent(owner, plugin[0], OLE)
    ole = {"type": "member", "id": person(owner, plugin[0], OLE)}
    for who in (MIA, TOM):
        r = call(client, who, "POST", slug, "beleg", json={"owner": ole, "data": {}})
        assert problem(r) == (422, "invalid_owner")


def test_liste_blaettert_und_filtert(client, owner, slug, plugin):  # noqa: F811
    for m in (MIA, OLE, TOM):
        consent(owner, plugin[0], m)
    ids = [ok(call(client, w, "POST", slug, "beleg", json={"owner": ME, "data": {"text": str(n)}}), 201)["id"]
           for n, w in enumerate((MIA, OLE, MIA, TOM, OLE))]
    first = ok(call(client, TOM, "GET", slug, "beleg", params={"limit": 2}))
    second = ok(call(client, TOM, "GET", slug, "beleg", params={"limit": 2, "cursor": first["next_cursor"]}))
    third = ok(call(client, TOM, "GET", slug, "beleg", params={"limit": 2, "cursor": second["next_cursor"]}))
    got = [r["id"] for p in (first, second, third) for r in p["records"]]
    assert got == ids[::-1] and third["next_cursor"] is None
    assert [r["id"] for r in ok(call(client, TOM, "GET", slug, "beleg", params={"mine": True}))["records"]] == [ids[3]]
    mine = ok(call(client, OLE, "GET", slug, "beleg"))["records"]
    assert [r["id"] for r in mine] == [ids[4], ids[1]] and all(r["mine"] for r in mine)
    of_mia = {"owner_type": "member", "owner_id": str(MIA), "ids": "member"}
    r = call(client, TOM, "GET", slug, "beleg", params=of_mia)
    assert [x["id"] for x in ok(r)["records"]] == [ids[2], ids[0]]
    assert len(ok(call(client, TOM, "GET", slug, "beleg", params={"owner_type": "member"}))["records"]) == 1
    assert problem(call(client, TOM, "GET", slug, "beleg", params={"cursor": "quatsch"})) == (422, "invalid_cursor")
    assert problem(call(client, TOM, "GET", slug, "beleg", params={"owner_type": "club"})) == (422, "invalid_owner")


# ---------------------------------------------------------------- Inhalt und Grenzen


def test_schema_und_groesse(client, slug, plugin):  # noqa: F811
    r = call(client, MIA, "POST", slug, "beleg", params={"ids": "member"},
             json={"owner": ME, "data": {"text": 1, "fremd": 2}})
    assert problem(r) == (422, "invalid_record") and {i["path"] for i in r.json()["issues"]} == {"/text", "/fremd"}


def test_knapp_gueltiger_sync_datensatz_ist_kein_serverfehler(client, owner, slug):  # noqa: F811
    """`validate` misst kompaktes JSON, der CHECK von `extension_record` jsonb als Text mit Leerzeichen."""
    many = {f"f{n}": {"type": "string"} for n in range(60)}
    c = {**coll("club", ["viewers"], ["author"], True), "schema": {"type": "object", "properties": many}}
    insert(owner, manifest(slug, {"notiz": c}), [])
    data = {f: "x" * 260 for f in many}
    data["f0"] += "x" * (16_384 - len(json.dumps(data, separators=(",", ":"))))
    assert len(json.dumps(data, separators=(",", ":"))) == 16_384
    r = call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": data})
    assert problem(r) == (422, "invalid_record") and r.json()["issues"][0]["path"] == ""
    payload = {"plugin": slug, "collection": "notiz", "id": str(uuid7()), "owner_type": "club", "data": data}
    assert problem(command(client, MIA, payload)) == (422, "invalid_record")
    data["f0"] = data["f0"][:-200]
    ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": data}), 201)


def test_grenzen_je_plugin(owner, slug, plugin, as_api, monkeypatch):  # noqa: F811
    from clubforge.errors import Problem
    from clubforge.plugins.session import PluginUser

    with owner.connect() as c:
        u = PluginUser(registry.require(c, slug), MIA, "app")

    def put(name: str, n: str = "x", **kw):
        with records.app_tx(u) as c:
            own = records.Owner("member", MIA) if name == "beleg" else records.Owner("club")
            return records.put(c, u, name, own, {"text": n}, **kw)

    r = put("beleg")
    monkeypatch.setattr(records, "MAX_ROWS", 1)
    with pytest.raises(Problem, match="Höchstens 1 Datens") as e:
        put("beleg")
    assert e.value.code == "quota_exceeded"
    assert put("beleg", "yy", id=r.id, version=1).version == 2  # Ändern geht weiter
    monkeypatch.setattr(records, "MAX_ROWS", 10)
    monkeypatch.setattr(records, "MAX_BYTES", 20)
    with pytest.raises(Problem) as e:
        put("beleg", "z" * 20)
    assert e.value.code == "quota_exceeded"
    monkeypatch.setattr(integrations, "MAX_PER_OWNER", 1)
    put("notiz")
    with pytest.raises(Problem) as e:
        put("notiz")
    assert e.value.code == "quota_exceeded"


def test_schreibsperre_nur_wenn_andere_mitlesen(client, owner, slug, plugin):  # noqa: F811
    sid = uuid7()
    execute(owner, """INSERT INTO member_sanction (id, member_id, kind, until, created_by, reason)
                      VALUES (:i, :m, 'mute', now() + interval '1 hour', :a, 'Pytest')""", i=sid, m=OLE, a=ADA)
    try:
        app = {"ids": "member"}
        r = call(client, OLE, "POST", slug, "notiz", params=app, json={"owner": CLUB, "data": {}})
        assert problem(r) == (403, "muted")
        ok(call(client, OLE, "POST", slug, "beleg", params=app, json={"owner": ME, "data": {}}), 201)
    finally:
        execute(owner, "DELETE FROM member_sanction WHERE id = :i", i=sid)


def test_ohne_identitaet_kein_datensatz(client, owner, slug):  # noqa: F811
    insert(owner, manifest(slug, {}, identity="none"), [])  # Sammlungen lässt das Manifest dann nicht zu
    assert problem(call(client, MIA, "GET", slug, "stand")) == (409, "identity_none")
    payload = {"plugin": slug, "collection": "stand", "id": str(uuid7()), "owner_type": "club", "data": {}}
    assert problem(command(client, MIA, payload)) == (409, "identity_none")


# ---------------------------------------------------------------- Personen


def test_app_sieht_mitglieder_das_plugin_kennungen(client, owner, slug, plugin, as_api):  # noqa: F811
    ole, me = person(owner, plugin[0], OLE), person(owner, plugin[0], MIA)
    for m in (MIA, OLE):
        consent(owner, plugin[0], m)
    r = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"},
                json={"owner": ME, "data": {"wer": str(OLE)}}), 201)
    assert (r["data"]["wer"], r["author"], r["owner"]["id"]) == (str(OLE), str(MIA), str(MIA))
    path = f"beleg/{r['id']}"
    b = ok(call(client, MIA, "GET", slug, path))
    assert (b["data"]["wer"], b["author"], b["owner"]["id"]) == (ole, me, me)
    # zurückgeschrieben wird die Kennung, gespeichert die Person
    new = ok(call(client, MIA, "PUT", slug, path, json={"owner": b["owner"], "data": b["data"], "version": 1}))
    assert new["data"]["wer"] == ole
    assert one(owner, "SELECT data->>'wer' FROM plugin_record WHERE id = :i", i=r["id"])[0] == str(OLE)
    for params, value in (({}, str(OLE)), ({"ids": "member"}, ole), ({}, str(uuid7()))):
        x = call(client, MIA, "POST", slug, "beleg", params=params, json={"owner": ME, "data": {"wer": value}})
        assert problem(x) == (422, "unknown_person")
    # die Seite im Browser des Handys darf nie Mitglieds-IDs verlangen
    s = handoff(slug)
    assert ok(call(client, s, "GET", slug, path))["author"] == me
    assert problem(call(client, s, "GET", slug, path, params={"ids": "member"})) == (403, "forbidden")
    assert problem(call(client, s, "POST", slug, "beleg", params={"ids": "member"},
                        json={"owner": ME, "data": {}})) == (403, "forbidden")


def test_kennung_nur_mit_formular_oder_zustimmung(client, owner, slug, plugin, receiver, as_api):  # noqa: F811
    """Wer ein Formular der App abschickt, nennt sich damit dem Dienst, sonst niemanden. Eine Plugin-Seite und
    Datensätze von ihr nennen nur, wer zugestimmt hat."""
    pid, aid, token = plugin
    data = {"owner": ME, "data": {"wer": str(OLE)}}
    form = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"}, json=data), 201)
    bridge = silent(owner, slug, MIA, {"text": "x"})
    note = {"plugin": slug, "collection": "notiz", "id": str(uuid7()), "owner_type": "club", "data": {"text": "n"}}
    assert command(client, MIA, note).status_code == 202
    flags = "SELECT from_form FROM {} WHERE id = :i"
    assert [one(owner, flags.format(t), i=i)[0] for t, i in (
        ("plugin_record", form["id"]), ("plugin_record", bridge["id"]), ("extension_record", note["id"]))] == \
        [True, False, True]
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE plugin_id = :p", p=pid)[0] == 0  # noch fragt niemand

    def seen(r: dict) -> tuple:
        return r["author"], r["owner"]["id"], r["data"].get("wer"), r["mine"]

    for who in (MIA, handoff(slug)):
        for r in (form, bridge):
            assert problem(call(client, who, "GET", slug, f"beleg/{r['id']}")) == (403, "consent_required")
    assert seen(ok(call(client, TOM, "GET", slug, f"beleg/{form['id']}"))) == (None, None, None, None)
    assert seen(ok(call(client, MIA, "GET", slug, f"beleg/{form['id']}", params={"ids": "member"})))[:3] == \
        (str(MIA), str(MIA), str(OLE))

    def service() -> dict:
        return {r["id"]: seen(r)[:3] for r in ok(api(client, token, "GET", "/plugin/records/beleg"))["records"]}

    got = service()
    me = person(owner, pid, MIA)
    assert got == {form["id"]: (me, me, None), bridge["id"]: (None, None, None)}
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, :u, :s, '{ExtensionSubmitted}')""", i=sid, a=aid,
            u=f"http://127.0.0.1:{receiver.port}/s/200/x", s=integrations.webhooks.encrypt("x"))

    def webhook(r: dict) -> str | None:
        p = one(owner, """SELECT payload FROM domain_event WHERE type = 'ExtensionSubmitted'
                          AND payload->>'record_id' = :i ORDER BY id DESC LIMIT 1""", i=r["id"])[0]
        e = fake_event("ExtensionSubmitted", UUID(r["id"]), p)
        enqueue(owner, e)
        return next(d for d in deliveries(owner, sid) if d.event_id == e.id).payload["data"].get("person")

    assert (webhook(form), webhook(bridge)) == (me, None)
    # über die Brücke geändert ändert nichts, mit dem Formular der App nennt sie sich
    change = {"data": {"text": "y"}}
    consent(owner, pid, MIA)
    ok(call(client, MIA, "PUT", slug, f"beleg/{bridge['id']}", json=change))
    revoke(owner, pid, MIA)
    assert service()[bridge["id"]][0] is None
    ok(call(client, MIA, "PUT", slug, f"beleg/{bridge['id']}", params={"ids": "member"}, json=change))
    assert service()[bridge["id"]][0] == me and webhook(bridge) == me
    consent(owner, pid, OLE)
    ole = person(owner, pid, OLE)
    assert service()[form["id"]] == (me, me, ole)
    assert seen(ok(call(client, TOM, "GET", slug, f"beleg/{form['id']}"))) == (None, None, ole, None)


def test_nicht_genannte_person_bleibt_beim_zurueckschreiben(client, owner, slug, plugin):  # noqa: F811
    consent(owner, plugin[0], MIA)
    r = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"},
                json={"owner": ME, "data": {"wer": str(OLE), "text": "a"}}), 201)
    path, stored = f"beleg/{r['id']}", "SELECT data->>'wer' FROM plugin_record WHERE id = :i"
    b = ok(call(client, MIA, "GET", slug, path))
    assert b["data"] == {"wer": None, "text": "a"}
    ok(call(client, MIA, "PUT", slug, path, json={"owner": b["owner"], "data": {**b["data"], "text": "b"}}))
    assert one(owner, stored, i=r["id"])[0] == str(OLE)
    ok(api(client, plugin[2], "PUT", f"/plugin/records/{path}", json={"data": {**b["data"], "text": "c"}}))
    assert one(owner, stored, i=r["id"])[0] == str(OLE)
    # auch die Person, an der er hängt: unverändert zurückgeschrieben, vom Dienst wie von der Kasse
    s = ok(api(client, plugin[2], "GET", f"/plugin/records/{path}"))
    unnamed = {"owner": {"type": "member", "id": None}, "data": {**s["data"], "text": "e"}}
    ok(api(client, plugin[2], "PUT", f"/plugin/records/{path}", json=unnamed))
    assert problem(api(client, plugin[2], "PUT", f"/plugin/records/beleg/{uuid7()}", json=unnamed)) == \
        (404, "not_found")
    assert problem(api(client, plugin[2], "PUT", f"/plugin/records/{path}", json={**unnamed, "owner": ME})) == \
        (422, "invalid_owner")
    ok(call(client, MIA, "PUT", slug, path, json={"data": {"text": "d"}}))
    assert one(owner, stored, i=r["id"])[0] is None


def test_karte_an_einer_person_nennt_sie_nur_mit_zustimmung(client, owner, slug, plugin):  # noqa: F811
    pid, _, token = plugin
    ole = person(owner, pid, OLE)
    path, body = f"/ext/{slug}/karte/k", {"owner_type": "member", "owner_id": ole, "data": {"n": 1}}
    # ohne Zustimmung wie eine erfundene Kennung
    refused = [api(client, token, "PUT", path, json={**body, "owner_id": i}) for i in (ole, str(uuid7()), str(OLE))]
    assert {(r.status_code, r.text) for r in refused} == {(422, refused[1].text)}
    consent(owner, pid, OLE)
    assert ok(api(client, token, "PUT", path, json=body))["owner_id"] == ole
    assert one(owner, "SELECT owner_id FROM extension_record WHERE namespace = :s", s=slug)[0] == OLE
    revoke(owner, pid, OLE)
    assert ok(api(client, token, "GET", f"/ext/{slug}"))["records"][0]["owner_id"] is None


def test_unbekannte_kennung_ohne_zustimmung(client, owner, slug, as_api):  # noqa: F811
    """Ein `null` lässt sich keiner Person zuordnen: Wer nicht zugestimmt oder widerrufen hat, ist für das Plugin eine
    erfundene Kennung, beim Filtern, Anlegen und Ändern, in Besitzer und Personenfeld, auch mit falscher Fassung."""
    rights = ["author", "role:kasse", "plugin"]
    pid, aid = insert(owner, manifest(slug, {"beleg": coll("member", rights, rights)},
                                      blocks=[{**FORM, "collection": "beleg"}]), [], roles=(("kasse", None, TOM),))
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    rid = silent(owner, slug, MIA, {"text": "x"})["id"]
    mia, invented = person(owner, pid, MIA), str(uuid4())
    page = handoff(slug, TOM)

    def answers(who, s: str) -> list[tuple[int, str]]:
        own = {"type": "member", "id": s}

        def send(method: str, path: str, **kw):
            if who == "dienst":
                return api(client, raw, method, f"/plugin/records/{path}", **kw)
            return call(client, who, method, slug, path, **kw)

        new = ("PUT", f"beleg/{uuid7()}") if who == "dienst" else ("POST", "beleg")
        got = [send("GET", "beleg", params={"owner_type": "member", "owner_id": s}),
               send(*new, json={"owner": own, "data": {}}),
               send("PUT", f"beleg/{rid}", json={"owner": own, "data": {}, "version": 99}),
               send("PUT", f"beleg/{rid}", json={"data": {"wer": s}, "version": 99}),
               send("PUT", f"beleg/{uuid7()}", json={"owner": own, "data": {}, "version": 1})]
        return [(r.status_code, r.text) for r in got]

    everyone = (TOM, page, "dienst", MIA)  # auch die eigene Kennung kennt ihre Seite noch nicht
    for who in everyone:
        a = answers(who, mia)
        assert a == answers(who, invented) and {c for c, _ in a} == {422}, who
    consent(owner, pid, MIA)
    for who in everyone:
        assert [c for c, _ in answers(who, mia)] == [200, 200 if who == "dienst" else 201, 409, 409, 404], who
    revoke(owner, pid, MIA)
    for who in everyone:
        assert answers(who, mia) == answers(who, invented), who
    # ein abgelaufenes Ja zählt auch nicht
    consent(owner, pid, MIA)
    execute(owner, "UPDATE plugin_consent SET expires_at = now() - interval '1 minute' WHERE plugin_id = :p", p=pid)
    assert answers(TOM, mia) == answers(TOM, invented)
    # mit dem Formular der App kennt sie der Dienst, die Seite nicht; mit dem Datensatz endet das
    form = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)
    assert [c for c, _ in answers("dienst", mia)][:1] == [200] and answers(TOM, mia) == answers(TOM, invented)
    ok(call(client, MIA, "DELETE", slug, f"beleg/{form['id']}", params={"ids": "member"}))
    assert answers("dienst", mia) == answers("dienst", invented)


def test_knopf_nennt_die_person_dem_dienst(client, owner, slug, plugin):  # noqa: F811
    pid, aid, token = plugin
    mia = person(owner, pid, MIA)
    body = {"owner_type": "member", "owner_id": mia, "data": {"n": 1}}
    path, sid = f"/ext/{slug}/karte/k", uuid7()
    assert problem(api(client, token, "PUT", path, json=body)) == (422, "invalid_owner")
    wait_webhooks_consumed(owner, press(client, token, slug, MIA))  # Abo erst danach: nichts geht an example.org
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, 'https://example.org/x', 'x', '{ExtensionAction}')""", i=sid, a=aid)
    # auch an der Karte einer anderen Person: Die hat nichts gedrückt und bleibt ungenannt
    for thing in (MIA, OLE):
        enqueue(owner, fake_event("ExtensionAction", uuid7(), {
            "account_id": str(aid), "namespace": slug, "type": "ui.card", "key": "k", "owner_type": "member",
            "owner_id": str(thing), "action": "los", "member_id": str(MIA)}))
    sent = [d.payload["data"] for d in deliveries(owner, sid)]
    assert {(d["person"], d["owner_id"]) for d in sent} == {(mia, mia), (mia, None)}
    assert not {str(MIA), str(OLE)} & set(re.findall(r"[0-9a-f-]{36}", json.dumps(sent)))
    # annehmen ja, von sich aus nennen nur mit Zustimmung
    assert ok(api(client, token, "PUT", path, json=body))["owner_id"] is None
    assert one(owner, "SELECT owner_id FROM extension_record WHERE namespace = :s AND type = 'karte'", s=slug)[0] == MIA
    # Widerruf nimmt auch das zurück
    consent(owner, pid, MIA)
    revoke(owner, pid, MIA)
    assert problem(api(client, token, "PUT", path, json=body)) == (422, "invalid_owner")
    assert {r["owner_id"] for r in ok(api(client, token, "GET", f"/ext/{slug}"))["records"]} == {None}


def press(client, token: str, slug: str, who: UUID) -> UUID:  # noqa: F811
    r = ok(api(client, token, "PUT", f"/ext/{slug}/ui.card/knopf", json={
        "owner_type": "club", "data": {"v": 1, "title": "Karte", "button": {"label": "Los", "action": "los"}}}))
    done = client.post("/api/v1/commands/ext.action", json={"record_id": r["id"], "action": "los"},
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(uuid7())})
    assert done.status_code == 202, done.text
    return UUID(r["id"])


def test_bezug_aus_formular_und_knopf_beenden(client, owner, slug, plugin, as_api):  # noqa: F811
    """Auch wer nie zugestimmt hat, kann beenden, dass der Dienst die Kennung kennt; nur für sich selbst."""
    pid, aid, token = plugin
    mia, ole = person(owner, pid, MIA), person(owner, pid, OLE)
    listed = "/plugin/records/beleg"

    def known(s: str) -> bool:
        return api(client, token, "GET", listed, params={"owner_type": "member", "owner_id": s}).status_code == 200

    def forget(who: UUID) -> bool:
        with db.tx(who) as c:
            return records.forget_me(c, pid)

    def forms() -> None:
        for who in (MIA, OLE):
            ok(call(client, who, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)

    assert forget(MIA) is False and not known(mia)
    for act in (forms, lambda: [press(client, token, slug, who) for who in (MIA, OLE)]):
        act()
        assert known(mia) and known(ole)
        assert forget(MIA) is True and forget(MIA) is False
        assert not known(mia) and known(ole)
    authors = {r["author"] for r in ok(api(client, token, "GET", listed))["records"]}
    assert authors == {None, ole}  # der Datensatz bleibt, ohne Namen
    events = "SELECT payload FROM domain_event WHERE type = 'ConsentRevoked' AND payload->>'plugin_id' = :p"
    with owner.connect() as c:
        got = c.execute(text(events), {"p": str(pid)}).scalars().all()
    assert got == [{"plugin_id": str(pid), "member_id": str(MIA), "kind": "actions", "scope": None}] * 2
    # eine Zustimmung bleibt davon unberührt; eine Plugin-Seite kann es nicht auslösen
    forms()
    consent(owner, pid, MIA)
    with db.tx(MIA) as c:
        c.execute(text("SELECT set_config('app.plugin_id', :p, true)"), {"p": str(pid)})
        assert c.execute(text("SELECT cf_plugin_forget_me(:p)"), {"p": pid}).scalar() is False
    assert forget(MIA) is True and known(mia)
    wait_webhooks_consumed(owner, MIA)  # Abo erst danach: nichts geht an example.org
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, 'https://example.org/x', 'x', '{ConsentRevoked}')""", i=sid, a=aid)
    enqueue(owner, fake_event("ConsentRevoked", MIA, got[0]))
    (d,) = deliveries(owner, sid)
    assert d.payload["data"] == {"person": mia, "kind": "actions", "scope": None}


@pytest.mark.parametrize("kind", ["ExtensionSubmitted", "ExtensionDeleted", "ExtensionAction"])
def test_webhook_nennt_bis_zum_widerruf(owner, slug, plugin, kind):  # noqa: F811
    """Über die Brücke geschrieben oder nur Besitzer der Karte: genannt nur, solange die Zustimmung gilt."""
    pid, aid, _ = plugin
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, 'https://example.org/x', 'x', :t)""", i=sid, a=aid, t=[kind])
    action = kind == "ExtensionAction"
    payload = {"account_id": str(aid), "namespace": slug, "type": "ui.card", "key": "k", "owner_type": "member",
               "owner_id": str(MIA), "action": "los", "member_id": str(OLE)} if action else \
        {"plugin_id": str(pid), "collection": "beleg", "record_id": str(uuid7()), "author": str(MIA),
         "from_form": False}

    def named() -> str | None:
        e = fake_event(kind, uuid7(), payload)
        enqueue(owner, e)
        d = next(d for d in deliveries(owner, sid) if d.event_id == e.id).payload
        assert str(MIA) not in json.dumps(d) and str(OLE) not in json.dumps(d)
        return d["data"]["owner_id" if action else "person"]

    assert named() is None
    consent(owner, pid, MIA)
    assert named() == person(owner, pid, MIA)
    revoke(owner, pid, MIA)
    assert named() is None


@pytest.mark.parametrize("how", ["ExtensionSubmitted", "ExtensionDeleted", "ExtensionAction", "bruecke"])
def test_wartende_zustellung_ohne_kennung(owner, slug, plugin, receiver, how):  # noqa: F811
    """Vor jedem Versuch neu: Nach dem Widerruf bzw. `forget_me` geht hinaus, was heute noch erlaubt ist."""
    pid, aid, _ = plugin
    kind, sid = "ExtensionSubmitted" if how == "bruecke" else how, uuid7()
    mia = person(owner, pid, MIA)
    if how == "bruecke":
        consent(owner, pid, MIA)
    else:
        execute(owner, "UPDATE plugin_subject SET acted_at = now() WHERE plugin_id = :p", p=pid)

    def end() -> None:
        if how == "bruecke":
            return revoke(owner, pid, MIA)
        with db.tx(MIA) as c:
            assert records.forget_me(c, pid) is True

    payload = {"account_id": str(aid), "namespace": slug, "type": "ui.card", "key": "k", "owner_type": "member",
               "owner_id": str(MIA), "action": "los", "member_id": str(MIA)} if kind == "ExtensionAction" else \
        {"plugin_id": str(pid), "collection": "beleg", "record_id": str(uuid7()), "author": str(MIA),
         "from_form": how != "bruecke"}
    e = stored_event(owner, kind, uuid7(), payload)
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, :u, :s, :t)""", i=sid, a=aid, s=integrations.webhooks.encrypt("x"), t=[kind],
            u=f"http://127.0.0.1:{receiver.port}/s/500/{sid}")
    enqueue(owner, e)
    (d,) = deliveries(owner, sid)
    assert go(receiver, d.id) == 1  # erster Versuch scheitert beim Dienst
    end()
    (d,) = deliveries(owner, sid)
    assert d.status == "pending" and go(receiver, d.id, now=d.not_before) == 1
    bodies = [json.loads(b) for path, _, b in receiver.got if path.endswith(str(sid))]
    at = e.occurred_at.isoformat(timespec="milliseconds")
    assert [b.get("occurred_at") for b in bodies] == [at, at]  # bleibt trotz neuer Nutzdaten
    sent = [b["data"] for b in bodies]
    assert [x["person"] for x in sent] == [mia, None]
    if kind == "ExtensionAction":
        assert [x["owner_id"] for x in sent] == [mia, None]
    assert deliveries(owner, sid)[0].payload["data"]["person"] is None


def test_geloeschte_zaehlen_mit(client, owner, slug, plugin, as_api, monkeypatch):  # noqa: F811
    """Anlegen und Löschen im Wechsel oder Löschen erfundener IDs häuft nichts unbegrenzt an."""
    pid = plugin[0]

    def cmd(name: str, who: UUID = MIA, id_: UUID | None = None):
        body = {"plugin": slug, "collection": "notiz", "id": id_ or uuid7()}
        with db.tx(who) as c:
            if name == "ext.delete":
                return records.ext_delete(c, who, records.ExtDelete(**body))
            return records.ext_submit(c, who, records.ExtSubmit(**body, owner_type="club", data={"text": "a"}))

    count = "SELECT count(*) FROM extension_record WHERE namespace = :s AND deleted_at IS NOT NULL"
    monkeypatch.setattr(records, "MAX_PER_PERSON", 3)
    kept = cmd("ext.submit")
    gone = cmd("ext.submit")
    assert cmd("ext.delete", id_=UUID(gone["id"]))["deleted"] is True
    for _ in range(3):
        assert cmd("ext.delete")["deleted"] is False
    assert one(owner, count, s=slug)[0] == 2
    with pytest.raises(Problem, match="schon 3 Einträge") as e:
        cmd("ext.submit")
    assert e.value.code == "quota_exceeded"
    cmd("ext.submit", OLE)  # nur diese Person
    assert cmd("ext.delete", id_=UUID(kept["id"]))["deleted"] is True  # Löschen geht immer
    # in der Grenze des Plugins zählen sie auch
    monkeypatch.setattr(integrations, "NS_MAX_ROWS", 4)
    with pytest.raises(Problem, match="gelöschte zählen 30 Tage"):
        cmd("ext.submit", OLE)
    execute(owner, "UPDATE extension_record SET deleted_at = now() - interval '31 days' WHERE namespace = :s "
                   "AND deleted_at IS NOT NULL", s=slug)
    cmd("ext.submit")
    with db.tx(MIA) as c:
        q = text("SELECT by_person FROM cf_plugin_usage(:p, true, 'notiz', 'club', NULL, NULL)")
        n = c.execute(q, {"p": pid}).scalar()
        assert n == 1


def test_ich_selbst_ist_nie_null(client, slug, plugin):  # noqa: F811
    null = {"owner": {"type": "member", "id": None}, "data": {}}
    for params in ({}, {"ids": "member"}):
        assert problem(call(client, MIA, "POST", slug, "beleg", params=params, json=null)) == (422, "invalid_owner")
    ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)


def test_merkmal_fuer_den_hinweis_am_knopf(client, owner, slug, plugin):  # noqa: F811
    """`names_sender` sagt nur, dass die Zeile von einem Plugin mit Identität stammt; niemand setzt es selbst."""
    pid, aid, token = plugin
    path = f"/ext/{slug}/karte/k"
    ok(api(client, token, "PUT", path, json={"owner_type": "club", "data": {"n": 1}}))
    flag = "SELECT names_sender FROM extension_record WHERE namespace = :s"
    assert one(owner, flag, s=slug)[0] is True
    r = api(client, token, "PUT", path, json={"owner_type": "club", "data": {"n": 1}, "names_sender": False})
    assert r.status_code == 422
    execute(owner, "UPDATE extension_record SET names_sender = false WHERE namespace = :s", s=slug)
    assert one(owner, flag, s=slug)[0] is True
    # eine Fassung ohne Identität; ein Konto ohne Plugin
    old = one(owner, "SELECT active_version FROM plugin WHERE id = :p", p=pid)[0]
    new = uuid7()
    execute(owner, """INSERT INTO plugin_version (id, plugin_id, version, manifest, sha256)
                      SELECT :n, plugin_id, '2.0.0', manifest || '{"identity": "none"}', 'x' FROM plugin_version
                      WHERE id = :o""", n=new, o=old)
    for version, want in ((new, False), (old, True)):
        execute(owner, "UPDATE plugin SET active_version = :v WHERE id = :p", v=version, p=pid)
        assert one(owner, flag, s=slug)[0] is want
    with owner.connect() as c:
        c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, data, names_sender)
                          VALUES (:i, 'pytest-ohne-plugin', 'karte', 'k', 'club', '{}', true)"""), {"i": uuid7()})
        assert c.execute(text(flag), {"s": "pytest-ohne-plugin"}).scalar() is False


# ---------------------------------------------------------------- Freigegebene Gruppen


def test_freigabe_begrenzt_anlegen_und_aendern(client, owner, slug):  # noqa: F811
    kinds = {"verein": coll("club", ["viewers"], ["author", "role:kasse"]),
             "liste": coll("rudel", ["viewers"], ["author", "role:kasse"], True),
             "still": coll("rudel", ["role:kasse"], ["author"]),
             "beleg": coll("member", ["author", "role:kasse"], ["author", "role:kasse"])}
    pid, _ = insert(owner, manifest(slug, kinds), [], roles=(("kasse", None, TOM),))
    m, outsider = make_member(owner, "plugin-gruppe"), make_member(owner, "plugin-fremd")
    for x in (m, outsider):
        execute(owner, """INSERT INTO rules_acceptance (id, member_id, rules_version)
                          SELECT :i, :m, max(version) FROM club_rules HAVING max(version) IS NOT NULL""",
                i=uuid7(), m=x)
    execute(owner, "INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :m)", i=uuid7(), r=SCHWIMMEN,
            m=m)
    other = one(owner, "SELECT id FROM rudel WHERE id <> :r AND visibility <> 'private' ORDER BY id LIMIT 1",
                r=SCHWIMMEN)[0]
    group = {"type": "rudel", "id": str(SCHWIMMEN)}
    places, app = {"verein": CLUB, "liste": group, "still": group, "beleg": ME}, {"ids": "member"}

    def post(who, name):
        return call(client, who, "POST", slug, name, params=app, json={"owner": places[name], "data": {}})

    old = {n: ok(post(m, n), 201)["id"] for n in places}  # noch ohne Auswahl
    # Gruppe offen, aber nicht Mitglied: ein verständliches Nein statt „unbekannt“
    assert problem(post(outsider, "liste")) == (403, "forbidden")
    ok(post(outsider, "beleg"), 201)
    execute(owner, "INSERT INTO plugin_group VALUES (:p, :g)", p=pid, g=other)
    # Am Verein geht mit Auswahl nichts, auch nicht mit Rolle; das soll die Seite sagen können
    why = {"verein": "limited_to_groups", "liste": "forbidden", "beleg": "forbidden"}
    for who in (m, TOM):
        for n in ("verein", "liste"):
            assert problem(post(who, n)) == (403, why[n]), (who, n)
    assert problem(post(m, "beleg")) == (403, "forbidden")
    ok(post(TOM, "beleg"), 201)  # die Rolle ersetzt die Mitgliedschaft
    for n in ("verein", "liste", "beleg"):
        assert ok(call(client, m, "GET", slug, f"{n}/{old[n]}", params=app))["mine"] is True
        assert old[n] in [r["id"] for r in ok(call(client, m, "GET", slug, n, params=app))["records"]]
        r = call(client, m, "PUT", slug, f"{n}/{old[n]}", params=app, json={"data": {}})
        assert problem(r) == (403, why[n])
    ok(call(client, TOM, "PUT", slug, f"beleg/{old['beleg']}", json={"data": {"text": "erledigt"}}))
    assert problem(call(client, outsider, "DELETE", slug, f"still/{old['still']}")) == (404, "not_found")
    for n, i in old.items():  # auch, was sie selbst nicht lesen darf
        assert ok(call(client, m, "DELETE", slug, f"{n}/{i}", params=app)) == {}, n
    execute(owner, "INSERT INTO plugin_group VALUES (:p, :g)", p=pid, g=SCHWIMMEN)
    for n in ("liste", "still", "beleg"):
        ok(post(m, n), 201)
    assert problem(post(m, "verein")) == (403, "limited_to_groups")
    assert problem(post(outsider, "beleg")) == (403, "forbidden")


def test_dienst_an_freigegebenen_gruppen(client, owner, slug):  # noqa: F811
    names = {t: coll(t, ["plugin"], ["plugin"]) for t in ("club", "rudel", "member")}
    pid, aid = insert(owner, manifest(slug, names), [])
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    inside = one(owner, """SELECT member_id FROM rudel_membership JOIN member m ON m.id = member_id
                           WHERE rudel_id = :r AND m.status = 'active' ORDER BY 1 LIMIT 1""", r=SCHWIMMEN)[0]
    outside = make_member(owner, "plugin-draussen")
    for m in (inside, outside):
        consent(owner, pid, m)
    owners = {"club": CLUB, "rudel": {"type": "rudel", "id": str(SCHWIMMEN)},
              "member": {"type": "member", "id": person(owner, pid, inside)}}

    def put(name: str, own: dict, rid: UUID):
        return api(client, raw, "PUT", f"/plugin/records/{name}/{rid}", json={"owner": own, "data": {}})

    old = {n: uuid7() for n in owners}
    for n, o in owners.items():
        ok(put(n, o, old[n]))
    execute(owner, "INSERT INTO plugin_group VALUES (:p, :g)", p=pid, g=SCHWIMMEN)
    ok(put("rudel", owners["rudel"], uuid7()))
    ok(put("member", owners["member"], uuid7()))
    stranger = {"type": "member", "id": person(owner, pid, outside)}
    assert problem(put("member", stranger, uuid7())) == (422, "invalid_owner")
    assert problem(put("club", CLUB, uuid7())) == (422, "invalid_owner")
    assert problem(put("club", CLUB, old["club"])) == (403, "limited_to_groups")
    assert len(ok(api(client, raw, "GET", "/plugin/records/club"))["records"]) == 1
    assert ok(api(client, raw, "DELETE", f"/plugin/records/club/{old['club']}")) == {}


def test_ids_member_laesst_sich_nicht_einschleusen(client, slug, plugin):  # noqa: F811
    """Sammlung, ID und Cursor kommen über die Brücke vom Plugin; mehr als ihr Muster geht nicht durch."""
    r = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)
    for path in ("beleg%3Fids=member", "beleg%3fids%3dmember", "beleg%26ids=member", "Beleg", "beleg%0A", "..%2Fbeleg",
                 f"beleg/{r['id']}%3Fids=member", f"beleg/%7B{r['id']}%7D", f"beleg/{r['id'].replace('-', '')}"):
        x = call(client, MIA, "GET", slug, path)
        assert x.status_code in (404, 422) and str(MIA) not in x.text, (path, x.text)
    for params in ({"cursor": "a&ids=member"}, {"cursor": "a?"}, {"ids": "Member"}, {"ids": "subject"}, {"ids": ""}):
        assert problem(call(client, MIA, "GET", slug, "beleg", params=params)) == (422, "invalid_input"), params
    for path in ("beleg", f"beleg/{r['id']}"):
        x = api(client, plugin[2], "GET", f"/plugin/records/{path}", params={"ids": "member"})
        assert problem(x) == (403, "forbidden")
        # ein Diensttoken gilt an den Endpunkten der App gar nicht
        assert call(client, plugin[2], "GET", slug, path, params={"ids": "member"}).status_code == 401


def test_ausgetretene_bleiben_im_alten_datensatz(client, owner, slug, plugin):  # noqa: F811
    m = make_member(owner, "plugin-alt")
    r = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"},
                json={"owner": ME, "data": {"wer": str(m)}}), 201)
    execute(owner, "UPDATE member SET status = 'inactive' WHERE id = :m", m=m)
    change = {"data": {"wer": str(m), "text": "neu"}}
    ok(call(client, MIA, "PUT", slug, f"beleg/{r['id']}", params={"ids": "member"}, json=change))
    x = call(client, MIA, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, **change})
    assert problem(x) == (422, "unknown_person")


def test_kein_leseweg_des_plugins_verraet_mitglieds_ids(client, owner, slug, plugin, receiver, as_api):  # noqa: F811
    """Alles, was beim Plugin ankommt, gegen die IDs aller Mitglieder: Brücke, Browserseite, Dienst, Webhooks,
    Fehler. Auch Felder, die nie als Person gekennzeichnet waren, und Texte, in denen eine ID steht."""
    pid, aid, token = plugin
    with owner.connect() as c:
        members = {str(m) for m in c.execute(text("SELECT id FROM member")).scalars()}
    for m in (MIA, OLE):
        consent(owner, pid, m)
    gone = make_member(owner, "plugin-anonym")
    execute(owner, "UPDATE member SET anonymized_at = now(), status = 'inactive' WHERE id = :m", m=gone)
    members.add(str(gone))
    club = {"wer": str(OLE), "text": f"von {str(TOM).upper()} und {gone}"}
    rows = [ok(call(client, MIA, "POST", slug, c, params={"ids": "member"}, json={"owner": o, "data": club}), 201)
            for c, o in (("beleg", ME), ("notiz", CLUB))]
    raw = f'{{"wer": "{gone}", "text": "{PIA}"}}'  # wie aus einer früheren Fassung
    execute(owner, "UPDATE plugin_record SET data = CAST(:d AS jsonb) WHERE id = :i", d=raw, i=rows[0]["id"])
    page = handoff(slug)
    seen = {}
    for who in (MIA, page):
        for r in rows:
            seen[f"{who}/{r['collection']}"] = call(client, who, "GET", slug, r["collection"])
            seen[f"{who}/{r['id']}"] = call(client, who, "GET", slug, f"{r['collection']}/{r['id']}")
    beleg = f"/plugin/records/beleg/{rows[0]['id']}"
    me = person(owner, pid, MIA)
    card = {"owner_type": "member", "owner_id": me, "data": {"text": str(OLE)}}
    for name, method, path, body in (
            ("liste", "GET", "/plugin/records/beleg", None), ("einer", "GET", beleg, None),
            ("ändern", "PUT", beleg, {"data": {"text": str(TOM)}}), ("karte", "PUT", f"/ext/{slug}/karte/k", card),
            ("karten", "GET", f"/ext/{slug}", None), ("plugin", "GET", "/plugin", None)):
        seen[name] = api(client, token, method, path, **({"json": body} if body else {}))
    assert {k: r.status_code for k, r in seen.items() if r.status_code != 200} == {}
    stored = one(owner, "SELECT owner_id FROM extension_record WHERE namespace = :s AND type = 'karte'", s=slug)
    assert stored[0] == MIA
    seen["fehler"] = call(client, MIA, "POST", slug, "beleg", json={"owner": ME, "data": {"wer": str(OLE)}})
    # Webhooks, wie sie wirklich ankommen
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, :u, :s, :t)""", i=sid, a=aid, u=f"http://127.0.0.1:{receiver.port}/s/200/x",
            s=integrations.webhooks.encrypt("x"), t=["ExtensionSubmitted", "ExtensionAction"])
    card_id = UUID(seen["karte"].json()["id"])
    events = [stored_event(owner, "ExtensionSubmitted", UUID(r["id"]), {
        "plugin_id": str(pid), "collection": r["collection"], "record_id": r["id"], "author": str(MIA)}) for r in rows]
    events.append(stored_event(owner, "ExtensionAction", card_id, {
        "account_id": str(aid), "namespace": slug, "type": "karte", "key": "k", "owner_type": "member",
        "owner_id": str(MIA), "action": "los", "member_id": str(MIA)}))
    for e in events:
        enqueue(owner, e)

    def ours() -> list:  # ohne die echten Ereignisse von oben, die der Worker nachträgt
        by_event = {d.event_id: d for d in deliveries(owner, sid)}
        return [by_event[e.id] for e in events]

    sent = ours()
    assert go(receiver, *[d.id for d in sent]) == 3
    assert [d.status for d in ours()] == ["sent"] * 3
    data = [d.payload["data"] for d in sent]
    # die Notiz liest der Dienst nicht, also erfährt er auch nicht, von wem sie ist
    assert data[0] == {"record_id": rows[0]["id"], "collection": "beleg", "person": me}
    assert data[1] == {"record_id": rows[1]["id"], "collection": "notiz", "person": None}
    assert (data[2]["owner_id"], data[2]["person"]) == (me, me)
    everything = {k: r.text for k, r in seen.items()} | {f"webhook{n}": json.dumps(d.payload) for n, d in
                                                         enumerate(sent)}
    leaks = {k: found for k, v in everything.items()
             if (found := members & {x.lower() for x in re.findall(r"[0-9a-fA-F-]{36}", v)})}
    assert not leaks
    assert ok(call(client, MIA, "GET", slug, "notiz"))["records"][0]["data"]["text"].endswith(" und ")


def test_fremdes_ereignis_erreicht_das_plugin_nicht(owner, slug, plugin):  # noqa: F811
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, 'https://example.org/x', 'x', '{ExtensionSubmitted}')""", i=sid, a=plugin[1])
    enqueue(owner, fake_event("ExtensionSubmitted", uuid7(), {"plugin_id": str(uuid7()), "collection": "beleg",
                                                              "record_id": str(uuid7()), "author": str(MIA)}))
    assert deliveries(owner, sid) == []


# ---------------------------------------------------------------- Dienst


def test_dienst_liest_und_schreibt_nur_mit_recht(client, owner, slug, plugin):  # noqa: F811
    pid, _, token = plugin
    for m in (MIA, OLE):
        consent(owner, pid, m)
    mine = ok(call(client, MIA, "POST", slug, "beleg", json={"owner": ME, "data": {"text": "a"}}), 201)
    assert ok(api(client, token, "GET", "/plugin/records/beleg"))["records"] == [{**mine, "mine": False}]
    r = ok(api(client, token, "PUT", f"/plugin/records/beleg/{mine['id']}", json={"data": {"text": "b"}, "version": 1}))
    assert (r["version"], r["author"]) == (2, mine["author"])
    old = api(client, token, "PUT", f"/plugin/records/beleg/{mine['id']}", json={"data": {}, "version": 1})
    assert problem(old) == (409, "version_conflict")
    # an einer Person anlegen; sie sieht es, weil sie `author` nicht ist, nicht
    rid = uuid7()
    body = {"owner": {"type": "member", "id": person(owner, pid, OLE)}, "data": {"text": "c"}}
    new = ok(api(client, token, "PUT", f"/plugin/records/beleg/{rid}", json=body))
    assert (new["author"], new["owner"]) == (None, body["owner"])
    assert ok(api(client, token, "PUT", f"/plugin/records/beleg/{rid}", json=body))["version"] == 2
    assert ok(call(client, OLE, "GET", slug, "beleg"))["records"] == []
    assert ok(api(client, token, "DELETE", f"/plugin/records/beleg/{rid}")) == {}
    # `notiz` darf er schreiben, aber nicht lesen; `liste` gar nicht
    ok(api(client, token, "PUT", f"/plugin/records/notiz/{uuid7()}", json={"owner": CLUB, "data": {"text": "d"}}))
    assert ok(api(client, token, "GET", "/plugin/records/notiz"))["records"] == []
    assert [x["data"] for x in ok(call(client, OLE, "GET", slug, "notiz"))["records"]] == [{"text": "d"}]
    # seine eigenen ersetzt und löscht er trotzdem, fremde nicht
    note = f"/plugin/records/notiz/{uuid7()}"
    assert ok(api(client, token, "PUT", note, json={"owner": CLUB, "data": {"text": "e"}}))["version"] == 1
    second = {"owner": CLUB, "data": {"text": "f"}, "version": 1}
    assert ok(api(client, token, "PUT", note, json=second))["version"] == 2
    assert problem(api(client, token, "PUT", note, json={"data": {}, "version": 1})) == (409, "version_conflict")
    assert ok(api(client, token, "PUT", note, json={"data": {"text": "g"}}))["version"] == 3
    assert ok(api(client, token, "DELETE", note, params={"version": 3})) == {}
    assert problem(api(client, token, "DELETE", note)) == (404, "not_found")
    hers = ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": {"text": "h"}}), 201)["id"]
    assert problem(api(client, token, "DELETE", f"/plugin/records/notiz/{hers}")) == (404, "not_found")
    group = {"owner": {"type": "rudel", "id": str(SCHWIMMEN)}, "data": {}}
    assert problem(api(client, token, "PUT", f"/plugin/records/liste/{uuid7()}", json=group)) == (403, "forbidden")
    n = one(owner, "SELECT count(*) FROM domain_event WHERE type = 'ExtensionSubmitted' AND payload->>'plugin_id' = :p",
            p=str(pid))[0]
    assert n == 2  # nur, was die Person geschrieben hat


def test_ext_endpunkte_umgehen_die_sammlung_nicht(client, slug, plugin):  # noqa: F811
    token = plugin[2]
    ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": {"text": "a"}}), 201)
    ok(api(client, token, "PUT", f"/ext/{slug}/stand/k", json={"owner_type": "club", "data": {"n": 1}}))
    assert [r["type"] for r in ok(api(client, token, "GET", f"/ext/{slug}"))["records"]] == ["stand"]
    for method, body in (("PUT", {"json": {"owner_type": "club", "data": {}}}), ("DELETE", {})):
        assert problem(api(client, token, method, f"/ext/{slug}/notiz/k", **body)) == (422, "use_records")


def test_konto_ohne_plugin_hat_keine_sammlungen(client, owner):
    aid, (raw, digest, prefix) = uuid7(), integrations.new_token()
    execute(owner, "INSERT INTO service_account (id, name) VALUES (:a, :n)", a=aid, n=f"Pytest {aid}")
    try:
        execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                          VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
        assert problem(api(client, raw, "GET", "/plugin/records/beleg")) == (404, "plugin_not_found")
    finally:
        execute(owner, "DELETE FROM service_account WHERE id = :a", a=aid)


# ---------------------------------------------------------------- Command


def test_ext_submit(client, owner, slug, plugin):  # noqa: F811
    rid, key = uuid7(), uuid7()
    payload = {"plugin": slug, "collection": "notiz", "id": str(rid), "owner_type": "club", "owner_id": None,
               "data": {"text": "a", "wer": str(OLE)}}
    r = command(client, MIA, payload, key)
    assert r.status_code == 202 and r.json()["result"] == {"id": str(rid), "version": 1}
    assert command(client, MIA, payload, key).json() == r.json()  # derselbe Schlüssel
    assert command(client, MIA, payload).status_code == 202  # neuer Schlüssel, gleicher Datensatz
    row = one(owner, "SELECT namespace, type, key, author_id, data->>'wer' FROM extension_record WHERE id = :i", i=rid)
    assert row[:] == (slug, "notiz", str(rid), MIA, str(OLE))
    ev = one(owner, """SELECT actor_id, payload FROM domain_event WHERE type = 'ExtensionSubmitted'
                       AND aggregate_id = :i""", i=rid)
    assert ev.payload == {"plugin_id": str(plugin[0]), "collection": "notiz", "record_id": str(rid),
                          "author": str(MIA), "from_form": True} and ev.actor_id == MIA
    assert problem(command(client, OLE, payload)) == (409, "record_id_taken")
    secret = {**payload, "collection": "beleg", "owner_type": "member", "id": str(uuid7())}
    assert problem(command(client, MIA, secret)) == (422, "online_only")
    assert problem(command(client, MIA, {**payload, "plugin": "gibt-es-nicht"})) == (404, "plugin_not_found")
    bad = {**payload, "id": str(uuid7()), "data": {"text": 1}}
    assert problem(command(client, MIA, bad)) == (422, "invalid_record")
    # vorhersagbare IDs aus PUT /ext/… lassen sich nicht besetzen
    taken = {**payload, "id": str(stable("extension_record", slug, "ui.card", "k"))}
    assert problem(command(client, MIA, taken)) == (422, "invalid_record")


def delete_command(client, who: UUID, slug: str, rid: UUID, collection: str = "notiz", key: UUID | None = None):  # noqa: F811
    return client.post("/api/v1/commands/ext.delete", json={"plugin": slug, "collection": collection, "id": str(rid)},
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key or uuid7())})


def deleted_events(owner, rid) -> list[dict]:
    with owner.connect() as c:
        return list(c.execute(text("""SELECT payload FROM domain_event WHERE type = 'ExtensionDeleted'
                                      AND payload->>'record_id' = :i ORDER BY id"""), {"i": str(rid)}).scalars())


def test_ext_delete(client, owner, slug, plugin):  # noqa: F811
    pid, aid, token = plugin
    rid, key = uuid7(), uuid7()
    note = {"plugin": slug, "collection": "notiz", "id": str(rid), "owner_type": "club", "data": {"text": "a"}}
    assert command(client, MIA, note).status_code == 202
    own = "SELECT member_id FROM extension_record_own WHERE id = :i"
    assert one(owner, own, i=rid)[0] == MIA
    # andere sehen die Notiz, dürfen sie aber nicht löschen
    assert problem(delete_command(client, OLE, slug, rid)) == (403, "forbidden")
    r = delete_command(client, MIA, slug, rid, key=key)
    assert (r.status_code, r.json()["result"]) == (202, {"id": str(rid), "deleted": True})
    assert delete_command(client, MIA, slug, rid, key=key).json() == r.json()
    unknown, foreign = delete_command(client, OLE, slug, uuid7()), delete_command(client, OLE, slug, rid)
    again = delete_command(client, MIA, slug, rid)
    assert [x.json()["result"]["deleted"] for x in (unknown, foreign, again)] == [False] * 3
    row = one(owner, "SELECT data, deleted_at IS NOT NULL FROM extension_record WHERE id = :i", i=rid)
    assert row[:] == ({}, True)
    with owner.connect() as c:
        assert c.execute(text(own), {"i": rid}).first() is None
    assert deleted_events(owner, rid) == [{"plugin_id": str(pid), "collection": "notiz", "record_id": str(rid),
                                           "author": str(MIA), "from_form": True}]
    # ein wiederholtes Absenden mit neuem Schlüssel legt ihn nicht wieder an
    assert command(client, MIA, note).json()["result"] == {"id": str(rid), "version": 0, "deleted": True}
    assert ok(call(client, MIA, "GET", slug, "notiz"))["records"] == []
    # Fehler wie bei ext.submit
    assert problem(delete_command(client, MIA, slug, uuid7(), "beleg")) == (422, "online_only")
    assert problem(delete_command(client, MIA, slug, uuid7(), "fehlt")) == (404, "collection_not_found")
    assert problem(delete_command(client, MIA, "gibt-es-nicht", uuid7())) == (404, "plugin_not_found")


def test_loeschen_vor_dem_absenden(client, owner, slug, plugin):  # noqa: F811
    rid = uuid7()
    note = {"plugin": slug, "collection": "notiz", "id": str(rid), "owner_type": "club", "data": {"text": "a"}}
    assert delete_command(client, MIA, slug, rid).json()["result"] == {"id": str(rid), "deleted": False}
    assert deleted_events(owner, rid) == []
    # für andere sieht die ID aus wie jede vergebene
    assert problem(command(client, OLE, note)) == (409, "record_id_taken")
    assert command(client, MIA, note).json()["result"] == {"id": str(rid), "version": 0, "deleted": True}
    assert one(owner, "SELECT data, deleted_at IS NOT NULL, author_id FROM extension_record WHERE id = :i",
               i=rid)[:] == ({}, True, MIA)
    n = one(owner, "SELECT count(*) FROM domain_event WHERE payload->>'record_id' = :i", i=str(rid))[0]
    assert n == 0


def test_absenden_und_loeschen_gleichzeitig(client, owner, slug, plugin):  # noqa: F811
    """Welcher der beiden zuerst ankommt, ist egal: Danach gibt es den Datensatz nicht."""
    for _ in range(4):
        rid = uuid7()
        note = {"plugin": slug, "collection": "notiz", "id": str(rid), "owner_type": "club", "data": {"text": "a"}}
        with ThreadPoolExecutor(2) as pool:
            sent, gone = pool.submit(command, client, MIA, note), pool.submit(delete_command, client, MIA, slug, rid)
            assert (sent.result().status_code, gone.result().status_code) == (202, 202)
        assert one(owner, "SELECT deleted_at IS NOT NULL FROM extension_record WHERE id = :i", i=rid)[0] is True


def test_loeschen_meldet_sich_beim_dienst(client, owner, slug, plugin, receiver, as_api):  # noqa: F811
    """Über REST, aus beiden Tabellen, genau einmal; ohne Inhalt und ohne Abo. Was der Dienst löscht, meldet niemand."""
    pid, aid, token = plugin
    form = ok(call(client, MIA, "POST", slug, "beleg", params={"ids": "member"},
                   json={"owner": ME, "data": {"text": "geheim"}}), 201)
    bridge = silent(owner, slug, MIA, {"text": "geheim"})
    note = ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": {}}), 201)
    services = silent(owner, slug, MIA, {})
    for r in (form, bridge, note):
        path, app = f"{r['collection']}/{r['id']}", {"ids": "member"}
        ok(call(client, MIA, "DELETE", slug, path, params=app))
        assert problem(call(client, MIA, "DELETE", slug, path, params=app)) == (404, "not_found")
    ok(api(client, token, "DELETE", f"/plugin/records/beleg/{services['id']}"))
    assert deleted_events(owner, services["id"]) == []
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types, disabled_at)
                      VALUES (:i, :a, :u, :s, '{ExtensionDeleted}', now())""", i=sid, a=aid,
            u=f"http://127.0.0.1:{receiver.port}/s/200/x", s=integrations.webhooks.encrypt("x"))
    got = []
    for r in (form, bridge, note):
        (payload,) = deleted_events(owner, r["id"])
        e = fake_event("ExtensionDeleted", UUID(r["id"]), payload)
        enqueue(owner, e)
        got.append(next(d for d in deliveries(owner, sid) if d.event_id == e.id).payload["data"])
    assert got == [{"record_id": form["id"], "collection": "beleg", "person": person(owner, pid, MIA)},
                   {"record_id": bridge["id"], "collection": "beleg", "person": None},
                   {"record_id": note["id"], "collection": "notiz", "person": None}]


def test_geloescht_erfaehrt_nur_der_eigene_dienst(client, owner, slug, plugin):  # noqa: F811
    note = ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": {}}), 201)
    ok(call(client, MIA, "DELETE", slug, f"notiz/{note['id']}", params={"ids": "member"}))
    (payload,) = deleted_events(owner, note["id"])
    other = f"{slug}-b"
    _, theirs = insert(owner, manifest(other, {"notiz": coll("club", ["viewers"], ["author"], True)}), [])
    plain = uuid7()  # Dienstkonto ohne Plugin
    execute(owner, "INSERT INTO service_account (id, name) VALUES (:i, :n)", i=plain, n=f"{slug}-konto")
    try:
        subs = {account: uuid7() for account in (plugin[1], theirs, plain)}
        for account, sid in subs.items():
            execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                              VALUES (:i, :a, 'https://example.org/x', 'x', '{ExtensionDeleted}')""", i=sid, a=account)
        e = fake_event("ExtensionDeleted", UUID(note["id"]), payload)
        enqueue(owner, e)
        got = {a: len([d for d in deliveries(owner, s) if d.event_id == e.id]) for a, s in subs.items()}
        assert got == {plugin[1]: 1, theirs: 0, plain: 0}
    finally:
        execute(owner, "DELETE FROM service_account WHERE id = :i", i=plain)


def test_auf_fremden_geraeten_steht_nicht_wer_es_war(client, slug, plugin):  # noqa: F811
    """Der synchronisierte Datensatz kommt an, die verfassende Person nicht; Sammlungen ohne `sync` gar nicht."""
    rid = uuid7()
    payload = {"plugin": slug, "collection": "notiz", "id": str(rid), "owner_type": "club", "data": {"text": "a"}}
    assert command(client, MIA, payload).status_code == 202
    beleg = ok(call(client, OLE, "POST", slug, "beleg", params={"ids": "member"},
                    json={"owner": ME, "data": {"text": "geheim"}}), 201)
    rows, data = sync_until(POWERSYNC, token_for(OLE), lambda r, _: str(rid) in r["extension_record"])
    got = data["extension_record"][str(rid)]
    assert (got["namespace"], got["type"], got["key"]) == (slug, "notiz", str(rid))
    assert "author_id" not in got and str(MIA) not in json.dumps(got) and got["names_sender"] == 1
    assert "plugin_record" not in rows and beleg["id"] not in json.dumps(data)
    # welche die eigenen sind, erfährt nur sie selbst, und nur als ID
    assert str(rid) not in rows.get("extension_record_own", set())
    _, own = sync_until(POWERSYNC, token_for(MIA), lambda r, _: str(rid) in r.get("extension_record_own", set()))
    assert set(own["extension_record_own"][str(rid)]) <= {"id"}
    assert delete_command(client, MIA, slug, rid).json()["result"]["deleted"] is True
    left, _ = sync_until(POWERSYNC, token_for(MIA), lambda r, _: str(rid) not in r.get("extension_record_own", set())
                         and str(rid) not in r.get("extension_record", set()))
    assert str(rid) not in left.get("extension_record_own", set()) | left.get("extension_record", set())


# ---------------------------------------------------------------- Lebenszyklus


def test_anonymisierung_und_export(client, owner, slug, plugin, monkeypatch):  # noqa: F811
    m = make_member(owner, "plugin-weg")
    pid = plugin[0]
    kept, own, about, note, foreign = uuid7(), uuid7(), uuid7(), uuid7(), uuid7()
    with owner.begin() as c:
        for i, o, a, t in ((kept, MIA, MIA, "fremd"), (own, MIA, m, "eigen"), (about, m, None, "über mich")):
            c.execute(text("""INSERT INTO plugin_record (id, plugin_id, collection, owner_type, owner_id, author_id,
                                data, bytes) VALUES (:i, :p, 'beleg', 'member', :o, :a, :d, 10)"""),
                      {"i": i, "p": pid, "o": o, "a": a, "d": json.dumps({"text": t})})
        for i, a, t in ((note, m, "Notiz"), (foreign, MIA, "fremde Notiz")):
            c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, author_id, data)
                              VALUES (CAST(:i AS uuid), :s, 'notiz', CAST(:i AS text), 'club', :a, :d)"""),
                      {"i": str(i), "s": slug, "a": a, "d": json.dumps({"text": t})})
    monkeypatch.setattr(lifecycle, "delete_idp_user", lambda *_: None, raising=False)
    with owner.connect() as c:
        out = lifecycle.build_export(c, m)
        assert {r["data"]["text"] for r in out["plugin_daten.json"]} == {"eigen", "über mich"}
        assert [r["data"]["text"] for r in out["erweiterungen.json"]] == ["Notiz"]
        c.rollback()
        c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days' "
                       "WHERE id = :m"), {"m": m})
        assert lifecycle.anonymize_member(c, m) is not None
        left = c.execute(text("SELECT id FROM plugin_record WHERE plugin_id = :p"), {"p": pid}).scalars().all()
        assert left == [kept]
        rows = {r.id: r for r in c.execute(text("""SELECT id, data, author_id, deleted_at FROM extension_record
                                                   WHERE namespace = :s"""), {"s": slug})}
        assert (rows[note].data, rows[note].author_id) == ({}, None) and rows[note].deleted_at is not None
        own = c.execute(text("SELECT id FROM extension_record_own WHERE id = ANY(:i)"), {"i": [note, foreign]})
        assert own.scalars().all() == [foreign]
        assert rows[foreign].data == {"text": "fremde Notiz"} and rows[foreign].deleted_at is None
        c.rollback()


# ---------------------------------------------------------------- Wortfilter


BAD = "Der Quaxel kommt"
BLOCKED = (422, "blocked_word")


def in_log(owner) -> int:
    return one(owner, "SELECT count(*) FROM command_log WHERE result::text ILIKE '%quaxel%'")[0]


def test_wortfilter_nennt_das_wort_nur_der_app(client, owner, as_api, slug, plugin, words):  # noqa: F811
    group = {"type": "rudel", "id": str(SCHWIMMEN)}
    before = in_log(owner)
    key, form = uuid7(), {"plugin": slug, "collection": "notiz", "id": str(uuid7()), "owner_type": "club",
                          "data": {"text": BAD}}
    r = command(client, MIA, form, key)
    assert problem(r) == BLOCKED and "„Quaxel“" in r.json()["detail"]
    r = command(client, MIA, form, key)  # aus command_log
    assert problem(r) == BLOCKED and "quaxel" not in r.text.lower()
    app = {"ids": "member"}
    r = call(client, TOM, "POST", slug, "liste", params=app, json={"owner": group, "data": {"text": BAD}})
    assert problem(r) == BLOCKED and "„Quaxel“" in r.json()["detail"]

    consent(owner, plugin[0], TOM)
    for who in (TOM, handoff(slug, TOM)):  # Brücke und Plugin-Sitzung im System-Browser
        fine = ok(call(client, who, "POST", slug, "liste", json={"owner": group, "data": {"text": "Der Bus"}}), 201)
        for r in (call(client, who, "POST", slug, "liste", json={"owner": group, "data": {"text": BAD}}),
                  call(client, who, "PUT", slug, f"liste/{fine['id']}", json={"data": {"text": BAD}})):
            assert problem(r) == BLOCKED and "quaxel" not in r.text.lower()
    assert in_log(owner) == before


def test_wortfilter_gilt_nur_fuer_texte_von_personen_an_andere(client, owner, slug, plugin, words):  # noqa: F811
    _, _, token = plugin
    r = call(client, MIA, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {"text": BAD}})
    assert ok(r, 201)["data"] == {"text": BAD}  # liest nur die Kasse
    notiz = client.put(f"/api/v1/integration/plugin/records/notiz/{uuid7()}",
                       json={"owner": CLUB, "data": {"text": BAD}}, headers={"Authorization": f"Bearer {token}"})
    assert ok(notiz)["data"] == {"text": BAD}


def test_wortfilter_laesst_alte_eintraege_bearbeiten(client, owner, slug, words):  # noqa: F811
    """Der Verein ergänzt ein Wort: Was schon dasteht, bleibt, auch an anderer Stelle; Neues wird geprüft. Auswahl,
    Adresse und Kennung sind kein freier Text."""
    text_ = {"type": "string"}
    schema = {"type": "object", "properties": {
        "text": text_, "mehr": {"type": "array", "items": {"type": "object", "properties": {"t": text_}}},
        "art": {"type": "string", "enum": ["Quaxel", "Bus"]}, "url": {"type": "string", "format": "uri"}}}
    insert(owner, manifest(slug, {"liste": {**coll("rudel", ["viewers"], ["editors"]), "schema": schema}}), [])
    app = {"ids": "member"}
    new = {"owner": {"type": "rudel", "id": str(SCHWIMMEN)}}

    def post(data: dict):
        return call(client, TOM, "POST", slug, "liste", params=app, json={**new, "data": data})

    ok(post({"art": "Quaxel", "url": "https://example.org/Quaxel"}), 201)
    assert problem(post({"mehr": [{"t": "Bus"}, {"t": BAD}]})) == BLOCKED
    ok(words(enabled=False), 202)
    old = ok(post({"text": BAD, "mehr": [{"t": "Bus"}]}), 201)
    ok(words(), 202)

    def put(data: dict):
        return call(client, TOM, "PUT", slug, f"liste/{old['id']}", params=app, json={"data": data})

    ok(put({"text": BAD, "mehr": [{"t": "Bahn"}]}))
    assert problem(put({"text": BAD + "!", "mehr": []})) == BLOCKED
    assert problem(put({"text": BAD, "mehr": [{"t": "Noch ein Quaxel"}]})) == BLOCKED
    ok(put({"text": "Bus"}))
    assert problem(put({"text": BAD})) == BLOCKED  # einmal weg, gilt es wieder als neu
