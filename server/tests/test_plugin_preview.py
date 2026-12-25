"""`scripts/plugin_serve.py`: Dieselben Aufrufe an die API und an den Nachbau, dieselben Antworten. Hält Rechte,
Besitzer, Zustimmung und Fehlercodes der Sammlungen zusammen. Kopfzeilen, Rahmen, Dateitypen und Schema vergleicht ohne
Datenbank scripts/test-plugin-serve.py."""

import importlib.util
import json
import random
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7

from .conftest import PERSONAS
from .test_plugin_limits import COLLECTIONS as LIMITED
from .test_plugin_records import FORM, call, person, revoke
from .test_plugin_records_db import coll, consent, manifest
from .test_plugins_registry import ADA, MIA, OLE, SCHWIMMEN, TOM, _clean, insert, slug  # noqa: F401

SCRIPTS = next(p for p in (Path(__file__).parents[1] / "scripts", Path(__file__).parents[2] / "scripts")
               if (p / "plugin_serve.py").is_file())
WHO = {"ada": ADA, "mia": MIA, "ole": OLE, "tom": TOM}
RIGHTS = {"eigen": (["author"], ["author"]), "offen": (["viewers"], ["author"]), "alle": (["viewers"], ["viewers"]),
          "leitung": (["author", "editors"], ["editors"]),
          "kasse": (["author", "role:kasse"], ["author", "role:kasse"])}
KINDS = {f"{t}-{n}": (t, *r) for t in ("club", "rudel", "event", "occurrence", "member")
         for n, r in RIGHTS.items()
         if not (n == "leitung" and t in ("club", "member")) and not (n == "alle" and t in ("event", "rudel"))}
KINDS["kasten"] = ("club", ["role:kasse"], ["author", "role:kasse"])
KINDS["geraet"] = ("club", ["viewers"], ["author"], True)


