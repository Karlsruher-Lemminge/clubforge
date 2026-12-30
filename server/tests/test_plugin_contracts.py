"""Verträge des Plugin-Systems (ADR 0004): Manifest, Rechte, Schema der Sammlungen, Kopfzeilen. Ohne Datenbank:
`pytest --noconftest tests/test_plugin_contracts.py`."""

import ast
import copy
import json
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from clubforge import integrations, plugins, webhooks
from clubforge.commands import HANDLERS
from clubforge.errors import _PHRASES
from clubforge.plugins import changes, generate, headers, manifest, record_schema, scopes
from clubforge.plugins.manifest import ManifestError, parse_manifest
from clubforge.plugins.record_schema import SchemaError, check_schema, validate
from clubforge.terms import Group, fmt

EXAMPLES = {p.stem: p.read_bytes() for p in sorted((Path(__file__).parent / "plugin_manifests").glob("*.json"))}


def example(name: str) -> dict:
    return json.loads(EXAMPLES[name])


def issues(data: dict) -> dict[str, str]:
    with pytest.raises(ManifestError) as e:
        parse_manifest(json.dumps(data).encode())
    return {i.path: i.message for i in e.value.issues}


# ---------------------------------------------------------------- Manifest


def _with_limits(*limits: dict) -> dict:
    d = example("auslagen")
    d["settings"] = [{"key": "anzahl", "type": "number", "label": {"de": "Anzahl"}},
                     {"key": "name", "type": "text", "label": {"de": "Name"}}]
    date, uuid = {"type": "string", "format": "date"}, {"type": "string", "format": "uuid"}
    d["collections"] = {**d.get("collections", {}), "schichten": {
        "schema": {"type": "object", "properties": {"plaetze": {"type": "integer"}, "frei": {"type": "integer"}},
                   "required": ["plaetze"]}, "owner": "club", "read": ["viewers"], "write": ["author"]}, "helfer": {
        "schema": {"type": "object", "properties": {
            "schicht": uuid, "von": date, "bis": date, "um": {"type": "string", "format": "date-time"},
            "notiz": {"type": "string"}, "leer": {"type": ["string", "null"]},
            "liste": {"type": "array", "items": {"type": "string"}}},
            "required": ["schicht", "von", "bis", "um", "leer", "liste"]},
        "owner": "club", "read": ["author"], "write": ["author"], "limits": list(limits)}}
    return d


def test_grenzen_im_manifest():
    base = {"id": "a", "within": "owner"}
    shift = {"collection": "schichten", "id": "schicht", "field": "plaetze"}
    period = {"from": "von", "to": "bis"}
    good = [{**base, "max": 1}, {**base, "id": "b", "max": {"setting": "anzahl", "default": 0}, "author": True},
            {**base, "id": "c", "by": ["schicht"], "max": shift, "overlap": period}]
    m = parse_manifest(json.dumps(_with_limits(*good)).encode())
    again = json.loads(m.model_dump_json(by_alias=True, exclude_none=True))["collections"]["helfer"]["limits"]
    assert again[2]["overlap"] == period and again[2]["max"] == shift and again[0]["max"] == 1
    at = "/collections/helfer/limits"
    for bad, where in (
            ({"max": 0}, "/0/max/number"), ({"max": 1.5}, "/0/max/number"), ({"max": True}, "/0/max/number"),
            ({"max": {"setting": "anzahl"}}, "/0/max/setting/default"), ({}, "/0/max"),
            ({"max": {"setting": "name", "default": 1}}, "/0/max/setting"),
            ({"max": {"setting": "fehlt", "default": 1}}, "/0/max/setting"),
            ({"max": 1, "by": ["notiz"]}, "/0/by/0"), ({"max": 1, "by": ["leer"]}, "/0/by/0"),
            ({"max": 1, "by": ["liste"]}, "/0/by/0"), ({"max": 1, "by": ["fehlt"]}, "/0/by/0"),
            ({"max": 1, "overlap": {"from": "von", "to": "um"}}, "/0/overlap"),
            ({"max": 1, "overlap": {"from": "von", "to": "von"}}, "/0/overlap"),
            ({"max": 1, "overlap": {"from": "schicht", "to": "leer"}}, "/0/overlap"),
            ({"max": shift}, "/0/max/id"), ({"by": ["um"], "max": {**shift, "id": "um"}}, "/0/max/id"),
            ({"by": ["schicht"], "max": {**shift, "collection": "fehlt"}}, "/0/max/collection"),
            ({"by": ["schicht"], "max": {**shift, "field": "frei"}}, "/0/max/field")):
        assert list(issues(_with_limits({**base, **bad}))) == [at + where], bad
    assert list(issues(_with_limits({"id": "a", "max": 1}))) == [f"{at}/0/within"]
    assert list(issues(_with_limits({**base, "max": 1}, {**base, "max": 2}))) == [at]


