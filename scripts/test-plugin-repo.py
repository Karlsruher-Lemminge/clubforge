#!/usr/bin/env python3
"""Prüft scripts/plugin-repo.py: Der committete Stand ergibt ein sauberes öffentliches Repo, und die Prüfung findet, was
nicht hinausdarf. Nur Standardbibliothek und Git, kein Docker."""

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("plugin_repo", HERE / "plugin-repo.py")
repo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repo)


def run(*args, cwd=None):
    return subprocess.run([sys.executable, *map(str, args)], capture_output=True, text=True, cwd=cwd)


class Prüfung(unittest.TestCase):
    def test_findet(self):
        cases = {
            "Verweis auf Privates": ["siehe server/clubforge/auth.py", "[x](../adr/0004.md) in docs/adr/0004", "ADR 0004",
                                     "Image clubforge:dev", "SPEC-v2 § 3"],
            "fremde Adresse": ["https://verein.example.com/x", "http://10.0.0.1:8080", "https://example.org.evil.net"],
            "fremder Host": ["ssh app.beispielverein.de", "nas.local", "verein.at", "Auf turnen.ch.", "tsv.club",
                             "//cdn.beispielverein.de/x", "x/app.beispielverein.de"],
            "Mailadresse": ["mia@beispielverein.example", "a%40beispielverein.example"],
            "IP-Adresse": ["Host 192.168.1.20", "Er hat 192.168.1.20.", "http://[2a01:4f8::1]/", "fe80::1c2:3 ist"],
            "Zugang": ["cfi_" + "a1B2" * 8, "whsec_" + "a1B2" * 8, "ghp_" + "a1B2" * 9, "glpat-" + "a1B2" * 5,
                       "AIza" + "a1B2" * 9],
            "JWT": ["Bearer eyJhbGciOiJFZERTQSJ9.e30.x"],
            "privater Schlüssel": ["-----BEGIN " + "PRIVATE KEY-----"],
            "langer Schlüssel": ["CF_SECRET_KEY=" + "0f" * 32, "key: " + "aB3" * 15, "0f" * 16, "x=" + "aB3/" * 9 + "="],
            "Name": ['"display_name": "Erika Musterfrau"', '"name": "Erika Musterfrau"', "author='Erika von Muster'",
                     '"publisher": { "name": "Turnverein" }'],
            "Zugang in Adresse": ["https://user:geheim@verein.example.org/", "postgres://cf:geheim@localhost/cf"],
            "Passwort oder Schlüssel": ["CF_DB_PASSWORD=geheim", "SMTP_PASS='geheim'", '"password": "geheim"',
                                        "Passwort: geheim7!"],
            "Telefonnummer": ["Ruf +49 721 1234567 an", "Tel. 0721/123456", "01711234567", "(0721) 12 34 56"],
            "Ordner eines Rechners": ["/Users/mia/plugin", "in /srv/verein", r"C:\Users\mia", "~/.ssh/config"],
            "verbotenes Wort": ["Gruß von Quellwasser", "Quell%77asser", "Der TV lädt ein", "tv_plan"],
        }
        for what, lines in cases.items():
            for line in lines:
                with self.subTest(line):
                    got = repo.leaks({"a.md": f"gut\n{line}\n"}, {"quellwasser", "tv"})
                    self.assertTrue(any(f"a.md:2: {what}" in x for x in got), got)

    def test_dateiname(self):
        for name in ("docs/quellwasser.md", "fotos/192.168.1.20.txt", "docs/app.beispielverein.de"):
            with self.subTest(name):
                self.assertTrue(any(x.startswith(f"{name}:0: ") for x in repo.leaks({name: ""}, {"quellwasser"})))

    def test_laesst_durch(self):
        text = """https://verein.example.org/api vorstand@example.org http://127.0.0.1:8080 cfi_… whsec_…
            01990000-0000-7000-8000-00000000000a "display_name": "Otto Beispiel" bridge.call('records.list')
            X-Clubforge-Signature: t=1798199050,v1=""" + "0f" * 32 + """
            CLUBFORGE_TOKEN=cfi_… CLUBFORGE_SECRET=whsec_... CF_KEY=<schlüssel> 2001:db8::1 a[::2] 12:30:45 owner.id
            "publisher": { "name": "Beispielverein" }, "name": "Hallenplan" ~/mein-plugin 1.0.0 2027-10-15 ntv"""
        self.assertEqual(repo.leaks({"a.md": text}, {"quellwasser", "tv"}), [])


class Lauf(unittest.TestCase):
    def test_stand_ist_sauber_und_laeuft_ohne_den_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "repo"
            for _ in range(2):  # der zweite Lauf ersetzt den ersten
                r = run(HERE / "plugin-repo.py", "--no-words", out)
                self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            for path in ("vorlagen/web-app", "vorlagen/formular", "vorlagen/dienst/paket", "beispiele/rechnungspruefung/plugin"):
                r = run("scripts/plugin.py", "pack", f"plugins/{path}", "--quick", "-o", Path(tmp) / "x.zip",
                        cwd=out)
                self.assertEqual(r.returncode, 0, r.stderr)
            env = {**os.environ, "CF_IMAGE": ""}
            r = subprocess.run([sys.executable, "scripts/plugin.py", "check", "--help"], capture_output=True, text=True,
                               cwd=out, env=env)
            self.assertEqual(r.returncode, 0, r.stderr)

    def test_ohne_wortliste_bricht_ab(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp) / "leer"
            empty.touch()
            for value in ("", str(empty), str(Path(tmp) / "fehlt")):
                r = subprocess.run([sys.executable, str(HERE / "plugin-repo.py"), str(Path(tmp) / "repo")],
                                   capture_output=True, text=True, env={**os.environ, "CF_PRIVATE_WORDS": value})
                self.assertEqual(r.returncode, 2)
                self.assertIn("CF_PRIVATE_WORDS", r.stderr)
            self.assertFalse((Path(tmp) / "repo").exists())

    def test_loescht_keinen_fremden_ordner(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "wichtig.txt").write_text("bleibt")
            self.assertNotEqual(run(HERE / "plugin-repo.py", "--no-words", tmp).returncode, 0)
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["wichtig.txt"])


if __name__ == "__main__":
    unittest.main()
