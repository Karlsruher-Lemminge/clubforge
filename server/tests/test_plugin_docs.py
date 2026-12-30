"""Vorlagen (`plugins/vorlagen`) und Rezepte (`docs/plugins/rezepte`): Was dort steht, nimmt der Server an, und die
Dienste laufen gegen ihn. Die Seiten selbst bedient `e2e/tests/62-plugin-vorlagen.spec.ts` im Browser.

In einem Rezept trägt jeder Codeblock, der eine Datei ist, deren Namen hinter der Sprache (```json formular.json)."""

import base64
import hashlib
import hmac
import importlib
import json
import os
import re
import smtplib
import socket
import ssl
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from urllib.request import urlopen

import httpx
import jwt
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import text

from clubforge import db, keys
from clubforge.config import settings
from clubforge.plugins import anonymous, registry, tokens
from clubforge.plugins.session import PluginUser

from .conftest import API, PERSONAS, token_for
from .test_integrations import api, deliveries, enqueue, go, one, stored_event
from .test_plugin_records_db import consent
from .test_plugins_admin import SCHWIMMEN, call, entry, ok, problem, slug, upload, upload_zip  # noqa: F401

HERE = Path(__file__).resolve().parent
# im Test-Container unter /app eingehängt, im Repo eine Ebene höher; fehlt beides, bricht das Laden ab
ROOT = next(p for p in (HERE.parent, HERE.parents[1]) if (p / "plugins/vorlagen").is_dir())
TEMPLATES, DOCS = ROOT / "plugins/vorlagen", ROOT / "docs/plugins"
MANIFEST = "clubforge-plugin.json"
SERVICE = TEMPLATES / "dienst"
ADA, OLE, MIA = PERSONAS["ada"], PERSONAS["ole"], PERSONAS["mia"]


def folder(path: Path) -> dict[str, str]:
    return {p.name: p.read_text() for p in path.iterdir() if p.is_file()}


def recipe(name: str) -> dict[str, str]:
    source = (DOCS / f"rezepte/{name}.md").read_text()
    return {n: body for n, body in re.findall(r"^```\w+ (\S+)\n(.*?)^```$", source, re.M | re.S)}


RECIPES = {p.stem: recipe(p.stem) for p in sorted((DOCS / "rezepte").glob("*.md")) if p.stem != "README"}
# Vorlage, deren Dateien das Rezept ersetzt; `None`: nur das Manifest wird hochgeladen
BASE = {"umfrage-auswertung": "formular", "nur-fuer-rollen": "formular", "liste-bearbeiten": "web-app",
        "abstimmung": "web-app", "buchen-mit-belegung": "web-app", "belege-mit-foto": "web-app",
        "namen-anzeigen": "web-app", "termine-anzeigen": "web-app", "daten-loeschen": "web-app",
        "plan-als-pdf": "web-app",
        "kummerkasten": "dienst/paket", "karte-startseite": None, "auf-zusagen-reagieren": None,
        "benachrichtigung-senden": None, "anfragen-von-aussen": None, "formular-ohne-code": None,
        "update-neue-rechte": None, "mitglieder-liefern": None, "schema-aendern": None}


def install(client, slug: str, files: dict[str, str], **body) -> dict:  # noqa: F811
    """Wie in den Anleitungen: hochladen, „Im ganzen Verein“, alle Pflichtrechte"""
    doc = json.loads(files[MANIFEST]) | {"id": slug}
    rest = {n: c for n, c in files.items() if n != MANIFEST and not n.endswith(".py")}
    first = ok(upload_zip(client, doc, rest) if doc.get("pages") else upload(client, doc), 201)
    assert first["state"] == "review"
    service = {"service_url": "https://dienst.example.org"} if "service" in doc else {}
    bound = {"groups_bound": False} if doc.get("collections") or service else {}
    return ok(call(client, "POST", f"/{slug}/approve", json={"scopes": doc.get("scopes", []), **service, **bound,
                                                             **body}))


def test_jedes_rezept_ist_eingeordnet():
    assert set(RECIPES) == set(BASE)
    index = (DOCS / "rezepte/README.md").read_text()
    assert set(re.findall(r"\]\(([a-z-]+)\.md\)", index)) == set(BASE)


@pytest.mark.parametrize("name", ["formular", "web-app", "dienst/paket"])
def test_vorlage_laesst_sich_installieren(client, slug, name):  # noqa: F811
    files = folder(TEMPLATES / name)
    assert install(client, slug, files)["state"] == "active"
    assert files["clubforge-plugin.js"] == (DOCS / "sdk/clubforge-plugin.js").read_text(), "SDK neu hineinkopieren"
    for other in ("formular", "web-app"):
        assert {n: files[n] for n in ("farben.js", "style.css")}.items() <= folder(TEMPLATES / other).items()


@pytest.mark.parametrize("path", sorted((ROOT / "plugins/beispiele").glob("*/plugin")), ids=lambda p: p.parent.name)
def test_beispiel_laesst_sich_installieren(client, owner, slug, path):  # noqa: F811
    files, body = folder(path), {}
    if json.loads(files[MANIFEST]).get("private_group"):  # der Admin wählt eine Gruppe, in der er selbst ist
        body = {"groups_bound": None, "private_group": str(one(owner, """
            SELECT rm.rudel_id FROM rudel_membership rm JOIN member m ON m.id = rm.member_id
            JOIN rudel r ON r.id = rm.rudel_id WHERE m.email = 'ada.admin@example.org' AND r.kind <> 'all_members'
              AND r.archived_at IS NULL LIMIT 1""")[0])}
    assert install(client, slug, files, **body)["state"] == "active"
    assert files["clubforge-plugin.js"] == (DOCS / "sdk/clubforge-plugin.js").read_text(), "SDK neu hineinkopieren"
    assert files["farben.js"] == (TEMPLATES / "web-app/farben.js").read_text()