@pytest.mark.parametrize("name", EXAMPLES)
def test_gueltige_manifeste(name):
    """Eingefroren mit Version 1: Diese Dateien bleiben für immer gültig (Entwurf § 9)."""
    m = parse_manifest(EXAMPLES[name])
    assert m.id == name
    assert m.has_package == (name in ("auslagen", "trainingsstatistik", "kummerkasten"))


@pytest.mark.parametrize("path", ["name/de", "name/en", "publisher/name"])
@pytest.mark.parametrize("value", [
    "clubforge Sicherheitsprüfung", "Club-Forge", "C L U B F O R G E", "ＣlubForge", "сlubforgе", "cIubforge",
    "c1ubf0rge", "clübförge", "𝐜𝐥𝐮𝐛𝐟𝐨𝐫𝐠𝐞", "ᴄʟᴜʙꜰᴏʀɢᴇ", "clubforɢe", "ⲥlubforge", "Ꮯlubforge", "ϲlubforge", "Ϲlubforge",
    "clubforgǝ", "🅲🅻🆄🅱🅵🅾🆁🅶🅴", "Hilfe von ⓒlubforge"])
def test_niemand_nennt_sich_clubforge(path, value):
    """Name und Herausgeber stehen im Dialog der Zustimmung."""
    data = example("auslagen")
    _set(path, value)(data)
    assert issues(data) == {f"/{path}": "Der Name darf nicht „clubforge“ enthalten"}


@pytest.mark.parametrize("value", ["Clubkasse", "Vereinsforum", "Forge", "Trikotgröße", "Club für Orgel", "Łódź-Fahrt",
                                   "Клубная касса", "Αθλητικός σύλλογος"])
def test_gewoehnliche_namen_bleiben_erlaubt(value):
    data = example("auslagen")
    _set("name/de", value)(data)
    assert parse_manifest(json.dumps(data).encode()).name.de == value


@pytest.mark.parametrize("value", ["clubforge-support", "club-forge", "mein-c1ubf0rge"])
def test_kurzname_ohne_clubforge(value):
    data = example("auslagen")
    data["id"] = value
    assert issues(data) == {"/id": "Der Name darf nicht „clubforge“ enthalten"}


def test_installierte_manifeste_bleiben_lesbar():
    data = example("auslagen")
    data["name"]["de"] = "clubforge Auslagen"
    assert manifest.Manifest.model_validate(data).name.de == "clubforge Auslagen"


def test_vorgaben():
    m = parse_manifest(EXAMPLES["wettkampfkalender"])
    assert m.identity == "required" and m.name.en == "Race calendar" and m.pages == []


def _set(path: str, value):
    """Teil eines Manifests ersetzen (`None` entfernt)."""
    def change(d: dict) -> None:
        *head, last = [int(p) if p.isdigit() else p for p in path.split("/")]
        for p in head:
            d = d[p]
        if value is None:
            del d[last]
        elif isinstance(d, list) and last == len(d):
            d.append(value)
        else:
            d[last] = value
    return change


