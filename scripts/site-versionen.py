#!/usr/bin/env python3
"""Füllt die Versionsseiten der Projektwebseite (Deutsch und Englisch) und ihre Atom-Feeds.

Aufruf: scripts/site-versionen.py [--check] [Zielverzeichnis]   (Standard: site/)
Schreibt <Ziel>/versionen/ und <Ziel>/en/versionen/ (index.html ab dem Einleitungssatz bis </main>, feed.xml ganz;
eingecheckt). Mit --check wird nichts geschrieben, sondern nur geprüft, ob die Dateien passen (scripts/check-version.sh,
CI, site/publish.sh).

Bewusst kurz: je Version die Sätze aus „Was ist neu“ der App (server/clubforge/release_notes.json), das Datum aus dem
CHANGELOG, alles vor 0.9 als Rückblick. Einzelheiten stehen im CHANGELOG. Nur die Standardbibliothek, damit es überall läuft.
"""

import html
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE_URL = "https://karlsruher-lemminge.github.io/clubforge-site/"

# 0.9.0 ist älter als release_notes.json
FIRST = {
    "version": "0.9.0",
    "de": [
        "Ein zweiter Schritt schützt die Anmeldung, mit Passkey oder Authenticator-App.",
        "Die Seite eines Termins ist deutlich ruhiger.",
        "Apps des Vereins lassen sich im Chat teilen.",
    ],
    "en": [
        "A second step protects sign-in, with a passkey or an authenticator app.",
        "The event page is much calmer.",
        "Club apps can be shared in chats.",
    ],
}

TEXT = {
    "de": {
        "dir": "versionen",
        "lead": "Das Wichtigste aus jeder Version. Bis 1.0 ist clubforge in der Pilotphase.",
        "changelog": "Alle Einzelheiten im Changelog",
        "feed": "Feed abonnieren (Atom)",
        "pilot": "Davor",
        "before": [
            ("0.5 bis 0.8", "Startseite „Heute“, Anmeldung ohne Passwort, Anwesenheit, Videos im Chat und Plugins."),
            ("0.3 und 0.4", "Suche mit Filtern und nach Bedeutung, Monatsansicht, Tablet-Ansicht und installierbare Web-App."),
            ("0.2", "Mitfahrten, Umfragen, Neuigkeiten, Anhänge, Karten, Moderation und Verwaltung."),
            ("0.1", "Termine, Zusagen, Gruppen, Chats, Benachrichtigungen und Arbeiten ohne Netz."),
        ],
        "feed_title": "clubforge: neue Versionen",
        "feed_sub": "Das Wichtigste aus jeder Version der Vereins-App clubforge",
    },
    "en": {
        "dir": "en/versionen",
        "lead": "The highlights of each version. Until 1.0, clubforge is in its pilot phase.",
        "changelog": "All details in the changelog (in German)",
        "feed": "Subscribe to the feed (Atom)",
        "pilot": "Before that",
        "before": [
            ("0.5 to 0.8", "The “Today” home screen, sign-in without a password, attendance, videos in chats, and plugins."),
            ("0.3 and 0.4", "Search with filters and by meaning, a month view, a tablet layout, and an installable web app."),
            ("0.2", "Rides, polls, news, attachments, maps, moderation, and admin."),
            ("0.1", "Events, responses, groups, chats, notifications, and working offline."),
        ],
        "feed_title": "clubforge: new versions",
        "feed_sub": "The highlights of each version of the club app clubforge",
    },
}

MONTHS_EN = "January February March April May June July August September October November December".split()


def releases() -> list[dict]:
    """Versionen mit Kurztexten, neueste zuerst; ohne Datum im CHANGELOG gibt es sie nicht."""
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    dates = dict(re.findall(r"^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})", changelog, re.M))
    notes = json.loads((ROOT / "server/clubforge/release_notes.json").read_text(encoding="utf-8"))
    rows = [r for r in notes if r["version"] != FIRST["version"]] + [FIRST]
    missing = [r["version"] for r in rows if r["version"] not in dates]
    if missing:
        sys.exit(f"Ohne Abschnitt mit Datum in CHANGELOG.md: {', '.join(missing)}")
    return [{**r, "date": dates[r["version"]]} for r in rows]