@pytest.mark.parametrize("name", [n for n, b in BASE.items() if MANIFEST in RECIPES[n]])
def test_rezept_laesst_sich_installieren(client, slug, name):  # noqa: F811
    base = folder(TEMPLATES / BASE[name]) if BASE[name] else {}
    assert set(RECIPES[name]) - {MANIFEST, "formular.json"} <= set(base) | {n for n in RECIPES[name]
                                                                          if n.endswith(".py")}
    assert install(client, slug, base | RECIPES[name])["state"] == "active"


@pytest.mark.parametrize("files", [folder(TEMPLATES / "formular"), RECIPES["umfrage-auswertung"],
                                   RECIPES["nur-fuer-rollen"]], ids=["vorlage", "umfrage", "rollen"])
def test_formular_passt_zur_sammlung(files):
    """`formular.json` und das Schema im Manifest beschreiben dieselben Felder"""
    form = json.loads(files["formular.json"])
    schema = json.loads(files[MANIFEST])["collections"][form["collection"]]["schema"]
    fields = {f["field"]: f for f in form["fields"]}
    assert set(fields) == set(schema["properties"]) and set(form["required"]) == set(schema["required"])
    kinds = {"select": "string", "text": "string", "multiline": "string", "date": "string", "number": "integer",
             "boolean": "boolean"}
    for name, prop in schema["properties"].items():
        f = fields[name]
        assert kinds[f["kind"]] == prop["type"], name
        assert [o["value"] for o in f.get("options", [])] == prop.get("enum", []), name
        assert (f["kind"] == "date") == (prop.get("format") == "date"), name


# ---------------------------------------------------------------- Dienst


@pytest.fixture
def service(monkeypatch, tmp_path):
    """Die Dateien der Vorlage `dienst` als Module, dazu die Python-Dateien aller Rezepte"""
    names = ["ed25519", "clubforge_api", "dienst"]
    for files in RECIPES.values():
        for n in files:
            if n.endswith(".py"):
                (tmp_path / n).write_text(files[n])
                names.append(n[:-3])
    monkeypatch.syspath_prepend(str(SERVICE))
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setenv("DATENBANK", str(tmp_path / "merkzettel.db"))
    mods = SimpleNamespace(**{n: importlib.import_module(n) for n in names})
    # Mitglieder und Tokens kennen die öffentliche Adresse, im Test-Container ist die API nur intern erreichbar
    monkeypatch.setattr(mods.clubforge_api, "URL", settings.public_url)
    monkeypatch.setattr(mods.clubforge_api, "API", settings.public_url)

    def inside(req, timeout):
        req.full_url = req.full_url.replace(settings.public_url, API, 1)
        return urlopen(req, timeout=timeout)

    monkeypatch.setattr(mods.clubforge_api.urllib.request, "urlopen", inside)
    yield mods
    for n in names:
        del sys.modules[n]


def use(monkeypatch, service, done: dict, slug: str) -> None:  # noqa: F811
    monkeypatch.setattr(service.clubforge_api, "TOKEN", done["token"])
    monkeypatch.setattr(service.clubforge_api, "SECRET", done["webhook_secret"])
    for m in vars(service).values():
        if hasattr(m, "SLUG"):
            monkeypatch.setattr(m, "SLUG", slug)