BAD = [
    # Form
    ("auslagen", "id", "Auslagen", "/id"),
    ("auslagen", "id", "open", "/id"),
    ("auslagen", "id", "return", "/id"),
    ("auslagen", "id", None, "/id"),
    ("auslagen", "manifest", 2, "/manifest"),
    ("auslagen", "version", "1.0", "/version"),
    ("auslagen", "version", "1.0.١", "/version"),
    ("auslagen", "name", {"en": "Expenses"}, "/name/de"),
    ("auslagen", "name/de", "Aus\u202elagen", "/name/de"),
    ("auslagen", "name/de", "  ", "/name/de"),
    ("auslagen", "secret", "x", "/secret"),
    ("auslagen", "publisher/url", "javascript:alert(1)", "/publisher/url"),
    ("auslagen", "publisher/url", "https://a@example.org/", "/publisher/url"),
    ("auslagen", "name/de", "\u2060\u3164", "/name/de"),
    ("auslagen", "name/de", "Aus\u061clagen", "/name/de"),
    ("auslagen", "name/de", "x" * 61, "/name/de"),
    ("auslagen", "$schema", "https://example.org/\x00", "/$schema"),
    ("auslagen", "publisher/url", "https://example.org/\x00", "/publisher/url"),
    ("auslagen", "publisher/url", "https://example.org/\u202egnp.exe", "/publisher/url"),
    ("trikotgroesse", "collections/groesse/schema/description", "a\x00", "/collections/groesse/schema/description"),
    # Rechte
    ("auslagen", "scopes/5", "db:read", "/scopes/5"),
    ("auslagen", "scopes/5", "act:config.set", "/scopes/5"),
    ("auslagen", "scopes/5", "ext:write:halle", "/scopes/5"),
    ("auslagen", "scopes/5", "events:read", "/scopes"),
    ("auslagen", "scopes/5", "chat:mentions", "/scopes/5"),
    ("auslagen", "optional_scopes/1", "events:read", "/optional_scopes/1"),
    ("auslagen", "service", None, "/scopes/2"),
    ("auslagen", "service", None, "/settings/1"),
    ("auslagen", "service", None, "/webhooks"),
    ("auslagen", "service/url", "https://example.org", "/service/url"),
    ("auslagen", "service/egress_hosts", ["10.0.0.1"], "/service/egress_hosts/0"),
    ("auslagen", "service/egress_hosts", ["*.example.org"], "/service/egress_hosts/0"),
    ("auslagen", "service/egress_hosts", ["example.org:25"], "/service/egress_hosts/0"),
    ("auslagen", "service/egress_hosts", [f"h{i}.example.org" for i in range(11)], "/service/egress_hosts"),
    ("wettkampfkalender", "service/egress_hosts", ["example.org"], "/service/egress_hosts"),
    ("auslagen", "webhooks/0", "MessageSent", "/webhooks/0"),
    ("auslagen", "webhooks/3", "RudelMemberLeft", "/webhooks/3"),
    # Verweise und Pfade
    ("auslagen", "roles/2", {"id": "club_admin", "label": {"de": "x"}}, "/roles/2"),
    ("auslagen", "roles/2", {"id": "kasse", "label": {"de": "x"}}, "/roles"),
    ("auslagen", "slots/0/page", "weg", "/slots/0/page"),
    ("auslagen", "slots/1/visible_to", ["vorstand"], "/slots/1/visible_to"),
    ("auslagen", "slots/0/slot", "home.card", "/slots/0"),
    ("auslagen", "slots/0/slot", "login.page", "/slots/0/slot"),
    ("auslagen", "pages/0/path", "../index.html", "/pages/0/app/path"),
    ("auslagen", "pages/0/path", "/index.html", "/pages/0/app/path"),
    ("auslagen", "pages/0/path", "a//index.html", "/pages/0/app/path"),
    ("auslagen", "pages/0/path", "index.html?x=1", "/pages/0/app/path"),
    ("auslagen", "pages/0/kind", "webview", "/pages/0"),
    ("wettkampfkalender", "settings/0/options", None, "/settings/0/options"),
    # Web-Paket
    ("trainingsstatistik", "scopes/2", "commitments:read", "/scopes/2"),
    ("wettkampfkalender", "scopes", ["commitments:read"], "/scopes/0"),
    ("trainingsstatistik", "stats", None, "/stats"),
    ("trainingsstatistik", "stats/visible_to", ["kasse"], "/stats/visible_to/0"),
    ("kummerkasten", "connect_hosts", ["*.example.org"], "/connect_hosts/0"),
    ("kummerkasten", "connect_hosts", ["10.0.0.1"], "/connect_hosts/0"),
    ("kummerkasten", "connect_hosts", ["localhost"], "/connect_hosts/0"),
    ("kummerkasten", "connect_hosts", ["example.org; script-src *"], "/connect_hosts/0"),
    ("kummerkasten", "connect_hosts", ["dienst.internal"], "/connect_hosts/0"),
    ("wettkampfkalender", "connect_hosts", ["example.org"], "/connect_hosts"),
    # ohne Identität
    ("kummerkasten", "scopes", ["identity:name"], "/scopes/0"),
    ("kummerkasten", "scopes", ["act:commitment.set"], "/scopes/0"),
    ("kummerkasten", "scopes", ["notify:member"], "/scopes/0"),
    ("kummerkasten", "webhooks", ["ExtensionAction"], "/webhooks/0"),
    ("kummerkasten", "service", None, "/scopes/0"),
    ("kummerkasten", "settings/0/page", True, "/settings/0/page"),
    ("trikotgroesse", "identity", "none", "/collections"),
    ("trainingsstatistik", "identity", "none", "/stats"),
    # Sammlungen und Blöcke
    ("trikotgroesse", "collections/groesse/sync", True, "/collections/groesse/read"),
    ("trikotgroesse", "collections/groesse/read", ["everyone"], "/collections/groesse/read/0"),
    ("trikotgroesse", "collections/groesse/read", ["role:kasse"], "/collections/groesse/read/0"),
    ("trikotgroesse", "collections/groesse/write", ["editors"], "/collections/groesse/write/0"),
    ("trikotgroesse", "collections/groesse/write", ["plugin"], "/collections/groesse/write/0"),
    ("trikotgroesse", "collections/groesse/schema/$ref", "http://x", "/collections/groesse/schema/$ref"),
    ("trikotgroesse", "collections/groesse/schema/properties/size", {"type": "string", "pattern": "(a+)+$"},
     "/collections/groesse/schema/properties/size/pattern"),
    ("trikotgroesse", "blocks/0/collection", "weg", "/blocks/0/collection"),
    ("trikotgroesse", "blocks/0/fields/1/field", "weg", "/blocks/0/fields/1/field"),
    ("trikotgroesse", "blocks/0/fields/0", None, "/blocks/0/fields"),
    ("trikotgroesse", "blocks/0/fields/1/kind", "number", "/blocks/0/fields/1/kind"),
    ("trikotgroesse", "blocks/0/fields/1/kind", "date", "/blocks/0/fields/1/kind"),
    ("trikotgroesse", "blocks/0/fields/0/options/0/value", "XXL", "/blocks/0/fields/0/options"),
    ("trikotgroesse", "blocks/1/columns/0/field", "weg", "/blocks/1/columns/0/field"),
    ("trikotgroesse", "blocks/3/link/url", "https://example.org", "/blocks/3/link"),
    ("trikotgroesse", "blocks/3/html", "<b>", "/blocks/3/ui.card/html"),
    ("trikotgroesse", "pages/0/blocks/0", "weg", "/pages/0/blocks/0"),
    ("trikotgroesse", "slots/1/slot", "event.section", "/slots/1/block"),
    ("trikotgroesse", "slots/2/block", "hinweis", "/slots/2/block"),
]


