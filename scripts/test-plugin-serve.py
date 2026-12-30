#!/usr/bin/env python3
"""Prüft scripts/plugin_serve.py: Was der Nachbau vom Server übernimmt, ist gleich dessen Code, und die Rechte verhalten
sich wie in docs/plugins/referenz/sammlungen.md beschrieben. Nur Standardbibliothek, kein Docker, keine Datenbank."""

import ast
import importlib.util
import json
import os
import re
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "server/clubforge/plugins"


def module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = sys.modules[name] = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


tool = module("plugin_tool", ROOT / "scripts/plugin.py")
nachbau = module("plugin_serve", ROOT / "scripts/plugin_serve.py")
SCHEMA = {"type": "object", "required": ["titel"], "properties": {
    "titel": {"type": "string", "minLength": 1, "maxLength": 5}, "zahl": {"type": ["integer", "null"], "minimum": 1},
    "wert": {"type": "number", "maximum": 9.5}, "wahl": {"enum": ["a", "b"]}, "ja": {"type": "boolean"},
    "tag": {"type": "string", "format": "date"}, "zeit": {"type": "string", "format": "date-time"},
    "beleg": {"type": "string", "format": "file"}, "kennung": {"type": "string", "format": "uuid"}, "link": {"type": "string", "format": "uri"},
    "liste": {"type": "array", "maxItems": 2, "items": {"type": "object", "properties": {"x": {"type": "integer"}}}}}}


def manifest(**more) -> dict:
    return {"manifest": 1, "id": "probe", "version": "1.0.0", "min_clubforge": "0.8.0", "name": {"de": "Probe"},
            "description": {"de": "Probe"}, "publisher": {"name": "Beispielverein"},
            "pages": [{"id": "start", "title": {"de": "Start"}, "kind": "app", "path": "index.html"}],
            "roles": [{"id": "kasse", "label": {"de": "Kasse"}}], **more}


def collection(owner: str, read: list, write: list, **more) -> dict:
    return {"owner": owner, "read": read, "write": write, "schema": SCHEMA, **more}


class WieDerServer(unittest.TestCase):
    def test_kopfzeilen_und_rahmen(self):
        headers = module("server_headers", SERVER / "headers.py")
        self.assertEqual(nachbau.HEADERS, headers.TEMPLATE["package"])
        self.assertEqual(nachbau.FRAME, headers.TEMPLATE["iframe"])
        origin = "http://127.0.0.1:8400"
        self.assertEqual(nachbau.package_headers(origin, "probe", "1.0.0", {"b.example.org", "a.example.org"}),
                         headers.package_headers(origin, origin, "probe", "1.0.0",
                                                 connect_hosts={"a.example.org", "b.example.org"}))

    def test_dateitypen(self):
        tree = ast.parse((SERVER / "package.py").read_text(encoding="utf-8"))
        mime = next(n.value for n in tree.body
                    if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "MIME")
        self.assertEqual(nachbau.MIME, ast.literal_eval(mime))

    def test_schema(self):
        server = module("server_schema", SERVER / "record_schema.py")
        server.check_schema(SCHEMA)
        for k in ("MAX_TEXT", "MAX_ITEMS", "MAX_NUMBER", "MAX_ISSUES", "SYNC_BYTES", "ONLINE_BYTES"):
            self.assertEqual(getattr(nachbau, k), getattr(server, k))
        values = [{"titel": "gut", "zahl": None, "liste": [{"x": 1}]}, {}, [], None, "x", {"titel": ""},
                  {"titel": "zu lang"}, {"titel": "\x00"}, {"titel": 1}, {"titel": "a", "fremd": 1},
                  {"titel": "a", "liste": [{"x": "1"}, {"y": 1}]}, {"titel": "a", "liste": [1, 2, 3]},
                  {"titel": "a" * 70_000}, {"titel": float("nan")}, dict.fromkeys(map(str, range(40)), 1)]
        for field, tried in {
            "zahl": [1, 0, 1.0, 1.5, True, "1", 2**60], "wert": [9.5, 9.6, None], "wahl": ["a", "c", 1],
            "ja": [True, 0], "tag": ["2026-10-15", "20261015", "2026-13-01"],
            "zeit": ["2026-10-15T10:00:00Z", "2026-10-15T10:00:00", "2026-10-15", "2026-10-15T10:00:00+02:00"],
            "beleg": ["01990000-0000-7000-8000-000000000001", "https://example.org/x"],
            "kennung": ["01990000-0000-7000-8000-000000000001", "0199000000007000800000000000000", "x"],
            "link": ["https://example.org/x", "http://example.org", "https://a:b@example.org", "https://a.org/ x"],
        }.items():
            values += [{"titel": "a", field: v} for v in tried]
        for v in values:
            with self.subTest(str(v)[:80]):
                self.assertEqual(nachbau.validate(SCHEMA, v), [(i.path, i.message) for i in server.validate(SCHEMA, v)])

    def test_jede_methode_wird_beantwortet(self):
        """Eine neue Methode der Brücke fiele sonst als leeres Ergebnis nicht auf"""
        bridge = json.loads(nachbau.BRIDGE.read_text(encoding="utf-8"))
        page = nachbau.HOST_PAGE.read_text(encoding="utf-8")
        for m in bridge["methods"]:
            known = (m["name"] in ("identity.token", "access.token", "groups.list", "ui.resize")
                     or f"'{m['name']}'" in page
                     or hasattr(nachbau.Club, m["name"].replace(".", "_")))
            self.assertTrue(known or not m["identities"], m["name"])


    def test_fehlercodes(self):
        """Codes und Gründe, die der Nachbau wirft oder zum Auslösen anbietet, gibt es in der Brücke"""
        bridge = json.loads(nachbau.BRIDGE.read_text(encoding="utf-8"))
        problems = {p["problem"] for p in bridge["problems"] if p["code"] == "rejected"}
        source = (ROOT / "scripts/plugin_serve.py").read_text(encoding="utf-8")
        page = nachbau.HOST_PAGE.read_text(encoding="utf-8")
        offered = [v.replace(" saved", "").split() for v in re.findall(r'<option value="([^"]+)"', page)]
        codes = {*re.findall(r'Fail\("(\w+)"', source), *re.findall(r"bad\('(\w+)'", page), *(v[0] for v in offered)}
        self.assertGreater(len(codes), 12)
        self.assertEqual(codes - set(bridge["errors"]), set())
        reasons = {*re.findall(r'rejected\("(\w+)"', source), *(v[1] for v in offered if len(v) > 1)}
        self.assertGreater(len(reasons), 6)
        self.assertEqual(reasons - problems, set())


