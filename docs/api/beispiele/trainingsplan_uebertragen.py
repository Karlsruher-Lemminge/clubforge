#!/usr/bin/env python3
"""Beispiel „Trainingsplan übertragen“: Eine Trainingszeit als Serie, einzelne Tage mit eigenem Inhalt und Trainer:in.
Erfundene Daten, nur Standardbibliothek.

Vorbereitung unter Verwaltung › Integrationen: Dienstkonto „Trainingsplan“ mit den Rechten `events:write` und
`members:read`, Token.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_TOKEN=cfi_... GRUPPE=<ID der Gruppe>
    python3 trainingsplan_uebertragen.py

Wer als Verantwortliche:r eingetragen wird, darf den Termin bearbeiten und sieht, wer teilnimmt.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta

KEY = "training-mittwoch"
WOCHEN = 12


def plan(start: date) -> dict[date, dict]:
    """In echt käme das aus der Trainingsplanung. Nur Tage mit Besonderheit; alle übrigen folgen der Serie."""
    return {start + timedelta(weeks=1): {"title": "Training: Technik", "trainer": "Tom"},
            start + timedelta(weeks=2): {"title": "Training: Ausdauer", "beginn": "18:00", "dauer": 120},
            start + timedelta(weeks=3): {"faellt_aus": "Halle gesperrt"}}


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
            if problem.get("code") == "removed_by_club":  # diesen Tag hat der Verein gelöscht
                return {"result": "removed_by_club"}
            sys.exit(f"{method} {path}: {e.code} {problem.get('code')} {problem.get('detail')}")


def main() -> None:
    heute = date.today()
    # fester Beginn: Rückte er mit jedem Lauf weiter, wäre es jede Woche eine andere Serie
    start = date.fromisoformat(os.environ.get("BEGINN") or str(heute + timedelta(days=(2 - heute.weekday()) % 7 or 7)))
    ende = start + timedelta(weeks=WOCHEN - 1)
    r = api("PUT", f"/events/{KEY}", {
        "title": "Training", "location": "Halle 1", "local_start": f"{start}T19:00:00", "duration_min": 90,
        "rrule": "FREQ=WEEKLY;BYDAY=WE", "until_local": str(ende), "visibility": "rudel",
        "rudel_ids": [os.environ["GRUPPE"]], "rsvp_opens": {"days_before": 6, "time": "20:00"},
        "rsvp_deadline_min": 60})
    print("Serie:", r["result"], f"({r['occurrences']} Termine)")
    namen = {m["display_name"]: m["id"] for m in api("GET", "/members")["members"]}
    besonders = plan(start)
    for woche in range(WOCHEN):
        tag = start + timedelta(weeks=woche)
        if tag <= heute:  # Vergangenes ändert clubforge nicht mehr
            continue
        p = besonders.get(tag, {})
        stand: dict = {}  # leer heißt: folgt der Serie, auch wenn der Tag gestern noch besonders war
        if "title" in p:
            stand["title"] = p["title"]
        if "beginn" in p:
            stand |= {"local_start": f"{tag}T{p['beginn']}:00", "duration_min": p["dauer"]}
        if p.get("trainer") in namen:
            stand["responsible_ids"] = [namen[p["trainer"]]]
        if "faellt_aus" in p:
            stand |= {"cancelled": True, "reason": p["faellt_aus"]}
        r = api("PUT", f"/events/{KEY}/dates/{tag}", stand)
        if r["result"] != "unchanged" or r.get("skipped_fields"):
            print(tag, r["result"], *r.get("skipped_fields", []))


if __name__ == "__main__":
    main()
