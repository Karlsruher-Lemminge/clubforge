"""Dokumente aus Plugins (`documents.py`) und ihre Ablage in Google Drive (`drive.py`). Google ist ein Fake im
Testprozess mit eigenem Gedächtnis für Ordner und Dateien, kein Test ruft einen fremden Dienst."""

import json
import re
import subprocess
from datetime import UTC, datetime, timedelta
from email import message_from_bytes
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import jwt
import pytest
from sqlalchemy import text

from clubforge import club_admin, document_pdf, documents, drive, google_account
from clubforge.document_pdf import Content
from clubforge.errors import Problem
from clubforge.plugins.manifest import ManifestError, parse_manifest

from .test_integrations import _module_on, set_modules  # noqa: F401
from .test_plugin_bridge import agree, api, code, web  # noqa: F401
from .test_plugins_registry import ADA, MIA, OLE, TOM, _clean, ctx, example, insert, slug  # noqa: F401

SCOPES = ["identity:name", "documents:write"]
KINDS = [{"id": "plan", "title": {"de": "Jahresplan"}, "read": ["viewers"], "write": ["role:kasse"]}]
SOON = timedelta(hours=2)


def plan(*rows, **kw) -> dict:
    return {"title": "Jahresplan 2027", "year": 2027,
            "content": {"sections": [{"heading": "Mai", "table": {"head": ["Tag", "Helfer"], "rows": list(rows)}}]},
            **kw}


class Google:
    """Drive mit Ordnern und Dateien: id → {name, mimeType, parents, trashed, data, appProperties}"""

    def __init__(self):
        self.calls, self.fail, self.items = [], None, {}
        self.permissions = [{"type": "group", "displayName": "Zeitnahme", "emailAddress": "zeit@example.org"},
                            {"type": "user", "displayName": "Ada", "emailAddress": "ada@example.org"}]
        self.base = self.folder("Pläne", None)

    def folder(self, name, parent, writable=True):
        return self.add(name, parent, drive.FOLDER, writable=writable)

    def add(self, name, parent, mime="application/pdf", **kw):
        i = f"id{len(self.items):04d}"
        self.items[i] = {"id": i, "name": name, "mimeType": mime, "parents": [parent] if parent else [],
                         "trashed": False, "webViewLink": f"https://drive.google.com/file/d/{i}/view", **kw}
        return i

    def files(self, parent=None):
        return [x for x in self.items.values() if x["mimeType"] != drive.FOLDER and not x["trashed"]
                and (parent is None or parent in x["parents"])]

    def path(self, item):
        out = []
        while item["parents"]:
            item = self.items[item["parents"][0]]
            out.insert(0, item["name"])
        return "/".join(out)

    def out(self, x):
        return {**{k: v for k, v in x.items() if k not in ("data", "writable")},
                "capabilities": {"canAddChildren": x.get("writable", True)}}

    def __call__(self, r: httpx.Request) -> httpx.Response:
        url, body = urlsplit(str(r.url)), r.content
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        self.calls.append((r.method, url.path, q))
        if str(r.url) == google_account.TOKEN_URL:
            if b"grant_type=refresh_token" in body:
                return httpx.Response(400, json={"error": "invalid_grant"}) if self.fail == "token" else \
                    httpx.Response(200, json={"access_token": "at", "expires_in": 3600})
            idt = jwt.encode({"email": "ablage@example.org"}, "x" * 32, algorithm="HS256")
            return httpx.Response(200, json={"access_token": "at", "refresh_token": "rt-geheim", "id_token": idt,
                                             "scope": f"openid email {drive.SCOPE}"})
        if not url.path.startswith(("/drive/", "/upload/")):
            return httpx.Response(200)
        if self.fail in (403, 500):
            return httpx.Response(self.fail, json={"error": {"message": "Speicher voll"}})
        # ohne diese Angabe findet Google nichts in geteilten Ablagen; der Export kennt sie nicht
        if "/drives" not in url.path and not url.path.endswith("/export"):
            assert q["supportsAllDrives"] == "true"
        if url.path.endswith("/permissions"):
            return httpx.Response(200, json={"permissions": self.permissions})
        if url.path == "/drive/v3/drives":
            return httpx.Response(200, json={"drives": [{"id": "0Adrive", "name": "Zeitnahme"}]})
        if r.method == "GET" and url.path == "/drive/v3/files":
            return httpx.Response(200, json={"files": [self.out(x) for x in self.search(q["q"])]})
        fid = url.path.rsplit("/", 1)[1]
        if fid == "export" or q.get("alt") == "media":
            return httpx.Response(200, content=self.items[url.path.split("/")[4]]["data"])
        if r.method == "GET":
            return httpx.Response(200, json=self.out(self.items[fid])) if fid in self.items else httpx.Response(404)
        meta, data = json.loads(body) if url.path == "/drive/v3/files" else {}, None
        if url.path.startswith("/upload/"):
            m = message_from_bytes(b"Content-Type: " + r.headers["content-type"].encode() + b"\r\n\r\n" + body)
            meta, data = (x.get_payload(decode=True) for x in m.get_payload())
            meta = json.loads(meta)
        if r.method == "POST":
            i = self.add(meta["name"], meta["parents"][0], meta["mimeType"], data=data,
                         appProperties=meta.get("appProperties", {}))
            if self.fail == "lost":  # angelegt, aber die Antwort kommt nicht an
                self.fail = None
                raise httpx.ReadTimeout("weg")
        else:
            i, x = fid, self.items[fid]
            x.update(name=meta["name"], data=data)
            if "addParents" in q:
                assert q["removeParents"] == ",".join(x["parents"])
                x["parents"] = [q["addParents"]]
        return httpx.Response(200, json=self.out(self.items[i]))

    def search(self, q):
        parents = re.findall(r"'((?:[^'\\]|\\.)*)' in parents", q)
        words = re.search(r"name contains '((?:[^'\\]|\\.)*)'", q)
        name = re.search(r"and name = '((?:[^'\\]|\\.)*)'", q)
        mark = re.search(r"value='([^']*)'", q)
        return [x for x in self.items.values() if set(parents) & set(x["parents"]) and not x["trashed"]
                and (not words or x["name"].startswith(words[1]))
                and ("mimeType =" not in q or x["mimeType"] == drive.FOLDER)
                and (not name or x["name"] == re.sub(r"\\(.)", r"\1", name[1]))
                and (not mark or x.get("appProperties", {}).get("clubforge") == mark[1])]


