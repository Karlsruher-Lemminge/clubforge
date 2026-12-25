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
            "fremder Host": ["ssh app.beispielverein.de", "nas.local"],
            "Mailadresse": ["mia@beispielverein.example", "a%40beispielverein.example"],
            "IP-Adresse": ["Host 192.168.1.20"],
            "Zugang": ["cfi_" + "a1B2" * 8, "whsec_" + "a1B2" * 8, "ghp_" + "a1B2" * 9],
            "JWT": ["Bearer eyJhbGciOiJFZERTQSJ9.e30.x"],
            "privater Schlüssel": ["-----BEGIN " + "PRIVATE KEY-----"],
            "langer Schlüssel": ["CF_SECRET_KEY=" + "0f" * 32, "key: " + "aB3" * 15],
            "Personenname": ['"display_name": "Erika Musterfrau"'],
            "verbotenes Wort": ["Gruß von Quellwasser"],
        }
        for what, lines in cases.items():
            for line in lines:
                with self.subTest(line):
                    got = repo.leaks({"a.md": f"gut\n{line}\n"}, {"quellwasser"})
                    self.assertTrue(any(f"a.md:2: {what}" in x for x in got), got)

    def test_laesst_durch(self):
        text = """https://verein.example.org/api vorstand@example.org http://127.0.0.1:8080 cfi_… whsec_…
            01990000-0000-7000-8000-00000000000a "display_name": "Otto Beispiel" bridge.call('records.list')
            X-Clubforge-Signature: t=1798199050,v1=""" + "0f" * 32
        self.assertEqual(repo.leaks({"a.md": text}, {"quellwasser"}), [])


class Lauf(unittest.TestCase):
    def test_stand_ist_sauber_und_laeuft_ohne_den_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "repo"
            for _ in range(2):  # der zweite Lauf ersetzt den ersten
                r = run(HERE / "plugin-repo.py", out)
                self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            for template in ("web-app", "formular", "dienst/paket"):
                r = run("scripts/plugin.py", "pack", f"plugins/vorlagen/{template}", "--quick", "-o", Path(tmp) / "x.zip",
                        cwd=out)
                self.assertEqual(r.returncode, 0, r.stderr)
            env = {**os.environ, "CF_IMAGE": ""}
            r = subprocess.run([sys.executable, "scripts/plugin.py", "check", "--help"], capture_output=True, text=True,
                               cwd=out, env=env)
            self.assertEqual(r.returncode, 0, r.stderr)

    def test_loescht_keinen_fremden_ordner(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "wichtig.txt").write_text("bleibt")
            self.assertNotEqual(run(HERE / "plugin-repo.py", tmp).returncode, 0)
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["wichtig.txt"])


if __name__ == "__main__":
    unittest.main()
