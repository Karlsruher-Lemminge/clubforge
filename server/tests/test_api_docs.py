"""`docs/api/` und `docs/mcp/` passen zum Code: erzeugte Teile, Vollständigkeit, Fehlercodes, Beispiele, Verweise.
Ohne Datenbank und ohne Stack: `pytest --noconftest tests/test_api_docs.py`."""

import importlib.util
import json
import re
import threading
import urllib.error
import urllib.request
from http.server import HTTPServer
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
    assert {n.split("#")[0] for n in RECORDED["webhooks"]} == set(webhooks.CATALOG)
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
                    "plugin_account", "invalid_event_type", "invalid_url", "plugin_disabled"}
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
    spec = importlib.util.spec_from_file_location(name, DOCS / "api" / "beispiele" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SECRET = "whsec_beispiel"


def test_signature_in_the_docs_is_real():
    receiver = load("webhook_empfaenger")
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
    receiver = load("webhook_empfaenger")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("WHSEC", SECRET)
    server = HTTPServer(("127.0.0.1", 0), receiver.Receiver)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    body = webhooks.dumps(RECORDED["webhooks"]["CommitmentChanged"]["body"]).encode()
    import time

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