@pytest.mark.parametrize(("name", "path", "value", "where"), BAD, ids=lambda v: str(v)[:40])
def test_ungueltige_manifeste(name, path, value, where):
    data = example(name)
    _set(path, value)(data)
    found = issues(data)
    assert where in found, found


@pytest.mark.parametrize("other", ["commitments:read", "act:commitment.set"])
@pytest.mark.parametrize("split", [False, True])
def test_statistik_je_person_schliesst_zuordnung_aus(other, split):
    """Beide Wege nennen Termin, Status und Zeitpunkt derselben Zusage: Darüber ließen sich die Kennungen verbinden."""
    data = example("auslagen")
    data["stats"] = {"visible_to": ["kasse"]}
    data["scopes"] += ["stats:pseudonymous"] if split else ["stats:pseudonymous", other]
    data["optional_scopes"] = [other] if split else []
    assert "Dieses Recht geht nicht zusammen mit einem anderen verlangten" in issues(data).values()
    data["optional_scopes"], data["scopes"] = [], [*data["scopes"][:4], other]
    parse_manifest(json.dumps(data).encode())


def test_ausgang_nur_fuer_container():
    data = example("auslagen")
    data["service"]["egress_hosts"] = ["buchhaltung.example.org"]
    assert parse_manifest(json.dumps(data).encode()).service.egress_hosts == ["buchhaltung.example.org"]


@pytest.mark.parametrize("url", ["https://10.0.0.1/", "https://[::1]/", "https://127.0.0.1/x", "https://dienst.local",
                                 "https://a.internal/", "https://localhost/", "https://dienst/"])
def test_dienst_und_updates_nur_unter_oeffentlichen_adressen(url):
    data = example("auslagen")
    data["service"], data["update_url"] = {"mode": "external", "url": url}, url
    assert set(issues(data)) == {"/service/url", "/update_url"}
    # Schon installiert: `registry.read_manifest` liest so ein Manifest weiter
    m = manifest.Manifest.model_validate_json(json.dumps(data))
    assert m.service.url == m.update_url == url
    data["service"]["url"] = data["update_url"] = "https://dienst.example.org/x"
    assert parse_manifest(json.dumps(data).encode()).update_url


# ---------------------------------------------------------------- Update


UPDATES = [
    ("kummerkasten", "identity", "required", "identity"),
    ("auslagen", "scopes/5", "members:read", "scopes/members:read"),
    ("auslagen", "optional_scopes/1", "members:read", "scopes/members:read"),
    ("auslagen", "webhooks/3", "EventCreated", "webhooks/EventCreated"),
    ("auslagen", "service/egress_hosts", ["example.org"], "egress_hosts/example.org"),
    ("auslagen", "service", {"mode": "external", "url": "https://example.org/"}, "service"),
    ("kummerkasten", "connect_hosts/1", "neu.example.org", "connect_hosts/neu.example.org"),
    ("trainingsstatistik", "stats/visible_to", ["vorstand", "club_admin", "neu"], "stats/neu"),
    ("trainingsstatistik", "settings", [{"key": "saison", "type": "number", "label": {"de": "Saison"}, "page": True}],
     "settings/saison"),
    ("trikotgroesse", "collections/groesse/read", ["author", "role:club_admin", "viewers"],
     "collections/groesse/read/viewers"),
    ("trikotgroesse", "pages/2", {"id": "app", "title": {"de": "App"}, "kind": "app", "path": "index.html"}, "package"),
    ("trikotgroesse", "collections/groesse/write", ["author", "viewers"], "collections/groesse/write/viewers"),
    ("trikotgroesse", "collections/treffpunkt/owner", "rudel", "collections/treffpunkt/owner"),
    ("trikotgroesse", "collections/neu", {"schema": {"type": "object", "properties": {"a": {"type": "string"}}},
                                          "owner": "club", "read": ["viewers"], "write": ["author"]},
     "collections/neu"),
    ("auslagen", "name/de", "Vereinskasse", "name"),
    ("auslagen", "publisher/name", "Jemand anders", "publisher"),
]


