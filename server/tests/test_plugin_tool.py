"""`scripts/plugin.py`: Was es packt, nimmt der Server an, und seine Grenzen sind dieselben. Statt `docker run` läuft
der Prüfer des Werkzeugs hier in einem eigenen Python-Prozess. Ohne Datenbank:
`pytest --noconftest tests/test_plugin_tool.py`."""

import importlib.util
import io
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from clubforge.plugins import package
from clubforge.plugins.manifest import FILENAME, MAX_BYTES, parse_manifest

HERE = Path(__file__).resolve().parent
# im Test-Container unter /app/scripts eingehängt, im Repo eine Ebene höher
TOOL = next(p for p in (HERE.parent / "scripts/plugin.py", HERE.parents[1] / "scripts/plugin.py") if p.is_file())
spec = importlib.util.spec_from_file_location("plugin_tool", TOOL)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

MANIFEST = {"manifest": 1, "id": "beispiel", "version": "1.0.0", "min_clubforge": "0.9.0", "name": {"de": "Beispiel"},
            "description": {"de": "Zeigt eine Seite"}, "publisher": {"name": "Beispielverein"},
            "pages": [{"id": "start", "title": {"de": "Start"}, "kind": "app", "path": "index.html"}]}


@pytest.fixture(autouse=True)
def without_docker(monkeypatch, tmp_path):
    real = subprocess.run

    def run(cmd, **kw):
        if cmd[:2] == ["docker", "image"]:
            return subprocess.CompletedProcess(cmd, 0, "", "")
        assert cmd[:2] == ["docker", "run"] and "--pull=never" in cmd and "--network=none" in cmd
        return real([sys.executable, *cmd[cmd.index("-c"):]], cwd=HERE.parent, **kw)

    monkeypatch.setattr(tool.subprocess, "run", run)
    monkeypatch.chdir(tmp_path)


def folder(root: Path, manifest: dict | None = None, **files: bytes) -> Path:
    root.mkdir()
    (root / FILENAME).write_text(json.dumps(MANIFEST | (manifest or {}), ensure_ascii=False), encoding="utf-8")
    for name, content in ({"index.html": b"<!doctype html><title>x</title>"} | files).items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return root


def test_grenzen_wie_im_server():
    assert (tool.MAX_ZIP, tool.MAX_UNPACKED, tool.MAX_FILES, tool.MAX_PATH, tool.MAX_MANIFEST, tool.FILENAME) == (
        package.MAX_ZIP, package.MAX_UNPACKED, package.MAX_FILES, package.MAX_PATH, MAX_BYTES, FILENAME)
    assert tool.KNOWN_TYPES == set(package.MIME)


def test_packt_was_der_server_annimmt(tmp_path, capsys):
    src = folder(tmp_path / "a", **{"js/app.js": b"1", ".DS_Store": b"x", "__MACOSX/._index.html": b"x",
                                    "alt.zip": b"PK", "js/.versteckt": b"x"})
    assert tool.main(["pack", str(src)]) == 0
    source, files = package.read_zip((tmp_path / "beispiel-1.0.0.zip").read_bytes())
    assert parse_manifest(source).id == "beispiel" and set(files) == {"index.html", "js/app.js"}
    out = capsys.readouterr().out
    assert "Nicht im Paket: .DS_Store, __MACOSX, alt.zip, js/.versteckt" in out
    assert tool.main(["check", "beispiel-1.0.0.zip"]) == tool.main(["check", str(src)]) == 0


def test_gleicher_inhalt_gleiche_bytes(tmp_path):
    a = folder(tmp_path / "a", **{"b.js": b"b", "c/d.css": b"d"})
    b = folder(tmp_path / "b", **{"c/d.css": b"d", "b.js": b"b"})
    os.utime(b / "b.js", (1, 1))
    (b / "b.js").chmod(0o755)
    assert tool.main(["pack", str(a), "-o", "a.zip"]) == tool.main(["pack", str(b), "-o", "b.zip"]) == 0
    assert Path("a.zip").read_bytes() == Path("b.zip").read_bytes()


def test_ausgabe_im_ordner_kommt_nicht_ins_paket(tmp_path):
    src = folder(tmp_path / "a")
    for _ in range(2):
        assert tool.main(["pack", str(src), "-o", str(src / "fertig.bin")]) == 0
    assert set(package.read_zip((src / "fertig.bin").read_bytes())[1]) == {"index.html"}


@pytest.mark.parametrize(("files", "manifest", "part"), [
    ({"grüße.js": b"x"}, {}, "grüße.js"),
    ({}, {"id": "Gross"}, "/id"),
    ({}, {"version": "1.0"}, "/version"),
    ({}, {"pages": [{"id": "start", "title": {"de": "S"}, "kind": "app", "path": "fehlt.html"}]}, "/pages/0/path"),
    ({}, {"scopes": ["gibt:es:nicht"]}, "/scopes/0"),  # nur der echte Prüfer weiß das
    ({}, {"unbekannt": 1}, "/unbekannt"),
])
def test_fehler_nennen_die_stelle(tmp_path, capsys, files, manifest, part):
    assert tool.main(["pack", str(folder(tmp_path / "a", manifest, **files))]) == 1
    assert part in capsys.readouterr().err
    assert not list(tmp_path.glob("*.zip"))