def date_text(iso: str, lang: str) -> str:
    y, m, d = (int(x) for x in iso.split("-"))
    return f"{d}.{m}.{y}" if lang == "de" else f"{d} {MONTHS_EN[m - 1]} {y}"


def points(r: dict, lang: str) -> str:
    return "<ul>\n" + "\n".join(f"<li>{html.escape(x, quote=False)}</li>" for x in r[lang]) + "\n</ul>"


def page(shell: str, rows: list[dict], lang: str) -> str:
    """Kopf und Fuß der Seite bleiben, wie sie sind; ersetzt wird vom Einleitungssatz bis </main>."""
    t = TEXT[lang]
    articles = [
        f'<article class="release" id="v{r["version"]}">\n'
        f'<h2>Version {r["version"]} <small>{date_text(r["date"], lang)}</small></h2>\n{points(r, lang)}\n</article>'
        for r in rows
    ]
    before = "\n".join(f"<li><strong>{v}:</strong> {html.escape(x, quote=False)}</li>" for v, x in t["before"])
    articles.append(f'<article class="release" id="pilot">\n<h2>{t["pilot"]}</h2>\n<ul>\n{before}\n</ul>\n</article>')
    body = f"""    <p class="lead">{t["lead"]}</p>
    <p class="meta-row"><span data-repo="/blob/main/CHANGELOG.md" data-label="{t["changelog"]}">{t["changelog"]}</span> · <a href="feed.xml">{t["feed"]}</a></p>
  </div>
</section>
<section class="prose-sec">
  <div class="wrap prose">
{chr(10).join(articles)}
  </div>
</section>
</main>"""
    out, n = re.subn(r'    <p class="lead">.*?</main>', lambda _: body, shell, count=1, flags=re.S)
    if n != 1:
        sys.exit(f"{t['dir']}/index.html: Einleitungssatz oder </main> nicht gefunden")
    return out


def feed(rows: list[dict], lang: str) -> str:
    t = TEXT[lang]
    base = f"{SITE_URL}{t['dir']}/"
    entries = "\n".join(
        f"""  <entry>
    <title>clubforge {r['version']}</title>
    <id>{base}#v{r['version']}</id>
    <link rel="alternate" type="text/html" href="{base}#v{r['version']}"/>
    <updated>{r['date']}T12:00:00Z</updated>
    <content type="html">{html.escape(points(r, lang))}</content>
  </entry>"""
        for r in rows
    )
    return f"""<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="{lang}">
  <title>{t['feed_title']}</title>
  <subtitle>{t['feed_sub']}</subtitle>
  <id>{base}feed.xml</id>
  <link rel="self" type="application/atom+xml" href="{base}feed.xml"/>
  <link rel="alternate" type="text/html" href="{base}"/>
  <updated>{rows[0]['date']}T12:00:00Z</updated>
  <author><name>clubforge</name></author>
{entries}
</feed>
"""


def main() -> None:
    args = [a for a in sys.argv[1:] if a != "--check"]
    target = Path(args[0]) if args else ROOT / "site"
    rows = releases()
    files = {}
    for lang, t in TEXT.items():
        out = target / t["dir"]
        files[out / "index.html"] = page((out / "index.html").read_text(encoding="utf-8"), rows, lang)
        files[out / "feed.xml"] = feed(rows, lang)
    if "--check" in sys.argv[1:]:
        stale = [str(p.relative_to(target)) for p, c in files.items() if not p.is_file() or p.read_text(encoding="utf-8") != c]
        if stale:
            sys.exit(f"Versionsseiten veraltet ({', '.join(stale)}): scripts/site-versionen.py ausführen.")
        print("Versionsseite aktuell")
        return
    for p, content in files.items():
        p.write_text(content, encoding="utf-8")
    print(f"{target}: {len(rows)} Versionen ({', '.join(r['version'] for r in rows)})")


if __name__ == "__main__":
    main()