@pytest.mark.parametrize(("name", "path", "value", "what"), UPDATES, ids=lambda v: str(v)[:40])
def test_update_mit_ausweitung_braucht_zustimmung(name, path, value, what):
    old, data = parse_manifest(EXAMPLES[name]), example(name)
    if name == "trainingsstatistik":
        data["roles"].append({"id": "neu", "label": {"de": "Neu"}})
    if what == "collections/treffpunkt/owner":  # ein Block am Termin passte dann nicht mehr
        data["slots"] = []
    _set(path, value)(data)
    new = parse_manifest(json.dumps(data).encode())
    assert changes.widened(old, new) == [what]
    assert changes.widened(old, old) == []
    # Zurück ist nie eine Ausweitung, außer der Dienst, der Besitzer oder der Name wechselt
    both = ("service", "collections/treffpunkt/owner", "name", "publisher")
    assert changes.widened(new, old) == ([what] if what in both else [])


def test_sync_ist_eine_ausweitung():
    data = example("trikotgroesse")
    data["collections"]["treffpunkt"]["sync"] = False
    before = parse_manifest(json.dumps(data).encode())
    assert changes.widened(before, parse_manifest(EXAMPLES["trikotgroesse"])) == ["collections/treffpunkt/sync"]


def test_neuer_host_einer_eingebetteten_anwendung():
    data = example("auslagen")
    data["pages"].append({"id": "extern", "title": {"de": "Extern"}, "kind": "external_app",
                          "url": "https://a.example.org/x"})
    old = parse_manifest(json.dumps(data).encode())
    data["pages"][-1]["url"] = "https://a.example.org/y"
    assert changes.widened(old, parse_manifest(json.dumps(data).encode())) == []
    data["pages"][-1]["url"] = "https://b.example.org/y"
    assert changes.widened(old, parse_manifest(json.dumps(data).encode())) == ["pages/extern"]


def test_ausschluss_gilt_auch_ueber_fassungen():
    """Erst Zusagen je Person sammeln, dann per Update den Verlauf holen: Der Abgleich ginge genauso."""
    assert changes.conflicts({"commitments:read", "events:read"}, {"stats:pseudonymous"}) == ["stats:pseudonymous"]
    assert changes.conflicts({"stats:pseudonymous"}, {"act:commitment.set", "events:read"}) == ["act:commitment.set"]
    assert changes.conflicts({"commitments:read"}, {"stats:read", "commitments:read"}) == []


def test_wirksam_ist_nur_erteilt_und_im_aktiven_manifest():
    m = parse_manifest(EXAMPLES["auslagen"])
    granted = {"events:read", "identity:name", "members:read"}  # members:read stammt aus einer anderen Fassung
    assert changes.effective_scopes(granted, m) == {"events:read", "identity:name"}
    k = parse_manifest(EXAMPLES["kummerkasten"])
    assert changes.effective_hosts({"captcha.example.org", "alt.example.org"}, k) == {"captcha.example.org"}


def test_rohdaten():
    raw = EXAMPLES["auslagen"]
    for bad in (b"", b"[]", b"null", b"\xff\xfe{}", raw[:-5], raw + b" " * manifest.MAX_BYTES, b"[" * 100_000,
                b'{"manifest": NaN}', raw.replace(b'"id": "auslagen",', b'"id": "auslagen", "id": "andere",')):
        with pytest.raises(ManifestError):
            parse_manifest(bad)


@settings(max_examples=300, deadline=None)
@given(st.data())
def test_kaputte_manifeste_werfen_nur_manifesterror(data):
    """Beliebige Teile eines gültigen Manifests ersetzen: gültig oder ManifestError, nie etwas anderes."""
    doc = example(data.draw(st.sampled_from(sorted(EXAMPLES))))
    junk = st.recursive(st.none() | st.booleans() | st.integers() | st.floats() | st.text(max_size=5),
                        lambda c: st.lists(c, max_size=3) | st.dictionaries(st.text(max_size=5), c, max_size=3))
    node = doc
    while isinstance(node, dict | list) and node:
        key = data.draw(st.sampled_from(sorted(node) if isinstance(node, dict) else range(len(node))))
        if not isinstance(node[key], dict | list) or not node[key] or data.draw(st.booleans()):
            node[key] = data.draw(junk)
            break
        node = node[key]
    try:
        parse_manifest(json.dumps(doc).encode())
    except ManifestError as e:
        assert e.issues


