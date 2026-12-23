"""Markdown-light als HTML für Seiten, die der Server selbst ausliefert (Ergänzung der Datenschutzseite).

Gleicher Umfang wie `packages/core/src/markdown.ts`, damit die Vorschau in der Verwaltung und die Seite gleich aussehen:
Absätze, Überschriften (#, ##, ###), Listen (-, *, 1.), **fett**, *kursiv* und Links. Ändert sich dort etwas, folgt
diese Datei. Jeder Text wird escaped, rohes HTML gibt es nicht; Links nur mit http(s) oder mailto, alles andere bleibt
Text. Die Suchen enden wie in core spätestens am nächsten `[`, `*`/`_` oder Zeilenumbruch (linear)."""

import re
from collections.abc import Iterator

from markupsafe import Markup, escape

SAFE_HREF = re.compile(r"^(https?://\S+|mailto:\S+)$", re.I)
LINK = re.compile(r"\[([^\[\]\n]+)\]\(([^)\s\[]+)\)")
MARK = re.compile(r"[*_\n]")
URL_START = re.compile(r"https?://(?:[^\W_]|\[)", re.I)
# Satzzeichen, offene Klammern und schließende Anführungszeichen am Ende gehören zum Satz, nicht zur Adresse
AFTER_URL = "(.,;:!?…\"'“”„‘’«»"
HEADING = re.compile(r"^(#{1,3})\s+(.*)$")
BULLET = re.compile(r"^\s*[-*]\s+(.*)$")
ORDERED = re.compile(r"^\s*\d{1,3}[.)]\s+(.*)$")


def _word(c: str | None) -> bool:
    return bool(c) and c.isalnum()


def bare_url(s: str, i: int) -> str | None:
    """Webadresse ab `i` im Fließtext. Klammern zählen nur paarweise dazu: `(siehe https://…/a)` endet vor der Klammer,
    `https://…/Lauf_(Sport)` nicht. Gleich wie `bareUrl` in core."""
    m = URL_START.match(s, i)
    if m is None:
        return None
    end, opened = m.end(), 0
    while end < len(s) and not (s[end].isspace() or s[end] in "<>"):
        opened += (s[end] == "(") - (s[end] == ")")
        if opened < 0:
            break
        end += 1
    return s[i:end].rstrip(AFTER_URL)


def bare_urls(s: str) -> Iterator[str]:
    """Alle Webadressen in reinem Text, in der Reihenfolge der App (`splitLinks` in core)."""
    done = 0
    for m in re.finditer(r"https?://", s, re.I):
        at = m.start()
        if at < done or (at and _word(s[at - 1])):
            continue
        if url := bare_url(s, at):
            done = at + len(url)
            yield url


def _text(s: str) -> str:
    return str(escape(s)).replace("\n", "<br>\n")


def _link(href: str, inner: str) -> str:
    return f'<a href="{escape(href)}" rel="noopener noreferrer">{inner}</a>'


def inline(s: str) -> str:
    """Eine Zeile bzw. ein Absatz als HTML (schon escaped)."""
    out: list[str] = []
    buf: list[str] = []

    def flush() -> None:
        if buf:
            out.append(_text("".join(buf)))
            buf.clear()

    i, n = 0, len(s)
    while i < n:
        two = s[i:i + 2]
        if two in ("**", "__"):
            end = s.find(two, i + 2)
            if end > i + 2:
                flush()
                out.append(f"<strong>{inline(s[i + 2:end])}</strong>")
                i = end + 2
                continue
        c = s[i]
        nxt = s[i + 1] if i + 1 < n else ""
        prev = s[i - 1] if i > 0 else None
        # Kursiv: das Zeichen danach und davor ist kein Leerzeichen; `_` nur an Wortgrenzen (snake_case bleibt Text)
        if c in "*_" and nxt and nxt != " " and nxt != c and not (c == "_" and _word(prev)):
            m = MARK.search(s, i + 1)
            end = m.start() if m else -1
            after = s[end + 1] if 0 <= end < n - 1 else None
            if end > i + 1 and s[end] == c and s[end - 1] != " " and not (c == "_" and _word(after)):
                flush()
                out.append(f"<em>{inline(s[i + 1:end])}</em>")
                i = end + 1
                continue
        if c == "[":
            m = LINK.match(s, i)
            if m:
                flush()
                href = m.group(2)
                out.append(_link(href, inline(m.group(1))) if SAFE_HREF.match(href) else inline(m.group(1)))
                i = m.end()
                continue
        if c in "hH" and not _word(prev):
            url = bare_url(s, i)
            if url and SAFE_HREF.match(url):
                flush()
                out.append(_link(url, _text(url)))
                i += len(url)
                continue
        buf.append(c)
        i += 1
    flush()
    return "".join(out)


def to_html(src: str, *, heading_offset: int = 0) -> Markup:
    """Ganzer Text als HTML. `heading_offset` verschiebt die Überschriften (1 → h3 bei 2), damit sie unter den
    Überschriften der Seite stehen."""
    blocks: list[str] = []
    para: list[str] = []
    items: list[str] = []
    ordered: bool | None = None

    def end_para() -> None:
        if para:
            blocks.append(f"<p>{inline(chr(10).join(para))}</p>")
            para.clear()

    def end_list() -> None:
        nonlocal ordered
        if items:
            tag = "ol" if ordered else "ul"
            blocks.append(f"<{tag}>" + "".join(f"<li>{x}</li>" for x in items) + f"</{tag}>")
            items.clear()
        ordered = None

    for raw in re.sub(r"\r\n?", "\n", src).split("\n"):
        line = raw.rstrip()
        if not line.strip():
            end_para()
            end_list()
            continue
        if h := HEADING.match(line):
            end_para()
            end_list()
            level = min(6, len(h.group(1)) + heading_offset)
            blocks.append(f"<h{level}>{inline(h.group(2))}</h{level}>")
            continue
        b = BULLET.match(line)
        o = None if b else ORDERED.match(line)
        if b or o:
            end_para()
            if items and ordered != bool(o):
                end_list()
            ordered = bool(o)
            items.append(inline((b or o).group(1)))
            continue
        end_list()
        para.append(line)
    end_para()
    end_list()
    return Markup("\n".join(blocks))
