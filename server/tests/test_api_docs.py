"""`docs/api/` und `docs/mcp/` passen zum Code: erzeugte Teile, Vollständigkeit, Fehlercodes, Beispiele, Verweise.
Ohne Datenbank und ohne Stack: `pytest --noconftest tests/test_api_docs.py`."""

import http.client
import importlib.util
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import HTTPServer, ThreadingHTTPServer
from pathlib import Path

import pytest

import clubforge
from clubforge import api_docs, club_config, integrations, webhooks
from clubforge.personal.operations import OPERATIONS

HERE = Path(__file__).resolve().parent
# im Test-Container unter /app/docs eingehängt, im Repo eine Ebene höher
DOCS = next(p for p in (HERE.parent / "docs", HERE.parents[1] / "docs") if (p / "api").is_dir())
CODE = Path(clubforge.__file__).parent
PAGES = {str(p.relative_to(DOCS)): p.read_text(encoding="utf-8") for p in api_docs.pages(DOCS)}
RECORDED = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (DOCS / "api" / "aufnahmen").glob("*.json")}


def test_generated_parts_are_current():
    assert api_docs.stale(DOCS) == [], "scripts/api-docs.sh ausführen"


def test_nothing_is_missing():
    used = api_docs.used(DOCS)
    assert used["funktion"] == used["werkzeug"] == set(OPERATIONS)
    assert used["endpunkt"] == {n for n in api_docs.endpoints() if not api_docs.only_plugins(n)}
    assert used["baustein"] | {"ui.section"} == set(integrations.UI_SCHEMAS)
    assert {n.split("#")[0] for n in RECORDED["webhooks"]} == set(webhooks.ACCOUNT_CATALOG)
    assert {"funktionen", "objekte", "rechte-persoenlich", "rechte-dienstkonto", "werkzeuge", "endpunkte",
            "ereignisse", "nutzdaten", "zustellung", "grenzen"} <= set(used)


def test_recordings_still_fit_the_models():
    for name, r in RECORDED["persoenlich"].items():
        if r["status"] == 200:
            op = OPERATIONS[name.split("#")[0]]
            assert op.output.model_validate(r["response"]).model_dump(mode="json").keys() == r["response"].keys()
            if r.get("body"):
                op.input.model_validate(r["body"])


# ---------------------------------------------------------------- Fehlercodes

RAISED = re.compile(r"""(?:Problem\(\s*\d{3},\s*f?|(?:RateLimited|NotifyLimited)\(\s*|
                            super\(\)\.__init__\(\s*\d{3},\s*)"([a-z_{}.]+)\"""", re.X)
# Nur Sitzung der App oder Verwaltung: Programme sehen diese Codes nie
NOT_FOR_PROGRAMS = {"right_not_granted", "too_many_keys", "key_not_found", "connection_not_found", "name_taken",
                    "plugin_account", "invalid_event_type", "invalid_url", "plugin_disabled", "webhook_disabled",
                    "test_pending", "delivery_pending"}
STATES = {"key_{k.state}": ("key_expired", "key_revoked"), "token_{c.state}": ("token_expired", "token_revoked"),
          "token_{row.state}": ("token_expired", "token_revoked")}


def raised(*files: str) -> set[str]:
    out: set[str] = set()
    for f in files:
        for m in RAISED.finditer((CODE / f).read_text(encoding="utf-8")):
            out |= set(STATES.get(m[1], (m[1],)))
    return out - NOT_FOR_PROGRAMS


def test_every_error_code_is_explained():
    personal = raised("personal/principal.py", "personal/changes.py", "personal/operations.py", "personal/mcp.py",
                      "personal/oauth.py") | {"invalid_input", "module_disabled"}
    assert len(personal) > 20
    text = PAGES["api/regeln.md"]
    assert {c for c in personal if f"`{c}`" not in text} == set()
    # Endpunkte für Plugins stehen in docs/plugins
    outside = raised("integrations.py") - {
        "plugin_not_found", "use_records", "invalid_command"}  # der letzte: Knopfdruck in der App (`ext.action`)
    assert len(outside) > 10
    assert {c for c in outside if f"`{c}`" not in PAGES["api/integration.md"]} == set()
    errors = set(re.findall(r'TokenError\(\s*"([a-z_]+)"', (CODE / "personal/oauth.py").read_text(encoding="utf-8")))
    assert {c for c in errors if f"`{c}`" not in PAGES["mcp/protokoll.md"]} == set()


def test_no_invented_error_codes():
    """Jeder Code in einer Fehlertabelle (`| 4xx | `code` |`) kommt im Server vor"""
    source = "\n".join(p.read_text(encoding="utf-8") for p in CODE.rglob("*.py"))
    known = {c for cs in STATES.values() for c in cs}
    found = set()
    for page, text in PAGES.items():
        for row in re.findall(r"^\| `?[45]\d\d`? \|([^|]+)\|", text, re.M):
            for code in re.findall(r"`([a-z_]+)`", row):
                found.add(code)
                assert code in known or f'"{code}"' in source, (page, code)
    assert len(found) > 30


