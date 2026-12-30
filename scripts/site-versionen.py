#!/usr/bin/env python3
"""Erzeugt die Versionsseite der Projektwebseite und ihren Atom-Feed aus CHANGELOG.md.

Aufruf: scripts/site-versionen.py [--check] [Zielverzeichnis]   (Standard: site/)
Schreibt <Ziel>/versionen/index.html und <Ziel>/versionen/feed.xml (eingecheckt). Mit --check wird nichts geschrieben,
sondern nur geprüft, ob die Dateien zum CHANGELOG passen (scripts/check-version.sh, CI, site/publish.sh).

Nur Nutzersicht: „Unveröffentlicht“ und die Abschnitte für den Serverbetrieb („Betrieb“, „Erprobt“) fallen weg; Verweise
in das Repository werden zu reinem Text. Nur die Standardbibliothek, damit es überall läuft.
"""

import html
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE_URL = "https://karlsruher-lemminge.github.io/clubforge-site/"
SKIP_SECTIONS = {"Betrieb", "Erprobt"}
SHOW_RELEASES = 10


def inline(text: str) -> str:
    """Markdown-Inline (Code, fett, Links) nach HTML. Nur absolute https-Links bleiben Links."""
    parts = re.split(r"(`[^`]+`)", text)
    out = []
    for p in parts:
        if p.startswith("`") and p.endswith("`") and len(p) > 1:
            out.append("<code>" + html.escape(p[1:-1]) + "</code>")
            continue
        s = html.escape(p, quote=False)
        s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)

        def link(m: re.Match) -> str:
            label, href = m.group(1), m.group(2)
            if href.startswith("https://"):
                return f'<a href="{href}">{label}</a>'  # schon maskiert
            return label

        s = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, s)
        out.append(s)
    return "".join(out)


def blocks_to_html(lines: list[str]) -> str:
    """Absätze und Listen (Folgezeilen mit zwei Leerzeichen eingerückt) eines Abschnitts."""
    out, para, items = [], [], []

    def flush_para():
        if para:
            out.append("<p>" + inline(" ".join(para)) + "</p>")
            para.clear()

    def flush_list():
        if items:
            out.append("<ul>\n" + "\n".join("<li>" + inline(" ".join(i)) + "</li>" for i in items) + "\n</ul>")
            items.clear()

    for raw in lines:
        line = raw.rstrip()
        if not line:
            flush_para()
            flush_list()
        elif line.startswith("- "):
            flush_para()
            items.append([line[2:].strip()])
        elif line.startswith("  ") and items:
            items[-1].append(line.strip())
        else:
            flush_list()
            para.append(line.strip())
    flush_para()
    flush_list()
    return "\n".join(out)


def parse(changelog: str) -> list[dict]:
    """Versionen mit Datum, Einleitung und Abschnitten (### und ####)."""
    releases, cur, sec = [], None, None
    for line in changelog.splitlines():
        m = re.match(r"^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})", line)
        if m:
            cur = {"version": m.group(1), "date": m.group(2), "intro": [], "sections": []}
            releases.append(cur)
            sec = None
            continue
        if line.startswith("## ") or re.match(r"^\[[^\]]+\]: ", line):
            cur, sec = None, None
            continue
        if cur is None:
            continue
        m = re.match(r"^### (.+)", line)
        if m:
            sec = {"title": m.group(1).strip(), "parts": [{"title": None, "lines": []}]}
            cur["sections"].append(sec)
            continue
        m = re.match(r"^#### (.+)", line)
        if m and sec:
            sec["parts"].append({"title": m.group(1).strip(), "lines": []})
            continue
        (sec["parts"][-1]["lines"] if sec else cur["intro"]).append(line)
    return releases


def release_html(r: dict, level: int = 3) -> str:
    body = []
    intro = blocks_to_html(r["intro"])
    if intro:
        body.append(intro)
    for s in r["sections"]:
        if s["title"] in SKIP_SECTIONS:
            continue
        body.append(f"<h{level}>{html.escape(s['title'])}</h{level}>")
        for part in s["parts"]:
            if part["title"]:
                body.append(f"<h{level + 1}>{html.escape(part['title'])}</h{level + 1}>")
            content = blocks_to_html(part["lines"])
            if content:
                body.append(content)
    return "\n".join(body)


def date_de(iso: str) -> str:
    y, m, d = iso.split("-")
    return f"{int(d)}.{int(m)}.{y}"


