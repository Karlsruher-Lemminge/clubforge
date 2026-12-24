"""Web-Paket lesen (plugins/package.py). Jede Schutzregel mit einem Archiv, das nur sie verletzt; `good()` ist dasselbe
Archiv ohne den Fehler. Ohne Datenbank: `pytest --noconftest tests/test_plugin_package.py`."""

import io
import json
import re
import stat
import struct
import time
import tracemalloc
import zipfile
import zlib
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from clubforge.plugins import package
from clubforge.plugins.manifest import FILENAME, MAX_BYTES, ManifestError, parse_manifest
from clubforge.plugins.package import PackageError, check_pages, read_zip

MANIFEST = b'{"manifest": 1}'


def entry(name: bytes, data: bytes = b"x", *, method: int = 8, flags: int = 0, mode: int = stat.S_IFREG | 0o644,
          **lie) -> dict:
    """Eintrag für `pack`. `lie` überschreibt einzelne Angaben: `size`, `packed`, `crc`, `offset` nur im Verzeichnis,
    `local_…` nur vor den Daten, `body` die gepackten Daten."""
    z = zlib.compressobj(9, zlib.DEFLATED, -15)
    body = lie.pop("body", None) or (z.compress(data) + z.flush() if method == 8 else data)
    return {"name": name, "body": body, "method": method, "flags": flags, "mode": mode, "crc": zlib.crc32(data),
            "size": len(data), "packed": len(body), **lie}


def pack(*entries: dict, manifest: bool = True, tail: bytes = b"", **end) -> bytes:
    out, central = b"", b""
    for e in ([entry(FILENAME.encode(), MANIFEST)] if manifest else []) + list(entries):
        at = e.get("offset", len(out))
        crc, packed, size = (e.get(f"local_{k}", e[k]) for k in ("crc", "packed", "size"))
        name = e.get("local_name", e["name"])
        if "offset" not in e:
            out += struct.pack("<4sHHHHHLLLHH", b"PK\x03\x04", 20, e["flags"], e["method"], 0, 0, crc, packed, size,
                               len(name), 0) + name + e["body"]
        central += struct.pack("<4sHHHHHHLLLHHHHHLL", b"PK\x01\x02", 0x0314, 20, e["flags"], e["method"], 0, 0,
                               e["crc"], e["packed"], e["size"], len(e["name"]), 0, 0, 0, 0, e["mode"] << 16,
                               at) + e["name"]
    n = len(entries) + manifest
    return (out + central + struct.pack("<4sHHHHLLH", b"PK\x05\x06", 0, 0, n, end.get("total", n),
                                        len(central), end.get("start", len(out)), len(tail)) + tail)


def refused(raw: bytes) -> str:
    with pytest.raises(PackageError) as e:
        read_zip(raw)
    return e.value.issues[0].message


def test_paket_kommt_unveraendert_an():
    files = {"index.html": b"<!doctype html>", "js/app.js": b"1" * 5000, "leer.txt": b"", "a_b/c-1.0.css": b"p{}"}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(FILENAME, MANIFEST)
        z.mkdir("js")
        for n, c in files.items():
            z.writestr(n, c)
    assert read_zip(buf.getvalue()) == (MANIFEST, files)
    assert read_zip(pack(entry(b"a.js", b"abc", method=0))) == (MANIFEST, {"a.js": b"abc"})


def test_groessen_erst_nach_den_daten():
    """So schreiben Programme, die in einen Datenstrom packen."""
    class Stream(io.BytesIO):
        def seekable(self):
            return False

        def tell(self):
            raise OSError

        def seek(self, *_):
            raise OSError

    buf = Stream()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(FILENAME, MANIFEST)
        z.writestr("index.html", b"hallo")
    assert read_zip(buf.getvalue()) == (MANIFEST, {"index.html": b"hallo"})


@pytest.mark.parametrize("name", [
    b"../a.js", b"a/../../b.js", b"a/..", b"/etc/passwd", b"a//b.js", b"./a.js", b"a/./b.js", b".env", b"a/.git/x",
    b"a\\b.js", b"..\\a.js", b"C:/a.js", b"a b.js", b"%2e%2e/a.js", b"a%2fb.js", "ä.js".encode(), b"a.js\0.png",
    b"a\n.js", b"", b"x" * 201, b"/", b"__MACOSX/._a.js", b"a?b", b"a#b", b"<b>.js"])