@pytest.fixture
def running():
    """Startet einen Handler auf einem freien Port und liefert seine Adresse"""
    from http.server import ThreadingHTTPServer
    servers = []

    def start(handler) -> str:
        servers.append(ThreadingHTTPServer(("127.0.0.1", 0), handler))
        threading.Thread(target=servers[-1].serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{servers[-1].server_address[1]}"

    yield start
    for s in servers:
        s.shutdown()
        s.server_close()


def person_token(slug: str, who) -> str:  # noqa: F811
    with db.tx(who) as c:
        return tokens.issue(c, PluginUser(plugin=registry.require(c, slug), member_id=who, via="app"))[0]


def signed(claims: dict, **header) -> str:
    key, kid = keys.signing_key()
    return jwt.encode(claims, key, algorithm="EdDSA", headers={"kid": kid, **header})


def bend(owner, slug: str, url: str):  # noqa: F811
    """Abo auf den Dienst im Test umbiegen; die Verwaltung nimmt http und 127.0.0.1 nicht an"""
    with owner.begin() as c:
        return c.execute(text("""UPDATE webhook_subscription s SET url = :u FROM plugin p
                                 WHERE p.slug = :s AND s.account_id = p.account_id RETURNING s.id"""),
                         {"u": f"{url}/webhook", "s": slug}).scalar_one()


def deliver(owner, sid, url: str, type_: str, aggregate, payload: dict) -> str:
    """Ereignis wie vom Worker zustellen; Ergebnis: Stand des Auftrags"""
    ev = stored_event(owner, type_, aggregate, payload)
    enqueue(owner, ev)
    row = next(d for d in deliveries(owner, sid) if d.event_id == ev.id)
    go(SimpleNamespace(port=int(url.rsplit(":", 1)[1])), row.id)
    return next(d for d in deliveries(owner, sid) if d.id == row.id).status


def test_dienst_prueft_plugin_token(client, owner, slug, service, monkeypatch):  # noqa: F811
    use(monkeypatch, service, install(client, slug, folder(SERVICE / "paket")), slug)
    consent(owner, entry_id(owner, slug), OLE)
    check = service.clubforge_api.person
    token = person_token(slug, OLE)
    good = jwt.decode(token, options={"verify_signature": False})
    assert check(token, slug)["sub"] == good["sub"]
    assert check(token, "anderes") is None
    head, payload, signature = token.split(".")
    assert check(f"{head}.{payload}.{signature[:-8]}AAAAAAAA", slug) is None
    assert check(signed(good), slug)["sub"] == good["sub"]
    for wrong in ({"exp": int(time.time()) - 1}, {"iss": "https://fremd.example.org"}, {"aud": f"plugin-anonym:{slug}"},
                  {"sub": None}, {"iat": None}):
        assert check(signed({k: v for k, v in (good | wrong).items() if v is not None}), slug) is None, wrong
    assert check(signed(good, kid="unbekannt"), slug) is None
    symmetric = jwt.encode(good, "geheim" * 8, algorithm="HS256", headers={"kid": keys.signing_key()[1]})
    assert check(symmetric, slug) is None
    for junk in ("", "a.b.c", "x", token + ".x", "é.é.é", f"W10.{payload}.{signature}", f"{head}.{payload}.AA",
                 base64.urlsafe_b64encode(b"[" * 40_000).decode() + ".a.b"):
        assert check(junk, slug) is None, junk
    # Zugang ohne Person
    access = anonymous.issue(slug)[0]
    assert service.clubforge_api.anonymous_ok(access, slug) and not service.clubforge_api.anonymous_ok(token, slug)
    assert check(access, slug) is None


def entry_id(owner, slug: str):  # noqa: F811
    return one(owner, "SELECT id FROM plugin WHERE slug = :s", s=slug).id


def test_dienst_schreibt_karte(client, owner, slug, service, monkeypatch):  # noqa: F811
    use(monkeypatch, service, install(client, slug, folder(SERVICE / "paket")), slug)
    assert service.dienst.day("2030-06-01T12:00:00Z") == service.dienst.day("2030-06-01T14:00:00+02:00") == "01.06."
    service.dienst.write_card()
    data = one(owner, "SELECT data FROM extension_record WHERE namespace = :s", s=slug).data
    assert data["title"] == "Nächste Termine" and data["link"]["url"].endswith(f"/plugin/{slug}/start")
    assert data.get("items") or data.get("text")
    # die Einstellung wirkt
    ok(call(client, "PUT", f"/{slug}/settings", json={"values": {"tage": 365}}))
    service.dienst.write_card()
    assert one(owner, "SELECT data FROM extension_record WHERE namespace = :s", s=slug).data["items"]


def test_karte_zeigt_nur_termine_fuer_alle(client, owner, slug, service, monkeypatch):  # noqa: F811
    """`/events` nennt auch Termine einzelner Gruppen; auf der Karte am Verein läsen sie alle"""
    use(monkeypatch, service, install(client, slug, folder(SERVICE / "paket")), slug)
    cf = service.clubforge_api
    now = datetime.now(UTC)
    found = cf.api("GET", "/events?" + str(httpx.QueryParams({"from": now.isoformat(),
                                                              "to": (now + timedelta(days=14)).isoformat()})))
    some = found["occurrences"]
    assert any(o["rudel_ids"] for o in some), "Der Seed hat Termine einzelner Gruppen"
    mine = {o["id"]: f"{o['id']} {bool(o['rudel_ids'])}" for o in some}
    real = cf.api

    def named(method, path, body=None):  # eindeutige Titel, sonst sagt die Karte nicht, welcher Termin es ist
        answer = real(method, path, body)
        for o in answer.get("occurrences", []):
            o["title"] = mine.get(o["id"], o["title"])
        return answer

    monkeypatch.setattr(cf, "api", named)
    service.dienst.write_card()
    data = one(owner, "SELECT data FROM extension_record WHERE namespace = :s", s=slug).data
    shown = {i["label"].split()[0] for i in data.get("items", [])}
    club = set(one(owner, """SELECT array_agg(o.id::text) AS ids FROM occurrence o JOIN event e ON e.id = o.event_id
                             WHERE e.visibility = 'club'""").ids)
    assert shown <= club
    assert len(shown) == min(5, sum(o["id"] in club and not o["cancelled_at"] for o in some))


GOOD = {"sub": "p", "iat": 1.0}


def test_dienst_haelt_kaputte_anfragen_aus(service, running, monkeypatch, capfd):
    """Halb, zu groß, unlesbar: eine Absage, nichts gespeichert, kein Absturz"""
    monkeypatch.setattr(service.clubforge_api, "SECRET", "whsec_test")
    monkeypatch.setattr(service.dienst.cf, "person", lambda token, _: GOOD if token == "gut" else None)
    url = running(service.dienst.Handler)
    port = int(url.rsplit(":", 1)[1])

    def raw(head: str, body: bytes = b"") -> bytes:
        """Schickt die Bytes und schließt danach die eigene Richtung, wie eine abgerissene Verbindung"""
        with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
            s.sendall(head.replace("\n", "\r\n").encode() + b"\r\n\r\n" + body)
            s.shutdown(socket.SHUT_WR)
            return b"".join(iter(lambda: s.recv(4096), b""))

    good = "Authorization: Bearer gut"
    put = f"PUT /zettel HTTP/1.1\n{good}\nContent-Length: "
    whole = json.dumps({"text": "x"}).encode()
    assert b" 200 " in raw(f"{put}{len(whole)}", whole)
    for length, body in ((len(whole) + 5, whole), (len(whole), whole[:4]), (100_001, b""), ("9" * 5000, b""), (-1, b""),
                         ("x", b""), (6, b"\xff\xfe{}{}"), (90_000, b"[" * 90_000), (17, b'{"text":"\\ud800"}')):
        assert b" 422 " in raw(f"{put}{length}", body), (length, body[:20])
    assert b" 422 " in raw(f"PUT /zettel HTTP/1.1\n{good}")
    assert httpx.get(f"{url}/zettel", headers={"Authorization": "Bearer gut"}).json() == {"text": "x"}

    now = int(time.time())
    event = b'{"type": "PluginUninstalled", "data": {}, "occurred_at": "2026-10-15T09:00:00.123+00:00"}'
    sign = lambda t: hmac.new(b"whsec_test", f"{t}.".encode() + event, hashlib.sha256).hexdigest()  # noqa: E731
    post = "POST /webhook HTTP/1.1\nX-Clubforge-Signature: "
    for header, length in ((f"t={now},v1={sign(now)}", len(event) + 1), (f"t={now},v1={sign(now)}", 100_001),
                           (f"t={now - 301},v1={sign(now - 301)}", len(event)), (f"t={now}", len(event)),
                           (f"t={'9' * 400},v1={sign('9' * 400)}", len(event)), ("", len(event)), ("é", len(event))):
        assert b" 401 " in raw(f"{post}{header}\nContent-Length: {length}", event), header[:40]
    assert service.dienst.read_note("p") == "x"
    for _ in range(2):  # doppelt zugestellt
        assert b" 204 " in raw(f"{post}t={now},v1={sign(now)}\nContent-Length: {len(event)}", event)
    assert service.dienst.read_note("p") == ""
    err = capfd.readouterr().err
    assert "Traceback" not in err, err[err.index("Traceback"):][:3000]


def test_befehle_des_dienstes(client, slug, service, monkeypatch, capsys, tmp_path):  # noqa: F811
    """`dienst.py karte` und `dienst.py start`, wie sie im Schnellstart stehen"""
    done = install(client, slug, folder(SERVICE / "paket"))
    use(monkeypatch, service, done, slug)
    monkeypatch.setattr(sys, "argv", ["dienst.py", "karte"])
    monkeypatch.delenv("CLUBFORGE_TOKEN", raising=False)
    monkeypatch.setenv("CLUBFORGE_URL", settings.public_url)
    with pytest.raises(SystemExit, match="In der Umgebung fehlt: CLUBFORGE_TOKEN"):
        service.dienst.main()
    monkeypatch.setenv("CLUBFORGE_TOKEN", done["token"])
    service.dienst.main()
    assert "Karte geschrieben." in capsys.readouterr().out

    with service.dienst.closing(service.dienst.sqlite3.connect(tmp_path / "start.db")) as old, old:
        old.execute("CREATE TABLE zettel (person TEXT PRIMARY KEY, text TEXT NOT NULL)")
    env = {**os.environ, "CLUBFORGE_URL": API, "CLUBFORGE_SECRET": done["webhook_secret"], "PORT": "18080",
           "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1", "DATENBANK": str(tmp_path / "start.db")}
    with subprocess.Popen([sys.executable, str(SERVICE / "dienst.py"), "start"], env=env, cwd=tmp_path, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as p:
        try:
            assert p.stdout.readline() == "Dienst läuft auf http://127.0.0.1:18080\n"
            for _ in range(50):
                try:
                    assert httpx.get("http://127.0.0.1:18080/zettel").status_code == 401
                    break
                except httpx.ConnectError:
                    time.sleep(0.1)
            else:
                pytest.fail("Der Dienst nimmt keine Verbindung an")
            assert httpx.post("http://127.0.0.1:18080/webhook").status_code == 401
            with service.dienst.closing(service.dienst.sqlite3.connect(tmp_path / "start.db")) as db:
                assert "ausgestellt" in [c[1] for c in db.execute("PRAGMA table_info(zettel)")], "ergänzt beim Start"
        finally:
            p.kill()


def test_merkzettel_und_loeschen(client, owner, slug, service, running, monkeypatch):  # noqa: F811
    """Der Weg der Seite (CORS, Token) und die Ereignisse, nach denen der Dienst löscht"""
    use(monkeypatch, service, install(client, slug, folder(SERVICE / "paket")), slug)
    pid = entry_id(owner, slug)
    for m in (OLE, MIA):
        consent(owner, pid, m)
    url = running(service.dienst.Handler)
    sid = bend(owner, slug, url)
    auth = {m: {"Authorization": f"Bearer {person_token(slug, m)}"} for m in (OLE, MIA)}

    pre = httpx.options(f"{url}/zettel")
    assert pre.status_code == 204 and pre.headers["access-control-allow-origin"] == "*"
    assert "authorization" in pre.headers["access-control-allow-headers"]
    assert httpx.get(f"{url}/zettel").status_code == 401
    assert httpx.put(f"{url}/zettel", json={"text": "x"}).status_code == 401
    for bad in ({"text": 1}, {"text": "x" * 2001}, [], {}):
        assert httpx.put(f"{url}/zettel", json=bad, headers=auth[OLE]).status_code == 422
    for m in (OLE, MIA):
        assert httpx.put(f"{url}/zettel", json={"text": f"Zettel {m}"}, headers=auth[m]).status_code == 200
    note = lambda m: httpx.get(f"{url}/zettel", headers=auth[m]).json()["text"]  # noqa: E731
    assert note(OLE) == f"Zettel {OLE}"

    # Gefälschtes, Altes und Fremdes lehnt der Dienst ab
    assert httpx.post(f"{url}/webhook", json={"type": "PluginUninstalled", "data": {}}).status_code == 401
    with monkeypatch.context() as empty:
        empty.setattr(service.clubforge_api, "SECRET", "")
        mac = hmac.new(b"", f"{int(time.time())}.{{}}".encode(), hashlib.sha256).hexdigest()
        assert not service.clubforge_api.webhook_ok(f"t={int(time.time())},v1={mac}", b"{}")
    assert deliver(owner, sid, url, "ConsentRevoked", OLE,
                   {"plugin_id": str(pid), "member_id": str(OLE), "kind": "actions", "scope": None}) == "sent"
    assert note(OLE)
    assert deliver(owner, sid, url, "ConsentRevoked", OLE,
                   {"plugin_id": str(pid), "member_id": str(OLE), "kind": None, "scope": None}) == "sent"
    assert note(OLE) == "" and note(MIA)
    assert deliver(owner, sid, url, "MemberAnonymized", MIA, {"member_id": str(MIA)}) == "sent"
    assert note(MIA) == ""


def test_widerruf_gilt_nach_zeitpunkten(client, owner, slug, service, running, monkeypatch):  # noqa: F811
    """Ein Token von vor dem Widerruf speichert nichts mehr, ein neues nach 5 s; ein später Hinweis trifft nur Altes"""
    use(monkeypatch, service, install(client, slug, folder(SERVICE / "paket")), slug)
    pid = entry_id(owner, slug)
    consent(owner, pid, OLE)
    url = running(service.dienst.Handler)
    sid = bend(owner, slug, url)

    def put(token: str, note: str) -> int:
        return httpx.put(f"{url}/zettel", json={"text": note}, headers={"Authorization": f"Bearer {token}"}).status_code

    def note(token: str) -> str:
        return httpx.get(f"{url}/zettel", headers={"Authorization": f"Bearer {token}"}).json()["text"]

    def revoked() -> SimpleNamespace:
        return stored_event(owner, "ConsentRevoked", OLE,
                            {"plugin_id": str(pid), "member_id": str(OLE), "kind": None, "scope": None})

    def send(ev) -> None:
        enqueue(owner, ev)
        row = next(d for d in deliveries(owner, sid) if d.event_id == ev.id)
        go(SimpleNamespace(port=int(url.rsplit(":", 1)[1])), row.id)
        assert next(d for d in deliveries(owner, sid) if d.id == row.id).status == "sent"

    old = person_token(slug, OLE)
    assert put(old, "vorher") == 200
    time.sleep(0.02)
    first = revoked()
    send(first)
    assert note(old) == "" and put(old, "aus der offenen Seite") == 401 and note(old) == ""
    # `iat` knapp nach `occurred_at`: könnte noch mit der alten Zustimmung ausgestellt sein
    gap = person_token(slug, OLE)
    assert jwt.decode(gap, options={"verify_signature": False})["iat"] > first.occurred_at.timestamp()
    assert put(gap, "aus dem Spalt") == 401 and note(gap) == ""
    time.sleep(service.dienst.MARGIN)
    new = person_token(slug, OLE)
    assert put(new, "danach") == 200

    # Der Hinweis kommt noch einmal oder viel später an: Neues bleibt
    body = {"type": "ConsentRevoked", "data": {"person": jwt.decode(old, options={"verify_signature": False})["sub"],
                                               "kind": None, "scope": None}}
    service.dienst.handle(body | {"occurred_at": first.occurred_at.isoformat()})
    assert note(new) == "danach"
    # ein älterer Hinweis hebt den neueren nicht auf
    service.dienst.handle(body | {"occurred_at": "2026-01-01T00:00:00.000Z"})
    assert put(old, "noch einmal") == 401 and note(new) == "danach"
    # Hinweise von vor dem Update tragen nur `created_at`
    service.dienst.handle(body | {"created_at": datetime.now(UTC).isoformat()})
    assert note(new) == ""

    with service.dienst.closing(service.dienst.database()) as marks:
        count = lambda: marks.execute("SELECT count(*) FROM widerruf").fetchone()[0]  # noqa: E731
        service.dienst.drop_old_marks()
        assert count() == 1
        ahead = time.time() + 3700
        with monkeypatch.context() as clock:
            clock.setattr(service.dienst.time, "time", lambda: ahead)
            service.dienst.drop_old_marks()
        assert count() == 0


def test_entfernen_gilt_fuer_alle(service):
    """Nach `PluginUninstalled` speichert ein noch gültiges Token nichts mehr; nach neuer Installation geht es wieder"""
    dienst = service.dienst
    at = datetime.now(UTC).replace(microsecond=0)
    event = {"type": "PluginUninstalled", "data": {}, "occurred_at": at.isoformat()}
    before, after = at.timestamp() - 60, at.timestamp() + dienst.MARGIN + 1
    for person in ("eins", "zwei"):
        assert dienst.write_note(person, "vorher", before)
    dienst.handle(event)
    for person in ("eins", "zwei", "neu"):
        assert dienst.read_note(person) == ""
        assert not dienst.write_note(person, "aus der offenen Seite", before)
        assert not dienst.write_note(person, "aus dem Spalt", at.timestamp() + 1)
        assert dienst.read_note(person) == ""
    assert dienst.write_note("eins", "danach", after)
    dienst.handle(event)  # noch einmal zugestellt
    assert dienst.read_note("eins") == "danach"


def test_alte_datenbank_bekommt_die_spalte(service):
    """`merkzettel.db` aus der ersten Fassung: ohne `ausgestellt`; ihre Zettel löscht der nächste Widerruf"""
    dienst = service.dienst
    with dienst.closing(dienst.sqlite3.connect(dienst.DATABASE)) as db, db:
        db.execute("CREATE TABLE zettel (person TEXT PRIMARY KEY, text TEXT NOT NULL)")
        db.execute("INSERT INTO zettel VALUES ('eins', 'alt'), ('zwei', 'alt')")
    for _ in range(2):  # jeder Start
        dienst.update_database()
    assert dienst.read_note("eins") == "alt"
    assert dienst.write_note("zwei", "neu", time.time() + 60)
    dienst.handle({"type": "ConsentRevoked", "data": {"person": "eins", "kind": None, "scope": None},
                   "occurred_at": datetime.now(UTC).isoformat()})
    assert dienst.read_note("eins") == "" and dienst.read_note("zwei") == "neu"


def test_buchung_lesen_nur_person_und_rolle(client, owner, slug):  # noqa: F811
    """Belegung für alle, Name nur für die Person und die Rolle; beide räumen auf"""
    install(client, slug, folder(TEMPLATES / "web-app") | RECIPES["buchen-mit-belegung"],
            roles={"zeugwart": {"member_ids": [str(ADA)]}})
    pid = entry_id(owner, slug)
    for m in (OLE, MIA):
        consent(owner, pid, m)
    head = {m: {"Authorization": f"Bearer {token_for(m)}"} for m in (ADA, OLE, MIA)}
    base = f"/api/v1/plugins/{slug}/records"
    add = lambda m, name, kind, data: ok(client.post(f"{base}/{name}", headers=head[m], json={  # noqa: E731
        "owner": {"type": kind}, "data": data}), 201)["id"]
    seen = lambda m, name: [r["data"] for r in ok(client.get(f"{base}/{name}", headers=head[m]))["records"]]  # noqa: E731
    booking = {"tag": "2030-06-01", "name": "Mia Muster"}
    first = add(MIA, "buchungen", "member", booking)
    second = add(MIA, "belegung", "club", {"tag": "2030-06-01", "buchung": first})
    late = client.post(f"{base}/buchungen", headers=head[OLE],
                       json={"owner": {"type": "member"}, "data": {**booking, "name": "Ole Muster"}})
    assert late.status_code == 409 and late.json()["limit"] == "ausgebucht"
    for m in (OLE, ADA, MIA):
        assert seen(m, "belegung") == [{"tag": "2030-06-01", "buchung": first}]
    assert seen(OLE, "buchungen") == [] and seen(ADA, "buchungen") == seen(MIA, "buchungen") == [booking]
    for name, i in (("buchungen", first), ("belegung", second)):
        assert client.delete(f"{base}/{name}/{i}", headers=head[OLE]).status_code in (403, 404)
        assert client.delete(f"{base}/{name}/{i}", headers=head[ADA]).is_success


# ---------------------------------------------------------------- Rezepte mit Dienst


def test_rezept_karte(client, owner, slug, service, monkeypatch):  # noqa: F811
    Path(service.karte.__file__).write_text(
        RECIPES["karte-startseite"]["karte.py"].replace("/ext/hallenplan/", f"/ext/{slug}/"))
    importlib.reload(service.karte)
    use(monkeypatch, service, install(client, slug, RECIPES["karte-startseite"]), slug)
    assert service.karte.schreiben()["id"]
    assert one(owner, "SELECT data FROM extension_record WHERE namespace = :s", s=slug).data["title"] == "Hallen heute"
    service.karte.loeschen()
    assert one(owner, "SELECT 1 FROM extension_record WHERE namespace = :s AND deleted_at IS NULL", s=slug) is None


def test_rezept_mitglieder(client, owner, slug, service, monkeypatch):  # noqa: F811
    """Ohne Auswahl abgelehnt, ausgewählt nur ein Probelauf: Am Testverein ändert sich nichts."""
    done = install(client, slug, RECIPES["mitglieder-liefern"])
    use(monkeypatch, service, done, slug)
    account = api(client, done["token"], "GET", "/me").json()["id"]
    before = one(owner, """SELECT kind, config::text AS config, enabled, config_changed_at, now() AS now
                           FROM member_source""")
    with pytest.raises(Exception, match="source_not_chosen|409"):
        service.mitglieder.liefern()
    try:
        with owner.begin() as c:
            c.execute(text("""UPDATE member_source SET kind = 'service', enabled = false,
                              config = jsonb_build_object('service_account', CAST(:a AS text))"""), {"a": account})
        state = service.mitglieder.liefern()
        assert (state["status"], state["dry_run"], state["stats"]["records"]) == ("ok", True, 3)
    finally:
        with owner.begin() as c:
            c.execute(text("""UPDATE member_source SET kind = :kind, enabled = :enabled,
                              config = CAST(:config AS jsonb),
                              config_changed_at = :config_changed_at"""),
                      dict(before._mapping))
            c.execute(text("DELETE FROM sync_run WHERE created_at >= :now"), {"now": before.now})


def test_rezept_zusagen(client, owner, slug, service, running, monkeypatch):  # noqa: F811
    Path(service.plaetze.__file__).write_text(
        RECIPES["auf-zusagen-reagieren"]["plaetze.py"].replace("/ext/freie-plaetze/", f"/ext/{slug}/"))
    importlib.reload(service.plaetze)
    use(monkeypatch, service, install(client, slug, RECIPES["auf-zusagen-reagieren"]), slug)
    url = running(service.plaetze.Plaetze)
    sid = bend(owner, slug, url)
    found = api(client, service.clubforge_api.TOKEN, "GET", "/events", params={
        "from": datetime.now(UTC).isoformat(), "to": (datetime.now(UTC) + timedelta(days=60)).isoformat()}).json()
    limited = [o for o in found["occurrences"] if o["capacity"] and not o["cancelled_at"]]
    assert limited, "Der Seed hat Termine mit Platzgrenze"
    states = {}
    for o in limited:  # bei „Teilnehmerliste nur für Verantwortliche“ kommt nichts
        ev = stored_event(owner, "CommitmentChanged", o["id"], {"member_id": str(MIA), "status": "going"})
        enqueue(owner, ev)
        for d in deliveries(owner, sid):
            if d.event_id == ev.id:
                go(SimpleNamespace(port=int(url.rsplit(":", 1)[1])), d.id)
                states[o["id"]] = o
        if states:
            break
    assert states
    occurrence, o = states.popitem()
    row = one(owner, "SELECT owner_id, data FROM extension_record WHERE namespace = :s", s=slug)
    assert str(row.owner_id) == occurrence
    assert 0 <= int(row.data["metrics"][0]["value"]) <= o["capacity"]
    assert httpx.post(f"{url}/webhook", json={}).status_code == 401


def test_rezept_benachrichtigung(client, owner, slug, service, monkeypatch):  # noqa: F811
    use(monkeypatch, service, install(client, slug, RECIPES["benachrichtigung-senden"]), slug)
    since = datetime.now(UTC)
    group = one(owner, "SELECT name FROM rudel WHERE id = :i", i=SCHWIMMEN).name
    try:
        assert service.melden.send("Halle 2 gesperrt", f"Prüflauf {slug}", group)
        with pytest.raises(SystemExit, match="Unbekannte Gruppe: Gibt es nicht"):
            service.melden.send("x", "y", "Gibt es nicht")
        got = [service.melden.send(f"Nummer {i}", slug, group) for i in range(6)]
        assert got == [True] * 5 + [False]
    finally:
        with owner.begin() as c:
            for sql in ("DELETE FROM notification WHERE type = 'integration_notice' AND created_at >= :s",
                        "DELETE FROM notification_delivery WHERE rule_key = 'integration_notice' AND created_at >= :s",
                        "DELETE FROM domain_event WHERE occurred_at >= :s AND type = 'IntegrationNotice'"):
                c.execute(text(sql), {"s": since})


def test_rezept_kummerkasten(client, owner, slug, service, running, relay, monkeypatch):  # noqa: F811
    use(monkeypatch, service, install(client, slug, RECIPES["kummerkasten"]), slug)
    ok(call(client, "PUT", f"/{slug}/settings", json={"values": {
        "dienst": "https://dienst.example.org", "empfaenger": f"{slug}@example.org"}}))
    monkeypatch.setenv("MAIL_VON", "kummerkasten@example.org")
    # Mailpit spricht kein TLS: Erreichbar ist es hier nur über eine Weiterleitung auf diesem Rechner
    monkeypatch.setenv("SMTP_HOST", "127.0.0.1")
    monkeypatch.setenv("SMTP_PORT", str(relay(settings.smtp_host, 1025)))
    url = running(service.kummerkasten.Kummerkasten)
    good = {"Authorization": f"Bearer {anonymous.issue(slug)[0]}"}
    send = lambda body, headers: httpx.post(f"{url}/nachricht", json=body, headers=headers).status_code  # noqa: E731
    assert send({"text": "Hallo"}, {}) == 401
    assert send({"text": "Hallo"}, {"Authorization": f"Bearer {anonymous.issue('anderes')[0]}"}) == 401
    assert send({"text": "  "}, good) == 422
    assert send({"text": "x" * 4001}, good) == 422 and send({"text": 1}, good) == 422
    assert httpx.get(f"{url}/zettel", headers=good).status_code == 404
    assert send({"text": "Die Dusche ist kalt, größer wäre schön."}, good) == 200
    mail = os.environ["CF_MAILPIT_URL"]
    found = httpx.get(f"{mail}/api/v1/search", params={"query": f"to:{slug}@example.org"}).json()["messages"]
    assert len(found) == 1
    assert "größer wäre schön" in httpx.get(f"{mail}/api/v1/message/{found[0]['ID']}").json()["Text"]
    monkeypatch.setattr(service.kummerkasten, "PER_HOUR", 1)
    assert send({"text": "Noch etwas"}, good) == 429


@pytest.fixture
def relay():
    """Leitet einen Port auf 127.0.0.1 an einen anderen Rechner weiter"""
    listeners = []

    def pump(a, b) -> None:
        while chunk := a.recv(4096):
            b.sendall(chunk)
        b.shutdown(socket.SHUT_WR)

    def accept(listener, target) -> None:
        while True:
            try:
                here = listener.accept()[0]
            except OSError:
                return
            there = socket.create_connection(target)
            for pair in ((here, there), (there, here)):
                threading.Thread(target=pump, args=pair, daemon=True).start()

    def start(host: str, port: int) -> int:
        listeners.append(socket.create_server(("127.0.0.1", 0)))
        threading.Thread(target=accept, args=(listeners[-1], (host, port)), daemon=True).start()
        return listeners[-1].getsockname()[1]

    yield start
    for listener in listeners:
        listener.close()


def self_signed(folder: Path, name: str) -> tuple[Path, Path]:
    key = ec.generate_private_key(ec.SECP256R1())
    who = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, name)])
    now = datetime.now(UTC)
    cert = (x509.CertificateBuilder().subject_name(who).issuer_name(who).public_key(key.public_key())
            .serial_number(1).not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), critical=False)
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .sign(key, hashes.SHA256()))
    files = folder / "cert.pem", folder / "key.pem"
    files[0].write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    files[1].write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                           serialization.NoEncryption()))
    return files