def module(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Both:
    """Ein Aufruf der Brücke, an beide gestellt. Den Weg zur API geht er wie `pluginHandlers` (handlers.ts)."""

    def __init__(self, client, owner, slug, pid, club, ids):  # noqa: F811
        self.client, self.owner, self.slug, self.pid, self.club = client, owner, slug, pid, club
        self.ids = ids  # Kennung im Nachbau -> Kennung auf dem Server
        self.records: list[tuple[str, str, str]] = []  # Sammlung, ID auf dem Server, ID im Nachbau
        self.codes: dict[str, int] = {}
        self.pages: dict[tuple, tuple[str, set]] = {}  # wie `keys` in handlers.ts, je geöffneter Seite
        self.table = {(p["status"], p["problem"]): p["code"] for p in club.bridge["problems"]}

    def server(self, who: str, method: str, p: dict, page: str) -> tuple:
        o, path = p.get("owner"), p["collection"] + (f"/{p['id']}" if "id" in p else "")
        if method == "records.list":
            q = {"owner_type": o and o["type"], "owner_id": o and o.get("id"), "mine": p.get("mine")}
            r = call(self.client, WHO[who], "GET", self.slug, path,
                     params={k: v for k, v in q.items() if v is not None})
        elif method == "records.put":
            body = {"owner": o, "data": p["data"], **{k: p[k] for k in ("version", "key") if k in p}}
            sent, content = set(), json.dumps([o, p["data"]])
            if "key" in p:
                body["id"], sent = self.pages.setdefault((page or uuid4(), path, p["key"]), (str(uuid7()), set()))
            before = content in sent
            sent.add(content)
            r = call(self.client, WHO[who], "PUT" if "id" in p else "POST", self.slug, path, json=body)
            others = len(sent) > 1
            if r.status_code < 300:
                sent.intersection_update({content})
            elif not before:
                sent.discard(content)
            if r.status_code == 409 and r.json()["code"] == "record_id_taken" and others:
                return "rejected", ("record_key_used", None)
        else:
            r = call(self.client, WHO[who], "GET" if method == "records.get" else "DELETE", self.slug, path,
                     params={"version": p["version"]} if "version" in p else {})
        if r.status_code < 300:
            return "ok", r.json()
        code = self.table[r.status_code, r.json()["code"]]
        return code, (r.json()["code"], r.json().get("limit")) if code == "rejected" else None

    def local(self, who: str, method: str, p: dict, page: str) -> tuple:
        try:
            return "ok", self.club.call(who, method, p, "http://127.0.0.1:1", page)
        except self.fail as e:
            return e.code, (e.details["problem"], e.details.get("limit")) if e.code == "rejected" else None

    def __call__(self, who: str, method: str, p: dict, rec: tuple | None = None, page: str = ""):
        """`p` mit den Kennungen des Nachbaus; `rec` ist ein Datensatz aus `records`"""
        there = json.loads(json.dumps(p), object_hook=lambda d: {k: self.ids.get(v, v) if isinstance(v, str) else v
                                                                 for k, v in d.items()})
        if rec:
            p, there = {**p, "id": rec[2]}, {**there, "id": rec[1]}
        a, b = self.server(who, method, there, page), self.local(who, method, p, page)
        self.codes[a[0]] = self.codes.get(a[0], 0) + 1
        at = (who, self.club.consent[who], method, p)
        assert a[0] == b[0], (at, a, b)
        if a[0] != "ok":
            assert a == b, at
            return
        if method == "records.put" and rec is None and a[1]["id"] not in {r[1] for r in self.records}:
            self.records.append((p["collection"], a[1]["id"], b[1]["id"]))
        assert self.plain(a[1], 1) == self.plain(b[1], 2), at

    def plain(self, x: dict, side: int):
        """Ohne Zeitpunkte und Marken, Datensätze als Nummer, Kennungen wie auf dem Server"""
        if "records" in x:
            return [self.plain(r, side) for r in x["records"]]
        if not x:
            return x
        n = next(i for i, r in enumerate(self.records) if r[side] == x["id"])
        out = {k: v for k, v in x.items() if k not in ("created_at", "updated_at")} | {"id": n}
        return json.loads(json.dumps(out), object_hook=lambda d: {
            k: self.ids.get(v, v) if side == 2 and isinstance(v, str) else v for k, v in d.items()})


@pytest.fixture(params=[False, True], ids=["ganzer Verein", "eine Gruppe"])
def both(request, client, owner, slug, tmp_path):  # noqa: F811
    name = request.node.callspec.params.get("name", "club-offen")
    if name == "grenzen":
        doc = manifest(slug, LIMITED, settings=[{"key": "anzahl", "type": "number", "label": {"de": "Anzahl"}}])
    else:
        doc = manifest(slug, {name: coll(*KINDS[name])}, blocks=[{**FORM, "id": "f", "collection": name}])
    pid, _ = insert(owner, doc, [], roles=(("kasse", None, TOM),), groups=(SCHWIMMEN,) if request.param else ())
    tool, nachbau = module("plugin"), module("plugin_serve")
    (tmp_path / tool.FILENAME).write_text(json.dumps(doc), encoding="utf-8")
    with owner.connect() as c:
        rows = list(c.execute(text("""SELECT m.member_id, m.rudel_id, m.role FROM rudel_membership m
                                      JOIN rudel r ON r.id = m.rudel_id WHERE m.member_id = ANY (:m)
                                      AND r.visibility <> 'private' AND r.archived_at IS NULL"""),
                              {"m": list(WHO.values())}))
    other = next(r.rudel_id for r in rows if r.rudel_id != SCHWIMMEN)
    events = [(uuid7(), uuid7(), g) for g in (None, SCHWIMMEN, other)]  # für alle, freigegebene Gruppe, andere Gruppe
    with owner.begin() as c:
        for e, o, g in events:
            c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                              VALUES (:e, 'Pytest-Nachbau', '2030-01-01 18:00', 60, :v, :m)"""),
                      {"e": e, "v": "rudel" if g else "club", "m": PERSONAS["eva"]})
            if g:
                c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                          {"i": uuid7(), "e": e, "r": g})
            c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                              VALUES (:o, :e, '2030-01-01', '2030-01-01 17:00Z', '2030-01-01 18:00Z')"""),
                      {"o": o, "e": e})
    groups = {str(r.rudel_id) for r in rows} | {str(SCHWIMMEN)}
    nachbau.GROUPS = {g: g for g in groups}
    nachbau.LAUFEN = str(SCHWIMMEN)
    nachbau.PEOPLE = {k: {"name": k, "admin": k == "ada",
                          "groups": {str(r.rudel_id) for r in rows if r.member_id == m},
                          "leads": {str(r.rudel_id) for r in rows if r.member_id == m and r.role == "admin"}}
                      for k, m in WHO.items()}
    club = nachbau.Club(tmp_path, tool)
    club.roles, club.bound = {k: {"kasse"} if k == "tom" else set() for k in WHO}, request.param
    club.events = [{"id": str(o), "event_id": str(e), "rudel_ids": [str(g)] if g else []} for e, o, g in events]
    b = Both(client, owner, slug, pid, club, {club.subject(k): person(owner, pid, m) for k, m in WHO.items()})
    b.fail = nachbau.Fail
    b.owners = {"club": [{}], "rudel": [{"id": g} for g in sorted(groups)[:4]] + [{"id": str(SCHWIMMEN)}],
                "event": [{"id": e["event_id"]} for e in club.events],
                "occurrence": [{"id": e["id"]} for e in club.events],
                "member": [{}, *({"id": club.subject(k)} for k in WHO)]}
    yield b
    with owner.begin() as c:
        for table, column in (("occurrence", "event_id"), ("event_rudel", "event_id"), ("event", "id")):
            c.execute(text(f"DELETE FROM {table} WHERE {column} = ANY (:e)"), {"e": [e for e, _, _ in events]})


