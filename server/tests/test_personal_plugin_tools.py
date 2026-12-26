"""Werkzeuge aus Plugins an `/mcp` (personal/plugin_tools.py)."""

import json

import pytest

from clubforge.plugins.changes import widened
from clubforge.plugins.manifest import ManifestError, parse_manifest

from . import test_personal_keys as keys
from . import test_personal_mcp as m
from .test_plugin_records import CLUB, ME, ok
from .test_plugin_records import call as record
from .test_plugin_records_db import coll, consent, manifest
from .test_plugins_registry import ADA, KASSE, MIA, OLE, SCHWIMMEN, TOM, _clean, insert, slug  # noqa: F401

_cleanup, _module, key = keys._cleanup, keys._module, m.key
TOOLS = [{"id": "liste", "collection": "liste", "fields": ["text"], "description": {"de": "Was da ist", "en": "Stock"}},
         {"id": "post", "collection": "post", "description": {"de": "Eigene Post"}}]
FORM = {"id": "f", "type": "ui.form", "title": {"de": "Probe"}, "collection": "liste", "fields": [
    {"field": "text", "label": {"de": "Text"}, "kind": "text"}, {"field": "wer", "label": {"de": "Wer"},
                                                                  "kind": "member"}]}


def doc(slug: str, tools=TOOLS) -> dict:  # noqa: F811
    return manifest(slug, {"liste": coll("club", ["viewers"], ["author"]),
                           "post": coll("member", ["author", "role:kasse"], ["author"])}, tools=tools, blocks=[FORM])


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    pid, _ = insert(owner, doc(slug), [], roles=(("kasse", None, TOM),))
    for x in (MIA, OLE, TOM):
        consent(owner, pid, x)
    return pid


def switch(client, slug: str, **body):  # noqa: F811
    return ok(client.patch(f"/api/v1/admin/plugins/{slug}", json=body,
                           headers={"Authorization": f"Bearer {m.token_for(ADA)}"}))


def test_erst_nach_dem_einschalten(client, key, slug, plugin):  # noqa: F811
    names = [f"p_{slug}_liste", f"p_{slug}_post"]
    raw = key(MIA, ("read",))
    assert not set(names) & set(m.names(client, raw))
    assert m.post(client, raw, "tools/call", {"name": names[0], "arguments": {}}).json()["error"]["code"] == -32602
    switch(client, slug, assistant=True)
    assert m.names(client, raw)[-2:] == names
    assert not set(names) & set(m.names(client, key(MIA, ("people",))))  # ohne „Lesen“
    switch(client, slug, status="disabled")
    assert not set(names) & set(m.names(client, raw))


def test_liest_wie_die_person_aber_nie_vertrauliches(client, key, slug, plugin):  # noqa: F811
    switch(client, slug, assistant=True)
    ok(record(client, OLE, "POST", slug, "liste", params={"ids": "member"},
              json={"owner": CLUB, "data": {"text": "Zelt", "wer": str(OLE)}}), 201)
    ok(record(client, OLE, "POST", slug, "post", json={"owner": ME, "data": {"text": "Von Ole"}}), 201)
    ok(record(client, TOM, "POST", slug, "post", json={"owner": ME, "data": {"text": "Von Tom"}}), 201)
    out = m.call(client, key(MIA, ("read",)), f"p_{slug}_liste")["structuredContent"]
    assert [(e["content"], e["mine"], e["owner_type"]) for e in out["entries"]] == [({"text": "Zelt"}, False, "club")]
    assert str(OLE) not in json.dumps(out) and out["next"] is None
    assert m.call(client, key(MIA, ("read",)), f"p_{slug}_post")["structuredContent"]["entries"] == []
    # die Kasse liest in der App alles, der Assistent nur das Eigene
    [own] = m.call(client, key(TOM, ("read",)), f"p_{slug}_post")["structuredContent"]["entries"]
    assert own["content"]["text"] == "Von Tom" and own["owner_id"] is None and own["mine"]
    assert str(TOM) not in json.dumps(own)


def test_seiten_und_falsche_eingaben(client, key, slug, plugin):  # noqa: F811
    switch(client, slug, assistant=True)
    for i in range(3):
        ok(record(client, MIA, "POST", slug, "liste", json={"owner": CLUB, "data": {"text": str(i)}}), 201)
    raw, name = key(MIA, ("read",)), f"p_{slug}_liste"
    one = m.call(client, raw, name, {"limit": 2})["structuredContent"]
    two = m.call(client, raw, name, {"limit": 2, "cursor": one["next"]})["structuredContent"]
    assert [e["content"]["text"] for e in one["entries"] + two["entries"]] == ["2", "1", "0"] and two["next"] is None
    for bad in ({"limit": 51}, {"cursor": "x"}, {"owner_id": str(SCHWIMMEN)}, {"mehr": 1}):
        assert m.call(client, raw, name, bad)["isError"], bad


def test_manifest_und_freigabe(slug):  # noqa: F811
    def parse(tools, **more):
        return parse_manifest(json.dumps({**doc(slug, tools), **more}).encode())

    old = parse(TOOLS)
    changed = [{**TOOLS[0], "description": {"de": "Etwas anderes"}}, TOOLS[1]]
    assert widened(old, parse(changed)) == ["tools/liste"] and widened(old, parse(TOOLS[:1])) == []
    assert widened(parse([]), old) == ["tools/liste", "tools/post"]
    for tools, path in (([{**TOOLS[0], "collection": "nein"}], "/tools/0/collection"),
                        ([{**TOOLS[0], "fields": ["nein"]}], "/tools/0/fields/0"), ([TOOLS[0], TOOLS[0]], "/tools")):
        with pytest.raises(ManifestError) as e:
            parse(tools)
        assert path in [i.path for i in e.value.issues]