@pytest.fixture()
def google(owner, monkeypatch):
    def wipe():
        with owner.begin() as c:
            c.execute(text("DELETE FROM drive_account"))
        drive.link.tokens.clear()

    fake = Google()
    monkeypatch.setattr(drive, "http", lambda: httpx.Client(transport=httpx.MockTransport(fake)))
    # Die Sperre hält den Worker des Stacks heraus (documents.loop), sonst fragte er mit diesem Konto bei Google an
    with owner.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
        lock.execute(text("SELECT pg_advisory_lock(hashtext('documents'))"))
        wipe()
        yield fake
        wipe()
        lock.execute(text("SELECT pg_advisory_unlock(hashtext('documents'))"))


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    doc = example("auslagen", slug, documents=KINDS, scopes=SCOPES, optional_scopes=[], notices=[], webhooks=[])
    set_modules(owner, {"integrations": True, "drive": True})
    pid, _ = insert(owner, doc, SCOPES, roles=(("kasse", None, MIA),))
    yield SimpleNamespace(id=pid, slug=slug)
    with owner.begin() as c:
        c.execute(text("DELETE FROM document WHERE plugin_id = :p"), {"p": pid})


def who(member):
    return SimpleNamespace(member_id=member)


def connect():
    r = drive.connect(google_account.ConnectIn(client_id="pytest-client", client_secret="pytest-geheim"), who(ADA))
    cookie = r.headers["set-cookie"].split("=", 1)[1].split(";", 1)[0]
    state = parse_qs(urlsplit(json.loads(r.body)["url"]).query)["state"][0]
    back = drive.callback(SimpleNamespace(cookies={drive.link.cookie: cookie}), "c", state, "")
    assert back.headers["location"].endswith("/admin/drive?connected=1"), back.headers["location"]


def target(plugin, folder, subfolder="", member=ADA):
    return drive.set_target(plugin.slug, "plan", drive.Target(folder_id=folder, subfolder=subfolder), who(member))