# ---------------------------------------------------------------- Angaben, die von Hand im Text stehen


def test_facts_in_the_prose():
    from mcp_types.version import KNOWN_PROTOCOL_VERSIONS

    protocol = PAGES["mcp/protokoll.md"]
    assert club_config.ASSISTANTS == ("claude.ai",) and "personal_api" in club_config.DEFAULT_OFF
    assert "integrations" in club_config.DEFAULT_OFF
    assert {v for v in KNOWN_PROTOCOL_VERSIONS if f"`{v}`" not in protocol} == set()


# ---------------------------------------------------------------- Beispiele


def load(name: str):
    spec = importlib.util.spec_from_file_location(Path(name).stem, DOCS / name)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SECRET = "whsec_beispiel"


def test_signature_in_the_docs_is_real():
    receiver = load("api/beispiele/webhook_empfaenger.py")
    for r in RECORDED["webhooks"].values():
        body = webhooks.dumps(r["body"]).encode()
        head = r["headers"]["X-Clubforge-Signature"]
        now = int(re.search(r"t=(\d+)", head)[1])
        for verify in (receiver.verify, webhooks.verify):
            assert verify(SECRET, head, body, now=now)
            assert not verify(SECRET, head, body + b" ", now=now)
            assert not verify("whsec_anderes", head, body, now=now)
            assert not verify(SECRET, head, body, now=now + 301)
        for bad in ("", "t=1", "v1=x", "t=x,v1=y", f"t={now},v1=ü"):
            assert not receiver.verify(SECRET, bad, body, now=now), bad


def test_receiver_counts_each_event_once(tmp_path, monkeypatch, capsys):
    receiver = load("api/beispiele/webhook_empfaenger.py")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("WHSEC", SECRET)
    server = HTTPServer(("127.0.0.1", 0), receiver.Receiver)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    body = webhooks.dumps(RECORDED["webhooks"]["CommitmentChanged"]["body"]).encode()

    def send(sign: str) -> int:
        r = urllib.request.Request(f"http://127.0.0.1:{server.server_port}/", data=body,
                                   headers={"X-Clubforge-Signature": sign})
        try:
            return urllib.request.urlopen(r, timeout=5).status
        except urllib.error.HTTPError as e:
            return e.code

    good = webhooks.sign(SECRET, int(time.time()), body)
    try:
        assert [send(good), send(good), send(good[:-1] + ("0" if good[-1] != "0" else "1")), send("")] == \
            [204, 204, 401, 401]
    finally:
        server.shutdown()
    assert capsys.readouterr().out.count("CommitmentChanged") == 1


# Programm, Klasse, Argumente vor dem Port
RECEIVERS = [("api/beispiele/webhook_empfaenger.py", "Receiver", []),
             ("beispiele/hallenbelegung.py", "Empfang", ["empfang"])]


@pytest.mark.parametrize(("name", "_", "args"), RECEIVERS)
@pytest.mark.parametrize("secret", [None, "", "  "])
def test_receivers_need_a_secret(name, _, args, secret, tmp_path):
    """Mit leerem Geheimnis könnte jeder unterschreiben"""
    env = {k: v for k, v in os.environ.items() if k != "WHSEC"} | ({} if secret is None else {"WHSEC": secret})
    r = subprocess.run([sys.executable, str(DOCS / name), *args, "0"], env=env, cwd=tmp_path, capture_output=True,
                       text=True, timeout=10)
    assert r.returncode == 1 and "WHSEC" in r.stderr and "Traceback" not in r.stderr, r


