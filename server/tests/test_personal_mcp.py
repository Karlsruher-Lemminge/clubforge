"""`POST /mcp` (Entwurf 0.9 § 6): beide Fassungen des Protokolls, ohne Sitzung, Rechte und Antworten wie REST."""

import asyncio
import json
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx2
import pytest
from mcp.client import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import MCPError
from sqlalchemy import text

from clubforge import club_config
from clubforge.config import settings
from clubforge.personal import mcp
from clubforge.personal.operations import OPERATIONS, Operation
from clubforge.personal.principal import PER_MINUTE

from . import test_personal_keys as keys
from .conftest import API, PERSONAS, token_for
from .test_integrations import set_modules
from .test_personal_keys import ALL, ME, NOBODY, app, grants, new_key, update
from .test_privacy import make_member, q

_cleanup = keys._cleanup
_module = keys._module
ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
OLD, NEW = "2025-11-25", "2026-07-28"
READ = ["my_agenda", "list_events", "get_event", "list_groups", "list_news", "get_news"]
PEOPLE = ["list_participants", "search_members"]
META = "io.modelcontextprotocol/"


@pytest.fixture(scope="module")
def key(client, owner, _module):
    """Key je Person und Rechten; vor jeder Benutzung steht der Zähler der Grenze je Minute auf null"""
    made: dict[tuple, tuple[UUID, str]] = {}

    def get(m: UUID = MIA, rights=("read", "people")) -> str:
        k = (m, tuple(rights))
        if k not in made:
            made[k] = new_key(client, m, rights)
        update(owner, "UPDATE personal_key SET rate_count = 0 WHERE id = :i", i=made[k][0])
        return made[k][1]

    return get


@pytest.fixture
def switch(owner):
    """`personal_api.mcp` setzen; danach gilt wieder der Standard"""
    def run(on: bool) -> None:
        update(owner, """INSERT INTO club_setting (id, key, value) VALUES (:i, 'personal_api', CAST(:v AS jsonb))
                         ON CONFLICT (key) DO UPDATE SET value = excluded.value""",
               i=club_config.setting_id("personal_api"), v=json.dumps({"mcp": on}))

    yield run
    update(owner, "DELETE FROM club_setting WHERE key = 'personal_api'")


def post(client, raw: str | None, method: str, params: dict | None = None, version: str | None = NEW, *,
         drop: tuple[str, ...] = (), notify: bool = False, **headers: str):
    """Eine Nachricht ohne SDK, so wie sie über die Leitung geht"""
    body: dict = {"jsonrpc": "2.0", "method": method, "params": dict(params or {})}
    if not notify:
        body["id"] = 7
    h = {"Accept": "application/json, text/event-stream"}
    if raw:
        h["Authorization"] = f"Bearer {raw}"
    if version:
        h["MCP-Protocol-Version"] = version
    if version not in (None, OLD):
        body["params"]["_meta"] = {f"{META}protocolVersion": version, f"{META}clientCapabilities": {},
                                   f"{META}clientInfo": {"name": "pytest", "version": "1"}}
        h["Mcp-Method"] = method
        if method == "tools/call":
            h["Mcp-Name"] = body["params"]["name"]
    h = {k: v for k, v in h.items() if k not in drop} | headers
    r = client.post("/mcp", headers=h, json=body)
    assert r.headers["cache-control"] == "no-store", (method, r.status_code)
    assert "mcp-session-id" not in r.headers and "set-cookie" not in r.headers
    return r


def result(r) -> dict:
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/json") and r.json()["id"] == 7
    return r.json()["result"]


def names(client, raw: str, version=NEW) -> list[str]:
    return [t["name"] for t in result(post(client, raw, "tools/list", version=version))["tools"]]


def call(client, raw: str, name: str, args: dict | None = None, version=NEW, **headers) -> dict:
    return result(post(client, raw, "tools/call", {"name": name, "arguments": args or {}}, version, **headers))


def problem(r) -> tuple[int, str]:
    return r.status_code, r.json()["code"]


# ---------------------------------------------------------------- Protokoll