def put(api, body, key="2027", member=MIA):  # noqa: F811
    r = api("PUT", f"/documents/plan/{key}", member, json=body)
    assert r.status_code == 200, r.text
    return r.json()


def status(api, member=MIA, key="2027"):  # noqa: F811
    r = api("GET", f"/documents/plan/{key}", member)
    assert r.status_code == 200, r.text
    return r.json()


def later(**kw):
    return datetime.now(UTC) + (timedelta(**kw) if kw else SOON)


def words(pdf: bytes) -> str:
    run = subprocess.run(["pdftotext", "-layout", "-", "-"], input=pdf, capture_output=True, check=True)
    return run.stdout.decode()


def refused(fn, *a):
    with pytest.raises(Problem) as e:
        fn(*a)
    return e.value.code


# ---------------------------------------------------------------- PDF


def build(content: dict, **kw) -> bytes:
    return document_pdf.build(kw.pop("title", "Plan"), Content.model_validate(content), club="Verein Beispiel",
                              stand="1. Mai 2027, 18:00 Uhr", names=kw.pop("names", {}), **kw)


def test_pdf_zeigt_text_statt_auszeichnung():
    mia = uuid4()
    out = words(build({"subtitle": "Größe & <b>Übung</b>", "sections": [
        {"heading": "<img src='file:///etc/passwd'/>", "text": "Zeile eins\nZeile zwei",
         "items": ["Punkt", {"person": str(mia)}]},
        {"table": {"head": ["A", "B"], "rows": [["<a href='x'>y</a>", [{"person": str(mia)}, "Gast"]],
                                                ["x", {"person": str(uuid4())}]]}}]}, names={mia: "Mia <i>M</i>"}))
    for expected in ("Größe & <b>Übung</b>", "<img src='file:///etc/passwd'/>", "Zeile zwei", "<a href='x'>y</a>",
                     "Mia <i>M</i>, Gast", "Unbekannt", "Verein Beispiel", "Stand 1. Mai 2027, 18:00 Uhr", "Seite 1"):
        assert expected in out, out


def test_pdf_zeigt_ergebnissatz_und_plaetze():
    mia = uuid4()
    cells = [{"person": str(mia), "look": "full"}, {"text": "Gast & Co", "look": "light"},
             {"text": "frei", "look": "open"}, "Rest"]
    content = {"headline": "Zwei Plätze sind <noch> frei", "sections": [{"table": {"head": ["Tag", "Start"], "rows": [
        ["1. Mai", cells], ["2. Mai", {"text": "offen", "look": "open"}]]}}]}
    for color in (None, "#0b3d91", "#ffff00"):
        out = words(build(content, names={mia: "Mia <M>"}, title="Liga-Plan", color=color))
        for expected in ("Zwei Plätze sind <noch> frei", "Liga-Plan", "Mia <M>", "Gast & Co", "frei", "Rest", "offen",
                         "Seite 1 von 1"):
            assert expected in out, out
    assert document_pdf.people(Content.model_validate(content)) == {mia}
    assert "Seite 2 von " in words(build({"sections": [{"table": {"head": ["A"], "rows": [[cells * 12]] * 9}}]}))


@pytest.mark.parametrize("color, dark", [(None, "#17324d"), ("#0b3d91", "#0b3d91"), ("#ffff00", "#17324d")])
def test_weisse_schrift_bleibt_lesbar(color, dark):
    assert document_pdf._dark(color).hexval() == dark.replace("#", "0x")


def test_pdf_haelt_sehr_volle_und_leere_tabellen_aus():
    """Eine Zelle höher als die Seite und Wörter ohne Umbruch dürfen den Bau nicht abbrechen"""
    full = [[*["W" * 500] * 11, ["lang " * 39] * 50]] * 3
    data = build({"landscape": True, "sections": [{"table": {"head": ["K" * 60] * 12, "rows": full}}]})
    assert data.startswith(b"%PDF-")
    assert "Tag" in words(build({"sections": [{"table": {"head": ["Tag"], "rows": []}}, {}]}))


