#!/usr/bin/env python3
"""Prüft scripts/public-check.py: Der committete Stand ist sauber, und die Prüfung findet, was nicht hinausdarf. Dazu
scripts/export-oeffentlich.sh. Nur Standardbibliothek und Git, kein Docker."""

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("public_check", HERE / "public-check.py")
repo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repo)


def run(*args, cwd=None):
    return subprocess.run([sys.executable, *map(str, args)], capture_output=True, text=True, cwd=cwd)


class Prüfung(unittest.TestCase):
    def test_findet(self):
        cases = {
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
                    got = repo.leaks({"a.md": f"gut\n{line}\n"}, {"quellwasser", "tv"}, ("",))
                    self.assertTrue(any(f"a.md:2: {what}" in x for x in got), got)

    def test_dateiname(self):
        for name in ("docs/quellwasser.md", "fotos/192.168.1.20.txt", "docs/app.beispielverein.de"):
            with self.subTest(name):
                self.assertTrue(any(x.startswith(f"{name}:0: ") for x in repo.leaks({name: ""}, {"quellwasser"}, ("",))))

    def test_laesst_durch(self):
        text = """https://verein.example.org/api vorstand@example.org http://127.0.0.1:8080 cfi_… whsec_…
            01990000-0000-7000-8000-00000000000a "display_name": "Otto Beispiel" bridge.call('records.list')
            X-Clubforge-Signature: t=1798199050,v1=""" + "0f" * 32 + """
            CLUBFORGE_TOKEN=cfi_… CLUBFORGE_SECRET=whsec_... CF_KEY=<schlüssel> 2001:db8::1 a[::2] 12:30:45 owner.id
            "publisher": { "name": "Beispielverein" }, "name": "Hallenplan" ~/mein-plugin 1.0.0 2027-10-15 ntv"""
        self.assertEqual(repo.leaks({"a.md": text}, {"quellwasser", "tv"}, ("",)), [])


    def test_alle_dateien(self):
        """Außerhalb der Plugin-Doku zählen Wörter, Ordner, Mailadressen und Zugänge, fremde Hosts nicht"""
        for line in ("Gruß von Quellwasser", "in /Users/mia/x", "liegt in ~/git/intern", "a@beispielverein.de",
                     "ghp_" + "a1B2" * 9):
            with self.subTest(line):
                self.assertEqual(len(repo.leaks({"server/x.py": line}, {"quellwasser"})), 1)
        # Der Name der Organisation ist öffentlich, die Adresse des Vereins nicht
        for host in ("app.karlsruher-lemminge.de", "login.karlsruher-lemminge.de/x"):
            self.assertEqual(len(repo.leaks({"server/x.py": host}, {"lemminge.de"})), 1)
        text = "höchstens 1.000.000.000 https://fonts.googleapis.com pnpm@10.18.0 mia@mein-verein.example /srv/verein karlsruher-lemminge/clubforge karlsruher-lemminge.github.io"
        self.assertEqual(repo.leaks({"server/x.py": text}, {"lemminge", "karlsruhe"}), [])

    def test_binaerdatei(self):
        self.assertEqual(len(repo.binary_words({"logo.png": b"\x89PNG\xff Quellwasser"}, {"quellwasser"})), 1)
        self.assertEqual(repo.binary_words({"logo.png": b"\x89PNG\xff tv"}, {"tv"}), [])


class Lauf(unittest.TestCase):
    def test_stand_ist_sauber(self):
        r = run(HERE / "public-check.py", "--no-words")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)

    def test_ohne_wortliste_bricht_ab(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp) / "leer"
            empty.touch()
            for value in ("", str(empty), str(Path(tmp) / "fehlt")):
                r = subprocess.run([sys.executable, str(HERE / "public-check.py")], capture_output=True, text=True,
                                   env={**os.environ, "CF_PRIVATE_WORDS": value})
                self.assertEqual(r.returncode, 2)
                self.assertIn("CF_PRIVATE_WORDS", r.stderr)


class Export(unittest.TestCase):
    def test_arbeitsordner(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            subprocess.run(["git", "init", "-q", tmp], check=True)
            (d / ".gitignore").write_text("node_modules/\n")
            (d / "node_modules").mkdir()
            (d / "node_modules/x.js").write_text("https://verein.example.com/x")
            (d / "neu.md").write_text("neu, noch nicht eingecheckt")
            self.assertEqual(set(repo.read(d)), {".gitignore", "neu.md"})

    def export(self, target, **env):
        return subprocess.run([str(HERE / "export-oeffentlich.sh"), str(target)], capture_output=True, text=True,
                              env={**os.environ, "CF_EXPORT_NO_GITLEAKS": "1", **env})

    def test_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "repo"
            r = self.export(out, CF_EXPORT_NO_WORDS="1")
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            self.assertFalse((out / "docs" / "superpowers").exists())
            self.assertFalse((out / ".git").exists())
            log = (out / "CHANGELOG.md").read_text()
            self.assertNotRegex(log, r"/compare/|/releases/tag/")
            self.assertRegex(log, r"(?m)^## \[\d+\.\d+\.\d+\] - ")
            self.assertEqual(self.export(out, CF_EXPORT_NO_WORDS="1").returncode, 2)  # nicht leer

    def test_verbotenes_wort_bricht_ab(self):
        with tempfile.TemporaryDirectory() as tmp:
            words = Path(tmp) / "woerter"
            words.write_text("# Kommentar\nzusage\n")
            r = self.export(Path(tmp) / "repo", CF_PRIVATE_WORDS=str(words))
            self.assertEqual(r.returncode, 1)
            self.assertIn("verbotenes Wort", r.stderr)

    def test_ohne_wortliste_kein_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = self.export(Path(tmp) / "repo", CF_PRIVATE_WORDS="")
            self.assertEqual(r.returncode, 2)
            self.assertFalse((Path(tmp) / "repo").exists())


if __name__ == "__main__":
    unittest.main()