def page(releases: list[dict]) -> str:
    toc = " · ".join(f'<a href="#v{r["version"]}">{r["version"]}</a>' for r in releases)
    articles = []
    for r in releases:
        articles.append(
            f'<article class="release" id="v{r["version"]}">\n'
            f'<h2>Version {r["version"]} <small>{date_de(r["date"])}</small></h2>\n'
            f"{release_html(r)}\n</article>"
        )
    return f"""<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Versionen – clubforge</title>
<meta name="description" content="Was sich in clubforge mit jeder Version geändert hat: neue Funktionen, Änderungen, Fehlerbehebungen und bekannte Einschränkungen.">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#161412" media="(prefers-color-scheme: dark)">
<link rel="canonical" href="{SITE_URL}versionen/">
<link rel="alternate" type="application/atom+xml" title="clubforge: neue Versionen" href="feed.xml">
<link rel="alternate" hreflang="de" href="{SITE_URL}versionen/">
<link rel="alternate" hreflang="en" href="{SITE_URL}en/versionen/">
<link rel="alternate" hreflang="x-default" href="{SITE_URL}versionen/">
<script src="../lang.js"></script>
<link rel="icon" href="../favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="../style.css">
<script src="../config.js" defer></script>
<meta property="og:type" content="website">
<meta property="og:site_name" content="clubforge">
<meta property="og:locale" content="de_DE">
<meta property="og:title" content="clubforge: Versionen">
<meta property="og:description" content="Neue Funktionen, Änderungen und Fehlerbehebungen je Version.">
<meta property="og:image" content="{SITE_URL}og.png">
<meta property="og:url" content="{SITE_URL}versionen/">
</head>
<body>
<a class="skip" href="#inhalt">Zum Inhalt</a>
<header class="top">
  <div class="wrap">
    <a class="brand" href="../"><img src="../favicon.svg" alt="" width="28" height="28">clubforge</a>
    <nav class="main" aria-label="Hauptnavigation">
      <a class="hide-s" href="../#funktionen">Funktionen</a>
      <a class="hide-s" href="../fragen/">Fragen</a>
      <a class="hide-s" href="../umstieg/">Umstieg</a>
      <a class="hide-s" href="../betrieb/">Betrieb</a>
      <a class="show-s" href="#seiten">Menü</a>
      <a class="nav-cta" href="../#anfangen">Loslegen</a>
      <span class="lang" role="group" aria-label="Sprache"><span aria-current="page" lang="de">DE</span> <a href="../en/versionen/" hreflang="en" lang="en">EN</a></span>
    </nav>
  </div>
</header>

<main id="inhalt">
<section class="hero page-head">
  <div class="wrap">
    <h1>Versionen</h1>
    <p class="lead">Was sich mit jeder Version geändert hat, aus Sicht der Mitglieder und Admins. Hinweise für die Server-Betreuung stehen bei jedem Update in der Betriebsanleitung; welche App zu welchem Server passt, steht unter <a href="../betrieb/#versionen">Betrieb</a>.</p>
    <p class="meta-row">{toc} · <a href="feed.xml">Feed abonnieren (Atom)</a></p>
  </div>
</section>
<section class="prose-sec">
  <div class="wrap prose">
{chr(10).join(articles)}
  </div>
</section>
</main>

<footer>
  <div class="wrap">
    <nav class="foot" id="seiten" aria-label="Alle Seiten">
      <div><p class="foot-h">Kennenlernen</p><ul><li><a href="../">Übersicht</a></li><li><a href="../#woche">Ansehen</a></li><li><a href="../#funktionen">Funktionen</a></li><li><a href="../#stand">Stand</a></li></ul></div>
      <div><p class="foot-h">Entscheiden</p><ul><li><a href="../fragen/">Fragen</a></li><li><a href="../umstieg/">Umstieg</a></li><li><a href="../vergleich/">Vergleich</a></li><li><a href="../datenschutz-hilfe/">Datenschutz-Hilfen</a></li></ul></div>
      <div><p class="foot-h">Betreiben</p><ul><li><a href="../#anfangen">Loslegen</a></li><li><a href="../betrieb/">Betrieb</a></li><li><a href="../anleitung/">Anleitung</a></li><li><a href="../einrichten/">Assistent</a></li><li><a href="../programme/">Programme und Plugins</a></li><li><a href="../versionen/" aria-current="page">Versionen</a></li><li><span data-repo="" data-label="Quellcode">Quellcode folgt</span></li></ul></div>
      <div><p class="foot-h">Für Mitglieder</p><ul><li><a href="../join/">Einladungsseite</a></li><li><a href="../konto-loeschen/">Konto löschen</a></li></ul></div>
    </nav>
    <span class="foot-meta">clubforge · AGPL-3.0-or-later · Seite erzeugt aus CHANGELOG.md</span>
  </div>
</footer>
</body>
</html>
"""


def feed(releases: list[dict]) -> str:
    entries = []
    for r in releases:
        url = f"{SITE_URL}versionen/#v{r['version']}"
        entries.append(
            f"""  <entry>
    <title>clubforge {r['version']}</title>
    <id>{url}</id>
    <link rel="alternate" type="text/html" href="{url}"/>
    <updated>{r['date']}T12:00:00Z</updated>
    <content type="html">{html.escape(release_html(r, level=2))}</content>
  </entry>"""
        )
    updated = releases[0]["date"] if releases else "1970-01-01"
    return f"""<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="de">
  <title>clubforge: neue Versionen</title>
  <subtitle>Neue Funktionen, Änderungen und Fehlerbehebungen der Vereins-App clubforge</subtitle>
  <id>{SITE_URL}versionen/feed.xml</id>
  <link rel="self" type="application/atom+xml" href="{SITE_URL}versionen/feed.xml"/>
  <link rel="alternate" type="text/html" href="{SITE_URL}versionen/"/>
  <updated>{updated}T12:00:00Z</updated>
  <author><name>clubforge</name></author>
{chr(10).join(entries)}
</feed>
"""


def main() -> None:
    args = sys.argv[1:]
    check = "--check" in args
    args = [a for a in args if a != "--check"]
    target = Path(args[0]) if args else ROOT / "site"
    releases = parse((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"))[:SHOW_RELEASES]
    if not releases:
        sys.exit("Keine Versionen in CHANGELOG.md gefunden.")
    out = target / "versionen"
    files = {"index.html": page(releases), "feed.xml": feed(releases)}
    if check:
        stale = [n for n, c in files.items() if not (out / n).is_file() or (out / n).read_text(encoding="utf-8") != c]
        if stale:
            sys.exit(f"site/versionen/ passt nicht zu CHANGELOG.md ({', '.join(stale)}): scripts/site-versionen.py ausführen.")
        print("Versionsseite aktuell")
        return
    out.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (out / name).write_text(content, encoding="utf-8")
    print(f"{out}: {len(releases)} Versionen ({', '.join(r['version'] for r in releases)})")


if __name__ == "__main__":
    main()