def test_symlink_wird_abgewiesen(tmp_path, capsys):
    src = folder(tmp_path / "a")
    (src / "fremd.js").symlink_to("/etc/hosts")
    assert tool.main(["check", str(src)]) == 1
    assert "fremd.js" in capsys.readouterr().err


def test_zip_mit_ordner_oder_beiwerk(tmp_path, capsys):
    for name, part in (("beispiel/" + FILENAME, "ganz oben"), ("__MACOSX/._x", "pack")):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr(name, json.dumps(MANIFEST))
        Path("x.zip").write_bytes(buf.getvalue())
        assert tool.main(["check", "x.zip"]) == 1
        assert part in capsys.readouterr().err


@pytest.mark.parametrize("raw", [b"{", b"\xff", b"[]", b"PK kaputt", b"[" * 200_000])
def test_unlesbares(raw, capsys):
    Path("x").write_bytes(raw)
    assert tool.main(["check", "x"]) == 1
    assert capsys.readouterr().err.startswith("Fehler: ")


@pytest.mark.parametrize("secret", [
    b"cfi_" + b"a1B2" * 10, b"cfk_" + b"a1B2" * 10, b"whsec_" + b"a1B2" * 10, ("cfi_" + "a1B2" * 10).encode("utf-16"),
    b"-----BEGIN " + b"PRIVATE KEY-----\n" + b"a1B2" * 10, b"-----BEGIN " + b"RSA PRIVATE KEY-----\\n" + b"a1B2" * 10])
def test_geheimnis_wird_nicht_gepackt(tmp_path, capsys, secret):
    src = folder(tmp_path / "a", **{"js/app.js": b"const x = '" + secret + b"'"})
    for command in ("pack", "check"):
        assert tool.main([command, str(src), "--quick"]) == 1
        err = capsys.readouterr().err
        assert "js/app.js: enthält" in err and "a1B2" not in err
    assert not list(tmp_path.glob("*.zip"))


def test_platzhalter_werden_gepackt_und_alle_dateien_genannt(tmp_path, capsys):
    text = "cfi_… cfk_... whsec_… cfi_DEIN_TOKEN '-----BEGIN PRIVATE KEY-----'"
    src = folder(tmp_path / "a", **{"js/app.js": text.encode(), "notiz.txt": b"x"})
    assert tool.main(["pack", str(src), "--quick"]) == 0
    out = capsys.readouterr().out
    assert all(f"\n  {n}\n" in out for n in (FILENAME, "index.html", "js/app.js", "notiz.txt"))


def test_hinweise(tmp_path, capsys):
    html = (b'<script>alert(1)</script><p onclick="x()"><script src="https://cdn.example.org/a.js"></script>'
            b'<script type="module" src="app.js"></script><!-- <script>egal</script> -->')
    assert tool.main(["check", "--quick", str(folder(tmp_path / "a", **{"index.html": html, "notiz.py": b""}))]) == 0
    out = [z for z in capsys.readouterr().out.splitlines() if z.startswith("Hinweis: ")]
    assert len(out) == 4 and "cdn.example.org" in "".join(out) and "notiz.py" in "".join(out)


def test_ohne_volle_pruefung_kein_erfolg(tmp_path, monkeypatch, capsys):
    src = str(folder(tmp_path / "a"))

    def missing(*_, **__):
        raise FileNotFoundError

    monkeypatch.setattr(tool.subprocess, "run", missing)
    assert tool.main(["pack", src]) == 3
    assert "--quick" in capsys.readouterr().err and not list(tmp_path.glob("*.zip"))
    assert tool.main(["pack", src, "--quick"]) == 0
    monkeypatch.setattr(tool.subprocess, "run", lambda cmd, **_: subprocess.CompletedProcess(
        cmd, 1, "", "Error response from daemon: No such image: x"))
    assert tool.main(["check", src]) == 3
    monkeypatch.setattr(tool.subprocess, "run", lambda cmd, **_: subprocess.CompletedProcess(
        cmd, 0, b'{"missing": "clubforge.plugins"}', b""))
    assert tool.main(["check", src]) == 3
    assert "fehlt der Prüfer" in capsys.readouterr().err


def test_image_je_nach_ablageort(tmp_path, monkeypatch, capsys):
    """Neben dem Code das Image des Entwicklungs-Stacks, im öffentlichen Repo das veröffentlichte zur Version"""
    monkeypatch.delenv("CF_IMAGE", raising=False)
    monkeypatch.setattr(tool, "REPO", tmp_path)
    assert tool.default_image() == "clubforgeapp/clubforge:latest"
    (tmp_path / "VERSION").write_text("1.2.3\n")
    monkeypatch.setattr(tool.subprocess, "run", lambda cmd, **_: subprocess.CompletedProcess(
        cmd, 1, "", "Error response from daemon: No such image: x"))
    assert tool.main(["check", str(folder(tmp_path / "a"))]) == 3
    assert "docker pull clubforgeapp/clubforge:1.2.3" in capsys.readouterr().err
    code = tmp_path / "server/clubforge/plugins"
    code.mkdir(parents=True)
    (code / "package.py").touch()
    assert tool.default_image() == "clubforge:dev"


def test_falscher_aufruf():
    assert tool.main(["check", "gibt-es-nicht"]) == 2
    with pytest.raises(SystemExit) as e:
        tool.main(["packen"])
    assert e.value.code == 2