@pytest.mark.parametrize("user", [None, "kummerkasten"])
@pytest.mark.parametrize("server", ["ohne TLS", "fremdes Zertifikat", "falscher Name", "geprüft"])
def test_kummerkasten_mailt_nur_verschluesselt(service, monkeypatch, tmp_path, server, user):
    """Vor dem geprüften TLS verlässt weder Passwort noch Nachricht den Dienst, auch nicht ohne Anmeldung"""
    host = "mail.example.org"
    cert, key = self_signed(tmp_path, "anders.example.org" if server == "falscher Name" else host)
    plain, secret = [], []  # was der Mailserver vor und nach STARTTLS liest

    def serve(listener) -> None:
        conn = listener.accept()[0]
        try:
            f, seen, data = conn.makefile("rwb"), plain, False
            f.write(b"220 bereit\r\n")
            f.flush()
            while line := f.readline():
                seen.append(line)
                word = line.split()[0].upper() if line.split() else b""
                if data:
                    data = line != b".\r\n"
                    reply = b"" if data else b"250 ok\r\n"
                elif word == b"EHLO":
                    offer = b"AUTH PLAIN" if seen is secret or server == "ohne TLS" else b"STARTTLS"
                    reply = b"250-mail\r\n250 " + offer + b"\r\n"
                elif word == b"STARTTLS":
                    f.write(b"220 los\r\n")
                    f.flush()
                    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                    tls.load_cert_chain(cert, key)
                    conn = tls.wrap_socket(conn, server_side=True)
                    f, seen, reply = conn.makefile("rwb"), secret, b""
                elif word == b"DATA":
                    data, reply = True, b"354 los\r\n"
                else:
                    reply = b"235 ok\r\n" if word == b"AUTH" else b"221 ok\r\n" if word == b"QUIT" else b"250 ok\r\n"
                f.write(reply)
                f.flush()
        except OSError:
            pass  # der Dienst hat aufgelegt
        finally:
            conn.close()

    with socket.create_server(("127.0.0.1", 0)) as listener:
        thread = threading.Thread(target=serve, args=(listener,), daemon=True)
        thread.start()
        port = listener.getsockname()[1]
        connect = socket.create_connection
        monkeypatch.setattr(socket, "create_connection", lambda to, *a, **k: connect(("127.0.0.1", port), *a, **k))
        for k, v in {"MAIL_VON": "von@example.org", "SMTP_HOST": host, "SMTP_PASSWORT": "geheim"}.items():
            monkeypatch.setenv(k, v)
        if user:
            monkeypatch.setenv("SMTP_BENUTZER", user)
        else:
            monkeypatch.delenv("SMTP_BENUTZER", raising=False)
        if server in ("falscher Name", "geprüft"):  # dem Aussteller vertrauen
            monkeypatch.setenv("SSL_CERT_FILE", str(cert))
        monkeypatch.setattr(service.kummerkasten.cf, "api", lambda *a: {"settings": {"empfaenger": "an@example.org"}})
        if server == "geprüft":
            service.kummerkasten.forward("Vertraulich")
        else:
            with pytest.raises(smtplib.SMTPNotSupportedError if server == "ohne TLS" else ssl.SSLCertVerificationError):
                service.kummerkasten.forward("Vertraulich")
        thread.join(5)
    assert not any(w in line for line in plain for w in (b"AUTH", b"MAIL", b"Vertraulich"))
    assert any(b"Vertraulich" in line for line in secret) == (server == "geprüft")