# ---------------------------------------------------------------- Rechte


def test_bestehende_rechte_bleiben_gueltig():
    for key in (*integrations.FIXED_SCOPES, "ext:write:halle"):
        assert integrations.valid_scope(key)
        assert scopes.get(key) is not None, key
    assert scopes.get("ext:write:Halle") is None and scopes.get("alles") is None


def test_act_rechte_folgen_den_commands():
    assert set(scopes.ACT_COMMANDS) <= set(HANDLERS)
    assert {k for k in scopes.SCOPES if k.startswith("act:")} == {f"act:{c}" for c in scopes.ACT_COMMANDS}
    never = ("config.", "member.", "report.", "rules.", "message.", "conversation.", "ext.", "rudel.")
    assert not [c for c in scopes.ACT_COMMANDS if c.startswith(never)]
    assert all(scopes.SCOPES[f"act:{c}"].identity for c in scopes.ACT_COMMANDS)


def test_webhook_rechte_gleichen_dem_katalog():
    assert {k: v.scope for k, v in webhooks.CATALOG.items()}.items() <= scopes.WEBHOOKS.items()
    assert {v for v in scopes.WEBHOOKS.values() if v} <= set(scopes.SCOPES)
    assert set(scopes.WEBHOOKS) >= scopes.ALWAYS_SENT
    assert "ConsentRevoked" in scopes.ALWAYS_SENT


def test_rechte_haben_texte_in_beiden_sprachen():
    de, en = Group(), Group("group", "groups", "n", "", "en")
    for s in (*scopes.SCOPES.values(), scopes.EXT_WRITE):
        assert {*s.requires, *s.excludes} <= set(scopes.SCOPES), s.key
        for label in (s.label, s.allows, *([s.warning] if s.warning else [])):
            for text, group in ((label.de, de), (label.en, en)):
                assert text and "{" not in fmt(text, group), s.key
        assert s.label.de != s.label.en, s.key


# ---------------------------------------------------------------- Schema der Sammlungen


def obj(**props) -> dict:
    return {"type": "object", "properties": props}


@pytest.mark.parametrize("schema", [
    obj(a={"type": "string"}),
    obj(a={"enum": ["x", "y"]}, b={"type": ["integer", "null"], "minimum": 1, "maximum": 5}),
    obj(a={"type": "array", "items": obj(b={"type": "string", "format": "date"}), "maxItems": 3}),
    {**obj(a={"type": "boolean"}), "required": ["a"], "additionalProperties": False},
])
def test_gueltige_schemas(schema):
    check_schema(schema)


def nested(n: int) -> dict:
    s: dict = {"type": "string"}
    for _ in range(n):
        s = obj(a=s)
    return s


@pytest.mark.parametrize("schema", [
    None, [], {}, {"type": "string"}, {"type": "object"}, {"type": ["object", "null"], "properties": {"a": {}}},
    obj(a={"type": "string", "pattern": "x"}), obj(a={"$ref": "#"}), obj(a={"anyOf": []}), obj(a={}),
    obj(a={"type": "null"}), obj(a={"type": ["string", "number"]}), obj(a={"type": [["x"], "null"]}), obj(a=True),
    obj(a={"type": "string", "maxLength": 10**9}), obj(a={"type": "string", "maxLength": True}),
    obj(a={"type": "string", "minLength": 5, "maxLength": 2}), obj(a={"type": "string", "format": "regex"}),
    obj(a={"type": "string", "format": ["date"]}), obj(a={"type": "integer", "minimum": "1"}),
    obj(a={"type": "integer", "minimum": 3, "maximum": 1}), obj(a={"type": "integer", "enum": [True]}),
    obj(a={"enum": []}), obj(a={"enum": ["x", "x"]}), obj(a={"enum": [["x"]]}), obj(a={"type": "array"}),
    obj(a={"type": "array", "items": {"type": "string"}, "maxItems": 10**6}),
    {**obj(a={"type": "string"}), "additionalProperties": True}, {**obj(a={"type": "string"}), "required": ["b"]},
    {**obj(a={"type": "string"}), "required": [["a"]]}, {**obj(a={"type": "string"}), "required": ["a", "a"]},
    obj(a={"type": "string", "description": "a\x00"}), obj(a={"type": "string", "title": "\ud800"}),
    obj(**{"__proto__": {"type": "string"}}),
    obj(**{"a/b": {"type": "string"}}), obj(**{"a\x00": {"type": "string"}}),
    obj(**{f"f{i}": {"type": "boolean"} for i in range(101)}), nested(6), nested(5000),
    obj(a={"type": "string", "description": "x" * 20_000}),
], ids=lambda _: "schema")
def test_ungueltige_schemas(schema):
    with pytest.raises(SchemaError):
        check_schema(schema)


