"""Ausfuhr und Einfuhr der Sammlungen für Vereins-Admins (plugins/transfer.py)."""

import csv
import io
import json

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7
from clubforge.plugins.transfer import _cell, _value

from .conftest import token_for
from .test_plugin_records import CLUB, ME, call, ok, problem
from .test_plugin_records_db import coll, consent, manifest
from .test_plugins_registry import ADA, KASSE, MIA, TOM, _clean, insert, slug  # noqa: F401

SCHEMA = {"type": "object", "required": ["titel"], "properties": {
    "titel": {"type": "string", "maxLength": 100}, "anzahl": {"type": "integer"}, "da": {"type": "boolean"},
    "version": {"type": "string"}, "marken": {"type": "array", "items": {"type": "string"}}}}


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    """Inventar für alle, Post nur für Kasse und die verfassende Person, Notiz auf den Geräten"""
    c = {"inventar": coll("club", ["viewers"], ["role:club_admin", "author"]),
         "post": coll("member", ["author", "role:kasse"], ["author"]),
         "notiz": coll("club", ["viewers"], ["author"], True)}
    for x in c.values():
        x["schema"] = SCHEMA
    pid, _ = insert(owner, manifest(slug, c), [], roles=(("kasse", None, TOM),))
    for m in (ADA, MIA, TOM):
        consent(owner, pid, m)
    return pid


def admin(client, method: str, slug: str, path: str, who=ADA, **kw):  # noqa: F811
    return client.request(method, f"/api/v1/admin/plugins/{slug}/records/{path}",
                          headers={"Authorization": f"Bearer {token_for(who)}"}, **kw)


def load(client, slug, name, content, fmt="json", dry=False, who=ADA):  # noqa: F811
    if not isinstance(content, str):
        content = json.dumps(content)
    return admin(client, "POST", slug, f"{name}/import", who, json={"format": fmt, "content": content, "dry_run": dry})


def test_hin_und_zurueck_als_csv(client, owner, slug, plugin):  # noqa: F811
    data = {"titel": "=SUMME(1;2)", "anzahl": 3, "da": True, "version": "zwei", "marken": ["a", "b;c"]}
    r = ok(load(client, slug, "inventar", {"records": [{"data": data}, {"data": {"titel": "Zelt\nblau"}}]}))
    assert (r["done"], r["created"], r["errors"]) == (True, 2, [])
    out = ok(admin(client, "GET", slug, "inventar/export?format=csv"))
    assert (out["records"], out["hidden"], out["next"]) == (2, 0, None)
    rows = list(csv.DictReader(io.StringIO(out["content"].removeprefix("\ufeff"), newline=""), delimiter=";"))
    mine = next(x for x in rows if x["anzahl"])
    assert mine["titel"] == "'=SUMME(1;2)" and mine["data.version"] == "zwei" and mine["version"] == "1"
    assert mine["author"] == str(ADA) and mine["author_name"]
    again = ok(load(client, slug, "inventar", out["content"], "csv"))
    assert (again["created"], again["updated"], again["unchanged"]) == (0, 0, 2)
    changed = ok(load(client, slug, "inventar", out["content"].replace("Zelt", "Plane"), "csv"))
    assert (changed["updated"], changed["unchanged"]) == (1, 1)
    back = json.loads(ok(admin(client, "GET", slug, "inventar/export"))["content"])["records"]
    assert {x["data"]["titel"] for x in back} == {"=SUMME(1;2)", "Plane\nblau"}
    with owner.connect() as c:
        audits = c.execute(text("""SELECT action, after::text FROM audit_log
                                   WHERE note = :s AND action LIKE 'plugin.%port'"""), {"s": slug}).all()
    assert {a.action for a in audits} == {"plugin.export", "plugin.import"}
    assert not any("SUMME" in a.after for a in audits)


def test_vertrauliches_bleibt_verborgen(client, slug, plugin):  # noqa: F811
    ok(call(client, MIA, "POST", slug, "post", json={"owner": ME, "data": {"titel": "Vertraulich"}}), 201)
    for fmt in ("json", "csv"):
        out = ok(admin(client, "GET", slug, f"post/export?format={fmt}"))
        assert (out["records"], out["hidden"]) == (0, 1)
        assert "Vertraulich" not in out["content"]
    # auch im Namen anderer schreibt ein Admin nichts
    r = ok(load(client, slug, "post", {"records": [{"owner": {"id": str(MIA)}, "data": {"titel": "Falsch"}}]}))
    assert not r["done"] and len(r["errors"]) == 1 and "Vertraulich" not in json.dumps(r)