class Verein(unittest.TestCase):
    def club(self, **more):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        (Path(tmp.name) / "clubforge-plugin.json").write_text(json.dumps(manifest(**more)), encoding="utf-8")
        (Path(tmp.name) / "index.html").write_text("<!doctype html>", encoding="utf-8")
        (Path(tmp.name) / ".geheim").write_text("x", encoding="utf-8")
        return nachbau.Club(Path(tmp.name), tool)

    def call(self, club, me, name, /, **params):
        return club.call(me, name, params, "http://127.0.0.1:1")

    def fails(self, code, club, me, name, problem=None, /, **params):
        with self.assertRaises(nachbau.Fail) as e:
            self.call(club, me, name, **params)
        got = e.exception
        self.assertEqual((got.code, (got.details or {}).get("problem")), (code, problem), got.hint)

    def put(self, club, me, owner, titel="a", **more):
        return self.call(club, me, "records.put", collection="c", owner=owner, data={"titel": titel}, **more)

    def test_statistik(self):
        year = datetime.now().year - 1
        span = {"period": "quarter", "from": f"{year}-Q1", "to": f"{year}-Q4"}
        club = self.club(scopes=["stats:read", "stats:pseudonymous"], roles=[{"id": "auswertung", "label": {"de": "Auswertung"}}],
                         stats={"visible_to": ["auswertung"]})
        out = self.call(club, "mia", "stats.series", **span)
        self.assertIsNone(result_problem(club.methods["stats.series"]["result"], out))
        self.assertEqual([t["period"] for t in out["totals"]], [f"{year}-Q{q}" for q in range(1, 5)])
        self.assertTrue(any(r["going"] is None for r in out["rows"]))  # fehlende Werte muss eine Seite vertragen
        self.fails("forbidden", club, "otto", "stats.series", **span)
        self.fails("rejected", club, "mia", "stats.series", "invalid_query", **{**span, "to": f"{year}-12"})
        self.fails("rejected", club, "mia", "stats.series", "invalid_query", **{**span, "from": f"{year - 3}-Q1"})
        self.fails("rejected", club, "mia", "stats.series", "period_open", **{**span, "to": f"{year + 1}-Q4"})
        self.fails("missing_scope", self.club(), "mia", "stats.series", **span)
        now = datetime.now(UTC)
        wide = {"from": nachbau.iso(now - timedelta(days=30)), "to": nachbau.iso(now + timedelta(days=30))}
        out = self.call(club, "mia", "stats.commitments", **wide)
        self.assertIsNone(result_problem(club.methods["stats.commitments"]["result"], out))
        self.assertIn("declined", {r["status"] for r in out["rows"]})
        self.fails("forbidden", club, "otto", "stats.commitments", **wide)

    def test_gemeinsame_liste(self):
        club = self.club(collections={"c": collection("club", ["viewers"], ["author"])})
        r = self.put(club, "mia", {"type": "club"})
        self.assertEqual((r["author"], r["mine"], r["version"]), (None, None, 1))
        self.fails("forbidden", club, "mia", "records.delete", collection="c", id=r["id"])
        self.fails("consent_required", club, "mia", "records.list", collection="c", mine=True)
        club.consent["mia"] = True
        seen = self.call(club, "otto", "records.list", collection="c")["records"][0]
        self.assertEqual((seen["author"], seen["mine"]), (club.subject("mia"), None))
        change = {"collection": "c", "id": r["id"], "owner": r["owner"], "data": {"titel": "b"}}
        self.fails("forbidden", club, "otto", "records.put", **change)
        self.assertEqual(self.call(club, "mia", "records.put", **change, version=1)["version"], 2)
        self.fails("conflict", club, "mia", "records.put", **change, version=1)
        self.fails("rejected", club, "mia", "records.put", "invalid_record", **{**change, "data": {}})
        self.fails("rejected", club, "mia", "records.put", "invalid_owner", collection="c", owner={"type": "member"},
                   data={"titel": "a"})
        self.assertEqual(self.call(club, "mia", "records.delete", collection="c", id=r["id"], version=2), {})
        self.fails("not_found", club, "mia", "records.get", collection="c", id=r["id"])

    def test_wiederholen_mit_key(self):
        club = self.club(collections={"c": collection("club", ["viewers"], ["author"]),
                                      "s": collection("club", ["viewers"], ["author"], sync=True)})
        club.consent["mia"] = True

        def put(me="mia", titel="a", c="c", page="eins", **more):
            return club.call(me, "records.put", {"collection": c, "owner": {"type": "club"}, "data": {"titel": titel},
                                                 "key": "k", **more}, "http://127.0.0.1:1", page)

        def problem(**more):
            with self.assertRaises(nachbau.Fail) as e:
                put(**more)
            return (e.exception.details or {}).get("problem") or e.exception.code

        club.fail = {"method": "records.put", "code": "timeout", "problem": "", "saved": True}
        self.assertEqual(problem(), "timeout")
        first = put(page="zwei")
        self.assertEqual((len(club.records), "keys" in first), (1, False))
        self.assertEqual(problem(titel="b"), "record_key_used")
        self.assertEqual(problem(id=first["id"]), "invalid_params")
        # ohne Zustimmung nur, solange die Seite offen ist
        put("otto")
        self.assertEqual(problem(me="otto"), "record_id_taken")
        self.assertEqual(problem(me="otto", titel="b"), "record_key_used")
        put("otto", page="zwei")
        self.assertEqual(len(club.records), 3)
        for c, again in (("c", None), ("s", "record_key_used")):
            club.call("mia", "records.delete", {"collection": c, "id": put(c=c)["id"]}, "http://127.0.0.1:1")
            self.assertEqual(problem(c=c) if again else put(c=c) and None, again)

    def test_dateien(self):
        schema = {"type": "object", "required": ["belege"], "properties": {
            "belege": {"type": "array", "items": {"type": "string", "format": "file"}}}}
        c = {"owner": "club", "read": ["author", "role:kasse"], "write": ["author"], "schema": schema, "files": {}}
        club = self.club(collections={"c": c, "d": {**c}, "ohne": collection("club", ["viewers"], ["author"])})
        pdf = b"%PDF-1.4 Probe"

        def up(me="ada", c="c", data=pdf):
            return self.call(club, me, "files.upload", collection=c, name="beleg.pdf", data=data)

        def put(me, files, **more):
            return self.call(club, me, "records.put", collection="c", owner={"type": "club"}, data={"belege": files},
                             **more)
        self.fails("consent_required", club, "ada", "files.upload", collection="c", name="a", data=pdf)
        club.consent.update(ada=True, otto=True)
        self.fails("rejected", club, "ada", "files.upload", "no_files", collection="ohne", name="a", data=pdf)
        self.fails("rejected", club, "ada", "files.upload", "unsupported_type", collection="c", name="a", data=b"MZ")
        self.fails("invalid_params", club, "ada", "files.upload", collection="c", name="a", data=b"")
        a, b, other = up(), up(), up(c="d")
        self.assertIsNone(result_problem(club.methods["files.upload"]["result"], a))
        r = put("ada", [a["id"], b["id"]])
        self.assertEqual({f["id"] for f in r["files"]}, {a["id"], b["id"]})
        for me, wrong in (("otto", up()["id"]), ("ada", a["id"]), ("ada", other["id"]), ("ada", str(uuid.uuid4()))):
            self.fails("rejected", club, me, "records.put", "unknown_file", collection="c", owner={"type": "club"},
                       data={"belege": [wrong]})
        self.assertEqual(self.call(club, "ada", "files.read", collection="c", record=r["id"], id=a["id"])["data"], pdf)
        self.fails("not_found", club, "otto", "files.read", collection="c", record=r["id"], id=a["id"])
        put("ada", [b["id"]], id=r["id"])
        self.fails("not_found", club, "ada", "files.read", collection="c", record=r["id"], id=a["id"])
        self.call(club, "ada", "records.delete", collection="c", id=r["id"])
        self.assertNotIn(b["id"], club.files)

    def test_grenzen(self):
        def coll(fields, limits, **more):
            return {"owner": "club", "read": ["author"], "write": ["author"], "limits": limits, "schema": {
                "type": "object", "required": list(fields), "properties": {**fields, "notiz": {"type": "string"}}}, **more}

        day, time, ref, whole = ({"type": "string", "format": "date"}, {"type": "string", "format": "date-time"},
                                 {"type": "string", "format": "uuid"}, {"type": "integer"})
        rule = {"id": "voll", "within": "collection", "max": 1}
        span = {"overlap": {"from": "von", "to": "bis"}}
        club = self.club(
            settings=[{"key": "zelte", "type": "number", "label": {"de": "Zelte"}}],
            collections={
                "schicht": coll({"plaetze": whole}, []),
                "helfer": coll({"schicht": ref}, [
                    {**rule, "id": "einmal", "by": ["schicht"], "author": True},
                    {**rule, "by": ["schicht"], "max": {"collection": "schicht", "id": "schicht", "field": "plaetze"}}]),
                "zelt": coll({"von": day, "bis": day}, [{**rule, **span, "max": {"setting": "zelte", "default": 2}}]),
                "platz": coll({"von": time, "bis": time}, [{**rule, **span}])})

        def put(who, c, data, **more):
            try:
                return self.call(club, who, "records.put", collection=c, owner={"type": "club"}, data=data, **more)
            except nachbau.Fail as e:
                return (e.details or {}).get("limit") or (e.details or {}).get("problem") or e.code

        shift = put("ada", "schicht", {"plaetze": 1})["id"]
        self.assertEqual(put("mia", "helfer", {"schicht": str(uuid.uuid4())}), "consent_required")
        club.consent.update(mia=True, otto=True)
        first = put("mia", "helfer", {"schicht": shift})
        self.assertEqual(put("mia", "helfer", {"schicht": shift.upper()}), "einmal")
        self.assertEqual(put("otto", "helfer", {"schicht": shift}), "voll")
        self.assertEqual(put("otto", "helfer", {"schicht": str(uuid.uuid4())}), "voll")
        self.assertEqual(put("mia", "helfer", {"schicht": shift, "notiz": "x"}, id=first["id"])["version"], 2)
        self.call(club, "mia", "records.delete", collection="helfer", id=first["id"])
        self.assertIn("id", put("otto", "helfer", {"schicht": shift}))

        def tent(a, b):
            out = put("mia", "zelt", {"von": f"2027-05-0{a}", "bis": f"2027-05-0{b}"})
            return "ok" if isinstance(out, dict) else out

        self.assertEqual([tent(1, 3), tent(5, 7), tent(2, 6), tent(3, 3), tent(4, 4), tent(9, 8)],
                         ["ok", "ok", "ok", "voll", "ok", "invalid_record"])
        club.change({"settings": {"zelte": 0}})
        self.assertEqual(tent(9, 9), "voll")
        self.assertEqual([(f["key"], f["page"]) for f in club.state()["fields"]], [("zelte", False)])
        self.assertIn("id", put("mia", "platz", {"von": "2027-05-01T10:00:00Z", "bis": "2027-05-01T11:00:00Z"}))
        self.assertEqual(put("otto", "platz", {"von": "2027-05-01T12:30+02:00", "bis": "2027-05-01T14:00+02:00"}), "voll")
        self.assertIn("id", put("otto", "platz", {"von": "2027-05-01T11:00:00Z", "bis": "2027-05-01T12:00:00Z"}))

    def test_vertraulich_mit_rolle(self):
        club = self.club(collections={"c": collection("member", ["author", "role:kasse"], ["author"])})
        self.fails("consent_required", club, "otto", "records.put", collection="c", owner={"type": "member"},
                   data={"titel": "a"})
        self.fails("consent_required", club, "otto", "records.list", collection="c")
        self.assertEqual(self.call(club, "mia", "records.list", collection="c")["records"], [])  # über die Rolle
        club.consent["otto"] = True
        r = self.put(club, "otto", {"type": "member"})
        self.assertEqual(r["owner"], {"type": "member", "id": club.subject("otto")})
        self.assertEqual(len(self.call(club, "mia", "records.list", collection="c")["records"]), 1)
        club.consent["ada"] = True
        self.assertEqual(self.call(club, "ada", "records.list", collection="c")["records"], [])  # Admin liest nicht mit
        club.consent["otto"] = False  # Widerruf: Der Datensatz bleibt, nennt aber niemanden mehr
        kept = self.call(club, "mia", "records.list", collection="c")["records"][0]
        self.assertEqual((kept["author"], kept["owner"]), (None, {"type": "member", "id": None}))

    def test_termin_und_beschraenkung(self):
        club = self.club(scopes=["events:read"],
                         collections={"c": collection("occurrence", ["author", "editors"], ["author"])})
        events = self.call(club, "mia", "events.list", **{"from": "2020-01-01T00:00:00Z", "to": "2021-01-01T00:00:00Z"})
        self.assertEqual(events["occurrences"], [])
        self.fails("rejected", club, "mia", "events.list", "invalid_query",
                   **{"from": "2020-01-01T00:00:00Z", "to": "2022-01-01T00:00:00Z"})
        run, swim = ({"type": "occurrence", "id": nachbau.fixed(f"termin/{x}")}
                     for x in ("Lauftreff", "Schwimmtraining"))
        club.consent["otto"] = True
        self.put(club, "otto", swim)
        self.fails("rejected", club, "otto", "records.put", "invalid_owner", collection="c", owner=run,
                   data={"titel": "a"})
        self.assertEqual(len(self.call(club, "ada", "records.list", collection="c")["records"]), 1)  # editors
        club.bound = True
        self.fails("forbidden", club, "otto", "records.put", collection="c", owner=swim, data={"titel": "a"})

    def test_verein_mit_beschraenkung(self):
        club = self.club(collections={"c": collection("club", ["role:kasse"], ["role:kasse"])})
        r = self.put(club, "mia", {"type": "club"})
        club.bound = True
        change = {"collection": "c", "owner": {"type": "club"}, "data": {"titel": "b"}}
        self.fails("rejected", club, "mia", "records.put", "limited_to_groups", **change)
        club.consent["mia"] = True
        self.fails("rejected", club, "mia", "records.put", "limited_to_groups", id=r["id"], **change)
        club.bound = False
        self.fails("forbidden", club, "otto", "records.put", **change)

    def test_eigene_termine(self):
        club = self.club(scopes=["events:read"])
        path = club.folder.with_name(f"{club.folder.name}.json")
        self.addCleanup(lambda: path.unlink(missing_ok=True))

        def load(rows):
            path.write_text(rows if isinstance(rows, str) else json.dumps(rows), encoding="utf-8")
            return nachbau.Club(club.folder, tool, path)

        row = {"title": "Schwimmen", "start_at": "2026-10-05T18:00", "end_at": "2026-10-05T19:30"}
        rows = [row, {**row, "start_at": "2026-10-26T18:00", "end_at": "2026-10-26T19:30", "rudel_ids": ["Schwimmen"]},
                *({**row, "title": f"T{d}", "start_at": f"2026-11-0{d}T18:00:00Z", "end_at": f"2026-11-0{d}T19:00:00Z"}
                  for d in range(1, 6))]
        own = load(rows)
        span = {"from": "2026-10-01T00:00:00Z", "to": "2026-12-01T00:00:00Z"}
        seen, cursor, pages = [], {}, 0
        while cursor is not None:
            page = self.call(own, "otto", "events.list", **span, **cursor)
            self.assertIsNone(result_problem(own.methods["events.list"]["result"], page))
            seen, pages = seen + page["occurrences"], pages + 1
            cursor = {"cursor": page["next_cursor"]} if page["next_cursor"] else None
        self.assertEqual((len(seen), pages), (7, 3))
        # Ortszeit vor und nach der Umstellung, gleiche Serie, Mia ist nicht in der Gruppe
        self.assertEqual([x["start_at"] for x in seen[:2]], ["2026-10-05T16:00:00.000Z", "2026-10-26T17:00:00.000Z"])
        self.assertEqual(seen[0]["event_id"], seen[1]["event_id"])
        self.assertNotEqual(seen[0]["id"], seen[1]["id"])
        self.assertNotIn(seen[1], self.call(own, "mia", "events.list", **span)["occurrences"])
        self.fails("missing_scope", own, "mia", "events.list", **span, club=True)
        own.m["scopes"].append("events:read:club")
        self.assertIn(seen[1], self.call(own, "mia", "events.list", **span, club=True)["occurrences"])
        self.fails("rejected", own, "mia", "events.list", "invalid_query", **span, cursor="x")
        path.write_text(json.dumps(rows[:1]), encoding="utf-8")
        own.load()  # wie beim Neuladen der Seite
        self.assertEqual(len(own.events), 1)
        for wrong in ("{", {}, ["x"], [{"title": "x"}], [{**row, "start_at": "gestern"}], [{**row, "start_at": 5}],
                      [{**row, "titel": "x"}], [{**row, "rudel_ids": ["Rudern"]}], [{**row, "rudel_ids": 1}],
                      [{**row, "going": "x"}], [{**row, "id": "x"}], [{**row, "end_at": "2026-10-05T17:00"}],
                      [{**row, "id": nachbau.fixed("a")}] * 2):
            with self.subTest(str(wrong)[:80]), self.assertRaises(tool.Stop):
                load(wrong)

    def test_sync_verraet_niemanden(self):
        club = self.club(collections={"c": collection("club", ["viewers"], ["author"], sync=True)})
        club.consent.update(mia=True, otto=True)
        self.put(club, "mia", {"type": "club"})
        r = self.call(club, "otto", "records.list", collection="c")["records"][0]
        self.assertEqual((r["author"], r["mine"]), (None, False))

    def test_personenfeld(self):
        schema = {"type": "object", "properties": {"wer": {"type": "string", "format": "uuid"}}}
        block = {"id": "f", "type": "ui.form", "title": {"de": "F"}, "collection": "c",
                 "fields": [{"field": "wer", "label": {"de": "Wer"}, "kind": "member"}]}
        club = self.club(collections={"c": {**collection("club", ["viewers"], ["viewers"]), "schema": schema}},
                         blocks=[block])
        data = {"wer": club.subject("otto")}
        self.fails("rejected", club, "mia", "records.put", "unknown_person", collection="c",
                   owner={"type": "club"}, data=data)
        club.consent["otto"] = True
        r = self.call(club, "mia", "records.put", collection="c", owner={"type": "club"}, data=data)
        club.consent["otto"] = False
        shown = self.call(club, "mia", "records.get", collection="c", id=r["id"])
        self.assertIsNone(shown["data"]["wer"])
        self.call(club, "mia", "records.put", collection="c", id=r["id"], owner={"type": "club"}, data=shown["data"])
        club.consent["otto"] = True
        self.assertEqual(self.call(club, "mia", "records.get", collection="c", id=r["id"])["data"], data)

    def test_blaettern(self):
        club = self.club(collections={"c": collection("club", ["viewers"], ["author"])})
        for i in range(5):
            self.put(club, "mia", {"type": "club"}, str(i))
        seen, cursor = [], {}
        while cursor is not None:
            page = self.call(club, "otto", "records.list", collection="c", limit=2, **cursor)
            seen += [r["data"]["titel"] for r in page["records"]]
            cursor = {"cursor": page["next_cursor"]} if page["next_cursor"] else None
        self.assertEqual(seen, list("43210"))

    def test_rechte_identitaet_und_ausgeloeste_fehler(self):
        club = self.club(optional_scopes=["groups:read"],
                         collections={"c": collection("club", ["viewers"], ["author"])})
        self.fails("missing_scope", club, "mia", "groups.list")
        club.change({"optional": ["groups:read"]})
        self.assertEqual(len(self.call(club, "mia", "groups.list")["groups"]), 2)
        self.fails("invalid_params", club, "mia", "records.list", collection="c", limit=500)
        self.fails("unknown_method", club, "mia", "gibt.es.nicht")
        self.fails("unavailable", club, "mia", "access.token")
        club.change({"fail": {"code": "timeout", "method": "records.put", "saved": True}})
        self.call(club, "mia", "records.list", collection="c")
        self.fails("timeout", club, "mia", "records.put", collection="c", owner={"type": "club"}, data={"titel": "a"})
        self.assertEqual(len(club.records), 1)
        nobody = self.club(identity="none")
        self.fails("identity_none", nobody, "mia", "identity.token")
        self.assertEqual(self.call(nobody, "mia", "access.token"), self.call(nobody, "otto", "access.token"))

    def test_seite_nur_fuer_eine_rolle(self):
        club = self.club(slots=[{"slot": "nav.more", "page": "start", "visible_to": ["kasse"]}])
        self.assertEqual([len(club.pages(p)) for p in ("ada", "mia", "otto")], [0, 1, 0])

    def test_benachrichtigen(self):
        club = self.club(scopes=["notify:member", "notify:roles"], roles=[{"id": "kasse", "label": {"de": "Kasse"}}],
                         notices=[{"id": "neu", "to": "role:kasse", "title": {"de": "Neu"}, "page": "start"},
                                  {"id": "ich", "to": "self", "title": {"de": "Fehlt noch"}}])
        self.assertEqual(self.call(club, "otto", "notify.send", notice="neu", target="b-1"), {})
        self.assertIn("Neu“ an Mia Beispiel", club.hint)
        self.call(club, "otto", "notify.send", notice="neu", target="b-1")
        self.assertIn("schon verschickt", club.hint)
        self.call(club, "mia", "notify.send", notice="neu")
        self.assertIn("niemanden außer dir", club.hint)
        self.fails("not_found", club, "mia", "notify.send", notice="fehlt")
        self.fails("rejected", club, "mia", "notify.send", "invalid_target", notice="ich", target="x")
        self.fails("invalid_params", club, "mia", "notify.send", notice="neu", text="Eigener Text")
        for i in range(4):
            self.call(club, "otto", "notify.send", notice="neu", target=f"c-{i}")
        self.fails("rate_limited", club, "otto", "notify.send", notice="ich")
        club.roles["mia"] = set()
        self.fails("rejected", club, "mia", "notify.send", "empty_role", notice="neu")
        club.m["scopes"] = ["notify:member"]
        self.fails("missing_scope", club, "mia", "notify.send", notice="neu")

    def test_dokumente(self):
        club = self.club(scopes=["documents:write"], roles=[{"id": "kasse", "label": {"de": "Kasse"}}],
                         documents=[{"id": "plan", "title": {"de": "Plan"}, "read": ["viewers"], "write": ["role:kasse"]}])
        plan = {"kind": "plan", "key": "2027"}
        self.fails("not_found", club, "otto", "documents.read", **plan)
        self.fails("forbidden", club, "otto", "documents.put", **plan, title="Plan", content={"sections": []})
        self.fails("invalid_params", club, "mia", "documents.put", **plan, title="Plan", content={"html": "<b>"})
        self.assertEqual(self.call(club, "mia", "documents.put", **plan, title="Plan", content={"sections": []})["state"],
                         "off")
        self.assertTrue(self.call(club, "otto", "documents.read", **plan)["data"].startswith(b"%PDF-"))
        self.fails("not_found", club, "mia", "documents.status", kind="fehlt", key="2027")

    def test_verantwortliche_nur_mit_zustimmung(self):
        club = self.club(scopes=["events:read", "members:read"])
        start = nachbau.datetime.now(nachbau.timezone.utc)
        wide = {"from": nachbau.iso(start - nachbau.timedelta(30)), "to": nachbau.iso(start + nachbau.timedelta(60))}
        self.assertNotIn("responsibles", self.call(club, "mia", "events.list", **wide)["occurrences"][0])
        self.fails("consent_required", club, "mia", "events.list", **wide, responsibles=True)
        club.consent["mia"] = True
        rows = self.call(club, "mia", "events.list", **wide, responsibles=True)["occurrences"]
        self.assertIsNone(result_problem(club.methods["events.list"]["result"], {"occurrences": rows, "next_cursor": None}))
        who = {r["person"] is None for e in rows for r in e["responsibles"]}
        self.assertEqual(who, {True, False})  # nur Mia hat zugestimmt

    def test_bedingungen_zu_alter_und_geschlecht(self):
        year = datetime.now().year
        club = self.club(scopes=["members:checks"], checks=[
            {"id": "frauen", "label": {"de": "Frauen"}, "gender": "w"},
            {"id": "masters", "label": {"de": "Masters"}, "min_age": 40}])
        ids = [club.subject(p) for p in ("ada", "mia", "otto")]
        club.consent.update(ada=True, mia=True)
        r = self.call(club, "mia", "members.check", people=ids, year=year)
        self.assertEqual([(x["fits"], x["fails"]) for x in r["people"]],
                         [(["frauen", "masters"], []), (["frauen"], ["masters"]), ([], [])])  # Otto fehlt die Zustimmung
        self.assertIsNone(result_problem(club.methods["members.check"]["result"], r))
        self.fails("rejected", club, "mia", "members.check", "invalid_query", people=ids, year=year + 2)
        self.fails("invalid_params", club, "mia", "members.check", people=["x"], year=year)
        self.fails("invalid_params", club, "mia", "members.check", people=ids * 100, year=year)

    def test_antworten_passen_zum_protokoll(self):
        club = self.club(scopes=["events:read", "members:read", "groups:read"],
                         collections={"c": collection("club", ["viewers"], ["author"])})
        club.consent["mia"] = True
        r = self.put(club, "mia", {"type": "club"})
        start = nachbau.datetime.now(nachbau.timezone.utc)
        wide = {"from": nachbau.iso(start - nachbau.timedelta(30)), "to": nachbau.iso(start + nachbau.timedelta(60))}
        for name, params in {"records.list": {"collection": "c"}, "records.get": {"collection": "c", "id": r["id"]},
                             "events.list": wide, "members.search": {"query": "beispiel"}, "groups.list": {},
                             "identity.token": {}}.items():
            result = self.call(club, "mia", name, **params)
            self.assertIsNone(result_problem(club.methods[name]["result"], result), name)
            self.assertTrue(result)