@pytest.mark.parametrize("content", [
    {"sections": []}, {"sections": [{"html": "<b>"}]}, {"sections": [{"table": {"head": ["A"], "rows": [["1", "2"]]}}]},
    {"sections": [{"table": {"head": ["A"], "rows": [], "widths": [1, 2]}}]}, {"sections": [{"text": "x" * 4001}]},
    {"sections": [{"items": [{"text": "x", "look": "bunt"}]}]}, {"sections": [{"items": [{"text": "x"}]}]}])
def test_was_nicht_passt_wird_abgelehnt(content):
    with pytest.raises(ValueError):
        Content.model_validate(content)


# ---------------------------------------------------------------- Manifest


@pytest.mark.parametrize("change, path", [
    ({"scopes": ["identity:name"]}, "/documents"),
    ({"documents": []}, "/documents"),
    ({"documents": [{**KINDS[0], "write": ["role:fehlt"]}]}, "/documents/0/write/0"),
    ({"documents": [{**KINDS[0], "read": ["author"]}]}, "/documents/0/read/0"),
    ({"documents": KINDS * 2}, "/documents")])
def test_manifest(slug, change, path):  # noqa: F811
    doc = example("auslagen", slug, **{"documents": KINDS, "scopes": SCOPES, "optional_scopes": [], "notices": [],
                                       "webhooks": [], **change})
    with pytest.raises(ManifestError) as e:
        parse_manifest(json.dumps(doc).encode())
    assert path in [i.path for i in e.value.issues], e.value.issues


def test_auch_fuer_eine_private_gruppe(slug):  # noqa: F811
    doc = {"manifest": 1, "id": slug, "version": "1.0.0", "min_clubforge": "0.9.1", "name": {"de": "Plan"},
           "description": {"de": "Plan"},
           "publisher": {"name": "Verein"}, "private_group": True, "scopes": ["documents:write"], "documents": [
               {"id": "plan", "title": {"de": "Plan"}, "read": ["viewers"], "write": ["viewers"]}],
           "pages": [{"id": "start", "title": {"de": "Plan"}, "kind": "app", "path": "index.html"}]}
    assert parse_manifest(json.dumps(doc).encode()).documents[0].id == "plan"


# ---------------------------------------------------------------- Übergeben und lesen


def test_ohne_google_gibt_es_das_pdf_trotzdem(api, plugin, google, owner):  # noqa: F811
    agree(api, "identity")
    with owner.begin() as c:
        person = str(c.execute(text("SELECT cf_plugin_subject(:p, :m, false)"), {"p": plugin.id, "m": MIA}).scalar())
        name = c.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": MIA}).scalar()
    assert code(api("GET", "/documents/plan/2027/pdf")) == (404, "document_not_found")
    assert put(api, plan(["1. Mai", [{"person": person, "look": "full"}, "Gast"]]))["state"] == "off"
    r = api("GET", "/documents/plan/2027/pdf", OLE)  # lesen dürfen alle, die das Plugin nutzen
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf"
    assert "attachment" in r.headers["content-disposition"] and "no-store" in r.headers["cache-control"]
    assert name in words(r.content) and "Gast" in words(r.content)
    assert documents.store_once(later()) == 0 and not google.calls
    with owner.connect() as c:  # gespeichert ist die ID, nicht der Name und nicht die Kennung des Plugins
        raw = c.execute(text("SELECT content::text FROM document WHERE plugin_id = :p"), {"p": plugin.id}).scalar_one()
    assert str(MIA) in raw and name not in raw and person not in raw


def test_wer_darf(api, plugin):  # noqa: F811
    assert code(api("PUT", "/documents/plan/2027", OLE, json=plan(["a", "b"]))) == (403, "forbidden")
    assert code(api("PUT", "/documents/fehlt/2027", json=plan(["a", "b"]))) == (404, "document_not_found")
    assert api("PUT", "/documents/plan/a.b", json=plan(["a", "b"])).status_code == 422
    big = plan(*[["x" * 500, "y" * 500]] * 400)
    assert code(api("PUT", "/documents/plan/2027", json=big)) == (413, "document_too_large")