def agree(b: Both, who: str, yes: bool) -> None:
    if yes and not b.club.consent[who]:
        consent(b.owner, b.pid, WHO[who])
    elif not yes and b.club.consent[who]:
        revoke(b.owner, b.pid, WHO[who])
    b.club.consent[who] = yes


def look(b: Both, name: str) -> None:
    """Jede Person liest alles, was es gibt"""
    kind = b.club.collection(name)["owner"]
    for who in WHO:
        b(who, "records.list", {"collection": name})
        b(who, "records.list", {"collection": name, "mine": True})
        b(who, "records.list", {"collection": name, "owner": {"type": kind, **b.owners[kind][-1]}})
        for r in [r for r in b.records if r[0] == name]:
            b(who, "records.get", {"collection": name}, r)


@pytest.mark.parametrize("name", KINDS)
def test_dieselben_antworten_wie_die_api(both, name):
    b, kind = both, both.club.collection(name)["owner"]
    base, data = {"collection": name}, {"data": {"text": "x"}}
    for named in (True, False):
        for who in WHO:
            agree(b, who, named)
        for who in WHO:
            for o in b.owners[kind]:
                b(who, "records.put", {**base, **data, "owner": {"type": kind, **o}})
        look(b, name)
    for who in ("mia", "tom"):  # die einen haben zugestimmt, die anderen nicht
        agree(b, who, True)
    look(b, name)
    for who in WHO:
        b(who, "records.put", {**base, **data, "owner": {"type": "club" if kind != "club" else "member"}})
        b(who, "records.list", {**base, "owner": {"type": "rudel", "id": str(SCHWIMMEN)}})
        b(who, "records.get", {**base, "id": str(uuid4())})
        b(who, "records.put", {**base, "owner": {"type": kind, **b.owners[kind][0]}, "data": {"text": 1, "x": 1}})
        if kind != "club":
            b(who, "records.put", {**base, **data, "owner": {"type": kind, "id": str(uuid4())}})
        for r in [r for r in b.records if r[0] == name]:
            o = {"type": kind} if kind == "club" else {"type": kind, "id": str(uuid4())}
            b(who, "records.put", {**base, **data, "owner": o, "version": 99}, r)
            b(who, "records.delete", {**base, "version": 99}, r)
    for who in WHO:
        for n, r in enumerate([r for r in b.records if r[0] == name]):
            old = next(x for x in b.club.records if x["id"] == r[2])
            shown = {"type": kind, **({} if kind == "club" else {"id": b.club.subject(old["owner"]) if kind == "member"
                                                                 else old["owner"]})}
            b(who, "records.put", {**base, "owner": shown, "data": {"text": who}}, r)
            if n % 4 == list(WHO).index(who):
                b(who, "records.delete", base, r)
                b.records = [x for x in b.records if x != r or x[2] in {y["id"] for y in b.club.records}]
    look(b, name)
    assert b.codes["ok"] > 20 and len(b.codes) > 2, b.codes


@pytest.mark.parametrize("name", ["club-offen", "geraet"])
def test_key_wie_die_api(both, name):
    b, base = both, {"collection": name, "owner": {"type": "club"}, "data": {"text": "x"}, "key": "k"}
    if b.club.bound:
        pytest.skip("am Verein geht mit Beschränkung nichts")
    for named in (False, True, False, True):  # ohne Zustimmung jedes Mal ein neuer Datensatz
        for who in ("mia", "ole"):
            agree(b, who, named)
            for p in (base, base, {**base, "data": {"text": "y"}}):
                b(who, "records.put", p)
    assert len(b.records) == 2 * (3 + 1 + 3)
    b("mia", "records.delete", {"collection": name}, b.records[6])
    del b.records[6]
    b("mia", "records.put", base)
    look(b, name)