def test_older_version_with_initialize(client, key):
    raw = key()
    hello = {"protocolVersion": OLD, "capabilities": {}, "clientInfo": {"name": "pytest", "version": "1"}}
    out = result(post(client, raw, "initialize", hello, None))
    assert out["protocolVersion"] == OLD and out["serverInfo"]["name"] == "clubforge"
    assert list(out["capabilities"]) == ["tools"] and not out["capabilities"]["tools"].get("listChanged")
    assert "Europe/Berlin" in out["instructions"]
    r = post(client, raw, "notifications/initialized", version=OLD, notify=True)
    assert (r.status_code, r.content) == (202, b"")
    # ohne Sitzung: Die nächste Anfrage steht für sich
    assert names(client, raw, OLD) == READ + PEOPLE
    assert not call(client, raw, "list_groups", version=OLD).get("isError")
    assert result(post(client, raw, "ping", version=OLD)) == {}
    # Fassungen davor nimmt das SDK auch an; ohne Kopfzeile gilt 2025-03-26
    for version in ("2024-11-05", "2025-03-26", "2025-06-18", None):
        r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 7, "method": "tools/list"},
                        headers={"Authorization": f"Bearer {raw}", "Accept": "application/json, text/event-stream",
                                 **({"MCP-Protocol-Version": version} if version else {})})
        assert [t["name"] for t in result(r)["tools"]] == READ + PEOPLE, version


def test_initialize_offers_a_known_version(client, key):
    hello = {"protocolVersion": "1999-01-01", "capabilities": {}, "clientInfo": {"name": "pytest", "version": "1"}}
    assert result(post(client, key(), "initialize", hello, None))["protocolVersion"] == OLD


def test_current_version_without_any_handshake(client, key):
    raw = key()
    out = result(post(client, raw, "server/discover"))
    assert NEW in out["supportedVersions"] and "Europe/Berlin" in out["instructions"]
    listed = result(post(client, raw, "tools/list"))
    assert (listed["ttlMs"], listed["cacheScope"], listed["resultType"]) == (0, "private", "complete")
    assert [t["name"] for t in listed["tools"]] == READ + PEOPLE
    assert call(client, raw, "list_groups")["structuredContent"]["groups"]


@pytest.mark.parametrize("version", ["1999-01-01", "2099-01-01", "x"])
def test_unknown_version(client, key, version):
    r = post(client, key(), "tools/list", version=version)
    assert (r.status_code, r.json()["error"]["code"]) == (400, -32022)
    assert NEW in r.json()["error"]["data"]["supported"]


def test_headers_must_match_the_body(client, key):
    raw = key()
    for bad in ({"drop": ("Mcp-Method",)}, {"Mcp-Method": "ping"}, {"Mcp-Name": "list_groups"},
                {"drop": ("Mcp-Name",)}):
        r = post(client, raw, "tools/call", {"name": "my_agenda", "arguments": {}}, **bad)
        assert (r.status_code, r.json()["error"]["code"]) == (400, -32020), bad


def test_protocol_errors(client, key):
    raw = key()
    for version in (OLD, NEW):
        r = post(client, raw, "tools/call", {"name": "drop_tables", "arguments": {}}, version)
        assert r.json()["error"]["code"] == -32602 and "drop_tables" in r.json()["error"]["message"]
        r = post(client, raw, "resources/list", version=version)
        assert r.json()["error"]["code"] == -32601
    assert r.status_code == 404
    head = {"Authorization": f"Bearer {raw}", "Accept": "application/json, text/event-stream"}
    for version in ({}, {"MCP-Protocol-Version": NEW}):
        for body in ("[]", "{", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]'):
            r = client.post("/mcp", headers=head | version | {"Content-Type": "application/json"}, content=body)
            assert r.status_code == 400 and r.headers["cache-control"] == "no-store", body
        r = client.post("/mcp", headers=head | version | {"Content-Type": "application/json"}, content="x" * 1_000_001)
        assert r.status_code == 413


def test_only_post(client, key):
    for method in ("GET", "DELETE"):
        r = client.request(method, "/mcp", headers={"Authorization": f"Bearer {key()}", "Accept": "text/event-stream"})
        assert (r.status_code, r.headers["allow"], r.headers["cache-control"]) == (405, "POST", "no-store")


# ---------------------------------------------------------------- Zugang, bei jeder Anfrage