def test_andere_plugins_und_personen_sehen_nichts(api, plugin, api_engine):  # noqa: F811
    put(api, plan(["a", "b"]))

    def seen(member, plugin_id) -> int:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true), set_config('app.plugin_id', :p, true)"),
                      {"m": str(member), "p": str(plugin_id)})
            return c.execute(text("SELECT count(*) FROM document WHERE plugin_id = :p"), {"p": plugin.id}).scalar_one()

    assert seen(MIA, plugin.id) == 1 and seen(MIA, uuid4()) == 0 and seen(ADA, uuid4()) == 1


# ---------------------------------------------------------------- Ablage


def test_ablage_ersetzt_dieselbe_datei(api, plugin, google):  # noqa: F811
    connect()
    assert target(plugin, google.base, "Liga {Jahr}")["folder_name"] == "Pläne"
    s = put(api, plan(["1. Mai", "Gast"]))
    assert s["state"] == "waiting" and s["folder"] == "Pläne"
    assert s["access"] == {"anyone": False, "domains": [], "groups": ["Zeitnahme"], "people": 1}
    assert documents.store_once(later(minutes=5)) == 0  # noch keine zehn Minuten Ruhe
    assert documents.store_once(later()) == 1
    [f] = google.files()
    assert f["name"] == "Jahresplan 2027.pdf" and google.path(f) == "Pläne/Liga 2027" and "Gast" in words(f["data"])
    s = status(api, OLE)
    assert s["state"] == "stored" and s["url"] == f["webViewLink"]
    n = len(google.calls)
    assert put(api, plan(["1. Mai", "Gast"]))["state"] == "stored" and documents.store_once(later()) == 0
    assert len(google.calls) == n  # unverändert: kein Aufruf
    put(api, plan(["1. Mai", "Neu"], title="Plan: A/B"))
    assert documents.store_once(later()) == 1
    [g] = google.files()
    assert g["id"] == f["id"] and g["name"] == "Plan- A-B.pdf" and "Neu" in words(g["data"])


def test_viele_aenderungen_warten_hoechstens_eine_stunde(api, plugin, owner):  # noqa: F811
    put(api, plan(["a", "1"]))
    with owner.begin() as c:
        c.execute(text("""UPDATE document SET waiting_since = now() - interval '55 minutes' WHERE plugin_id = :p"""),
                  {"p": plugin.id})
    put(api, plan(["a", "2"]))
    with owner.connect() as c:
        wait = c.execute(text("SELECT due_at - now() FROM document WHERE plugin_id = :p"),
                         {"p": plugin.id}).scalar_one()
    assert timedelta(minutes=4) < wait <= timedelta(minutes=5)


def test_fertige_fassung_kommt_sofort_und_bleibt_daneben(api, plugin, google):  # noqa: F811
    connect()
    target(plugin, google.base)
    put(api, plan(["a", "Alt"], final=True))
    assert documents.store_once(later(seconds=1)) == 1 and len(google.files()) == 2
    put(api, plan(["a", "Neu"]))
    documents.store_once(later())
    now, fixed = sorted(google.files(), key=lambda x: len(x["name"]))
    assert re.fullmatch(r"Jahresplan 2027, \d{4}-\d\d-\d\d\.pdf", fixed["name"])
    assert "Neu" in words(now["data"]) and "Alt" in words(fixed["data"])


def test_verlorene_antwort_legt_keine_zweite_datei_an(api, plugin, google):  # noqa: F811
    connect()
    target(plugin, google.base)
    google.fail = "lost"
    put(api, plan(["a", "b"]))
    assert documents.store_once(later()) == 0 and status(api)["state"] == "failed"
    assert documents.store_once(later(hours=5)) == 1 and len(google.files()) == 1 and status(api)["state"] == "stored"


def test_geloescht_verschoben_und_neuer_ordner(api, plugin, google):  # noqa: F811
    connect()
    target(plugin, google.base)
    put(api, plan(["a", "1"]))
    documents.store_once(later())
    [f] = google.files()
    other = google.folder("Woanders", None)
    target(plugin, other)
    assert documents.store_once(later()) == 1
    [g] = google.files()
    assert g["id"] == f["id"] and google.path(g) == "Woanders"  # dieselbe Datei, der Link bleibt
    g["trashed"] = True
    put(api, plan(["a", "2"]))
    assert documents.store_once(later()) == 1
    [h] = google.files()
    assert h["id"] != f["id"] and status(api)["url"] == h["webViewLink"]