@pytest.mark.parametrize("name", ["grenzen"])
def test_grenzen_wie_die_api(both, name):
    b, rng = both, random.Random(83)
    if b.club.bound:
        pytest.skip("am Verein geht mit Beschränkung nichts")

    def put(who, collection, data, rec=None):
        b(who, "records.put", {"collection": collection, "owner": {"type": "club"}, "data": data}, rec)

    put("ole", "helfer", {"schicht": str(uuid4())})  # ohne Zustimmung
    for who in WHO:
        agree(b, who, True)
    for places in (1, 2):
        put("ada", "schicht", {"name": "Grill", "plaetze": places})
        shift = b.records[-1][2]
        b.ids[shift] = b.records[-1][1]
        for who in ("mia", "mia", "ole", "tom"):
            put(who, "helfer", {"schicht": shift})
    for _ in range(250):
        who, kind = rng.choice(list(WHO)), rng.choice(["boot", "zelt", "platz", "start", "liste"])
        a, z = rng.randint(1, 9), rng.randint(1, 9)
        times = [rng.choice([f"2027-05-01T{h + 10}:00:00Z", f"2027-05-01T{h + 12}:00+02:00"]) for h in (a, z)]
        data = {"boot": {"boot": rng.choice("ab"), "tag": f"2027-05-0{a}"},
                "zelt": {"von": f"2027-05-0{a}", "bis": f"2027-05-0{z}"},
                "platz": {"platz": rng.randint(1, 2), "von": times[0], "bis": times[1]},
                "start": {"um": times[0]}, "liste": {"platz": a}}[kind]
        old = [r for r in b.records if r[0] == kind]
        rec = rng.choice(old) if old and rng.random() < 0.5 else None
        if rec and rng.random() < 0.5:
            b(who, "records.delete", {"collection": kind}, rec)
            b.records = [r for r in b.records if r != rec or r[2] in {x["id"] for x in b.club.records}]
        else:
            put(who, kind, data, rec)
    assert b.codes["ok"] > 50 and b.codes["rejected"] > 50, b.codes


@pytest.mark.parametrize("name", ["club-offen", "geraet", "kasten"])
def test_key_bei_offener_seite_wie_die_api(both, name):
    """Zustimmung und Widerruf, während die Seite offen bleibt, dazu Neuladen, Ändern und Löschen"""
    b, base = both, {"collection": name, "owner": {"type": "club"}, "key": "k"}
    if b.club.bound:
        pytest.skip("am Verein geht mit Beschränkung nichts")
    agree(b, "tom", True)

    def tries(who, page):
        for t in ("x", "y", "x", "y"):
            b(who, "records.put", {**base, "data": {"text": t}}, page=page)

    for who, order in (("mia", (True, False, True, False)), ("ole", (False, True, False))):
        for n, named in enumerate(order):
            agree(b, who, named)
            tries(who, f"{who}-1")
            tries(who, f"{who}-{n + 2}")
            if n == 1 and name == "kasten":  # die Rolle ändert, was die Person nicht lesen darf
                for r in b.records:
                    b("tom", "records.put", {"collection": name, "owner": {"type": "club"}, "data": {"text": "y"}}, r)
                tries(who, f"{who}-1")
    for who in ("mia", "ole"):
        agree(b, who, True)
        for r in list(b.records):
            b(who, "records.delete", {"collection": name}, r)
            b.records = [x for x in b.records if x[2] in {y["id"] for y in b.club.records}]
        for named in (False, True):
            agree(b, who, named)
            tries(who, f"{who}-1")
            tries(who, f"{who}-neu")
    look(b, name)


def test_personenfeld_wie_die_api(both):
    b, base = both, {"collection": "club-offen", "owner": {"type": "club"}}
    if b.club.bound:
        pytest.skip("am Verein geht mit Beschränkung nichts")
    agree(b, "mia", True)
    mia, ole = (b.club.subject(x) for x in ("mia", "ole"))
    b("mia", "records.put", {**base, "data": {"wer": mia}})
    b("mia", "records.put", {**base, "data": {"wer": ole}})  # hat nicht zugestimmt
    b("mia", "records.put", {**base, "data": {"wer": str(uuid4())}})
    b("mia", "records.put", {**base, "data": {"wer": ole, "text": 1}})
    b("mia", "records.put", {**base, "data": {"wer": "x"}})
    agree(b, "ole", True)
    b("mia", "records.put", {**base, "data": {"wer": ole}})
    agree(b, "ole", False)
    look(b, "club-offen")
    b("mia", "records.put", {**base, "data": {"wer": None, "text": "y"}}, b.records[-1])  # Ole bleibt stehen
    agree(b, "ole", True)
    look(b, "club-offen")
