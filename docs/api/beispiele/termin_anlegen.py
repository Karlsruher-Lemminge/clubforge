#!/usr/bin/env python3
"""Einen Termin anlegen, in zwei Schritten: Vorschau zeigen, fragen, bestätigen. Nur Standardbibliothek.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_KEY=cfk_...   # Rechte „Lesen“ und „Schreiben“
    python3 termin_anlegen.py "Lauftreff am See" "Sommerfest" 2027-07-10T15:00 180
"""

import json
import os
import sys
import urllib.error
import urllib.request

BASE = f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/api/v1/personal"


def call(function: str, body: dict | None = None) -> dict:
    """Ohne `body` lesen (GET), mit `body` ändern (POST)"""
    request = urllib.request.Request(
        f"{BASE}/{function}", data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_KEY']}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as answer:
            return json.load(answer)
    except urllib.error.HTTPError as e:
        problem = json.load(e)
        sys.exit(f"{problem['code']}: {problem['detail']}")


group, title, start, minutes = sys.argv[1:]
ids = [g["id"] for g in call("list_groups")["groups"] if g["name"] == group]
if not ids:
    sys.exit(f"Eine Gruppe „{group}“ gibt es nicht, oder sie ist privat.")

event = {"group_ids": ids, "title": title, "start_at": start, "duration_min": int(minutes)}
first = call("create_event", event)  # ändert noch nichts
print(first["preview"]["summary"])
if input("Ausführen? (ja/nein) ").strip().lower() != "ja":
    sys.exit("Nichts geändert.")
done = call("create_event", {**event, "confirm": first["confirm"]})  # dieselbe Eingabe, dazu der Code
print("Angelegt:", done["event_id"])