def test_pfade_ausserhalb_des_erlaubten(name):
    refused(pack(entry(name)))


def test_gefaehrlicher_name_steht_nicht_in_der_meldung():
    with pytest.raises(PackageError) as e:
        read_zip(pack(entry("a‮gpj.js".encode())))
    assert e.value.issues[0].path == ""


@pytest.mark.parametrize("kind", [stat.S_IFLNK, stat.S_IFIFO, stat.S_IFCHR, stat.S_IFBLK, stat.S_IFSOCK, stat.S_IFDIR])
def test_verweise_und_sonderdateien(kind):
    assert "Verweise" in refused(pack(entry(b"a.js", b"/etc/passwd", mode=kind | 0o777)))
    assert "a.js" in read_zip(pack(entry(b"a.js", b"/etc/passwd")))[1]


def test_ordner_mit_inhalt_oder_als_verweis():
    refused(pack(entry(b"a/", b"x", mode=stat.S_IFDIR | 0o755)))
    refused(pack(entry(b"a/", b"", mode=stat.S_IFLNK | 0o755)))
    assert read_zip(pack(entry(b"a/", b"", mode=stat.S_IFDIR | 0o755)))[1] == {}


@pytest.mark.parametrize("other", [b"a.js", b"a.js/"])
def test_doppelte_namen(other):
    assert "mehrfach" in refused(pack(entry(b"a.js", b"1"), entry(other, b"", mode=0)))


def test_doppeltes_manifest():
    assert "mehrfach" in refused(pack(entry(FILENAME.encode(), b"{}")))


def test_manifest_fehlt_oder_liegt_im_ordner():
    assert "fehlt" in refused(pack(entry(b"a.js"), manifest=False))
    assert "fehlt" in refused(pack(entry(b"plugin/" + FILENAME.encode(), MANIFEST), manifest=False))


def test_manifest_zu_gross():
    assert "Manifest" in refused(pack(entry(FILENAME.encode(), b" " * (MAX_BYTES + 1)), manifest=False))


@pytest.mark.parametrize("lie", [
    {"size": 5}, {"local_size": 5}, {"size": 5, "local_size": 5},  # kleiner als wirklich
    {"size": 5000, "local_size": 5000}, {"packed": 3, "local_packed": 3}, {"local_packed": 3},
    {"crc": 1, "local_crc": 1}, {"local_crc": 1}, {"local_name": b"b.js"},
    # Prüfsumme passend zum abgeschnittenen Inhalt: So ließe sich die Prüfung beim Lesen austricksen
    {"size": 5, "local_size": 5, "crc": zlib.crc32(b"y" * 5), "local_crc": zlib.crc32(b"y" * 5)}])
@pytest.mark.parametrize("method", [0, 8])
def test_falsche_angaben(lie, method):
    assert "widersprechen" in refused(pack(entry(b"a.js", b"y" * 1000, method=method, **lie)))
    assert read_zip(pack(entry(b"a.js", b"y" * 1000, method=method)))[1]["a.js"] == b"y" * 1000


def test_daten_hinter_dem_ende_des_stroms():
    z = zlib.compressobj(9, zlib.DEFLATED, -15)
    refused(pack(entry(b"a.js", b"abc", body=z.compress(b"abc") + z.flush() + b"mehr")))


def test_ueberschneidung():
    first = entry(b"a.js", b"abc")
    offset = len(pack()) - 22 - 46 - len(FILENAME)
    assert "widersprechen" in refused(pack(first, entry(b"a.js"[:3] + b"x", b"abc", offset=offset)))
    assert "widersprechen" in refused(pack(first, entry(b"b.js", b"abc", offset=10 ** 9)))


def test_bombe_wird_nur_bis_zur_grenze_entpackt():
    """Das Verzeichnis lügt über die Größe; gemessen wird, was der Leser wirklich belegt."""
    bomb = zlib.compressobj(9, zlib.DEFLATED, -15)
    body = b"".join(bomb.compress(b"\0" * 1_000_000) for _ in range(300)) + bomb.flush()
    raw = pack(entry(b"a.js", b"xxxxx", body=body))
    assert len(raw) < 400_000
    tracemalloc.start()
    t = time.monotonic()
    message = refused(raw)
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert "10 MB" in message and time.monotonic() - t < 5 and peak < 40_000_000, peak