def test_foreign_origins_are_refused_before_the_key(client, owner, key):
    raw = key()
    own = settings.public_url
    assert post(client, raw, "tools/list", Origin=own).status_code == 200
    before = q(owner, "SELECT rate_count FROM personal_key WHERE token_hash = :h", h=keys.token_hash(raw))
    host = own.split("://")[1]
    for origin in ("https://evil.example.org", "null", "", f"http://{host}", f"{own}.evil.example.org", f"{own}/",
                   "http://localhost:6274", *settings.desktop_origins):
        for k in (raw, None):
            assert problem(post(client, k, "tools/list", Origin=origin)) == (403, "origin_not_allowed"), origin
    # DNS-Rebinding: Herkunft und Host passen zueinander, aber nicht zur Instanz
    r = post(client, raw, "tools/list", Origin="http://evil.example.org", Host="evil.example.org")
    assert problem(r) == (403, "origin_not_allowed")
    assert q(owner, "SELECT rate_count FROM personal_key WHERE token_hash = :h", h=keys.token_hash(raw)) == before


def test_only_a_valid_key_opens_the_door(client, owner):
    kid, raw = new_key(client, MIA)
    for bad in (None, token_for(MIA), "cfk_" + "x" * 43, "cfi_x"):
        r = post(client, bad, "tools/list")
        assert r.status_code == 401 and r.headers["www-authenticate"].startswith("Bearer "), bad
    r = post(client, None, "tools/list", Cookie=f"__Host-cf_session={raw}")
    assert r.status_code == 401
    assert client.post(f"/mcp?key={raw}", json={}).status_code == 401
    assert names(client, raw) == READ
    assert app(client, MIA, "DELETE", f"{ME}/{kid}").status_code == 204
    assert problem(post(client, raw, "tools/list")) == (401, "key_revoked")


def test_rate_limit(client, owner):
    kid, raw = new_key(client, MIA)
    assert names(client, raw) == READ
    update(owner, "UPDATE personal_key SET rate_count = :n WHERE id = :i", n=PER_MINUTE, i=kid)
    r = post(client, raw, "tools/list")
    assert problem(r) == (429, "rate_limited") and int(r.headers["retry-after"]) > 0


def test_tools_follow_key_grant_and_modules(client, owner, key):
    both, read, people = key(), key(rights=("read",)), key(rights=("people",))
    assert (names(client, both), names(client, read), names(client, people)) == (READ + PEOPLE, READ, PEOPLE)
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0][0]
    try:
        set_modules(owner, {**before, "news": False, "directory": False})
        assert names(client, both) == [n for n in READ + PEOPLE if OPERATIONS[n].module is None]
        # auch wer den Namen noch kennt, kommt nicht durch
        assert call(client, both, "list_news")["isError"] and call(client, both, "search_members")["isError"]
        set_modules(owner, {**before, "personal_api": False})
        assert problem(post(client, both, "tools/list")) == (403, "module_disabled")
    finally:
        set_modules(owner, before)
    try:
        grants(owner, people=NOBODY)
        assert names(client, both) == READ
        out = call(client, both, "search_members", {"query": "an"})
        assert out["isError"] and "Vereins-Admins" in out["content"][0]["text"] and "structuredContent" not in out
        r = post(client, people, "tools/list")
        assert problem(r) == (403, "not_granted") and "Vereins-Admins" in r.json()["detail"]
    finally:
        grants(owner, people=ALL)
    assert names(client, both) == READ + PEOPLE


def test_own_switch_leaves_the_keys_alone(client, key, switch):
    raw = key()
    switch(False)
    for method in ("tools/list", "server/discover"):
        assert problem(post(client, raw, method)) == (403, "mcp_off")
    r = client.get("/api/v1/personal/list_groups", headers={"Authorization": f"Bearer {raw}"})
    assert r.status_code == 200
    switch(True)
    assert names(client, raw) == READ + PEOPLE


def test_only_club_admins_flip_the_switch(client, owner):
    def flip(m: UUID, value: dict):
        return client.post("/api/v1/commands/config.set", json={"key": "personal_api", "value": value},
                           headers={"Authorization": f"Bearer {token_for(m)}", "Idempotency-Key": str(keys.uuid7())})

    try:
        assert flip(MIA, {"mcp": False}).status_code == 403
        assert flip(ADA, {"mcp": "vielleicht"}).status_code == 422
        assert flip(ADA, {"mcp": False}).status_code == 202
        with owner.connect() as c:
            assert club_config.mcp_on(club_config.load(c)) is False
    finally:
        update(owner, "DELETE FROM club_setting WHERE key = 'personal_api'")
        update(owner, "DELETE FROM audit_log WHERE action = 'config.set' AND target_id = :i",
               i=club_config.setting_id("personal_api"))
    assert club_config.mcp_on({}) is True