def test_fehler_bleiben_sichtbar_und_werden_wiederholt(api, plugin, google):  # noqa: F811
    connect()
    target(plugin, google.base)
    put(api, plan(["a", "b"]))
    google.fail = 403
    assert documents.store_once(later()) == 0 and status(api)["state"] == "failed"
    [k] = [k for k in drive.status(who(ADA))["kinds"] if k.plugin == plugin.slug]
    assert "Speicher voll" in k.documents[0]["error"] and club_admin.admin_setup(who(ADA))["drive"] is False
    google.fail = "token"
    drive.link.tokens.clear()
    with pytest.raises(google_account.Refused):
        documents.store_once(later(hours=5))
    assert "invalid_grant" in drive.status(who(ADA))["last_error"]
    google.fail = None
    assert documents.store_once(later(hours=9)) == 1 and drive.status(who(ADA))["last_error"] is None
    assert club_admin.admin_setup(who(ADA))["drive"] is True


def test_modul_aus_legt_nichts_ab(api, plugin, google, owner):  # noqa: F811
    connect()
    target(plugin, google.base)
    set_modules(owner, {"integrations": True, "drive": False})
    assert put(api, plan(["a", "b"]))["state"] == "off" and documents.store_once(later()) == 0 and not google.files()


# ---------------------------------------------------------------- Verwaltung


def test_ordner_waehlt_nur_ein_vereins_admin(plugin, google, client, web, owner):  # noqa: F811
    assert refused(drive.folders, who(ADA)) == "drive_not_connected"
    connect()
    for fn in (drive.status, drive.folders, drive.disconnect):
        assert refused(fn, who(TOM)) == "forbidden"
    assert refused(target, plugin, google.base, "", TOM) == "forbidden"
    assert [x["id"] for x in drive.folders(who(ADA))["folders"]] == ["0Adrive", "root"]
    sub = google.folder("Bob's \\ Ordner", google.base)
    here = drive.folders(who(ADA), google.base)
    assert [x["id"] for x in here["folders"]] == [sub] and here["writable"]
    assert here["access"]["groups"] == ["Zeitnahme"]
    assert "@" not in str(here["access"])
    assert refused(target, plugin, google.folder("Nur lesen", None, writable=False)) == "drive_read_only"
    assert refused(target, plugin, "fehlt-ganz") == "drive_folder"
    assert refused(target, plugin, google.base, "{Verein}") == "invalid_subfolder"
    s = str(drive.status(who(ADA)))
    assert "ablage@example.org" in s and "geheim" not in s
    set_modules(owner, {"integrations": True, "drive": False})
    assert client.get("/api/v1/admin/drive", headers=web(ADA)).json()["code"] == "module_disabled"


def test_unterordner():
    assert drive.subfolders("Liga {Jahr}/{Gruppe}/ ", 2027, "Rad/Lauf") == ["Liga 2027", "Rad-Lauf"]
    assert drive.subfolders("", 2027, None) == drive.subfolders("{Gruppe}", 2027, None) == []


def test_name_verschwindet_mit_der_person(api, plugin, google, owner):  # noqa: F811
    """Wie in `lifecycle.anonymize_member`: Das Dokument wird fällig, der neue Bau kennt den Namen nicht mehr"""
    from clubforge import lifecycle

    from .test_privacy import make_member

    connect()
    target(plugin, google.base)
    member = make_member(owner, "plan")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET display_name = 'Erika Beispielhaft' WHERE id = :m"), {"m": member})
    put(api, plan(["a", "b"]))
    with owner.begin() as c:
        c.execute(text("""UPDATE document SET content = replace(content::text, '"b"', :x)::jsonb
                          WHERE plugin_id = :p"""),
                  {"x": json.dumps({"person": str(member), "look": "light"}), "p": plugin.id})
    documents.store_once(later())
    assert "Erika Beispielhaft" in words(google.files()[0]["data"])
    with owner.begin() as c:
        c.execute(text("""UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days'
                          WHERE id = :m"""),
                  {"m": member})
        assert lifecycle.anonymize_member(c, member) is not None
    assert documents.store_once(later()) == 1
    assert "Erika" not in words(google.files()[0]["data"])
