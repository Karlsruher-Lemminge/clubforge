#!/usr/bin/env python3
"""Beispiel „Wettkampf-Abgleich“: Wettkämpfe eines Verbands als Termine im Verein. Erfundene Daten,
nur Standardbibliothek.

Vorbereitung unter Verwaltung › Integrationen: Dienstkonto „Wettkampfkalender“ mit dem Recht `events:write`, Token.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_TOKEN=cfi_... GRUPPE=<ID der Gruppe>
    python3 wettkampf_abgleich.py --vorschau   # zeigt nur, was geschähe
    python3 wettkampf_abgleich.py              # täglich per cron

Jeder Lauf schickt den ganzen Stand. Was sich nicht geändert hat, löst im Verein nichts aus.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from urllib.parse import quote

PREFIX = "wettkampf-"  # eigene Schlüssel erkennen, falls dasselbe Konto noch anderes anlegt


def wettkaempfe() -> list[dict]:
    """In echt käme das aus dem Kalender des Verbands. Ändert sich dort eine `id`, entsteht ein neuer Termin."""
    tag = date.today() + timedelta(days=30)
    return [{"id": "4711", "titel": "Seelauf Musterstadt", "tag": tag, "ort": "Seepark"},
            {"id": "4712", "titel": "Stadtlauf Beispielheim", "tag": tag + timedelta(days=14), "ort": "Marktplatz"}]


def api(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/api/v1/integration{path}", method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_TOKEN']}", "Content-Type": "application/json"})
    while True:
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            problem = json.loads(e.read() or b"{}")
            if problem.get("code") in ("event_limit", "rate_limited") and int(e.headers.get("Retry-After", 0)) <= 60:
                time.sleep(int(e.headers.get("Retry-After", 60)))
                continue
            if problem.get("code") == "removed_by_club":  # der Verein will ihn nicht: dabei bleibt es
                return {"result": "removed_by_club"}
            # auch bulk_change: Wer dann weiter probiert, hält nur die Sperre am Leben
            sys.exit(f"{method} {path}: {e.code} {problem.get('code')} {problem.get('detail')}")


def eigene() -> dict[str, dict]:
    found, cursor = {}, ""
    while True:
        page = api("GET", f"/events/own?limit=500{cursor}")
        found |= {e["key"]: e for e in page["events"] if e["key"].startswith(PREFIX) and e["state"] == "active"}
        if page["next_cursor"] is None:
            return found
        cursor = f"&cursor={page['next_cursor']}"


def main() -> None:
    dry = "?dry_run=true" if "--vorschau" in sys.argv else ""
    vorher = eigene()
    # beim allerersten Import ohne Mitteilungen, sonst meldet sich die Glocke für jeden Wettkampf der Saison
    leise = not vorher
    neu = {PREFIX + w["id"]: w for w in wettkaempfe()}
    if not neu:
        sys.exit("Keine Wettkämpfe bekommen. Abbruch, damit ein Fehler der Quelle nicht alles absagt.")
    for key, w in neu.items():
        r = api("PUT", f"/events/{quote(key, safe='')}{dry}", {
            "title": w["titel"], "location": w["ort"], "local_start": f"{w['tag']}T09:00:00", "duration_min": 240,
            "visibility": "rudel", "rudel_ids": [os.environ["GRUPPE"]], "quiet": leise})
        print(f"{w['titel']}: {r['result']}", *(["bleibt, wie der Verein es geändert hat:", *r["skipped_fields"]]
                                                 if r.get("skipped_fields") else []))
    for key in vorher.keys() - neu.keys():
        r = api("DELETE", f"/events/{quote(key, safe='')}{dry}")
        print(f"{vorher[key]['title']}: {r['result']}")


if __name__ == "__main__":
    main()