def result_problem(schema, value):
    """Wie `param_problem`, nur ohne unbekannte Felder zu melden"""
    if schema.get("type") == "array":
        return next(filter(None, (result_problem(schema["items"], x) for x in value)), None)
    if schema.get("type") == "object" and "properties" in schema and isinstance(value, dict):
        if missing := set(schema["required"]) - set(value):
            return missing
        return next(filter(None, (result_problem(schema["properties"][k], v) for k, v in value.items())), None)
    return nachbau.param_problem(schema, value)


class Http(unittest.TestCase):
    def test_nur_eigene_seite_und_nur_dateien_des_pakets(self):
        club_test = Verein()
        club = club_test.club()
        self.addCleanup(club_test.doCleanups)
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        (Path(outside.name) / "fremd.txt").write_text("geheim", encoding="utf-8")
        os.symlink(Path(outside.name) / "fremd.txt", club.folder / "datei.txt")
        os.symlink(outside.name, club.folder / "ordner")
        os.symlink(club.folder / ".geheim", club.folder / "innen.txt")
        server = nachbau.serve(club.folder, 0, tool)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.assertEqual(server.server_address[0], "127.0.0.1")
        base = f"http://127.0.0.1:{server.server_address[1]}"

        def status(path, data=None, **headers):
            request = urllib.request.Request(base + path, data, {k.replace("_", "-"): v for k, v in headers.items()})
            try:
                with urllib.request.urlopen(request, timeout=5) as r:
                    return r.status, r.headers
            except urllib.error.HTTPError as e:
                e.close()
                return e.code, e.headers

        self.assertEqual(status("/")[0], 200)
        code, headers = status("/plugins/probe/1.0.0/index.html")
        self.assertEqual(code, 200)
        self.assertTrue(headers["Content-Security-Policy"].startswith("sandbox allow-scripts "))
        for path in ("/plugins/probe/1.0.0/.geheim", "/plugins/probe/1.0.0/../../../etc/hosts",
                     "/plugins/probe/2.0.0/index.html", "/plugins/probe/1.0.0/%2e%2e/index.html",
                     "/plugins/probe/1.0.0//index.html",
                     "/plugins/probe/1.0.0/datei.txt", "/plugins/probe/1.0.0/ordner/fremd.txt",
                     "/plugins/probe/1.0.0/innen.txt"):
            code, headers = status(path)
            self.assertEqual(code, 404, path)
            self.assertIn("sandbox", headers["Content-Security-Policy"])
        self.assertEqual(status("/plugins/probe/1.0.0/index.html", Sec_Fetch_Dest="document")[0], 404)
        for path in ("/", "/_nachbau/stand", "/plugins/probe/1.0.0/index.html"):
            self.assertEqual(status(path, Host="fremd.example.org")[0], 421)
        self.assertEqual(status("/_nachbau/stand", b"{}", Origin=base, Host="fremd.example.org")[0], 403)
        self.assertEqual(status("/_nachbau/stand", Sec_Fetch_Site="cross-site")[0], 403)
        for origin in ("null", "https://fremd.example.org"):
            self.assertEqual(status("/_nachbau/stand", b"{}", Origin=origin)[0], 403)
        self.assertEqual(status("/_nachbau/stand", b"{}", Origin=base)[0], 200)
        self.assertEqual(status("/_nachbau/stand", b"kaputt", Origin=base)[0], 400)


class Abbruch(unittest.TestCase):
    def test_abgebrochene_verbindung_ist_still(self):
        club_test = Verein()
        club = club_test.club()
        self.addCleanup(club_test.doCleanups)
        (club.folder / "gross.js").write_text("x" * 5_000_000, encoding="utf-8")
        server = nachbau.serve(club.folder, 0, tool)
        failed = []
        server.handle_error = lambda *_: failed.append(sys.exc_info()[1])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        port = server.server_address[1]
        for _ in range(5):
            s = socket.create_connection(("127.0.0.1", port))
            s.sendall(f"GET /plugins/probe/1.0.0/gross.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode())
            s.recv(100)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))  # RST wie beim Neuladen
            s.close()
        time.sleep(0.5)
        server.shutdown()
        server.server_close()
        self.assertEqual(failed, [])


if __name__ == "__main__":
    unittest.main()