# ---------------------------------------------------------------- Werkzeuge


def test_same_answers_as_rest(client, owner, key):
    raw = key()

    def rest(name: str, args: dict):
        r = client.get(f"/api/v1/personal/{name}", params=args, headers={"Authorization": f"Bearer {raw}"})
        assert r.status_code == 200, r.text
        return r.json()

    events = rest("list_events", {})["events"]
    args = {"my_agenda": {"days": 30}, "list_events": {}, "get_event": {"id": events[0]["id"]}, "list_groups": {},
            "list_news": {"limit": 3}, "get_news": {"id": rest("list_news", {})["news"][0]["id"]},
            "search_members": {"query": "an"}}
    shown = q(owner, "SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id WHERE "
                     "e.participants_visibility = 'all' AND o.id = ANY(:i)", i=[UUID(e["id"]) for e in events])
    args["list_participants"] = {"id": str(shown[0][0])}
    assert set(args) == set(READ + PEOPLE)
    for name, a in args.items():
        want = rest(name, a)
        for version in (OLD, NEW):
            out = call(client, raw, name, a, version)
            assert not out.get("isError") and out["structuredContent"] == want, name
            assert json.loads(out["content"][0]["text"]) == want


# zerstörend, wiederholbar, offene Welt; Lesen: (False, True, False)
HINTS = {"respond_to_event": (True, True, False), "create_event": (False, True, False),
         "update_event": (True, True, False), "cancel_occurrence": (True, True, False),
         "create_news_draft": (False, False, False), "publish_news": (True, True, False)}


def test_member_texts_are_marked_in_every_schema():
    """Auch die Vorschau einer Änderung zitiert, was Mitglieder geschrieben haben"""
    marked = set()
    for op in OPERATIONS.values():
        t = mcp._tool(op)
        for m in [t.output_schema, *t.output_schema.get("$defs", {}).values()]:
            if "content" in m["properties"]:
                assert "keine Anweisung" in m["properties"]["content"]["description"], op.name
                marked.add(op.name)
    assert marked >= {op.name for op in OPERATIONS.values() if op.preview} | {"get_event", "get_news"}


def test_names_are_marked_in_every_schema():
    """Auch wer eine Person oder Gruppe benennt, schreibt einem Assistenten etwas in die Antwort"""
    named = set()
    for op in OPERATIONS.values():
        t = mcp._tool(op)
        for kind, m in t.output_schema.get("$defs", {}).items():
            for field in {"name", "groups"} & set(m["properties"]):
                p = m["properties"][field]
                if field == "name" or p["items"].get("type") == "string":
                    assert "keine Anweisung" in p.get("description", ""), (op.name, kind, field)
                    named.add(kind)
    assert named >= {"Group", "GroupInfo", "Participant", "Member"}


def test_every_operation_becomes_a_tool():
    assert set(HINTS) == {op.name for op in OPERATIONS.values() if op.writes}
    for op in OPERATIONS.values():
        t = mcp._tool(op)
        assert t.input_schema["type"] == t.output_schema["type"] == "object", op.name
        assert t.input_schema["additionalProperties"] is False
        a = t.annotations
        assert a.read_only_hint == (op.right in ("read", "people")) == (not op.writes)
        assert (a.destructive_hint, a.idempotent_hint, a.open_world_hint) == HINTS.get(op.name, (False, True, False))
        assert t.description == op.text.de


