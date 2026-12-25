"""Grenzen in Sammlungen (`limits`, Migration 0067): Obergrenze, Einmaligkeit und Zeiträume über REST, Dienst und
Command, auch beim gleichzeitigen Speichern durch Personen, die einander nicht lesen dürfen."""

import json
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from clubforge import integrations
from clubforge.ids import uuid7
from clubforge.plugins.admin import _dump
from clubforge.plugins.manifest import parse_manifest

from .test_integrations import one
from .test_plugin_records import CLUB, call, command, ok, problem, revoke
from .test_plugin_records_db import consent, manifest
from .test_plugin_web import execute
from .test_plugins_registry import MIA, OLE, PIA, SCHWIMMEN, TOM, _clean, ctx, insert, slug  # noqa: F401

FULL = (409, "limit_reached")
DAY, TIME, ID = ({"type": "string", "format": f} for f in ("date", "date-time", "uuid"))
WORD, WHOLE = {"type": "string"}, {"type": "integer"}


def coll(fields: dict, limits: list[dict], *, owner: str = "club", sync: bool = False) -> dict:
    """Jede Person liest nur Eigenes; der Dienst liest und schreibt"""
    return {"schema": {"type": "object", "properties": {**fields, "notiz": WORD}, "required": list(fields)},
            "owner": owner, "read": ["viewers"] if sync else ["author", "plugin"],
            "write": ["author"] if sync else ["author", "plugin"], "sync": sync, "limits": limits}


def rule(max_: object, *by: str, **more) -> dict:
    return {"id": "voll", "within": "collection", "by": list(by), "max": max_, **more}


COLLECTIONS = {
    "boot": coll({"boot": WORD, "tag": DAY}, [rule(1, "boot", "tag")]),
    "schicht": coll({"name": WORD, "plaetze": WHOLE}, []),
    "helfer": coll({"schicht": ID}, [
        rule({"collection": "schicht", "id": "schicht", "field": "plaetze"}, "schicht"),
        {"id": "einmal", "within": "collection", "by": ["schicht"], "author": True, "max": 1}]),
    "zelt": coll({"von": DAY, "bis": DAY}, [
        rule({"setting": "anzahl", "default": 2}, overlap={"from": "von", "to": "bis"})]),
    "platz": coll({"platz": WHOLE, "von": TIME, "bis": TIME}, [
        rule(1, "platz", overlap={"from": "von", "to": "bis"})]),
    "start": coll({"um": TIME}, [rule(1, "um")]),
    "gruppe": coll({}, [{"id": "voll", "within": "owner", "max": 1}], owner="rudel"),
    "liste": coll({"platz": WHOLE}, [rule(1, "platz")], sync=True),
}


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    doc = manifest(slug, COLLECTIONS, settings=[{"key": "anzahl", "type": "number", "label": {"de": "Anzahl"}}])
    # gespeichert wie nach dem Hochladen: Daraus liest die Datenbank die Regeln
    pid, aid = insert(owner, json.loads(_dump(parse_manifest(json.dumps(doc).encode()))), [])
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    for m in (MIA, OLE, TOM, PIA):
        consent(owner, pid, m)
    return pid, raw


@pytest.fixture
def add(client, slug, plugin):  # noqa: F811
    def _add(who: UUID, collection: str, data: dict, *, owner_: dict = CLUB, **more):
        return call(client, who, "POST", slug, collection, json={"owner": owner_, "data": data, **more})
    return _add


def test_einmal_je_wert_auch_ohne_leserecht(client, slug, add):  # noqa: F811
    a = {"boot": "Vierer", "tag": "2027-05-01"}
    first = ok(add(MIA, "boot", a), 201)
    r = add(OLE, "boot", a)
    assert problem(r) == FULL
    # nur die Regel: nichts darüber, wer oder was den Platz belegt
    assert r.json()["limit"] == "voll"
    assert not {"record", "author", "id", "count"} & set(r.json()) and first["id"] not in r.text
    assert ok(call(client, OLE, "GET", slug, "boot"))["records"] == []
    ok(add(OLE, "boot", {**a, "tag": "2027-05-02"}), 201)
    ok(add(OLE, "boot", {**a, "boot": "Zweier"}), 201)
    ok(call(client, MIA, "DELETE", slug, f"boot/{first['id']}"))  # Gelöschtes zählt nicht
    ok(add(OLE, "boot", a), 201)


def test_wiederholung_liefert_den_eigenen(add):
    a = {"boot": "Vierer", "tag": "2027-05-01"}
    i = str(uuid7())
    first = ok(add(MIA, "boot", a, id=i), 201)
    assert ok(add(MIA, "boot", a, id=i), 200) == first
    assert problem(add(MIA, "boot", a)) == FULL
    b = {**a, "tag": "2027-05-02"}
    second = ok(add(MIA, "boot", b, key="k"), 201)
    assert ok(add(MIA, "boot", b, key="k"), 200) == second
    assert problem(add(MIA, "boot", b, key="l")) == problem(add(OLE, "boot", b, key="k")) == FULL