SAMPLE = {**obj(
    t={"type": "string", "minLength": 1, "maxLength": 5}, n={"type": "number", "minimum": 0}, i={"type": "integer"},
    b={"type": "boolean"}, d={"type": "string", "format": "date"}, z={"type": "string", "format": "date-time"},
    u={"type": "string", "format": "uri"}, m={"type": "string", "format": "uuid"}, e={"enum": ["S", "M"]},
    o={"type": ["string", "null"]}, l={"type": "array", "items": {"type": "integer"}, "maxItems": 2}),
    "required": ["t"]}


def test_beispielwerte():
    check_schema(SAMPLE)
    good = {"t": "ab", "n": 1.5, "i": 3, "b": False, "d": "2026-12-22", "z": "2026-12-22T10:00:00Z", "o": None,
            "u": "https://example.org/x", "m": "0192f0c1-0000-7000-8000-000000000001", "e": "S", "l": [1, 2]}
    assert validate(SAMPLE, good) == []
    assert validate(SAMPLE, {"t": "ab", "i": 3.0}) == []


@pytest.mark.parametrize(("change", "path"), [
    ({"t": None}, "/t"), ({"t": ""}, "/t"), ({"t": "zu lang"}, "/t"), ({"t": "a\x00"}, "/t"), ({"n": True}, "/n"),
    ({"n": -1}, "/n"), ({"n": 2**60}, "/n"), ({"i": 1.5}, "/i"), ({"i": "1"}, "/i"), ({"b": 0}, "/b"),
    ({"d": "22.12.2026"}, "/d"), ({"d": "20261222"}, "/d"), ({"d": "2026-02-30"}, "/d"),
    ({"z": "2026-12-22T10:00:00"}, "/z"), ({"u": "http://example.org"}, "/u"), ({"u": "javascript:x"}, "/u"),
    ({"u": "https://[x"}, "/u"), ({"m": "x"}, "/m"), ({"e": "L"}, "/e"), ({"l": [1, "x"]}, "/l/1"),
    ({"l": [1, 2, 3]}, "/l"), ({"l": {}}, "/l"), ({"neu": 1}, "/neu"),
])
def test_ungueltige_werte(change, path):
    assert [i.path for i in validate(SAMPLE, {"t": "ab", **change})] == [path]


def test_werte_ausserhalb_von_json():
    cycle: dict = {}
    cycle["t"] = cycle
    deep: list = []
    for _ in range(100_000):
        deep = [deep]
    for bad in (cycle, {"t": deep}, {"n": float("nan")}, {"n": float("inf")}, {"t": "\ud800"}, {"t": b"x"}):
        assert [i.path for i in validate(SAMPLE, bad)] == [""]
    assert validate(SAMPLE, []) and validate(SAMPLE, {}) and validate(SAMPLE, None)
    # Größe in Bytes, nicht in Zeichen
    big = obj(a={"type": "string"})
    assert validate(big, {"a": "ä" * 9000}, record_schema.SYNC_BYTES)
    assert validate(big, {"a": "ä" * 9000}) == []


def test_viele_fehler_bleiben_begrenzt():
    schema = obj(a={"type": "array", "items": {"type": "integer"}})
    assert len(validate(schema, {"a": ["x"] * 500})) == record_schema.MAX_ISSUES


@pytest.mark.parametrize("bad", [{"type": "string", "maxLength": None, "enum": [""]},
                                 {"type": "string", "minLength": "1", "enum": ["a"]},
                                 {"type": "string", "format": [], "enum": ["a"]},
                                 {"type": "integer", "minimum": None, "enum": [1]}])
def test_auswahl_mit_kaputter_grenze_ist_ein_schemafehler(bad):
    with pytest.raises(SchemaError):
        check_schema(obj(a=bad))


@settings(max_examples=300, deadline=None)
@given(st.recursive(st.none() | st.booleans() | st.integers() | st.floats() | st.text(max_size=8)
                    | st.sampled_from(["object", "array", "string", "integer", "null", "date"]),
                    lambda c: st.lists(c, max_size=4) | st.dictionaries(st.sampled_from(
                        ["type", "properties", "items", "enum", "required", "minimum", "maxLength", "format", "a"]),
                        c, max_size=5), max_leaves=20))
def test_beliebige_schemas_und_werte_stuerzen_nie_ab(junk):
    for schema in (junk, obj(a=junk)):
        try:
            check_schema(schema)
        except SchemaError:
            continue
        validate(schema, junk)
        validate(schema, {"a": junk})
    validate(SAMPLE, junk)
    validate(SAMPLE, {"t": junk, "l": junk})


# ---------------------------------------------------------------- Kopfzeilen


APP, SYNC = "https://app.example.org", "https://sync.example.org:8444"