def test_summe_der_groessen():
    part = b"\0" * 1024 * 1024
    ten = [entry(b"%d.bin" % i, part) for i in range(9)]
    assert len(read_zip(pack(*ten, entry(b"r.bin", b"\0" * (1024 * 1024 - len(MANIFEST)))))[1]) == 10
    assert "10 MB" in refused(pack(*ten, entry(b"r.bin", b"\0" * (1024 * 1024 - len(MANIFEST) + 1))))
    # Verzeichnis nennt überall ein Byte: Der Leser zählt selbst mit
    assert refused(pack(*[entry(b"%d.bin" % i, part, size=1, local_size=1) for i in range(12)]))


def test_zu_viele_dateien():
    few = [entry(b"%d.js" % i) for i in range(500)]
    assert "viele" in refused(pack(*few))  # mit dem Manifest 501
    assert len(read_zip(pack(*few[1:]))[1]) == 499
    assert "viele" in refused(pack(*[entry(b"%d/" % i, b"", mode=0) for i in range(1001)]))


def test_archiv_zu_gross(monkeypatch):
    raw = pack(entry(b"a.js"))
    monkeypatch.setattr(package, "MAX_ZIP", len(raw) - 1)
    assert "zu groß" in refused(raw)


@pytest.mark.parametrize("raw", [
    b"", b"PK", MANIFEST, pack()[:-1], pack() + b"x", b"x" + pack(), pack(tail=b"Kommentar"), pack(start=0),
    pack(total=2), pack() + pack(), b"PK\x05\x06" + b"\xff" * 18])
def test_kein_eindeutiges_archiv(raw):
    """Zwei Leser sähen sonst verschiedene Inhalte, etwa bei zwei aneinandergehängten Archiven."""
    refused(raw)


@pytest.mark.parametrize("change", [{"flags": 1}, {"method": 12}, {"method": 99}])
def test_verschluesselt_oder_anders_gepackt(change):
    assert "Verschlüsselte" in refused(pack({**entry(b"a.js"), **change}))


@settings(max_examples=300, deadline=None)
@given(st.data())
def test_beliebige_schaeden_sind_ein_paketfehler(data):
    raw = bytearray(pack(entry(b"index.html", b"hallo" * 20), entry(b"js/a.js", b"1", method=0)))
    for _ in range(data.draw(st.integers(1, 4))):
        raw[data.draw(st.integers(0, len(raw) - 1))] = data.draw(st.integers(0, 255))
    try:
        manifest, files = read_zip(bytes(raw))
    except PackageError as e:
        assert e.issues and all(re.fullmatch(r"[A-Za-z0-9._/-]*", i.path) for i in e.issues)
    else:
        assert all(".." not in f.split("/") for f in files) and sum(map(len, files.values())) <= 200


def test_paketfehler_ist_ein_manifestfehler():
    with pytest.raises(ManifestError):
        read_zip(b"kein ZIP")


def test_seite_ohne_datei():
    raw = (Path(__file__).parent / "plugin_manifests" / "auslagen.json").read_bytes()
    m = parse_manifest(raw)
    pages = {p.path: b"" for p in m.pages if p.kind == "app"}
    assert pages
    check_pages(m, pages)
    with pytest.raises(PackageError) as e:
        check_pages(m, {})
    index = next(i for i, p in enumerate(json.loads(raw)["pages"]) if p["kind"] == "app")
    assert e.value.issues[0].path == f"/pages/{index}/path"


@pytest.mark.parametrize(("path", "mime"), [
    ("a.js", "text/javascript; charset=utf-8"), ("a.MJS", "text/javascript; charset=utf-8"),
    ("index.html", "text/html; charset=utf-8"), ("x/y.svg", "image/svg+xml"), ("a.exe", "application/octet-stream"),
    ("html", "application/octet-stream"), ("a.js.bak", "application/octet-stream")])
def test_typ_aus_fester_tabelle(path, mime):
    assert package.mime(path) == mime