@pytest.fixture(params=RECEIVERS, ids=lambda r: Path(r[0]).stem)
def running(request, tmp_path):
    """Das Programm, wie man es startet"""
    name, _, args = request.param
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    p = subprocess.Popen([sys.executable, str(DOCS / name), *args, str(port)], cwd=tmp_path, text=True,
                         env={**os.environ, "WHSEC": SECRET}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                time.sleep(0.1)
        yield p, port
    finally:
        p.kill()
        p.wait()


def deliver(port: int, body: bytes, delivery: str = "x", **headers: str) -> int:
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        c.request("POST", "/", body, {"X-Clubforge-Signature": webhooks.sign(SECRET, int(time.time()), body),
                                      "X-Clubforge-Delivery": delivery, **headers})
        return c.getresponse().status
    finally:
        c.close()


def test_receivers_survive_broken_requests(running):
    p, port = running
    body = webhooks.dumps(RECORDED["webhooks"]["ExtensionAction"]["body"]).encode()
    half = socket.create_connection(("127.0.0.1", port), timeout=5)
    with half:
        half.sendall(b"POST / HTTP/1.1\r\nContent-Length: 1000\r\n\r\nhalb")
        assert deliver(port, body) == 204  # die halbe Anfrage hält die nächste nicht auf
    for size in ("1000000000", "-1", "viel"):
        with socket.create_connection(("127.0.0.1", port), timeout=5) as s:  # Antwort, ohne auf den Rest zu warten
            s.sendall(f"POST / HTTP/1.1\r\nContent-Length: {size}\r\n\r\n".encode())
            assert b" 413 " in s.recv(100), size
    assert deliver(port, body) == 204 and p.poll() is None


def test_receivers_count_by_the_signed_body(running):
    """Die Kopfzeile ist nicht unterschrieben: Mit einer anderen zählt eine Wiederholung trotzdem nicht neu"""
    p, port = running
    event = json.loads(json.dumps(RECORDED["webhooks"]["ExtensionAction"]["body"]))
    event["data"]["action"] = "kommt"
    first = webhooks.dumps(event).encode()
    second = webhooks.dumps({**event, "id": "zwei", "delivery_id": "zwei"}).encode()
    sent = [(first, "a"), (first, "b"), (first, "c"), (second, "a")]
    assert [deliver(port, body, delivery) for body, delivery in sent] == [204] * 4
    p.kill()
    assert len(p.communicate()[0].splitlines()) == 2


@pytest.mark.parametrize(("name", "handler", "_"), RECEIVERS)
def test_receivers_hang_up_on_silence(name, handler, _, monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    cls = getattr(load(name), handler)
    assert cls.timeout and cls.timeout <= 30
    monkeypatch.setattr(cls, "timeout", 0.3)
    server = ThreadingHTTPServer(("127.0.0.1", 0), cls)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with socket.create_connection(server.server_address, timeout=5) as s:
            s.sendall(b"POST / HTTP/1.1\r\nContent-Length: 10\r\n\r\nhalb")
            assert s.recv(100) == b""
    finally:
        server.shutdown()
        server.server_close()


def test_openapi_describes_the_real_errors():
    api = integrations.api.openapi()
    assert "HTTPValidationError" not in json.dumps(api)
    shown = RECORDED["integration"]["PUT /ext/{namespace}/{type}/{key}#form"]["response"]
    for path, methods in api["paths"].items():
        for method, op in methods.items():
            schema = op["responses"]["422"]["content"]["application/problem+json"]["schema"]
            assert schema["properties"].keys() == shown.keys(), (method, path)
            assert schema["properties"]["issues"]["items"]["properties"].keys() == shown["issues"][0].keys()
    # dieselbe Beschreibung in der Haupt-API, `issues` ist dort freiwillig
    main = importlib.import_module("clubforge.main").app.openapi()
    assert "HTTPValidationError" not in json.dumps(main)
    for path, method in (("/api/v1/personal/my_agenda", "get"), ("/api/v1/commands/{name}", "post")):
        assert main["paths"][path][method]["responses"]["422"] == op["responses"]["422"], path
    assert "issues" not in schema["required"]


def test_no_credentials_and_only_example_hosts():
    files = [p for d in ("api", "mcp") for p in (DOCS / d).rglob("*") if p.is_file()]
    for p in files:
        text = p.read_text(encoding="utf-8")
        assert not re.search(r"\b(cf[kior]_|whsec_)(?!beispiel)[A-Za-z0-9_-]{16,}", text), p
        assert not re.search(r"(?<![\w.])(?:127\.0\.0\.1:\d+|api:8000|dev\.clubforge)", text), p


# ---------------------------------------------------------------- Verweise


def anchors(text: str) -> set[str]:
    """Anker wie auf GitHub"""
    out: dict[str, int] = {}
    for head in re.findall(r"^#{1,6} (.+?)\s*$", re.sub(r"^```.*?^```", "", text, flags=re.S | re.M), re.M):
        plain = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", head).replace("`", "")
        slug = re.sub(r"[^\w\- ]", "", plain.lower()).replace(" ", "-")
        n = out.get(slug)
        out[slug] = 0 if n is None else n + 1
        if n is not None:
            out[f"{slug}-{n + 1}"] = 0
    return set(out)


@pytest.mark.parametrize("page", [*PAGES, "programme.md", "integrationen.md"])
def test_links(page):
    path = DOCS / page
    text = re.sub(r"^```.*?^```", "", path.read_text(encoding="utf-8"), flags=re.S | re.M)
    for target in re.findall(r"\]\(([^)\s]+)\)", text):
        if re.match(r"[a-z]+:", target):
            continue
        file, _, anchor = target.partition("#")
        to = (path.parent / file).resolve() if file else path
        if DOCS.resolve() not in to.parents and to != DOCS.resolve():
            continue  # außerhalb von docs/ liegt im Test-Container nichts
        assert to.exists(), (page, target)
        if anchor:
            assert anchor in anchors(to.read_text(encoding="utf-8")), (page, target)
