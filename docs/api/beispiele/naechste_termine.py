#!/usr/bin/env python3
"""Eigene Termine der nächsten sieben Tage, dazu die offenen Antworten. Nur Standardbibliothek.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_KEY=cfk_...   # Recht „Lesen“ genügt
    python3 naechste_termine.py
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime


def read(function: str, **inputs) -> dict:
    url = f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/api/v1/personal/{function}?{urllib.parse.urlencode(inputs)}"
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_KEY']}"})
    try:
        with urllib.request.urlopen(request, timeout=30) as answer:
            return json.load(answer)
    except urllib.error.HTTPError as e:
        problem = json.load(e)
        sys.exit(f"{problem['code']}: {problem['detail']}")


agenda = read("my_agenda", days=7)
for heading, events in (("Deine Termine", agenda["events"]), ("Noch ohne Antwort", agenda["unanswered"])):
    print(heading)
    for event in events:
        start = datetime.fromisoformat(event["start_at"])
        print(f"  {start:%d.%m. %H:%M}  {event['content']['title']}  ({event['going']} Zusagen)")
if agenda["hidden_private"]:
    print(f"Dazu {agenda['hidden_private']} private Termine, die nur in der App stehen.")