def test_widerruf_gibt_keinen_zweiten_eintrag(client, owner, slug, plugin, add):  # noqa: F811
    shift = ok(add(PIA, "schicht", {"name": "Grill", "plaetze": 5}), 201)["id"]
    ok(add(MIA, "helfer", {"schicht": shift}), 201)
    revoke(owner, plugin[0], MIA)
    consent(owner, plugin[0], MIA)
    again = add(MIA, "helfer", {"schicht": shift})
    assert problem(again) == FULL and again.json()["limit"] == "einmal"


def test_aendern_prueft_nur_was_die_regel_betrifft(client, owner, slug, plugin, add):  # noqa: F811
    a, b = {"boot": "Vierer", "tag": "2027-05-01"}, {"boot": "Vierer", "tag": "2027-05-02"}
    mine, other = ok(add(MIA, "boot", a), 201), ok(add(OLE, "boot", b), 201)
    path = f"boot/{mine['id']}"
    ok(call(client, MIA, "PUT", slug, path, json={"data": {**a, "notiz": "mit Steuerfrau"}}))
    assert problem(call(client, MIA, "PUT", slug, path, json={"data": b})) == FULL
    # wie nach einer neuen Fassung mit strengerer Regel: Was schon verletzt ist, bleibt und lässt sich bearbeiten
    execute(owner, "UPDATE plugin_record SET data = CAST(:d AS jsonb) WHERE id = :i", d=json.dumps(a), i=other["id"])
    ok(call(client, MIA, "PUT", slug, path, json={"data": {**a, "notiz": "x"}}))
    ok(call(client, MIA, "PUT", slug, path, json={"data": {**a, "tag": "2027-05-03"}}))
    assert problem(call(client, TOM, "POST", slug, "boot", json={"owner": CLUB, "data": a})) == FULL


@pytest.mark.parametrize("places", [1, 3])
def test_gleichzeitig_nie_mehr_als_plaetze(client, owner, slug, plugin, add, places):  # noqa: F811
    shift = ok(call(client, PIA, "POST", slug, "schicht",
                    json={"owner": CLUB, "data": {"name": "Grill", "plaetze": places}}), 201)["id"]
    crowd = [m for (m,) in _all(owner, """SELECT id FROM member WHERE listed AND app_blocked_at IS NULL
                                          AND app_deletion_at IS NULL ORDER BY id LIMIT 12""")]
    for m in {*crowd} - {MIA, OLE, TOM, PIA}:
        consent(owner, plugin[0], m)
    with ThreadPoolExecutor(12) as pool:
        got = list(pool.map(lambda m: problem_or_ok(add(m, "helfer", {"schicht": shift})), crowd))
    assert sorted(set(got)) == [(201, None), FULL] and got.count((201, None)) == places
    assert one(owner, "SELECT count(*) FROM plugin_record WHERE plugin_id = :p AND collection = 'helfer'",
               p=plugin[0])[0] == places


def _all(owner, sql: str, **p) -> list:
    with owner.connect() as c:
        return list(c.execute(text(sql), p))


def problem_or_ok(r) -> tuple[int, str | None]:
    return r.status_code, r.json().get("code")


def test_plaetze_aus_der_schicht_und_einmal_je_person(client, slug, add):  # noqa: F811
    shift = ok(add(PIA, "schicht", {"name": "Grill", "plaetze": 2}), 201)["id"]
    ok(add(MIA, "helfer", {"schicht": shift}), 201)
    again = add(MIA, "helfer", {"schicht": shift.upper()})  # dieselbe UUID, anders geschrieben
    assert problem(again) == FULL and again.json()["limit"] == "einmal"
    ok(add(OLE, "helfer", {"schicht": shift}), 201)
    late = add(TOM, "helfer", {"schicht": shift})
    assert problem(late) == FULL and late.json()["limit"] == "voll"
    # eine Schicht, die es nicht gibt, hat keinen Platz; die Antwort klingt gleich
    assert problem(add(TOM, "helfer", {"schicht": str(uuid4())})) == FULL
    ok(call(client, PIA, "PUT", slug, f"schicht/{shift}", json={"data": {"name": "Grill", "plaetze": 3}}))
    ok(add(TOM, "helfer", {"schicht": shift}), 201)