def test_alles_oder_nichts(client, slug, plugin):  # noqa: F811
    rows = [{"data": {"titel": "Gut"}}, {"data": {"anzahl": 1}}, {"id": "x", "data": {"titel": "ID"}}]
    r = ok(load(client, slug, "inventar", {"records": rows}))
    assert not r["done"]
    assert [(e["row"], e["code"]) for e in r["errors"]] == [(2, "invalid_record"), (3, "invalid_import")]
    assert r["errors"][0]["issues"]
    probe = ok(load(client, slug, "inventar", {"records": rows[:1]}, dry=True))
    assert (probe["done"], probe["created"], probe["errors"]) == (False, 1, [])
    assert ok(admin(client, "GET", slug, "inventar/export"))["records"] == 0


def test_geloeschtes_kommt_aus_der_sicherung_zurueck(client, slug, plugin):  # noqa: F811
    r = ok(call(client, ADA, "POST", slug, "notiz", json={"owner": CLUB, "data": {"titel": "Alt"}}), 201)
    saved = ok(admin(client, "GET", slug, "notiz/export"))["content"]
    assert call(client, ADA, "DELETE", slug, f"notiz/{r['id']}").status_code in (200, 204)
    assert ok(admin(client, "GET", slug, "notiz/export"))["records"] == 0
    assert ok(load(client, slug, "notiz", saved))["created"] == 1
    [back] = json.loads(ok(admin(client, "GET", slug, "notiz/export"))["content"])["records"]
    assert back["data"] == {"titel": "Alt"} and back["id"] != r["id"]


def test_wer_nichts_angelegt_hat_steht_nicht_in_der_datei(client, slug, plugin):  # noqa: F811
    """Wer einen Eintrag synchronisierter Sammlungen verfasst hat, erfährt auch ein Admin nicht"""
    ok(call(client, MIA, "POST", slug, "notiz", json={"owner": CLUB, "data": {"titel": "Von jemandem"}}), 201)
    out = ok(admin(client, "GET", slug, "notiz/export"))
    assert out["records"] == 1 and str(MIA) not in out["content"]


def test_nur_vereins_admins(client, slug, plugin):  # noqa: F811
    assert problem(admin(client, "GET", slug, "inventar/export", MIA)) == (403, "forbidden")
    assert problem(load(client, slug, "inventar", {"records": []}, who=TOM)) == (403, "forbidden")
    assert problem(admin(client, "GET", slug, "gibtsnicht/export")) == (404, "collection_not_found")


@pytest.mark.parametrize(("content", "fmt"), [
    ("", "csv"), ("titel;farbe\na;b", "csv"), ("titel;titel\na;b", "csv"), ("titel\na;b", "csv"), ('titel\n"a', "csv"),
    ("{", "json"), ('{"records": [1]}', "json"), ('[{"titel": "a"}]', "json"), ('[{"data": {}, "owner": 3}]', "json")])
def test_unlesbare_dateien(client, slug, plugin, content, fmt):  # noqa: F811
    assert problem(load(client, slug, "inventar", content, fmt)) == (422, "invalid_import")


def test_grenze_je_datei(client, owner, slug, plugin):  # noqa: F811
    assert problem(load(client, slug, "inventar", [{"data": {}}] * 2001)) == (422, "invalid_import")
    with owner.begin() as c:
        c.execute(text("""INSERT INTO plugin_record (id, plugin_id, collection, owner_type, author_id, data, bytes)
                          VALUES (:i, :p, 'inventar', 'club', :a, '{"titel": "x"}', 15)"""),
                  [{"i": uuid7(), "p": plugin, "a": ADA} for _ in range(2050)])
    one = ok(admin(client, "GET", slug, "inventar/export"))
    two = ok(admin(client, "GET", slug, f"inventar/export?cursor={one['next']}"))
    assert (one["records"], two["records"], two["next"]) == (2000, 50, None)


def test_zellen():
    for v in ("=a", "'=a", "-1", "'Abend", "Abend", "@x", ""):
        assert _value({"type": "string"}, _cell(v)) == v
    assert _value({"type": "number"}, "1,5") == 1.5 and _value({"type": "integer"}, _cell(-3)) == -3
    assert _value({"type": "boolean"}, "ja") is True and _value({"type": "boolean"}, "vielleicht") == "vielleicht"
    assert _value({"type": ["integer", "null"]}, "x") == "x"