# ---------------------------------------------------------------- Rezepte zum Aktualisieren


def two(name: str, slug: str) -> list[dict]:  # noqa: F811
    return [json.loads(RECIPES[name][f"{i}/{MANIFEST}"]) | {"id": slug} for i in (1, 2)]


def test_rezept_update(client, slug):  # noqa: F811
    old, new = two("update-neue-rechte", slug)
    install(client, slug, {MANIFEST: json.dumps(old)})
    assert problem(upload(client, old | {"description": {"de": "anders"}})) == (409, "version_exists")
    assert ok(upload(client, new), 201)["state"] == "review"
    e = entry(client, slug)
    assert (e["version"], e["pending"]["version"]) == ("1.0.0", "1.1.0")
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": ["events:read"], "version": "1.1.0"}))
    e = entry(client, slug)
    assert (e["version"], e["scopes"]) == ("1.1.0", ["events:read"])


def test_rezept_schema(client, owner, slug):  # noqa: F811
    """Ein neues Schema fragt niemanden und lässt alte Datensätze, wie sie sind; geprüft wird erst beim Schreiben"""
    old, new = two("schema-aendern", slug)
    install(client, slug, {MANIFEST: json.dumps(old)})
    head = {"Authorization": f"Bearer {token_for(ADA)}"}
    path = f"/api/v1/plugins/{slug}/records/fahrten"

    consent(owner, entry_id(owner, slug), ADA)  # nur wer erkannt wird, ändert Eigenes

    def new_record(data: dict):
        return client.post(path, headers=head, json={"data": data, "owner": {"type": "club"}})

    def put(rid, data: dict, **more):
        return client.put(f"{path}/{rid}", headers=head, json={"data": data, **more})

    def listed() -> list[dict]:
        return ok(client.get(path, headers=head))["records"]

    rid = ok(new_record({"ziel": "Halle"}), 201)["id"]
    assert problem(new_record({"ziel": "x", "kilometer": 5})) == (422, "invalid_record")

    assert ok(upload(client, new), 201)["state"] == "active"
    assert entry(client, slug)["version"] == "1.1.0"
    assert [r["data"] for r in listed()] == [{"ziel": "Halle"}]
    assert put(rid, {"ziel": "Halle", "kilometer": 5}, version=1).is_success

    # Zurück: lesbar, aber mit dem Feld nicht mehr zu speichern. Neues Pflichtfeld: ebenso ohne das Feld
    ok(call(client, "POST", f"/{slug}/rollback", json={}))
    assert [r["data"] for r in listed()] == [{"ziel": "Halle", "kilometer": 5}]
    assert problem(put(rid, {"ziel": "Bad", "kilometer": 5}, version=2)) == (422, "invalid_record")
    strict = json.loads(json.dumps(new)) | {"version": "1.2.0"}
    strict["collections"]["fahrten"]["schema"]["required"].append("kilometer")
    assert ok(upload(client, strict), 201)["state"] == "active"
    assert problem(put(rid, {"ziel": "Bad"}, version=2)) == (422, "invalid_record")

    # Anderer Besitzer: wartet auf die Freigabe, danach sind alte Einträge nicht mehr lesbar
    moved = json.loads(json.dumps(strict)) | {"version": "1.3.0"}
    moved["collections"]["fahrten"]["owner"] = "member"
    assert ok(upload(client, moved), 201)["state"] == "review"
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": [], "groups_bound": False}))
    assert listed() == []
    # `read` und `write` prüft der Server auch bei `sync`: von true auf false geht nicht
    trips = new["collections"]["fahrten"]
    ok(upload(client, moved | {"version": "1.4.0", "collections": {**moved["collections"],
                                                                   "karten": {**trips, "sync": True}}}), 201)
    ok(call(client, "POST", f"/{slug}/approve", json={"scopes": [], "groups_bound": False}))
    offline = moved | {"version": "1.5.0", "collections": {**moved["collections"], "karten": trips}}
    assert problem(upload(client, offline)) == (409, "sync_fixed")


def test_links_in_der_anleitung_stimmen():
    """Relative Verweise in den eingehängten Ordnern; was außerhalb liegt, prüft nur ein Lauf im Repo"""
    broken = []
    own = [DOCS / f"{n}.md" for n in ("betrieb", "datenschutz", "fehlersuche")]
    for p in [*own, *(DOCS / "rezepte").glob("*.md"), *(DOCS / "schnellstart").glob("*.md"), *TEMPLATES.rglob("*.md")]:
        for target in re.findall(r"\]\((?!https?:|#|mailto:)([^)\s]+)\)", p.read_text()):
            path, _, anchor = target.partition("#")
            goal = (p.parent / path).resolve()
            inside = any(goal.is_relative_to(r) for r in (DOCS, TEMPLATES))
            if not goal.exists():
                broken += [f"{p.name}: {target}"] if inside or (ROOT / "server").is_dir() else []
            elif anchor and goal.suffix == ".md":
                heads = {re.sub(r"[^\w\- ]", "", h.lower()).replace(" ", "-")
                         for h in re.findall(r"^#+ (.+)$", goal.read_text(), re.M)}
                broken += [] if anchor in heads else [f"{p.name}: {target}"]
    assert not broken