def test_zeitraum_mit_tagen_zaehlt_gleichzeitige(owner, plugin, add):
    def book(who, von, bis):
        return add(who, "zelt", {"von": f"2027-05-{von:02}", "bis": f"2027-05-{bis:02}"})

    ok(book(MIA, 1, 3), 201)
    ok(book(MIA, 5, 7), 201)
    ok(book(OLE, 2, 6), 201)  # trifft zwei Buchungen, die sich nicht treffen: nie mehr als zwei Zelte
    assert problem(book(TOM, 3, 3)) == FULL  # der Endtag zählt mit
    ok(book(TOM, 4, 4), 201)
    assert problem(book(TOM, 4, 4)) == FULL
    assert problem(book(TOM, 9, 8)) == (422, "invalid_record")
    execute(owner, "INSERT INTO plugin_setting (plugin_id, key, value) VALUES (:p, 'anzahl', '3')", p=plugin[0])
    ok(book(TOM, 3, 3), 201)


def test_zeitraum_mit_uhrzeit(add):
    def book(who, von, bis, platz=1):
        return add(who, "platz", {"platz": platz, "von": von, "bis": bis})

    ok(book(MIA, "2027-05-01T10:00:00Z", "2027-05-01T11:00:00Z"), 201)
    assert problem(book(OLE, "2027-05-01T12:30+02:00", "2027-05-01T13:30+02:00")) == FULL  # 10:30 bis 11:30 UTC
    ok(book(OLE, "2027-05-01T11:00:00Z", "2027-05-01T12:00:00Z"), 201)  # Ende ist der nächste Beginn
    ok(book(OLE, "2027-05-01T10:00:00Z", "2027-05-01T11:00:00Z", 2), 201)
    for von, bis in (("2027-05-02T10:00:00Z", "2027-05-02T10:00:00Z"), ("20270502T100000Z", "2027-05-02T11:00:00Z"),
                     ("2027-05-02T10:00:00+23:00", "2027-05-02T11:00:00Z")):
        assert problem(book(TOM, von, bis)) == (422, "invalid_record"), von
    ok(add(MIA, "start", {"um": "2027-05-01T10:00:00Z"}), 201)
    assert problem(add(OLE, "start", {"um": "2027-05-01T12:00+02:00"})) == FULL


def test_je_besitzer(owner, add):
    others = [r[0] for r in _all(owner, """SELECT r.id FROM rudel r JOIN rudel_membership m ON m.rudel_id = r.id
        WHERE m.member_id = :m AND r.visibility <> 'private' AND r.archived_at IS NULL AND r.id <> :r""",
                                 m=MIA, r=SCHWIMMEN)]
    at = [{"type": "rudel", "id": str(g)} for g in (SCHWIMMEN, others[0])]
    ok(add(MIA, "gruppe", {}, owner_=at[0]), 201)
    assert problem(add(MIA, "gruppe", {}, owner_=at[0])) == FULL
    ok(add(MIA, "gruppe", {}, owner_=at[1]), 201)


def test_seite_ohne_zustimmung_erfaehrt_nichts(client, owner, slug, plugin, add):  # noqa: F811
    """Eine Regel je Person verlangt die Zustimmung immer, nicht erst beim zweiten Eintrag"""
    execute(owner, "DELETE FROM plugin_consent WHERE plugin_id = :p AND member_id = :m", p=plugin[0], m=MIA)
    shift = ok(add(PIA, "schicht", {"name": "Grill", "plaetze": 5}), 201)["id"]
    for target in (shift, str(uuid4())):
        assert problem(add(MIA, "helfer", {"schicht": target})) == (403, "consent_required")


def test_dienst_zaehlt_mit_aber_nicht_als_person(client, slug, plugin, add):  # noqa: F811
    def put(collection: str, data: dict):
        return client.put(f"/api/v1/integration/plugin/records/{collection}/{uuid7()}",
                          headers={"Authorization": f"Bearer {plugin[1]}"}, json={"owner": CLUB, "data": data})

    shift = ok(add(MIA, "schicht", {"name": "Grill", "plaetze": 3}), 201)["id"]
    for _ in range(2):  # `einmal` gilt je Person, der Dienst ist keine
        assert put("helfer", {"schicht": shift}).status_code in (200, 201)
    ok(add(MIA, "helfer", {"schicht": shift}), 201)
    assert problem(put("helfer", {"schicht": shift})) == FULL


def test_offline_gespeichertes_lehnt_der_server_endgueltig_ab(client, owner, slug, plugin):  # noqa: F811
    def submit(who, id_, platz=1):
        return command(client, who, {"plugin": slug, "collection": "liste", "id": str(id_), "owner_type": "club",
                                     "data": {"platz": platz}})

    first = uuid7()
    assert submit(MIA, first).status_code == 202
    late = submit(OLE, uuid7())
    assert problem(late) == FULL
    assert submit(MIA, first).status_code == 202  # dieselbe Eingabe noch einmal
    ok(call(client, MIA, "DELETE", slug, f"liste/{first}"))
    assert submit(OLE, uuid7()).status_code == 202