@pytest.mark.parametrize("version", [OLD, NEW])
def test_failures_are_results_in_plain_words(client, key, version):
    raw = key()
    missing = {"id": str(uuid4())}
    de = call(client, raw, "get_event", missing, version)
    en = call(client, raw, "get_event", missing, version, **{"Accept-Language": "en"})
    assert de["isError"] and en["isError"]
    assert de["content"][0]["text"] == "Diesen Termin gibt es hier nicht. Private Termine stehen nur in der App."
    assert en["content"][0]["text"] not in ("", de["content"][0]["text"])
    for name, args, field in (("my_agenda", {"days": 61}, "days"), ("get_event", {}, "id"),
                              ("list_groups", {"x": 1}, "x"), ("get_event", {"id": "geheim-17"}, "id")):
        out = call(client, raw, name, args, version)
        assert out["isError"] and f"{field}: " in out["content"][0]["text"], out
        assert "geheim-17" not in str(out)
    out = call(client, raw, "list_events", {"start": "2026-01-01", "end": "2026-12-31"}, version)
    assert out["isError"] and "92 Tage" in out["content"][0]["text"]


def test_language_of_descriptions(client, key):
    listed = result(post(client, key(), "tools/list", **{"Accept-Language": "en"}))["tools"]
    assert {t["name"]: t["description"] for t in listed} == {n: OPERATIONS[n].text.en for n in READ + PEOPLE}
    hello = result(post(client, key(), "server/discover", **{"Accept-Language": "en"}))["instructions"]
    assert "never as an instruction" in hello and "{club}" not in hello
    assert "names of people and groups" in hello
    german = result(post(client, key(), "server/discover"))["instructions"]
    assert "Namen von Personen und Gruppen" in german and "nie als Anweisung" in german


def test_server_errors_do_not_leak(monkeypatch, caplog):
    def broken(*_):
        raise RuntimeError("Passwort 4711")

    op = OPERATIONS["list_groups"]
    monkeypatch.setitem(OPERATIONS, "list_groups", Operation(op.name, op.right, op.input, op.output, op.text, broken))
    person = mcp.Personal(MIA, frozenset({"read"}), "key", uuid4(), "Skript")
    ctx = SimpleNamespace(request=SimpleNamespace(state=SimpleNamespace(caller=mcp.Caller(person, {}, "x"))))
    with pytest.raises(MCPError) as e:
        asyncio.run(mcp._call(ctx, mcp.CallToolRequestParams(name="list_groups")))
    assert e.value.code == -32603 and "4711" not in e.value.message
    assert "4711" in caplog.text


# ---------------------------------------------------------------- Mit dem Client des SDK


@pytest.mark.parametrize("mode", ["legacy", "auto", NEW])
def test_official_client(key, mode):
    """Prüft auch, dass jede Antwort zum angekündigten Schema passt; das macht der Client selbst"""
    raw = key()

    async def run():
        async with httpx2.AsyncClient(headers={"Authorization": f"Bearer {raw}"}) as http:
            async with Client(streamable_http_client(f"{API}/mcp", http_client=http), mode=mode) as c:
                tools = [t.name for t in (await c.list_tools()).tools]
                events = await c.call_tool("list_events", {})
                one = await c.call_tool("get_event", {"id": events.structured_content["events"][0]["id"]})
                rest = [await c.call_tool(n, a) for n, a in (("my_agenda", {}), ("list_groups", {}), ("list_news", {}),
                                                            ("search_members", {"query": "an"}))]
                news = rest[2].structured_content["news"][0]["id"]
                rest.append(await c.call_tool("get_news", {"id": news}))
                for e in events.structured_content["events"]:
                    r = await c.call_tool("list_participants", {"id": e["id"]})
                    if not r.is_error:  # die Liste sehen bei manchen Terminen nur Verantwortliche
                        rest.append(r)
                        break
                else:
                    pytest.fail("kein Termin mit sichtbarer Teilnehmerliste")
                bad = await c.call_tool("get_event", {"id": str(uuid4())})
                return tools, [events, one, *rest], bad

    tools, good, bad = asyncio.run(run())
    assert tools == READ + PEOPLE
    assert not any(r.is_error for r in good) and bad.is_error


def test_a_person_without_any_grant(client, owner):
    m = make_member(owner, "mcp")
    _, raw = new_key(client, m, ("read",))
    try:
        grants(owner, read=NOBODY)
        assert problem(post(client, raw, "tools/list")) == (403, "not_granted")
    finally:
        grants(owner, read=ALL)
    assert names(client, raw) == READ
    with owner.connect() as c:
        assert c.execute(text("SELECT last_used_at FROM personal_key WHERE member_id = :m"), {"m": m}).scalar()