def test_kopfzeilen_eines_pakets():
    h = headers.package_headers(APP, SYNC, "auslagen", "1.0.0", own_service=True,
                                connect_hosts=["captcha.example.org"])
    csp = dict(d.split(" ", 1) for d in h["Content-Security-Policy"].split("; "))
    package = "https://app.example.org/plugins/auslagen/1.0.0/"
    assert csp["sandbox"].split() == ["allow-scripts", "allow-forms", "allow-downloads"]
    assert csp["default-src"] == csp["form-action"] == csp["base-uri"] == "'none'"
    assert csp["script-src"] == package
    assert csp["connect-src"] == (f"{package} https://app.example.org/plugins/auslagen/api/ "
                                  "https://captcha.example.org")
    assert csp["frame-ancestors"] == "https://app.example.org"
    assert "'self'" not in h["Content-Security-Policy"]
    assert h["X-Content-Type-Options"] == "nosniff" and h["Access-Control-Allow-Origin"] == "*"
    alone = headers.package_headers(APP, SYNC, "auslagen", "1.0.0")["Content-Security-Policy"]
    assert f"connect-src {package};" in alone


@pytest.mark.parametrize("args", [
    ("https://app.example.org; script-src *", "a1", "1.0.0"), ("https://app.example.org/", "a1", "1.0.0"),
    ("https://app.example.org", "../a", "1.0.0"), ("https://app.example.org", "a1", "1.0.0/../2"),
    ("https://app.example.org", "a1", "1.0.0\n"),
])
def test_kopfzeilen_lassen_sich_nicht_umschreiben(args):
    with pytest.raises(ValueError):
        headers.package_headers(args[0], SYNC, *args[1:])
    with pytest.raises(ValueError):
        headers.package_headers(APP, SYNC, "a1", "1.0.0", connect_hosts=["x; script-src *"])


@pytest.mark.parametrize("host", ["app.example.org", "sync.example.org"])
def test_der_eigene_host_ist_kein_ziel(host):
    """Als `connect_hosts` öffnete er dem Paket die ganze API und die Dienste der Nachbarn."""
    with pytest.raises(ValueError):
        headers.package_headers(APP, SYNC, "a1", "1.0.0", connect_hosts=[host])


def test_reihenfolge_der_hosts_ist_egal():
    """Sie kommen aus einem frozenset: Zwei Prozesse lieferten sonst verschiedene ETags."""
    a, b = (headers.package_headers(APP, SYNC, "a1", "1.0.0", connect_hosts=h)
            for h in (["x.example.org", "y.example.org"], ["y.example.org", "x.example.org"]))
    assert a == b


def test_entzogener_host_aendert_das_etag():
    """Die Richtlinie steht in den Kopfzeilen: Bei gleichem ETag behielte der Browser mit 304 die alte."""
    before = headers.package_headers(APP, SYNC, "a1", "1.0.0", connect_hosts=["x.example.org"])
    after = headers.package_headers(APP, SYNC, "a1", "1.0.0")
    assert before["Cache-Control"] == "no-cache"
    assert headers.etag(b"x", before) == headers.etag(b"x", dict(reversed(before.items())))
    assert len({headers.etag(b"x", before), headers.etag(b"x", after), headers.etag(b"y", before)}) == 3
    assert headers.etag(b"x", before).startswith('"') and headers.etag(b"x", before).endswith('"')


# ---------------------------------------------------------------- Erzeugte Dateien und Texte


def test_erzeugte_schemas_sind_aktuell():
    assert generate.main(["--check"]) == 0, "scripts/plugin-schema.sh ausführen"
    schema = generate.manifest.json_schema()
    assert "schema" in schema["$defs"]["Collection"]["properties"]
    assert schema["additionalProperties"] is False


def test_meldungen_gibt_es_auf_englisch():
    """Alle festen Sätze aus `clubforge/plugins` stehen in problems.json (test_i18n.py sieht nur die oberste Ebene)."""
    missing = []
    for path in sorted(Path(plugins.__file__).parent.glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", None)
            arg = {"Issue": 1, "bad": 1 if path.name == "manifest.py" else 0}.get(name)
            if name == "ValueError" and path.name == "manifest.py" and "_no_" not in ast.unparse(node):
                arg = 0
            if arg is None or len(node.args) <= arg:
                continue
            text = node.args[arg]
            if isinstance(text, ast.Constant) and " " in text.value and text.value not in _PHRASES:
                missing.append(text.value)
    missing += [t for t in (*manifest._PYDANTIC.values(), manifest._FALLBACK) if t not in _PHRASES]
    assert not missing, "\n".join(dict.fromkeys(missing))


def test_beispiele_bleiben_unveraendert_beim_lesen():
    data = example("trikotgroesse")
    before = copy.deepcopy(data)
    parse_manifest(json.dumps(data).encode())
    assert data == before
